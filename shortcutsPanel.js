import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const MODIFIER_LABELS = {
    primary: 'Ctrl',
    control: 'Ctrl',
    ctrl: 'Ctrl',
    alt: 'Alt',
    mod1: 'Alt',
    shift: 'Shift',
    super: 'Super',
    mod4: 'Super',
    meta: 'Super',
    hyper: 'Hyper',
};

const KEY_LABELS = {
    space: 'Space',
    return: 'Enter',
    kp_enter: 'Enter',
    escape: 'Esc',
    backspace: 'Backspace',
    delete: 'Delete',
    tab: 'Tab',
    iso_left_tab: 'Tab',
    left: '←',
    right: '→',
    up: '↑',
    down: '↓',
    prior: 'Page Up',
    page_up: 'Page Up',
    next: 'Page Down',
    page_down: 'Page Down',
    home: 'Home',
    end: 'End',
    insert: 'Insert',
    print: 'Print',
    sys_req: 'SysRq',
    pause: 'Pause',
    grave: '`',
    above_tab: '`',
    asciitilde: '~',
    minus: '-',
    equal: '=',
    plus: '+',
    underscore: '_',
    bracketleft: '[',
    bracketright: ']',
    backslash: '\\',
    semicolon: ';',
    apostrophe: "'",
    comma: ',',
    period: '.',
    slash: '/',
    question: '?',
    exclam: '!',
    at: '@',
    numbersign: '#',
    dollar: '$',
    percent: '%',
    asciicircum: '^',
    ampersand: '&',
    asterisk: '*',
    parenleft: '(',
    parenright: ')',
    audiomute: 'Mute',
    audiolowervolume: 'Vol −',
    audioraisevolume: 'Vol +',
    audiomicmute: 'Mic Mute',
    audioplay: 'Play',
    audiopause: 'Pause',
    audiostop: 'Stop',
    audionext: 'Next Track',
    audioprev: 'Prev Track',
    audiorewind: 'Rewind',
    audioforward: 'Forward',
    audiorepeat: 'Repeat',
    audiorandomplay: 'Shuffle',
    monbrightnessup: 'Bright +',
    monbrightnessdown: 'Bright −',
    kbdbrightnessup: 'Kbd Bright +',
    kbdbrightnessdown: 'Kbd Bright −',
    kbdlightonoff: 'Kbd Light',
    screensaver: 'Lock',
    sleep: 'Sleep',
    suspend: 'Suspend',
    hibernate: 'Hibernate',
    poweroff: 'Power Off',
    calculator: 'Calculator',
    mail: 'Mail',
    www: 'Browser',
    homepage: 'Home',
    explorer: 'Files',
    search: 'Search',
    eject: 'Eject',
    touchpadtoggle: 'Touchpad',
    touchpadon: 'Touchpad On',
    touchpadoff: 'Touchpad Off',
    wlan: 'Wi-Fi',
    bluetooth: 'Bluetooth',
    rfkill: 'Airplane',
    display: 'Display',
    rotationlocktoggle: 'Rotation Lock',
    tools: 'Settings',
    battery: 'Battery',
};

const SYSTEM_SCHEMA_SOURCES = [
    {
        schemaId: 'org.gnome.shell.keybindings',
        category: 'GNOME Shell',
    },
    {
        schemaId: 'org.gnome.desktop.wm.keybindings',
        category: 'Windows & Workspaces',
    },
    {
        schemaId: 'org.gnome.mutter.keybindings',
        category: 'Window Tiling & Display',
    },
    {
        schemaId: 'org.gnome.mutter.wayland.keybindings',
        category: 'Wayland & Compositor',
    },
    {
        schemaId: 'org.gnome.settings-daemon.plugins.media-keys',
        category: 'Media, System & Launchers',
        mergeStatic: true,
        skipKeys: new Set(['custom-keybindings', 'volume-step']),
    },
    {
        schemaId: 'org.gnome.desktop.a11y.keyboard',
        category: 'Accessibility',
    },
];

function isValidAccel(accel) {
    if (!accel || typeof accel !== 'string')
        return false;
    const trimmed = accel.trim();
    if (!trimmed)
        return false;
    const lower = trimmed.toLowerCase();
    return lower !== 'disabled' && lower !== 'none';
}

