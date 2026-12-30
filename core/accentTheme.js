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

export const LIGHT_ACCENT_PRESETS = {
    lavender: { hex: '#5b63d3', hoverHex: '#4b53c4', activeHex: '#3e46b4', inkHex: '#ffffff' },
    blue: { hex: '#1a73e8', hoverHex: '#155fc2', activeHex: '#1250a6', inkHex: '#ffffff' },
    sage: { hex: '#2e7d4f', hoverHex: '#246840', activeHex: '#1c5634', inkHex: '#ffffff' },
    peach: { hex: '#c86428', hoverHex: '#b0541e', activeHex: '#984616', inkHex: '#ffffff' },
    rose: { hex: '#c2396e', hoverHex: '#aa2e5e', activeHex: '#942550', inkHex: '#ffffff' },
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

function paletteFromHue(hue, sat = 0.72, isLight = false) {
    if (isLight) {
        const s = clamp(sat, 0.45, 0.72);
        const [r, g, b] = hslToRgb(hue, s, 0.45);
        const [hr, hg, hb] = hslToRgb(hue, s, 0.39);
        const [ar, ag, ab] = hslToRgb(hue, s, 0.33);
        return {
            hex: rgbToHex(r, g, b),
            hoverHex: rgbToHex(hr, hg, hb),
            activeHex: rgbToHex(ar, ag, ab),
            inkHex: '#ffffff',
        };
    }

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

function extractPaletteFromWallpaper(filePath, isLight = false) {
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

    return paletteFromHue(avgHue, Math.max(0.55, avgSat * 0.92), isLight);
}

function buildDynamicAccentCss(palette) {
    const { hex, hoverHex, activeHex, inkHex } = palette;
    const isLight = inkHex === '#ffffff';
    const dangerHex = isLight ? '#d93025' : '#f28b82';
    const dangerInk = isLight ? '#ffffff' : '#181822';
    const dangerSoft55 = isLight ? 'rgba(217, 48, 37, 0.55)' : 'rgba(242, 139, 130, 0.55)';
    const [r, g, b] = hexToRgb(hex);
    const soft14 = `rgba(${r}, ${g}, ${b}, 0.14)`;
    const soft24 = `rgba(${r}, ${g}, ${b}, 0.24)`;
    const soft28 = `rgba(${r}, ${g}, ${b}, 0.28)`;
    const soft30 = `rgba(${r}, ${g}, ${b}, 0.30)`;
    const soft55 = `rgba(${r}, ${g}, ${b}, 0.55)`;
    const soft65 = `rgba(${r}, ${g}, ${b}, 0.65)`;

    return `/* Managed dynamically by SlateOS Material You Accent Engine */

/* Quick Settings sliders, active toggles & submenus */
.slateos-quick-settings .quick-slider .slider {
    color: ${hoverHex};
    -barlevel-active-background-color: ${hex};
}

.slateos-quick-settings .quick-toggle:checked,
.slateos-quick-settings .quick-toggle-has-menu .quick-toggle:checked,
.slateos-quick-settings .quick-menu-toggle .quick-toggle:checked,
.slateos-quick-settings .quick-toggle-has-menu .quick-toggle-menu-button:checked,
.slateos-quick-settings .quick-menu-toggle .quick-toggle-arrow:checked,
.slateos-quick-settings .quick-toggle-has-menu:checked .quick-toggle-menu-button,
.slateos-quick-settings .quick-menu-toggle:checked .quick-toggle-arrow {
    background-color: ${hex};
    color: ${inkHex};
}

.slateos-quick-settings .quick-toggle:checked:hover,
.slateos-quick-settings .quick-toggle:checked:focus,
.slateos-quick-settings .quick-toggle-has-menu .quick-toggle:checked:hover,
.slateos-quick-settings .quick-toggle-has-menu .quick-toggle:checked:focus,
.slateos-quick-settings .quick-menu-toggle .quick-toggle:checked:hover,
.slateos-quick-settings .quick-menu-toggle .quick-toggle:checked:focus,
.slateos-quick-settings .quick-toggle-has-menu .quick-toggle-menu-button:checked:hover,
.slateos-quick-settings .quick-toggle-has-menu .quick-toggle-menu-button:checked:focus,
.slateos-quick-settings .quick-menu-toggle .quick-toggle-arrow:checked:hover,
.slateos-quick-settings .quick-menu-toggle .quick-toggle-arrow:checked:focus {
    background-color: ${hoverHex};
    color: ${inkHex};
}

.slateos-quick-settings .quick-toggle:checked:active,
.slateos-quick-settings .quick-toggle-has-menu .quick-toggle:checked:active,
.slateos-quick-settings .quick-menu-toggle .quick-toggle:checked:active {
    background-color: ${activeHex};
    color: ${inkHex};
}

.slateos-quick-settings .quick-toggle-menu .quick-toggle-menu-header .icon,
.slateos-qs-root .quick-toggle-menu .quick-toggle-menu-header .icon,
.slateos-enabled .quick-toggle-menu .quick-toggle-menu-header .icon,
.slateos-enabled .quick-toggle-menu .header .icon,
.slateos-enabled .quick-toggle-menu .header .icon.active,
.slateos-quick-settings .quick-toggle-menu .popup-menu-item:checked,
.slateos-quick-settings .quick-toggle-menu .popup-menu-item:checked .popup-menu-icon,
.slateos-qs-root .quick-toggle-menu .popup-menu-item:checked,
.slateos-qs-root .quick-toggle-menu .popup-menu-item:checked .popup-menu-icon,
.slateos-enabled .quick-toggle-menu .popup-menu-item:checked,
.slateos-enabled .quick-toggle-menu .popup-menu-item:checked .popup-menu-icon,
.slateos-enabled .quick-toggle-menu .popup-menu-item:checked StIcon,
.slateos-enabled .quick-toggle-menu .popup-menu-item:checked StLabel {
    color: ${hex};
}

/* Date/Time calendar today highlight, event dots & toggles */
.slateos-date-menu .calendar-today,
.slateos-date-menu .calendar-today:hover,
.slateos-date-menu .calendar-today:focus,
.slateos-date-menu .calendar-today:selected,
.slateos-date-menu .calendar-day-base:selected,
.slateos-date-menu .toggle-switch:checked,
.slateos-date-menu .datemenu-today-button:active {
    background-color: ${hex};
    color: ${inkHex};
}

.slateos-date-menu .calendar-day-with-events {
    color: ${hex};
}

.slateos-date-menu .calendar-today.calendar-day-with-events {
    color: ${inkHex};
}

/* Notifications & OSD */
.slateos-enabled .notification-banner .notification-button:hover,
.slateos-enabled .notification-banner .notification-button:focus,
.slateos-enabled .message .message-close-button:hover,
.slateos-enabled .osd-window .level {
    -barlevel-active-background-color: ${hex};
}

.slateos-enabled .notification-banner .notification-button:hover,
.slateos-enabled .notification-banner .notification-button:focus,
.slateos-enabled .message .message-close-button:hover {
    background-color: ${hex};
    color: ${inkHex};
}

.slateos-enabled .osd-window StIcon {
    color: ${hex};
}

/* Switchers, Modal Dialogs & Workspace Indicators */
.slateos-enabled .switcher-list .item-box:selected,
.slateos-enabled .switcher-list .item-box:focus,
.slateos-enabled .ws-switcher-active-up,
.slateos-enabled .ws-switcher-active-down,
.slateos-enabled .ws-switcher-active-left,
.slateos-enabled .ws-switcher-active-right {
    border-color: ${hex};
    background-color: ${soft24};
}

.slateos-enabled .modal-dialog .modal-dialog-linked-button:default,
.slateos-enabled .modal-dialog .button:default,
.slateos-enabled .modal-dialog .modal-dialog-linked-button:focus,
.slateos-enabled .end-session-dialog .modal-dialog-linked-button:last-child:hover {
    background-color: ${hex};
    color: ${inkHex};
}

.slateos-enabled .modal-dialog StEntry:focus,
.slateos-enabled .prompt-dialog-password-entry:focus {
    border-color: ${hex};
    caret-color: ${hex};
    selection-background-color: ${hex};
    selected-color: ${inkHex};
}

#panel.slateos-transparent-panel .workspace-dot.active,
#panel.slateos-transparent-panel .workspace-dot:checked {
    background-color: ${hex};
}

/* Lock Screen accents */
.slateos-enabled .unlock-dialog-clock-date,
.slateos-lock-dialog .unlock-dialog-clock-date,
.slateos-enabled .unlock-dialog .login-dialog-message-warning,
.slateos-enabled .unlock-dialog .login-dialog-message-hint,
.slateos-lock-dialog .login-dialog-message-warning,
.slateos-lock-dialog .login-dialog-message-hint {
    color: ${hex};
}

.slateos-enabled .unlock-dialog .user-icon,
.slateos-lock-dialog .user-icon {
    border-color: ${soft55};
}

.slateos-enabled .unlock-dialog .login-dialog-prompt-entry,
.slateos-lock-dialog .login-dialog-prompt-entry {
    caret-color: ${hex};
    selected-color: ${inkHex};
    selection-background-color: ${hex};
}

.slateos-enabled .unlock-dialog .login-dialog-prompt-entry:focus,
.slateos-lock-dialog .login-dialog-prompt-entry:focus {
    border-color: ${hex};
}

.slateos-enabled .unlock-dialog .login-dialog-button:hover,
.slateos-enabled .unlock-dialog .login-dialog-button:focus,
.slateos-enabled .unlock-dialog .switch-user-button:hover,
.slateos-enabled .unlock-dialog .switch-user-button:focus,
.slateos-lock-dialog .login-dialog-button:hover,
.slateos-lock-dialog .login-dialog-button:focus,
.slateos-lock-dialog .switch-user-button:hover,
.slateos-lock-dialog .switch-user-button:focus {
    background-color: ${hex};
    color: ${inkHex};
}

/* Apps Panel, System Monitor, File Search, Task Manager, Clipboard, Wireless Phone, Window Previews */
.slateos-search-entry:focus,
.slateos-filesearch-entry:focus,
.slateos-taskmgr-search:focus,
.slateos-clipboard-search:focus,
.slateos-wireless-entry:focus,
.slateos-shortcuts-search:focus {
    border-color: ${hex};
    caret-color: ${hex};
    selection-background-color: ${hex};
    selected-color: ${inkHex};
}

.slateos-sysmon-card-icon,
.slateos-filesearch-row-icon,
.slateos-filesearch-calc-value,
.slateos-taskmgr-section,
.slateos-shortcuts-section,
.slateos-apps-section-label,
.slateos-taskmgr-row-icon,
.slateos-clipboard-pin-btn.pinned,
.slateos-apps-url-icon,
.slateos-apps-url-subtitle,
.slateos-wireless-section-label,
.slateos-wireless-device-icon,
.slateos-wireless-chip,
.slateos-welcome-link.primary,
.slateos-powermenu-icon,
.slateos-quickshare-badge-icon,
.slateos-quickshare-device-icon,
.slateos-osk-key.latched {
    color: ${hex};
}

.slateos-quickshare-device-card:hover,
.slateos-quickshare-device-card.drag-hover {
    background-color: ${soft14};
    border-color: ${hex};
}

.slateos-quickshare-pin,
.slateos-quickshare-bar-fill,
.slateos-quickshare-primary-btn,
.slateos-quickshare-device-card.drag-hover .slateos-quickshare-device-badge {
    background-color: ${hex};
    color: ${inkHex};
}

.slateos-quickshare-primary-btn:hover {
    background-color: ${hoverHex};
    color: ${inkHex};
}

.slateos-quickshare-device-card.drag-hover .slateos-quickshare-device-icon {
    color: ${inkHex};
}

.slateos-powermenu-icon.danger {
    color: ${dangerHex};
}

.slateos-powermenu-card:hover,
.slateos-powermenu-card.selected {
    border-color: ${soft55};
}

.slateos-powermenu-card.danger:hover,
.slateos-powermenu-card.danger.selected {
    border-color: ${dangerSoft55};
}

.slateos-powermenu-card:hover .slateos-powermenu-icon-badge,
.slateos-powermenu-card.selected .slateos-powermenu-icon-badge {
    background-color: ${hex};
}

.slateos-powermenu-card:hover .slateos-powermenu-icon,
.slateos-powermenu-card.selected .slateos-powermenu-icon {
    color: ${inkHex};
}

.slateos-powermenu-card.danger:hover .slateos-powermenu-icon-badge.danger,
.slateos-powermenu-card.danger.selected .slateos-powermenu-icon-badge.danger {
    background-color: ${dangerHex};
}

.slateos-powermenu-card.danger:hover .slateos-powermenu-icon.danger,
.slateos-powermenu-card.danger.selected .slateos-powermenu-icon.danger {
    color: ${dangerInk};
}

.slateos-welcome-link.primary:hover,
.slateos-welcome-link.primary:focus {
    background-color: ${soft14};
    color: ${hoverHex};
}

#dash.slateos .dash-item-container .slateos-phone-circle.wireless {
    box-shadow: inset 0 0 0 1.5px ${soft55};
}

.slateos-filesearch-row.selected,
.slateos-clipboard-row.selected,
.slateos-winpreview-card.focused {
    border-color: ${soft28};
}

.slateos-filesearch-calc-card,
.slateos-apps-url-card,
.slateos-wireless-chip {
    background-color: ${soft14};
    border-color: ${soft28};
}

.slateos-apps-url-card:hover,
.slateos-apps-url-card:focus,
.slateos-wireless-chip:hover,
.slateos-wireless-chip:focus {
    background-color: ${soft24};
    border-color: ${soft55};
}

.slateos-filesearch-calc-copy:hover,
.slateos-filesearch-reveal-btn:hover,
.slateos-taskmgr-tab.active,
.slateos-shortcuts-tab.active,
.slateos-clipboard-copy-badge,
.slateos-apps-url-hint,
.slateos-wireless-tab.active,
.slateos-wireless-primary-btn,
.slateos-wireless-mirror-btn,
.slateos-osk-key.enter-key,
.slateos-osk-key.locked,
.slateos-snap-zone:hover,
.slateos-snap-zone.active {
    background-color: ${hex};
    color: ${inkHex};
}

.slateos-wireless-primary-btn:hover,
.slateos-wireless-primary-btn:focus,
.slateos-wireless-mirror-btn:hover,
.slateos-wireless-mirror-btn:focus,
.slateos-osk-key.enter-key:hover,
.slateos-osk-key.enter-key.pressed {
    background-color: ${hoverHex};
    color: ${inkHex};
}

.slateos-osk-key.latched {
    background-color: ${soft24};
    border-color: ${soft55};
}

.slateos-filesearch-scroll StScrollBar StButton#vhandle,
.slateos-taskmgr-scroll StScrollBar StButton#vhandle,
.slateos-clipboard-scroll StScrollBar StButton#vhandle,
.slateos-shortcuts-scroll StScrollBar StButton#vhandle {
    background-color: ${soft30};
}

.slateos-filesearch-scroll StScrollBar StButton#vhandle:hover,
.slateos-filesearch-scroll StScrollBar StButton#vhandle:active,
.slateos-taskmgr-scroll StScrollBar StButton#vhandle:hover,
.slateos-taskmgr-scroll StScrollBar StButton#vhandle:active,
.slateos-clipboard-scroll StScrollBar StButton#vhandle:hover,
.slateos-clipboard-scroll StScrollBar StButton#vhandle:active,
.slateos-shortcuts-scroll StScrollBar StButton#vhandle:hover,
.slateos-shortcuts-scroll StScrollBar StButton#vhandle:active {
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
            'slateos',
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
        const isLight = this._settings?.get_string('theme-mode') === 'light';
        const presets = isLight ? LIGHT_ACCENT_PRESETS : ACCENT_PRESETS;
        const mode = this._settings?.get_string('accent-mode') || 'auto';
        if (mode !== 'auto' && presets[mode])
            return presets[mode];

        if (this._bgSettings) {
            const preferDark = !isLight;
            const primaryKey = preferDark ? 'picture-uri-dark' : 'picture-uri';
            const fallbackKey = preferDark ? 'picture-uri' : 'picture-uri-dark';

            const uris = [
                this._bgSettings.get_string(primaryKey),
                this._bgSettings.get_string(fallbackKey),
            ];

            for (const uri of uris) {
                const path = resolveWallpaperPath(uri);
                const extracted = extractPaletteFromWallpaper(path, isLight);
                if (extracted)
                    return extracted;
            }
        }

        return presets.lavender;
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
            console.error(`[SlateOS] Failed to load dynamic accent stylesheet: ${e.message}`);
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
