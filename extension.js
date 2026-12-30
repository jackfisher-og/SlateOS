import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as OverviewControls from 'resource:///org/gnome/shell/ui/overviewControls.js';

import { AccentThemeManager } from './core/accentTheme.js';
import { SlateOSDash } from './core/dock.js';
import { LockScreenManager } from './core/lockScreen.js';
import { applyPanelBlur } from './core/modalPanelBase.js';
import { PointerCursorManager } from './core/pointerCursor.js';
import { SystemThemeManager } from './core/systemTheme.js';
import { ThemeScheduler } from './core/themeScheduler.js';
import { TopBarOsdPill } from './core/topBarOsdPill.js';
import { SlateOSTouchKeyboard } from './core/touchKeyboard.js';
import { DockWindowPreviewPopup } from './core/windowPreviewPopup.js';

import { SlateOSAppsPanel } from './panels/appsPanel.js';
import { ClipboardHistoryPanel } from './panels/clipboardPanel.js';
import { FileSearchPanel } from './panels/fileSearchPanel.js';
import { PowerMenuPanel } from './panels/powerMenuPanel.js';
import { KeyboardShortcutsPanel } from './panels/shortcutsPanel.js';
import { SystemMonitorPanel } from './panels/systemMonitorPanel.js';
import { TaskManagerPanel } from './panels/taskManagerPanel.js';
import { WelcomePopup } from './panels/welcomePopup.js';

import { FileConverterPinwheel } from './features/fileConverterPinwheel.js';
import { PhoneWirelessPanel } from './features/phoneMirror.js';
import { QuickShareDropDown } from './features/quickSharePanel.js';
import { WindowTilingManager } from './features/windowTiling.js';

const SUPER_DOUBLE_TAP_MS = 550;
const SUPER_DEDUP_US = 80_000;
const AUTO_HIDE_DELAY_MS = 360;
const AUTO_HIDE_RECHECK_MS = 500;

const MODAL_PANEL_SHORTCUTS = [
    { key: 'toggle-system-monitor-shortcut', panelId: 'sysmon' },
    { key: 'toggle-file-search-shortcut', panelId: 'filesearch' },
    { key: 'toggle-task-manager-shortcut', panelId: 'taskmgr' },
    { key: 'toggle-clipboard-shortcut', panelId: 'clipboard' },
    { key: 'toggle-power-menu-shortcut', panelId: 'power' },
    { key: 'toggle-shortcuts-panel-shortcut', panelId: 'shortcuts' },
];

// Close priority order when pressing Super while a modal panel is open
const SUPER_DISMISS_ORDER = [
    'shortcuts',
    'power',
    'welcome',
    'wireless',
    'clipboard',
    'taskmgr',
    'filesearch',
    'sysmon',
];

function isWindowMaximized(win) {
    if (!win)
        return false;
    if (typeof win.is_maximized === 'function')
        return win.is_maximized();
    if (typeof win.get_maximize_flags === 'function')
        return win.get_maximize_flags() === Meta.MaximizeFlags.BOTH;
    if (typeof win.get_maximized === 'function')
        return win.get_maximized() === Meta.MaximizeFlags.BOTH;
    return Boolean(win.maximized_horizontally && win.maximized_vertically);
}

