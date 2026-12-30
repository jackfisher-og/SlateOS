import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { ModalPanelBase } from '../core/modalPanelBase.js';

const BANNER_ASPECT_RATIO = 720 / 1920; // SlateOS_banner.png (1920x720)

export class WelcomePopup extends ModalPanelBase {
    constructor({ settings, extensionPath = null }) {
        super({
            settings,
            backdropName: 'slateOSWelcomeBackdrop',
            backdropClass: 'slateos-welcome-backdrop',
            panelName: 'slateOSWelcomePanel',
            panelClass: 'slateos-welcome-panel',
            maxAlpha: 1,
            animation: 'slide',
            openDurationMs: 200,
            closeDurationMs: 130,
            canFocusBackdrop: true,
            lazyUI: true,
        });
        this._extensionPath = extensionPath;
        this._banner = null;
    }

    _buildPanelContent(panel) {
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
            panel.add_child(this._banner);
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

        panel.add_child(headerLabel);
        panel.add_child(bodyLabel);
        panel.add_child(linksRow);
    }

    _resolveBannerUri() {
        if (!this._extensionPath)
            return null;

        for (const filename of ['SlateOS_banner.png', 'SlateOS_Banner.png']) {
            const fullPath = GLib.build_filenamev([this._extensionPath, 'assets', filename]);
            const file = Gio.File.new_for_path(fullPath);
            if (file.query_exists(null))
                return file.get_uri();
        }
        return null;
    }

    _computePanelGeometry(monitor, scaleFactor) {
        const width = Math.min(
            Math.round(460 * scaleFactor),
            Math.floor(monitor.width * 0.90)
        );
        if (this._banner) {
            const innerWidth = Math.max(120, width - Math.round(60 * scaleFactor));
            const bannerHeight = Math.round(innerWidth * BANNER_ASPECT_RATIO);
            this._banner.set_size(innerWidth, bannerHeight);
        }
        return { width };
    }

    _onDestroy() {
        this._banner = null;
        this._extensionPath = null;
    }
}
