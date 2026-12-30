import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { applyPanelBlur } from './modalPanelBase.js';

const SHOW_DELAY_MS = 300;
const HIDE_DELAY_MS = 220;
const MAX_PREVIEW_WINDOWS = 5;
const THUMB_WIDTH = 184;
const THUMB_HEIGHT = 112;

export class DockWindowPreviewPopup {
    constructor({ settings, onHidden = null }) {
        this._settings = settings;
        this._onHidden = onHidden;
        this._enabled = this._settings?.get_boolean('enable-window-previews') ?? true;

        this._isOpen = false;
        this._pointerInsidePopup = false;
        this._activeApp = null;
        this._anchorActor = null;
        this._showTimerId = 0;
        this._hideTimerId = 0;

        this._buildUI();
    }

    get isOpen() {
        return this._isOpen;
    }

    setEnabled(enabled) {
        this._enabled = Boolean(enabled);
        if (!this._enabled)
            this.hideImmediate();
    }

    _buildUI() {
        this._popup = new St.BoxLayout({
            name: 'slateOSWindowPreviewPopup',
            style_class: 'slateos-winpreview-popup',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            visible: false,
        });

        this._headerLabel = new St.Label({
            style_class: 'slateos-winpreview-header',
            x_align: Clutter.ActorAlign.START,
        });

        this._cardsRow = new St.BoxLayout({
            style_class: 'slateos-winpreview-row',
            orientation: Clutter.Orientation.HORIZONTAL,
        });

        this._popup.add_child(this._headerLabel);
        this._popup.add_child(this._cardsRow);

        this._popup.connect('enter-event', () => {
            this._pointerInsidePopup = true;
            this._cancelHideTimer();
            return Clutter.EVENT_PROPAGATE;
        });

        this._popup.connect('leave-event', () => {
            this._pointerInsidePopup = false;
            this.scheduleHide();
            return Clutter.EVENT_PROPAGATE;
        });

        Main.uiGroup.add_child(this._popup);
        this.applyTransparency();
    }

    applyTransparency() {
        if (!this._popup || !this._settings)
            return;

        const transparency = this._settings.get_int('dock-transparency');
        const alpha = Math.max(0.75, Math.min(1, (100 - transparency) / 100));
        const rgb = this._settings.get_string('theme-mode') === 'light'
            ? '247, 247, 247'
            : '26, 26, 26';

        this._popup.set_style(
            `background-color: rgba(${rgb}, ${alpha.toFixed(2)});`
        );

        let blurEnabled = false;
        try {
            blurEnabled = this._settings.get_boolean('enable-panel-blur');
        } catch {
            blurEnabled = false;
        }
        applyPanelBlur(this._popup, blurEnabled && alpha < 0.99, { radius: 20 });
    }

    _cancelShowTimer() {
        if (this._showTimerId) {
            GLib.Source.remove(this._showTimerId);
            this._showTimerId = 0;
        }
    }

    _cancelHideTimer() {
        if (this._hideTimerId) {
            GLib.Source.remove(this._hideTimerId);
            this._hideTimerId = 0;
        }
    }

    _getAppWindows(app) {
        if (!app)
            return [];

        const raw = app.get_windows?.() ?? [];
        return raw.filter(win => {
            if (!win || win.skip_taskbar)
                return false;
            const wt = win.window_type;
            return (
                wt === Meta.WindowType.NORMAL ||
                wt === Meta.WindowType.DIALOG ||
                wt === Meta.WindowType.MODAL_DIALOG ||
                wt === Meta.WindowType.UTILITY
            );
        });
    }

