import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import { AppMenu } from 'resource:///org/gnome/shell/ui/appMenu.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { applyPanelBlur } from '../core/modalPanelBase.js';

const GRID_COLUMNS = 6;
const LAUNCHER_ICON_SIZE = 36;
const LAUNCHER_ICON_PADDING = 6;
const LAUNCHER_CIRCULAR_SIZE = LAUNCHER_ICON_SIZE + LAUNCHER_ICON_PADDING * 2; // 48px
const APP_USAGE_SAVE_DELAY_MS = 1000;

function getAppUsageCachePath() {
    return GLib.build_filenamev([
        GLib.get_user_cache_dir(),
        'slateos',
        'app-usage.json',
    ]);
}

function getDefaultBrowserGIcon() {
    try {
        const appInfo =
            Gio.AppInfo.get_default_for_uri_scheme('https') ??
            Gio.AppInfo.get_default_for_uri_scheme('http') ??
            Gio.AppInfo.get_default_for_type('x-scheme-handler/https', false);
        const icon = appInfo?.get_icon?.();
        if (icon)
            return icon;
    } catch {
        // Fall through to generic browser icon
    }
    return new Gio.ThemedIcon({ name: 'web-browser' });
}

function isSuperKeySymbol(symbol) {
    return (
        symbol === Clutter.KEY_Super_L ||
        symbol === Clutter.KEY_Super_R ||
        symbol === Clutter.KEY_Meta_L ||
        symbol === Clutter.KEY_Meta_R
    );
}

function extractHttpsUrl(rawText) {
    const trimmed = (rawText ?? '').trim();
    if (!/^https:\/\/\S+$/i.test(trimmed))
        return null;
    return `https://${trimmed.slice(8)}`;
}

export class SlateOSAppsPanel {
    constructor({ settings, isCircularApp, getDockHeight, onOpenChanged, onSuperTap }) {
        this._settings = settings;
        this._isCircularApp = isCircularApp;
        this._getDockHeight = getDockHeight;
        this._onOpenChanged = onOpenChanged;
        this._onSuperTap = onSuperTap;

        this._isOpen = false;
        this._grab = null;
        this._activeAppMenu = null;
        this._menuManager = null;
        this._allApps = [];
        this._filteredApps = [];
        this._gridDirty = true;
        this._superKeyDown = false;
        this._superComboUsed = false;
        this._appUsage = new Map(); // appId -> { count: number, lastUsed: number }
        this._usageSaveId = 0;

        this._loadUsageFromDisk();
        this._buildUI();
        this._refreshInstalledApps();

        Shell.AppSystem.get_default().connectObject(
            'installed-changed', () => {
                this._refreshInstalledApps();
                this._gridDirty = true;
                if (this._isOpen)
                    this._updateFilter();
            },
            this
        );
    }

    get isOpen() {
        return this._isOpen;
    }

