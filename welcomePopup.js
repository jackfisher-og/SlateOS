import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const BANNER_ASPECT_RATIO = 720 / 1920; // SlateOS_banner.png (1920x720)

export class WelcomePopup {
    constructor({ settings, extensionPath = null }) {
        this._settings = settings;
        this._extensionPath = extensionPath;
        this._isOpen = false;
        this._grab = null;
        this._banner = null;

        this._buildUI();
    }

    get isOpen() {
        return this._isOpen;
    }

    _buildUI() {
        this._backdrop = new St.Widget({
            name: 'slateOSWelcomeBackdrop',
            style_class: 'slateos-welcome-backdrop',
            reactive: true,
            can_focus: true,
            visible: false,
        });

        this._backdrop.connect('button-press-event', (_actor, event) => {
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
            if (event.type() === Clutter.EventType.KEY_PRESS &&
                event.get_key_symbol() === Clutter.KEY_Escape) {
                this.close();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._panel = new St.BoxLayout({
            name: 'slateOSWelcomePanel',
            style_class: 'slateos-welcome-panel',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
        });

        const bannerUri = this._resolveBannerUri();
        if (bannerUri) {
            this._banner = new St.Widget({
                style_class: 'slateos-welcome-banner',
                x_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
            });
            this._banner.set_style(
                `background-image: url("${bannerUri}"); ` +
                `background-size: cover; ` +
                `background-position: center;`
            );
            this._panel.add_child(this._banner);
        }

        const headerLabel = new St.Label({
            style_class: 'slateos-welcome-header',
            text: 'Thank you for installing SlateOS',
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        headerLabel.clutter_text.set({
            line_wrap: true,
            line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.NONE,
            line_alignment: Pango.Alignment.CENTER,
        });

        const bodyLabel = new St.Label({
            style_class: 'slateos-welcome-body',
            text: 'We appreciate you joining us on this journey to develop a lightweight OS mask for Gnome Shell.',
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        bodyLabel.clutter_text.set({
            line_wrap: true,
            line_wrap_mode: Pango.WrapMode.WORD_CHAR,
            ellipsize: Pango.EllipsizeMode.NONE,
            line_alignment: Pango.Alignment.CENTER,
        });

        const linksRow = new St.BoxLayout({
            style_class: 'slateos-welcome-links',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });

        const continueLink = new St.Button({
            style_class: 'slateos-welcome-link primary',
            label: 'Continue',
            can_focus: true,
            track_hover: true,
        });
        continueLink.connect('clicked', () => this.close());

        const separator = new St.Label({
            style_class: 'slateos-welcome-link-sep',
            text: '·',
            y_align: Clutter.ActorAlign.CENTER,
        });

        const dontShowLink = new St.Button({
            style_class: 'slateos-welcome-link secondary',
            label: 'Do not show again',
            can_focus: true,
            track_hover: true,
        });
        dontShowLink.connect('clicked', () => {
            try {
                this._settings?.set_boolean('show-welcome-popup', false);
            } catch {
                // Ignore schema write errors
            }
            this.close();
        });

        linksRow.add_child(continueLink);
        linksRow.add_child(separator);
        linksRow.add_child(dontShowLink);

        this._panel.add_child(headerLabel);
        this._panel.add_child(bodyLabel);
        this._panel.add_child(linksRow);

        this._backdrop.add_child(this._panel);
        Main.uiGroup.add_child(this._backdrop);
        this.applyTransparency();
    }

    _resolveBannerUri() {
        if (!this._extensionPath)
            return null;

        for (const filename of ['SlateOS_banner.png', 'SlateOS_Banner.png']) {
            const fullPath = GLib.build_filenamev([this._extensionPath, filename]);
            const file = Gio.File.new_for_path(fullPath);
            if (file.query_exists(null))
                return file.get_uri();
        }
        return null;
    }

    applyTransparency() {
        if (!this._panel || !this._settings)
            return;

        const transparency = this._settings.get_int('dock-transparency');
        const alpha = Math.max(0, Math.min(1, (100 - transparency) / 100));
        const rgb = this._settings.get_string('theme-mode') === 'light'
            ? '247, 247, 247'
            : '26, 26, 26';
        this._panel.set_style(
            `background-color: rgba(${rgb}, ${alpha.toFixed(2)});`
        );
    }

    _positionPanel() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const panelWidth = Math.min(
            Math.round(460 * scaleFactor),
            Math.floor(monitor.width * 0.90)
        );

        this._backdrop.set_position(monitor.x, monitor.y);
        this._backdrop.set_size(monitor.width, monitor.height);

        this._panel.set_width(panelWidth);

        if (this._banner) {
            const innerWidth = Math.max(120, panelWidth - Math.round(60 * scaleFactor));
            const bannerHeight = Math.round(innerWidth * BANNER_ASPECT_RATIO);
            this._banner.set_size(innerWidth, bannerHeight);
        }

        const [, natHeight] = this._panel.get_preferred_height(panelWidth);

        const panelX = Math.round((monitor.width - panelWidth) / 2);
        const panelY = Math.round((monitor.height - natHeight) / 2);
        this._panel.set_position(panelX, panelY);
    }

    open() {
        if (this._isOpen)
            return;

        this._isOpen = true;
        this.applyTransparency();
        this._backdrop.show();
        Main.uiGroup.set_child_above_sibling(this._backdrop, null);
        this._positionPanel();

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._panel.remove_all_transitions();
        this._panel.opacity = 0;
        this._panel.translation_y = Math.round(14 * scaleFactor);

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

        this._panel.ease({
            opacity: 255,
            translation_y: 0,
            duration: 200,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        this._backdrop.grab_key_focus();
        global.stage.set_key_focus(this._backdrop);
    }

    close({ immediate = false } = {}) {
        if (!this._isOpen)
            return;

        this._isOpen = false;

        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }

        this._panel.remove_all_transitions();

        if (immediate) {
            this._panel.opacity = 0;
            this._panel.translation_y = 0;
            this._backdrop?.hide();
            return;
        }

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._panel.ease({
            opacity: 0,
            translation_y: Math.round(10 * scaleFactor),
            duration: 130,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._isOpen && this._backdrop)
                    this._backdrop.hide();
            },
        });
    }

    repositionIfOpen() {
        if (this._isOpen)
            this._positionPanel();
    }

    destroy() {
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }

        this._isOpen = false;

        if (this._backdrop) {
            this._backdrop.destroy();
            this._backdrop = null;
            this._panel = null;
            this._banner = null;
        }

        this._settings = null;
        this._extensionPath = null;
    }
}