    onIconEnter(app, anchorActor) {
        if (!this._enabled || !app || !anchorActor)
            return;

        const windows = this._getAppWindows(app);
        if (windows.length === 0) {
            this.scheduleHide();
            return;
        }

        this._cancelHideTimer();

        if (this._isOpen && this._activeApp === app && this._anchorActor === anchorActor)
            return;

        this._cancelShowTimer();
        const delay = this._isOpen ? 80 : SHOW_DELAY_MS;
        this._showTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, delay, () => {
            this._showTimerId = 0;
            this._showForApp(app, anchorActor);
            return GLib.SOURCE_REMOVE;
        });
    }

    onIconLeave(anchorActor) {
        if (this._anchorActor === anchorActor || !this._isOpen)
            this._cancelShowTimer();
        this.scheduleHide();
    }

    scheduleHide() {
        this._cancelHideTimer();
        this._hideTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HIDE_DELAY_MS, () => {
            this._hideTimerId = 0;
            if (!this._pointerInsidePopup)
                this.hide();
            return GLib.SOURCE_REMOVE;
        });
    }

    _showForApp(app, anchorActor) {
        if (!this._enabled || !app || !anchorActor || !anchorActor.get_stage())
            return;

        const windows = this._getAppWindows(app);
        if (windows.length === 0) {
            this.hideImmediate();
            return;
        }

        // Hide the dock's default text tooltip while previews are shown
        try {
            anchorActor.hideLabel?.();
        } catch {
            // Ignore if anchor doesn't expose hideLabel
        }

        this._activeApp = app;
        this._anchorActor = anchorActor;
        this._rebuildCards(app, windows);

        this.applyTransparency();
        this._popup.show();
        Main.uiGroup.set_child_above_sibling(this._popup, null);
        this._positionAboveAnchor(anchorActor);

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._popup.remove_all_transitions();

        if (!this._isOpen) {
            this._popup.opacity = 0;
            this._popup.translation_y = Math.round(8 * scaleFactor);
        }

        this._isOpen = true;
        this._popup.ease({
            opacity: 255,
            translation_y: 0,
            duration: 140,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    _rebuildCards(app, windows) {
        this._cardsRow.destroy_all_children();

        const appName = app.get_name?.() || 'Application';
        const suffix = windows.length > 1 ? ` · ${windows.length} windows` : '';
        this._headerLabel.text = `${appName}${suffix}`;

        const focusWin = global.display?.focus_window ?? null;
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const thumbW = Math.round(THUMB_WIDTH * scaleFactor);
        const thumbH = Math.round(THUMB_HEIGHT * scaleFactor);

        const slice = windows.slice(0, MAX_PREVIEW_WINDOWS);
        for (const win of slice) {
            const isFocused = focusWin === win;
            const card = new St.Button({
                style_class: isFocused
                    ? 'slateos-winpreview-card focused'
                    : 'slateos-winpreview-card',
                can_focus: false,
                track_hover: true,
            });

            const vbox = new St.BoxLayout({
                style_class: 'slateos-winpreview-card-box',
                orientation: Clutter.Orientation.VERTICAL,
            });

            const titleRow = new St.BoxLayout({
                style_class: 'slateos-winpreview-card-top',
                orientation: Clutter.Orientation.HORIZONTAL,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const titleLabel = new St.Label({
                style_class: 'slateos-winpreview-card-title',
                text: win.get_title?.() || appName,
                x_expand: true,
                x_align: Clutter.ActorAlign.START,
            });
            titleLabel.clutter_text.set({
                ellipsize: Pango.EllipsizeMode.END,
                line_wrap: false,
                single_line_mode: true,
            });

            const closeBtn = new St.Button({
                style_class: 'slateos-winpreview-close',
                can_focus: false,
                track_hover: true,
                y_align: Clutter.ActorAlign.CENTER,
                child: new St.Icon({
                    icon_name: 'window-close-symbolic',
                    icon_size: 12,
                }),
            });

            closeBtn.connect('button-press-event', () => Clutter.EVENT_STOP);
            closeBtn.connect('button-release-event', (_actor, event) => {
                if (event.get_button() === 1) {
                    try {
                        win.delete(global.get_current_time());
                    } catch {
                        // Window already closed
                    }
                    GLib.timeout_add(GLib.PRIORITY_DEFAULT, 180, () => {
                        if (this._isOpen && this._activeApp === app) {
                            const remaining = this._getAppWindows(app);
                            if (remaining.length === 0)
                                this.hideImmediate();
                            else
                                this._showForApp(app, this._anchorActor);
                        }
                        return GLib.SOURCE_REMOVE;
                    });
                }
                return Clutter.EVENT_STOP;
            });

            titleRow.add_child(titleLabel);
            titleRow.add_child(closeBtn);
            vbox.add_child(titleRow);

            // Live window thumbnail via Clutter.Clone
            const thumbContainer = new St.Bin({
                style_class: 'slateos-winpreview-thumb',
                width: thumbW,
                height: thumbH,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                clip_to_allocation: true,
            });

            const winActor = win.get_compositor_private?.() ?? null;
            if (winActor && winActor.width > 0 && winActor.height > 0) {
                const scale = Math.min(thumbW / winActor.width, thumbH / winActor.height);
                const clone = new Clutter.Clone({
                    source: winActor,
                    width: Math.max(1, Math.round(winActor.width * scale)),
                    height: Math.max(1, Math.round(winActor.height * scale)),
                    reactive: false,
                });
                thumbContainer.set_child(clone);
            } else {
                thumbContainer.set_child(new St.Icon({
                    gicon: app.get_app_info?.()?.get_icon?.() ?? null,
                    icon_size: 36,
                }));
            }

            vbox.add_child(thumbContainer);
            card.set_child(vbox);

            card.connect('clicked', () => {
                this.hideImmediate();
                try {
                    Main.activateWindow(win);
                } catch {
                    app.activate?.();
                }
            });

            this._cardsRow.add_child(card);
        }
    }

    _positionAboveAnchor(anchorActor) {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || !anchorActor)
            return;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const [anchorX, anchorY] = anchorActor.get_transformed_position();
        const [anchorW] = anchorActor.get_transformed_size();

        const [, natW] = this._popup.get_preferred_width(-1);
        const [, natH] = this._popup.get_preferred_height(natW);

        const margin = Math.round(12 * scaleFactor);
        const gapAboveDock = Math.round(14 * scaleFactor);

        const desiredX = Math.round(anchorX + (anchorW - natW) / 2);
        const clampedX = Math.max(
            monitor.x + margin,
            Math.min(desiredX, monitor.x + monitor.width - natW - margin)
        );
        const targetY = Math.max(
            monitor.y + margin,
            Math.round(anchorY - natH - gapAboveDock)
        );

        this._popup.set_position(clampedX, targetY);
    }

    hide() {
        this._cancelShowTimer();
        this._cancelHideTimer();

        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._pointerInsidePopup = false;
        this._activeApp = null;
        this._anchorActor = null;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._popup.remove_all_transitions();
        this._popup.ease({
            opacity: 0,
            translation_y: Math.round(6 * scaleFactor),
            duration: 110,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._isOpen && this._popup) {
                    this._popup.hide();
                    this._cardsRow?.destroy_all_children();
                    this._onHidden?.();
                }
            },
        });
    }

    hideImmediate() {
        this._cancelShowTimer();
        this._cancelHideTimer();

        this._isOpen = false;
        this._pointerInsidePopup = false;
        this._activeApp = null;
        this._anchorActor = null;

        if (this._popup) {
            this._popup.remove_all_transitions();
            this._popup.opacity = 0;
            this._popup.translation_y = 0;
            this._popup.hide();
        }
        this._cardsRow?.destroy_all_children();
    }

    destroy() {
        this.hideImmediate();

        if (this._popup) {
            this._popup.destroy();
            this._popup = null;
            this._cardsRow = null;
            this._headerLabel = null;
        }

        this._settings = null;
        this._onHidden = null;
    }
}
