import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const COLOR_BLOCK_START = '/* BEGIN SLATEOS — managed automatically */';
const COLOR_BLOCK_END = '/* END SLATEOS */';

const FONT_BLOCK_START = '/* BEGIN SLATEOS-FONTS — managed automatically */';
const FONT_BLOCK_END = '/* END SLATEOS-FONTS */';

const FONTCONFIG_FILENAME = '99-slateos-fonts.conf';

const BUNDLED_FONTS = [
    'GoogleSans-400.ttf',
    'GoogleSans-500.ttf',
    'GoogleSans-600.ttf',
    'GoogleSans-700.ttf',
    'GoogleSans-400-Italic.ttf',
    'GoogleSans-500-Italic.ttf',
    'GoogleSans-600-Italic.ttf',
    'GoogleSans-700-Italic.ttf',
    'GoogleSansCode-400.ttf',
    'GoogleSansCode-500.ttf',
    'GoogleSansCode-600.ttf',
    'GoogleSansCode-700.ttf',
    'GoogleSansCode-400-Italic.ttf',
    'GoogleSansCode-500-Italic.ttf',
    'GoogleSansCode-700-Italic.ttf',
];

const FONTCONFIG_XML = `<?xml version="1.0"?>
<!DOCTYPE fontconfig SYSTEM "urn:fontconfig:fonts.dtd">
<!-- Managed automatically by SlateOS GNOME Shell extension -->
<fontconfig>
  <alias>
    <family>sans-serif</family>
    <prefer><family>Google Sans</family></prefer>
  </alias>
  <alias>
    <family>system-ui</family>
    <prefer><family>Google Sans</family></prefer>
  </alias>
  <alias>
    <family>ui-sans-serif</family>
    <prefer><family>Google Sans</family></prefer>
  </alias>
  <alias>
    <family>monospace</family>
    <prefer><family>Google Sans Code</family></prefer>
  </alias>
  <alias>
    <family>ui-monospace</family>
    <prefer><family>Google Sans Code</family></prefer>
  </alias>

  <!-- Prepend Google Sans ahead of standard Linux UI sans families while preserving emoji/CJK fallback -->
  <match target="pattern">
    <test name="family" qual="any">
      <string>Adwaita Sans</string>
      <string>Cantarell</string>
      <string>Inter</string>
      <string>DejaVu Sans</string>
      <string>Liberation Sans</string>
      <string>Noto Sans</string>
      <string>Ubuntu</string>
      <string>Roboto</string>
      <string>Sans</string>
    </test>
    <edit name="family" mode="prepend" binding="strong">
      <string>Google Sans</string>
    </edit>
  </match>

  <!-- Prepend Google Sans Code ahead of standard monospace families -->
  <match target="pattern">
    <test name="family" qual="any">
      <string>Adwaita Mono</string>
      <string>Source Code Pro</string>
      <string>DejaVu Sans Mono</string>
      <string>Liberation Mono</string>
      <string>Noto Sans Mono</string>
      <string>Ubuntu Mono</string>
      <string>JetBrains Mono</string>
      <string>Monospace</string>
    </test>
    <edit name="family" mode="prepend" binding="strong">
      <string>Google Sans Code</string>
    </edit>
  </match>
</fontconfig>
`;

const GTK4_FONT_CSS = `${FONT_BLOCK_START}
window,
popover,
dialog,
tooltip,
.background {
    font-family: 'Google Sans', sans-serif;
}

.monospace,
monospace,
textview.monospace,
vte-terminal,
terminal-screen {
    font-family: 'Google Sans Code', monospace;
}
${FONT_BLOCK_END}`;

const GTK3_FONT_CSS = `${FONT_BLOCK_START}
window,
dialog,
popover,
menu,
.menu,
tooltip,
.background {
    font-family: 'Google Sans', sans-serif;
}

.monospace,
textview.monospace,
vte-terminal,
terminal-screen {
    font-family: 'Google Sans Code', monospace;
}
${FONT_BLOCK_END}`;