function formatKeyName(rawKey) {
    if (!rawKey)
        return '';

    let clean = rawKey.trim();
    if (/^XF86/i.test(clean))
        clean = clean.slice(4);
    if (/^0x[0-9a-f]+$/i.test(clean))
        return clean.toUpperCase();

    const lower = clean.toLowerCase();
    if (KEY_LABELS[lower])
        return KEY_LABELS[lower];

    if (/^f\d{1,2}$/i.test(clean))
        return clean.toUpperCase();

    if (clean.length === 1)
        return clean.toUpperCase();

    return clean
        .replace(/_/g, ' ')
        .replace(/([a-z])([A-Z])/g, '$1 $2')
        .replace(/\b\w/g, ch => ch.toUpperCase());
}

function parseAcceleratorToCaps(accel) {
    if (!isValidAccel(accel))
        return [];

    const trimmed = accel.trim();
    const caps = [];
    const seenMods = new Set();
    let rest = trimmed;

    const modRegex = /<([^>]+)>/g;
    let match;
    let lastEnd = 0;
    while ((match = modRegex.exec(trimmed)) !== null) {
        const modKey = match[1].trim().toLowerCase();
        const modLabel = MODIFIER_LABELS[modKey] ?? formatKeyName(match[1]);
        if (modLabel && !seenMods.has(modLabel)) {
            seenMods.add(modLabel);
            caps.push(modLabel);
        }
        lastEnd = modRegex.lastIndex;
    }

    rest = trimmed.slice(lastEnd).trim();
    if (rest) {
        const lowerRest = rest.toLowerCase();
        if (lowerRest === 'iso_left_tab' && !seenMods.has('Shift')) {
            seenMods.add('Shift');
            caps.push('Shift');
        }
        const keyLabel = formatKeyName(rest);
        if (keyLabel)
            caps.push(keyLabel);
    }

    return caps;
}

function formatAccelInline(accel) {
    const caps = parseAcceleratorToCaps(accel);
    return caps.length > 0 ? caps.join(' + ') : '';
}

function humanizeKeyId(keyName) {
    return (keyName ?? '')
        .replace(/-static$/, '')
        .replace(/[-_]+/g, ' ')
        .replace(/\b\w/g, ch => ch.toUpperCase())
        .trim();
}

function cleanSummary(summary, fallbackKey) {
    const raw = (summary ?? '').trim();
    if (!raw)
        return humanizeKeyId(fallbackKey);
    return raw.replace(/\.$/, '');
}

function readBindingsFromSettings(settings, schema, keyName) {
    try {
        const schemaKey = schema.get_key(keyName);
        const typeStr = schemaKey.get_value_type().dup_string();
        if (typeStr === 'as')
            return settings.get_strv(keyName).filter(isValidAccel);
        if (typeStr === 's') {
            const val = settings.get_string(keyName);
            return isValidAccel(val) ? [val] : [];
        }
    } catch {
        // Ignore unreadable keys
    }
    return [];
}

function dedupeCapGroups(capGroups) {
    const seen = new Set();
    const out = [];
    for (const caps of capGroups) {
        if (!caps || caps.length === 0)
            continue;
        const sig = caps.join('+').toLowerCase();
        if (seen.has(sig))
            continue;
        seen.add(sig);
        out.push(caps);
    }
    return out;
}

export class KeyboardShortcutsPanel {
    constructor({ settings, onToggleShortcut }) {
        this._settings = settings;
        this._onToggleShortcut = onToggleShortcut;

        this._isOpen = false;
        this._grab = null;
        this._activeTab = 'slateos'; // 'slateos' | 'system'

        this._slateosItems = [];
        this._systemItems = [];
        this._tabButtons = {};

        this._buildUI();
    }

    get isOpen() {
        return this._isOpen;
    }

    _getPrimaryShortcutLabel(key, fallback) {
        try {
            const arr = this._settings?.get_strv(key) ?? [];
            const first = arr.find(isValidAccel);
            if (first) {
                const formatted = formatAccelInline(first);
                if (formatted)
                    return formatted;
            }
        } catch {
            // Fall through to fallback
        }
        return fallback;
    }