    _buildUI() {
        this._backdrop = new St.Widget({
            name: 'slateOSAppsBackdrop',
            style_class: 'slateos-apps-backdrop',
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
            const eventType = event.type();

            if (eventType === Clutter.EventType.BUTTON_PRESS ||
                eventType === Clutter.EventType.TOUCH_BEGIN) {
                if (eventType === Clutter.EventType.BUTTON_PRESS && this._superKeyDown)
                    this._superComboUsed = true;

                const source = event.get_source?.();
                const inPanel = Boolean(source && this._panel.contains(source));
                const inSearch = Boolean(source && this._searchEntry.contains(source));
                if (inPanel && !inSearch &&
                    (global.stage.key_focus === this._searchEntry.clutter_text ||
                     global.stage.key_focus === this._searchEntry)) {
                    global.stage.set_key_focus(this._backdrop);
                }

                return Clutter.EVENT_PROPAGATE;
            }

            if (eventType === Clutter.EventType.KEY_PRESS) {
                const symbol = event.get_key_symbol();

                if (isSuperKeySymbol(symbol)) {
                    this._superKeyDown = true;
                    this._superComboUsed = false;
                    return Clutter.EVENT_PROPAGATE;
                }

                if (this._superKeyDown)
                    this._superComboUsed = true;

                if (symbol === Clutter.KEY_Escape) {
                    if (this._activeAppMenu?.isOpen) {
                        this._activeAppMenu.close(BoxPointer.PopupAnimation.NONE);
                    } else if (this._searchEntry.get_text().length > 0) {
                        this._searchEntry.set_text('');
                    } else {
                        this.close();
                    }
                    return Clutter.EVENT_STOP;
                }

                // Type-to-search: if user starts typing while search bar isn't focused,
                // activate the search bar immediately and insert the first character.
                const searchFocused =
                    global.stage.key_focus === this._searchEntry.clutter_text ||
                    global.stage.key_focus === this._searchEntry;

                if (!searchFocused && !this._activeAppMenu?.isOpen && !this._superKeyDown) {
                    const mods = event.get_state?.() ?? 0;
                    const hasShortcutMod = Boolean(
                        mods & (
                            Clutter.ModifierType.CONTROL_MASK |
                            Clutter.ModifierType.MOD1_MASK |
                            Clutter.ModifierType.MOD4_MASK |
                            Clutter.ModifierType.SUPER_MASK |
                            Clutter.ModifierType.META_MASK
                        )
                    );

                    if (!hasShortcutMod) {
                        if (symbol === Clutter.KEY_BackSpace) {
                            const curText = this._searchEntry.get_text();
                            if (curText.length > 0) {
                                this._searchEntry.grab_key_focus();
                                global.stage.set_key_focus(this._searchEntry.clutter_text);
                                this._searchEntry.set_text(curText.slice(0, -1));
                                this._searchEntry.clutter_text.set_cursor_position(-1);
                                return Clutter.EVENT_STOP;
                            }
                        } else {
                            let ch = '';
                            const rawChar = typeof event.get_key_unicode === 'function'
                                ? event.get_key_unicode()
                                : '';
                            if (rawChar && rawChar.length > 0) {
                                const cp = rawChar.codePointAt(0);
                                if (cp >= 0x20 && cp !== 0x7f)
                                    ch = rawChar;
                            }
                            if (!ch && typeof Clutter.keysym_to_unicode === 'function') {
                                const cp = Clutter.keysym_to_unicode(symbol);
                                if (cp >= 0x20 && cp !== 0x7f)
                                    ch = String.fromCodePoint(cp);
                            }

                            if (ch && (ch !== ' ' || this._searchEntry.get_text().length > 0)) {
                                this._searchEntry.grab_key_focus();
                                global.stage.set_key_focus(this._searchEntry.clutter_text);
                                this._searchEntry.set_text(this._searchEntry.get_text() + ch);
                                this._searchEntry.clutter_text.set_cursor_position(-1);
                                return Clutter.EVENT_STOP;
                            }
                        }
                    }
                }
            } else if (eventType === Clutter.EventType.KEY_RELEASE) {
                const symbol = event.get_key_symbol();
                if (isSuperKeySymbol(symbol)) {
                    const wasCombo = this._superComboUsed;
                    this._superKeyDown = false;
                    this._superComboUsed = false;

                    if (!wasCombo && this._isOpen) {
                        this._onSuperTap?.();
                        return Clutter.EVENT_STOP;
                    }
                }
            }

            return Clutter.EVENT_PROPAGATE;
        });

        this._panel = new St.BoxLayout({
            name: 'slateOSAppsPanel',
            style_class: 'slateos-apps-panel',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
        });

        this._menuManager = new PopupMenu.PopupMenuManager(this._panel);

        // Search bar at top with the user's colorized default browser icon
        this._searchIcon = new St.Icon({
            style_class: 'slateos-search-icon',
            gicon: getDefaultBrowserGIcon(),
            icon_size: 18,
        });

        this._clearIcon = new St.Icon({
            style_class: 'slateos-search-clear-icon',
            icon_name: 'edit-clear-symbolic',
            icon_size: 16,
        });

        this._searchEntry = new St.Entry({
            style_class: 'slateos-search-entry',
            hint_text: 'Search apps and the web',
            can_focus: true,
            track_hover: true,
            x_expand: true,
            primary_icon: this._searchIcon,
        });

        const activateSearchEntry = () => {
            this._searchEntry.grab_key_focus();
            global.stage.set_key_focus(this._searchEntry.clutter_text);
        };

        this._searchEntry.connect('button-press-event', () => {
            activateSearchEntry();
            return Clutter.EVENT_PROPAGATE;
        });

        this._searchEntry.connect('touch-event', (_actor, event) => {
            if (event.type() === Clutter.EventType.TOUCH_BEGIN)
                activateSearchEntry();
            return Clutter.EVENT_PROPAGATE;
        });

        this._searchEntry.connect('secondary-icon-clicked', () => {
            this._searchEntry.set_text('');
            this._searchEntry.grab_key_focus();
        });

        this._searchEntry.clutter_text.connect('text-changed', () => {
            this._closeContextMenu();
            const hasText = this._searchEntry.get_text().length > 0;
            this._searchEntry.secondary_icon = hasText ? this._clearIcon : null;
            this._updateFilter();
        });

        this._searchEntry.clutter_text.connect('activate', () => {
            const rawText = this._searchEntry.get_text().trim();
            if (!rawText)
                return;

            const url = extractHttpsUrl(rawText);
            if (url) {
                this._openUrlInDefaultBrowser(url);
                return;
            }

            if (this._filteredApps.length > 0) {
                const app = this._filteredApps[0];
                this._recordAppLaunch(app);
                this.close();
                app.activate();
                return;
            }

            this._searchWebInDefaultBrowser(rawText);
        });

        this._panel.add_child(this._searchEntry);

        // Scrollable 6-column app grid
        this._scrollView = new St.ScrollView({
            style_class: 'slateos-apps-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            enable_mouse_scrolling: true,
            x_expand: true,
            y_expand: true,
        });

        this._gridContainer = new St.BoxLayout({
            style_class: 'slateos-apps-rows',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        this._scrollView.set_child(this._gridContainer);
        this._panel.add_child(this._scrollView);

        this._backdrop.add_child(this._panel);
        Main.uiGroup.add_child(this._backdrop);

        this.applyTransparency();
    }

    applyTransparency() {
        if (!this._panel || !this._settings)
            return;

        const transparency = this._settings.get_int('dock-transparency');
        const alpha = Math.max(0, Math.min(0.9, (100 - transparency) / 100));
        const rgb = this._settings.get_string('theme-mode') === 'light'
            ? '247, 247, 247'
            : '26, 26, 26';

        this._panel.set_style(
            `background-color: rgba(${rgb}, ${alpha.toFixed(2)}); ` +
            `box-shadow: none;`
        );

        let blurEnabled = false;
        try {
            blurEnabled = this._settings.get_boolean('enable-panel-blur');
        } catch {
            blurEnabled = false;
        }
        applyPanelBlur(this._panel, blurEnabled && alpha < 0.99, { radius: 24 });
    }

    _loadUsageFromDisk() {
        try {
            const path = getAppUsageCachePath();
            if (!GLib.file_test(path, GLib.FileTest.IS_REGULAR))
                return;
            const [ok, bytes] = GLib.file_get_contents(path);
            if (!ok || !bytes)
                return;
            const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes));
            if (!parsed || typeof parsed !== 'object')
                return;
            for (const [id, entry] of Object.entries(parsed)) {
                if (entry && typeof entry.count === 'number') {
                    this._appUsage.set(id, {
                        count: entry.count,
                        lastUsed: typeof entry.lastUsed === 'number' ? entry.lastUsed : 0,
                    });
                }
            }
        } catch {
            // Ignore unreadable usage cache
        }
    }