function buildGtk4ThemeCss(palette, isLight = false) {
    const accent = palette?.hex || (isLight ? '#5b63d3' : '#c8cdfa');
    const ink = palette?.inkHex || (isLight ? '#ffffff' : '#181822');

    const c = isLight ? {
        winBg: '#f7f7f7',
        winFg: '#1a1a1e',
        viewBg: '#ffffff',
        viewFg: '#1a1a1e',
        hbBg: '#f0f0f2',
        hbFg: '#1a1a1e',
        hbBorder: 'rgba(0, 0, 0, 0.08)',
        hbShade: 'rgba(0, 0, 0, 0.08)',
        sbBg: '#efefef',
        sbFg: '#1a1a1e',
        sbShade: 'rgba(0, 0, 0, 0.07)',
        sbBorder: 'rgba(0, 0, 0, 0.07)',
        sb2Bg: '#e9eaee',
        cardBg: '#ffffff',
        cardShade: 'rgba(0, 0, 0, 0.08)',
        thumbBg: '#efefef',
        shade: 'rgba(0, 0, 0, 0.10)',
    } : {
        winBg: '#1a1a1a',
        winFg: '#f2f2f2',
        viewBg: '#161616',
        viewFg: '#f2f2f2',
        hbBg: '#141414',
        hbFg: '#f2f2f2',
        hbBorder: 'rgba(255, 255, 255, 0.07)',
        hbShade: 'rgba(0, 0, 0, 0.45)',
        sbBg: '#131313',
        sbFg: '#f2f2f2',
        sbShade: 'rgba(0, 0, 0, 0.40)',
        sbBorder: 'rgba(255, 255, 255, 0.06)',
        sb2Bg: '#111111',
        cardBg: 'rgba(255, 255, 255, 0.05)',
        cardShade: 'rgba(0, 0, 0, 0.45)',
        thumbBg: '#141414',
        shade: 'rgba(0, 0, 0, 0.45)',
    };

    return `${COLOR_BLOCK_START}
/* Legacy Libadwaita <= 1.5 & GTK4 named colors */
@define-color window_bg_color ${c.winBg};
@define-color window_fg_color ${c.winFg};
@define-color view_bg_color ${c.viewBg};
@define-color view_fg_color ${c.viewFg};
@define-color headerbar_bg_color ${c.hbBg};
@define-color headerbar_fg_color ${c.hbFg};
@define-color headerbar_border_color ${c.hbBorder};
@define-color headerbar_backdrop_color ${c.hbBg};
@define-color headerbar_shade_color ${c.hbShade};
@define-color sidebar_bg_color ${c.sbBg};
@define-color sidebar_fg_color ${c.sbFg};
@define-color sidebar_backdrop_color ${c.sbBg};
@define-color sidebar_shade_color ${c.sbShade};
@define-color sidebar_border_color ${c.sbBorder};
@define-color secondary_sidebar_bg_color ${c.sb2Bg};
@define-color secondary_sidebar_fg_color ${c.sbFg};
@define-color secondary_sidebar_backdrop_color ${c.sb2Bg};
@define-color secondary_sidebar_shade_color ${c.sbShade};
@define-color secondary_sidebar_border_color ${c.sbBorder};
@define-color card_bg_color ${c.cardBg};
@define-color card_fg_color ${c.winFg};
@define-color card_shade_color ${c.cardShade};
@define-color dialog_bg_color ${c.winBg};
@define-color dialog_fg_color ${c.winFg};
@define-color popover_bg_color ${c.winBg};
@define-color popover_fg_color ${c.winFg};
@define-color popover_shade_color ${c.shade};
@define-color thumbnail_bg_color ${c.thumbBg};
@define-color thumbnail_fg_color ${c.winFg};
@define-color shade_color ${c.shade};
@define-color accent_bg_color ${accent};
@define-color accent_fg_color ${ink};
@define-color accent_color ${accent};

/* Libadwaita 1.6+ CSS custom properties (scoped to window/popover/dialog to win cascade) */
window,
popover,
dialog,
.background {
    --window-bg-color: ${c.winBg};
    --window-fg-color: ${c.winFg};
    --view-bg-color: ${c.viewBg};
    --view-fg-color: ${c.viewFg};
    --headerbar-bg-color: ${c.hbBg};
    --headerbar-fg-color: ${c.hbFg};
    --headerbar-border-color: ${c.hbBorder};
    --headerbar-backdrop-color: ${c.hbBg};
    --headerbar-shade-color: ${c.hbShade};
    --sidebar-bg-color: ${c.sbBg};
    --sidebar-fg-color: ${c.sbFg};
    --sidebar-backdrop-color: ${c.sbBg};
    --sidebar-shade-color: ${c.sbShade};
    --sidebar-border-color: ${c.sbBorder};
    --secondary-sidebar-bg-color: ${c.sb2Bg};
    --secondary-sidebar-fg-color: ${c.sbFg};
    --secondary-sidebar-backdrop-color: ${c.sb2Bg};
    --secondary-sidebar-shade-color: ${c.sbShade};
    --secondary-sidebar-border-color: ${c.sbBorder};
    --card-bg-color: ${c.cardBg};
    --card-fg-color: ${c.winFg};
    --card-shade-color: ${c.cardShade};
    --dialog-bg-color: ${c.winBg};
    --dialog-fg-color: ${c.winFg};
    --popover-bg-color: ${c.winBg};
    --popover-fg-color: ${c.winFg};
    --popover-shade-color: ${c.shade};
    --thumbnail-bg-color: ${c.thumbBg};
    --thumbnail-fg-color: ${c.winFg};
    --shade-color: ${c.shade};
    --accent-bg-color: ${accent};
    --accent-fg-color: ${ink};
    --accent-color: ${accent};
}
${COLOR_BLOCK_END}`;
}

