import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const COLOR_BLOCK_START = '/* BEGIN GOOGLE-DOCK-THEME — managed automatically */';
const COLOR_BLOCK_END = '/* END GOOGLE-DOCK-THEME */';

const FONT_BLOCK_START = '/* BEGIN GOOGLE-DOCK-THEME-FONTS — managed automatically */';
const FONT_BLOCK_END = '/* END GOOGLE-DOCK-THEME-FONTS */';

const FONTCONFIG_FILENAME = '99-google-dock-theme-fonts.conf';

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
<!-- Managed automatically by Google Dock Theme GNOME Shell extension -->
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

function buildGtk4ThemeCss(palette) {
    const accent = palette?.hex || '#c8cdfa';
    const ink = palette?.inkHex || '#181822';
    return `${COLOR_BLOCK_START}
/* Legacy Libadwaita <= 1.5 & GTK4 named colors */
@define-color window_bg_color #1a1a1a;
@define-color window_fg_color #f2f2f2;
@define-color view_bg_color #161616;
@define-color view_fg_color #f2f2f2;
@define-color headerbar_bg_color #141414;
@define-color headerbar_fg_color #f2f2f2;
@define-color headerbar_border_color rgba(255, 255, 255, 0.07);
@define-color headerbar_backdrop_color #141414;
@define-color headerbar_shade_color rgba(0, 0, 0, 0.45);
@define-color sidebar_bg_color #131313;
@define-color sidebar_fg_color #f2f2f2;
@define-color sidebar_backdrop_color #131313;
@define-color sidebar_shade_color rgba(0, 0, 0, 0.40);
@define-color sidebar_border_color rgba(255, 255, 255, 0.06);
@define-color secondary_sidebar_bg_color #111111;
@define-color secondary_sidebar_fg_color #f2f2f2;
@define-color secondary_sidebar_backdrop_color #111111;
@define-color secondary_sidebar_shade_color rgba(0, 0, 0, 0.40);
@define-color secondary_sidebar_border_color rgba(255, 255, 255, 0.06);
@define-color card_bg_color rgba(255, 255, 255, 0.05);
@define-color card_fg_color #f2f2f2;
@define-color card_shade_color rgba(0, 0, 0, 0.45);
@define-color dialog_bg_color #1a1a1a;
@define-color dialog_fg_color #f2f2f2;
@define-color popover_bg_color #1a1a1a;
@define-color popover_fg_color #f2f2f2;
@define-color popover_shade_color rgba(0, 0, 0, 0.45);
@define-color thumbnail_bg_color #141414;
@define-color thumbnail_fg_color #f2f2f2;
@define-color shade_color rgba(0, 0, 0, 0.45);
@define-color accent_bg_color ${accent};
@define-color accent_fg_color ${ink};
@define-color accent_color ${accent};

/* Libadwaita 1.6+ CSS custom properties (scoped to window/popover/dialog to win cascade) */
window,
popover,
dialog,
.background {
    --window-bg-color: #1a1a1a;
    --window-fg-color: #f2f2f2;
    --view-bg-color: #161616;
    --view-fg-color: #f2f2f2;
    --headerbar-bg-color: #141414;
    --headerbar-fg-color: #f2f2f2;
    --headerbar-border-color: rgba(255, 255, 255, 0.07);
    --headerbar-backdrop-color: #141414;
    --headerbar-shade-color: rgba(0, 0, 0, 0.45);
    --sidebar-bg-color: #131313;
    --sidebar-fg-color: #f2f2f2;
    --sidebar-backdrop-color: #131313;
    --sidebar-shade-color: rgba(0, 0, 0, 0.40);
    --sidebar-border-color: rgba(255, 255, 255, 0.06);
    --secondary-sidebar-bg-color: #111111;
    --secondary-sidebar-fg-color: #f2f2f2;
    --secondary-sidebar-backdrop-color: #111111;
    --secondary-sidebar-shade-color: rgba(0, 0, 0, 0.40);
    --secondary-sidebar-border-color: rgba(255, 255, 255, 0.06);
    --card-bg-color: rgba(255, 255, 255, 0.05);
    --card-fg-color: #f2f2f2;
    --card-shade-color: rgba(0, 0, 0, 0.45);
    --dialog-bg-color: #1a1a1a;
    --dialog-fg-color: #f2f2f2;
    --popover-bg-color: #1a1a1a;
    --popover-fg-color: #f2f2f2;
    --popover-shade-color: rgba(0, 0, 0, 0.45);
    --thumbnail-bg-color: #141414;
    --thumbnail-fg-color: #f2f2f2;
    --shade-color: rgba(0, 0, 0, 0.45);
    --accent-bg-color: ${accent};
    --accent-fg-color: ${ink};
    --accent-color: ${accent};
}
${COLOR_BLOCK_END}`;
}

