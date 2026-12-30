import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { applyPanelBlur } from '../core/modalPanelBase.js';

const DRAG_POLL_MS = 35;
const TOP_TRIGGER_PX = 42;
const BAR_DISMISS_GRACE_PX = 72;
const RESTORE_DRAG_THRESHOLD_PX = 32;
const PREVIEW_CARD_W = 86;
const PREVIEW_CARD_H = 52;
const PREVIEW_ZONE_GAP = 3;

const SNAP_LAYOUTS = [
    {
        id: 'halves',
        label: 'Halves',
        keyHint: '1',
        zones: [
            { id: 'left', label: 'Left Half', x: 0, y: 0, w: 0.5, h: 1 },
            { id: 'right', label: 'Right Half', x: 0.5, y: 0, w: 0.5, h: 1 },
        ],
    },
    {
        id: 'primary',
        label: '66 / 34',
        keyHint: '2',
        zones: [
            { id: 'main', label: 'Primary Left', x: 0, y: 0, w: 0.66, h: 1 },
            { id: 'side', label: 'Side Right', x: 0.66, y: 0, w: 0.34, h: 1 },
        ],
    },
    {
        id: 'thirds',
        label: 'Thirds',
        keyHint: '3',
        zones: [
            { id: 'left', label: 'Left Third', x: 0, y: 0, w: 1 / 3, h: 1 },
            { id: 'center', label: 'Center Third', x: 1 / 3, y: 0, w: 1 / 3, h: 1 },
            { id: 'right', label: 'Right Third', x: 2 / 3, y: 0, w: 1 / 3, h: 1 },
        ],
    },
    {
        id: 'quarters',
        label: 'Quarters',
        keyHint: '4',
        zones: [
            { id: 'tl', label: 'Top Left', x: 0, y: 0, w: 0.5, h: 0.5 },
            { id: 'tr', label: 'Top Right', x: 0.5, y: 0, w: 0.5, h: 0.5 },
            { id: 'bl', label: 'Bottom Left', x: 0, y: 0.5, w: 0.5, h: 0.5 },
            { id: 'br', label: 'Bottom Right', x: 0.5, y: 0.5, w: 0.5, h: 0.5 },
        ],
    },
    {
        id: 'focus',
        label: 'Focus 70%',
        keyHint: '5',
        zones: [
            { id: 'center', label: 'Centered Focus', x: 0.15, y: 0.07, w: 0.70, h: 0.86, centered: true },
        ],
    },
    {
        id: 'full',
        label: 'Full',
        keyHint: '6',
        zones: [
            { id: 'full', label: 'Full Work Area', x: 0, y: 0, w: 1, h: 1 },
        ],
    },
];

function hexToRgb(hex) {
    const clean = (hex || '#c8cdfa').replace('#', '');
    if (clean.length !== 6)
        return [200, 205, 250];
    return [
        parseInt(clean.slice(0, 2), 16) || 200,
        parseInt(clean.slice(2, 4), 16) || 205,
        parseInt(clean.slice(4, 6), 16) || 250,
    ];
}

function isMoveGrabOp(op) {
    if (typeof op !== 'number')
        return false;
    if (op === Meta.GrabOp.MOVING)
        return true;
    if (Meta.GrabOp.MOVING_UNCONSTRAINED !== undefined && op === Meta.GrabOp.MOVING_UNCONSTRAINED)
        return true;
    return false;
}

function isSnappableWindow(win) {
    if (!win)
        return false;
    if (win.window_type !== Meta.WindowType.NORMAL)
        return false;
    if (win.minimized || win.is_fullscreen?.())
        return false;
    if (typeof win.allows_resize === 'function' && !win.allows_resize())
        return false;
    if (typeof win.allows_move === 'function' && !win.allows_move())
        return false;
    return true;
}

function isWindowMaximizedAny(win) {
    if (!win)
        return false;
    if (typeof win.is_maximized === 'function' && win.is_maximized())
        return true;
    if (typeof win.get_maximize_flags === 'function')
        return win.get_maximize_flags() !== 0;
    if (typeof win.get_maximized === 'function')
        return win.get_maximized() !== 0;
    return Boolean(win.maximized_horizontally || win.maximized_vertically);
}

