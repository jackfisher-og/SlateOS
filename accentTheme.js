import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

export const ACCENT_PRESETS = {
    lavender: { hex: '#c8cdfa', hoverHex: '#d8dcfb', activeHex: '#bcc2f4', inkHex: '#181822' },
    blue: { hex: '#a8c7fa', hoverHex: '#bdd6fc', activeHex: '#93b9f7', inkHex: '#101c2e' },
    sage: { hex: '#b5e4c2', hoverHex: '#c8eed2', activeHex: '#9ed8ae', inkHex: '#102418' },
    peach: { hex: '#f8c8a0', hoverHex: '#fad6b8', activeHex: '#f4b684', inkHex: '#28180c' },
    rose: { hex: '#f5b8d1', hoverHex: '#f8cbe0', activeHex: '#ef9fc1', inkHex: '#2a121d' },
};

function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}

function rgbToHsl(r, g, b) {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    let h = 0;
    let s = 0;

    if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
        case r:
            h = (g - b) / d + (g < b ? 6 : 0);
            break;
        case g:
            h = (b - r) / d + 2;
            break;
        default:
            h = (r - g) / d + 4;
            break;
        }
        h /= 6;
    }

    return [h, s, l];
}

function hslToRgb(h, s, l) {
    h = ((h % 1) + 1) % 1;
    s = clamp(s, 0, 1);
    l = clamp(l, 0, 1);

    if (s === 0) {
        const v = Math.round(l * 255);
        return [v, v, v];
    }

    const hue2rgb = (p, q, t) => {
        let tt = t;
        if (tt < 0)
            tt += 1;
        if (tt > 1)
            tt -= 1;
        if (tt < 1 / 6)
            return p + (q - p) * 6 * tt;
        if (tt < 1 / 2)
            return q;
        if (tt < 2 / 3)
            return p + (q - p) * (2 / 3 - tt) * 6;
        return p;
    };

    const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
    const p = 2 * l - q;
    return [
        Math.round(hue2rgb(p, q, h + 1 / 3) * 255),
        Math.round(hue2rgb(p, q, h) * 255),
        Math.round(hue2rgb(p, q, h - 1 / 3) * 255),
    ];
}

function rgbToHex(r, g, b) {
    const to2 = v => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0');
    return `#${to2(r)}${to2(g)}${to2(b)}`;
}

function hexToRgb(hex) {
    const clean = (hex || '#c8cdfa').replace('#', '');
    return [
        parseInt(clean.slice(0, 2), 16) || 200,
        parseInt(clean.slice(2, 4), 16) || 205,
        parseInt(clean.slice(4, 6), 16) || 250,
    ];
}

function paletteFromHue(hue, sat = 0.72) {
    const s = clamp(sat, 0.48, 0.78);
    const [r, g, b] = hslToRgb(hue, s, 0.84);
    const [hr, hg, hb] = hslToRgb(hue, s, 0.89);
    const [ar, ag, ab] = hslToRgb(hue, s, 0.78);
    return {
        hex: rgbToHex(r, g, b),
        hoverHex: rgbToHex(hr, hg, hb),
        activeHex: rgbToHex(ar, ag, ab),
        inkHex: '#181822',
    };
}

function resolveWallpaperPath(uri) {
    if (!uri)
        return null;
    try {
        if (uri.startsWith('file://')) {
            const [path] = GLib.filename_from_uri(uri);
            return path;
        }
        return uri;
    } catch {
        return null;
    }
}