function buildGtk3ThemeCss(palette, isLight = false) {
    const accent = palette?.hex || (isLight ? '#5b63d3' : '#c8cdfa');
    const ink = palette?.inkHex || (isLight ? '#ffffff' : '#181822');

    const c = isLight ? {
        bg: '#f7f7f7',
        fg: '#1a1a1e',
        base: '#ffffff',
        unfocusedFg: '#5a5d6c',
        hbBg: '#f0f0f2',
        sbBg: '#efefef',
        sbFg: '#2c2f3a',
        sbHover: '#e4e5ec',
        border: 'rgba(0, 0, 0, 0.09)',
        borderSoft: 'rgba(0, 0, 0, 0.07)',
        btnBg: '#ebebef',
        btnHover: '#dfe0e7',
        btnHoverFg: '#111116',
        btnBorder: 'rgba(0, 0, 0, 0.10)',
        entryBg: '#ffffff',
        entryBorder: 'rgba(0, 0, 0, 0.14)',
        headerMuted: '#5a5d6c',
    } : {
        bg: '#1a1a1a',
        fg: '#f2f2f2',
        base: '#161616',
        unfocusedFg: '#c0c0c0',
        hbBg: '#141414',
        sbBg: '#131313',
        sbFg: '#e6e8f0',
        sbHover: '#22232a',
        border: 'rgba(255, 255, 255, 0.08)',
        borderSoft: 'rgba(255, 255, 255, 0.07)',
        btnBg: '#25252b',
        btnHover: '#30313c',
        btnHoverFg: '#ffffff',
        btnBorder: 'rgba(255, 255, 255, 0.10)',
        entryBg: '#222228',
        entryBorder: 'rgba(255, 255, 255, 0.12)',
        headerMuted: '#a8abb8',
    };

    return `${COLOR_BLOCK_START}
@define-color theme_bg_color ${c.bg};
@define-color theme_fg_color ${c.fg};
@define-color theme_base_color ${c.base};
@define-color theme_text_color ${c.fg};
@define-color theme_unfocused_bg_color ${c.bg};
@define-color theme_unfocused_base_color ${c.base};
@define-color theme_unfocused_fg_color ${c.unfocusedFg};
@define-color theme_selected_bg_color ${accent};
@define-color theme_selected_fg_color ${ink};
@define-color headerbar_bg_color ${c.hbBg};
@define-color headerbar_fg_color ${c.fg};
@define-color sidebar_bg_color ${c.sbBg};
@define-color popover_bg_color ${c.bg};
@define-color borders ${c.border};

window.background,
dialog.background,
messagedialog.background,
filechooser,
filechooser .dialog-vbox,
actionbar,
actionbar > revealer > box,
toolbar {
    background-color: ${c.bg};
    background-image: none;
    color: ${c.fg};
}

headerbar,
.titlebar {
    background-color: ${c.hbBg};
    background-image: none;
    color: ${c.fg};
    border-bottom-color: ${c.borderSoft};
}

placessidebar,
placessidebar viewport,
placessidebar list,
.sidebar,
stacksidebar {
    background-color: ${c.sbBg};
    color: ${c.sbFg};
}

placessidebar row,
placessidebar row label,
placessidebar row image {
    color: ${c.sbFg};
}

placessidebar row:hover {
    background-color: ${c.sbHover};
}

placessidebar row:selected,
placessidebar row:selected label,
placessidebar row:selected image {
    background-color: ${accent};
    color: ${ink};
}

.view,
treeview.view,
iconview.view,
textview text,
scrolledwindow,
list {
    background-color: ${c.base};
    color: ${c.fg};
}

treeview.view header button {
    background-color: ${c.bg};
    background-image: none;
    color: ${c.headerMuted};
    border-color: ${c.borderSoft};
}

.view:selected,
.view:selected:focus,
treeview.view:selected,
treeview.view:selected:focus,
iconview:selected,
row:selected {
    background-color: ${accent};
    color: ${ink};
}

filechooser .path-bar,
.path-bar {
    background-color: ${c.bg};
}

button,
.path-bar button,
combobox button {
    background-color: ${c.btnBg};
    background-image: none;
    color: ${c.fg};
    border-color: ${c.btnBorder};
    box-shadow: none;
    text-shadow: none;
}

button:hover,
.path-bar button:hover,
combobox button:hover {
    background-color: ${c.btnHover};
    color: ${c.btnHoverFg};
}

button:checked,
.path-bar button:checked,
button.suggested-action {
    background-color: ${accent};
    background-image: none;
    color: ${ink};
    border-color: transparent;
}

button.suggested-action label {
    color: ${ink};
}

entry {
    background-color: ${c.entryBg};
    background-image: none;
    color: ${c.fg};
    border-color: ${c.entryBorder};
    caret-color: ${accent};
}

entry:focus {
    border-color: ${accent};
}

popover.background,
menu,
.menu {
    background-color: ${c.bg};
    color: ${c.fg};
    border-color: ${c.border};
}

menu menuitem:hover,
.menu menuitem:hover {
    background-color: ${accent};
    color: ${ink};
}
${COLOR_BLOCK_END}`;
}

