import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Dash from 'resource:///org/gnome/shell/ui/dash.js';
import * as DND from 'resource:///org/gnome/shell/ui/dnd.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as OverviewControls from 'resource:///org/gnome/shell/ui/overviewControls.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { AccentThemeManager } from './accentTheme.js';
import { SlateOSAppsPanel } from './appsPanel.js';
import { ClipboardHistoryPanel } from './clipboardPanel.js';
import { FileConverterPinwheel } from './fileConverterPinwheel.js';
import { FileSearchPanel } from './fileSearchPanel.js';
import { LockScreenManager } from './lockScreen.js';
import { PhoneMirrorManager, PhoneWirelessPanel } from './phoneMirror.js';
import { PointerCursorManager } from './pointerCursor.js';
import { PowerMenuPanel } from './powerMenuPanel.js';
import { QuickShareDropDown } from './quickSharePanel.js';
import { KeyboardShortcutsPanel } from './shortcutsPanel.js';
import { SystemMonitorPanel } from './systemMonitorPanel.js';
import { SystemThemeManager } from './systemTheme.js';
import { TaskManagerPanel } from './taskManagerPanel.js';
import { TopBarOsdPill } from './topBarOsdPill.js';
import { SlateOSTouchKeyboard } from './touchKeyboard.js';
import { WelcomePopup } from './welcomePopup.js';
import { DockWindowPreviewPopup } from './windowPreviewPopup.js';

const ICON_SIZE = 28;
const ICON_PADDING = 5;
const CIRCULAR_ICON_SIZE = ICON_SIZE + ICON_PADDING * 2;
const SHOW_APPS_ICON_SIZE = 20;
const PHONE_ICON_SIZE = 22;
const SHOW_APPS_ICON_COLOR = '#98a8be';
const SHOW_APPS_ICON_COLOR_LIGHT = '#4e5f78';
const ANALYSIS_SIZE = 48;
const SUPER_DOUBLE_TAP_MS = 550;
const SUPER_DEDUP_US = 80_000;

function isScrcpyApp(app) {
    if (!app)
        return false;

    const id = (app.get_id?.() ?? '').toLowerCase();
    if (id === 'scrcpy' || id === 'scrcpy.desktop' || id.includes('scrcpy'))
        return true;

    const name = (app.get_name?.() ?? '').toLowerCase();
    if (name === 'scrcpy')
        return true;

    const exec = (app.get_app_info?.()?.get_executable?.() ?? '').toLowerCase();
    if (exec === 'scrcpy' || exec.endsWith('/scrcpy'))
        return true;

    const windows = app.get_windows?.() ?? [];
    if (windows.length > 0 && windows.every(win => {
        const wmClass = (win.get_wm_class?.() ?? '').toLowerCase();
        const wmInstance = (win.get_wm_class_instance?.() ?? '').toLowerCase();
        return wmClass === 'scrcpy' || wmInstance === 'scrcpy';
    })) {
        return true;
    }

    return false;
}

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

function isPixbufCircular(pixbuf) {
    if (!pixbuf || !pixbuf.get_has_alpha())
        return false;

    const width = pixbuf.get_width();
    const height = pixbuf.get_height();
    if (width < 12 || height < 12)
        return false;

    const pixels = pixbuf.get_pixels();
    const rowstride = pixbuf.get_rowstride();
    const nChannels = pixbuf.get_n_channels();
    if (nChannels < 4)
        return false;

    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;

    const mask = new Uint8Array(width * height);
    for (let y = 0; y < height; y++) {
        const rowOffset = y * rowstride;
        for (let x = 0; x < width; x++) {
            const alpha = pixels[rowOffset + x * nChannels + 3];
            if (alpha >= 128) {
                mask[y * width + x] = 1;
                if (x < minX)
                    minX = x;
                if (x > maxX)
                    maxX = x;
                if (y < minY)
                    minY = y;
                if (y > maxY)
                    maxY = y;
            }
        }
    }

    if (maxX < minX || maxY < minY)
        return false;

    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    if (bw < 12 || bh < 12)
        return false;

    const aspect = Math.min(bw, bh) / Math.max(bw, bh);
    if (aspect < 0.90)
        return false;

    const rowMin = new Int32Array(height).fill(width);
    const rowMax = new Int32Array(height).fill(-1);
    const colMin = new Int32Array(width).fill(height);
    const colMax = new Int32Array(width).fill(-1);

    for (let y = minY; y <= maxY; y++) {
        const rowIdx = y * width;
        for (let x = minX; x <= maxX; x++) {
            if (mask[rowIdx + x]) {
                if (x < rowMin[y])
                    rowMin[y] = x;
                if (x > rowMax[y])
                    rowMax[y] = x;
                if (y < colMin[x])
                    colMin[x] = y;
                if (y > colMax[x])
                    colMax[x] = y;
            }
        }
    }

    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const r = (bw + bh) / 4;
    const r2 = r * r;

    let intersection = 0;
    let union = 0;
    let diskArea = 0;
    let rawInDisk = 0;

    for (let y = minY; y <= maxY; y++) {
        const dy = y - cy;
        const dy2 = dy * dy;
        const rowIdx = y * width;
        for (let x = minX; x <= maxX; x++) {
            const dx = x - cx;
            const inDisk = dx * dx + dy2 <= r2;
            const inSilhouette =
                x >= rowMin[y] && x <= rowMax[y] &&
                y >= colMin[x] && y <= colMax[x];

            if (inDisk) {
                diskArea++;
                if (mask[rowIdx + x])
                    rawInDisk++;
            }

            if (inDisk && inSilhouette)
                intersection++;
            if (inDisk || inSilhouette)
                union++;
        }
    }

    if (union === 0 || diskArea === 0)
        return false;

    const iou = intersection / union;
    const fillRatio = rawInDisk / diskArea;
    return iou >= 0.93 && fillRatio >= 0.55;
}