function extractPaletteFromWallpaper(filePath) {
    if (!filePath || !GLib.file_test(filePath, GLib.FileTest.IS_REGULAR))
        return null;

    let pixbuf;
    try {
        pixbuf = GdkPixbuf.Pixbuf.new_from_file_at_scale(filePath, 64, 64, true);
    } catch {
        return null;
    }

    if (!pixbuf)
        return null;

    const width = pixbuf.get_width();
    const height = pixbuf.get_height();
    const rowstride = pixbuf.get_rowstride();
    const nChannels = pixbuf.get_n_channels();
    const pixels = pixbuf.get_pixels();

    // 36 hue bins (10 degrees each), weighted by chromaticity so neutral backgrounds don't win
    const bins = new Float64Array(36);
    const satSum = new Float64Array(36);
    const hueSin = new Float64Array(36);
    const hueCos = new Float64Array(36);

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const idx = y * rowstride + x * nChannels;
            const r = pixels[idx];
            const g = pixels[idx + 1];
            const b = pixels[idx + 2];
            const [h, s, l] = rgbToHsl(r, g, b);

            if (s < 0.16 || l < 0.10 || l > 0.92)
                continue;

            const bin = Math.min(35, Math.floor(h * 36));
            const weight = s * s * (1 - Math.abs(l - 0.52) * 0.9);
            bins[bin] += weight;
            satSum[bin] += s * weight;
            const rad = h * Math.PI * 2;
            hueSin[bin] += Math.sin(rad) * weight;
            hueCos[bin] += Math.cos(rad) * weight;
        }
    }

    let bestBin = -1;
    let bestWeight = 0;
    for (let i = 0; i < 36; i++) {
        // Smooth with immediate neighbors for dominant hue cluster
        const cluster = bins[i] + 0.35 * bins[(i + 35) % 36] + 0.35 * bins[(i + 1) % 36];
        if (cluster > bestWeight) {
            bestWeight = cluster;
            bestBin = i;
        }
    }

    if (bestBin < 0 || bestWeight < 1.5)
        return null;

    const avgAngle = Math.atan2(hueSin[bestBin], hueCos[bestBin]);
    const avgHue = ((avgAngle / (Math.PI * 2)) + 1) % 1;
    const avgSat = bins[bestBin] > 0 ? satSum[bestBin] / bins[bestBin] : 0.68;

    return paletteFromHue(avgHue, Math.max(0.55, avgSat * 0.92));
}