    _scheduleSaveUsage() {
        if (this._usageSaveId)
            return;
        this._usageSaveId = GLib.timeout_add(GLib.PRIORITY_LOW, APP_USAGE_SAVE_DELAY_MS, () => {
            this._usageSaveId = 0;
            this._flushUsageToDisk();
            return GLib.SOURCE_REMOVE;
        });
    }

    _flushUsageToDisk() {
        try {
            const path = getAppUsageCachePath();
            GLib.mkdir_with_parents(GLib.path_get_dirname(path), 0o755);
            const obj = {};
            for (const [id, entry] of this._appUsage.entries())
                obj[id] = entry;
            GLib.file_set_contents(path, JSON.stringify(obj));
        } catch {
            // Ignore cache write errors
        }
    }

    _recordAppLaunch(app) {
        const id = app?.get_id?.();
        if (!id)
            return;
        const prev = this._appUsage.get(id) ?? { count: 0, lastUsed: 0 };
        this._appUsage.set(id, {
            count: prev.count + 1,
            lastUsed: Date.now(),
        });
        this._gridDirty = true;
        this._scheduleSaveUsage();
    }

    _getRecentApps() {
        const appById = new Map();
        for (const app of this._allApps) {
            const id = app.get_id?.();
            if (id)
                appById.set(id, app);
        }

        const scores = new Map();

        // Seed with GNOME's built-in Shell.AppUsage most-used list
        try {
            const mostUsed = Shell.AppUsage.get_default()?.get_most_used?.() ?? [];
            const total = mostUsed.length;
            for (let i = 0; i < total; i++) {
                const id = mostUsed[i]?.get_id?.();
                if (id && appById.has(id))
                    scores.set(id, (scores.get(id) ?? 0) + (total - i) * 1.5);
            }
        } catch {
            // Shell.AppUsage unavailable
        }

        // Blend SlateOS's own launch counts & recency
        const now = Date.now();
        for (const [id, entry] of this._appUsage.entries()) {
            if (!appById.has(id))
                continue;
            const ageHours = Math.max(0, (now - entry.lastUsed) / 3_600_000);
            const recencyBoost = Math.max(0, 12 - ageHours * 0.25);
            scores.set(id, (scores.get(id) ?? 0) + entry.count * 4 + recencyBoost);
        }

        return [...scores.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, GRID_COLUMNS)
            .map(([id]) => appById.get(id))
            .filter(Boolean);
    }

