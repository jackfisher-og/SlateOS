import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const BLOCK_START = '/* BEGIN GOOGLE-DOCK-THEME — managed automatically */';
const BLOCK_END = '/* END GOOGLE-DOCK-THEME */';

const GTK4_THEME_CSS = `${BLOCK_START}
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
}
${BLOCK_END}`;

const GTK3_THEME_CSS = `${BLOCK_START}
@define-color theme_bg_color #1a1a1a;
@define-color theme_fg_color #f2f2f2;
@define-color theme_base_color #161616;
@define-color theme_text_color #f2f2f2;
@define-color theme_unfocused_bg_color #1a1a1a;
@define-color theme_unfocused_base_color #161616;
@define-color theme_unfocused_fg_color #c0c0c0;
@define-color headerbar_bg_color #141414;
@define-color headerbar_fg_color #f2f2f2;
@define-color sidebar_bg_color #131313;
@define-color popover_bg_color #1a1a1a;
@define-color borders rgba(255, 255, 255, 0.08);

window.background,
dialog.background,
messagedialog.background {
    background-color: #1a1a1a;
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
.sidebar,
stacksidebar {
    background-color: #131313;
    color: #f2f2f2;
}

popover.background,
menu,
.menu {
    background-color: #1a1a1a;
    color: #f2f2f2;
}
${BLOCK_END}`;

function stripManagedBlock(text) {
    const startIdx = text.indexOf(BLOCK_START);
    if (startIdx === -1)
        return text;

    const endIdx = text.indexOf(BLOCK_END, startIdx);
    if (endIdx === -1)
        return text;

    const before = text.slice(0, startIdx).replace(/\s+$/, '');
    const after = text.slice(endIdx + BLOCK_END.length).replace(/^\s+/, '');

    if (before && after)
        return `${before}\n\n${after}\n`;
    if (before)
        return `${before}\n`;
    if (after)
        return `${after}\n`;
    return '';
}

const BUNDLED_FONTS = [
    'GoogleSans-400.ttf',
    'GoogleSans-500.ttf',
    'GoogleSans-700.ttf',
];

export class SystemThemeManager {
    constructor(extensionPath) {
        this._extensionPath = extensionPath;
        this._applied = false;
        this._fontsInstalled = false;
        this._prevColorScheme = null;
        this._interfaceSettings = null;
    }

    _getUserFontsDir() {
        return GLib.build_filenamev([GLib.get_user_data_dir(), 'fonts', 'GoogleDockTheme']);
    }

    installFonts() {
        if (this._fontsInstalled || !this._extensionPath)
            return;

        this._fontsInstalled = true;

        try {
            const destDir = this._getUserFontsDir();
            GLib.mkdir_with_parents(destDir, 0o755);

            let changed = false;
            for (const fontName of BUNDLED_FONTS) {
                const srcPath = GLib.build_filenamev([this._extensionPath, 'fonts', fontName]);
                if (!GLib.file_test(srcPath, GLib.FileTest.IS_REGULAR))
                    continue;

                const destPath = GLib.build_filenamev([destDir, fontName]);
                const destFile = Gio.File.new_for_path(destPath);

                let needsLink = true;
                if (destFile.query_exists(null)) {
                    try {
                        const info = destFile.query_info(
                            'standard::symlink-target',
                            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                            null
                        );
                        if (info.get_symlink_target() === srcPath)
                            needsLink = false;
                        else
                            destFile.delete(null);
                    } catch {
                        try {
                            destFile.delete(null);
                        } catch {
                            needsLink = false;
                        }
                    }
                }

                if (needsLink) {
                    destFile.make_symbolic_link(srcPath, null);
                    changed = true;
                }
            }

            if (changed) {
                try {
                    Gio.Subprocess.new(
                        ['fc-cache', '-f', destDir],
                        Gio.SubprocessFlags.NONE
                    );
                } catch {
                    // Fontconfig still reads ~/.local/share/fonts even without fc-cache
                }
            }
        } catch (e) {
            console.error(`[GoogleDockTheme] Failed to install bundled fonts: ${e.message}`);
        }
    }

    removeFonts() {
        if (!this._fontsInstalled)
            return;

        this._fontsInstalled = false;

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

    _installCss(versionDir, blockCss) {
        const filePath = this._getGtkCssPath(versionDir);
        const existing = stripManagedBlock(this._readFileText(filePath));
        const next = existing.trim()
            ? `${existing.trimEnd()}\n\n${blockCss}\n`
            : `${blockCss}\n`;
        this._writeFileText(filePath, next);
    }

    _removeCss(versionDir) {
        const filePath = this._getGtkCssPath(versionDir);
        const existing = this._readFileText(filePath);
        if (!existing.includes(BLOCK_START))
            return;

        const cleaned = stripManagedBlock(existing);
        this._writeFileText(filePath, cleaned);
    }

    apply() {
        if (this._applied)
            return;

        this._applied = true;

        try {
            if (!this._interfaceSettings) {
                this._interfaceSettings = new Gio.Settings({
                    schema_id: 'org.gnome.desktop.interface',
                });
            }

            const currentScheme = this._interfaceSettings.get_string('color-scheme');
            this._prevColorScheme = currentScheme;
            if (currentScheme !== 'prefer-dark')
                this._interfaceSettings.set_string('color-scheme', 'prefer-dark');
        } catch (e) {
            console.error(`[GoogleDockTheme] Failed to set color-scheme: ${e.message}`);
        }

        this._installCss('gtk-4.0', GTK4_THEME_CSS);
        this._installCss('gtk-3.0', GTK3_THEME_CSS);
    }

    restore() {
        if (!this._applied)
            return;

        this._applied = false;

        this._removeCss('gtk-4.0');
        this._removeCss('gtk-3.0');

        try {
            if (this._interfaceSettings && this._prevColorScheme !== null) {
                const current = this._interfaceSettings.get_string('color-scheme');
                if (current === 'prefer-dark' && this._prevColorScheme !== 'prefer-dark')
                    this._interfaceSettings.set_string('color-scheme', this._prevColorScheme);
            }
        } catch {
            // Ignore restore errors during shutdown
        }

        this._prevColorScheme = null;
        this._interfaceSettings = null;
    }
}
