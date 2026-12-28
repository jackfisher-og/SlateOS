import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as UnlockDialog from 'resource:///org/gnome/shell/ui/unlockDialog.js';

// Frosted-glass backdrop brightness (GNOME default blur brightness is 0.55)
const LOCK_BG_BRIGHTNESS_DARK = 0.30;
const LOCK_BG_BRIGHTNESS_LIGHT = 0.72;
// Symmetric vertical pull (in logical px) to tighten the stacked HH / MM rhythm
const STACK_OFFSET_PX = 14;

export class LockScreenManager {
    constructor() {
        this._injectionManager = null;
        this._patchedDialogs = new Map();
        this._isLight = false;
    }

    setLightMode(isLight) {
        this._isLight = Boolean(isLight);
        for (const dialog of this._patchedDialogs.keys())
            this._darkenDialogBackground(dialog);
    }

    enable() {
        Main.layoutManager?.screenShieldGroup?.add_style_class_name('slateos-enabled');

        this._injectionManager = new InjectionManager();
        const proto = UnlockDialog?.UnlockDialog?.prototype;

        if (proto) {
            if (typeof proto._init === 'function') {
                const mgr = this;
                this._injectionManager.overrideMethod(proto, '_init', originalMethod => {
                    return function (...args) {
                        originalMethod.call(this, ...args);
                        mgr._patchDialog(this);
                    };
                });
            }

            if (typeof proto._updateBackgroundEffects === 'function') {
                const mgr = this;
                this._injectionManager.overrideMethod(
                    proto,
                    '_updateBackgroundEffects',
                    originalMethod => {
                        return function (...args) {
                            const ret = originalMethod.call(this, ...args);
                            mgr._darkenDialogBackground(this);
                            return ret;
                        };
                    }
                );
            }
        }

        this.syncActiveDialog();
    }

    syncActiveDialog() {
        const dialog = Main.screenShield?._dialog;
        if (dialog)
            this._patchDialog(dialog);
    }

    _darkenDialogBackground(dialog) {
        const bgGroup = dialog?._backgroundGroup;
        if (!bgGroup)
            return;

        const targetBrightness = this._isLight
            ? LOCK_BG_BRIGHTNESS_LIGHT
            : LOCK_BG_BRIGHTNESS_DARK;
        for (const widget of bgGroup.get_children()) {
            const effect = widget.get_effect?.('blur');
            if (effect && 'brightness' in effect)
                effect.brightness = targetBrightness;
        }
    }

    _patchDialog(dialog) {
        if (!dialog)
            return;

        dialog.add_style_class_name?.('slateos-lock-dialog');
        this._darkenDialogBackground(dialog);

        const existing = this._patchedDialogs.get(dialog);
        if (existing?.stackBox) {
            existing.updateTime();
            return;
        }

        const clock = dialog._clock;
        const timeLabel = clock?._time;
        if (!clock || !timeLabel) {
            if (!existing) {
                const destroyId = dialog.connect('destroy', () => {
                    this._patchedDialogs.delete(dialog);
                });
                this._patchedDialogs.set(dialog, {
                    clock: null,
                    timeLabel: null,
                    stackBox: null,
                    timeNotifyId: 0,
                    timeShowId: 0,
                    wallClock: null,
                    wallClockNotifyId: 0,
                    themeContext: null,
                    scaleNotifyId: 0,
                    destroyId,
                    updateTime: () => {},
                });
            }
            return;
        }

        if (existing?.destroyId)
            dialog.disconnect(existing.destroyId);

        const stackBox = new St.BoxLayout({
            style_class: 'slateos-lock-clock-stack',
            orientation: Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const hourLabel = new St.Label({
            style_class: 'slateos-lock-clock-hour',
            x_align: Clutter.ActorAlign.CENTER,
        });
        hourLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;

        const minuteLabel = new St.Label({
            style_class: 'slateos-lock-clock-minute',
            x_align: Clutter.ActorAlign.CENTER,
        });
        minuteLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;

        stackBox.add_child(hourLabel);
        stackBox.add_child(minuteLabel);

        const applyScaleOffset = () => {
            const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            hourLabel.translation_y = Math.round(STACK_OFFSET_PX * sf);
            minuteLabel.translation_y = Math.round(-STACK_OFFSET_PX * sf);
        };
        applyScaleOffset();

        const updateTime = () => {
            const now = GLib.DateTime.new_now_local();
            if (!now)
                return;
            hourLabel.text = now.format('%H');
            minuteLabel.text = now.format('%M');
        };
        updateTime();

        const timeIndex = clock.get_children().indexOf(timeLabel);
        if (timeIndex >= 0)
            clock.insert_child_at_index(stackBox, timeIndex);
        else
            clock.insert_child_at_index(stackBox, 0);

        timeLabel.hide();

        const timeShowId = timeLabel.connect('show', () => {
            timeLabel.hide();
        });
        const timeNotifyId = timeLabel.connect('notify::text', updateTime);

        const wallClock = clock._wallClock ?? null;
        const wallClockNotifyId = wallClock
            ? wallClock.connect('notify::clock', updateTime)
            : 0;

        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        const scaleNotifyId = themeContext.connect('notify::scale-factor', applyScaleOffset);

        const destroyId = dialog.connect('destroy', () => {
            this._cleanupDialog(dialog, true);
        });

        this._patchedDialogs.set(dialog, {
            clock,
            timeLabel,
            stackBox,
            timeNotifyId,
            timeShowId,
            wallClock,
            wallClockNotifyId,
            themeContext,
            scaleNotifyId,
            destroyId,
            updateTime,
        });
    }

    _cleanupDialog(dialog, isDestroying) {
        const record = this._patchedDialogs.get(dialog);
        if (!record)
            return;

        this._patchedDialogs.delete(dialog);

        if (record.themeContext && record.scaleNotifyId)
            record.themeContext.disconnect(record.scaleNotifyId);

        if (record.wallClock && record.wallClockNotifyId) {
            try {
                record.wallClock.disconnect(record.wallClockNotifyId);
            } catch {
                // WallClock already disposed with dialog
            }
        }

        if (!isDestroying) {
            if (record.destroyId)
                dialog.disconnect(record.destroyId);

            if (record.timeLabel) {
                if (record.timeShowId)
                    record.timeLabel.disconnect(record.timeShowId);
                if (record.timeNotifyId)
                    record.timeLabel.disconnect(record.timeNotifyId);
                record.timeLabel.show();
            }

            if (record.stackBox)
                record.stackBox.destroy();

            dialog.remove_style_class_name?.('slateos-lock-dialog');

            // Re-run GNOME's restored _updateBackgroundEffects to restore default brightness
            try {
                dialog._updateBackgroundEffects?.();
            } catch {
                // Ignore if dialog is already tearing down
            }
        }
    }

    disable() {
        if (this._injectionManager) {
            this._injectionManager.clear();
            this._injectionManager = null;
        }

        for (const dialog of [...this._patchedDialogs.keys()])
            this._cleanupDialog(dialog, false);
        this._patchedDialogs.clear();

        Main.layoutManager?.screenShieldGroup?.remove_style_class_name('slateos-enabled');
    }
}
