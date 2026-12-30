import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const CLICKABLE_STYLE_CLASSES = [
    'panel-button',
    'popup-menu-item',
    'toggle-switch',
    'slider',
    'calendar-day-base',
    'button',
    'modal-dialog-linked-button',
];

function resolveClutterHandCursor() {
    const ct = Clutter.CursorType;
    if (!ct)
        return null;
    if (ct.POINTER !== undefined)
        return ct.POINTER;
    if (ct.POINTING_HAND !== undefined)
        return ct.POINTING_HAND;
    return null;
}

function resolveMetaHandCursor() {
    const mc = Meta.Cursor;
    if (!mc)
        return null;
    if (mc.POINTER !== undefined)
        return mc.POINTER;
    if (mc.POINTING_HAND !== undefined)
        return mc.POINTING_HAND;
    return null;
}

function isWindowSurfaceActor(actor) {
    if (!actor)
        return false;
    if (actor === global.window_group)
        return true;
    if (typeof Meta.WindowActor !== 'undefined' && actor instanceof Meta.WindowActor)
        return true;
    if (typeof Meta.SurfaceActor !== 'undefined' && actor instanceof Meta.SurfaceActor)
        return true;
    return false;
}

function isClickableButtonActor(actor) {
    if (!actor || !actor.reactive || !actor.visible)
        return false;

    if (actor.has_style_pseudo_class?.('insensitive'))
        return false;

    if (actor.has_style_class_name?.('popup-separator-menu-item') ||
        actor.has_style_class_name?.('popup-inactive-menu-item'))
        return false;

    if (actor instanceof St.Button)
        return true;

    for (const cls of CLICKABLE_STYLE_CLASSES) {
        if (actor.has_style_class_name?.(cls))
            return true;
    }

    return false;
}

function findClickableAncestor(source) {
    let cur = source;
    while (cur && cur !== global.stage) {
        // Never override application window cursors
        if (isWindowSurfaceActor(cur))
            return null;

        // Keep the I-beam text cursor over editable text inputs
        if (cur instanceof Clutter.Text && cur.editable)
            return null;

        if (isClickableButtonActor(cur))
            return cur;

        // Stop before crossing out of an editable St.Entry wrapper
        if (cur instanceof St.Entry && cur.clutter_text?.editable)
            return null;

        cur = cur.get_parent?.() ?? null;
    }
    return null;
}

export class PointerCursorManager {
    constructor() {
        this._enabled = false;
        this._stageCaptureId = 0;
        this._isHandActive = false;
        this._taggedActors = new Map(); // actor -> { prevCursor, destroyId }

        this._clutterHandCursor = resolveClutterHandCursor();
        this._metaHandCursor = resolveMetaHandCursor();
        this._useActorCursor = Boolean(
            this._clutterHandCursor !== null &&
            typeof Clutter.Actor?.prototype?.set_cursor_type === 'function'
        );
    }

    enable() {
        if (this._enabled)
            return;
        this._enabled = true;

        // Proactively tag existing top bar buttons on GNOME 50+ so hover is instant on first pixel
        if (this._useActorCursor && Main.panel)
            this._tagSubtree(Main.panel);

        this._stageCaptureId = global.stage.connect('captured-event', (_stage, event) => {
            if (!this._enabled)
                return Clutter.EVENT_PROPAGATE;

            const type = event.type();
            if (type !== Clutter.EventType.MOTION &&
                type !== Clutter.EventType.ENTER &&
                type !== Clutter.EventType.LEAVE &&
                type !== Clutter.EventType.BUTTON_RELEASE) {
                return Clutter.EVENT_PROPAGATE;
            }

            const source = event.get_source?.() ?? null;

            if (this._useActorCursor) {
                if (type !== Clutter.EventType.LEAVE) {
                    const target = findClickableAncestor(source);
                    if (target)
                        this._tagActor(target);
                }
                return Clutter.EVENT_PROPAGATE;
            }

            // GNOME 45–49 fallback via global.display.set_cursor()
            if (type === Clutter.EventType.LEAVE) {
                const related = source === global.stage ? null : (event.get_related?.() ?? null);
                const nextTarget = related ? findClickableAncestor(related) : null;
                this._setGlobalHand(Boolean(nextTarget));
                return Clutter.EVENT_PROPAGATE;
            }

            const target = findClickableAncestor(source);
            this._setGlobalHand(Boolean(target));

            return Clutter.EVENT_PROPAGATE;
        });
    }

    tagSubtree(rootActor) {
        if (!this._enabled || !this._useActorCursor || !rootActor)
            return;
        this._tagSubtree(rootActor);
    }

    _tagSubtree(actor) {
        if (!actor)
            return;

        if (isClickableButtonActor(actor))
            this._tagActor(actor);

        const children = actor.get_children?.();
        if (!children)
            return;

        for (const child of children)
            this._tagSubtree(child);
    }

    _tagActor(actor) {
        if (!actor || this._taggedActors.has(actor))
            return;

        try {
            const prevCursor = actor.cursor_type ?? Clutter.CursorType.INHERIT;
            if (prevCursor === this._clutterHandCursor)
                return;

            const destroyId = actor.connect('destroy', () => {
                this._taggedActors.delete(actor);
            });

            actor.set_cursor_type(this._clutterHandCursor);
            this._taggedActors.set(actor, { prevCursor, destroyId });
        } catch {
            // Actor may be disposing or not support cursor_type
        }
    }

    _setGlobalHand(active) {
        if (this._isHandActive === active)
            return;

        if (typeof global.display?.set_cursor !== 'function')
            return;

        try {
            if (active && this._metaHandCursor !== null) {
                global.display.set_cursor(this._metaHandCursor);
                this._isHandActive = true;
            } else {
                global.display.set_cursor(Meta.Cursor.DEFAULT);
                this._isHandActive = false;
            }
        } catch {
            this._isHandActive = false;
        }
    }

    disable() {
        if (!this._enabled)
            return;
        this._enabled = false;

        if (this._stageCaptureId) {
            try {
                global.stage.disconnect(this._stageCaptureId);
            } catch {
                // Stage already disposed
            }
            this._stageCaptureId = 0;
        }

        for (const [actor, { prevCursor, destroyId }] of this._taggedActors.entries()) {
            try {
                if (destroyId)
                    actor.disconnect(destroyId);
                actor.set_cursor_type(prevCursor);
            } catch {
                // Actor already destroyed
            }
        }
        this._taggedActors.clear();

        if (this._isHandActive)
            this._setGlobalHand(false);
    }
}