    _buildUI() {
        this._backdrop = new St.Widget({
            name: 'slateOSShortcutsBackdrop',
            style_class: 'slateos-shortcuts-backdrop',
            reactive: true,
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
            if (event.type() !== Clutter.EventType.KEY_PRESS)
                return Clutter.EVENT_PROPAGATE;

            const symbol = event.get_key_symbol();
            const state = event.get_state();
            const hasSuper = Boolean(
                (state & Clutter.ModifierType.SUPER_MASK) ||
                (state & Clutter.ModifierType.MOD4_MASK)
            );
            const hasAlt = Boolean(state & Clutter.ModifierType.MOD1_MASK);

            if (hasSuper && hasAlt && (symbol === Clutter.KEY_z || symbol === Clutter.KEY_Z)) {
                this._onToggleShortcut?.();
                return Clutter.EVENT_STOP;
            }

            if (symbol === Clutter.KEY_Escape) {
                if (this._searchEntry.get_text().length > 0) {
                    this._searchEntry.set_text('');
                    this._searchEntry.grab_key_focus();
                    global.stage.set_key_focus(this._searchEntry.clutter_text);
                } else {
                    this.close();
                }
                return Clutter.EVENT_STOP;
            }

            if (symbol === Clutter.KEY_Tab || symbol === Clutter.KEY_ISO_Left_Tab) {
                this._setActiveTab(this._activeTab === 'slateos' ? 'system' : 'slateos');
                return Clutter.EVENT_STOP;
            }

            return Clutter.EVENT_PROPAGATE;
        });

        this._panel = new St.BoxLayout({
            name: 'slateOSShortcutsPanel',
            style_class: 'slateos-shortcuts-panel',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
        });

        // Header bar
        const header = new St.BoxLayout({
            style_class: 'slateos-shortcuts-header',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const titleCol = new St.BoxLayout({
            style_class: 'slateos-shortcuts-title-col',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        titleCol.add_child(new St.Label({
            style_class: 'slateos-shortcuts-title',
            text: 'Keyboard Shortcuts',
            x_align: Clutter.ActorAlign.START,
        }));

        this._subtitleLabel = new St.Label({
            style_class: 'slateos-shortcuts-subtitle',
            text: 'Loading registered shortcuts…',
            x_align: Clutter.ActorAlign.START,
        });
        titleCol.add_child(this._subtitleLabel);

        this._shortcutChip = new St.Label({
            style_class: 'slateos-shortcuts-shortcut',
            text: this._getPrimaryShortcutLabel('toggle-shortcuts-panel-shortcut', 'Super + Alt + Z'),
            y_align: Clutter.ActorAlign.CENTER,
        });

        const closeBtn = new St.Button({
            style_class: 'slateos-shortcuts-close',
            can_focus: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                icon_name: 'window-close-symbolic',
                icon_size: 16,
            }),
        });
        closeBtn.connect('clicked', () => this.close());

        header.add_child(titleCol);
        header.add_child(this._shortcutChip);
        header.add_child(closeBtn);
        this._panel.add_child(header);

        // Toolbar: search filter + SlateOS / System tabs
        const toolbar = new St.BoxLayout({
            style_class: 'slateos-shortcuts-toolbar',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._clearIcon = new St.Icon({
            style_class: 'slateos-shortcuts-search-icon',
            icon_name: 'edit-clear-symbolic',
            icon_size: 14,
        });

        this._searchEntry = new St.Entry({
            style_class: 'slateos-shortcuts-search',
            hint_text: 'Filter shortcuts by action, category, or key…',
            can_focus: true,
            track_hover: true,
            x_expand: true,
            primary_icon: new St.Icon({
                style_class: 'slateos-shortcuts-search-icon',
                icon_name: 'edit-find-symbolic',
                icon_size: 15,
            }),
        });

        this._searchEntry.connect('secondary-icon-clicked', () => {
            this._searchEntry.set_text('');
            this._searchEntry.grab_key_focus();
            global.stage.set_key_focus(this._searchEntry.clutter_text);
        });

        this._searchEntry.clutter_text.connect('text-changed', () => {
            const hasText = this._searchEntry.get_text().length > 0;
            this._searchEntry.secondary_icon = hasText ? this._clearIcon : null;
            this._renderList();
        });

        const tabsBox = new St.BoxLayout({
            style_class: 'slateos-shortcuts-tabs',
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
        });

        for (const [id, label] of [
            ['slateos', 'SlateOS'],
            ['system', 'System'],
        ]) {
            const btn = new St.Button({
                style_class: 'slateos-shortcuts-tab',
                label,
                can_focus: true,
                track_hover: true,
            });
            btn.connect('clicked', () => this._setActiveTab(id));
            this._tabButtons[id] = btn;
            tabsBox.add_child(btn);
        }
        this._syncTabStyles();

        toolbar.add_child(this._searchEntry);
        toolbar.add_child(tabsBox);
        this._panel.add_child(toolbar);

        // Scrollable categorized shortcut list
        this._scrollView = new St.ScrollView({
            style_class: 'slateos-shortcuts-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: false,
            enable_mouse_scrolling: true,
            x_expand: true,
            y_expand: true,
        });

        this._listBox = new St.BoxLayout({
            style_class: 'slateos-shortcuts-list',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        this._scrollView.set_child(this._listBox);
        this._panel.add_child(this._scrollView);

        // Footer hint
        this._statusLabel = new St.Label({
            style_class: 'slateos-shortcuts-status',
            text: 'Press Tab to switch tabs  ·  Esc to close',
            x_align: Clutter.ActorAlign.START,
        });
        this._panel.add_child(this._statusLabel);

        this._backdrop.add_child(this._panel);
        Main.uiGroup.add_child(this._backdrop);

        this.applyTransparency();
    }

    _syncTabStyles() {
        for (const [id, btn] of Object.entries(this._tabButtons)) {
            if (id === this._activeTab)
                btn.add_style_class_name('active');
            else
                btn.remove_style_class_name('active');
        }
    }

    _setActiveTab(tabId) {
        if (this._activeTab === tabId)
            return;
        this._activeTab = tabId;
        this._syncTabStyles();
        if (this._scrollView?.vadjustment)
            this._scrollView.vadjustment.value = 0;
        this._renderList();
    }

    _collectSlateOSShortcuts() {
        const readKeyCaps = (key, fallbackCaps) => {
            try {
                const raw = this._settings?.get_strv(key) ?? [];
                const parsed = dedupeCapGroups(raw.map(parseAcceleratorToCaps));
                if (parsed.length > 0)
                    return parsed;
            } catch {
                // Fall back to default caps
            }
            return fallbackCaps;
        };

        return [
            {
                category: 'Launcher & Workspaces',
                title: 'Toggle Apps Panel',
                detail: 'Open the searchable apps launcher or dismiss the active SlateOS panel',
                capGroups: [['Super']],
            },
            {
                category: 'Launcher & Workspaces',
                title: 'Open Workspaces View',
                detail: 'Double-tap Super to switch between workspaces',
                capGroups: [['Super × 2']],
            },
            {
                category: 'Launcher & Workspaces',
                title: 'Clear Search / Close Panel',
                detail: 'Clear the active search filter, or close the open panel',
                capGroups: [['Esc']],
            },
            {
                category: 'Panels & Utilities',
                title: 'System Capacity Monitor',
                detail: 'Live CPU, RAM, SSD, and GPU usage dashboard',
                capGroups: readKeyCaps('toggle-system-monitor-shortcut', [['Super', 'C']]),
            },
            {
                category: 'Panels & Utilities',
                title: 'File Search & Inline Calculator',
                detail: 'Search home files, calculate math, and convert units',
                capGroups: readKeyCaps('toggle-file-search-shortcut', [['Super', 'Alt', 'Space']]),
            },
            {
                category: 'Panels & Utilities',
                title: 'Task Manager',
                detail: 'View and terminate running foreground and background tasks',
                capGroups: readKeyCaps('toggle-task-manager-shortcut', [['Super', 'T']]),
            },
            {
                category: 'Panels & Utilities',
                title: 'Clipboard History',
                detail: 'Search, pin, and re-copy recent clipboard snippets',
                capGroups: readKeyCaps('toggle-clipboard-shortcut', [['Super', 'Alt', 'V']]),
            },
            {
                category: 'Panels & Utilities',
                title: 'File Converter Pinwheel',
                detail: 'Drag or copy a file and press to convert its format at the cursor',
                capGroups: readKeyCaps('toggle-file-converter-shortcut', [['Super', 'X']]),
            },
            {
                category: 'Panels & Utilities',
                title: 'Keyboard Shortcuts Panel',
                detail: 'Open this SlateOS & System keyboard shortcuts reference',
                capGroups: readKeyCaps('toggle-shortcuts-panel-shortcut', [['Super', 'Alt', 'Z']]),
            },
            {
                category: 'Panels & Utilities',
                title: 'Power Options Panel',
                detail: 'Suspend, Restart, Power Off, and Log Out menu',
                capGroups: readKeyCaps('toggle-power-menu-shortcut', [['Ctrl', 'Alt', 'Delete']]),
            },
            {
                category: 'Panel Actions',
                title: 'Reveal Result in Files',
                detail: 'Inside File Search, open the selected item’s containing folder',
                capGroups: [['Shift', 'Enter']],
            },
            {
                category: 'Panel Actions',
                title: 'Force Kill Process (SIGKILL)',
                detail: 'Inside Task Manager, hold Shift while clicking End',
                capGroups: [['Shift', 'Click End']],
            },
            {
                category: 'Panel Actions',
                title: 'Quick Share Drop-Down',
                detail: 'Drag any file to the top edge of the screen to share with nearby Android devices',
                capGroups: [['Drag to Top Edge']],
            },
        ];
    }

    _collectSystemShortcuts() {
        const schemaSource = Gio.SettingsSchemaSource.get_default();
        if (!schemaSource)
            return [];

        const items = [];

        // 1. User-defined Custom Shortcuts from GNOME Settings
        try {
            const mediaSchema = schemaSource.lookup('org.gnome.settings-daemon.plugins.media-keys', true);
            const customSchema = schemaSource.lookup(
                'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding',
                true
            );
            if (mediaSchema && customSchema && mediaSchema.has_key('custom-keybindings')) {
                const mediaSettings = new Gio.Settings({ settings_schema: mediaSchema });
                const paths = mediaSettings.get_strv('custom-keybindings') ?? [];
                for (const path of paths) {
                    if (!path)
                        continue;
                    try {
                        const customSettings = new Gio.Settings({
                            settings_schema: customSchema,
                            path,
                        });
                        const binding = customSettings.get_string('binding');
                        if (!isValidAccel(binding))
                            continue;
                        const capGroups = dedupeCapGroups([parseAcceleratorToCaps(binding)]);
                        if (capGroups.length === 0)
                            continue;
                        const name = (customSettings.get_string('name') ?? '').trim() || 'Custom Shortcut';
                        const command = (customSettings.get_string('command') ?? '').trim();
                        items.push({
                            category: 'Custom Shortcuts',
                            title: name,
                            detail: command,
                            capGroups,
                        });
                    } catch {
                        // Skip malformed custom shortcut entry
                    }
                }
            }
        } catch {
            // Ignore custom keybinding read failures
        }

        // 2. Built-in GNOME / Mutter / Settings Daemon shortcut schemas
        for (const src of SYSTEM_SCHEMA_SOURCES) {
            let schema;
            let settings;
            try {
                schema = schemaSource.lookup(src.schemaId, true);
                if (!schema)
                    continue;
                settings = new Gio.Settings({ settings_schema: schema });
            } catch {
                continue;
            }

            const keyNames = schema.list_keys();
            const mergedByBase = new Map();

            for (const keyName of keyNames) {
                if (src.skipKeys?.has(keyName))
                    continue;

                const schemaKey = schema.get_key(keyName);
                const typeStr = schemaKey.get_value_type().dup_string();
                if (typeStr !== 'as' && typeStr !== 's')
                    continue;

                const bindings = readBindingsFromSettings(settings, schema, keyName);
                if (bindings.length === 0)
                    continue;

                const capGroups = dedupeCapGroups(bindings.map(parseAcceleratorToCaps));
                if (capGroups.length === 0)
                    continue;

                const baseKey = src.mergeStatic && keyName.endsWith('-static')
                    ? keyName.slice(0, -7)
                    : keyName;
                const isStatic = src.mergeStatic && keyName.endsWith('-static');

                const existing = mergedByBase.get(baseKey);
                if (existing) {
                    existing.capGroups = dedupeCapGroups([...existing.capGroups, ...capGroups]);
                    if (!isStatic && !existing.hasNonStaticTitle) {
                        existing.title = cleanSummary(schemaKey.get_summary(), baseKey);
                        existing.hasNonStaticTitle = true;
                    }
                } else {
                    mergedByBase.set(baseKey, {
                        category: src.category,
                        title: cleanSummary(schemaKey.get_summary(), baseKey),
                        detail: '',
                        capGroups,
                        hasNonStaticTitle: !isStatic,
                    });
                }
            }

            const categoryItems = [...mergedByBase.values()].sort((a, b) =>
                a.title.localeCompare(b.title, undefined, { sensitivity: 'base' })
            );
            for (const item of categoryItems) {
                items.push({
                    category: item.category,
                    title: item.title,
                    detail: item.detail,
                    capGroups: item.capGroups,
                });
            }
        }

        return items;
    }

    _refreshShortcuts() {
        this._slateosItems = this._collectSlateOSShortcuts();
        this._systemItems = this._collectSystemShortcuts();
        this._shortcutChip.text = this._getPrimaryShortcutLabel(
            'toggle-shortcuts-panel-shortcut',
            'Super + Alt + Z'
        );
        this._subtitleLabel.text =
            `${this._slateosItems.length} SlateOS shortcuts  ·  ${this._systemItems.length} System shortcuts`;
    }

    _matchesFilter(item, queryLower) {
        if (!queryLower)
            return true;
        if (item.title.toLowerCase().includes(queryLower))
            return true;
        if (item.category.toLowerCase().includes(queryLower))
            return true;
        if (item.detail && item.detail.toLowerCase().includes(queryLower))
            return true;
        for (const caps of item.capGroups) {
            if (caps.join(' + ').toLowerCase().includes(queryLower))
                return true;
        }
        return false;
    }

    _createKeycapsActor(capGroups) {
        const container = new St.BoxLayout({
            style_class: 'slateos-shortcuts-keys',
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.END,
        });

        const shownGroups = capGroups.slice(0, 2);
        for (let g = 0; g < shownGroups.length; g++) {
            if (g > 0) {
                container.add_child(new St.Label({
                    style_class: 'slateos-shortcuts-key-or',
                    text: 'or',
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }

            const groupBox = new St.BoxLayout({
                style_class: 'slateos-shortcuts-key-combo',
                orientation: Clutter.Orientation.HORIZONTAL,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const caps = shownGroups[g];
            for (let i = 0; i < caps.length; i++) {
                if (i > 0) {
                    groupBox.add_child(new St.Label({
                        style_class: 'slateos-shortcuts-key-plus',
                        text: '+',
                        y_align: Clutter.ActorAlign.CENTER,
                    }));
                }
                groupBox.add_child(new St.Label({
                    style_class: 'slateos-shortcuts-keycap',
                    text: caps[i],
                    y_align: Clutter.ActorAlign.CENTER,
                }));
            }

            container.add_child(groupBox);
        }

        return container;
    }

    _createShortcutRow(item) {
        const row = new St.BoxLayout({
            style_class: 'slateos-shortcuts-row',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const textCol = new St.BoxLayout({
            style_class: 'slateos-shortcuts-row-text',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const titleLbl = new St.Label({
            style_class: 'slateos-shortcuts-row-title',
            text: item.title,
            x_align: Clutter.ActorAlign.START,
        });
        titleLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
        textCol.add_child(titleLbl);

        if (item.detail) {
            const detailLbl = new St.Label({
                style_class: 'slateos-shortcuts-row-detail',
                text: item.detail,
                x_align: Clutter.ActorAlign.START,
            });
            detailLbl.clutter_text.ellipsize = Pango.EllipsizeMode.END;
            textCol.add_child(detailLbl);
        }

        row.add_child(textCol);
        row.add_child(this._createKeycapsActor(item.capGroups));
        return row;
    }

    _renderList() {
        this._listBox.destroy_all_children();

        const sourceItems = this._activeTab === 'slateos'
            ? this._slateosItems
            : this._systemItems;
        const queryLower = this._searchEntry.get_text().trim().toLowerCase();
        const filtered = sourceItems.filter(item => this._matchesFilter(item, queryLower));

        if (filtered.length === 0) {
            const emptyMsg = queryLower
                ? `No ${this._activeTab === 'slateos' ? 'SlateOS' : 'System'} shortcuts match "${queryLower}"`
                : 'No registered shortcuts found';
            this._listBox.add_child(new St.Label({
                style_class: 'slateos-shortcuts-empty',
                text: emptyMsg,
                x_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
            }));
        } else {
            // Preserve category order
            const grouped = new Map();
            for (const item of filtered) {
                if (!grouped.has(item.category))
                    grouped.set(item.category, []);
                grouped.get(item.category).push(item);
            }

            for (const [category, catItems] of grouped.entries()) {
                this._listBox.add_child(new St.Label({
                    style_class: 'slateos-shortcuts-section',
                    text: `${category.toUpperCase()} (${catItems.length})`,
                    x_align: Clutter.ActorAlign.START,
                }));

                for (const item of catItems)
                    this._listBox.add_child(this._createShortcutRow(item));
            }
        }

        const tabName = this._activeTab === 'slateos' ? 'SlateOS' : 'System';
        this._statusLabel.text = queryLower
            ? `Showing ${filtered.length} of ${sourceItems.length} ${tabName} shortcuts  ·  Tab to switch tabs  ·  Esc to clear`
            : `${sourceItems.length} ${tabName} shortcuts  ·  Tab to switch tabs  ·  Esc to close`;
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
            `background-color: rgba(${rgb}, ${alpha.toFixed(2)});`
        );
    }

    _positionPanel() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const panelWidth = Math.min(
            Math.round(720 * scaleFactor),
            Math.floor(monitor.width * 0.92)
        );
        const panelHeight = Math.min(
            Math.round(600 * scaleFactor),
            Math.floor(monitor.height * 0.82)
        );

        this._backdrop.set_position(monitor.x, monitor.y);
        this._backdrop.set_size(monitor.width, monitor.height);

        this._panel.set_size(panelWidth, panelHeight);
        const targetX = Math.round((monitor.width - panelWidth) / 2);
        const targetY = Math.round((monitor.height - panelHeight) / 2);
        this._panel.set_position(targetX, targetY);
    }

    open() {
        if (this._isOpen)
            return;

        this._isOpen = true;
        this._searchEntry.set_text('');
        this._searchEntry.secondary_icon = null;
        if (this._scrollView?.vadjustment)
            this._scrollView.vadjustment.value = 0;

        this._refreshShortcuts();
        this._renderList();
        this.applyTransparency();
        this._positionPanel();

        this._backdrop.show();
        Main.uiGroup.set_child_above_sibling(this._backdrop, null);

        this._panel.set_pivot_point(0.5, 0.5);
        this._panel.remove_all_transitions();
        this._panel.opacity = 0;
        this._panel.scale_x = 0.94;
        this._panel.scale_y = 0.94;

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
            scale_x: 1.0,
            scale_y: 1.0,
            duration: 180,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        this._searchEntry.grab_key_focus();
        global.stage.set_key_focus(this._searchEntry.clutter_text);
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
            this._panel.scale_x = 1.0;
            this._panel.scale_y = 1.0;
            this._backdrop?.hide();
            return;
        }

        this._panel.ease({
            opacity: 0,
            scale_x: 0.96,
            scale_y: 0.96,
            duration: 130,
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
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }

        this._isOpen = false;

        if (this._backdrop) {
            this._backdrop.destroy();
            this._backdrop = null;
            this._panel = null;
        }

        this._slateosItems = [];
        this._systemItems = [];
        this._tabButtons = {};
    }
}