function stripManagedBlock(text, startMarker, endMarker) {
    const startIdx = text.indexOf(startMarker);
    if (startIdx === -1)
        return text;

    const endIdx = text.indexOf(endMarker, startIdx);
    if (endIdx === -1)
        return text;

    const before = text.slice(0, startIdx).replace(/\s+$/, '');
    const after = text.slice(endIdx + endMarker.length).replace(/^\s+/, '');

    if (before && after)
        return `${before}\n\n${after}\n`;
    if (before)
        return `${before}\n`;
    if (after)
        return `${after}\n`;
    return '';
}

function extractFontSize(fontDesc, fallbackSize) {
    const match = (fontDesc ?? '').trim().match(/(\d+(?:\.\d+)?)\s*$/);
    if (!match)
        return fallbackSize;
    const size = parseFloat(match[1]);
    return Number.isFinite(size) && size >= 6 && size <= 36 ? match[1] : fallbackSize;
}

function isGoogleSansFont(fontDesc) {
    return /^Google Sans(?:\s|$)/i.test((fontDesc ?? '').trim());
}

export class SystemThemeManager {
    constructor(extensionPath) {
        this._extensionPath = extensionPath;
        this._applied = false;
        this._mode = 'dark';
        this._fontsInstalled = false;
        this._accentPalette = { hex: '#c8cdfa', inkHex: '#181822' };
        this._prevColorScheme = null;
        this._prevGtkTheme = null;
        this._prevFonts = null;
        this._interfaceSettings = null;
        this._wmSettings = null;
    }

