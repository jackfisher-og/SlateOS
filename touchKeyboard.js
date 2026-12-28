import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const TOUCH_TRIGGER_WINDOW_MS = 1200;
const DISMISS_COOLDOWN_MS = 280;
const OUTSIDE_TAP_CLOSE_DELAY_MS = 150;
const FOCUS_OUT_GRACE_MS = 120;
const SHIFT_DOUBLE_TAP_MS = 400;
const REPEAT_INITIAL_DELAY_MS = 400;
const REPEAT_INTERVAL_MS = 65;

// Passive global capture-phase gesture observer (GNOME 49–51):
// Observes every TOUCH_BEGIN and BUTTON_PRESS across the entire screen — including over
// Wayland client app windows — while always returning false so client apps keep full input.
let StageTouchObserverGesture = null;
try {
    if (typeof Clutter.Gesture === 'function') {
        StageTouchObserverGesture = GObject.registerClass(
            {
                GTypeName: 'GoogleDockStageTouchObserverGesture',
            },
            class StageTouchObserverGesture extends Clutter.Gesture {
                setCallback(callback) {
                    this._callback = callback;
                }

                vfunc_should_handle_sequence(sequenceEvent) {
                    try {
                        this._callback?.(sequenceEvent);
                    } catch (e) {
                        console.error(`[GoogleDockTheme] Touch observer error: ${e.message}`);
                    }
                    return false;
                }
            }
        );
    }
} catch (e) {
    console.error(`[GoogleDockTheme] StageTouchObserverGesture unavailable: ${e.message}`);
    StageTouchObserverGesture = null;
}

const NUMBER_ROW = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];

const LAYERS = {
    abc: {
        row1: ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p'],
        row2: ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l'],
        row3: ['z', 'x', 'c', 'v', 'b', 'n', 'm'],
        leftKey: { type: 'shift', label: '⇧' },
        modeKey: { target: 'sym1', label: '?123' },
    },
    sym1: {
        row1: ['@', '#', '£', '$', '%', '&', '-', '+', '(', ')'],
        row2: ['*', '"', "'", ':', ';', '!', '?', '/', '_'],
        row3: ['~', '`', '|', '•', '^', '=', '{', '}', '\\'],
        leftKey: { type: 'layer', target: 'sym2', label: '#+=' },
        modeKey: { target: 'abc', label: 'ABC' },
    },
    sym2: {
        row1: ['€', '¥', '¢', '°', '[', ']', '<', '>', '©', '®'],
        row2: ['™', '§', '¶', '÷', '×', '±', '≠', '≤', '≥'],
        row3: ['…', '—', '–', '«', '»', '¿', '¡'],
        leftKey: { type: 'layer', target: 'sym1', label: '?123' },
        modeKey: { target: 'abc', label: 'ABC' },
    },
};

function isTouchSourceDevice(event) {
    try {
        const dev = event.get_source_device?.() ?? event.get_device?.();
        if (!dev)
            return false;
        return dev.get_device_type?.() === Clutter.InputDeviceType.TOUCHSCREEN_DEVICE;
    } catch {
        return false;
    }
}

function getDefaultSeat() {
    try {
        if (typeof global.backend?.get_default_seat === 'function')
            return global.backend.get_default_seat();
    } catch {
        // Fallback below
    }
    try {
        if (typeof global.stage?.context?.get_backend === 'function')
            return global.stage.context.get_backend().get_default_seat();
    } catch {
        // Fallback below
    }
    try {
        if (typeof Clutter.get_default_backend === 'function')
            return Clutter.get_default_backend().get_default_seat();
    } catch {
        // Ignore
    }
    return null;
}

export class GoogleTouchKeyboard {
    constructor({ settings, onVisibilityChanged }) {
        this._settings = settings;
        this._onVisibilityChanged = onVisibilityChanged;

        this._enabled = this._settings?.get_boolean('enable-touch-keyboard') ?? true;
        this._isOpen = false;
        this._layer = 'abc';
        this._shiftState = 0; // 0 = off, 1 = latched once, 2 = caps lock
        this._lastShiftTapUs = 0;

        this._lastTouchUs = 0;
        this._dismissedAtUs = 0;
        this._lastVirtualKeyUs = 0;
        this._lastKeyTouchUs = 0;
        this._lastPressEventKey = '';
        this._lastPressEventUs = 0;
        this._activeFocusRef = null;
        this._pendingOutsideTap = null;
        this._closeGraceId = 0;
        this._outsideTapCloseId = 0;
        this._repeatDelayId = 0;
        this._repeatIntervalId = 0;

        this._virtualKeyboard = null;
        this._injectionManager = null;
        this._stageGesture = null;
        this._stageCaptureId = 0;
        this._stageFocusId = 0;
        this._focusWindowId = 0;
        this._monitorsId = 0;

        this._letterButtons = [];
        this._shiftBtn = null;

        this._buildUI();
    }

