import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { ModalPanelBase } from '../core/modalPanelBase.js';

const ACTIONS = [
    {
        id: 'suspend',
        label: 'Suspend',
        iconNames: ['system-suspend-symbolic', 'weather-clear-night-symbolic', 'media-playback-pause-symbolic'],
        canProp: 'can_suspend',
        method: 'activateSuspend',
        danger: false,
    },
    {
        id: 'restart',
        label: 'Restart',
        iconNames: ['system-reboot-symbolic', 'view-refresh-symbolic'],
        canProp: 'can_restart',
        method: 'activateRestart',
        danger: false,
    },
    {
        id: 'poweroff',
        label: 'Power Off',
        iconNames: ['system-shutdown-symbolic'],
        canProp: 'can_power_off',
        method: 'activatePowerOff',
        danger: true,
    },
    {
        id: 'logout',
        label: 'Log Out',
        iconNames: ['system-log-out-symbolic', 'application-exit-symbolic'],
        canProp: 'can_logout',
        method: 'activateLogout',
        danger: false,
    },
];

function isSuperKeySymbol(symbol) {
    return (
        symbol === Clutter.KEY_Super_L ||
        symbol === Clutter.KEY_Super_R ||
        symbol === Clutter.KEY_Meta_L ||
        symbol === Clutter.KEY_Meta_R
    );
}

export class PowerMenuPanel extends ModalPanelBase {
    constructor({ settings, onToggleShortcut = null }) {
        super({
            settings,
            backdropName: 'slateOSPowerMenuBackdrop',
            backdropClass: 'slateos-powermenu-backdrop',
            panelName: 'slateOSPowerMenuPanel',
            panelClass: 'slateos-powermenu-panel',
            maxAlpha: 0.90,
            animation: 'slide',
            openDurationMs: 180,
            closeDurationMs: 120,
            canFocusBackdrop: true,
            lazyUI: true,
        });
        this._onToggleShortcut = onToggleShortcut;
        this._systemActions = SystemActions.getDefault();
        this._selectedIndex = -1;
        this._actionButtons = [];
        this._superKeyDown = false;
        this._superComboUsed = false;
    }