    _getUserFontsDir() {
        return GLib.build_filenamev([GLib.get_user_data_dir(), 'fonts', 'SlateOS']);
    }

    _getFontconfigPath() {
        return GLib.build_filenamev([
            GLib.get_user_config_dir(),
            'fontconfig',
            'conf.d',
            FONTCONFIG_FILENAME,
        ]);
    }

    _getPrevFontsBackupPath() {
        return GLib.build_filenamev([
            GLib.get_user_cache_dir(),
            'slateos',
            'prev-fonts.json',
        ]);
    }

    _getInterfaceSettings() {
        if (!this._interfaceSettings) {
            this._interfaceSettings = new Gio.Settings({
                schema_id: 'org.gnome.desktop.interface',
            });
        }
        return this._interfaceSettings;
    }

    _getWmSettings() {
        if (!this._wmSettings) {
            this._wmSettings = new Gio.Settings({
                schema_id: 'org.gnome.desktop.wm.preferences',
            });
        }
        return this._wmSettings;
    }

    _runFcCache(targetDir = null) {
        try {
            const argv = targetDir ? ['fc-cache', '-f', targetDir] : ['fc-cache', '-f'];
            Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
        } catch {
            // Fontconfig still reads ~/.local/share/fonts & ~/.config/fontconfig
        }
    }

    _loadPrevFontsBackup() {
        const raw = this._readFileText(this._getPrevFontsBackupPath());
        if (!raw.trim())
            return {};
        try {
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' ? parsed : {};
        } catch {
            return {};
        }
    }

    _savePrevFontsBackup(backup) {
        const path = this._getPrevFontsBackupPath();
        if (!backup || Object.keys(backup).length === 0) {
            try {
                const file = Gio.File.new_for_path(path);
                if (file.query_exists(null))
                    file.delete(null);
            } catch {
                // Ignore cleanup failure
            }
            return;
        }
        this._writeFileText(path, `${JSON.stringify(backup, null, 2)}\n`);
    }