    get isOpen() {
        return this._isOpen;
    }

    setEnabled(enabled) {
        this._enabled = Boolean(enabled);
        if (!this._enabled)
            this.close({ immediate: true });
    }

    _isPointInsideKeyboard(x, y) {
        if (!this._isOpen || !this._container || !this._container.visible)
            return false;
        const [kx, ky] = this._container.get_transformed_position();
        const [kw, kh] = this._container.get_transformed_size();
        return x >= kx && x <= kx + kw && y >= ky && y <= ky + kh;
    }

    _isEventInsideKeyboard(event) {
        if (!this._isOpen || !this._container || !this._container.visible)
            return false;
        const source = event.get_source?.();
        if (source && this._container.contains(source))
            return true;
        try {
            const [x, y] = event.get_coords();
            return this._isPointInsideKeyboard(x, y);
        } catch {
            return false;
        }
    }

    _isEditableShellTextAt(x, y) {
        try {
            let actor = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
            while (actor) {
                if (actor instanceof Clutter.Text && actor.editable)
                    return true;
                if (actor instanceof St.Entry && actor.clutter_text?.editable)
                    return true;
                actor = actor.get_parent?.();
            }
        } catch {
            // Ignore pick errors
        }
        return false;
    }

    _handleGlobalPointerOrTouchPress(event) {
        if (!this._enabled || !event)
            return;

        const type = event.type?.();
        if (type !== Clutter.EventType.TOUCH_BEGIN && type !== Clutter.EventType.BUTTON_PRESS)
            return;

        // Deduplicate events seen by both Clutter.Gesture and stage captured-event
        let x = -1;
        let y = -1;
        try {
            [x, y] = event.get_coords();
        } catch {
            // Ignore missing coords
        }
        const nowUs = GLib.get_monotonic_time();
        const eventTime = event.get_time?.() ?? 0;
        const eventKey = `${type}:${eventTime}:${Math.round(x)}:${Math.round(y)}`;
        if (eventKey === this._lastPressEventKey && (nowUs - this._lastPressEventUs) < 40_000)
            return;
        this._lastPressEventKey = eventKey;
        this._lastPressEventUs = nowUs;

        if (this._isEventInsideKeyboard(event))
            return;

        if (type === Clutter.EventType.TOUCH_BEGIN) {
            if (this._isOpen) {
                // If user directly tapped an editable GNOME Shell entry, keep keyboard open
                if (x >= 0 && y >= 0 && this._isEditableShellTextAt(x, y))
                    return;
                // Schedule dismiss unless a text input activates or updates its cursor near this tap
                this._scheduleOutsideTapClose(x, y);
            } else {
                this._lastTouchUs = nowUs;
            }
            return;
        }

        // BUTTON_PRESS
        const emulated = Boolean(event.is_pointer_emulated?.());
        if (!emulated && !isTouchSourceDevice(event)) {
            this._lastTouchUs = 0;
            if (this._isOpen) {
                if (x >= 0 && y >= 0 && this._isEditableShellTextAt(x, y))
                    return;
                this._scheduleOutsideTapClose(x, y);
            }
        }
    }