const SlateOSDash = GObject.registerClass(
class SlateOSDash extends Dash.Dash {
    _init(settings, extensionPath, onLayoutChanged, previewCallbacks = null, phoneCallbacks = null) {
        this._settings = settings;
        this._extensionPath = extensionPath;
        this._onLayoutChanged = onLayoutChanged;
        this._previewCallbacks = previewCallbacks;
        this._phoneCallbacks = phoneCallbacks;
        this._phoneMenu = null;
        this._phoneMenuManager = null;

        super._init();

        this.add_style_class_name('slateos');

        this.set({
            x_expand: true,
            x_align: Clutter.ActorAlign.FILL,
        });

        if (this._background) {
            this._background.set({
                x_expand: true,
                x_align: Clutter.ActorAlign.FILL,
                reactive: true,
            });
        }

        if (this._box) {
            this._box.reactive = true;
            this._box._delegate = this;
        }

        if (this._dashContainer) {
            this._dashContainer._delegate = null;
            this._dashContainer.set({
                x_expand: false,
                x_align: Clutter.ActorAlign.CENTER,
            });

            if (this._showAppsIcon && this._showAppsIcon.get_parent() === this._dashContainer) {
                this._dashContainer.set_child_at_index(this._showAppsIcon, 0);

                this._setupPhoneMirrorButton();

                this._appsDivider = new St.Widget({
                    style_class: 'slateos-apps-divider',
                    y_expand: true,
                    reactive: false,
                });
                const dividerIndex = this._phoneContainer ? 2 : 1;
                this._dashContainer.insert_child_at_index(this._appsDivider, dividerIndex);
            }
        }

        this._circularCache = new Map();
        this._iconTheme = null;

        this.connect('destroy', () => {
            Shell.WindowTracker.get_default().disconnectObject(this);
            Shell.AppSystem.get_default().disconnectObject(this);
            St.TextureCache.get_default().disconnectObject(this);
            this._circularCache.clear();
            this._iconTheme = null;
            this._googleLauncherGIcon = null;
            this._googlePill = null;
            this._closePhoneMenu();
            this._phoneMenuManager = null;
            if (this._phoneMirror) {
                this._phoneMirror.destroy();
                this._phoneMirror = null;
            }
            this._phoneCallbacks = null;
            this._phoneContainer = null;
            this._phoneButton = null;
            this._phoneCircle = null;
            this._extensionPath = null;
            this._settings = null;
            this._onLayoutChanged = null;
        });

        Shell.WindowTracker.get_default().connectObject(
            'notify::focus-app', () => this.updateIndicators(),
            this
        );

        Shell.AppSystem.get_default().connectObject(
            'app-state-changed', () => this.updateIndicators(),
            this
        );

        St.TextureCache.get_default().connectObject(
            'icon-theme-changed', () => {
                this._circularCache.clear();
                this._iconTheme = null;
                this._adjustIconSize();
            },
            this
        );

        this.iconSize = ICON_SIZE;
        this._setupGoogleShowAppsIcon();
        this.applyDockMode();
        this.applyIconGap();
        this._adjustIconSize();

        this._phoneMirror = new PhoneMirrorManager({
            settings: this._settings,
            onDeviceChanged: (device, devices) => this._onPhoneDeviceChanged(device, devices),
            onNotify: opts => this._phoneCallbacks?.onNotify?.(opts),
            onRequestWirelessSetup: () => this._phoneCallbacks?.onOpenWirelessSetup?.(),
        });
        this.syncPhoneButtonVisibility();
    }

    get phoneMirror() {
        return this._phoneMirror;
    }

    syncPhoneButtonVisibility() {
        this._onPhoneDeviceChanged(
            this._phoneMirror?.currentDevice ?? null,
            this._phoneMirror?.devices ?? []
        );
    }

    isFloating() {
        return this._settings?.get_string('dock-mode') === 'floating';
    }

    _isLightTheme() {
        return this._settings?.get_string('theme-mode') === 'light';
    }

    _getIconColor() {
        return this._isLightTheme() ? SHOW_APPS_ICON_COLOR_LIGHT : SHOW_APPS_ICON_COLOR;
    }

    applyThemeMode() {
        const iconColor = this._getIconColor();
        if (this._googleIcon) {
            const googleGIcon = this._loadColoredSvgIcon('google-white-icon.svg', iconColor);
            if (googleGIcon) {
                this._googleLauncherGIcon = googleGIcon;
                this._googleIcon.gicon = googleGIcon;
            }
        }
        if (this._phoneIcon) {
            const phoneGIcon = this._loadColoredSvgIcon(
                'mobile_24dp_E3E3E3_FILL0_wght400_GRAD0_opsz24.svg',
                iconColor
            );
            if (phoneGIcon)
                this._phoneIcon.gicon = phoneGIcon;
        }
        this.applyTransparency();
    }

    applyDockMode() {
        if (!this._settings)
            return;

        const floating = this.isFloating();

        if (floating) {
            this.add_style_class_name('floating');
            this.set({
                x_expand: false,
                x_align: Clutter.ActorAlign.CENTER,
            });
            if (this._background) {
                this._background.set({
                    x_expand: false,
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.END,
                });
            }
        } else {
            this.remove_style_class_name('floating');
            this.set({
                x_expand: true,
                x_align: Clutter.ActorAlign.FILL,
            });
            if (this._background) {
                this._background.set({
                    x_expand: true,
                    x_align: Clutter.ActorAlign.FILL,
                    y_align: Clutter.ActorAlign.FILL,
                });
            }
        }

        this.applyTransparency();
        this.queue_relayout();
        this._onLayoutChanged?.();
    }

    _setupPhoneMirrorButton() {
        this._phoneContainer = new Dash.DashItemContainer();
        this._phoneContainer.add_style_class_name('slateos-phone-item');

        const phoneGIcon = this._loadColoredSvgIcon(
            'mobile_24dp_E3E3E3_FILL0_wght400_GRAD0_opsz24.svg',
            this._getIconColor()
        );

        this._phoneIcon = new St.Icon({
            style_class: 'slateos-phone-icon',
            ...(phoneGIcon ? { gicon: phoneGIcon } : { icon_name: 'phone-symbolic' }),
            icon_size: PHONE_ICON_SIZE,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._phoneCircle = new St.Bin({
            style_class: 'slateos-phone-circle',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: false,
            y_expand: false,
            child: this._phoneIcon,
        });
        this._phoneCircle.set_pivot_point(0.5, 0.5);

        this._phoneButton = new St.Button({
            style_class: 'slateos-app-button slateos-phone-button',
            can_focus: true,
            track_hover: true,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            child: this._phoneCircle,
        });

        this._phoneContainer.setChild(this._phoneButton);
        this._phoneContainer.show(false);
        this._phoneContainer.visible = false;

        this._phoneContainer.setLabelText('Mirror Phone');
        if (this._phoneContainer.label)
            this._phoneContainer.label.add_style_class_name('slateos-tooltip');

        this._phoneButton.connect('notify::hover', () => {
            if (this._phoneButton.hover)
                this._phoneContainer.showLabel();
            else
                this._phoneContainer.hideLabel();
        });

        this._phoneButton.connect('button-press-event', (_actor, event) => {
            if (event.get_button() === 3) {
                this._phoneContainer.hideLabel();
                this._openPhoneContextMenu();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._phoneButton.connect('clicked', () => {
            this._phoneContainer.hideLabel();
            this._closePhoneMenu();
            this._phoneMirror?.launch();
        });

        this._attachClickSpring(this._phoneButton, () => this._phoneCircle);
        this._dashContainer.insert_child_at_index(this._phoneContainer, 1);
    }

    _closePhoneMenu() {
        const menu = this._phoneMenu;
        if (!menu)
            return;
        this._phoneMenu = null;
        if (menu.isOpen)
            menu.close(BoxPointer.PopupAnimation.NONE);
        this._phoneMenuManager?.removeMenu(menu);
        menu.destroy();
    }

    _openPhoneContextMenu() {
        this._closePhoneMenu();
        if (!this._phoneButton || !this._phoneMirror?.isAvailable)
            return;

        if (!this._phoneMenuManager)
            this._phoneMenuManager = new PopupMenu.PopupMenuManager(this._phoneButton);

        const menu = new PopupMenu.PopupMenu(this._phoneButton, 0.5, St.Side.BOTTOM);
        menu.actor.add_style_class_name('slateos-phone-menu');
        if (menu.box) {
            menu.box.set_style(
                this._isLightTheme() ? 'background-color: #f7f7f7;' : 'background-color: #1a1a1a;'
            );
        }

        const devices = this._phoneMirror.devices;
        if (devices.length > 0) {
            for (const dev of devices) {
                const name = dev.model || dev.serial;
                const mode = dev.transport === 'wireless' ? 'Wireless' : 'USB';
                const itemLabel = dev.state === 'unauthorized'
                    ? `${name} (${mode} — Authorize on Phone)`
                    : `Mirror ${name} (${mode})`;
                menu.addAction(itemLabel, () => this._phoneMirror?.launch(dev));
            }
            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        }

        const usbDev = this._phoneMirror.usbDevice;
        if (usbDev) {
            menu.addAction('Switch to Wireless (TCP/IP)', () => {
                this._phoneMirror?.enableWirelessFromUsb(usbDev);
            });
        }

        menu.addAction('Wireless Debugging Setup…', () => {
            this._phoneCallbacks?.onOpenWirelessSetup?.();
        });

        if (this._phoneMirror.hasWirelessDevice) {
            menu.addAction('Disconnect Wireless', () => {
                this._phoneMirror?.disconnectWireless();
            });
        }

        menu.addAction('Rescan Devices', () => {
            this._phoneMirror?.refreshNow({ triggerWirelessAutoConnect: true });
        });

        Main.uiGroup.add_child(menu.actor);
        this._phoneMenuManager.addMenu(menu);
        this._phoneMenu = menu;

        menu.connect('open-state-changed', (_m, isOpen) => {
            if (isOpen)
                return;
            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (this._phoneMenu === menu) {
                    this._phoneMenu = null;
                    this._phoneMenuManager?.removeMenu(menu);
                    menu.destroy();
                }
                return GLib.SOURCE_REMOVE;
            });
        });

        menu.open(BoxPointer.PopupAnimation.FULL);
    }

    _onPhoneDeviceChanged(device, _devices = []) {
        if (!this._phoneContainer)
            return;

        let alwaysShow = false;
        try {
            alwaysShow = Boolean(
                this._phoneMirror?.isAvailable &&
                this._settings?.get_boolean('phone-always-show-button')
            );
        } catch {
            alwaysShow = false;
        }

        if (!device && !alwaysShow) {
            this._phoneContainer.hideLabel();
            this._phoneContainer.visible = false;
            this._phoneCircle?.remove_style_class_name('wireless');
            this._phoneCircle?.remove_style_class_name('disconnected');
        } else {
            let label;
            if (!device) {
                label = 'Connect Phone Wirelessly';
                this._phoneCircle?.remove_style_class_name('wireless');
                this._phoneCircle?.add_style_class_name('disconnected');
            } else if (device.state === 'unauthorized') {
                label = device.transport === 'wireless'
                    ? 'Authorize Wireless Debugging on Phone'
                    : 'Authorize USB Debugging on Phone';
                this._phoneCircle?.remove_style_class_name('disconnected');
                if (device.transport === 'wireless')
                    this._phoneCircle?.add_style_class_name('wireless');
                else
                    this._phoneCircle?.remove_style_class_name('wireless');
            } else {
                const name = device.model ? `Mirror ${device.model}` : 'Mirror Phone';
                const mode = device.transport === 'wireless' ? 'Wireless' : 'USB';
                label = `${name} (${mode})`;
                this._phoneCircle?.remove_style_class_name('disconnected');
                if (device.transport === 'wireless')
                    this._phoneCircle?.add_style_class_name('wireless');
                else
                    this._phoneCircle?.remove_style_class_name('wireless');
            }

            this._phoneContainer.setLabelText(label);
            if (this._phoneContainer.label &&
                !this._phoneContainer.label.has_style_class_name('slateos-tooltip'))
                this._phoneContainer.label.add_style_class_name('slateos-tooltip');
            this._phoneContainer.visible = true;
            this._phoneContainer.show(true);
        }

        this.queue_relayout();
        this._onLayoutChanged?.();
    }

    _loadColoredSvgIcon(filename, fillColor) {
        if (!this._extensionPath || !filename)
            return null;

        try {
            const svgPath = GLib.build_filenamev([this._extensionPath, filename]);
            const file = Gio.File.new_for_path(svgPath);
            if (!file.query_exists(null))
                return null;

            const [, bytes] = file.load_contents(null);
            let svgText = new TextDecoder('utf-8').decode(bytes);
            if (!/\bwidth\s*=/i.test(svgText)) {
                svgText = svgText.replace(
                    /<svg\b/i,
                    '<svg width="512" height="512"'
                );
            }
            if (/fill="[^"]*"/i.test(svgText)) {
                svgText = svgText.replace(/fill="[^"]*"/gi, `fill="${fillColor}"`);
            } else {
                svgText = svgText.replace(/<(path|polygon|rect|circle|ellipse|polyline)\b/gi, `<$1 fill="${fillColor}"`);
            }

            const glibBytes = GLib.Bytes.new(new TextEncoder().encode(svgText));
            return Gio.BytesIcon.new(glibBytes);
        } catch (e) {
            console.error(`[SlateOS] Failed to load ${filename}: ${e.message}`);
            return null;
        }
    }

    _loadGoogleLauncherIcon() {
        if (this._googleLauncherGIcon !== undefined)
            return this._googleLauncherGIcon;

        this._googleLauncherGIcon = this._loadColoredSvgIcon(
            'google-white-icon.svg',
            this._getIconColor()
        );
        return this._googleLauncherGIcon;
    }

    _setupGoogleShowAppsIcon() {
        const toggleButton = this._showAppsIcon?.toggleButton;
        const googleGIcon = this._loadGoogleLauncherIcon();
        if (!toggleButton || !googleGIcon)
            return;

        this._googleIcon = new St.Icon({
            style_class: 'slateos-show-apps-icon',
            gicon: googleGIcon,
            icon_size: SHOW_APPS_ICON_SIZE,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._googlePill = new St.Bin({
            style_class: 'slateos-show-apps-pill',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: false,
            y_expand: false,
            child: this._googleIcon,
        });
        this._googlePill.set_pivot_point(0.5, 0.5);

        toggleButton.set_child(this._googlePill);

        // Rebind Dash's background sizerBox height to our 38px pill so dock height stays exact
        const sizerBox = this._background?.get_first_child?.();
        if (sizerBox) {
            sizerBox.clear_constraints();
            sizerBox.add_constraint(new Clutter.BindConstraint({
                source: this._googlePill,
                coordinate: Clutter.BindCoordinate.HEIGHT,
            }));
            sizerBox.add_constraint(new Clutter.BindConstraint({
                source: this._dashContainer,
                coordinate: Clutter.BindCoordinate.WIDTH,
            }));
        }
    }

    _getIconTheme() {
        if (!this._iconTheme) {
            try {
                if (typeof St.IconTheme?.get_default === 'function')
                    this._iconTheme = St.IconTheme.get_default();
                else if (typeof St.IconTheme === 'function')
                    this._iconTheme = new St.IconTheme();
            } catch {
                this._iconTheme = null;
            }
        }
        return this._iconTheme;
    }

    _findIconFileInXdgDirs(iconName) {
        if (!iconName)
            return null;

        if (GLib.path_is_absolute(iconName) && GLib.file_test(iconName, GLib.FileTest.EXISTS))
            return iconName;

        const userDataDir = GLib.get_user_data_dir();
        const dataDirs = [
            userDataDir,
            GLib.build_filenamev([userDataDir, 'flatpak/exports/share']),
            ...GLib.get_system_data_dirs(),
        ];
        const subdirs = [
            'icons/hicolor/scalable/apps',
            'icons/hicolor/256x256/apps',
            'icons/hicolor/128x128/apps',
            'icons/hicolor/64x64/apps',
            'icons/hicolor/48x48/apps',
            'pixmaps',
        ];
        const exts = ['.svg', '.png', ''];

        for (const baseDir of dataDirs) {
            for (const sub of subdirs) {
                for (const ext of exts) {
                    const candidate = GLib.build_filenamev([baseDir, sub, `${iconName}${ext}`]);
                    if (GLib.file_test(candidate, GLib.FileTest.IS_REGULAR))
                        return candidate;
                }
            }
        }

        return null;
    }

    _loadAppIconPixbuf(app) {
        const gicon = app?.get_app_info?.()?.get_icon?.();
        if (!gicon)
            return null;

        try {
            if (gicon instanceof Gio.FileIcon) {
                const filePath = gicon.get_file()?.get_path();
                if (filePath && GLib.file_test(filePath, GLib.FileTest.IS_REGULAR)) {
                    return GdkPixbuf.Pixbuf.new_from_file_at_scale(
                        filePath, ANALYSIS_SIZE, ANALYSIS_SIZE, true
                    );
                }
            }

            if (gicon instanceof Gio.BytesIcon) {
                const loader = new GdkPixbuf.PixbufLoader();
                loader.write_bytes(gicon.get_bytes());
                loader.close();
                const raw = loader.get_pixbuf();
                if (raw) {
                    return raw.scale_simple(
                        ANALYSIS_SIZE, ANALYSIS_SIZE, GdkPixbuf.InterpType.BILINEAR
                    );
                }
            }

            const iconTheme = this._getIconTheme();
            let filePath = null;

            if (iconTheme) {
                try {
                    if (typeof iconTheme.lookup_by_gicon === 'function') {
                        const info = iconTheme.lookup_by_gicon(gicon, 64, 0);
                        filePath = info?.get_filename?.() ?? null;
                    }
                } catch {
                    filePath = null;
                }

                if (!filePath && typeof gicon.get_names === 'function' &&
                    typeof iconTheme.lookup_icon === 'function') {
                    for (const name of gicon.get_names()) {
                        try {
                            const info = iconTheme.lookup_icon(name, 64, 0);
                            const found = info?.get_filename?.();
                            if (found) {
                                filePath = found;
                                break;
                            }
                        } catch {
                            // Try next icon name
                        }
                    }
                }
            }

            if (!filePath && typeof gicon.get_names === 'function') {
                for (const name of gicon.get_names()) {
                    const found = this._findIconFileInXdgDirs(name);
                    if (found) {
                        filePath = found;
                        break;
                    }
                }
            }

            if (filePath && GLib.file_test(filePath, GLib.FileTest.IS_REGULAR)) {
                return GdkPixbuf.Pixbuf.new_from_file_at_scale(
                    filePath, ANALYSIS_SIZE, ANALYSIS_SIZE, true
                );
            }
        } catch {
            return null;
        }

        return null;
    }

    _isCircularApp(app) {
        if (!app)
            return false;

        const appId = app.get_id();
        if (appId && this._circularCache.has(appId))
            return this._circularCache.get(appId);

        let circular = false;
        try {
            const pixbuf = this._loadAppIconPixbuf(app);
            if (pixbuf)
                circular = isPixbufCircular(pixbuf);
        } catch {
            circular = false;
        }

        if (appId)
            this._circularCache.set(appId, circular);

        return circular;
    }

    applyTransparency() {
        if (!this._background || !this._settings)
            return;

        const transparency = this._settings.get_int('dock-transparency');
        const alpha = Math.max(0, Math.min(1, (100 - transparency) / 100));
        const rgb = this._isLightTheme() ? '247, 247, 247' : '26, 26, 26';
        const floating = this.isFloating();
        const borderRadius = floating ? '999px' : '10px 10px 0px 0px';
        const padding = floating ? '10px 10px' : '10px 12px';
        const margin = floating ? '0px 0px 10px 0px' : '0px';

        this._background.set_style(
            `background-color: rgba(${rgb}, ${alpha.toFixed(2)}); ` +
            `border-radius: ${borderRadius}; ` +
            `border: none; ` +
            `padding: ${padding}; ` +
            `margin: ${margin}; ` +
            `box-shadow: none;`
        );
    }

    _applyDividerSpacing() {
        if (!this._settings)
            return;

        const gap = Math.max(0, this._settings.get_int('icon-gap'));
        const leftDividerPad = Math.max(16, gap + 8);
        const separatorExtraMargin = Math.max(16 - gap, 8);

        if (this._appsDivider) {
            this._appsDivider.set_style(
                `margin-left: ${leftDividerPad}px; margin-right: ${leftDividerPad}px;`
            );
        }

        if (this._box) {
            for (const child of this._box.get_children()) {
                if (child.has_style_class_name?.('dash-separator')) {
                    child.set_style(
                        `margin-left: ${separatorExtraMargin}px; margin-right: ${separatorExtraMargin}px;`
                    );
                }
            }
        }
    }

    applyIconGap() {
        if (!this._settings)
            return;

        const gap = Math.max(0, this._settings.get_int('icon-gap'));
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const scaledGap = Math.round(gap * scaleFactor);

        if (this._box) {
            if (this._box instanceof St.BoxLayout)
                this._box.set_style(`spacing: ${gap}px;`);
            else if (this._box.layout_manager && 'spacing' in this._box.layout_manager)
                this._box.layout_manager.spacing = scaledGap;
            this._box.queue_relayout();
        }

        if (this._dashContainer) {
            if (this._dashContainer instanceof St.BoxLayout)
                this._dashContainer.set_style('spacing: 0px;');
            else if (this._dashContainer.layout_manager && 'spacing' in this._dashContainer.layout_manager)
                this._dashContainer.layout_manager.spacing = 0;
            this._dashContainer.queue_relayout();
        }

        this._applyDividerSpacing();

        this._adjustIconSize();
        this.queue_relayout();
        this._onLayoutChanged?.();
    }

    _styleBaseIcon(baseIcon, { isShowApps = false, isCircular = false } = {}) {
        if (!baseIcon)
            return;

        const targetSize = isShowApps
            ? SHOW_APPS_ICON_SIZE
            : (isCircular ? CIRCULAR_ICON_SIZE : ICON_SIZE);

        if (isShowApps) {
            baseIcon.remove_style_class_name('slateos-icon-circle');
            baseIcon.remove_style_class_name('slateos-circular-icon');
            if (!baseIcon.has_style_class_name('slateos-show-apps-pill'))
                baseIcon.add_style_class_name('slateos-show-apps-pill');
        } else if (isCircular) {
            baseIcon.remove_style_class_name('slateos-icon-circle');
            baseIcon.remove_style_class_name('slateos-show-apps-pill');
            if (!baseIcon.has_style_class_name('slateos-circular-icon'))
                baseIcon.add_style_class_name('slateos-circular-icon');
        } else {
            baseIcon.remove_style_class_name('slateos-circular-icon');
            baseIcon.remove_style_class_name('slateos-show-apps-pill');
            if (!baseIcon.has_style_class_name('slateos-icon-circle'))
                baseIcon.add_style_class_name('slateos-icon-circle');
        }

        if (baseIcon.iconSize !== targetSize)
            baseIcon.setIconSize(targetSize);

        baseIcon.set_pivot_point(0.5, 0.5);
        baseIcon.set({
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: false,
            y_expand: false,
        });

        if (baseIcon.child) {
            baseIcon.child.set({
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
        }

        if (baseIcon._iconBin) {
            baseIcon._iconBin.set({
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
                y_expand: true,
            });

            const iconActor = baseIcon._iconBin.child;
            if (iconActor) {
                if ('icon_size' in iconActor)
                    iconActor.icon_size = targetSize;

                iconActor.set({
                    x_align: Clutter.ActorAlign.CENTER,
                    y_align: Clutter.ActorAlign.CENTER,
                });
            }
        }
    }

    _updateItemIndicator(appIcon) {
        const indicator = appIcon?._slateOSIndicator;
        const app = appIcon?.app;
        if (!indicator || !app)
            return;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        indicator.translation_y = 6 * scaleFactor;

        const isRunning = app.state !== Shell.AppState.STOPPED;
        const focusedApp = Shell.WindowTracker.get_default().focus_app;
        const isFocused = isRunning && focusedApp === app;

        indicator.visible = isRunning;

        if (isFocused) {
            indicator.remove_style_class_name('open');
            if (!indicator.has_style_class_name('focused'))
                indicator.add_style_class_name('focused');
        } else if (isRunning) {
            indicator.remove_style_class_name('focused');
            if (!indicator.has_style_class_name('open'))
                indicator.add_style_class_name('open');
        } else {
            indicator.remove_style_class_name('focused');
            indicator.remove_style_class_name('open');
        }
    }

    updateIndicators() {
        if (!this._box || !this._settings)
            return;

        for (const child of this._box.get_children())
            this._updateItemIndicator(child.child);
    }

    _attachClickSpring(button, getTarget) {
        if (!button || button._slateOSSpringAttached)
            return;

        button._slateOSSpringAttached = true;

        let isPressed = false;
        let pressTimeUs = 0;

        const springBack = (target, duration = 280) => {
            if (!target || !target.get_stage())
                return;

            target.remove_transition('scale-x');
            target.remove_transition('scale-y');
            target.set_pivot_point(0.5, 0.5);
            target.ease({
                scale_x: 1.0,
                scale_y: 1.0,
                duration,
                mode: Clutter.AnimationMode.EASE_OUT_BACK,
            });
        };

        const shrinkThenSpring = target => {
            if (!target || !target.get_stage())
                return;

            target.remove_transition('scale-x');
            target.remove_transition('scale-y');
            target.set_pivot_point(0.5, 0.5);
            target.ease({
                scale_x: 0.86,
                scale_y: 0.86,
                duration: 75,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => springBack(target, 280),
            });
        };

        button.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== 1)
                return Clutter.EVENT_PROPAGATE;

            const target = getTarget();
            if (!target || !target.get_stage())
                return Clutter.EVENT_PROPAGATE;

            isPressed = true;
            pressTimeUs = GLib.get_monotonic_time();

            target.remove_transition('scale-x');
            target.remove_transition('scale-y');
            target.set_pivot_point(0.5, 0.5);
            target.ease({
                scale_x: 0.86,
                scale_y: 0.86,
                duration: 90,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });

            return Clutter.EVENT_PROPAGATE;
        });

        button.connect('button-release-event', (_actor, event) => {
            if (event.get_button() !== 1 || !isPressed)
                return Clutter.EVENT_PROPAGATE;

            isPressed = false;
            const target = getTarget();
            if (!target || !target.get_stage())
                return Clutter.EVENT_PROPAGATE;

            const elapsedMs = (GLib.get_monotonic_time() - pressTimeUs) / 1000;
            if (elapsedMs < 75)
                shrinkThenSpring(target);
            else
                springBack(target, 280);

            return Clutter.EVENT_PROPAGATE;
        });

        button.connect('leave-event', () => {
            if (!isPressed)
                return Clutter.EVENT_PROPAGATE;

            isPressed = false;
            const target = getTarget();
            springBack(target, 220);
            return Clutter.EVENT_PROPAGATE;
        });

        button.connect('clicked', () => {
            // Handles keyboard activation or clicks where button-press wasn't seen
            if (isPressed)
                return;

            const elapsedMs = (GLib.get_monotonic_time() - pressTimeUs) / 1000;
            if (elapsedMs < 150)
                return;

            shrinkThenSpring(getTarget());
        });
    }

    _attachWindowPreviewHover(item, appIcon) {
        if (!item || !appIcon || appIcon._slateOSPreviewWired)
            return;

        appIcon._slateOSPreviewWired = true;

        appIcon.connect('enter-event', () => {
            this._previewCallbacks?.onEnter?.(appIcon.app, item);
            return Clutter.EVENT_PROPAGATE;
        });

        appIcon.connect('leave-event', () => {
            this._previewCallbacks?.onLeave?.(item);
            return Clutter.EVENT_PROPAGATE;
        });

        appIcon.connect('button-press-event', () => {
            this._previewCallbacks?.onInteract?.();
            return Clutter.EVENT_PROPAGATE;
        });
    }

    _styleDashItem(item) {
        if (!item)
            return;

        if (item.label && !item.label.has_style_class_name('slateos-tooltip'))
            item.label.add_style_class_name('slateos-tooltip');

        const appIcon = item.child;
        if (!appIcon)
            return;

        if (isScrcpyApp(appIcon.app)) {
            item.show = () => {
                item.visible = false;
            };
            item.hideLabel?.();
            item.visible = false;
            return;
        }

        if (!appIcon.has_style_class_name('slateos-app-button'))
            appIcon.add_style_class_name('slateos-app-button');

        const isCircular = this._isCircularApp(appIcon.app);
        this._styleBaseIcon(appIcon.icon, { isShowApps: false, isCircular });
        this._attachClickSpring(appIcon, () => appIcon.icon);
        this._attachWindowPreviewHover(item, appIcon);

        if (appIcon._dot) {
            appIcon._dot.hide();
            appIcon._dot.opacity = 0;
        }

        const iconContainer = appIcon.child;
        if (iconContainer && !appIcon._slateOSIndicator) {
            const indicator = new St.Widget({
                style_class: 'slateos-indicator',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.END,
                x_expand: true,
                y_expand: true,
                reactive: false,
                visible: false,
            });
            iconContainer.add_child(indicator);
            appIcon._slateOSIndicator = indicator;
        }

        this._updateItemIndicator(appIcon);
    }

    _styleAllItems() {
        let hasVisibleApps = false;

        if (this._box) {
            const children = this._box.get_children();
            let separator = null;
            let visibleBeforeSep = 0;
            let visibleAfterSep = 0;

            for (const child of children) {
                if (child === this._dragPlaceholder)
                    continue;
                if (child.has_style_class_name?.('dash-separator')) {
                    separator = child;
                    continue;
                }

                this._styleDashItem(child);

                if (child.visible) {
                    hasVisibleApps = true;
                    if (separator)
                        visibleAfterSep++;
                    else
                        visibleBeforeSep++;
                }
            }

            if (separator)
                separator.visible = visibleBeforeSep > 0 && visibleAfterSep > 0;
        }

        if (this._showAppsIcon) {
            if (this._showAppsIcon.label &&
                !this._showAppsIcon.label.has_style_class_name('slateos-tooltip'))
                this._showAppsIcon.label.add_style_class_name('slateos-tooltip');

            if (this._showAppsIcon.toggleButton) {
                if (!this._showAppsIcon.toggleButton.has_style_class_name('slateos-app-button'))
                    this._showAppsIcon.toggleButton.add_style_class_name('slateos-app-button');

                this._attachClickSpring(
                    this._showAppsIcon.toggleButton,
                    () => this._googlePill ?? this._showAppsIcon?.icon ?? null
                );
            }

            if (!this._googlePill)
                this._styleBaseIcon(this._showAppsIcon.icon, { isShowApps: true, isCircular: false });
        }

        if (this._appsDivider)
            this._appsDivider.visible = hasVisibleApps;

        this._applyDividerSpacing();
    }

    _createAppItem(app) {
        this.iconSize = ICON_SIZE;
        const item = super._createAppItem(app);
        this._styleDashItem(item);

        const appIcon = item?.child;
        if (appIcon?._draggable) {
            appIcon._draggable.connect('drag-begin', () => {
                if (!this._settings || isScrcpyApp(appIcon.app))
                    return;
                this._draggedItem = item;
                appIcon.opacity = 0;
            });

            const restoreDraggedItem = () => {
                this._clearDragPlaceholder();
                this._draggedItem = null;
                if (!this._settings)
                    return;
                if (this._box) {
                    for (const child of this._box.get_children()) {
                        child.remove_transition('translation-x');
                        child.translation_x = 0;
                    }
                }
                if (!isScrcpyApp(appIcon.app)) {
                    appIcon.opacity = 255;
                    appIcon.visible = true;
                    item.visible = true;
                }
                this._queueRedisplay();
            };

            appIcon._draggable.connect('drag-end', restoreDraggedItem);
            appIcon._draggable.connect('drag-cancelled', restoreDraggedItem);
        }

        return item;
    }

    _getDragApp(source) {
        if (!source)
            return null;
        if (source.app)
            return source.app;
        if (source._delegate?.app)
            return source._delegate.app;
        return null;
    }

    _clearDragPlaceholder() {
        if (this._dragPlaceholder) {
            const parent = this._dragPlaceholder.get_parent();
            if (parent)
                parent.remove_child(this._dragPlaceholder);
            this._dragPlaceholder.destroy();
            this._dragPlaceholder = null;
        }
        this._dragPlaceholderPos = -1;
    }

    _animateShiftedSiblings(movedChildren, deltaX) {
        for (const child of movedChildren) {
            child.remove_transition('translation-x');
            child.translation_x = deltaX;
            child.ease({
                translation_x: 0,
                duration: 180,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }
    }

    handleDragOver(source, _actor, x, _y, _time) {
        if (!this._box || !this._settings)
            return DND.DragMotionResult.NO_DROP;

        const app = this._getDragApp(source);
        if (!app || app.is_window_backed() || isScrcpyApp(app))
            return DND.DragMotionResult.NO_DROP;

        if (!global.settings.is_writable('favorite-apps'))
            return DND.DragMotionResult.NO_DROP;

        const appId = app.get_id();
        const favorites = AppFavorites.getAppFavorites().getFavoriteMap();
        const srcIsFavorite = appId in favorites;
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const gap = Math.max(0, this._settings.get_int('icon-gap'));
        const stepPx = (CIRCULAR_ICON_SIZE + gap) * scaleFactor;

        const children = this._box.get_children();
        const favChildren = [];
        let separatorChild = null;
        let draggedFavoriteItem = null;

        for (const child of children) {
            if (child === this._dragPlaceholder)
                continue;
            if (child.has_style_class_name?.('dash-separator')) {
                separatorChild = child;
                continue;
            }
            if (!child.visible)
                continue;

            const childApp = child.child?.app;
            if (childApp && (childApp.get_id() in favorites)) {
                favChildren.push(child);
                if (childApp.get_id() === appId)
                    draggedFavoriteItem = child;
            }
        }

        if (srcIsFavorite && draggedFavoriteItem) {
            // Live-reorder the actual invisible slot in _box so neighboring icons glide out of the way
            this._clearDragPlaceholder();

            const currentFavPos = favChildren.indexOf(draggedFavoriteItem);
            let targetFavPos = 0;

            for (let i = 0; i < favChildren.length; i++) {
                const slot = favChildren[i];
                const midX = slot.x + slot.width / 2;
                if (x > midX)
                    targetFavPos = i + 1;
                else
                    break;
            }

            if (targetFavPos > currentFavPos)
                targetFavPos--;

            targetFavPos = Math.max(0, Math.min(targetFavPos, favChildren.length - 1));

            if (targetFavPos !== currentFavPos) {
                const targetBoxIndex = children.indexOf(favChildren[targetFavPos]);
                const shifted = targetFavPos > currentFavPos
                    ? favChildren.slice(currentFavPos + 1, targetFavPos + 1)
                    : favChildren.slice(targetFavPos, currentFavPos);
                const deltaX = targetFavPos > currentFavPos ? stepPx : -stepPx;

                this._box.set_child_at_index(draggedFavoriteItem, targetBoxIndex);
                this._animateShiftedSiblings(shifted, deltaX);
            }

            this._dragPlaceholderPos = targetFavPos;
            return DND.DragMotionResult.MOVE_DROP;
        }

        // Dragging an unpinned app into favorites: open an invisible gap (no visible circle, zero height growth)
        let favPos = 0;
        for (const favChild of favChildren) {
            const midX = favChild.x + favChild.width / 2;
            if (x > midX)
                favPos++;
            else
                break;
        }

        if (!this._dragPlaceholder) {
            this._dragPlaceholder = new St.Widget({
                style_class: 'slateos-drag-spacer',
                width: Math.round(CIRCULAR_ICON_SIZE * scaleFactor),
                height: 1,
                y_align: Clutter.ActorAlign.CENTER,
                reactive: false,
            });
            this._dragPlaceholderPos = -1;
        }

        if (this._dragPlaceholderPos !== favPos) {
            const prevPos = this._dragPlaceholderPos;
            this._dragPlaceholderPos = favPos;

            let insertIndex;
            if (favPos < favChildren.length)
                insertIndex = this._box.get_children().indexOf(favChildren[favPos]);
            else if (separatorChild)
                insertIndex = this._box.get_children().indexOf(separatorChild);
            else
                insertIndex = this._box.get_n_children();

            if (this._dragPlaceholder.get_parent() === this._box) {
                const currentIdx = this._box.get_children().indexOf(this._dragPlaceholder);
                if (currentIdx < insertIndex)
                    insertIndex--;
                insertIndex = Math.max(0, Math.min(insertIndex, this._box.get_n_children() - 1));
                this._box.set_child_at_index(this._dragPlaceholder, insertIndex);

                if (prevPos >= 0) {
                    const shifted = favPos > prevPos
                        ? favChildren.slice(prevPos, favPos)
                        : favChildren.slice(favPos, prevPos);
                    const deltaX = favPos > prevPos ? stepPx : -stepPx;
                    this._animateShiftedSiblings(shifted, deltaX);
                }
            } else {
                insertIndex = Math.max(0, Math.min(insertIndex, this._box.get_n_children()));
                this._box.insert_child_at_index(this._dragPlaceholder, insertIndex);
            }
        }

        return DND.DragMotionResult.COPY_DROP;
    }

    acceptDrop(source, _actor, _x, _y, _time) {
        if (!this._box || !this._settings) {
            this._clearDragPlaceholder();
            return false;
        }

        const app = this._getDragApp(source);
        if (!app || app.is_window_backed() || isScrcpyApp(app)) {
            this._clearDragPlaceholder();
            return false;
        }

        const appId = app.get_id();
        const appFavorites = AppFavorites.getAppFavorites();
        const favorites = appFavorites.getFavoriteMap();
        const srcIsFavorite = appId in favorites;

        let favPos = 0;
        const children = this._box.get_children();

        if (srcIsFavorite) {
            for (const child of children) {
                if (child === this._dragPlaceholder || !child.visible)
                    continue;
                if (child.has_style_class_name?.('dash-separator'))
                    continue;
                const childApp = child.child?.app;
                if (!childApp)
                    continue;
                const childId = childApp.get_id();
                if (childId === appId)
                    break;
                if (childId in favorites)
                    favPos++;
            }
        } else {
            const placeholderIdx = this._dragPlaceholder
                ? children.indexOf(this._dragPlaceholder)
                : -1;
            const limit = placeholderIdx >= 0 ? placeholderIdx : children.length;
            for (let i = 0; i < limit; i++) {
                const child = children[i];
                if (child === this._dragPlaceholder || !child.visible)
                    continue;
                if (child.has_style_class_name?.('dash-separator'))
                    continue;
                const childApp = child.child?.app;
                if (childApp && (childApp.get_id() in favorites))
                    favPos++;
            }
        }

        this._clearDragPlaceholder();
        this._draggedItem = null;

        if (source) {
            source.opacity = 255;
            source.visible = true;
            const srcParent = source.get_parent?.();
            if (srcParent)
                srcParent.visible = true;
        }

        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (!this._settings)
                return GLib.SOURCE_REMOVE;

            if (srcIsFavorite)
                appFavorites.moveFavoriteToPos(appId, favPos);
            else
                appFavorites.addFavoriteAtPos(appId, favPos);

            this._queueRedisplay();
            return GLib.SOURCE_REMOVE;
        });

        return true;
    }

    _redisplay() {
        super._redisplay();
        if (!this._settings)
            return;
        this._adjustIconSize();
    }

    _adjustIconSize() {
        if (!this._settings)
            return;

        const changed = this.iconSize !== ICON_SIZE;
        this.iconSize = ICON_SIZE;

        if (this._box) {
            for (const child of this._box.get_children()) {
                if (child === this._dragPlaceholder)
                    continue;
                const appIcon = child.child;
                const icon = appIcon?.icon;
                if (!icon)
                    continue;

                const targetSize = this._isCircularApp(appIcon.app)
                    ? CIRCULAR_ICON_SIZE
                    : ICON_SIZE;
                if (icon.iconSize !== targetSize)
                    icon.setIconSize(targetSize);
            }
        }

        if (!this._googlePill &&
            this._showAppsIcon?.icon &&
            this._showAppsIcon.icon.iconSize !== SHOW_APPS_ICON_SIZE)
            this._showAppsIcon.icon.setIconSize(SHOW_APPS_ICON_SIZE);

        if (changed)
            this.emit('icon-size-changed');

        this._styleAllItems();
        this._onLayoutChanged?.();
    }
});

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
        this._dockHidePollId = 0;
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
        this._lastSysMonToggleUs = 0;
        this._lastFileSearchToggleUs = 0;
        this._lastTaskMgrToggleUs = 0;
        this._lastClipboardToggleUs = 0;
        this._lastFileConverterToggleUs = 0;
        this._lastPowerMenuToggleUs = 0;
        this._lastShortcutsToggleUs = 0;
        this._savedMediaKeyLogout = [];
        this._mediaKeysSettings = null;
        this._syncingShowApps = false;
        this._settingsSignalIds = [];

        this._container = new St.Bin({
            name: 'slateOSContainer',
            style_class: 'slateos-container',
            reactive: false,
            x_align: Clutter.ActorAlign.FILL,
            y_align: Clutter.ActorAlign.END,
        });

        this._windowPreview = new DockWindowPreviewPopup({
            settings: this._settings,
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

        // Create our custom floating Apps Panel above the dock
        this._appsPanel = new SlateOSAppsPanel({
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
                    if (this._dockAutoHide && this._dockRevealed)
                        this._startAutoHideWatch();
                }
            },
            onSuperTap: () => this._handleSuperTap(),
        });

        // Centered System Capacity Monitor panel (Super + C)
        this._sysMonPanel = new SystemMonitorPanel({
            settings: this._settings,
            onToggleShortcut: () => this._toggleSystemMonitor(),
        });

        // Centered System File Search panel (Super + Alt + Space)
        this._fileSearchPanel = new FileSearchPanel({
            settings: this._settings,
            onToggleShortcut: () => this._toggleFileSearch(),
        });

        // Centered Task Manager panel (Super + T)
        this._taskMgrPanel = new TaskManagerPanel({
            settings: this._settings,
            onToggleShortcut: () => this._toggleTaskManager(),
        });

        // Centered Clipboard History panel (Super + Alt + V)
        this._clipboardPanel = new ClipboardHistoryPanel({
            settings: this._settings,
            onToggleShortcut: () => this._toggleClipboardPanel(),
        });
        this._clipboardPanel.setTrackingEnabled(
            this._settings.get_boolean('enable-clipboard-history')
        );

        // Centered Wireless Phone Mirroring panel (pair & connect Android over Wi-Fi)
        this._phoneWirelessPanel = new PhoneWirelessPanel({
            settings: this._settings,
            phoneMirror: this._dash.phoneMirror,
        });

        // Centered Welcome Pop-Up on first enable / startup until "Do not show again"
        this._welcomePopup = new WelcomePopup({
            settings: this._settings,
            extensionPath: this.path,
        });

        // Centered Power Options panel (Ctrl + Alt + Delete override)
        this._powerMenuPanel = new PowerMenuPanel({
            settings: this._settings,
            onToggleShortcut: () => this._togglePowerMenu(),
        });

        // Centered Keyboard Shortcuts panel (Super + Alt + Z)
        this._shortcutsPanel = new KeyboardShortcutsPanel({
            settings: this._settings,
            onToggleShortcut: () => this._toggleShortcutsPanel(),
        });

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
                this._sysMonPanel?.setAccentColor(palette?.hex);
                this._topOsdPill?.setAccentColor(palette?.hex);
                this._fileConverter?.setAccentColor(palette?.hex);
                this._quickShare?.setAccentColor(palette?.hex);
            },
        });
        this._accentTheme.enable();

        // Wire our dock's Show Apps button, Super key, and global utility shortcuts
        this._connectShowApps();
        this._disableNativeAppGrid();
        this._interceptSuperKey();
        this._bindSystemMonitorShortcut();
        this._bindFileSearchShortcut();
        this._bindTaskManagerShortcut();
        this._bindClipboardShortcut();
        this._bindFileConverterShortcut();
        this._overrideSystemCtrlAltDelete();
        this._bindPowerMenuShortcut();
        this._bindShortcutsPanelShortcut();

        // Keep dock sized and centered on monitor / scale / allocation changes
        Main.layoutManager.connectObject(
            'monitors-changed', () => {
                this._updateGeometry();
                this._windowPreview?.hideImmediate();
                this._appsPanel?.repositionIfOpen();
                this._sysMonPanel?.repositionIfOpen();
                this._fileSearchPanel?.repositionIfOpen();
                this._taskMgrPanel?.repositionIfOpen();
                this._clipboardPanel?.repositionIfOpen();
                this._phoneWirelessPanel?.repositionIfOpen();
                this._welcomePopup?.repositionIfOpen();
                this._powerMenuPanel?.repositionIfOpen();
                this._shortcutsPanel?.repositionIfOpen();
                this._quickShare?.repositionIfOpen();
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
                this._appsPanel?.repositionIfOpen();
                this._sysMonPanel?.repositionIfOpen();
                this._fileSearchPanel?.repositionIfOpen();
                this._taskMgrPanel?.repositionIfOpen();
                this._clipboardPanel?.repositionIfOpen();
                this._phoneWirelessPanel?.repositionIfOpen();
                this._welcomePopup?.repositionIfOpen();
                this._powerMenuPanel?.repositionIfOpen();
                this._shortcutsPanel?.repositionIfOpen();
                this._quickShare?.repositionIfOpen();
                this._touchKeyboard?.repositionIfOpen();
            },
            this
        );

        this._container.connectObject(
            'notify::allocation', () => this._scheduleReposition(),
            this
        );

        // Live-react to Extensions Manager preference sliders & toggles
        this._settingsSignalIds.push(
            this._settings.connect('changed::dock-mode', () => {
                this._dash.applyDockMode();
                this._updateGeometry();
                this._windowPreview?.hideImmediate();
                this._appsPanel?.repositionIfOpen();
                this._sysMonPanel?.repositionIfOpen();
                this._fileSearchPanel?.repositionIfOpen();
                this._taskMgrPanel?.repositionIfOpen();
                this._clipboardPanel?.repositionIfOpen();
                this._phoneWirelessPanel?.repositionIfOpen();
                this._welcomePopup?.repositionIfOpen();
                this._powerMenuPanel?.repositionIfOpen();
                this._shortcutsPanel?.repositionIfOpen();
            }),
            this._settings.connect('changed::auto-hide-dock', () => {
                this._syncAutoHideMode();
            }),
            this._settings.connect('changed::dock-transparency', () => {
                this._dash.applyTransparency();
                this._windowPreview?.applyTransparency();
                this._appsPanel?.applyTransparency();
                this._sysMonPanel?.applyTransparency();
                this._fileSearchPanel?.applyTransparency();
                this._taskMgrPanel?.applyTransparency();
                this._clipboardPanel?.applyTransparency();
                this._phoneWirelessPanel?.applyTransparency();
                this._welcomePopup?.applyTransparency();
                this._powerMenuPanel?.applyTransparency();
                this._shortcutsPanel?.applyTransparency();
                this._quickShare?.applyTransparency();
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
                this._appsPanel?.applyTransparency();
                this._sysMonPanel?.applyTransparency();
                this._fileSearchPanel?.applyTransparency();
                this._taskMgrPanel?.applyTransparency();
                this._clipboardPanel?.applyTransparency();
                this._phoneWirelessPanel?.applyTransparency();
                this._welcomePopup?.applyTransparency();
                this._powerMenuPanel?.applyTransparency();
                this._shortcutsPanel?.applyTransparency();
                this._quickShare?.applyTransparency();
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
                this._clipboardPanel?.setTrackingEnabled(
                    this._settings.get_boolean('enable-clipboard-history')
                );
            }),
            this._settings.connect('changed::enable-inline-calculator', () => {
                this._fileSearchPanel?.setCalculatorEnabled(
                    this._settings.get_boolean('enable-inline-calculator')
                );
            }),
            this._settings.connect('changed::enable-touch-keyboard', () => {
                this._touchKeyboard?.setEnabled(
                    this._settings.get_boolean('enable-touch-keyboard')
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
        this._stopAutoHideTimers();

        // Re-register dock chrome to toggle affectsStruts (false lets maximized windows use full height)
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
            if (this._shouldKeepDockVisible()) {
                this._showAutoHiddenDock();
            } else {
                this._hideAutoHiddenDock({ immediate: false });
            }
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

    _stopAutoHideTimers() {
        if (this._dockHidePollId) {
            GLib.Source.remove(this._dockHidePollId);
            this._dockHidePollId = 0;
        }
        if (this._dockHideDelayId) {
            GLib.Source.remove(this._dockHideDelayId);
            this._dockHideDelayId = 0;
        }
    }

    _shouldKeepDockVisible() {
        if (!this._dockAutoHide)
            return true;
        if (this._isLockScreenMode() || this._touchKeyboard?.isOpen)
            return false;

        // Only auto-hide when a normal window is maximized on the primary monitor
        if (!this._hasMaximizedWindow)
            return true;

        if (this._appsPanel?.isOpen || Main.overview.visible || this._windowPreview?.isOpen)
            return true;

        if (this._dash?._phoneMenu?.isOpen || this._dash?._draggedItem || this._dash?._dragPlaceholder)
            return true;

        // Keep visible if any dock app icon's right-click menu is currently open
        if (this._dash?._box) {
            for (const child of this._dash._box.get_children()) {
                if (child.child?._menu?.isOpen)
                    return true;
            }
        }

        // Check if cursor is over the dock area (with subtle top/side grace) or at the bottom edge
        const monitor = Main.layoutManager.primaryMonitor;
        if (monitor && this._container) {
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
        }

        return false;
    }

    _showAutoHiddenDock({ watch = true } = {}) {
        if (!this._dockAutoHide || !this._container || this._isLockScreenMode() || this._touchKeyboard?.isOpen)
            return;

        const monitor = Main.layoutManager.primaryMonitor;
        if (monitor?.inFullscreen)
            return;

        if (this._dockHideDelayId) {
            GLib.Source.remove(this._dockHideDelayId);
            this._dockHideDelayId = 0;
        }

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

            // Ensure dock overlays on top of maximized windows and chrome
            Main.uiGroup.set_child_above_sibling(this._container, null);
            Main.layoutManager._queueUpdateRegions?.();

            this._container.ease({
                translation_y: 0,
                opacity: 255,
                duration: 190,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => Main.layoutManager._queueUpdateRegions?.(),
            });
        }

        if (watch && this._hasMaximizedWindow)
            this._startAutoHideWatch();
        else if (!this._hasMaximizedWindow)
            this._stopAutoHideTimers();
    }

    _startAutoHideWatch() {
        if (!this._dockAutoHide || this._dockHidePollId)
            return;

        this._dockHidePollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
            if (!this._dockAutoHide || !this._dockRevealed) {
                this._dockHidePollId = 0;
                return GLib.SOURCE_REMOVE;
            }

            if (this._shouldKeepDockVisible()) {
                if (this._dockHideDelayId) {
                    GLib.Source.remove(this._dockHideDelayId);
                    this._dockHideDelayId = 0;
                }
            } else if (!this._dockHideDelayId) {
                this._dockHideDelayId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 360, () => {
                    this._dockHideDelayId = 0;
                    if (this._dockAutoHide && this._dockRevealed && !this._shouldKeepDockVisible())
                        this._hideAutoHiddenDock({ immediate: false });
                    return GLib.SOURCE_REMOVE;
                });
            }

            return GLib.SOURCE_CONTINUE;
        });
    }

    _hideAutoHiddenDock({ immediate = false } = {}) {
        if (!this._container)
            return;

        this._stopAutoHideTimers();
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

        // Stop suppressing overview shortly after startup finishes so manual Workspaces stays unaffected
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
        if (this._welcomeShownThisSession || this._welcomeDelayId || !this._welcomePopup || !this._settings)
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
            if (!this._welcomePopup || !this._settings || this._isLockScreenMode())
                return GLib.SOURCE_REMOVE;
            if (this._welcomeShownThisSession || !this._settings.get_boolean('show-welcome-popup'))
                return GLib.SOURCE_REMOVE;

            this._welcomeShownThisSession = true;
            this._welcomePopup.open();
            return GLib.SOURCE_REMOVE;
        });
    }

    _isAnyPanelOpen() {
        return Boolean(
            this._appsPanel?.isOpen ||
            this._sysMonPanel?.isOpen ||
            this._fileSearchPanel?.isOpen ||
            this._taskMgrPanel?.isOpen ||
            this._clipboardPanel?.isOpen ||
            this._phoneWirelessPanel?.isOpen ||
            this._welcomePopup?.isOpen ||
            this._powerMenuPanel?.isOpen
        );
    }

    _openPhoneWirelessPanel() {
        if (this._isLockScreenMode() || !this._phoneWirelessPanel)
            return;

        this._windowPreview?.hideImmediate();
        if (this._appsPanel?.isOpen)
            this._appsPanel.close({ immediate: true });
        if (this._sysMonPanel?.isOpen)
            this._sysMonPanel.close({ immediate: true });
        if (this._fileSearchPanel?.isOpen)
            this._fileSearchPanel.close({ immediate: true });
        if (this._taskMgrPanel?.isOpen)
            this._taskMgrPanel.close({ immediate: true });
        if (this._clipboardPanel?.isOpen)
            this._clipboardPanel.close({ immediate: true });
        if (this._powerMenuPanel?.isOpen)
            this._powerMenuPanel.close({ immediate: true });

        this._phoneWirelessPanel.open();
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
            this._touchKeyboard?.close({ immediate: true });
            this._windowPreview?.hideImmediate();
            this._appsPanel?.close({ immediate: true });
            this._sysMonPanel?.close({ immediate: true });
            this._fileSearchPanel?.close({ immediate: true });
            this._taskMgrPanel?.close({ immediate: true });
            this._clipboardPanel?.close({ immediate: true });
            this._phoneWirelessPanel?.close({ immediate: true });
            this._welcomePopup?.close({ immediate: true });
            this._powerMenuPanel?.close({ immediate: true });
            this._shortcutsPanel?.close({ immediate: true });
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
                this._showAutoHiddenDock({ watch: false });
            } else if (this._dockRevealed) {
                if (this._shouldKeepDockVisible())
                    this._startAutoHideWatch();
                else
                    this._hideAutoHiddenDock({ immediate: false });
            }
        }
    }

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

    _updateQuickSettingsBg() {
        const qsMenu = Main.panel?.statusArea?.quickSettings?.menu;
        if (!qsMenu?.box)
            return;
        qsMenu.box.set_style(`background-color: ${this._getThemeSurfaceRgba(0.9)};`);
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

        // Defer by one main-loop turn so the Apps Panel's POPUP modal grab and
        // Super key-release event fully unwind before Overview grabs focus.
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
                if (this._syncingShowApps || !this._appsPanel)
                    return;

                if (dockShowApps.checked)
                    this._appsPanel.open();
                else
                    this._appsPanel.close();
            },
            this
        );

        Main.overview.connectObject(
            'showing', () => {
                this._windowPreview?.hideImmediate();
                if (this._appsPanel?.isOpen)
                    this._appsPanel.close();
                if (this._sysMonPanel?.isOpen)
                    this._sysMonPanel.close({ immediate: true });
                if (this._fileSearchPanel?.isOpen)
                    this._fileSearchPanel.close({ immediate: true });
                if (this._taskMgrPanel?.isOpen)
                    this._taskMgrPanel.close({ immediate: true });
                if (this._clipboardPanel?.isOpen)
                    this._clipboardPanel.close({ immediate: true });
                if (this._phoneWirelessPanel?.isOpen)
                    this._phoneWirelessPanel.close({ immediate: true });
                if (this._welcomePopup?.isOpen)
                    this._welcomePopup.close({ immediate: true });
                if (this._powerMenuPanel?.isOpen)
                    this._powerMenuPanel.close({ immediate: true });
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
                if (this._dockAutoHide && this._dockRevealed)
                    this._startAutoHideWatch();
            },
            this
        );
    }

    _disableNativeAppGrid() {
        const controls = Main.overview?._overview?._controls;

        // Redirect Main.overview.showApps() to our dedicated Apps Panel
        if (typeof Main.overview?.showApps === 'function') {
            this._origShowApps = Main.overview.showApps;
            Main.overview.showApps = () => {
                this._appsPanel?.open();
            };
        }

        if (!controls)
            return;

        // Clamp overview state adjustment to WINDOW_PICKER (1) so touchpad gestures
        // and swipe-ups can never slide into GNOME's built-in APP_GRID (2)
        if (controls._stateAdjustment) {
            this._origStateAdjUpper = controls._stateAdjustment.upper;
            const maxState = OverviewControls.ControlsState.WINDOW_PICKER;
            if (controls._stateAdjustment.value > maxState)
                controls._stateAdjustment.value = maxState;
            controls._stateAdjustment.upper = maxState;
        }

        // Redirect Super+A (toggle-application-view) to our dedicated Apps Panel
        if (typeof controls._toggleAppsPage === 'function') {
            this._origToggleAppsPage = controls._toggleAppsPage;
            controls._toggleAppsPage = () => {
                this._appsPanel?.toggle();
            };
        }

        // Prevent the built-in overview dash button from ever activating APP_GRID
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

        // Hide the native AppDisplay actor so it can never render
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

    _bindSystemMonitorShortcut() {
        Main.wm.addKeybinding(
            'toggle-system-monitor-shortcut',
            this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._toggleSystemMonitor()
        );
    }

    _unbindSystemMonitorShortcut() {
        try {
            Main.wm.removeKeybinding('toggle-system-monitor-shortcut');
        } catch {
            // Keybinding already removed
        }
    }

    _toggleSystemMonitor() {
        if (this._isLockScreenMode() || !this._sysMonPanel)
            return;

        const nowUs = GLib.get_monotonic_time();
        if (this._lastSysMonToggleUs > 0 && (nowUs - this._lastSysMonToggleUs) < SUPER_DEDUP_US)
            return;
        this._lastSysMonToggleUs = nowUs;

        if (this._sysMonPanel.isOpen) {
            this._sysMonPanel.close();
            return;
        }

        this._windowPreview?.hideImmediate();
        if (this._appsPanel?.isOpen)
            this._appsPanel.close({ immediate: true });
        if (this._fileSearchPanel?.isOpen)
            this._fileSearchPanel.close({ immediate: true });
        if (this._taskMgrPanel?.isOpen)
            this._taskMgrPanel.close({ immediate: true });
        if (this._clipboardPanel?.isOpen)
            this._clipboardPanel.close({ immediate: true });
        if (this._phoneWirelessPanel?.isOpen)
            this._phoneWirelessPanel.close({ immediate: true });
        if (this._powerMenuPanel?.isOpen)
            this._powerMenuPanel.close({ immediate: true });
        if (this._shortcutsPanel?.isOpen)
            this._shortcutsPanel.close({ immediate: true });

        this._sysMonPanel.open();
    }

    _bindFileSearchShortcut() {
        Main.wm.addKeybinding(
            'toggle-file-search-shortcut',
            this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._toggleFileSearch()
        );
    }

    _unbindFileSearchShortcut() {
        try {
            Main.wm.removeKeybinding('toggle-file-search-shortcut');
        } catch {
            // Keybinding already removed
        }
    }

    _toggleFileSearch() {
        if (this._isLockScreenMode() || !this._fileSearchPanel)
            return;

        const nowUs = GLib.get_monotonic_time();
        if (this._lastFileSearchToggleUs > 0 && (nowUs - this._lastFileSearchToggleUs) < SUPER_DEDUP_US)
            return;
        this._lastFileSearchToggleUs = nowUs;

        if (this._fileSearchPanel.isOpen) {
            this._fileSearchPanel.close();
            return;
        }

        this._windowPreview?.hideImmediate();
        if (this._appsPanel?.isOpen)
            this._appsPanel.close({ immediate: true });
        if (this._sysMonPanel?.isOpen)
            this._sysMonPanel.close({ immediate: true });
        if (this._taskMgrPanel?.isOpen)
            this._taskMgrPanel.close({ immediate: true });
        if (this._clipboardPanel?.isOpen)
            this._clipboardPanel.close({ immediate: true });
        if (this._phoneWirelessPanel?.isOpen)
            this._phoneWirelessPanel.close({ immediate: true });
        if (this._powerMenuPanel?.isOpen)
            this._powerMenuPanel.close({ immediate: true });
        if (this._shortcutsPanel?.isOpen)
            this._shortcutsPanel.close({ immediate: true });

        this._fileSearchPanel.open();
    }

    _bindTaskManagerShortcut() {
        Main.wm.addKeybinding(
            'toggle-task-manager-shortcut',
            this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._toggleTaskManager()
        );
    }

    _unbindTaskManagerShortcut() {
        try {
            Main.wm.removeKeybinding('toggle-task-manager-shortcut');
        } catch {
            // Keybinding already removed
        }
    }

    _toggleTaskManager() {
        if (this._isLockScreenMode() || !this._taskMgrPanel)
            return;

        const nowUs = GLib.get_monotonic_time();
        if (this._lastTaskMgrToggleUs > 0 && (nowUs - this._lastTaskMgrToggleUs) < SUPER_DEDUP_US)
            return;
        this._lastTaskMgrToggleUs = nowUs;

        if (this._taskMgrPanel.isOpen) {
            this._taskMgrPanel.close();
            return;
        }

        this._windowPreview?.hideImmediate();
        if (this._appsPanel?.isOpen)
            this._appsPanel.close({ immediate: true });
        if (this._sysMonPanel?.isOpen)
            this._sysMonPanel.close({ immediate: true });
        if (this._fileSearchPanel?.isOpen)
            this._fileSearchPanel.close({ immediate: true });
        if (this._clipboardPanel?.isOpen)
            this._clipboardPanel.close({ immediate: true });
        if (this._phoneWirelessPanel?.isOpen)
            this._phoneWirelessPanel.close({ immediate: true });
        if (this._powerMenuPanel?.isOpen)
            this._powerMenuPanel.close({ immediate: true });
        if (this._shortcutsPanel?.isOpen)
            this._shortcutsPanel.close({ immediate: true });

        this._taskMgrPanel.open();
    }

    _bindClipboardShortcut() {
        Main.wm.addKeybinding(
            'toggle-clipboard-shortcut',
            this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._toggleClipboardPanel()
        );
    }

    _unbindClipboardShortcut() {
        try {
            Main.wm.removeKeybinding('toggle-clipboard-shortcut');
        } catch {
            // Keybinding already removed
        }
    }

    _toggleClipboardPanel() {
        if (this._isLockScreenMode() || !this._clipboardPanel)
            return;

        const nowUs = GLib.get_monotonic_time();
        if (this._lastClipboardToggleUs > 0 && (nowUs - this._lastClipboardToggleUs) < SUPER_DEDUP_US)
            return;
        this._lastClipboardToggleUs = nowUs;

        if (this._clipboardPanel.isOpen) {
            this._clipboardPanel.close();
            return;
        }

        this._windowPreview?.hideImmediate();
        if (this._appsPanel?.isOpen)
            this._appsPanel.close({ immediate: true });
        if (this._sysMonPanel?.isOpen)
            this._sysMonPanel.close({ immediate: true });
        if (this._fileSearchPanel?.isOpen)
            this._fileSearchPanel.close({ immediate: true });
        if (this._taskMgrPanel?.isOpen)
            this._taskMgrPanel.close({ immediate: true });
        if (this._phoneWirelessPanel?.isOpen)
            this._phoneWirelessPanel.close({ immediate: true });
        if (this._powerMenuPanel?.isOpen)
            this._powerMenuPanel.close({ immediate: true });
        if (this._shortcutsPanel?.isOpen)
            this._shortcutsPanel.close({ immediate: true });

        this._clipboardPanel.open();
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

    _bindPowerMenuShortcut() {
        Main.wm.addKeybinding(
            'toggle-power-menu-shortcut',
            this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._togglePowerMenu()
        );
    }

    _unbindPowerMenuShortcut() {
        try {
            Main.wm.removeKeybinding('toggle-power-menu-shortcut');
        } catch {
            // Keybinding already removed
        }
    }

    _togglePowerMenu() {
        if (this._isLockScreenMode() || !this._powerMenuPanel)
            return;

        const nowUs = GLib.get_monotonic_time();
        if (this._lastPowerMenuToggleUs > 0 && (nowUs - this._lastPowerMenuToggleUs) < SUPER_DEDUP_US)
            return;
        this._lastPowerMenuToggleUs = nowUs;

        if (this._powerMenuPanel.isOpen) {
            this._powerMenuPanel.close();
            return;
        }

        this._windowPreview?.hideImmediate();
        if (this._appsPanel?.isOpen)
            this._appsPanel.close({ immediate: true });
        if (this._sysMonPanel?.isOpen)
            this._sysMonPanel.close({ immediate: true });
        if (this._fileSearchPanel?.isOpen)
            this._fileSearchPanel.close({ immediate: true });
        if (this._taskMgrPanel?.isOpen)
            this._taskMgrPanel.close({ immediate: true });
        if (this._clipboardPanel?.isOpen)
            this._clipboardPanel.close({ immediate: true });
        if (this._phoneWirelessPanel?.isOpen)
            this._phoneWirelessPanel.close({ immediate: true });
        if (this._welcomePopup?.isOpen)
            this._welcomePopup.close({ immediate: true });
        if (this._shortcutsPanel?.isOpen)
            this._shortcutsPanel.close({ immediate: true });

        this._powerMenuPanel.open();
    }

    _bindShortcutsPanelShortcut() {
        Main.wm.addKeybinding(
            'toggle-shortcuts-panel-shortcut',
            this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._toggleShortcutsPanel()
        );
    }

    _unbindShortcutsPanelShortcut() {
        try {
            Main.wm.removeKeybinding('toggle-shortcuts-panel-shortcut');
        } catch {
            // Keybinding already removed
        }
    }

    _toggleShortcutsPanel() {
        if (this._isLockScreenMode() || !this._shortcutsPanel)
            return;

        const nowUs = GLib.get_monotonic_time();
        if (this._lastShortcutsToggleUs > 0 && (nowUs - this._lastShortcutsToggleUs) < SUPER_DEDUP_US)
            return;
        this._lastShortcutsToggleUs = nowUs;

        if (this._shortcutsPanel.isOpen) {
            this._shortcutsPanel.close();
            return;
        }

        this._windowPreview?.hideImmediate();
        if (this._appsPanel?.isOpen)
            this._appsPanel.close({ immediate: true });
        if (this._sysMonPanel?.isOpen)
            this._sysMonPanel.close({ immediate: true });
        if (this._fileSearchPanel?.isOpen)
            this._fileSearchPanel.close({ immediate: true });
        if (this._taskMgrPanel?.isOpen)
            this._taskMgrPanel.close({ immediate: true });
        if (this._clipboardPanel?.isOpen)
            this._clipboardPanel.close({ immediate: true });
        if (this._phoneWirelessPanel?.isOpen)
            this._phoneWirelessPanel.close({ immediate: true });
        if (this._welcomePopup?.isOpen)
            this._welcomePopup.close({ immediate: true });
        if (this._powerMenuPanel?.isOpen)
            this._powerMenuPanel.close({ immediate: true });

        this._shortcutsPanel.open();
    }

    _handleSuperTap() {
        if (this._isLockScreenMode())
            return;

        const nowUs = GLib.get_monotonic_time();
        if (this._lastSuperEventUs > 0 && (nowUs - this._lastSuperEventUs) < SUPER_DEDUP_US)
            return;
        this._lastSuperEventUs = nowUs;

        this._windowPreview?.hideImmediate();

        if (this._shortcutsPanel?.isOpen) {
            this._lastSuperOpenUs = 0;
            this._shortcutsPanel.close();
            return;
        }

        if (this._powerMenuPanel?.isOpen) {
            this._lastSuperOpenUs = 0;
            this._powerMenuPanel.close();
            return;
        }

        if (this._welcomePopup?.isOpen) {
            this._lastSuperOpenUs = 0;
            this._welcomePopup.close();
            return;
        }

        if (this._phoneWirelessPanel?.isOpen) {
            this._lastSuperOpenUs = 0;
            this._phoneWirelessPanel.close();
            return;
        }

        if (this._clipboardPanel?.isOpen) {
            this._lastSuperOpenUs = 0;
            this._clipboardPanel.close();
            return;
        }

        if (this._taskMgrPanel?.isOpen) {
            this._lastSuperOpenUs = 0;
            this._taskMgrPanel.close();
            return;
        }

        if (this._fileSearchPanel?.isOpen) {
            this._lastSuperOpenUs = 0;
            this._fileSearchPanel.close();
            return;
        }

        if (this._sysMonPanel?.isOpen) {
            this._lastSuperOpenUs = 0;
            this._sysMonPanel.close();
            return;
        }

        if (Main.overview.visible) {
            this._lastSuperOpenUs = 0;
            Main.overview.hide();
            return;
        }

        if (this._appsPanel?.isOpen) {
            const isDoubleTap =
                this._lastSuperOpenUs > 0 &&
                (nowUs - this._lastSuperOpenUs) / 1000 <= SUPER_DOUBLE_TAP_MS;

            this._lastSuperOpenUs = 0;

            if (isDoubleTap) {
                this._appsPanel.close({ immediate: true });
                this._openWorkspacesView();
            } else {
                this._appsPanel.close();
            }
            return;
        }

        this._appsPanel?.open();
        if (this._appsPanel?.isOpen)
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

    disable() {
        this._stopAutoHideTimers();

        if (this._repositionIdleId) {
            GLib.Source.remove(this._repositionIdleId);
            this._repositionIdleId = 0;
        }

        if (this._dateMenuMoveIdleId) {
            GLib.Source.remove(this._dateMenuMoveIdleId);
            this._dateMenuMoveIdleId = 0;
        }

        if (this._panelBgIdleId) {
            GLib.Source.remove(this._panelBgIdleId);
            this._panelBgIdleId = 0;
        }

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

        this._unbindShortcutsPanelShortcut();
        this._unbindPowerMenuShortcut();
        this._restoreSystemCtrlAltDelete();
        this._unbindFileConverterShortcut();
        this._unbindClipboardShortcut();
        this._unbindTaskManagerShortcut();
        this._unbindFileSearchShortcut();
        this._unbindSystemMonitorShortcut();
        this._restoreSuperKey();
        this._restoreNativeAppGrid();

        if (this._touchKeyboard) {
            this._touchKeyboard.disable();
            this._touchKeyboard = null;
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

        if (this._shortcutsPanel) {
            this._shortcutsPanel.destroy();
            this._shortcutsPanel = null;
        }

        if (this._powerMenuPanel) {
            this._powerMenuPanel.destroy();
            this._powerMenuPanel = null;
        }

        if (this._welcomePopup) {
            this._welcomePopup.destroy();
            this._welcomePopup = null;
        }

        if (this._phoneWirelessPanel) {
            this._phoneWirelessPanel.destroy();
            this._phoneWirelessPanel = null;
        }

        if (this._clipboardPanel) {
            this._clipboardPanel.destroy();
            this._clipboardPanel = null;
        }

        if (this._taskMgrPanel) {
            this._taskMgrPanel.destroy();
            this._taskMgrPanel = null;
        }

        if (this._fileSearchPanel) {
            this._fileSearchPanel.destroy();
            this._fileSearchPanel = null;
        }

        if (this._sysMonPanel) {
            this._sysMonPanel.destroy();
            this._sysMonPanel = null;
        }

        if (this._appsPanel) {
            this._appsPanel.destroy();
            this._appsPanel = null;
        }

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