    _applySystemFonts() {
        const backup = this._loadPrevFontsBackup();
        let backupChanged = false;

        try {
            const iface = this._getInterfaceSettings();

            const uiFont = iface.get_string('font-name');
            if (!isGoogleSansFont(uiFont) && !backup.fontName) {
                backup.fontName = uiFont;
                backupChanged = true;
            }
            const uiSize = extractFontSize(backup.fontName ?? uiFont, '11');
            const targetUiFont = `Google Sans ${uiSize}`;
            if (uiFont !== targetUiFont)
                iface.set_string('font-name', targetUiFont);

            const docFont = iface.get_string('document-font-name');
            if (!isGoogleSansFont(docFont) && !backup.documentFontName) {
                backup.documentFontName = docFont;
                backupChanged = true;
            }
            const docSize = extractFontSize(backup.documentFontName ?? docFont, '11');
            const targetDocFont = `Google Sans ${docSize}`;
            if (docFont !== targetDocFont)
                iface.set_string('document-font-name', targetDocFont);

            const monoFont = iface.get_string('monospace-font-name');
            if (!isGoogleSansFont(monoFont) && !backup.monospaceFontName) {
                backup.monospaceFontName = monoFont;
                backupChanged = true;
            }
            const monoSize = extractFontSize(backup.monospaceFontName ?? monoFont, '10');
            const targetMonoFont = `Google Sans Code ${monoSize}`;
            if (monoFont !== targetMonoFont)
                iface.set_string('monospace-font-name', targetMonoFont);
        } catch (e) {
            console.error(`[SlateOS] Failed to set interface fonts: ${e.message}`);
        }

        try {
            const wm = this._getWmSettings();
            const titleFont = wm.get_string('titlebar-font');
            if (!isGoogleSansFont(titleFont) && !backup.titlebarFont) {
                backup.titlebarFont = titleFont;
                backupChanged = true;
            }
            const titleSize = extractFontSize(backup.titlebarFont ?? titleFont, '11');
            const targetTitleFont = `Google Sans Bold ${titleSize}`;
            if (titleFont !== targetTitleFont)
                wm.set_string('titlebar-font', targetTitleFont);
        } catch (e) {
            console.error(`[SlateOS] Failed to set titlebar font: ${e.message}`);
        }

        this._prevFonts = backup;
        if (backupChanged)
            this._savePrevFontsBackup(backup);
    }

    _restoreSystemFonts() {
        const backup = this._prevFonts ?? this._loadPrevFontsBackup();

        try {
            const iface = this._getInterfaceSettings();
            if (backup.fontName && isGoogleSansFont(iface.get_string('font-name')))
                iface.set_string('font-name', backup.fontName);
            if (backup.documentFontName && isGoogleSansFont(iface.get_string('document-font-name')))
                iface.set_string('document-font-name', backup.documentFontName);
            if (backup.monospaceFontName && isGoogleSansFont(iface.get_string('monospace-font-name')))
                iface.set_string('monospace-font-name', backup.monospaceFontName);
        } catch {
            // Ignore restore errors during shutdown
        }

        try {
            const wm = this._getWmSettings();
            if (backup.titlebarFont && isGoogleSansFont(wm.get_string('titlebar-font')))
                wm.set_string('titlebar-font', backup.titlebarFont);
        } catch {
            // Ignore restore errors during shutdown
        }

        this._prevFonts = null;
        this._savePrevFontsBackup(null);
    }