    enable() {
        try {
            const seat = getDefaultSeat();
            if (seat) {
                this._virtualKeyboard = seat.create_virtual_device(
                    Clutter.InputDeviceType.KEYBOARD_DEVICE
                );
            }
        } catch (e) {
            console.error(`[GoogleDockTheme] Could not create virtual keyboard device: ${e.message}`);
            this._virtualKeyboard = null;
        }

        this._injectionManager = new InjectionManager();
        this._hookInputMethod();
        this._hookNativeKeyboard();

        // Capture-phase Clutter.Gesture on global.stage observes taps over Wayland app windows too
        if (StageTouchObserverGesture && typeof global.stage.add_action_full === 'function' &&
            Clutter.EventPhase?.CAPTURE !== undefined) {
            try {
                this._stageGesture = new StageTouchObserverGesture();
                this._stageGesture.setCallback(ev => this._handleGlobalPointerOrTouchPress(ev));
                global.stage.add_action_full(
                    'google-dock-osk-touch-observer',
                    Clutter.EventPhase.CAPTURE,
                    this._stageGesture
                );
            } catch (e) {
                console.error(`[GoogleDockTheme] Could not attach stage touch observer: ${e.message}`);
                this._stageGesture = null;
            }
        }

        // Track touchscreen taps vs physical mouse/keyboard input on the stage
        this._stageCaptureId = global.stage.connect('captured-event', (_stage, event) => {
            if (!this._enabled)
                return Clutter.EVENT_PROPAGATE;

            const type = event.type();

            if (type === Clutter.EventType.TOUCH_BEGIN || type === Clutter.EventType.BUTTON_PRESS) {
                this._handleGlobalPointerOrTouchPress(event);
                return Clutter.EVENT_PROPAGATE;
            }

            if (type === Clutter.EventType.KEY_PRESS) {
                // Physical keyboard typing auto-dismisses the touch keyboard (ignore our virtual keys)
                const sinceVirtualUs = GLib.get_monotonic_time() - this._lastVirtualKeyUs;
                if (this._isOpen && sinceVirtualUs > 250_000)
                    this.close({ markDismissed: true });
                return Clutter.EVENT_PROPAGATE;
            }

            return Clutter.EVENT_PROPAGATE;
        });

        // Track GNOME Shell internal Clutter.Text focus (Apps Panel, File Search, Dialogs, etc.)
        this._stageFocusId = global.stage.connect('notify::key-focus', () => {
            if (!this._enabled)
                return;

            const focus = global.stage.key_focus;
            const isEditableShellText = Boolean(
                focus instanceof Clutter.Text && focus.editable
            );

            if (isEditableShellText) {
                this._onInputFieldFocused(focus, true);
            } else if (this._isOpen && !Main.inputMethod?.currentFocus) {
                this._scheduleCloseGrace();
            }
        });

        // Switching to a different app window dismisses the keyboard unless a text field activates there
        this._focusWindowId = global.display.connect('notify::focus-window', () => {
            if (!this._enabled || !this._isOpen)
                return;
            if (!this._outsideTapCloseId)
                this._scheduleOutsideTapClose(-1, -1);
        });

        this._monitorsId = Main.layoutManager.connect('monitors-changed', () => {
            if (this._isOpen)
                this._positionKeyboard();
        });
    }

    _hookInputMethod() {
        const im = Main.inputMethod;
        if (!im)
            return;

        const proto = Object.getPrototypeOf(im);
        const self = this;

        if (typeof proto?.vfunc_focus_in === 'function') {
            this._injectionManager.overrideMethod(proto, 'vfunc_focus_in', original => {
                return function (focus) {
                    original.call(this, focus);
                    self._onInputFieldFocused(focus, false);
                };
            });
        }

        if (typeof proto?.vfunc_focus_out === 'function') {
            this._injectionManager.overrideMethod(proto, 'vfunc_focus_out', original => {
                return function () {
                    original.call(this);
                    self._onExternalInputFocusOut();
                };
            });
        }

        if (typeof proto?.vfunc_set_cursor_location === 'function') {
            this._injectionManager.overrideMethod(proto, 'vfunc_set_cursor_location', original => {
                return function (rect) {
                    original.call(this, rect);
                    self._onCursorLocationUpdated(rect);
                };
            });
        }
    }

    _hookNativeKeyboard() {
        const kb = Main.keyboard;
        if (!kb)
            return;

        const proto = Object.getPrototypeOf(kb);
        const self = this;

        if (typeof proto?.open === 'function') {
            this._injectionManager.overrideMethod(proto, 'open', original => {
                return function (...args) {
                    if (self._enabled) {
                        // Never let GNOME's native keyboard hook cancel a pending outside-tap dismiss
                        if (!self._isOpen && !self._outsideTapCloseId &&
                            !self._inDismissCooldown() && self._hasAnyTextFocus()) {
                            self.open();
                        }
                        return;
                    }
                    return original.apply(this, args);
                };
            });
        }

        if (typeof proto?.close === 'function') {
            this._injectionManager.overrideMethod(proto, 'close', original => {
                return function (...args) {
                    if (self._enabled && self._isOpen)
                        self.close({ markDismissed: true });
                    return original.apply(this, args);
                };
            });
        }
    }