    _onCapturedEvent(event) {
        const type = event.type();

        if (type === Clutter.EventType.BUTTON_PRESS) {
            if (this._superKeyDown)
                this._superComboUsed = true;
            return Clutter.EVENT_PROPAGATE;
        }

        if (type === Clutter.EventType.KEY_PRESS) {
            const sym = event.get_key_symbol();
            const state = event.get_state();

            if (isSuperKeySymbol(sym)) {
                this._superKeyDown = true;
                this._superComboUsed = false;
                return Clutter.EVENT_PROPAGATE;
            }
            if (this._superKeyDown)
                this._superComboUsed = true;

            // Pressing Ctrl+Alt+Delete again closes the panel
            const hasCtrl = Boolean(state & Clutter.ModifierType.CONTROL_MASK);
            const hasAlt = Boolean(state & Clutter.ModifierType.MOD1_MASK);
            if (hasCtrl && hasAlt && sym === Clutter.KEY_Delete) {
                if (this._onToggleShortcut)
                    this._onToggleShortcut();
                else
                    this.close();
                return Clutter.EVENT_STOP;
            }

            if (sym === Clutter.KEY_Escape) {
                this.close();
                return Clutter.EVENT_STOP;
            }

            if (sym === Clutter.KEY_Right || sym === Clutter.KEY_Tab) {
                this._moveSelection(1);
                return Clutter.EVENT_STOP;
            }

            if (sym === Clutter.KEY_Left || sym === Clutter.KEY_ISO_Left_Tab) {
                this._moveSelection(-1);
                return Clutter.EVENT_STOP;
            }

            if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_space) {
                if (this._selectedIndex >= 0 && this._actionButtons[this._selectedIndex]) {
                    const entry = this._actionButtons[this._selectedIndex];
                    if (entry.btn.reactive)
                        this._triggerAction(entry.action);
                }
                return Clutter.EVENT_STOP;
            }
        } else if (type === Clutter.EventType.KEY_RELEASE) {
            const sym = event.get_key_symbol();
            if (isSuperKeySymbol(sym)) {
                const wasCombo = this._superComboUsed;
                this._superKeyDown = false;
                this._superComboUsed = false;
                if (!wasCombo && this._isOpen) {
                    this.close();
                    return Clutter.EVENT_STOP;
                }
            }
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _buildPanelContent(panel) {

        // Header
        const header = new St.BoxLayout({
            style_class: 'slateos-powermenu-header',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        header.add_child(new St.Label({
            style_class: 'slateos-powermenu-title',
            text: 'Power Options',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        }));

        header.add_child(new St.Label({
            style_class: 'slateos-powermenu-shortcut',
            text: 'Ctrl + Alt + Del',
            y_align: Clutter.ActorAlign.CENTER,
        }));

        const closeBtn = new St.Button({
            style_class: 'slateos-powermenu-close',
            can_focus: false,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                icon_name: 'window-close-symbolic',
                icon_size: 15,
            }),
        });
        closeBtn.connect('clicked', () => this.close());
        header.add_child(closeBtn);

        this._panel.add_child(header);

        // 4 horizontal action cards: Suspend, Restart, Power Off, Log Out
        const cardsRow = new St.BoxLayout({
            style_class: 'slateos-powermenu-grid',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        cardsRow.layout_manager.homogeneous = true;

        this._actionButtons = [];
        for (let i = 0; i < ACTIONS.length; i++) {
            const action = ACTIONS[i];
            const btn = new St.Button({
                style_class: action.danger
                    ? 'slateos-powermenu-card danger'
                    : 'slateos-powermenu-card',
                can_focus: true,
                track_hover: true,
                x_expand: true,
            });

            const content = new St.BoxLayout({
                style_class: 'slateos-powermenu-card-box',
                orientation: Clutter.Orientation.VERTICAL,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
            });

            const iconBadge = new St.Bin({
                style_class: action.danger
                    ? 'slateos-powermenu-icon-badge danger'
                    : 'slateos-powermenu-icon-badge',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                child: new St.Icon({
                    gicon: Gio.ThemedIcon.new_from_names(action.iconNames),
                    icon_size: 24,
                    style_class: action.danger
                        ? 'slateos-powermenu-icon danger'
                        : 'slateos-powermenu-icon',
                }),
            });

            const label = new St.Label({
                style_class: 'slateos-powermenu-card-label',
                text: action.label,
                x_align: Clutter.ActorAlign.CENTER,
            });

            content.add_child(iconBadge);
            content.add_child(label);
            btn.set_child(content);

            btn.connect('enter-event', () => {
                if (btn.reactive)
                    this._setSelectedIndex(i);
                return Clutter.EVENT_PROPAGATE;
            });

            btn.connect('clicked', () => {
                if (btn.reactive)
                    this._triggerAction(action);
            });

            this._actionButtons.push({ btn, action });
            cardsRow.add_child(btn);
        }

        this._panel.add_child(cardsRow);

        this._panel.add_child(new St.Label({
            style_class: 'slateos-powermenu-footer',
            text: 'Use arrow keys and Enter to select · Esc to cancel',
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        }));
    }

    _syncCapabilities() {
        try {
            this._systemActions?.forceUpdate?.();
        } catch {
            // Ignore update errors
        }

        for (const { btn, action } of this._actionButtons) {
            let allowed = true;
            try {
                const propVal = this._systemActions?.[action.canProp];
                if (typeof propVal === 'boolean')
                    allowed = propVal;
            } catch {
                allowed = true;
            }

            btn.reactive = allowed;
            btn.can_focus = allowed;
            btn.opacity = allowed ? 255 : 100;
            if (!allowed)
                btn.add_style_pseudo_class('insensitive');
            else
                btn.remove_style_pseudo_class('insensitive');
        }
    }

    _setSelectedIndex(index) {
        if (this._selectedIndex >= 0 && this._actionButtons[this._selectedIndex])
            this._actionButtons[this._selectedIndex].btn.remove_style_class_name('selected');

        this._selectedIndex = index;
        if (index >= 0 && this._actionButtons[index]?.btn?.reactive)
            this._actionButtons[index].btn.add_style_class_name('selected');
    }

    _moveSelection(delta) {
        const count = this._actionButtons.length;
        if (count === 0)
            return;

        let idx = this._selectedIndex;
        for (let step = 0; step < count; step++) {
            idx = idx < 0
                ? (delta > 0 ? 0 : count - 1)
                : (idx + delta + count) % count;
            if (this._actionButtons[idx]?.btn?.reactive) {
                this._setSelectedIndex(idx);
                return;
            }
        }
    }

    _triggerAction(action) {
        this.close({ immediate: true });

        GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            try {
                const fn = this._systemActions?.[action.method];
                if (typeof fn === 'function')
                    fn.call(this._systemActions);
            } catch (e) {
                console.error(`[SlateOS] Failed to run ${action.label}: ${e.message}`);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _computePanelGeometry(monitor, scaleFactor) {
        return {
            width: Math.min(
                Math.round(560 * scaleFactor),
                Math.floor(monitor.width * 0.92)
            ),
        };
    }

    _onBeforeOpen() {
        if (Main.overview.visible)
            Main.overview.hide();
        this._superKeyDown = false;
        this._superComboUsed = false;
        this._syncCapabilities();
        this._setSelectedIndex(-1);
    }

    _onBeforeClose() {
        this._superKeyDown = false;
        this._superComboUsed = false;
    }

    _onDestroy() {
        this._actionButtons = [];
        this._systemActions = null;
        this._onToggleShortcut = null;
    }
}