    installFonts() {
        if (this._fontsInstalled || !this._extensionPath)
            return;

        this._fontsInstalled = true;
        let cacheDirty = false;

        try {
            const destDir = this._getUserFontsDir();
            GLib.mkdir_with_parents(destDir, 0o755);

            for (const fontName of BUNDLED_FONTS) {
                const srcPath = GLib.build_filenamev([this._extensionPath, 'assets', 'fonts', fontName]);
                if (!GLib.file_test(srcPath, GLib.FileTest.IS_REGULAR))
                    continue;

                const srcFile = Gio.File.new_for_path(srcPath);
                const destPath = GLib.build_filenamev([destDir, fontName]);
                const destFile = Gio.File.new_for_path(destPath);

                // Copy actual .ttf files (not symlinks!) so Flatpak sandboxes
                // (e.g. Extension Manager), which bind-mount ~/.local/share/fonts
                // without the extension directory, can read every font cleanly.
                let needsCopy = true;
                if (destFile.query_exists(null)) {
                    try {
                        const destInfo = destFile.query_info(
                            'standard::is-symlink,standard::size',
                            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                            null
                        );
                        if (destInfo.get_is_symlink()) {
                            destFile.delete(null);
                        } else {
                            const srcInfo = srcFile.query_info(
                                'standard::size',
                                Gio.FileQueryInfoFlags.NONE,
                                null
                            );
                            if (destInfo.get_size() === srcInfo.get_size())
                                needsCopy = false;
                        }
                    } catch {
                        try {
                            destFile.delete(null);
                        } catch {
                            needsCopy = false;
                        }
                    }
                }

                if (needsCopy) {
                    srcFile.copy(destFile, Gio.FileCopyFlags.OVERWRITE, null, null);
                    cacheDirty = true;
                }
            }
        } catch (e) {
            console.error(`[SlateOS] Failed to install bundled fonts: ${e.message}`);
        }

        // Install Fontconfig alias/prepend rules so sans-serif, system-ui, monospace, and
        // common Linux UI font requests resolve to Google Sans / Google Sans Code globally
        try {
            const fcPath = this._getFontconfigPath();
            const existingFc = this._readFileText(fcPath);
            if (existingFc !== FONTCONFIG_XML) {
                this._writeFileText(fcPath, FONTCONFIG_XML);
                cacheDirty = true;
            }
        } catch (e) {
            console.error(`[SlateOS] Failed to install fontconfig rules: ${e.message}`);
        }

        if (cacheDirty)
            this._runFcCache();

        this._applySystemFonts();
        this._installCssBlock('gtk-4.0', FONT_BLOCK_START, FONT_BLOCK_END, GTK4_FONT_CSS);
        this._installCssBlock('gtk-3.0', FONT_BLOCK_START, FONT_BLOCK_END, GTK3_FONT_CSS);
    }

    removeFonts() {
        if (!this._fontsInstalled)
            return;

        this._fontsInstalled = false;

        this._removeCssBlock('gtk-4.0', FONT_BLOCK_START, FONT_BLOCK_END);
        this._removeCssBlock('gtk-3.0', FONT_BLOCK_START, FONT_BLOCK_END);
        this._restoreSystemFonts();

        try {
            const fcFile = Gio.File.new_for_path(this._getFontconfigPath());
            if (fcFile.query_exists(null))
                fcFile.delete(null);
        } catch {
            // Ignore cleanup errors during disable
        }

        try {
            const destDir = this._getUserFontsDir();
            for (const fontName of BUNDLED_FONTS) {
                const destFile = Gio.File.new_for_path(GLib.build_filenamev([destDir, fontName]));
                if (destFile.query_exists(null))
                    destFile.delete(null);
            }

            const dirFile = Gio.File.new_for_path(destDir);
            if (dirFile.query_exists(null)) {
                try {
                    dirFile.delete(null);
                } catch {
                    // Directory not empty; leave untouched
                }
            }
        } catch {
            // Ignore cleanup errors during disable
        }

        this._runFcCache();
        this._wmSettings = null;
        if (!this._applied)
            this._interfaceSettings = null;
    }

    _getGtkCssPath(versionDir) {
        return GLib.build_filenamev([GLib.get_user_config_dir(), versionDir, 'gtk.css']);
    }

    _readFileText(filePath) {
        try {
            const file = Gio.File.new_for_path(filePath);
            if (!file.query_exists(null))
                return '';
            const [, bytes] = file.load_contents(null);
            return new TextDecoder('utf-8').decode(bytes);
        } catch {
            return '';
        }
    }

    _writeFileText(filePath, content) {
        try {
            const file = Gio.File.new_for_path(filePath);
            if (!content.trim()) {
                if (file.query_exists(null))
                    file.delete(null);
                return;
            }

            const parentDir = GLib.path_get_dirname(filePath);
            GLib.mkdir_with_parents(parentDir, 0o755);

            const encoded = new TextEncoder().encode(content);
            file.replace_contents(
                encoded,
                null,
                false,
                Gio.FileCreateFlags.NONE,
                null
            );
        } catch (e) {
            console.error(`[SlateOS] Failed to update ${filePath}: ${e.message}`);
        }
    }