    _isRecentTouch() {
        if (this._lastTouchUs <= 0 || this._lastTouchUs <= this._dismissedAtUs)
            return false;
        return (GLib.get_monotonic_time() - this._lastTouchUs) / 1000 <= TOUCH_TRIGGER_WINDOW_MS;
    }

    _inDismissCooldown() {
        if (this._dismissedAtUs <= 0)
            return false;
        // A genuinely new touch after dismissal overrides cooldown immediately
        if (this._lastTouchUs > this._dismissedAtUs + 60_000)
            return false;
        return (GLib.get_monotonic_time() - this._dismissedAtUs) / 1000 <= DISMISS_COOLDOWN_MS;
    }

    _hasAnyTextFocus() {
        if (Main.inputMethod?.currentFocus)
            return true;
        const focus = global.stage.key_focus;
        return Boolean(focus instanceof Clutter.Text && focus.editable);
    }

    _isCursorRectNearTap(rect, tapX, tapY) {
        if (!rect || tapX < 0 || tapY < 0)
            return false;

        const rx = typeof rect.get_x === 'function' ? rect.get_x() : (rect.origin?.x ?? 0);
        const ry = typeof rect.get_y === 'function' ? rect.get_y() : (rect.origin?.y ?? 0);
        const rw = typeof rect.get_width === 'function' ? rect.get_width() : (rect.size?.width ?? 0);
        const rh = typeof rect.get_height === 'function' ? rect.get_height() : (rect.size?.height ?? 0);

        if (rx === 0 && ry === 0 && rw === 0 && rh === 0)
            return false;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const padY = Math.round(90 * scaleFactor);
        const padX = Math.round(420 * scaleFactor);

        const withinY = tapY >= (ry - padY) && tapY <= (ry + rh + padY);
        const withinX = tapX >= (rx - padX) && tapX <= (rx + rw + padX);
        return withinX && withinY;
    }

    _onCursorLocationUpdated(rect) {
        if (!this._enabled || !this._isOpen || !this._outsideTapCloseId || !this._pendingOutsideTap)
            return;

        // If the user tapped inside a text field (same field to move caret, or a newly focused
        // text field), the app updates the text cursor rectangle near the tapped coordinates.
        const { x, y } = this._pendingOutsideTap;
        if (this._isCursorRectNearTap(rect, x, y)) {
            this._cancelOutsideTapClose();
            this._cancelCloseGrace();
        }
    }

    _onInputFieldFocused(focus, isShellText) {
        if (!this._enabled || !focus)
            return;

        const prevActive = this._activeFocusRef;
        this._activeFocusRef = focus;

        this._cancelCloseGrace();

        if (this._outsideTapCloseId && this._pendingOutsideTap) {
            const { initialFocus, initialWindow } = this._pendingOutsideTap;
            const currentWindow = global.display.focus_window;
            const isDifferentFocus = focus !== initialFocus && focus !== prevActive;
            const switchedToTextWindow = isShellText ||
                (currentWindow !== null && currentWindow !== initialWindow);

            // Only cancel pending outside-tap dismiss if a genuinely different input field focused.
            // Ignore same-focus bounces (or focus_out -> same focus_in) caused by tapping non-text UI.
            if (isDifferentFocus || switchedToTextWindow) {
                this._cancelOutsideTapClose();
                return;
            }
            return;
        }

        if (this._inDismissCooldown())
            return;

        if (this._isRecentTouch()) {
            this._lastTouchUs = 0;
            this.open();
        }
    }

    _onExternalInputFocusOut() {
        this._activeFocusRef = null;
        if (!this._isOpen)
            return;
        this._scheduleCloseGrace();
    }

    _cancelOutsideTapClose() {
        this._pendingOutsideTap = null;
        if (this._outsideTapCloseId) {
            GLib.Source.remove(this._outsideTapCloseId);
            this._outsideTapCloseId = 0;
        }
    }