function buildDynamicAccentCss(palette) {
    const { hex, hoverHex, activeHex, inkHex } = palette;
    const [r, g, b] = hexToRgb(hex);
    const soft14 = `rgba(${r}, ${g}, ${b}, 0.14)`;
    const soft24 = `rgba(${r}, ${g}, ${b}, 0.24)`;
    const soft28 = `rgba(${r}, ${g}, ${b}, 0.28)`;
    const soft30 = `rgba(${r}, ${g}, ${b}, 0.30)`;
    const soft55 = `rgba(${r}, ${g}, ${b}, 0.55)`;
    const soft65 = `rgba(${r}, ${g}, ${b}, 0.65)`;

    return `/* Managed dynamically by Google Dock Theme Material You Accent Engine */

/* Quick Settings sliders, active toggles & submenus */
.google-dock-quick-settings .quick-slider .slider {
    color: ${hoverHex};
    -barlevel-active-background-color: ${hex};
}

.google-dock-quick-settings .quick-toggle:checked,
.google-dock-quick-settings .quick-toggle-has-menu .quick-toggle:checked,
.google-dock-quick-settings .quick-menu-toggle .quick-toggle:checked,
.google-dock-quick-settings .quick-toggle-has-menu .quick-toggle-menu-button:checked,
.google-dock-quick-settings .quick-menu-toggle .quick-toggle-arrow:checked,
.google-dock-quick-settings .quick-toggle-has-menu:checked .quick-toggle-menu-button,
.google-dock-quick-settings .quick-menu-toggle:checked .quick-toggle-arrow {
    background-color: ${hex};
    color: ${inkHex};
}

.google-dock-quick-settings .quick-toggle:checked:hover,
.google-dock-quick-settings .quick-toggle:checked:focus,
.google-dock-quick-settings .quick-toggle-has-menu .quick-toggle:checked:hover,
.google-dock-quick-settings .quick-toggle-has-menu .quick-toggle:checked:focus,
.google-dock-quick-settings .quick-menu-toggle .quick-toggle:checked:hover,
.google-dock-quick-settings .quick-menu-toggle .quick-toggle:checked:focus,
.google-dock-quick-settings .quick-toggle-has-menu .quick-toggle-menu-button:checked:hover,
.google-dock-quick-settings .quick-toggle-has-menu .quick-toggle-menu-button:checked:focus,
.google-dock-quick-settings .quick-menu-toggle .quick-toggle-arrow:checked:hover,
.google-dock-quick-settings .quick-menu-toggle .quick-toggle-arrow:checked:focus {
    background-color: ${hoverHex};
    color: ${inkHex};
}

.google-dock-quick-settings .quick-toggle:checked:active,
.google-dock-quick-settings .quick-toggle-has-menu .quick-toggle:checked:active,
.google-dock-quick-settings .quick-menu-toggle .quick-toggle:checked:active {
    background-color: ${activeHex};
    color: ${inkHex};
}

.google-dock-quick-settings .quick-toggle-menu .quick-toggle-menu-header .icon,
.google-dock-qs-root .quick-toggle-menu .quick-toggle-menu-header .icon,
.google-dock-enabled .quick-toggle-menu .quick-toggle-menu-header .icon,
.google-dock-enabled .quick-toggle-menu .header .icon,
.google-dock-enabled .quick-toggle-menu .header .icon.active,
.google-dock-quick-settings .quick-toggle-menu .popup-menu-item:checked,
.google-dock-quick-settings .quick-toggle-menu .popup-menu-item:checked .popup-menu-icon,
.google-dock-qs-root .quick-toggle-menu .popup-menu-item:checked,
.google-dock-qs-root .quick-toggle-menu .popup-menu-item:checked .popup-menu-icon,
.google-dock-enabled .quick-toggle-menu .popup-menu-item:checked,
.google-dock-enabled .quick-toggle-menu .popup-menu-item:checked .popup-menu-icon,
.google-dock-enabled .quick-toggle-menu .popup-menu-item:checked StIcon,
.google-dock-enabled .quick-toggle-menu .popup-menu-item:checked StLabel {
    color: ${hex};
}

/* Date/Time calendar today highlight, event dots & toggles */
.google-dock-date-menu .calendar-today,
.google-dock-date-menu .calendar-today:hover,
.google-dock-date-menu .calendar-today:focus,
.google-dock-date-menu .calendar-today:selected,
.google-dock-date-menu .calendar-day-base:selected,
.google-dock-date-menu .toggle-switch:checked,
.google-dock-date-menu .datemenu-today-button:active {
    background-color: ${hex};
    color: ${inkHex};
}

.google-dock-date-menu .calendar-day-with-events {
    color: ${hex};
}

.google-dock-date-menu .calendar-today.calendar-day-with-events {
    color: ${inkHex};
}

/* Notifications & OSD */
.google-dock-enabled .notification-banner .notification-button:hover,
.google-dock-enabled .notification-banner .notification-button:focus,
.google-dock-enabled .message .message-close-button:hover,
.google-dock-enabled .osd-window .level {
    -barlevel-active-background-color: ${hex};
}

.google-dock-enabled .notification-banner .notification-button:hover,
.google-dock-enabled .notification-banner .notification-button:focus,
.google-dock-enabled .message .message-close-button:hover {
    background-color: ${hex};
    color: ${inkHex};
}

.google-dock-enabled .osd-window StIcon {
    color: ${hex};
}

/* Switchers, Modal Dialogs & Workspace Indicators */
.google-dock-enabled .switcher-list .item-box:selected,
.google-dock-enabled .switcher-list .item-box:focus,
.google-dock-enabled .ws-switcher-active-up,
.google-dock-enabled .ws-switcher-active-down,
.google-dock-enabled .ws-switcher-active-left,
.google-dock-enabled .ws-switcher-active-right {
    border-color: ${hex};
    background-color: ${soft24};
}

.google-dock-enabled .modal-dialog .modal-dialog-linked-button:default,
.google-dock-enabled .modal-dialog .button:default,
.google-dock-enabled .modal-dialog .modal-dialog-linked-button:focus,
.google-dock-enabled .end-session-dialog .modal-dialog-linked-button:last-child:hover {
    background-color: ${hex};
    color: ${inkHex};
}

.google-dock-enabled .modal-dialog StEntry:focus,
.google-dock-enabled .prompt-dialog-password-entry:focus {
    border-color: ${hex};
    caret-color: ${hex};
    selection-background-color: ${hex};
    selected-color: ${inkHex};
}

#panel.google-dock-transparent-panel .workspace-dot.active,
#panel.google-dock-transparent-panel .workspace-dot:checked {
    background-color: ${hex};
}

/* Lock Screen accents */
.google-dock-enabled .unlock-dialog-clock-date,
.google-dock-lock-dialog .unlock-dialog-clock-date,
.google-dock-enabled .unlock-dialog .login-dialog-message-warning,
.google-dock-enabled .unlock-dialog .login-dialog-message-hint,
.google-dock-lock-dialog .login-dialog-message-warning,
.google-dock-lock-dialog .login-dialog-message-hint {
    color: ${hex};
}

.google-dock-enabled .unlock-dialog .user-icon,
.google-dock-lock-dialog .user-icon {
    border-color: ${soft55};
}

.google-dock-enabled .unlock-dialog .login-dialog-prompt-entry,
.google-dock-lock-dialog .login-dialog-prompt-entry {
    caret-color: ${hex};
    selected-color: ${inkHex};
    selection-background-color: ${hex};
}

.google-dock-enabled .unlock-dialog .login-dialog-prompt-entry:focus,
.google-dock-lock-dialog .login-dialog-prompt-entry:focus {
    border-color: ${hex};
}

.google-dock-enabled .unlock-dialog .login-dialog-button:hover,
.google-dock-enabled .unlock-dialog .login-dialog-button:focus,
.google-dock-enabled .unlock-dialog .switch-user-button:hover,
.google-dock-enabled .unlock-dialog .switch-user-button:focus,
.google-dock-lock-dialog .login-dialog-button:hover,
.google-dock-lock-dialog .login-dialog-button:focus,
.google-dock-lock-dialog .switch-user-button:hover,
.google-dock-lock-dialog .switch-user-button:focus {
    background-color: ${hex};
    color: ${inkHex};
}

/* Apps Panel, System Monitor, File Search, Task Manager, Clipboard, Window Previews */
.google-dock-search-entry:focus,
.google-dock-filesearch-entry:focus,
.google-dock-taskmgr-search:focus,
.google-dock-clipboard-search:focus {
    border-color: ${hex};
    caret-color: ${hex};
    selection-background-color: ${hex};
    selected-color: ${inkHex};
}

.google-dock-sysmon-card-icon,
.google-dock-filesearch-row-icon,
.google-dock-filesearch-calc-value,
.google-dock-taskmgr-section,
.google-dock-taskmgr-row-icon,
.google-dock-clipboard-pin-btn.pinned,
.google-dock-apps-url-icon,
.google-dock-apps-url-subtitle,
.google-dock-osk-key.latched {
    color: ${hex};
}

.google-dock-filesearch-row.selected,
.google-dock-clipboard-row.selected,
.google-dock-winpreview-card.focused {
    border-color: ${soft28};
}

.google-dock-filesearch-calc-card,
.google-dock-apps-url-card {
    background-color: ${soft14};
    border-color: ${soft28};
}

.google-dock-apps-url-card:hover,
.google-dock-apps-url-card:focus {
    background-color: ${soft24};
    border-color: ${soft55};
}

.google-dock-filesearch-calc-copy:hover,
.google-dock-filesearch-reveal-btn:hover,
.google-dock-taskmgr-tab.active,
.google-dock-clipboard-copy-badge,
.google-dock-apps-url-hint,
.google-dock-osk-key.enter-key,
.google-dock-osk-key.locked {
    background-color: ${hex};
    color: ${inkHex};
}

.google-dock-osk-key.enter-key:hover,
.google-dock-osk-key.enter-key.pressed {
    background-color: ${hoverHex};
    color: ${inkHex};
}

.google-dock-osk-key.latched {
    background-color: ${soft24};
    border-color: ${soft55};
}

.google-dock-filesearch-scroll StScrollBar StButton#vhandle,
.google-dock-taskmgr-scroll StScrollBar StButton#vhandle,
.google-dock-clipboard-scroll StScrollBar StButton#vhandle {
    background-color: ${soft30};
}

.google-dock-filesearch-scroll StScrollBar StButton#vhandle:hover,
.google-dock-filesearch-scroll StScrollBar StButton#vhandle:active,
.google-dock-taskmgr-scroll StScrollBar StButton#vhandle:hover,
.google-dock-taskmgr-scroll StScrollBar StButton#vhandle:active,
.google-dock-clipboard-scroll StScrollBar StButton#vhandle:hover,
.google-dock-clipboard-scroll StScrollBar StButton#vhandle:active {
    background-color: ${soft65};
}
`;
}

