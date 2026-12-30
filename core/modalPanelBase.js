import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const BLUR_EFFECT_NAME = 'slateos-blur';

export function applyPanelBlur(actor, enabled, { radius = 24 } = {}) {
    if (!actor)
        return;

    const existing = actor.get_effect?.(BLUR_EFFECT_NAME);
    if (!enabled) {
        if (existing)
            actor.remove_effect_by_name(BLUR_EFFECT_NAME);
        return;
    }

    if (existing)
        return;

    try {
        const effect = new Shell.BlurEffect({
            mode: Shell.BlurMode.BACKGROUND,
            brightness: 1.0,
        });
        if ('radius' in effect)
            effect.radius = radius;
        else if ('sigma' in effect)
            effect.sigma = radius;
        actor.add_effect_with_name(BLUR_EFFECT_NAME, effect);
    } catch {
        // BlurEffect unavailable on this compositor/GPU
    }
}

/**
 * Shared base class for SlateOS centered / floating modal overlay panels.
 * Centralizes backdrop handling, outside-click dismissal, Main.pushModal/popModal,
 * theme-aware transparency, scale-factor positioning, lazy UI construction,
 * and enter/exit animations.
 */
export class ModalPanelBase {
    constructor({
        settings,
        backdropName,
        backdropClass,
        panelName,
        panelClass,
        maxAlpha = 0.90,
        minAlpha = 0,
        extraPanelStyle = '',
        animation = 'scale',
        openDurationMs = 180,
        closeDurationMs = 130,
        canFocusBackdrop = false,
        lazyUI = false,
    }) {
        this._settings = settings;
        this._modalCfg = {
            backdropName,
            backdropClass,
            panelName,
            panelClass,
            maxAlpha,
            minAlpha,
            extraPanelStyle,
            animation,
            openDurationMs,
            closeDurationMs,
            canFocusBackdrop,
        };

        this._isOpen = false;
        this._grab = null;
        this._uiBuilt = false;
        this._backdrop = null;
        this._panel = null;

        if (!lazyUI)
            this._ensureUI();
    }

    get isOpen() {
        return this._isOpen;
    }

    get isUIBuilt() {
        return this._uiBuilt;
    }