    _scheduleOutsideTapClose(tapX, tapY) {
        this._cancelOutsideTapClose();
        this._pendingOutsideTap = {
            x: tapX,
            y: tapY,
            timeUs: GLib.get_monotonic_time(),
            initialFocus: this._activeFocusRef,
            initialWindow: global.display.focus_window,
        };
        this._outsideTapCloseId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            OUTSIDE_TAP_CLOSE_DELAY_MS,
            () => {
                this._outsideTapCloseId = 0;
                this._pendingOutsideTap = null;
                if (this._isOpen)
                    this.close({ markDismissed: true });
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _cancelCloseGrace() {
        if (this._closeGraceId) {
            GLib.Source.remove(this._closeGraceId);
            this._closeGraceId = 0;
        }
    }

    _scheduleCloseGrace() {
        this._cancelCloseGrace();
        this._closeGraceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FOCUS_OUT_GRACE_MS, () => {
            this._closeGraceId = 0;
            if (this._isOpen && !this._hasAnyTextFocus())
                this.close({ markDismissed: true });
            return GLib.SOURCE_REMOVE;
        });
    }

    _buildUI() {
        this._container = new St.BoxLayout({
            name: 'googleDockTouchKeyboard',
            style_class: 'google-dock-osk-container',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            can_focus: false,
            visible: false,
        });

        // Prevent taps on empty keyboard padding from falling through to windows underneath
        this._container.connect('button-press-event', () => Clutter.EVENT_STOP);
        this._container.connect('touch-event', () => Clutter.EVENT_STOP);

        // Number strip row (Pixel / GoogleOS style)
        const numRow = new St.BoxLayout({
            style_class: 'google-dock-osk-row number-row',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        numRow.layout_manager.homogeneous = true;
        for (const digit of NUMBER_ROW) {
            numRow.add_child(this._createTouchButton({
                styleClass: 'google-dock-osk-key num-key',
                label: digit,
                xExpand: true,
                onPress: () => this._typeCharacter(digit),
            }));
        }
        this._container.add_child(numRow);

        // Dynamic QWERTY / symbols rows container
        this._rowsBox = new St.BoxLayout({
            style_class: 'google-dock-osk-rows',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._container.add_child(this._rowsBox);

        this._rebuildKeys();

        // Register with LayoutManager.addChrome so Mutter includes the keyboard in the stage
        // input region and routes touch/pointer taps directly to our keys without stealing app focus!
        Main.layoutManager.addChrome(this._container, {
            trackFullscreen: false,
        });
    }

    _stopRepeat() {
        if (this._repeatDelayId) {
            GLib.Source.remove(this._repeatDelayId);
            this._repeatDelayId = 0;
        }
        if (this._repeatIntervalId) {
            GLib.Source.remove(this._repeatIntervalId);
            this._repeatIntervalId = 0;
        }
    }

    _startRepeat(action) {
        this._stopRepeat();
        this._repeatDelayId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, REPEAT_INITIAL_DELAY_MS, () => {
            this._repeatDelayId = 0;
            if (!this._isOpen)
                return GLib.SOURCE_REMOVE;
            action();
            this._repeatIntervalId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, REPEAT_INTERVAL_MS, () => {
                if (!this._isOpen) {
                    this._repeatIntervalId = 0;
                    return GLib.SOURCE_REMOVE;
                }
                action();
                return GLib.SOURCE_CONTINUE;
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _createTouchButton({
        styleClass,
        label = null,
        iconName = null,
        iconSize = 18,
        xExpand = false,
        repeatable = false,
        onPress,
    }) {
        const btn = new St.Button({
            style_class: styleClass,
            can_focus: false,
            track_hover: true,
            reactive: true,
            x_expand: xExpand,
            y_align: Clutter.ActorAlign.FILL,
        });

        if (iconName) {
            btn.set_child(new St.Icon({
                icon_name: iconName,
                icon_size: iconSize,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            }));
        } else if (label !== null) {
            btn.set_label(label);
        }

        const triggerPress = () => {
            btn.add_style_class_name('pressed');
            onPress?.();
            if (repeatable)
                this._startRepeat(onPress);
        };

        const triggerRelease = () => {
            btn.remove_style_class_name('pressed');
            if (repeatable)
                this._stopRepeat();
        };

        btn.connect('touch-event', (_actor, event) => {
            const t = event.type();
            if (t === Clutter.EventType.TOUCH_BEGIN) {
                this._lastKeyTouchUs = GLib.get_monotonic_time();
                triggerPress();
                return Clutter.EVENT_STOP;
            }
            if (t === Clutter.EventType.TOUCH_END || t === Clutter.EventType.TOUCH_CANCEL) {
                triggerRelease();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_STOP;
        });

        btn.connect('button-press-event', (_actor, event) => {
            if (event.get_button() !== 1)
                return Clutter.EVENT_STOP;
            if (event.is_pointer_emulated?.() ||
                (GLib.get_monotonic_time() - this._lastKeyTouchUs) < 150_000)
                return Clutter.EVENT_STOP;
            triggerPress();
            return Clutter.EVENT_STOP;
        });

        btn.connect('button-release-event', () => {
            triggerRelease();
            return Clutter.EVENT_STOP;
        });

        btn.connect('leave-event', () => {
            triggerRelease();
            return Clutter.EVENT_PROPAGATE;
        });

        return btn;
    }

    _setLayer(layerId) {
        if (!LAYERS[layerId])
            return;
        this._layer = layerId;
        if (layerId !== 'abc')
            this._shiftState = 0;
        this._rebuildKeys();
    }

    _handleShiftTap() {
        const nowUs = GLib.get_monotonic_time();
        if (this._shiftState === 1 && (nowUs - this._lastShiftTapUs) / 1000 <= SHIFT_DOUBLE_TAP_MS) {
            this._shiftState = 2; // Caps Lock
        } else if (this._shiftState === 0) {
            this._shiftState = 1; // Single-char Shift
        } else {
            this._shiftState = 0;
        }
        this._lastShiftTapUs = nowUs;
        this._syncShiftVisuals();
    }

    _syncShiftVisuals() {
        const upper = this._shiftState > 0;
        for (const { btn, lowerChar } of this._letterButtons)
            btn.set_label(upper ? lowerChar.toUpperCase() : lowerChar);

        if (this._shiftBtn) {
            this._shiftBtn.remove_style_class_name('latched');
            this._shiftBtn.remove_style_class_name('locked');
            if (this._shiftState === 1) {
                this._shiftBtn.set_label('⇧');
                this._shiftBtn.add_style_class_name('latched');
            } else if (this._shiftState === 2) {
                this._shiftBtn.set_label('⇪');
                this._shiftBtn.add_style_class_name('locked');
            } else {
                this._shiftBtn.set_label('⇧');
            }
        }
    }

    _rebuildKeys() {
        this._stopRepeat();
        this._rowsBox.destroy_all_children();
        this._letterButtons = [];
        this._shiftBtn = null;

        const def = LAYERS[this._layer];
        const isAbc = this._layer === 'abc';

        // Row 1
        const r1 = new St.BoxLayout({
            style_class: 'google-dock-osk-row',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        r1.layout_manager.homogeneous = true;
        for (const ch of def.row1) {
            const btn = this._createTouchButton({
                styleClass: 'google-dock-osk-key',
                label: ch,
                xExpand: true,
                onPress: () => this._typeCharacter(ch),
            });
            if (isAbc)
                this._letterButtons.push({ btn, lowerChar: ch });
            r1.add_child(btn);
        }
        this._rowsBox.add_child(r1);

        // Row 2 (inset horizontally like Pixel Gboard)
        const r2 = new St.BoxLayout({
            style_class: 'google-dock-osk-row row-inset',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        r2.layout_manager.homogeneous = true;
        for (const ch of def.row2) {
            const btn = this._createTouchButton({
                styleClass: 'google-dock-osk-key',
                label: ch,
                xExpand: true,
                onPress: () => this._typeCharacter(ch),
            });
            if (isAbc)
                this._letterButtons.push({ btn, lowerChar: ch });
            r2.add_child(btn);
        }
        this._rowsBox.add_child(r2);

        // Row 3: Shift/Layer + middle keys + Backspace
        const r3 = new St.BoxLayout({
            style_class: 'google-dock-osk-row',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });

        const leftBtn = this._createTouchButton({
            styleClass: 'google-dock-osk-key action-key wide-key',
            label: def.leftKey.label,
            onPress: () => {
                if (def.leftKey.type === 'shift')
                    this._handleShiftTap();
                else
                    this._setLayer(def.leftKey.target);
            },
        });
        if (def.leftKey.type === 'shift')
            this._shiftBtn = leftBtn;
        r3.add_child(leftBtn);

        const midGroup = new St.BoxLayout({
            style_class: 'google-dock-osk-mid-group',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        midGroup.layout_manager.homogeneous = true;
        for (const ch of def.row3) {
            const btn = this._createTouchButton({
                styleClass: 'google-dock-osk-key',
                label: ch,
                xExpand: true,
                onPress: () => this._typeCharacter(ch),
            });
            if (isAbc)
                this._letterButtons.push({ btn, lowerChar: ch });
            midGroup.add_child(btn);
        }
        r3.add_child(midGroup);

        const backspaceBtn = this._createTouchButton({
            styleClass: 'google-dock-osk-key action-key wide-key',
            iconName: 'edit-clear-symbolic',
            iconSize: 18,
            repeatable: true,
            onPress: () => this._emitKeysym(Clutter.KEY_BackSpace),
        });
        r3.add_child(backspaceBtn);
        this._rowsBox.add_child(r3);

        // Row 4: Pixel Gboard bottom action row (?123, comma, spacebar, period, accent Enter)
        const r4 = new St.BoxLayout({
            style_class: 'google-dock-osk-row bottom-row',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });

        r4.add_child(this._createTouchButton({
            styleClass: 'google-dock-osk-key action-key mode-key',
            label: def.modeKey.label,
            onPress: () => this._setLayer(def.modeKey.target),
        }));

        r4.add_child(this._createTouchButton({
            styleClass: 'google-dock-osk-key punct-key',
            label: ',',
            onPress: () => this._typeCharacter(','),
        }));

        r4.add_child(this._createTouchButton({
            styleClass: 'google-dock-osk-key space-key',
            label: 'space',
            xExpand: true,
            onPress: () => this._typeCharacter(' '),
        }));

        r4.add_child(this._createTouchButton({
            styleClass: 'google-dock-osk-key punct-key',
            label: '.',
            onPress: () => this._typeCharacter('.'),
        }));

        r4.add_child(this._createTouchButton({
            styleClass: 'google-dock-osk-key enter-key',
            label: '↵',
            onPress: () => this._emitKeysym(Clutter.KEY_Return),
        }));

        this._rowsBox.add_child(r4);

        if (isAbc)
            this._syncShiftVisuals();
    }

    _typeCharacter(rawChar) {
        const isLetter = this._layer === 'abc' && /^[a-z]$/.test(rawChar);
        const charToType = isLetter && this._shiftState > 0
            ? rawChar.toUpperCase()
            : rawChar;

        let committed = false;

        // Primary path for Wayland & GNOME Shell text inputs: commit directly through InputMethod
        if (Main.inputMethod?.currentFocus && typeof Main.inputMethod.commit === 'function') {
            try {
                this._lastVirtualKeyUs = GLib.get_monotonic_time();
                Main.inputMethod.commit(charToType);
                committed = true;
            } catch {
                committed = false;
            }
        }

        // Fallback path (XWayland, terminals, apps without text-input-v3): virtual keyboard keysym
        if (!committed) {
            const codePoint = charToType.codePointAt(0);
            const keysym = codePoint !== undefined ? Clutter.unicode_to_keysym(codePoint) : 0;
            if (keysym && keysym !== Clutter.KEY_VoidSymbol)
                this._emitKeysym(keysym);
        }

        if (isLetter && this._shiftState === 1) {
            this._shiftState = 0;
            this._syncShiftVisuals();
        }
    }

    _emitKeysym(keysym) {
        if (!keysym)
            return;

        if (!this._virtualKeyboard) {
            try {
                const seat = getDefaultSeat();
                if (seat) {
                    this._virtualKeyboard = seat.create_virtual_device(
                        Clutter.InputDeviceType.KEYBOARD_DEVICE
                    );
                }
            } catch {
                this._virtualKeyboard = null;
            }
        }

        if (!this._virtualKeyboard)
            return;

        try {
            const nowUs = GLib.get_monotonic_time();
            this._lastVirtualKeyUs = nowUs;
            this._virtualKeyboard.notify_keyval(nowUs, keysym, Clutter.KeyState.PRESSED);
            this._virtualKeyboard.notify_keyval(nowUs + 1000, keysym, Clutter.KeyState.RELEASED);
        } catch (e) {
            console.error(`[GoogleDockTheme] Virtual key injection failed: ${e.message}`);
        }
    }

    _positionKeyboard() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || !this._container)
            return;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const maxWidth = Math.round(920 * scaleFactor);
        const targetWidth = Math.min(maxWidth, Math.floor(monitor.width * 0.96));
        const bottomGap = Math.round(10 * scaleFactor);

        this._container.set_width(targetWidth);
        const [, natHeight] = this._container.get_preferred_height(targetWidth);
        const clampedHeight = Math.min(natHeight, Math.floor(monitor.height * 0.46));

        const targetX = monitor.x + Math.round((monitor.width - targetWidth) / 2);
        const targetY = monitor.y + monitor.height - clampedHeight - bottomGap;

        this._container.set_position(targetX, targetY);
        Main.layoutManager._queueUpdateRegions?.();
    }

    open() {
        if (!this._enabled || !this._container)
            return;

        this._cancelCloseGrace();
        this._cancelOutsideTapClose();

        if (this._isOpen) {
            this._positionKeyboard();
            return;
        }

        this._isOpen = true;
        this._container.show();
        this._positionKeyboard();

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._container.remove_all_transitions();
        this._container.opacity = 0;
        this._container.translation_y = Math.round(36 * scaleFactor);

        this._container.ease({
            opacity: 255,
            translation_y: 0,
            duration: 180,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => Main.layoutManager._queueUpdateRegions?.(),
        });

        this._onVisibilityChanged?.(true);
    }

    close({ immediate = false, markDismissed = false } = {}) {
        this._cancelCloseGrace();
        this._cancelOutsideTapClose();
        this._stopRepeat();

        if (markDismissed) {
            this._dismissedAtUs = GLib.get_monotonic_time();
            this._lastTouchUs = 0;
        }

        if (!this._isOpen || !this._container)
            return;

        this._isOpen = false;
        this._onVisibilityChanged?.(false);

        this._container.remove_all_transitions();

        if (immediate) {
            this._container.opacity = 0;
            this._container.translation_y = 0;
            this._container.hide();
            Main.layoutManager._queueUpdateRegions?.();
            return;
        }

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._container.ease({
            opacity: 0,
            translation_y: Math.round(28 * scaleFactor),
            duration: 140,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                if (!this._isOpen && this._container) {
                    this._container.hide();
                    Main.layoutManager._queueUpdateRegions?.();
                }
            },
        });
    }

    repositionIfOpen() {
        if (this._isOpen)
            this._positionKeyboard();
    }

    disable() {
        this.close({ immediate: true });

        if (this._injectionManager) {
            this._injectionManager.clear();
            this._injectionManager = null;
        }

        if (this._stageGesture) {
            try {
                this._stageGesture.setCallback(null);
                global.stage.remove_action(this._stageGesture);
            } catch {
                // Already removed
            }
            this._stageGesture = null;
        }

        if (this._stageCaptureId) {
            try {
                global.stage.disconnect(this._stageCaptureId);
            } catch {
                // Already disconnected
            }
            this._stageCaptureId = 0;
        }

        if (this._stageFocusId) {
            try {
                global.stage.disconnect(this._stageFocusId);
            } catch {
                // Already disconnected
            }
            this._stageFocusId = 0;
        }

        if (this._focusWindowId) {
            try {
                global.display.disconnect(this._focusWindowId);
            } catch {
                // Already disconnected
            }
            this._focusWindowId = 0;
        }

        if (this._monitorsId) {
            try {
                Main.layoutManager.disconnect(this._monitorsId);
            } catch {
                // Already disconnected
            }
            this._monitorsId = 0;
        }

        this._virtualKeyboard = null;
        this._letterButtons = [];
        this._shiftBtn = null;
        this._activeFocusRef = null;

        if (this._container) {
            Main.layoutManager.removeChrome(this._container);
            this._container.destroy();
            this._container = null;
            this._rowsBox = null;
        }

        this._settings = null;
        this._onVisibilityChanged = null;
    }
}