export class AccentThemeManager {
    constructor({ settings, onPaletteChanged }) {
        this._settings = settings;
        this._onPaletteChanged = onPaletteChanged;

        this._bgSettings = null;
        this._ifaceSettings = null;
        this._signalIds = [];
        this._loadedCssFile = null;
        this._palette = ACCENT_PRESETS.lavender;
    }

    get palette() {
        return this._palette;
    }

    _getCssCachePath() {
        return GLib.build_filenamev([
            GLib.get_user_cache_dir(),
            'google-dock-theme',
            'dynamic-accent.css',
        ]);
    }

    enable() {
        try {
            this._bgSettings = new Gio.Settings({
                schema_id: 'org.gnome.desktop.background',
            });
            this._signalIds.push({
                obj: this._bgSettings,
                id: this._bgSettings.connect('changed::picture-uri', () => this.refresh()),
            });
            this._signalIds.push({
                obj: this._bgSettings,
                id: this._bgSettings.connect('changed::picture-uri-dark', () => this.refresh()),
            });
        } catch {
            this._bgSettings = null;
        }

        try {
            this._ifaceSettings = new Gio.Settings({
                schema_id: 'org.gnome.desktop.interface',
            });
            this._signalIds.push({
                obj: this._ifaceSettings,
                id: this._ifaceSettings.connect('changed::color-scheme', () => this.refresh()),
            });
        } catch {
            this._ifaceSettings = null;
        }

        this.refresh();
    }