function safeUnmaximize(win) {
    if (!win)
        return;
    try {
        if (typeof win.unmaximize === 'function') {
            try {
                win.unmaximize(Meta.MaximizeFlags.BOTH);
            } catch {
                win.unmaximize();
            }
        }
    } catch {
        // Ignore if window cannot unmaximize
    }
}

function extractGrabArgs(args) {
    // Handles both GNOME 45-48 (display, win, op) and GNOME 49-51 (win, op) signatures
    let win = null;
    let op = null;
    for (const arg of args) {
        if (!win && arg instanceof Meta.Window)
            win = arg;
        else if (op === null && typeof arg === 'number')
            op = arg;
    }
    return { win, op };
}

function findMonitorIndexAtPoint(px, py) {
    const monitors = Main.layoutManager.monitors ?? [];
    for (let i = 0; i < monitors.length; i++) {
        const m = monitors[i];
        if (px >= m.x && px < m.x + m.width && py >= m.y && py < m.y + m.height)
            return i;
    }
    return Main.layoutManager.primaryIndex;
}

export class WindowTilingManager {
    constructor({ settings }) {
        this._settings = settings;
        this._enabled = this._readEnabled();
        this._accentHex = '#c8cdfa';

        this._isOpen = false;
        this._mode = null; // 'drag' | 'hotkey'
        this._grab = null;
        this._targetWindow = null;
        this._activeMonitorIndex = Main.layoutManager.primaryIndex;

        // Drag state
        this._draggedWindow = null;
        this._dragStartRect = null;
        this._dragPollId = 0;
        this._snapRetryId = 0;

        // Smart restore map: Meta.Window -> { origRect, snappedRect }
        this._snappedWindows = new WeakMap();

        // UI actors (created lazily on first open or enable)
        this._uiBuilt = false;
        this._backdrop = null;
        this._previewActor = null;
        this._bar = null;
        this._statusLabel = null;
        this._zoneEntries = []; // flat list of { layoutIndex, layout, zone, actor }
        this._selectedIndex = -1;

        this._grabBeginId = 0;
        this._grabEndId = 0;
    }

    get isOpen() {
        return this._isOpen;
    }

    _readEnabled() {
        try {
            return this._settings?.get_boolean('enable-snap-layouts') ?? true;
        } catch {
            return true;
        }
    }

    _readGapPx() {
        try {
            return Math.max(0, Math.min(24, this._settings?.get_int('snap-tiling-gap') ?? 8));
        } catch {
            return 8;
        }
    }

    setEnabled(enabled) {
        this._enabled = Boolean(enabled);
        if (!this._enabled) {
            this._stopDragPoll();
            this._draggedWindow = null;
            this.close({ immediate: true });
        }
    }

    setAccentColor(hex) {
        if (!hex)
            return;
        this._accentHex = hex;
        if (this._isOpen && this._selectedIndex >= 0)
            this._refreshPreviewStyle();
    }

    enable() {
        this._grabBeginId = global.display.connect('grab-op-begin', (...args) => {
            this._onGrabOpBegin(args);
        });
        this._grabEndId = global.display.connect('grab-op-end', (...args) => {
            this._onGrabOpEnd(args);
        });
    }