    _installCssBlock(versionDir, startMarker, endMarker, blockCss) {
        const filePath = this._getGtkCssPath(versionDir);
        const existing = stripManagedBlock(this._readFileText(filePath), startMarker, endMarker);
        const next = existing.trim()
            ? `${existing.trimEnd()}\n\n${blockCss}\n`
            : `${blockCss}\n`;
        this._writeFileText(filePath, next);
    }

    _removeCssBlock(versionDir, startMarker, endMarker) {
        const filePath = this._getGtkCssPath(versionDir);
        const existing = this._readFileText(filePath);
        if (!existing.includes(startMarker))
            return;

        const cleaned = stripManagedBlock(existing, startMarker, endMarker);
        this._writeFileText(filePath, cleaned);
    }

    setAccentPalette(palette) {
        if (!palette?.hex)
            return;
        this._accentPalette = palette;
        if (this._applied) {
            const isLight = this._mode === 'light';
            this._installCssBlock('gtk-4.0', COLOR_BLOCK_START, COLOR_BLOCK_END, buildGtk4ThemeCss(this._accentPalette, isLight));
            this._installCssBlock('gtk-3.0', COLOR_BLOCK_START, COLOR_BLOCK_END, buildGtk3ThemeCss(this._accentPalette, isLight));
        }
    }

    apply(mode = 'dark') {
        const nextMode = mode === 'light' ? 'light' : 'dark';
        const isLight = nextMode === 'light';
        const firstApply = !this._applied;

        this._applied = true;
        this._mode = nextMode;

        try {
            const iface = this._getInterfaceSettings();
            const currentScheme = iface.get_string('color-scheme');
            if (firstApply && this._prevColorScheme === null)
                this._prevColorScheme = currentScheme;

            const targetScheme = isLight ? 'prefer-light' : 'prefer-dark';
            if (currentScheme !== targetScheme)
                iface.set_string('color-scheme', targetScheme);

            const currentGtkTheme = iface.get_string('gtk-theme');
            if (firstApply && this._prevGtkTheme === null)
                this._prevGtkTheme = currentGtkTheme;

            const targetGtkTheme = isLight ? 'Adwaita' : 'Adwaita-dark';
            if (currentGtkTheme !== targetGtkTheme)
                iface.set_string('gtk-theme', targetGtkTheme);
        } catch (e) {
            console.error(`[SlateOS] Failed to set ${nextMode} scheme/gtk-theme: ${e.message}`);
        }

        this._installCssBlock('gtk-4.0', COLOR_BLOCK_START, COLOR_BLOCK_END, buildGtk4ThemeCss(this._accentPalette, isLight));
        this._installCssBlock('gtk-3.0', COLOR_BLOCK_START, COLOR_BLOCK_END, buildGtk3ThemeCss(this._accentPalette, isLight));
    }

    restore() {
        if (!this._applied)
            return;

        this._applied = false;

        this._removeCssBlock('gtk-4.0', COLOR_BLOCK_START, COLOR_BLOCK_END);
        this._removeCssBlock('gtk-3.0', COLOR_BLOCK_START, COLOR_BLOCK_END);

        try {
            if (this._interfaceSettings && this._prevColorScheme !== null) {
                const current = this._interfaceSettings.get_string('color-scheme');
                if (current !== this._prevColorScheme)
                    this._interfaceSettings.set_string('color-scheme', this._prevColorScheme);
            }
            if (this._interfaceSettings && this._prevGtkTheme !== null) {
                const currentTheme = this._interfaceSettings.get_string('gtk-theme');
                if (currentTheme !== this._prevGtkTheme)
                    this._interfaceSettings.set_string('gtk-theme', this._prevGtkTheme);
            }
        } catch {
            // Ignore restore errors during shutdown
        }

        this._prevColorScheme = null;
        this._prevGtkTheme = null;
        if (!this._fontsInstalled)
            this._interfaceSettings = null;
    }
}