    refreshRecentStrip() {
        this._gridDirty = true;
        if (this._isOpen)
            this._rebuildGrid();
    }

    _refreshInstalledApps() {
        const appSystem = Shell.AppSystem.get_default();
        const installed = appSystem.get_installed();
        const seen = new Set();
        const apps = [];

        for (const appInfo of installed) {
            if (!appInfo.should_show())
                continue;

            const id = appInfo.get_id();
            if (!id || seen.has(id))
                continue;

            const app = appSystem.lookup_app(id);
            if (!app)
                continue;

            seen.add(id);
            apps.push(app);
        }

        apps.sort((a, b) =>
            a.get_name().localeCompare(b.get_name(), undefined, { sensitivity: 'base' })
        );

        this._allApps = apps;
    }

    _matchesApp(app, query) {
        const name = (app.get_name() ?? '').toLowerCase();
        if (name.startsWith(query))
            return 1;
        if (name.includes(query))
            return 2;

        const info = app.get_app_info?.();
        if (info) {
            const fields = [
                info.get_display_name?.(),
                info.get_generic_name?.(),
                info.get_description?.(),
                info.get_executable?.(),
            ];
            for (const f of fields) {
                if (f && f.toLowerCase().includes(query))
                    return 3;
            }

            const keywords = info.get_keywords?.();
            if (keywords) {
                for (const kw of keywords) {
                    if (kw && kw.toLowerCase().includes(query))
                        return 3;
                }
            }
        }

        return 0;
    }

    _updateFilter() {
        const query = this._searchEntry.get_text().trim().toLowerCase();

        if (!query) {
            this._filteredApps = this._allApps.slice();
            this._gridDirty = false;
        } else {
            this._gridDirty = true;
            const scored = [];
            for (const app of this._allApps) {
                const rank = this._matchesApp(app, query);
                if (rank > 0)
                    scored.push({ app, rank });
            }

            scored.sort((a, b) => {
                if (a.rank !== b.rank)
                    return a.rank - b.rank;
                return a.app.get_name().localeCompare(
                    b.app.get_name(),
                    undefined,
                    { sensitivity: 'base' }
                );
            });

            this._filteredApps = scored.map(entry => entry.app);
        }

        this._rebuildGrid();
    }

    _openUrlInDefaultBrowser(url) {
        this.close();
        try {
            Gio.AppInfo.launch_default_for_uri(url, null);
        } catch (e) {
            console.error(`[SlateOS] Failed to open URL ${url}: ${e.message}`);
        }
    }