    _ensureUI() {
        if (this._uiBuilt)
            return;
        this._uiBuilt = true;

        // Modal backdrop used only in hotkey mode (hidden during drag mode so Mutter keeps the move grab)
        this._backdrop = new St.Widget({
            name: 'slateOSSnapBackdrop',
            style_class: 'slateos-snap-backdrop',
            reactive: true,
            can_focus: true,
            visible: false,
        });

        this._backdrop.connect('button-press-event', (_actor, event) => {
            if (!this._bar)
                return Clutter.EVENT_PROPAGATE;
            const [sx, sy] = event.get_coords();
            const [bx, by] = this._bar.get_transformed_position();
            const [bw, bh] = this._bar.get_transformed_size();
            const inside = sx >= bx && sx <= bx + bw && sy >= by && sy <= by + bh;
            if (!inside) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._backdrop.connect('captured-event', (_actor, event) => {
            return this._onHotkeyCapturedEvent(event);
        });

        // Full-desktop translucent ghost preview rectangle
        this._previewActor = new St.Widget({
            name: 'slateOSSnapPreview',
            style_class: 'slateos-snap-preview',
            reactive: false,
            visible: false,
            opacity: 0,
        });

        // Frosted top drop-down snap bar
        this._bar = new St.BoxLayout({
            name: 'slateOSSnapBar',
            style_class: 'slateos-snap-bar',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            visible: false,
        });

        const cardsRow = new St.BoxLayout({
            style_class: 'slateos-snap-cards-row',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_align: Clutter.ActorAlign.CENTER,
        });

        this._zoneEntries = [];
        const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const cardW = Math.round(PREVIEW_CARD_W * sf);
        const cardH = Math.round(PREVIEW_CARD_H * sf);
        const zGap = Math.max(2, Math.round(PREVIEW_ZONE_GAP * sf));

        for (let li = 0; li < SNAP_LAYOUTS.length; li++) {
            const layout = SNAP_LAYOUTS[li];

            const cardCol = new St.BoxLayout({
                style_class: 'slateos-snap-card-col',
                orientation: Clutter.Orientation.VERTICAL,
                x_align: Clutter.ActorAlign.CENTER,
            });

            const canvas = new St.Widget({
                style_class: 'slateos-snap-layout-card',
                layout_manager: new Clutter.FixedLayout(),
                width: cardW,
                height: cardH,
                reactive: true,
            });

            for (const zone of layout.zones) {
                const entryIndex = this._zoneEntries.length;
                let zx, zy, zw, zh;

                if (zone.centered) {
                    zw = Math.round(cardW * zone.w);
                    zh = Math.round(cardH * zone.h);
                    zx = Math.round((cardW - zw) / 2);
                    zy = Math.round((cardH - zh) / 2);
                } else {
                    const left = Math.round(zone.x * (cardW - zGap) + zGap);
                    const right = Math.round((zone.x + zone.w) * (cardW - zGap));
                    const top = Math.round(zone.y * (cardH - zGap) + zGap);
                    const bottom = Math.round((zone.y + zone.h) * (cardH - zGap));
                    zx = left;
                    zy = top;
                    zw = Math.max(8, right - left);
                    zh = Math.max(8, bottom - top);
                }

                const zoneBtn = new St.Button({
                    style_class: 'slateos-snap-zone',
                    reactive: true,
                    can_focus: false,
                    track_hover: true,
                });
                zoneBtn.set_position(zx, zy);
                zoneBtn.set_size(zw, zh);

                zoneBtn.connect('enter-event', () => {
                    if (this._isOpen && this._mode === 'hotkey')
                        this._setSelectedIndex(entryIndex);
                    return Clutter.EVENT_PROPAGATE;
                });

                zoneBtn.connect('clicked', () => {
                    if (this._isOpen && this._mode === 'hotkey')
                        this._commitSelection(entryIndex);
                });

                canvas.add_child(zoneBtn);
                this._zoneEntries.push({
                    layoutIndex: li,
                    layout,
                    zone,
                    actor: zoneBtn,
                });
            }

            const captionRow = new St.BoxLayout({
                style_class: 'slateos-snap-card-caption-row',
                orientation: Clutter.Orientation.HORIZONTAL,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            captionRow.add_child(new St.Label({
                style_class: 'slateos-snap-card-key',
                text: layout.keyHint,
                y_align: Clutter.ActorAlign.CENTER,
            }));
            captionRow.add_child(new St.Label({
                style_class: 'slateos-snap-card-label',
                text: layout.label,
                y_align: Clutter.ActorAlign.CENTER,
            }));

            cardCol.add_child(canvas);
            cardCol.add_child(captionRow);
            cardsRow.add_child(cardCol);
        }

        this._statusLabel = new St.Label({
            style_class: 'slateos-snap-status',
            text: 'Drag onto a zone to snap',
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });

        this._bar.add_child(cardsRow);
        this._bar.add_child(this._statusLabel);

        Main.uiGroup.add_child(this._previewActor);
        Main.uiGroup.add_child(this._backdrop);
        Main.uiGroup.add_child(this._bar);

        this.applyTransparency();
    }

    applyTransparency() {
        if (!this._bar || !this._settings)
            return;

        const transparency = this._settings.get_int('dock-transparency');
        const alpha = Math.max(0, Math.min(0.9, (100 - transparency) / 100));
        const rgb = this._settings.get_string('theme-mode') === 'light'
            ? '247, 247, 247'
            : '26, 26, 26';

        this._bar.set_style(`background-color: rgba(${rgb}, ${alpha.toFixed(2)});`);

        let blurEnabled = false;
        try {
            blurEnabled = this._settings.get_boolean('enable-panel-blur');
        } catch {
            blurEnabled = false;
        }
        applyPanelBlur(this._bar, blurEnabled && alpha < 0.99, { radius: 24 });
    }

    _refreshPreviewStyle() {
        if (!this._previewActor)
            return;
        const [r, g, b] = hexToRgb(this._accentHex);
        this._previewActor.set_style(
            `background-color: rgba(${r}, ${g}, ${b}, 0.20); ` +
            `border: 2px solid ${this._accentHex}; ` +
            `border-radius: 18px;`
        );
    }

    _getWorkArea(monitorIndex) {
        const workspace = global.workspace_manager.get_active_workspace();
        const monitors = Main.layoutManager.monitors ?? [];
        const safeIdx = (monitorIndex >= 0 && monitorIndex < monitors.length)
            ? monitorIndex
            : Main.layoutManager.primaryIndex;

        if (workspace && typeof workspace.get_work_area_for_monitor === 'function')
            return workspace.get_work_area_for_monitor(safeIdx);

        const m = monitors[safeIdx] ?? Main.layoutManager.primaryMonitor;
        return m
            ? { x: m.x, y: m.y, width: m.width, height: m.height }
            : { x: 0, y: 0, width: 1280, height: 720 };
    }

    _computeZoneRect(monitorIndex, zone) {
        const wa = this._getWorkArea(monitorIndex);
        const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const gap = Math.round(this._readGapPx() * sf);

        if (zone.centered) {
            const availW = Math.max(200, wa.width - gap * 2);
            const availH = Math.max(160, wa.height - gap * 2);
            const width = Math.round(availW * zone.w);
            const height = Math.round(availH * zone.h);
            return {
                x: wa.x + Math.round((wa.width - width) / 2),
                y: wa.y + Math.round((wa.height - height) / 2),
                width,
                height,
            };
        }

        const left = wa.x + Math.round(zone.x * (wa.width - gap) + gap);
        const right = wa.x + Math.round((zone.x + zone.w) * (wa.width - gap));
        const top = wa.y + Math.round(zone.y * (wa.height - gap) + gap);
        const bottom = wa.y + Math.round((zone.y + zone.h) * (wa.height - gap));

        return {
            x: left,
            y: top,
            width: Math.max(160, right - left),
            height: Math.max(120, bottom - top),
        };
    }

    _positionBar(monitorIndex) {
        const monitors = Main.layoutManager.monitors ?? [];
        const monitor = monitors[monitorIndex] ?? Main.layoutManager.primaryMonitor;
        if (!monitor || !this._bar)
            return;

        const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const topOffset = (monitorIndex === Main.layoutManager.primaryIndex)
            ? (Main.panel?.height ?? Math.round(32 * sf)) + Math.round(10 * sf)
            : Math.round(16 * sf);

        const [, natW] = this._bar.get_preferred_width(-1);
        const targetX = monitor.x + Math.round((monitor.width - natW) / 2);
        const targetY = monitor.y + topOffset;

        this._bar.set_position(targetX, targetY);

        if (this._backdrop && this._mode === 'hotkey') {
            this._backdrop.set_position(monitor.x, monitor.y);
            this._backdrop.set_size(monitor.width, monitor.height);
        }
    }

    _setSelectedIndex(index) {
        if (this._selectedIndex === index)
            return;

        if (this._selectedIndex >= 0 && this._zoneEntries[this._selectedIndex])
            this._zoneEntries[this._selectedIndex].actor.remove_style_class_name('active');

        this._selectedIndex = index;

        if (index >= 0 && this._zoneEntries[index]) {
            const entry = this._zoneEntries[index];
            entry.actor.add_style_class_name('active');

            const hint = this._mode === 'hotkey'
                ? `${entry.layout.label} · ${entry.zone.label}   (Arrows / 1–6 · Enter to snap)`
                : `${entry.layout.label} · ${entry.zone.label}   (Release to snap)`;
            this._statusLabel.text = hint;

            this._showGhostPreview(this._computeZoneRect(this._activeMonitorIndex, entry.zone));
        } else {
            this._statusLabel.text = this._mode === 'hotkey'
                ? 'Choose a zone  ·  Arrows / 1–6 / Enter to snap  ·  Esc to cancel'
                : 'Hover a zone and release window to snap';
            this._hideGhostPreview();
        }
    }

    _showGhostPreview(rect) {
        if (!this._previewActor)
            return;

        this._refreshPreviewStyle();
        Main.uiGroup.set_child_above_sibling(this._previewActor, null);
        if (this._backdrop?.visible)
            Main.uiGroup.set_child_above_sibling(this._backdrop, null);
        if (this._bar?.visible)
            Main.uiGroup.set_child_above_sibling(this._bar, null);

        if (!this._previewActor.visible) {
            this._previewActor.remove_all_transitions();
            this._previewActor.set_position(rect.x, rect.y);
            this._previewActor.set_size(rect.width, rect.height);
            this._previewActor.opacity = 0;
            this._previewActor.show();
            this._previewActor.ease({
                opacity: 255,
                duration: 120,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        } else {
            this._previewActor.remove_all_transitions();
            this._previewActor.ease({
                x: rect.x,
                y: rect.y,
                width: rect.width,
                height: rect.height,
                opacity: 255,
                duration: 120,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }
    }

    _hideGhostPreview({ immediate = false } = {}) {
        if (!this._previewActor)
            return;

        this._previewActor.remove_all_transitions();
        if (immediate || !this._previewActor.visible) {
            this._previewActor.opacity = 0;
            this._previewActor.hide();
            return;
        }

        this._previewActor.ease({
            opacity: 0,
            duration: 100,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (this._selectedIndex < 0 && this._previewActor)
                    this._previewActor.hide();
            },
        });
    }

    _showBar(monitorIndex, mode) {
        this._ensureUI();
        this._activeMonitorIndex = monitorIndex;
        this._mode = mode;

        if (this._isOpen) {
            this._positionBar(monitorIndex);
            return;
        }

        this._isOpen = true;
        this.applyTransparency();
        this._setSelectedIndex(-1);

        if (mode === 'hotkey') {
            this._backdrop.show();
            Main.uiGroup.set_child_above_sibling(this._backdrop, null);
        } else {
            this._backdrop.hide();
        }

        this._bar.show();
        Main.uiGroup.set_child_above_sibling(this._bar, null);
        this._positionBar(monitorIndex);

        const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._bar.remove_all_transitions();
        this._bar.opacity = 0;
        this._bar.translation_y = Math.round(-16 * sf);

        if (mode === 'hotkey') {
            try {
                this._grab = Main.pushModal(this._backdrop, {
                    actionMode: Shell.ActionMode.POPUP,
                });
            } catch {
                this._grab = null;
                this._bar.hide();
                this._backdrop.hide();
                this._isOpen = false;
                return;
            }
            this._backdrop.grab_key_focus();
            global.stage.set_key_focus(this._backdrop);
            this._setSelectedIndex(0);
        }

        this._bar.ease({
            opacity: 255,
            translation_y: 0,
            duration: 170,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    close({ immediate = false } = {}) {
        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._mode = null;

        if (this._selectedIndex >= 0 && this._zoneEntries[this._selectedIndex])
            this._zoneEntries[this._selectedIndex].actor.remove_style_class_name('active');
        this._selectedIndex = -1;

        this._hideGhostPreview({ immediate });

        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }

        if (this._backdrop)
            this._backdrop.hide();

        if (!this._bar)
            return;

        this._bar.remove_all_transitions();

        if (immediate) {
            this._bar.opacity = 0;
            this._bar.translation_y = 0;
            this._bar.hide();
            return;
        }

        const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._bar.ease({
            opacity: 0,
            translation_y: Math.round(-12 * sf),
            duration: 120,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                if (!this._isOpen && this._bar) {
                    this._bar.hide();
                    this._bar.translation_y = 0;
                }
            },
        });
    }

    /* ========================================================================
     * Mode A: Drag-to-Top Window Move Detection
     * ======================================================================== */

    _onGrabOpBegin(args) {
        if (!this._enabled || Main.overview.visible || Main.sessionMode.isLocked)
            return;

        const { win, op } = extractGrabArgs(args);
        if (!isMoveGrabOp(op) || !isSnappableWindow(win))
            return;

        this._stopDragPoll();
        this._draggedWindow = win;
        const rect = win.get_frame_rect();
        this._dragStartRect = { x: rect.x, y: rect.y, width: rect.width, height: rect.height };

        this._dragPollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DRAG_POLL_MS, () => {
            if (!this._draggedWindow || !this._enabled) {
                this._dragPollId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._pollDraggedPointer();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _pollDraggedPointer() {
        const [px, py] = global.get_pointer();
        const monitorIndex = findMonitorIndexAtPoint(px, py);
        const monitor = Main.layoutManager.monitors?.[monitorIndex] ?? Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;

        const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const triggerBottom = monitor.y + Math.round(TOP_TRIGGER_PX * sf);

        if (!this._isOpen) {
            if (py <= triggerBottom) {
                this._targetWindow = this._draggedWindow;
                this._showBar(monitorIndex, 'drag');
            }
            return;
        }

        if (this._mode !== 'drag')
            return;

        // If user dragged onto a different monitor's top edge, follow to that monitor
        if (monitorIndex !== this._activeMonitorIndex && py <= triggerBottom) {
            this._activeMonitorIndex = monitorIndex;
            this._positionBar(monitorIndex);
        }

        // Hit-test every miniature zone actor
        const [bx, by] = this._bar.get_transformed_position();
        const [bw, bh] = this._bar.get_transformed_size();
        const grace = Math.round(BAR_DISMISS_GRACE_PX * sf);

        const nearBar =
            px >= bx - grace && px <= bx + bw + grace &&
            py <= by + bh + grace;

        if (!nearBar && py > triggerBottom) {
            this.close();
            return;
        }

        let hitIndex = -1;
        for (let i = 0; i < this._zoneEntries.length; i++) {
            const actor = this._zoneEntries[i].actor;
            const [ax, ay] = actor.get_transformed_position();
            const [aw, ah] = actor.get_transformed_size();
            if (px >= ax && px <= ax + aw && py >= ay && py <= ay + ah) {
                hitIndex = i;
                break;
            }
        }
        this._setSelectedIndex(hitIndex);
    }

    _onGrabOpEnd(args) {
        this._stopDragPoll();

        const draggedWin = this._draggedWindow;
        const dragStart = this._dragStartRect;
        this._draggedWindow = null;
        this._dragStartRect = null;

        if (!draggedWin) {
            if (this._isOpen && this._mode === 'drag')
                this.close();
            return;
        }

        const { win } = extractGrabArgs(args);
        const targetWin = win || draggedWin;

        if (this._isOpen && this._mode === 'drag' && this._selectedIndex >= 0) {
            const entry = this._zoneEntries[this._selectedIndex];
            const monIdx = this._activeMonitorIndex;
            this.close();
            if (entry) {
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    this._applySnapToWindow(targetWin, monIdx, entry.zone);
                    return GLib.SOURCE_REMOVE;
                });
            }
            return;
        }

        if (this._isOpen && this._mode === 'drag')
            this.close();

        // Smart restore: if user dragged a previously snapped window away without snapping again,
        // restore its original pre-snap width/height cleanly at the new position.
        const saved = this._snappedWindows.get(targetWin);
        if (saved && dragStart && !isWindowMaximizedAny(targetWin)) {
            const cur = targetWin.get_frame_rect();
            const movedDist = Math.hypot(cur.x - dragStart.x, cur.y - dragStart.y);
            const sf = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            if (movedDist >= Math.round(RESTORE_DRAG_THRESHOLD_PX * sf)) {
                this._snappedWindows.delete(targetWin);
                const orig = saved.origRect;
                GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                    if (!targetWin || targetWin.minimized || isWindowMaximizedAny(targetWin))
                        return GLib.SOURCE_REMOVE;
                    const nowRect = targetWin.get_frame_rect();
                    const monIdx = targetWin.get_monitor?.() ?? Main.layoutManager.primaryIndex;
                    const wa = this._getWorkArea(monIdx);
                    const w = Math.min(orig.width, wa.width);
                    const h = Math.min(orig.height, wa.height);
                    const x = Math.max(wa.x, Math.min(nowRect.x, wa.x + wa.width - w));
                    const y = Math.max(wa.y, Math.min(nowRect.y, wa.y + wa.height - h));
                    targetWin.move_resize_frame(true, x, y, w, h);
                    return GLib.SOURCE_REMOVE;
                });
            }
        }
    }

    _stopDragPoll() {
        if (this._dragPollId) {
            GLib.Source.remove(this._dragPollId);
            this._dragPollId = 0;
        }
    }

    /* ========================================================================
     * Mode B: Keyboard Hotkey Picker (Super + Alt + Enter)
     * ======================================================================== */

    toggleForFocusedWindow() {
        if (!this._enabled || Main.sessionMode.isLocked || Main.overview.visible)
            return;

        if (this._isOpen) {
            this.close();
            return;
        }

        const win = global.display.focus_window;
        if (!isSnappableWindow(win))
            return;

        this._targetWindow = win;
        const monIdx = win.get_monitor?.() ?? Main.layoutManager.primaryIndex;
        this._showBar(monIdx, 'hotkey');
    }

    _onHotkeyCapturedEvent(event) {
        if (!this._isOpen || this._mode !== 'hotkey')
            return Clutter.EVENT_PROPAGATE;
        if (event.type() !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;

        const sym = event.get_key_symbol();
        const state = event.get_state();
        const hasSuper = Boolean(
            (state & Clutter.ModifierType.SUPER_MASK) ||
            (state & Clutter.ModifierType.MOD4_MASK)
        );
        const hasAlt = Boolean(state & Clutter.ModifierType.MOD1_MASK);

        // Pressing hotkey again or Escape closes
        if (sym === Clutter.KEY_Escape ||
            (hasSuper && hasAlt && (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter))) {
            this.close();
            return Clutter.EVENT_STOP;
        }

        const total = this._zoneEntries.length;
        if (total === 0)
            return Clutter.EVENT_PROPAGATE;

        if (sym === Clutter.KEY_Right || sym === Clutter.KEY_Tab) {
            this._setSelectedIndex((this._selectedIndex + 1 + total) % total);
            return Clutter.EVENT_STOP;
        }

        if (sym === Clutter.KEY_Left || sym === Clutter.KEY_ISO_Left_Tab) {
            this._setSelectedIndex((this._selectedIndex - 1 + total) % total);
            return Clutter.EVENT_STOP;
        }

        if (sym === Clutter.KEY_Down || sym === Clutter.KEY_Up) {
            const delta = sym === Clutter.KEY_Down ? 1 : -1;
            this._setSelectedIndex((this._selectedIndex + delta + total) % total);
            return Clutter.EVENT_STOP;
        }

        // Number keys 1..6 jump to layout 1..6 (pressing same digit cycles zones in that layout)
        const digitMap = {
            [Clutter.KEY_1]: 0, [Clutter.KEY_KP_1]: 0,
            [Clutter.KEY_2]: 1, [Clutter.KEY_KP_2]: 1,
            [Clutter.KEY_3]: 2, [Clutter.KEY_KP_3]: 2,
            [Clutter.KEY_4]: 3, [Clutter.KEY_KP_4]: 3,
            [Clutter.KEY_5]: 4, [Clutter.KEY_KP_5]: 4,
            [Clutter.KEY_6]: 5, [Clutter.KEY_KP_6]: 5,
        };
        if (sym in digitMap) {
            const layoutIdx = digitMap[sym];
            const matching = [];
            for (let i = 0; i < total; i++) {
                if (this._zoneEntries[i].layoutIndex === layoutIdx)
                    matching.push(i);
            }
            if (matching.length > 0) {
                const curPos = matching.indexOf(this._selectedIndex);
                const nextPos = curPos >= 0 ? (curPos + 1) % matching.length : 0;
                this._setSelectedIndex(matching[nextPos]);
                return Clutter.EVENT_STOP;
            }
        }

        if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter || sym === Clutter.KEY_space) {
            if (this._selectedIndex >= 0)
                this._commitSelection(this._selectedIndex);
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _commitSelection(index) {
        const entry = this._zoneEntries[index];
        const win = this._targetWindow;
        const monIdx = this._activeMonitorIndex;
        this.close();
        if (entry && win)
            this._applySnapToWindow(win, monIdx, entry.zone);
    }

    /* ========================================================================
     * Window Move/Resize Execution
     * ======================================================================== */

    _applySnapToWindow(win, monitorIndex, zone) {
        if (!win || !isSnappableWindow(win))
            return;

        if (this._snapRetryId) {
            GLib.Source.remove(this._snapRetryId);
            this._snapRetryId = 0;
        }

        const wasMaximized = isWindowMaximizedAny(win);

        // Save original pre-snap size once so dragging away can restore it
        if (!this._snappedWindows.has(win) && !wasMaximized) {
            const orig = win.get_frame_rect();
            this._snappedWindows.set(win, {
                origRect: { x: orig.x, y: orig.y, width: orig.width, height: orig.height },
                snappedRect: null,
            });
        }

        const rect = this._computeZoneRect(monitorIndex, zone);

        if (wasMaximized)
            safeUnmaximize(win);

        try {
            if (typeof win.move_to_monitor === 'function' && win.get_monitor?.() !== monitorIndex)
                win.move_to_monitor(monitorIndex);
            win.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
        } catch (e) {
            console.error(`[SlateOS] Snap move_resize_frame failed: ${e.message}`);
            return;
        }

        const saved = this._snappedWindows.get(win);
        if (saved)
            saved.snappedRect = { ...rect };

        // Follow-up frame settle if we just unmaximized (ensures Wayland clients honor target bounds)
        if (wasMaximized) {
            this._snapRetryId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 60, () => {
                this._snapRetryId = 0;
                try {
                    if (win && !win.minimized)
                        win.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
                } catch {
                    // Window may have closed
                }
                return GLib.SOURCE_REMOVE;
            });
        }
    }

    repositionIfOpen() {
        if (this._isOpen)
            this._positionBar(this._activeMonitorIndex);
    }

    disable() {
        this._stopDragPoll();

        if (this._snapRetryId) {
            GLib.Source.remove(this._snapRetryId);
            this._snapRetryId = 0;
        }

        this.close({ immediate: true });

        if (this._grabBeginId) {
            global.display.disconnect(this._grabBeginId);
            this._grabBeginId = 0;
        }
        if (this._grabEndId) {
            global.display.disconnect(this._grabEndId);
            this._grabEndId = 0;
        }

        if (this._bar) {
            this._bar.destroy();
            this._bar = null;
        }
        if (this._backdrop) {
            this._backdrop.destroy();
            this._backdrop = null;
        }
        if (this._previewActor) {
            this._previewActor.destroy();
            this._previewActor = null;
        }

        this._uiBuilt = false;
        this._zoneEntries = [];
        this._draggedWindow = null;
        this._targetWindow = null;
        this._settings = null;
    }
}