function buildGtk3ThemeCss(palette) {
    const accent = palette?.hex || '#c8cdfa';
    const ink = palette?.inkHex || '#181822';
    return `${COLOR_BLOCK_START}
@define-color theme_bg_color #1a1a1a;
@define-color theme_fg_color #f2f2f2;
@define-color theme_base_color #161616;
@define-color theme_text_color #f2f2f2;
@define-color theme_unfocused_bg_color #1a1a1a;
@define-color theme_unfocused_base_color #161616;
@define-color theme_unfocused_fg_color #c0c0c0;
@define-color theme_selected_bg_color ${accent};
@define-color theme_selected_fg_color ${ink};
@define-color headerbar_bg_color #141414;
@define-color headerbar_fg_color #f2f2f2;
@define-color sidebar_bg_color #131313;
@define-color popover_bg_color #1a1a1a;
@define-color borders rgba(255, 255, 255, 0.08);

window.background,
dialog.background,
messagedialog.background,
filechooser,
filechooser .dialog-vbox,
actionbar,
actionbar > revealer > box,
toolbar {
    background-color: #1a1a1a;
    background-image: none;
    color: #f2f2f2;
}

headerbar,
.titlebar {
    background-color: #141414;
    background-image: none;
    color: #f2f2f2;
    border-bottom-color: rgba(255, 255, 255, 0.07);
}

placessidebar,
placessidebar viewport,
placessidebar list,
.sidebar,
stacksidebar {
    background-color: #131313;
    color: #e6e8f0;
}

placessidebar row,
placessidebar row label,
placessidebar row image {
    color: #e6e8f0;
}

placessidebar row:hover {
    background-color: #22232a;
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
    background-color: #161616;
    color: #f2f2f2;
}

treeview.view header button {
    background-color: #1a1a1a;
    background-image: none;
    color: #a8abb8;
    border-color: rgba(255, 255, 255, 0.07);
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
    background-color: #1a1a1a;
}

button,
.path-bar button,
combobox button {
    background-color: #25252b;
    background-image: none;
    color: #f2f2f2;
    border-color: rgba(255, 255, 255, 0.10);
    box-shadow: none;
    text-shadow: none;
}

button:hover,
.path-bar button:hover,
combobox button:hover {
    background-color: #30313c;
    color: #ffffff;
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
    background-color: #222228;
    background-image: none;
    color: #f2f2f2;
    border-color: rgba(255, 255, 255, 0.12);
    caret-color: ${accent};
}

entry:focus {
    border-color: ${accent};
}

popover.background,
menu,
.menu {
    background-color: #1a1a1a;
    color: #f2f2f2;
    border-color: rgba(255, 255, 255, 0.08);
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
        this._fontsInstalled = false;
        this._accentPalette = { hex: '#c8cdfa', inkHex: '#181822' };
        this._prevColorScheme = null;
        this._prevGtkTheme = null;
        this._prevFonts = null;
        this._interfaceSettings = null;
        this._wmSettings = null;
    }

    _getUserFontsDir() {
        return GLib.build_filenamev([GLib.get_user_data_dir(), 'fonts', 'GoogleDockTheme']);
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
            'google-dock-theme',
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
            console.error(`[GoogleDockTheme] Failed to set interface fonts: ${e.message}`);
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
            console.error(`[GoogleDockTheme] Failed to set titlebar font: ${e.message}`);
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
                const srcPath = GLib.build_filenamev([this._extensionPath, 'fonts', fontName]);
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
            console.error(`[GoogleDockTheme] Failed to install bundled fonts: ${e.message}`);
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
            console.error(`[GoogleDockTheme] Failed to install fontconfig rules: ${e.message}`);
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
            console.error(`[GoogleDockTheme] Failed to update ${filePath}: ${e.message}`);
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
            this._installCssBlock('gtk-4.0', COLOR_BLOCK_START, COLOR_BLOCK_END, buildGtk4ThemeCss(this._accentPalette));
            this._installCssBlock('gtk-3.0', COLOR_BLOCK_START, COLOR_BLOCK_END, buildGtk3ThemeCss(this._accentPalette));
        }
    }

    apply() {
        if (this._applied)
            return;

        this._applied = true;

        try {
            const iface = this._getInterfaceSettings();
            const currentScheme = iface.get_string('color-scheme');
            this._prevColorScheme = currentScheme;
            if (currentScheme !== 'prefer-dark')
                iface.set_string('color-scheme', 'prefer-dark');

            const currentGtkTheme = iface.get_string('gtk-theme');
            this._prevGtkTheme = currentGtkTheme;
            if (!/dark$/i.test(currentGtkTheme))
                iface.set_string('gtk-theme', 'Adwaita-dark');
        } catch (e) {
            console.error(`[GoogleDockTheme] Failed to set dark scheme/gtk-theme: ${e.message}`);
        }

        this._installCssBlock('gtk-4.0', COLOR_BLOCK_START, COLOR_BLOCK_END, buildGtk4ThemeCss(this._accentPalette));
        this._installCssBlock('gtk-3.0', COLOR_BLOCK_START, COLOR_BLOCK_END, buildGtk3ThemeCss(this._accentPalette));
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
                if (current === 'prefer-dark' && this._prevColorScheme !== 'prefer-dark')
                    this._interfaceSettings.set_string('color-scheme', this._prevColorScheme);
            }
            if (this._interfaceSettings && this._prevGtkTheme !== null) {
                const currentTheme = this._interfaceSettings.get_string('gtk-theme');
                if (currentTheme === 'Adwaita-dark' && this._prevGtkTheme !== 'Adwaita-dark')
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