export default class SlateOSExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._repositionIdleId = 0;
        this._dateMenuMoveIdleId = 0;
        this._panelBgIdleId = 0;
        this._workspacesOpenIdleId = 0;
        this._welcomeDelayId = 0;
        this._welcomeShownThisSession = false;
        this._startupOverviewIdleId = 0;
        this._startupOverviewTimeoutId = 0;
        this._suppressStartupOverview = Boolean(Main.layoutManager._startingUp);
        this._dockAutoHide = false;
        this._dockRevealed = true;
        this._hasMaximizedWindow = false;
        this._dockHideDelayId = 0;
        this._autoHideTrigger = null;
        this._containerWidthForced = false;
        this._dateMenuOrigParent = null;
        this._dateMenuOrigIndex = 0;
        this._prevQuickSettingsBoxStyle = null;
        this._prevDateMenuBoxStyle = null;
        this._prevOverviewGroupStyle = null;
        this._prevOverlayKeyActionMode = null;
        this._origOverlayKeyId = 0;
        this._origShowApps = null;
        this._origToggleAppsPage = null;
        this._origStateAdjUpper = null;
        this._lastSuperOpenUs = 0;
        this._lastSuperEventUs = 0;
        this._lastFileConverterToggleUs = 0;
        this._lastSnapToggleUs = 0;
        this._panelToggleTimes = {};
        this._savedMediaKeyLogout = [];
        this._mediaKeysSettings = null;
        this._syncingShowApps = false;
        this._settingsSignalIds = [];
        this._panels = new Map();
        this._panelFactories = {};

        this._container = new St.Bin({
            name: 'slateOSContainer',
            style_class: 'slateos-container',
            reactive: true,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.END,
        });

        this._windowPreview = new DockWindowPreviewPopup({
            settings: this._settings,
            onHidden: () => {
                if (this._dockAutoHide && this._dockRevealed && this._hasMaximizedWindow)
                    this._scheduleAutoHideCheck();
            },
        });

        this._dash = new SlateOSDash(
            this._settings,
            this.path,
            () => this._scheduleReposition(),
            {
                onEnter: (app, item) => {
                    if (!this._isAnyPanelOpen() && !Main.overview.visible)
                        this._windowPreview?.onIconEnter(app, item);
                },
                onLeave: item => this._windowPreview?.onIconLeave(item),
                onInteract: () => this._windowPreview?.hideImmediate(),
            },
            {
                onNotify: opts => this._topOsdPill?.showPill(opts),
                onOpenWirelessSetup: () => this._openPhoneWirelessPanel(),
            }
        );
        this._container.set_child(this._dash);

        // Event-driven auto-hide hooks directly on the dock container (no continuous polling)
        this._container.connectObject(
            'notify::allocation', () => this._scheduleReposition(),
            'enter-event', () => {
                this._cancelAutoHideTimer();
                return Clutter.EVENT_PROPAGATE;
            },
            'leave-event', () => {
                if (this._dockAutoHide && this._dockRevealed && this._hasMaximizedWindow)
                    this._scheduleAutoHideCheck();
                return Clutter.EVENT_PROPAGATE;
            },
            this
        );

        this._dockAutoHide = this._readAutoHideSetting();
        this._dockRevealed = true;

        Main.layoutManager.addChrome(this._container, {
            affectsStruts: !this._dockAutoHide,
            trackFullscreen: true,
        });

        this._setupAutoHideTrigger();

        Main.uiGroup?.add_style_class_name('slateos-enabled');
        Main.panel?.add_style_class_name('slateos-transparent-panel');
        this._syncTopBarPills();
        this._lockScreen = new LockScreenManager();
        this._lockScreen.enable();
        this._watchMaximizedWindows();
        this._systemTheme = new SystemThemeManager(this.path);
        this._systemTheme.installFonts();
        this._syncSystemTheme();
        this._themeScheduler = new ThemeScheduler({ settings: this._settings });
        this._themeScheduler.enable();
        this._applyQuickSettingsStyle();
        this._applyDateMenuStyle();
        this._applyOverviewBackgroundStyle();
        this._moveDateMenuLeft();
        this._watchDateMenuPosition();

        // Hide the built-in overview dash so only our always-visible dock is shown
        this._overviewDash = Main.overview.dash;
        if (this._overviewDash) {
            this._overviewDash.hide();
            this._overviewDash.connectObject(
                'show', () => this._overviewDash.hide(),
                this
            );
        }

        // Unified lazy panel registry — panels instantiate on first open (zero idle startup actors)
        this._initPanelRegistry();

        // Hand pointer cursor on all dock icons, top bar buttons, menus, and panel buttons
        this._pointerCursor = new PointerCursorManager();
        this._pointerCursor.enable();
        this._pointerCursor.tagSubtree(this._container);

        // Compact Top-Center Status / OSD Pill replacing stock GNOME OSD popups
        this._topOsdPill = new TopBarOsdPill();
        this._topOsdPill.enable();

        // Radial File Converter Pinwheel (Drag file + Super + X)
        this._fileConverter = new FileConverterPinwheel({
            onNotify: opts => this._topOsdPill?.showPill(opts),
        });
        this._fileConverter.enable();

        // Drag-to-Top Android Quick Share Drop-Down Panel
        this._quickShare = new QuickShareDropDown({
            settings: this._settings,
            extensionPath: this.path,
            onNotify: opts => this._topOsdPill?.showPill(opts),
        });
        this._quickShare.enable();

        // Material 3 Snap Layouts / Window Tiling (Drag Window to Top or Super + Alt + Enter)
        this._windowTiling = new WindowTilingManager({
            settings: this._settings,
        });
        this._windowTiling.enable();

        // SlateOS / Pixel Touch On-Screen Keyboard
        this._touchKeyboard = new SlateOSTouchKeyboard({
            settings: this._settings,
            onVisibilityChanged: isOpen => {
                if (!this._container || this._isLockScreenMode())
                    return;
                if (isOpen)
                    this._container.visible = false;
                else
                    this._container.visible = !this._dockAutoHide || this._dockRevealed;
            },
        });
        this._touchKeyboard.enable();

        // Dynamic Material You Accent Engine (wallpaper-extracted or preset)
        this._accentTheme = new AccentThemeManager({
            settings: this._settings,
            onPaletteChanged: palette => {
                this._systemTheme?.setAccentPalette(palette);
                this._getPanel('sysmon', { create: false })?.setAccentColor(palette?.hex);
                this._topOsdPill?.setAccentColor(palette?.hex);
                this._fileConverter?.setAccentColor(palette?.hex);
                this._quickShare?.setAccentColor(palette?.hex);
                this._windowTiling?.setAccentColor(palette?.hex);
            },
        });
        this._accentTheme.enable();

        // Wire dock launcher button, Super key, and global utility shortcuts
        this._connectShowApps();
        this._disableNativeAppGrid();
        this._interceptSuperKey();
        this._bindRegisteredPanelShortcuts();
        this._bindFileConverterShortcut();
        this._bindSnapLayoutsShortcut();
        this._overrideSystemCtrlAltDelete();

        // Keep dock sized and centered on monitor / scale changes
        Main.layoutManager.connectObject(
            'monitors-changed', () => {
                this._updateGeometry();
                this._windowPreview?.hideImmediate();
                this._repositionOpenPanels();
                this._quickShare?.repositionIfOpen();
                this._windowTiling?.repositionIfOpen();
                this._touchKeyboard?.repositionIfOpen();
            },
            'startup-complete', () => {
                this._updateGeometry();
                this._handleStartupComplete();
            },
            this
        );

        this._themeContext = St.ThemeContext.get_for_stage(global.stage);
        this._themeContext.connectObject(
            'notify::scale-factor', () => {
                this._dash.applyIconGap();
                this._dash._styleAllItems();
                this._updateGeometry();
                this._windowPreview?.hideImmediate();
                this._repositionOpenPanels();
                this._quickShare?.repositionIfOpen();
                this._windowTiling?.repositionIfOpen();
                this._touchKeyboard?.repositionIfOpen();
            },
            this
        );

        // Live-react to Extensions Manager preference sliders & toggles
        this._settingsSignalIds.push(
            this._settings.connect('changed::dock-mode', () => {
                this._dash.applyDockMode();
                this._updateGeometry();
                this._windowPreview?.hideImmediate();
                this._repositionOpenPanels();
            }),
            this._settings.connect('changed::auto-hide-dock', () => {
                this._syncAutoHideMode();
            }),
            this._settings.connect('changed::dock-transparency', () => {
                this._dash.applyTransparency();
                this._windowPreview?.applyTransparency();
                this._applyPanelsTransparency();
                this._quickShare?.applyTransparency();
                this._windowTiling?.applyTransparency();
            }),
            this._settings.connect('changed::enable-panel-blur', () => {
                this._dash.applyTransparency();
                this._windowPreview?.applyTransparency();
                this._applyPanelsTransparency();
                this._quickShare?.applyTransparency();
                this._windowTiling?.applyTransparency();
                this._updateQuickSettingsBg();
                this._updateDateMenuBg();
            }),
            this._settings.connect('changed::enable-recent-apps-strip', () => {
                this._getPanel('apps', { create: false })?.refreshRecentStrip();
            }),
            this._settings.connect('changed::icon-gap', () => {
                this._dash.applyIconGap();
            }),
            this._settings.connect('changed::theme-mode', () => {
                this._syncSystemTheme();
                this._accentTheme?.refresh();
                this._dash?.applyThemeMode();
                this._updateQuickSettingsBg();
                this._updateDateMenuBg();
                this._updateOverviewBg();
                this._windowPreview?.applyTransparency();
                this._applyPanelsTransparency();
                this._quickShare?.applyTransparency();
                this._windowTiling?.applyTransparency();
            }),
            this._settings.connect('changed::accent-mode', () => {
                this._accentTheme?.refresh();
            }),
            this._settings.connect('changed::topbar-pills', () => {
                this._syncTopBarPills();
            }),
            this._settings.connect('changed::enable-window-previews', () => {
                this._windowPreview?.setEnabled(
                    this._settings.get_boolean('enable-window-previews')
                );
            }),
            this._settings.connect('changed::enable-clipboard-history', () => {
                const enabled = this._settings.get_boolean('enable-clipboard-history');
                const panel = this._getPanel('clipboard', { create: enabled });
                panel?.setTrackingEnabled(enabled);
            }),
            this._settings.connect('changed::enable-inline-calculator', () => {
                this._getPanel('filesearch', { create: false })?.setCalculatorEnabled(
                    this._settings.get_boolean('enable-inline-calculator')
                );
            }),
            this._settings.connect('changed::enable-touch-keyboard', () => {
                this._touchKeyboard?.setEnabled(
                    this._settings.get_boolean('enable-touch-keyboard')
                );
            }),
            this._settings.connect('changed::enable-snap-layouts', () => {
                this._windowTiling?.setEnabled(
                    this._settings.get_boolean('enable-snap-layouts')
                );
            }),
            this._settings.connect('changed::phone-always-show-button', () => {
                this._dash?.syncPhoneButtonVisibility();
            })
        );

        // Live-react to session mode transitions (user <-> unlock-dialog lock screen)
        Main.sessionMode.connectObject(
            'updated', () => this._onSessionModeUpdated(),
            this
        );

        this._updateGeometry();
        this._onSessionModeUpdated();
        if (this._dockAutoHide && this._hasMaximizedWindow)
            this._hideAutoHiddenDock({ immediate: true });
        if (!Main.layoutManager._startingUp)
            this._maybeShowWelcomePopup();
    }

    /* ========================================================================
     * Unified Lazy Panel Registry
     * ======================================================================== */

    _initPanelRegistry() {
        this._panels = new Map();
        this._panelFactories = {
            apps: () => new SlateOSAppsPanel({
                settings: this._settings,
                isCircularApp: app => this._dash?._isCircularApp(app) ?? false,
                getDockHeight: () => {
                    if (!this._container)
                        return 0;
                    const [, natHeight] = this._container.get_preferred_height(
                        Main.layoutManager.primaryMonitor?.width ?? -1
                    );
                    return natHeight || this._container.height || 0;
                },
                onOpenChanged: isOpen => {
                    this._syncShowAppsChecked(isOpen);
                    if (isOpen) {
                        this._windowPreview?.hideImmediate();
                        if (this._dockAutoHide)
                            this._showAutoHiddenDock();
                    } else {
                        this._lastSuperOpenUs = 0;
                        if (this._dockAutoHide && this._dockRevealed && this._hasMaximizedWindow)
                            this._scheduleAutoHideCheck();
                    }
                },
                onSuperTap: () => this._handleSuperTap(),
            }),
            sysmon: () => {
                const panel = new SystemMonitorPanel({
                    settings: this._settings,
                    onToggleShortcut: () => this._toggleRegisteredPanel('sysmon'),
                });
                if (this._accentTheme?.palette?.hex)
                    panel.setAccentColor(this._accentTheme.palette.hex);
                return panel;
            },
            filesearch: () => new FileSearchPanel({
                settings: this._settings,
                onToggleShortcut: () => this._toggleRegisteredPanel('filesearch'),
            }),
            taskmgr: () => new TaskManagerPanel({
                settings: this._settings,
                onToggleShortcut: () => this._toggleRegisteredPanel('taskmgr'),
            }),
            clipboard: () => {
                const panel = new ClipboardHistoryPanel({
                    settings: this._settings,
                    onToggleShortcut: () => this._toggleRegisteredPanel('clipboard'),
                });
                panel.setTrackingEnabled(
                    this._settings.get_boolean('enable-clipboard-history')
                );
                return panel;
            },
            wireless: () => new PhoneWirelessPanel({
                settings: this._settings,
                phoneMirror: this._dash?.phoneMirror ?? null,
            }),
            welcome: () => new WelcomePopup({
                settings: this._settings,
                extensionPath: this.path,
            }),
            power: () => new PowerMenuPanel({
                settings: this._settings,
                onToggleShortcut: () => this._toggleRegisteredPanel('power'),
            }),
            shortcuts: () => new KeyboardShortcutsPanel({
                settings: this._settings,
                onToggleShortcut: () => this._toggleRegisteredPanel('shortcuts'),
            }),
        };

        // Start lightweight background clipboard watcher immediately (its UI stays lazy until opened)
        if (this._settings.get_boolean('enable-clipboard-history'))
            this._getPanel('clipboard');
    }

    _getPanel(id, { create = true } = {}) {
        if (!this._panels)
            return null;
        if (this._panels.has(id))
            return this._panels.get(id);
        if (!create)
            return null;

        const factory = this._panelFactories?.[id];
        if (!factory)
            return null;

        const panel = factory();
        this._panels.set(id, panel);
        return panel;
    }

    _isAnyPanelOpen() {
        if (!this._panels)
            return false;
        for (const panel of this._panels.values()) {
            if (panel?.isOpen)
                return true;
        }
        return false;
    }

    _closeOtherPanels(exceptId = null, opts = { immediate: true }) {
        if (!this._panels)
            return;
        for (const [id, panel] of this._panels.entries()) {
            if (id !== exceptId && panel?.isOpen)
                panel.close(opts);
        }
    }

    _closeAllPanels(opts = { immediate: true }) {
        this._closeOtherPanels(null, opts);
    }

    _repositionOpenPanels() {
        if (!this._panels)
            return;
        for (const panel of this._panels.values())
            panel?.repositionIfOpen?.();
    }

    _applyPanelsTransparency() {
        if (!this._panels)
            return;
        for (const panel of this._panels.values())
            panel?.applyTransparency?.();
    }

    _destroyAllPanels() {
        if (!this._panels)
            return;
        for (const panel of this._panels.values())
            panel?.destroy?.();
        this._panels.clear();
        this._panelFactories = {};
    }

    _toggleRegisteredPanel(id) {
        if (this._isLockScreenMode())
            return;

        const nowUs = GLib.get_monotonic_time();
        const lastUs = this._panelToggleTimes[id] ?? 0;
        if (lastUs > 0 && (nowUs - lastUs) < SUPER_DEDUP_US)
            return;
        this._panelToggleTimes[id] = nowUs;

        const existing = this._getPanel(id, { create: false });
        if (existing?.isOpen) {
            existing.close();
            return;
        }

        this._windowPreview?.hideImmediate();
        this._closeOtherPanels(id, { immediate: true });
        this._getPanel(id)?.open();
    }

    _openPhoneWirelessPanel() {
        if (this._isLockScreenMode())
            return;
        this._windowPreview?.hideImmediate();
        this._closeOtherPanels('wireless', { immediate: true });
        this._getPanel('wireless')?.open();
    }

    /* ========================================================================
     * Event-Driven Auto-Hide Dock (Maximized Windows Only)
     * ======================================================================== */

    _readAutoHideSetting() {
        try {
            return Boolean(this._settings?.get_boolean('auto-hide-dock'));
        } catch {
            return false;
        }
    }

    _setupAutoHideTrigger() {
        this._autoHideTrigger = new St.Widget({
            name: 'slateOSAutoHideTrigger',
            reactive: true,
            opacity: 0,
            visible: this._dockAutoHide && !this._isLockScreenMode(),
        });

        const reveal = () => {
            if (this._dockAutoHide && !this._isLockScreenMode())
                this._showAutoHiddenDock();
            return Clutter.EVENT_PROPAGATE;
        };

        this._autoHideTrigger.connect('enter-event', reveal);
        this._autoHideTrigger.connect('motion-event', reveal);
        this._autoHideTrigger.connect('touch-event', (_actor, event) => {
            if (event.type() === Clutter.EventType.TOUCH_BEGIN)
                reveal();
            return Clutter.EVENT_PROPAGATE;
        });

        Main.layoutManager.addChrome(this._autoHideTrigger, {
            affectsStruts: false,
            trackFullscreen: true,
        });
        this._positionAutoHideTrigger();
    }

    _positionAutoHideTrigger() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || !this._autoHideTrigger)
            return;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const triggerH = Math.max(2, Math.round(3 * scaleFactor));
        this._autoHideTrigger.set_position(monitor.x, monitor.y + monitor.height - triggerH);
        this._autoHideTrigger.set_size(monitor.width, triggerH);
    }

    _syncAutoHideMode() {
        const enabled = this._readAutoHideSetting();
        if (enabled === this._dockAutoHide)
            return;

        this._dockAutoHide = enabled;
        this._cancelAutoHideTimer();

        if (this._container) {
            Main.layoutManager.removeChrome(this._container);
            Main.layoutManager.addChrome(this._container, {
                affectsStruts: !enabled,
                trackFullscreen: true,
            });
        }

        if (this._autoHideTrigger) {
            this._autoHideTrigger.visible = enabled && !this._isLockScreenMode();
            this._positionAutoHideTrigger();
        }

        this._updateGeometry();

        if (enabled) {
            if (this._shouldKeepDockVisible())
                this._showAutoHiddenDock();
            else
                this._hideAutoHiddenDock({ immediate: false });
        } else {
            this._dockRevealed = true;
            if (this._container) {
                this._container.remove_all_transitions();
                this._container.translation_y = 0;
                this._container.opacity = 255;
                this._container.visible = !this._isLockScreenMode() && !this._touchKeyboard?.isOpen;
            }
            Main.layoutManager._queueUpdateRegions?.();
        }
    }

    _cancelAutoHideTimer() {
        if (this._dockHideDelayId) {
            GLib.Source.remove(this._dockHideDelayId);
            this._dockHideDelayId = 0;
        }
    }

    _hasActiveDockPopupOrDrag() {
        if (this._dash?._phoneMenu?.isOpen || this._dash?._draggedItem || this._dash?._dragPlaceholder)
            return true;

        if (this._dash?._box) {
            for (const child of this._dash._box.get_children()) {
                if (child.child?._menu?.isOpen)
                    return true;
            }
        }
        return false;
    }

    _isPointerInDockZone() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || !this._container)
            return false;

        const [px, py] = global.get_pointer();
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const bottomEdgeTop = monitor.y + monitor.height - Math.max(4, Math.round(4 * scaleFactor));
        if (px >= monitor.x && px <= monitor.x + monitor.width && py >= bottomEdgeTop)
            return true;

        if (this._container.visible) {
            const [cx, cy] = this._container.get_transformed_position();
            const [cw, ch] = this._container.get_transformed_size();
            const topGrace = Math.round(12 * scaleFactor);
            const sideGrace = Math.round(10 * scaleFactor);
            if (cw > 0 && ch > 0 &&
                px >= cx - sideGrace && px <= cx + cw + sideGrace &&
                py >= cy - topGrace && py <= monitor.y + monitor.height) {
                return true;
            }
        }

        return false;
    }

    _shouldKeepDockVisible() {
        if (!this._dockAutoHide)
            return true;
        if (this._isLockScreenMode() || this._touchKeyboard?.isOpen)
            return false;

        // Only auto-hide when a normal window is maximized on the primary monitor
        if (!this._hasMaximizedWindow)
            return true;

        const appsPanel = this._getPanel('apps', { create: false });
        if (appsPanel?.isOpen || Main.overview.visible || this._windowPreview?.isOpen)
            return true;

        if (this._hasActiveDockPopupOrDrag())
            return true;

        return this._isPointerInDockZone();
    }

    _scheduleAutoHideCheck(delayMs = AUTO_HIDE_DELAY_MS) {
        if (!this._dockAutoHide || !this._dockRevealed || !this._hasMaximizedWindow)
            return;

        this._cancelAutoHideTimer();
        this._dockHideDelayId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delayMs, () => {
            this._dockHideDelayId = 0;
            if (!this._dockAutoHide || !this._dockRevealed || !this._hasMaximizedWindow)
                return GLib.SOURCE_REMOVE;

            if (!this._shouldKeepDockVisible()) {
                this._hideAutoHiddenDock({ immediate: false });
            } else if (this._hasActiveDockPopupOrDrag()) {
                // Re-check once a native right-click menu or drag ends (zero polling while idle)
                this._scheduleAutoHideCheck(AUTO_HIDE_RECHECK_MS);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _showAutoHiddenDock() {
        if (!this._dockAutoHide || !this._container || this._isLockScreenMode() || this._touchKeyboard?.isOpen)
            return;

        const monitor = Main.layoutManager.primaryMonitor;
        if (monitor?.inFullscreen)
            return;

        this._cancelAutoHideTimer();

        if (!this._dockRevealed || !this._container.visible) {
            this._dockRevealed = true;
            this._repositionDock();

            const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const [, natH] = this._container.get_preferred_height(
                this._dash?.isFloating() ? -1 : (monitor?.width ?? -1)
            );
            const slideDist = Math.round((natH || 64 * scaleFactor) + 8 * scaleFactor);

            this._container.remove_all_transitions();
            this._container.visible = true;
            this._container.translation_y = slideDist;
            this._container.opacity = 0;

            Main.uiGroup.set_child_above_sibling(this._container, null);
            Main.layoutManager._queueUpdateRegions?.();

            this._container.ease({
                translation_y: 0,
                opacity: 255,
                duration: 190,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => {
                    Main.layoutManager._queueUpdateRegions?.();
                    if (this._dockAutoHide && this._dockRevealed && this._hasMaximizedWindow &&
                        !this._isPointerInDockZone())
                        this._scheduleAutoHideCheck();
                },
            });
        }
    }

    _hideAutoHiddenDock({ immediate = false } = {}) {
        if (!this._container)
            return;

        this._cancelAutoHideTimer();
        this._dockRevealed = false;
        this._windowPreview?.hideImmediate();
        this._container.remove_all_transitions();

        if (immediate) {
            this._container.translation_y = 0;
            this._container.opacity = 0;
            this._container.visible = false;
            Main.layoutManager._queueUpdateRegions?.();
            return;
        }

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const monitor = Main.layoutManager.primaryMonitor;
        const [, natH] = this._container.get_preferred_height(
            this._dash?.isFloating() ? -1 : (monitor?.width ?? -1)
        );
        const slideDist = Math.round((natH || 64 * scaleFactor) + 8 * scaleFactor);

        this._container.ease({
            translation_y: slideDist,
            opacity: 0,
            duration: 160,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                if (this._dockAutoHide && !this._dockRevealed && this._container) {
                    this._container.visible = false;
                    this._container.translation_y = 0;
                    Main.layoutManager._queueUpdateRegions?.();
                }
            },
        });
    }

    /* ========================================================================
     * Startup, Session Mode, & Maximized Window Tracking
     * ======================================================================== */

    _activateFirstWorkspaceAndHideOverview() {
        try {
            const firstWorkspace = global.workspace_manager.get_workspace_by_index(0);
            if (firstWorkspace && global.workspace_manager.get_active_workspace() !== firstWorkspace)
                firstWorkspace.activate(global.get_current_time());
        } catch {
            // Ignore workspace switch errors during startup
        }

        if (Main.overview.visible || Main.overview._shown)
            Main.overview.hide();
    }

    _handleStartupComplete() {
        if (!this._suppressStartupOverview) {
            this._maybeShowWelcomePopup();
            return;
        }

        this._activateFirstWorkspaceAndHideOverview();

        if (!this._startupOverviewIdleId) {
            this._startupOverviewIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._startupOverviewIdleId = 0;
                if (this._suppressStartupOverview)
                    this._activateFirstWorkspaceAndHideOverview();
                this._maybeShowWelcomePopup();
                return GLib.SOURCE_REMOVE;
            });
        }

        if (this._startupOverviewTimeoutId) {
            GLib.Source.remove(this._startupOverviewTimeoutId);
            this._startupOverviewTimeoutId = 0;
        }
        this._startupOverviewTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => {
            this._startupOverviewTimeoutId = 0;
            this._suppressStartupOverview = false;
            return GLib.SOURCE_REMOVE;
        });
    }

    _maybeShowWelcomePopup() {
        if (this._welcomeShownThisSession || this._welcomeDelayId || !this._settings)
            return;
        if (this._isLockScreenMode() || Main.layoutManager._startingUp)
            return;

        let shouldShow = false;
        try {
            shouldShow = this._settings.get_boolean('show-welcome-popup');
        } catch {
            shouldShow = false;
        }
        if (!shouldShow)
            return;

        this._welcomeDelayId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 450, () => {
            this._welcomeDelayId = 0;
            if (!this._settings || this._isLockScreenMode())
                return GLib.SOURCE_REMOVE;
            if (this._welcomeShownThisSession || !this._settings.get_boolean('show-welcome-popup'))
                return GLib.SOURCE_REMOVE;

            this._welcomeShownThisSession = true;
            this._getPanel('welcome')?.open();
            return GLib.SOURCE_REMOVE;
        });
    }

    _syncTopBarPills() {
        if (!Main.panel || !this._settings)
            return;
        if (this._settings.get_boolean('topbar-pills'))
            Main.panel.add_style_class_name('slateos-topbar-pills');
        else
            Main.panel.remove_style_class_name('slateos-topbar-pills');
    }

    _isLockScreenMode() {
        return Boolean(
            Main.sessionMode.isLocked ||
            Main.sessionMode.currentMode === 'unlock-dialog'
        );
    }

    _onSessionModeUpdated() {
        if (this._isLockScreenMode()) {
            this._topOsdPill?.hide();
            this._fileConverter?.close();
            this._quickShare?.close({ immediate: true });
            this._windowTiling?.close({ immediate: true });
            this._touchKeyboard?.close({ immediate: true });
            this._windowPreview?.hideImmediate();
            this._closeAllPanels({ immediate: true });
            if (this._container)
                this._container.visible = false;
            if (this._autoHideTrigger)
                this._autoHideTrigger.visible = false;
            Main.panel?.remove_style_class_name('slateos-panel-maximized');
            this._lockScreen?.syncActiveDialog();
        } else {
            if (this._autoHideTrigger)
                this._autoHideTrigger.visible = this._dockAutoHide;
            if (this._container)
                this._container.visible = (!this._dockAutoHide || this._dockRevealed) && !this._touchKeyboard?.isOpen;
            if (this._prevOverlayKeyActionMode !== null) {
                Main.wm.allowKeybinding(
                    'overlay-key',
                    this._prevOverlayKeyActionMode | Shell.ActionMode.POPUP
                );
            }
            this._updateGeometry();
            this._updatePanelBackground();
            this._moveDateMenuLeft();
            this._themeScheduler?.syncNow();
            this._maybeShowWelcomePopup();
        }
    }

    _watchMaximizedWindows() {
        const update = () => this._schedulePanelBgUpdate();

        global.window_manager.connectObject(
            'size-change', update,
            'size-changed', update,
            'minimize', update,
            'unminimize', update,
            'map', update,
            'destroy', update,
            'switch-workspace', update,
            this
        );

        global.workspace_manager.connectObject(
            'active-workspace-changed', update,
            this
        );

        global.display.connectObject(
            'window-entered-monitor', update,
            'window-left-monitor', update,
            'restacked', update,
            this
        );

        this._updatePanelBackground();
    }

    _schedulePanelBgUpdate() {
        if (this._panelBgIdleId)
            return;

        this._panelBgIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._panelBgIdleId = 0;
            this._updatePanelBackground();
            return GLib.SOURCE_REMOVE;
        });
    }

    _updatePanelBackground() {
        if (!Main.panel)
            return;

        let hasMaximized = false;

        if (!Main.overview.visible) {
            const workspace = global.workspace_manager.get_active_workspace();
            const primaryMonitor = Main.layoutManager.primaryIndex;

            if (workspace) {
                for (const win of workspace.list_windows()) {
                    if (!win || win.minimized)
                        continue;
                    if (win.window_type !== Meta.WindowType.NORMAL)
                        continue;
                    if (win.get_monitor() !== primaryMonitor)
                        continue;
                    if (typeof win.showing_on_its_workspace === 'function' &&
                        !win.showing_on_its_workspace())
                        continue;

                    if (isWindowMaximized(win)) {
                        hasMaximized = true;
                        break;
                    }
                }
            }
        }

        this._hasMaximizedWindow = hasMaximized;

        if (hasMaximized)
            Main.panel.add_style_class_name('slateos-panel-maximized');
        else
            Main.panel.remove_style_class_name('slateos-panel-maximized');

        if (this._dockAutoHide && !this._isLockScreenMode() && !this._touchKeyboard?.isOpen) {
            if (!hasMaximized) {
                this._showAutoHiddenDock();
            } else if (this._dockRevealed) {
                if (this._shouldKeepDockVisible())
                    this._scheduleAutoHideCheck();
                else
                    this._hideAutoHiddenDock({ immediate: false });
            }
        }
    }

    /* ========================================================================
     * Theme, Top Bar, Quick Settings, Date Menu, & Overview Styling
     * ======================================================================== */

    _getThemeMode() {
        return this._settings?.get_string('theme-mode') === 'light' ? 'light' : 'dark';
    }

    _getThemeSurfaceHex() {
        return this._getThemeMode() === 'light' ? '#f7f7f7' : '#1a1a1a';
    }

    _getThemeSurfaceRgba(alpha) {
        const rgb = this._getThemeMode() === 'light' ? '247, 247, 247' : '26, 26, 26';
        return `rgba(${rgb}, ${alpha.toFixed(2)})`;
    }

    _syncSystemTheme() {
        if (!this._settings || !this._systemTheme)
            return;

        const mode = this._getThemeMode();
        const isLight = mode === 'light';
        this._systemTheme.apply(mode);

        if (isLight) {
            Main.uiGroup?.remove_style_class_name('slateos-dark-shell');
            Main.uiGroup?.add_style_class_name('slateos-light-theme');
            Main.panel?.add_style_class_name('slateos-light-theme');
            Main.layoutManager?.screenShieldGroup?.add_style_class_name('slateos-light-theme');
        } else {
            Main.uiGroup?.remove_style_class_name('slateos-light-theme');
            Main.panel?.remove_style_class_name('slateos-light-theme');
            Main.layoutManager?.screenShieldGroup?.remove_style_class_name('slateos-light-theme');
            Main.uiGroup?.add_style_class_name('slateos-dark-shell');
        }

        this._lockScreen?.setLightMode?.(isLight);
    }

    _isPanelBlurEnabled() {
        try {
            return Boolean(this._settings?.get_boolean('enable-panel-blur'));
        } catch {
            return false;
        }
    }

    _updateQuickSettingsBg() {
        const qsMenu = Main.panel?.statusArea?.quickSettings?.menu;
        if (!qsMenu?.box)
            return;
        qsMenu.box.set_style(`background-color: ${this._getThemeSurfaceRgba(0.9)};`);
        applyPanelBlur(qsMenu.box, this._isPanelBlurEnabled(), { radius: 24 });
    }

    _applyQuickSettingsStyle() {
        const qsMenu = Main.panel?.statusArea?.quickSettings?.menu;
        if (!qsMenu?.box)
            return;

        qsMenu.actor?.add_style_class_name('slateos-qs-root');
        this._prevQuickSettingsBoxStyle = qsMenu.box.get_style();
        qsMenu.box.add_style_class_name('slateos-quick-settings');
        this._updateQuickSettingsBg();
    }

    _restoreQuickSettingsStyle() {
        const qsMenu = Main.panel?.statusArea?.quickSettings?.menu;
        if (!qsMenu?.box)
            return;

        applyPanelBlur(qsMenu.box, false);
        qsMenu.actor?.remove_style_class_name('slateos-qs-root');
        qsMenu.box.remove_style_class_name('slateos-quick-settings');
        qsMenu.box.set_style(this._prevQuickSettingsBoxStyle ?? null);
        this._prevQuickSettingsBoxStyle = null;
    }

    _updateDateMenuBg() {
        const dateMenu = Main.panel?.statusArea?.dateMenu?.menu;
        if (!dateMenu?.box)
            return;
        dateMenu.box.set_style(`background-color: ${this._getThemeSurfaceRgba(0.9)};`);
        applyPanelBlur(dateMenu.box, this._isPanelBlurEnabled(), { radius: 24 });
    }

    _applyDateMenuStyle() {
        const dateMenu = Main.panel?.statusArea?.dateMenu?.menu;
        if (!dateMenu?.box)
            return;

        dateMenu.actor?.add_style_class_name('slateos-date-root');
        this._prevDateMenuBoxStyle = dateMenu.box.get_style();
        dateMenu.box.add_style_class_name('slateos-date-menu');
        this._updateDateMenuBg();
    }

    _restoreDateMenuStyle() {
        const dateMenu = Main.panel?.statusArea?.dateMenu?.menu;
        if (!dateMenu?.box)
            return;

        applyPanelBlur(dateMenu.box, false);
        dateMenu.actor?.remove_style_class_name('slateos-date-root');
        dateMenu.box.remove_style_class_name('slateos-date-menu');
        dateMenu.box.set_style(this._prevDateMenuBoxStyle ?? null);
        this._prevDateMenuBoxStyle = null;
    }

    _updateOverviewBg() {
        const overviewGroup = Main.layoutManager?.overviewGroup;
        if (!overviewGroup)
            return;
        overviewGroup.set_style(`background-color: ${this._getThemeSurfaceHex()};`);
    }

    _applyOverviewBackgroundStyle() {
        const overviewGroup = Main.layoutManager?.overviewGroup;
        if (!overviewGroup)
            return;

        this._prevOverviewGroupStyle = overviewGroup.get_style();
        overviewGroup.add_style_class_name('slateos-overview-bg');
        this._updateOverviewBg();
    }

    _restoreOverviewBackgroundStyle() {
        const overviewGroup = Main.layoutManager?.overviewGroup;
        if (!overviewGroup)
            return;

        overviewGroup.remove_style_class_name('slateos-overview-bg');
        overviewGroup.set_style(this._prevOverviewGroupStyle ?? null);
        this._prevOverviewGroupStyle = null;
    }

    _openWorkspacesView() {
        if (this._workspacesOpenIdleId) {
            GLib.Source.remove(this._workspacesOpenIdleId);
            this._workspacesOpenIdleId = 0;
        }
        if (this._welcomeDelayId) {
            GLib.Source.remove(this._welcomeDelayId);
            this._welcomeDelayId = 0;
        }
        if (this._startupOverviewIdleId) {
            GLib.Source.remove(this._startupOverviewIdleId);
            this._startupOverviewIdleId = 0;
        }
        if (this._startupOverviewTimeoutId) {
            GLib.Source.remove(this._startupOverviewTimeoutId);
            this._startupOverviewTimeoutId = 0;
        }
        this._suppressStartupOverview = false;

        this._workspacesOpenIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._workspacesOpenIdleId = 0;

            if (this._isLockScreenMode())
                return GLib.SOURCE_REMOVE;

            if (this._overviewDash?.showAppsButton)
                this._overviewDash.showAppsButton.checked = false;

            if (!Main.overview.visible)
                Main.overview.show(OverviewControls.ControlsState.WINDOW_PICKER);

            return GLib.SOURCE_REMOVE;
        });
    }

    _watchDateMenuPosition() {
        const scheduleMove = (_box, child) => {
            if (this._isLockScreenMode())
                return;

            const container = Main.panel?.statusArea?.dateMenu?.container;
            if (!container || child !== container || this._dateMenuMoveIdleId)
                return;

            this._dateMenuMoveIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                this._dateMenuMoveIdleId = 0;
                if (!this._isLockScreenMode())
                    this._moveDateMenuLeft();
                return GLib.SOURCE_REMOVE;
            });
        };

        Main.panel?._centerBox?.connectObject('child-added', scheduleMove, this);
        Main.panel?._rightBox?.connectObject('child-added', scheduleMove, this);
    }

    _moveDateMenuLeft() {
        if (this._isLockScreenMode())
            return;

        const container = Main.panel?.statusArea?.dateMenu?.container;
        const leftBox = Main.panel?._leftBox;
        if (!container || !leftBox)
            return;

        const currentParent = container.get_parent();
        if (currentParent === leftBox) {
            if (leftBox.get_child_at_index(0) !== container)
                leftBox.set_child_at_index(container, 0);
            return;
        }

        if (!this._dateMenuOrigParent && currentParent) {
            this._dateMenuOrigParent = currentParent;
            const idx = currentParent.get_children().indexOf(container);
            this._dateMenuOrigIndex = idx >= 0 ? idx : 0;
        }

        if (currentParent)
            currentParent.remove_child(container);

        leftBox.insert_child_at_index(container, 0);
    }

    _restoreDateMenu() {
        const container = Main.panel?.statusArea?.dateMenu?.container;
        const targetParent = this._dateMenuOrigParent ?? Main.panel?._centerBox;
        if (!container || !targetParent)
            return;

        const currentParent = container.get_parent();
        if (currentParent === targetParent)
            return;

        if (currentParent)
            currentParent.remove_child(container);

        const maxIndex = targetParent.get_n_children();
        const index = Math.max(0, Math.min(this._dateMenuOrigIndex, maxIndex));
        targetParent.insert_child_at_index(container, index);
    }

    /* ========================================================================
     * Show Apps, Native App Grid Override, & Global Shortcuts
     * ======================================================================== */

    _syncShowAppsChecked(isOpen) {
        const dockShowApps = this._dash?.showAppsButton;
        if (!dockShowApps)
            return;

        this._syncingShowApps = true;
        try {
            dockShowApps.checked = isOpen;
        } finally {
            this._syncingShowApps = false;
        }
    }

    _connectShowApps() {
        const dockShowApps = this._dash.showAppsButton;
        if (!dockShowApps)
            return;

        dockShowApps.connectObject(
            'notify::checked', () => {
                if (this._syncingShowApps)
                    return;

                if (dockShowApps.checked)
                    this._getPanel('apps')?.open();
                else
                    this._getPanel('apps', { create: false })?.close();
            },
            this
        );

        Main.overview.connectObject(
            'showing', () => {
                this._windowPreview?.hideImmediate();
                this._windowTiling?.close({ immediate: true });
                const appsPanel = this._getPanel('apps', { create: false });
                if (appsPanel?.isOpen)
                    appsPanel.close();
                this._closeOtherPanels('apps', { immediate: true });
                if (this._dockAutoHide)
                    this._showAutoHiddenDock();
                this._schedulePanelBgUpdate();
            },
            'shown', () => {
                if (this._suppressStartupOverview) {
                    this._suppressStartupOverview = false;
                    this._activateFirstWorkspaceAndHideOverview();
                }
            },
            'hiding', () => this._schedulePanelBgUpdate(),
            'hidden', () => {
                this._schedulePanelBgUpdate();
                if (this._dockAutoHide && this._dockRevealed && this._hasMaximizedWindow)
                    this._scheduleAutoHideCheck();
            },
            this
        );
    }

    _disableNativeAppGrid() {
        const controls = Main.overview?._overview?._controls;

        if (typeof Main.overview?.showApps === 'function') {
            this._origShowApps = Main.overview.showApps;
            Main.overview.showApps = () => {
                this._getPanel('apps')?.open();
            };
        }

        if (!controls)
            return;

        if (controls._stateAdjustment) {
            this._origStateAdjUpper = controls._stateAdjustment.upper;
            const maxState = OverviewControls.ControlsState.WINDOW_PICKER;
            if (controls._stateAdjustment.value > maxState)
                controls._stateAdjustment.value = maxState;
            controls._stateAdjustment.upper = maxState;
        }

        if (typeof controls._toggleAppsPage === 'function') {
            this._origToggleAppsPage = controls._toggleAppsPage;
            controls._toggleAppsPage = () => {
                this._getPanel('apps')?.toggle();
            };
        }

        const overviewShowApps = this._overviewDash?.showAppsButton;
        if (overviewShowApps) {
            overviewShowApps.checked = false;
            overviewShowApps.connectObject(
                'notify::checked', () => {
                    if (overviewShowApps.checked)
                        overviewShowApps.checked = false;
                },
                this
            );
        }

        if (controls._appDisplay) {
            controls._appDisplay.hide();
            controls._appDisplay.connectObject(
                'show', () => controls._appDisplay.hide(),
                this
            );
        }
    }

    _restoreNativeAppGrid() {
        if (this._origShowApps) {
            Main.overview.showApps = this._origShowApps;
            this._origShowApps = null;
        }

        const controls = Main.overview?._overview?._controls;
        if (controls) {
            if (this._origToggleAppsPage) {
                controls._toggleAppsPage = this._origToggleAppsPage;
                this._origToggleAppsPage = null;
            }

            if (controls._stateAdjustment && this._origStateAdjUpper !== null) {
                controls._stateAdjustment.upper = this._origStateAdjUpper;
                this._origStateAdjUpper = null;
            }

            if (controls._appDisplay) {
                controls._appDisplay.disconnectObject(this);
                controls._appDisplay.show();
            }
        }
    }

    _interceptSuperKey() {
        this._prevOverlayKeyActionMode =
            Main.wm._allowedKeybindings?.['overlay-key'] ??
            (Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW);

        Main.wm.allowKeybinding(
            'overlay-key',
            this._prevOverlayKeyActionMode | Shell.ActionMode.POPUP
        );

        this._origOverlayKeyId = GObject.signal_handler_find(global.display, {
            signalId: 'overlay-key',
        });

        if (this._origOverlayKeyId)
            GObject.signal_handler_block(global.display, this._origOverlayKeyId);

        global.display.connectObject(
            'overlay-key', () => this._handleSuperTap(),
            this
        );
    }

    _bindRegisteredPanelShortcuts() {
        for (const { key, panelId } of MODAL_PANEL_SHORTCUTS) {
            Main.wm.addKeybinding(
                key,
                this._settings,
                Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
                () => this._toggleRegisteredPanel(panelId)
            );
        }
    }

    _unbindRegisteredPanelShortcuts() {
        for (const { key } of MODAL_PANEL_SHORTCUTS) {
            try {
                Main.wm.removeKeybinding(key);
            } catch {
                // Keybinding already removed
            }
        }
    }

    _bindFileConverterShortcut() {
        Main.wm.addKeybinding(
            'toggle-file-converter-shortcut',
            this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._triggerFileConverter()
        );
    }

    _unbindFileConverterShortcut() {
        try {
            Main.wm.removeKeybinding('toggle-file-converter-shortcut');
        } catch {
            // Keybinding already removed
        }
    }

    _triggerFileConverter() {
        if (this._isLockScreenMode() || !this._fileConverter)
            return;

        const nowUs = GLib.get_monotonic_time();
        if (this._lastFileConverterToggleUs > 0 && (nowUs - this._lastFileConverterToggleUs) < SUPER_DEDUP_US)
            return;
        this._lastFileConverterToggleUs = nowUs;

        this._windowPreview?.hideImmediate();
        this._fileConverter.triggerAtCursor();
    }

    _bindSnapLayoutsShortcut() {
        Main.wm.addKeybinding(
            'toggle-snap-layouts-shortcut',
            this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.POPUP,
            () => this._toggleSnapLayouts()
        );
    }

    _unbindSnapLayoutsShortcut() {
        try {
            Main.wm.removeKeybinding('toggle-snap-layouts-shortcut');
        } catch {
            // Keybinding already removed
        }
    }

    _toggleSnapLayouts() {
        if (this._isLockScreenMode() || !this._windowTiling)
            return;

        const nowUs = GLib.get_monotonic_time();
        if (this._lastSnapToggleUs > 0 && (nowUs - this._lastSnapToggleUs) < SUPER_DEDUP_US)
            return;
        this._lastSnapToggleUs = nowUs;

        if (this._windowTiling.isOpen) {
            this._windowTiling.close();
            return;
        }

        this._windowPreview?.hideImmediate();
        this._closeAllPanels({ immediate: true });
        this._windowTiling.toggleForFocusedWindow();
    }

    _overrideSystemCtrlAltDelete() {
        this._savedMediaKeyLogout = [];
        try {
            const schemaSource = Gio.SettingsSchemaSource.get_default();
            const schema = schemaSource?.lookup('org.gnome.settings-daemon.plugins.media-keys', true);
            if (!schema)
                return;

            const mediaKeys = new Gio.Settings({ settings_schema: schema });
            this._mediaKeysSettings = mediaKeys;

            const isCtrlAltDelete = accel => {
                if (!accel || typeof accel !== 'string')
                    return false;
                const norm = accel.toLowerCase().replace(/\s+/g, '');
                return (
                    norm === '<control><alt>delete' ||
                    norm === '<ctrl><alt>delete' ||
                    norm === '<primary><alt>delete' ||
                    norm === '<alt><control>delete' ||
                    norm === '<alt><ctrl>delete'
                );
            };

            for (const key of ['logout', 'logout-static']) {
                if (!schema.has_key(key))
                    continue;

                const typeStr = schema.get_key(key).get_value_type().dup_string();
                const prevUserValue = mediaKeys.get_user_value(key);

                if (typeStr === 'as') {
                    const current = mediaKeys.get_strv(key);
                    if (current.some(isCtrlAltDelete)) {
                        this._savedMediaKeyLogout.push({ key, prevUserValue });
                        mediaKeys.set_strv(key, current.filter(a => !isCtrlAltDelete(a)));
                    }
                } else if (typeStr === 's') {
                    const current = mediaKeys.get_string(key);
                    if (isCtrlAltDelete(current)) {
                        this._savedMediaKeyLogout.push({ key, prevUserValue });
                        mediaKeys.set_string(key, '');
                    }
                }
            }
        } catch (e) {
            console.warn(`[SlateOS] Could not override media-keys logout shortcut: ${e.message}`);
        }
    }

    _restoreSystemCtrlAltDelete() {
        if (!this._mediaKeysSettings || !this._savedMediaKeyLogout)
            return;

        try {
            for (const { key, prevUserValue } of this._savedMediaKeyLogout) {
                if (prevUserValue)
                    this._mediaKeysSettings.set_value(key, prevUserValue);
                else
                    this._mediaKeysSettings.reset(key);
            }
        } catch {
            // Ignore restore errors during shutdown
        }

        this._savedMediaKeyLogout = [];
        this._mediaKeysSettings = null;
    }

    _handleSuperTap() {
        if (this._isLockScreenMode())
            return;

        const nowUs = GLib.get_monotonic_time();
        if (this._lastSuperEventUs > 0 && (nowUs - this._lastSuperEventUs) < SUPER_DEDUP_US)
            return;
        this._lastSuperEventUs = nowUs;

        this._windowPreview?.hideImmediate();

        if (this._windowTiling?.isOpen) {
            this._lastSuperOpenUs = 0;
            this._windowTiling.close();
            return;
        }

        for (const id of SUPER_DISMISS_ORDER) {
            const panel = this._getPanel(id, { create: false });
            if (panel?.isOpen) {
                this._lastSuperOpenUs = 0;
                panel.close();
                return;
            }
        }

        if (Main.overview.visible) {
            this._lastSuperOpenUs = 0;
            Main.overview.hide();
            return;
        }

        const appsPanel = this._getPanel('apps');
        if (appsPanel?.isOpen) {
            const isDoubleTap =
                this._lastSuperOpenUs > 0 &&
                (nowUs - this._lastSuperOpenUs) / 1000 <= SUPER_DOUBLE_TAP_MS;

            this._lastSuperOpenUs = 0;

            if (isDoubleTap) {
                appsPanel.close({ immediate: true });
                this._openWorkspacesView();
            } else {
                appsPanel.close();
            }
            return;
        }

        appsPanel?.open();
        if (appsPanel?.isOpen)
            this._lastSuperOpenUs = GLib.get_monotonic_time();
    }

    _restoreSuperKey() {
        global.display.disconnectObject(this);

        if (this._origOverlayKeyId) {
            if (GObject.signal_handler_is_connected(global.display, this._origOverlayKeyId))
                GObject.signal_handler_unblock(global.display, this._origOverlayKeyId);
            this._origOverlayKeyId = 0;
        }

        if (this._prevOverlayKeyActionMode !== null) {
            Main.wm.allowKeybinding('overlay-key', this._prevOverlayKeyActionMode);
            this._prevOverlayKeyActionMode = null;
        }
    }

    /* ========================================================================
     * Dock Geometry & Positioning
     * ======================================================================== */

    _updateGeometry() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || !this._dash || !this._container)
            return;

        const floating = this._dash.isFloating();
        this._container.x_align = floating
            ? Clutter.ActorAlign.CENTER
            : Clutter.ActorAlign.FILL;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const maxWidth = floating
            ? Math.max(200, Math.floor(monitor.width * 0.94))
            : monitor.width;
        const maxHeight = Math.floor(
            Math.min(monitor.height * 0.14, 112 * scaleFactor)
        );
        this._dash.setMaxSize(maxWidth, Math.max(80 * scaleFactor, maxHeight));
        this._scheduleReposition();
    }

    _scheduleReposition() {
        if (this._repositionIdleId)
            return;

        this._repositionIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._repositionIdleId = 0;
            this._repositionDock();
            return GLib.SOURCE_REMOVE;
        });
    }

    _repositionDock() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || !this._container || !this._dash)
            return;

        const floating = this._dash.isFloating();

        if (floating) {
            if (this._containerWidthForced) {
                this._container.set_width(-1);
                this._containerWidthForced = false;
            }

            const [, natWidth] = this._container.get_preferred_width(-1);
            const clampedWidth = Math.min(natWidth, monitor.width);
            const [, natHeight] = this._container.get_preferred_height(clampedWidth);

            const targetX = monitor.x + Math.round((monitor.width - clampedWidth) / 2);
            const targetY = monitor.y + monitor.height - natHeight;

            if (this._container.x !== targetX || this._container.y !== targetY)
                this._container.set_position(targetX, targetY);
        } else {
            if (!this._containerWidthForced || this._container.width !== monitor.width) {
                this._container.set_width(monitor.width);
                this._containerWidthForced = true;
            }

            const [, natHeight] = this._container.get_preferred_height(monitor.width);
            const targetX = monitor.x;
            const targetY = monitor.y + monitor.height - natHeight;

            if (this._container.x !== targetX || this._container.y !== targetY)
                this._container.set_position(targetX, targetY);
        }

        this._positionAutoHideTrigger();
    }

    /* ========================================================================
     * Cleanup & Disable
     * ======================================================================== */

    disable() {
        this._cancelAutoHideTimer();

        for (const prop of [
            '_repositionIdleId',
            '_dateMenuMoveIdleId',
            '_panelBgIdleId',
            '_workspacesOpenIdleId',
            '_welcomeDelayId',
            '_startupOverviewIdleId',
            '_startupOverviewTimeoutId',
        ]) {
            if (this[prop]) {
                GLib.Source.remove(this[prop]);
                this[prop] = 0;
            }
        }
        this._suppressStartupOverview = false;

        global.window_manager.disconnectObject(this);
        global.workspace_manager.disconnectObject(this);

        if (this._settings && this._settingsSignalIds) {
            for (const id of this._settingsSignalIds)
                this._settings.disconnect(id);
        }
        this._settingsSignalIds = [];

        Main.panel?._centerBox?.disconnectObject(this);
        Main.panel?._rightBox?.disconnectObject(this);
        this._restoreDateMenu();
        this._dateMenuOrigParent = null;
        this._dateMenuOrigIndex = 0;

        this._unbindRegisteredPanelShortcuts();
        this._restoreSystemCtrlAltDelete();
        this._unbindSnapLayoutsShortcut();
        this._unbindFileConverterShortcut();
        this._restoreSuperKey();
        this._restoreNativeAppGrid();

        if (this._touchKeyboard) {
            this._touchKeyboard.disable();
            this._touchKeyboard = null;
        }
        if (this._windowTiling) {
            this._windowTiling.disable();
            this._windowTiling = null;
        }
        if (this._quickShare) {
            this._quickShare.disable();
            this._quickShare = null;
        }
        if (this._fileConverter) {
            this._fileConverter.disable();
            this._fileConverter = null;
        }
        if (this._pointerCursor) {
            this._pointerCursor.disable();
            this._pointerCursor = null;
        }
        if (this._topOsdPill) {
            this._topOsdPill.disable();
            this._topOsdPill = null;
        }
        if (this._accentTheme) {
            this._accentTheme.disable();
            this._accentTheme = null;
        }

        this._destroyAllPanels();

        if (this._windowPreview) {
            this._windowPreview.destroy();
            this._windowPreview = null;
        }
        if (this._lockScreen) {
            this._lockScreen.disable();
            this._lockScreen = null;
        }

        Main.uiGroup?.remove_style_class_name('slateos-enabled');
        Main.uiGroup?.remove_style_class_name('slateos-dark-shell');
        Main.uiGroup?.remove_style_class_name('slateos-light-theme');
        Main.layoutManager?.screenShieldGroup?.remove_style_class_name('slateos-light-theme');

        if (this._themeScheduler) {
            this._themeScheduler.disable();
            this._themeScheduler = null;
        }
        if (this._systemTheme) {
            this._systemTheme.restore();
            this._systemTheme.removeFonts();
            this._systemTheme = null;
        }

        this._restoreOverviewBackgroundStyle();
        this._restoreDateMenuStyle();
        this._restoreQuickSettingsStyle();
        Main.panel?.remove_style_class_name('slateos-light-theme');
        Main.panel?.remove_style_class_name('slateos-topbar-pills');
        Main.panel?.remove_style_class_name('slateos-panel-maximized');
        Main.panel?.remove_style_class_name('slateos-transparent-panel');

        Main.sessionMode.disconnectObject(this);
        Main.layoutManager.disconnectObject(this);
        Main.overview.disconnectObject(this);

        if (this._themeContext) {
            this._themeContext.disconnectObject(this);
            this._themeContext = null;
        }
        if (this._overviewDash) {
            this._overviewDash.disconnectObject(this);
            this._overviewDash.showAppsButton?.disconnectObject(this);
            this._overviewDash.show();
            this._overviewDash = null;
        }
        if (this._dash) {
            this._dash.showAppsButton?.disconnectObject(this);
            this._dash = null;
        }
        if (this._autoHideTrigger) {
            Main.layoutManager.removeChrome(this._autoHideTrigger);
            this._autoHideTrigger.destroy();
            this._autoHideTrigger = null;
        }
        if (this._container) {
            this._container.disconnectObject(this);
            Main.layoutManager.removeChrome(this._container);
            this._container.destroy();
            this._container = null;
        }

        this._settings = null;
    }
}