    _computePalette() {
        const mode = this._settings?.get_string('accent-mode') || 'auto';
        if (mode !== 'auto' && ACCENT_PRESETS[mode])
            return ACCENT_PRESETS[mode];

        if (this._bgSettings) {
            const preferDark =
                this._ifaceSettings?.get_string('color-scheme') === 'prefer-dark';
            const primaryKey = preferDark ? 'picture-uri-dark' : 'picture-uri';
            const fallbackKey = preferDark ? 'picture-uri' : 'picture-uri-dark';

            const uris = [
                this._bgSettings.get_string(primaryKey),
                this._bgSettings.get_string(fallbackKey),
            ];

            for (const uri of uris) {
                const path = resolveWallpaperPath(uri);
                const extracted = extractPaletteFromWallpaper(path);
                if (extracted)
                    return extracted;
            }
        }

        return ACCENT_PRESETS.lavender;
    }

    _applyDynamicStylesheet(palette) {
        const themeContext = St.ThemeContext.get_for_stage(global.stage);
        const theme = themeContext?.get_theme?.();
        if (!theme)
            return;

        if (this._loadedCssFile) {
            try {
                theme.unload_stylesheet(this._loadedCssFile);
            } catch {
                // Ignore if theme already reloaded
            }
            this._loadedCssFile = null;
        }

        try {
            const cssPath = this._getCssCachePath();
            GLib.mkdir_with_parents(GLib.path_get_dirname(cssPath), 0o755);
            const file = Gio.File.new_for_path(cssPath);
            const bytes = new TextEncoder().encode(buildDynamicAccentCss(palette));
            file.replace_contents(bytes, null, false, Gio.FileCreateFlags.NONE, null);
            theme.load_stylesheet(file);
            this._loadedCssFile = file;
        } catch (e) {
            console.error(`[GoogleDockTheme] Failed to load dynamic accent stylesheet: ${e.message}`);
        }
    }

    refresh() {
        this._palette = this._computePalette();
        this._applyDynamicStylesheet(this._palette);
        this._onPaletteChanged?.(this._palette);
    }

    disable() {
        for (const { obj, id } of this._signalIds) {
            try {
                obj.disconnect(id);
            } catch {
                // Already disconnected
            }
        }
        this._signalIds = [];

        if (this._loadedCssFile) {
            try {
                const theme = St.ThemeContext.get_for_stage(global.stage)?.get_theme?.();
                theme?.unload_stylesheet(this._loadedCssFile);
            } catch {
                // Ignore during shutdown
            }
            this._loadedCssFile = null;
        }

        this._bgSettings = null;
        this._ifaceSettings = null;
        this._settings = null;
        this._onPaletteChanged = null;
    }
}