    _searchWebInDefaultBrowser(query) {
        const trimmed = (query ?? '').trim();
        if (!trimmed)
            return;
        const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`;
        this._openUrlInDefaultBrowser(searchUrl);
    }

    _createWebActionCard({ title, subtitle, onActivate }) {
        const btn = new St.Button({
            style_class: 'slateos-apps-url-card',
            can_focus: true,
            track_hover: true,
            x_expand: true,
        });

        const hbox = new St.BoxLayout({
            style_class: 'slateos-apps-url-box',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const iconBadge = new St.Bin({
            style_class: 'slateos-apps-url-icon-badge',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                gicon: getDefaultBrowserGIcon(),
                icon_size: 20,
                style: '-st-icon-style: regular;',
            }),
        });

        const textCol = new St.BoxLayout({
            style_class: 'slateos-apps-url-text',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        textCol.add_child(new St.Label({
            style_class: 'slateos-apps-url-title',
            text: title,
            x_align: Clutter.ActorAlign.START,
        }));

        const subtitleLabel = new St.Label({
            style_class: 'slateos-apps-url-subtitle',
            text: subtitle,
            x_align: Clutter.ActorAlign.START,
        });
        subtitleLabel.clutter_text.set({
            ellipsize: Pango.EllipsizeMode.END,
            line_wrap: false,
            single_line_mode: true,
        });
        textCol.add_child(subtitleLabel);

        const enterHint = new St.Label({
            style_class: 'slateos-apps-url-hint',
            text: 'Enter ↵',
            y_align: Clutter.ActorAlign.CENTER,
        });

        hbox.add_child(iconBadge);
        hbox.add_child(textCol);
        hbox.add_child(enterHint);
        btn.set_child(hbox);

        btn.connect('clicked', onActivate);
        return btn;
    }

    _createUrlActionCard(url) {
        return this._createWebActionCard({
            title: 'Open URL in Default Browser',
            subtitle: url,
            onActivate: () => this._openUrlInDefaultBrowser(url),
        });
    }

    _createWebSearchCard(query) {
        return this._createWebActionCard({
            title: 'Search the Web in Default Browser',
            subtitle: query,
            onActivate: () => this._searchWebInDefaultBrowser(query),
        });
    }

    _rebuildGrid() {
        this._gridContainer.destroy_all_children();

        if (this._scrollView.vadjustment)
            this._scrollView.vadjustment.value = 0;

        const rawQuery = this._searchEntry.get_text().trim();
        const url = extractHttpsUrl(rawQuery);
        if (url)
            this._gridContainer.add_child(this._createUrlActionCard(url));

        if (this._filteredApps.length === 0) {
            if (url)
                return;

            if (rawQuery.length > 0) {
                this._gridContainer.add_child(this._createWebSearchCard(rawQuery));
                return;
            }

            const emptyLabel = new St.Label({
                style_class: 'slateos-apps-empty',
                text: 'No matching apps found',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
                y_expand: true,
            });
            this._gridContainer.add_child(emptyLabel);
            return;
        }

        let showRecent = false;
        try {
            showRecent = rawQuery.length === 0 &&
                Boolean(this._settings?.get_boolean('enable-recent-apps-strip'));
        } catch {
            showRecent = false;
        }

        if (showRecent) {
            const recentApps = this._getRecentApps();
            if (recentApps.length > 0) {
                const recentCard = new St.BoxLayout({
                    style_class: 'slateos-apps-recent-card',
                    orientation: Clutter.Orientation.VERTICAL,
                    x_expand: true,
                });

                recentCard.add_child(new St.Label({
                    style_class: 'slateos-apps-section-label',
                    text: 'RECENT & FREQUENT',
                    x_align: Clutter.ActorAlign.START,
                }));

                const recentRow = new St.BoxLayout({
                    style_class: 'slateos-apps-row',
                    orientation: Clutter.Orientation.HORIZONTAL,
                    x_expand: true,
                });
                recentRow.layout_manager.homogeneous = true;

                for (const app of recentApps)
                    recentRow.add_child(this._createAppTile(app));
                for (let pad = recentApps.length; pad < GRID_COLUMNS; pad++) {
                    recentRow.add_child(new St.Widget({
                        style_class: 'slateos-app-tile-spacer',
                        x_expand: true,
                    }));
                }

                recentCard.add_child(recentRow);
                this._gridContainer.add_child(recentCard);

                this._gridContainer.add_child(new St.Label({
                    style_class: 'slateos-apps-section-label all-apps',
                    text: 'ALL APPS',
                    x_align: Clutter.ActorAlign.START,
                }));
            }
        }

        for (let i = 0; i < this._filteredApps.length; i += GRID_COLUMNS) {
            const row = new St.BoxLayout({
                style_class: 'slateos-apps-row',
                orientation: Clutter.Orientation.HORIZONTAL,
                x_expand: true,
            });
            row.layout_manager.homogeneous = true;

            const slice = this._filteredApps.slice(i, i + GRID_COLUMNS);
            for (const app of slice)
                row.add_child(this._createAppTile(app));

            // Pad partial last row so tiles stay aligned in 6 equal columns
            for (let pad = slice.length; pad < GRID_COLUMNS; pad++) {
                row.add_child(new St.Widget({
                    style_class: 'slateos-app-tile-spacer',
                    x_expand: true,
                }));
            }

            this._gridContainer.add_child(row);
        }
    }

    _createAppTile(app) {
        const isCircular = Boolean(this._isCircularApp?.(app));
        const iconSize = isCircular ? LAUNCHER_CIRCULAR_SIZE : LAUNCHER_ICON_SIZE;

        const tile = new St.Button({
            style_class: 'slateos-app-tile',
            can_focus: true,
            track_hover: true,
            x_expand: true,
            y_align: Clutter.ActorAlign.START,
        });

        const content = new St.BoxLayout({
            style_class: 'slateos-app-tile-box',
            orientation: Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.START,
            x_expand: true,
        });

        const iconActor = app.create_icon_texture(iconSize);
        if (iconActor) {
            iconActor.set({
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
        }

        const iconBadge = new St.Bin({
            style_class: isCircular
                ? 'slateos-launcher-circular-icon'
                : 'slateos-launcher-icon-circle',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            child: iconActor,
        });
        iconBadge.set_pivot_point(0.5, 0.5);

        const label = new St.Label({
            style_class: 'slateos-app-tile-label',
            text: app.get_name(),
            x_align: Clutter.ActorAlign.CENTER,
        });
        label.clutter_text.set({
            ellipsize: Pango.EllipsizeMode.END,
            line_wrap: false,
            single_line_mode: true,
        });

        content.add_child(iconBadge);
        content.add_child(label);
        tile.set_child(content);

        tile.connect('button-press-event', (_actor, event) => {
            const btn = event.get_button();
            if (btn === 3) {
                this._openNativeAppMenu(tile, app);
                return Clutter.EVENT_STOP;
            }

            this._closeContextMenu();

            if (btn === 1 || btn === 2) {
                iconBadge.ease({
                    scale_x: 0.88,
                    scale_y: 0.88,
                    duration: 80,
                    mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                });
            }
            return Clutter.EVENT_PROPAGATE;
        });

        tile.connect('button-release-event', (_actor, event) => {
            const btn = event.get_button();
            if (btn === 3)
                return Clutter.EVENT_STOP;
            if (btn === 2) {
                this._recordAppLaunch(app);
                this.close();
                app.open_new_window(-1);
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        tile.connect('leave-event', () => {
            if (iconBadge.get_stage()) {
                iconBadge.ease({
                    scale_x: 1.0,
                    scale_y: 1.0,
                    duration: 160,
                    mode: Clutter.AnimationMode.EASE_OUT_BACK,
                });
            }
            return Clutter.EVENT_PROPAGATE;
        });

        tile.connect('clicked', () => {
            this._recordAppLaunch(app);
            this.close();
            app.activate();
        });

        return tile;
    }

    _closeContextMenu() {
        const menu = this._activeAppMenu;
        if (!menu)
            return;

        this._activeAppMenu = null;
        if (menu.isOpen)
            menu.close(BoxPointer.PopupAnimation.NONE);

        this._menuManager?.removeMenu(menu);
        menu.setApp(null);
        menu.destroy();
    }

    _openNativeAppMenu(tile, app) {
        this._closeContextMenu();
        if (!tile || !app || !this._menuManager)
            return;

        const menu = new AppMenu(tile, St.Side.BOTTOM, {
            favoritesSection: true,
            showSingleWindows: true,
        });
        menu.setApp(app);

        if (menu.box) {
            const bgHex = this._settings?.get_string('theme-mode') === 'light'
                ? '#f7f7f7'
                : '#1a1a1a';
            menu.box.set_style(`background-color: ${bgHex};`);
        }

        Main.uiGroup.add_child(menu.actor);
        this._menuManager.addMenu(menu);
        this._activeAppMenu = menu;

        const origFocusApp = Shell.WindowTracker.get_default().focus_app;
        menu.connect('open-state-changed', (_m, isOpen) => {
            if (isOpen)
                return;

            GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
                if (this._activeAppMenu === menu) {
                    this._activeAppMenu = null;
                    this._menuManager?.removeMenu(menu);
                    menu.setApp(null);
                    menu.destroy();
                }

                if (this._isOpen) {
                    const nextFocus = Shell.WindowTracker.get_default().focus_app;
                    if (nextFocus && nextFocus !== origFocusApp) {
                        this.close();
                    } else if (this._backdrop?.get_stage()) {
                        this._backdrop.grab_key_focus();
                        global.stage.set_key_focus(this._backdrop);
                    }
                }
                return GLib.SOURCE_REMOVE;
            });
        });

        menu.open(BoxPointer.PopupAnimation.FULL);
    }

    _positionPanel() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const dockHeight = this._getDockHeight?.() ?? Math.round(58 * scaleFactor);
        const topPanelHeight = Main.panel?.height ?? Math.round(32 * scaleFactor);
        const gapAboveDock = Math.round(12 * scaleFactor);
        const topMargin = Math.round(20 * scaleFactor);

        const panelWidth = Math.min(
            Math.round(700 * scaleFactor),
            Math.floor(monitor.width * 0.92)
        );
        const maxPanelHeight = Math.max(
            Math.round(280 * scaleFactor),
            monitor.height - dockHeight - topPanelHeight - gapAboveDock - topMargin
        );
        const panelHeight = Math.min(Math.round(640 * scaleFactor), maxPanelHeight);

        this._backdrop.set_position(monitor.x, monitor.y);
        this._backdrop.set_size(monitor.width, monitor.height);

        const panelX = Math.round((monitor.width - panelWidth) / 2);
        const panelY = monitor.height - dockHeight - gapAboveDock - panelHeight;

        this._panel.set_size(panelWidth, panelHeight);
        this._panel.set_position(panelX, Math.max(topPanelHeight + Math.round(8 * scaleFactor), panelY));
    }

    open() {
        if (this._isOpen)
            return;

        if (Main.overview.visible)
            Main.overview.hide();

        this._isOpen = true;
        this._superKeyDown = false;
        this._superComboUsed = false;

        if (this._searchEntry.get_text().length > 0) {
            this._searchEntry.set_text('');
            this._searchEntry.secondary_icon = null;
        }

        if (this._gridDirty) {
            this._updateFilter();
        } else if (this._scrollView.vadjustment) {
            this._scrollView.vadjustment.value = 0;
        }

        if (this._searchIcon)
            this._searchIcon.gicon = getDefaultBrowserGIcon();

        this.applyTransparency();
        this._positionPanel();

        this._backdrop.show();
        Main.uiGroup.set_child_above_sibling(this._backdrop, null);

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._panel.remove_all_transitions();
        this._panel.opacity = 0;
        this._panel.translation_y = Math.round(16 * scaleFactor);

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
            duration: 180,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        this._backdrop.grab_key_focus();
        global.stage.set_key_focus(this._backdrop);

        this._onOpenChanged?.(true);
    }

    close({ immediate = false } = {}) {
        this._closeContextMenu();

        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._superKeyDown = false;
        this._superComboUsed = false;

        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }

        this._onOpenChanged?.(false);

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
            translation_y: Math.round(12 * scaleFactor),
            duration: 120,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._isOpen && this._backdrop)
                    this._backdrop.hide();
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
        this._closeContextMenu();

        if (this._usageSaveId) {
            GLib.Source.remove(this._usageSaveId);
            this._usageSaveId = 0;
            this._flushUsageToDisk();
        }

        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }

        this._isOpen = false;

        Shell.AppSystem.get_default().disconnectObject(this);

        if (this._backdrop) {
            this._backdrop.destroy();
            this._backdrop = null;
            this._panel = null;
        }

        this._menuManager = null;

        this._allApps = [];
        this._filteredApps = [];
        this._settings = null;
        this._isCircularApp = null;
        this._getDockHeight = null;
        this._onOpenChanged = null;
        this._onSuperTap = null;
    }
}