    _ensureUI() {
        if (this._uiBuilt)
            return;

        this._uiBuilt = true;
        const cfg = this._modalCfg;

        this._backdrop = new St.Widget({
            name: cfg.backdropName,
            style_class: cfg.backdropClass,
            reactive: true,
            can_focus: cfg.canFocusBackdrop,
            visible: false,
        });

        this._backdrop.connect('button-press-event', (_actor, event) => {
            if (!this._panel)
                return Clutter.EVENT_PROPAGATE;

            const [stageX, stageY] = event.get_coords();
            const [panelX, panelY] = this._panel.get_transformed_position();
            const [panelW, panelH] = this._panel.get_transformed_size();

            const insidePanel =
                stageX >= panelX && stageX <= panelX + panelW &&
                stageY >= panelY && stageY <= panelY + panelH;

            if (!insidePanel) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._backdrop.connect('captured-event', (_actor, event) => {
            return this._onCapturedEvent(event);
        });

        this._panel = new St.BoxLayout({
            name: cfg.panelName,
            style_class: cfg.panelClass,
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
        });

        this._buildPanelContent(this._panel);

        this._backdrop.add_child(this._panel);
        Main.uiGroup.add_child(this._backdrop);
        this.applyTransparency();
    }

    /** Override in subclasses to populate this._panel */
    _buildPanelContent(_panel) {}

    /** Override in subclasses to handle captured keyboard/pointer events */
    _onCapturedEvent(event) {
        if (event.type() === Clutter.EventType.KEY_PRESS &&
            event.get_key_symbol() === Clutter.KEY_Escape) {
            this.close();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }

    /**
     * Override in subclasses to specify panel geometry:
     * return { width, height?, x?, y? } in physical pixels.
     * Omitting height auto-measures preferred height; omitting x/y centers on monitor.
     */
    _computePanelGeometry(monitor, scaleFactor) {
        return {
            width: Math.min(Math.round(600 * scaleFactor), Math.floor(monitor.width * 0.92)),
            height: null,
        };
    }

    /** Optional lifecycle hooks for subclasses */
    _onBeforeOpen() {}
    _onAfterOpen() {
        if (this._modalCfg.canFocusBackdrop && this._backdrop) {
            this._backdrop.grab_key_focus();
            global.stage.set_key_focus(this._backdrop);
        }
    }
    _onBeforeClose() {}
    _onAfterClose() {}
    _onDestroy() {}

    applyTransparency() {
        if (!this._panel || !this._settings)
            return;

        const { minAlpha, maxAlpha, extraPanelStyle } = this._modalCfg;
        const transparency = this._settings.get_int('dock-transparency');
        const alpha = Math.max(minAlpha, Math.min(maxAlpha, (100 - transparency) / 100));
        const rgb = this._settings.get_string('theme-mode') === 'light'
            ? '247, 247, 247'
            : '26, 26, 26';

        const extra = extraPanelStyle ? ` ${extraPanelStyle}` : '';
        this._panel.set_style(
            `background-color: rgba(${rgb}, ${alpha.toFixed(2)});${extra}`
        );

        let blurEnabled = false;
        try {
            blurEnabled = this._settings.get_boolean('enable-panel-blur');
        } catch {
            blurEnabled = false;
        }
        applyPanelBlur(this._panel, blurEnabled && alpha < 0.99);
    }

    _positionPanel() {
        if (!this._backdrop || !this._panel)
            return;

        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._backdrop.set_position(monitor.x, monitor.y);
        this._backdrop.set_size(monitor.width, monitor.height);

        const geom = this._computePanelGeometry(monitor, scaleFactor);
        if (!geom)
            return;

        const { width, height = null, maxHeight = null, minHeight = null } = geom;
        let finalHeight = height;

        if (finalHeight !== null && finalHeight !== undefined) {
            this._panel.set_size(width, finalHeight);
        } else {
            this._panel.set_width(width);
            const [, natHeight] = this._panel.get_preferred_height(width);
            finalHeight = natHeight;
            if (minHeight !== null && minHeight !== undefined)
                finalHeight = Math.max(finalHeight, minHeight);
            if (maxHeight !== null && maxHeight !== undefined)
                finalHeight = Math.min(finalHeight, maxHeight);
            if (minHeight !== null || maxHeight !== null)
                this._panel.set_height(finalHeight);
        }

        const targetX = geom.x !== undefined
            ? geom.x
            : Math.round((monitor.width - width) / 2);
        const targetY = geom.y !== undefined
            ? geom.y
            : Math.round((monitor.height - finalHeight) / 2);
        this._panel.set_position(targetX, targetY);
    }

    open() {
        if (this._isOpen)
            return;

        this._ensureUI();
        this._isOpen = true;

        if (this._onBeforeOpen() === false) {
            this._isOpen = false;
            return;
        }

        this.applyTransparency();
        this._backdrop.show();
        Main.uiGroup.set_child_above_sibling(this._backdrop, null);
        this._positionPanel();

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const { animation, openDurationMs } = this._modalCfg;

        this._panel.remove_all_transitions();
        this._panel.opacity = 0;

        if (animation === 'slide') {
            this._panel.translation_y = Math.round(14 * scaleFactor);
        } else {
            this._panel.set_pivot_point(0.5, 0.5);
            this._panel.scale_x = 0.94;
            this._panel.scale_y = 0.94;
        }

        try {
            this._grab = Main.pushModal(this._backdrop, {
                actionMode: Shell.ActionMode.POPUP,
            });
        } catch {
            this._grab = null;
            this._backdrop.hide();
            this._isOpen = false;
            return;
        }

        if (animation === 'slide') {
            this._panel.ease({
                opacity: 255,
                translation_y: 0,
                duration: openDurationMs,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        } else {
            this._panel.ease({
                opacity: 255,
                scale_x: 1.0,
                scale_y: 1.0,
                duration: openDurationMs,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            });
        }

        this._onAfterOpen();
    }

    close({ immediate = false } = {}) {
        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._onBeforeClose();

        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }

        if (!this._panel) {
            this._onAfterClose();
            return;
        }

        this._panel.remove_all_transitions();

        const { animation, closeDurationMs } = this._modalCfg;

        if (immediate) {
            this._panel.opacity = 0;
            this._panel.translation_y = 0;
            this._panel.scale_x = 1.0;
            this._panel.scale_y = 1.0;
            this._backdrop?.hide();
            this._onAfterClose();
            return;
        }

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const easeProps = animation === 'slide'
            ? { opacity: 0, translation_y: Math.round(10 * scaleFactor) }
            : { opacity: 0, scale_x: 0.96, scale_y: 0.96 };

        this._panel.ease({
            ...easeProps,
            duration: closeDurationMs,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._isOpen && this._backdrop)
                    this._backdrop.hide();
                this._onAfterClose();
            },
        });
    }

    toggle() {
        if (this._isOpen)
            this.close();
        else
            this.open();
    }

    repositionIfOpen() {
        if (this._isOpen)
            this._positionPanel();
    }

    destroy() {
        this._onDestroy();

        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }

        this._isOpen = false;
        this._uiBuilt = false;

        if (this._backdrop) {
            this._backdrop.destroy();
            this._backdrop = null;
            this._panel = null;
        }

        this._settings = null;
    }
}
