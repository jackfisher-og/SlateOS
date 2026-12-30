import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';

import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const MODIFIER_KEYS = new Set([
    Gdk.KEY_Shift_L, Gdk.KEY_Shift_R,
    Gdk.KEY_Control_L, Gdk.KEY_Control_R,
    Gdk.KEY_Alt_L, Gdk.KEY_Alt_R,
    Gdk.KEY_Super_L, Gdk.KEY_Super_R,
    Gdk.KEY_Meta_L, Gdk.KEY_Meta_R,
    Gdk.KEY_Hyper_L, Gdk.KEY_Hyper_R,
    Gdk.KEY_ISO_Level3_Shift,
    Gdk.KEY_Caps_Lock,
]);

const TIME_SLOTS = [];
for (let h = 0; h < 24; h++) {
    for (const m of [0, 30]) {
        TIME_SLOTS.push(
            `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
        );
    }
}

export default class SlateOSPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const signalIds = [];

        // ====================================================================
        // Page 1: Appearance
        // ====================================================================
        const appearancePage = new Adw.PreferencesPage({
            title: 'Appearance',
            icon_name: 'applications-graphics-symbolic',
        });
        window.add(appearancePage);

        const dockGroup = new Adw.PreferencesGroup({
            title: 'Dock & Top Bar',
            description: 'Customize the dock layout, auto-hide behavior, spacing, previews, and top bar styling.',
        });
        appearancePage.add(dockGroup);

        const resetButton = new Gtk.Button({
            label: 'Reset',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Reset appearance settings to defaults',
        });
        resetButton.connect('clicked', () => {
            settings.reset('dock-mode');
            settings.reset('auto-hide-dock');
            settings.reset('dock-transparency');
            settings.reset('enable-panel-blur');
            settings.reset('icon-gap');
            settings.reset('enable-window-previews');
            settings.reset('enable-recent-apps-strip');
            settings.reset('topbar-pills');
            settings.reset('accent-mode');
            settings.reset('theme-mode');
            settings.reset('auto-theme-schedule');
            settings.reset('theme-light-start');
            settings.reset('theme-dark-start');
        });
        dockGroup.set_header_suffix(resetButton);

        this._addComboRow({
            group: dockGroup,
            settings,
            signalIds,
            key: 'dock-mode',
            title: 'Dock Layout',
            subtitle: 'Full spans the screen width; Floating renders a pill 10px above the bottom',
            values: ['full', 'floating'],
            labels: ['Full', 'Floating'],
        });

        this._addSwitchRow({
            group: dockGroup,
            settings,
            signalIds,
            key: 'auto-hide-dock',
            title: 'Auto Hide Dock',
            subtitle: 'Hide the dock when a window is maximized so apps use more screen space; move cursor to the bottom edge to reveal',
        });

        this._addSliderRow({
            group: dockGroup,
            settings,
            signalIds,
            key: 'dock-transparency',
            title: 'Dock Transparency',
            subtitle: '0% is solid, 100% is fully transparent',
            min: 0,
            max: 100,
            step: 1,
            pageStep: 10,
            formatValue: value => `${value}%`,
        });

        this._addSwitchRow({
            group: dockGroup,
            settings,
            signalIds,
            key: 'enable-panel-blur',
            title: 'Frosted-Glass Panel Blur',
            subtitle: 'Apply subtle background blur behind translucent panels, Quick Settings, Date Menu, and dock',
        });

        this._addSliderRow({
            group: dockGroup,
            settings,
            signalIds,
            key: 'icon-gap',
            title: 'Icon Gap',
            subtitle: 'Space between app icons in the dock',
            min: 0,
            max: 48,
            step: 1,
            pageStep: 4,
            formatValue: value => `${value} px`,
        });

        this._addSwitchRow({
            group: dockGroup,
            settings,
            signalIds,
            key: 'enable-window-previews',
            title: 'Dock Hover Window Previews',
            subtitle: 'Show live window thumbnails with close buttons when hovering open apps',
        });

        this._addSwitchRow({
            group: dockGroup,
            settings,
            signalIds,
            key: 'topbar-pills',
            title: 'Top Bar Pill Clusters',
            subtitle: 'Wrap desktop top bar buttons in translucent pills until a window is maximized',
        });

        this._addSwitchRow({
            group: dockGroup,
            settings,
            signalIds,
            key: 'enable-recent-apps-strip',
            title: 'Recent Apps Strip in Apps Panel',
            subtitle: 'Show a quick-launch row of your 6 most-used apps at the top of the Apps Panel',
        });

        // Material You Accent group
        const accentGroup = new Adw.PreferencesGroup({
            title: 'Material You Accent',
            description: 'Dynamically extract a pastel accent from your active wallpaper or choose a preset Google palette.',
        });
        appearancePage.add(accentGroup);

        this._addComboRow({
            group: accentGroup,
            settings,
            signalIds,
            key: 'accent-mode',
            title: 'Accent Color',
            subtitle: 'Applies across Quick Settings, OSDs, dialogs, panels, Lock Screen, and GTK4 apps',
            values: ['auto', 'lavender', 'blue', 'sage', 'peach', 'rose'],
            labels: [
                'Auto (Wallpaper)',
                'Lavender',
                'Pixel Blue',
                'Sage Green',
                'Peach',
                'Rose',
            ],
        });

        // System Theme group
        const themeGroup = new Adw.PreferencesGroup({
            title: 'System Theme',
            description: 'Switch SlateOS surfaces and GNOME apps between Dark (#1a1a1a) and Light (#F7F7F7) themes (reopen running GTK apps to fully refresh).',
        });
        appearancePage.add(themeGroup);

        this._addComboRow({
            group: themeGroup,
            settings,
            signalIds,
            key: 'theme-mode',
            title: 'Theme',
            subtitle: 'Applies Light (#F7F7F7) or Dark (#1A1A1A) styling across the dock, top bar, panels, and apps',
            values: ['dark', 'light'],
            labels: ['Dark', 'Light'],
        });

        this._addSwitchRow({
            group: themeGroup,
            settings,
            signalIds,
            key: 'auto-theme-schedule',
            title: 'Auto Schedule Light / Dark',
            subtitle: 'Automatically switch between Light and Dark themes on a daily schedule',
        });

        const lightStartRow = this._addComboRow({
            group: themeGroup,
            settings,
            signalIds,
            key: 'theme-light-start',
            title: 'Light Theme Starts',
            subtitle: 'Local time to switch automatically to Light (#F7F7F7)',
            values: TIME_SLOTS,
            labels: TIME_SLOTS,
        });

        const darkStartRow = this._addComboRow({
            group: themeGroup,
            settings,
            signalIds,
            key: 'theme-dark-start',
            title: 'Dark Theme Starts',
            subtitle: 'Local time to switch automatically to Dark (#1A1A1A)',
            values: TIME_SLOTS,
            labels: TIME_SLOTS,
        });

        const syncScheduleSensitivity = () => {
            const on = settings.get_boolean('auto-theme-schedule');
            lightStartRow.sensitive = on;
            darkStartRow.sensitive = on;
        };
        syncScheduleSensitivity();
        signalIds.push(settings.connect('changed::auto-theme-schedule', syncScheduleSensitivity));

        // Backup & Restore (JSON Export / Import)
        const backupGroup = new Adw.PreferencesGroup({
            title: 'Backup & Restore',
            description: 'Export all SlateOS preferences and custom hotkeys to a JSON file, or import a saved backup.',
        });
        appearancePage.add(backupGroup);

        this._addBackupRestoreRows({ window, group: backupGroup, settings });

        // ====================================================================
        // Page 2: Panels & Shortcuts
        // ====================================================================
        const shortcutsPage = new Adw.PreferencesPage({
            title: 'Panels & Shortcuts',
            icon_name: 'preferences-desktop-keyboard-shortcuts-symbolic',
        });
        window.add(shortcutsPage);

        const hotkeysGroup = new Adw.PreferencesGroup({
            title: 'Global Hotkeys',
            description: 'Click Change to record a new key combination, or Reset to restore the default shortcut.',
        });
        shortcutsPage.add(hotkeysGroup);

        this._addStaticShortcutRow({
            group: hotkeysGroup,
            title: 'Apps Panel',
            subtitle: 'Single-tap Super opens or closes the floating Apps Panel',
            badge: 'Super',
        });

        this._addStaticShortcutRow({
            group: hotkeysGroup,
            title: 'Workspaces View',
            subtitle: 'Double-tap Super opens GNOME Workspaces View',
            badge: 'Super × 2',
        });

        this._addShortcutRow({
            window,
            group: hotkeysGroup,
            settings,
            signalIds,
            key: 'toggle-system-monitor-shortcut',
            title: 'System Capacity Panel',
            subtitle: 'CPU, RAM, SSD, and GPU live capacity dashboard',
        });

        this._addShortcutRow({
            window,
            group: hotkeysGroup,
            settings,
            signalIds,
            key: 'toggle-file-search-shortcut',
            title: 'File Search Panel',
            subtitle: 'System file search, inline calculator, and unit converter',
        });

        this._addShortcutRow({
            window,
            group: hotkeysGroup,
            settings,
            signalIds,
            key: 'toggle-task-manager-shortcut',
            title: 'Task Manager Panel',
            subtitle: 'Foreground and background processes with termination controls',
        });

        this._addShortcutRow({
            window,
            group: hotkeysGroup,
            settings,
            signalIds,
            key: 'toggle-clipboard-shortcut',
            title: 'Clipboard History Panel',
            subtitle: 'Search, pin, and re-copy recent clipboard text snippets',
        });

        this._addShortcutRow({
            window,
            group: hotkeysGroup,
            settings,
            signalIds,
            key: 'toggle-file-converter-shortcut',
            title: 'File Converter Pinwheel',
            subtitle: 'Drag a file and press to open the radial format converter at the cursor',
        });

        this._addShortcutRow({
            window,
            group: hotkeysGroup,
            settings,
            signalIds,
            key: 'toggle-power-menu-shortcut',
            title: 'Power Options Panel',
            subtitle: 'Overrides Ctrl+Alt+Delete logout to show Suspend, Restart, Power Off, and Log Out',
        });

        this._addShortcutRow({
            window,
            group: hotkeysGroup,
            settings,
            signalIds,
            key: 'toggle-shortcuts-panel-shortcut',
            title: 'Keyboard Shortcuts Panel',
            subtitle: 'Browse all registered SlateOS and System keyboard shortcuts',
        });

        this._addShortcutRow({
            window,
            group: hotkeysGroup,
            settings,
            signalIds,
            key: 'toggle-snap-layouts-shortcut',
            title: 'Snap Layouts Picker',
            subtitle: 'Tile the focused window into halves, thirds, quarters, or centered focus',
        });

        const modulesGroup = new Adw.PreferencesGroup({
            title: 'Utility Features',
            description: 'Toggle optional background tracking and inline tools.',
        });
        shortcutsPage.add(modulesGroup);

        this._addSwitchRow({
            group: modulesGroup,
            settings,
            signalIds,
            key: 'enable-clipboard-history',
            title: 'Clipboard History Tracking',
            subtitle: 'Automatically remember copied text for the Clipboard History panel',
        });

        this._addSwitchRow({
            group: modulesGroup,
            settings,
            signalIds,
            key: 'enable-inline-calculator',
            title: 'Inline Calculator & Unit Converter',
            subtitle: 'Show instant math and unit conversions at the top of File Search',
        });

        this._addSwitchRow({
            group: modulesGroup,
            settings,
            signalIds,
            key: 'enable-touch-keyboard',
            title: 'SlateOS Touch Keyboard',
            subtitle: 'Show a Pixel-styled QWERTY keyboard when tapping an input field on a touchscreen',
        });

        this._addSwitchRow({
            group: modulesGroup,
            settings,
            signalIds,
            key: 'enable-snap-layouts',
            title: 'Snap Layouts / Window Tiling',
            subtitle: 'Drop down a tiling bar when dragging a window to the top edge or pressing the Snap Layouts hotkey',
        });

        this._addSliderRow({
            group: modulesGroup,
            settings,
            signalIds,
            key: 'snap-tiling-gap',
            title: 'Window Tiling Gap',
            subtitle: 'Spacing in pixels between snapped windows and screen edges',
            min: 0,
            max: 24,
            step: 1,
            pageStep: 4,
            formatValue: value => `${value} px`,
        });

        // Phone Mirroring (scrcpy — USB & Wireless Debugging)
        const phoneGroup = new Adw.PreferencesGroup({
            title: 'Phone Mirroring (scrcpy)',
            description: 'Mirror Android phones over USB or Android Wireless Debugging. Right-click the dock phone icon anytime for pairing and wireless controls.',
        });
        shortcutsPage.add(phoneGroup);

        this._addSwitchRow({
            group: phoneGroup,
            settings,
            signalIds,
            key: 'phone-wireless-auto-connect',
            title: 'Auto-Connect Wireless Debugging',
            subtitle: 'Automatically discover paired Android 11+ devices via mDNS and reconnect to the saved address',
        });

        this._addSwitchRow({
            group: phoneGroup,
            settings,
            signalIds,
            key: 'phone-always-show-button',
            title: 'Always Show Phone Button in Dock',
            subtitle: 'Keep the phone icon visible even when disconnected so you can open Wireless Debugging setup with one click',
        });

        this._addWirelessAddressRow({
            group: phoneGroup,
            settings,
            signalIds,
        });

        this._addWirelessPairRow({
            window,
            group: phoneGroup,
            settings,
        });

        // Android Quick Share group
        const quickShareGroup = new Adw.PreferencesGroup({
            title: 'Quick Share (Android)',
            description: 'Drag any file to the top edge of the screen to share with nearby Android devices on the same Wi-Fi network (set phone Quick Share visibility to Everyone).',
        });
        shortcutsPage.add(quickShareGroup);

        this._addSwitchRow({
            group: quickShareGroup,
            settings,
            signalIds,
            key: 'enable-quick-share',
            title: 'Enable Quick Share Drop-Down',
            subtitle: 'Show nearby Quick Share devices when dragging files to the top of the screen',
        });

        this._addSwitchRow({
            group: quickShareGroup,
            settings,
            signalIds,
            key: 'quick-share-receive-enabled',
            title: 'Receive Files from Nearby Devices',
            subtitle: 'Advertise this PC over Quick Share so Android phones can send files to ~/Downloads',
        });

        this._addTextEntryRow({
            group: quickShareGroup,
            settings,
            signalIds,
            key: 'quick-share-device-name',
            title: 'Visible Device Name',
            subtitle: 'Leave blank to use your system hostname',
            placeholder: GLib.get_host_name() || 'SlateOS',
        });

        window.connect('close-request', () => {
            for (const id of signalIds)
                settings.disconnect(id);
            return false;
        });
    }

    _addComboRow({ group, settings, signalIds, key, title, subtitle, values, labels }) {
        const row = new Adw.ComboRow({
            title,
            subtitle,
            model: Gtk.StringList.new(labels),
        });

        const sync = () => {
            const current = settings.get_string(key);
            const idx = values.indexOf(current);
            const targetIdx = idx >= 0 ? idx : 0;
            if (row.get_selected() !== targetIdx)
                row.set_selected(targetIdx);
        };
        sync();

        let updating = false;
        row.connect('notify::selected', () => {
            if (updating)
                return;
            const val = values[row.get_selected()] ?? values[0];
            if (settings.get_string(key) !== val) {
                updating = true;
                settings.set_string(key, val);
                updating = false;
            }
        });

        signalIds.push(settings.connect(`changed::${key}`, () => {
            if (updating)
                return;
            updating = true;
            sync();
            updating = false;
        }));

        group.add(row);
        return row;
    }

    _addSwitchRow({ group, settings, signalIds, key, title, subtitle }) {
        const row = new Adw.SwitchRow({
            title,
            subtitle,
            active: settings.get_boolean(key),
        });

        let updating = false;
        row.connect('notify::active', () => {
            if (updating)
                return;
            const active = row.get_active();
            if (settings.get_boolean(key) !== active) {
                updating = true;
                settings.set_boolean(key, active);
                updating = false;
            }
        });

        signalIds.push(settings.connect(`changed::${key}`, () => {
            if (updating)
                return;
            const active = settings.get_boolean(key);
            if (row.get_active() !== active) {
                updating = true;
                row.set_active(active);
                updating = false;
            }
        }));

        group.add(row);
    }

    _addStaticShortcutRow({ group, title, subtitle, badge }) {
        const row = new Adw.ActionRow({ title, subtitle });
        const label = new Gtk.Label({
            label: badge,
            valign: Gtk.Align.CENTER,
            css_classes: ['dim-label'],
        });
        row.add_suffix(label);
        group.add(row);
    }

    _addShortcutRow({ window, group, settings, signalIds, key, title, subtitle }) {
        const row = new Adw.ActionRow({ title, subtitle });

        const box = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
            valign: Gtk.Align.CENTER,
        });

        const shortcutLabel = new Gtk.ShortcutLabel({
            disabled_text: 'Disabled',
            valign: Gtk.Align.CENTER,
        });

        const syncLabel = () => {
            const accels = settings.get_strv(key);
            shortcutLabel.set_accelerator(accels[0] ?? '');
        };
        syncLabel();
        signalIds.push(settings.connect(`changed::${key}`, syncLabel));

        const changeBtn = new Gtk.Button({
            label: 'Change',
            valign: Gtk.Align.CENTER,
        });
        changeBtn.connect('clicked', () => {
            this._openShortcutCaptureDialog(window, title, accel => {
                settings.set_strv(key, accel ? [accel] : []);
            });
        });

        const resetBtn = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Reset shortcut to default',
        });
        resetBtn.connect('clicked', () => settings.reset(key));

        box.append(shortcutLabel);
        box.append(changeBtn);
        box.append(resetBtn);
        row.add_suffix(box);
        group.add(row);
    }

    _openShortcutCaptureDialog(parentWindow, title, onCaptured) {
        const dialog = new Gtk.Window({
            title: `Set Shortcut — ${title}`,
            transient_for: parentWindow,
            modal: true,
            resizable: false,
            default_width: 360,
            default_height: 150,
        });

        const content = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 12,
            margin_top: 24,
            margin_bottom: 24,
            margin_start: 24,
            margin_end: 24,
            valign: Gtk.Align.CENTER,
        });

        content.append(new Gtk.Label({
            label: `Press a new shortcut for ${title}`,
            css_classes: ['title-4'],
        }));
        content.append(new Gtk.Label({
            label: 'Press Escape to cancel, or Backspace to disable.',
            css_classes: ['dim-label'],
        }));
        dialog.set_child(content);

        const controller = new Gtk.EventControllerKey();
        controller.connect('key-pressed', (_ctrl, keyval, _keycode, state) => {
            if (MODIFIER_KEYS.has(keyval))
                return Gdk.EVENT_PROPAGATE;

            const mask = state & Gtk.accelerator_get_default_mod_mask();

            if (keyval === Gdk.KEY_Escape && mask === 0) {
                dialog.close();
                return Gdk.EVENT_STOP;
            }

            if (keyval === Gdk.KEY_BackSpace && mask === 0) {
                onCaptured('');
                dialog.close();
                return Gdk.EVENT_STOP;
            }

            if (mask === 0)
                return Gdk.EVENT_STOP;

            const accel = Gtk.accelerator_name(keyval, mask);
            if (accel) {
                onCaptured(accel);
                dialog.close();
            }
            return Gdk.EVENT_STOP;
        });

        dialog.add_controller(controller);
        dialog.present();
    }

    _addSliderRow({
        group,
        settings,
        signalIds,
        key,
        title,
        subtitle,
        min,
        max,
        step,
        pageStep,
        formatValue,
    }) {
        const row = new Adw.ActionRow({
            title,
            subtitle,
        });

        const adjustment = new Gtk.Adjustment({
            lower: min,
            upper: max,
            step_increment: step,
            page_increment: pageStep,
            value: settings.get_int(key),
        });

        const scale = new Gtk.Scale({
            orientation: Gtk.Orientation.HORIZONTAL,
            adjustment,
            digits: 0,
            draw_value: true,
            value_pos: Gtk.PositionType.RIGHT,
            valign: Gtk.Align.CENTER,
            hexpand: false,
            width_request: 220,
        });

        scale.set_format_value_func((_scale, value) => formatValue(Math.round(value)));

        let updating = false;

        scale.connect('value-changed', () => {
            if (updating)
                return;

            const intVal = Math.round(adjustment.get_value());
            if (settings.get_int(key) !== intVal) {
                updating = true;
                settings.set_int(key, intVal);
                updating = false;
            }
        });

        const id = settings.connect(`changed::${key}`, () => {
            if (updating)
                return;

            const intVal = settings.get_int(key);
            if (Math.round(adjustment.get_value()) !== intVal) {
                updating = true;
                adjustment.set_value(intVal);
                updating = false;
            }
        });
        signalIds.push(id);

        row.add_suffix(scale);
        row.activatable_widget = scale;
        group.add(row);
    }

    _addTextEntryRow({ group, settings, signalIds, key, title, subtitle, placeholder }) {
        const row = new Adw.ActionRow({ title, subtitle });
        const entry = new Gtk.Entry({
            placeholder_text: placeholder,
            text: settings.get_string(key),
            width_chars: 20,
            valign: Gtk.Align.CENTER,
        });

        let updating = false;
        entry.connect('changed', () => {
            if (updating)
                return;
            const val = entry.get_text().trim();
            if (settings.get_string(key) !== val) {
                updating = true;
                settings.set_string(key, val);
                updating = false;
            }
        });

        signalIds.push(settings.connect(`changed::${key}`, () => {
            if (updating)
                return;
            const current = settings.get_string(key);
            if (entry.get_text() !== current) {
                updating = true;
                entry.set_text(current);
                updating = false;
            }
        }));

        row.add_suffix(entry);
        group.add(row);
    }

    _addWirelessAddressRow({ group, settings, signalIds }) {
        const row = new Adw.ActionRow({
            title: 'Wireless Debugging Address',
            subtitle: 'Saved IP:Port (e.g. 192.168.1.42:41357 or 192.168.1.42:5555)',
        });

        const box = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
            valign: Gtk.Align.CENTER,
        });

        const entry = new Gtk.Entry({
            placeholder_text: '192.168.1.42:5555',
            text: settings.get_string('phone-wireless-address'),
            width_chars: 20,
            valign: Gtk.Align.CENTER,
        });

        let updating = false;
        const saveAddress = () => {
            const val = entry.get_text().trim();
            if (settings.get_string('phone-wireless-address') !== val) {
                updating = true;
                settings.set_string('phone-wireless-address', val);
                updating = false;
            }
        };

        entry.connect('changed', () => {
            if (!updating)
                saveAddress();
        });

        signalIds.push(settings.connect('changed::phone-wireless-address', () => {
            if (updating)
                return;
            const current = settings.get_string('phone-wireless-address');
            if (entry.get_text() !== current) {
                updating = true;
                entry.set_text(current);
                updating = false;
            }
        }));

        const connectBtn = new Gtk.Button({
            label: 'Connect',
            valign: Gtk.Align.CENTER,
        });

        const runConnect = () => {
            saveAddress();
            const addr = entry.get_text().trim();
            const adbPath = GLib.find_program_in_path('adb');
            if (!adbPath) {
                row.set_subtitle('adb not found in PATH — install android-tools');
                return;
            }
            if (!addr) {
                row.set_subtitle('Enter an IP:Port shown under Wireless debugging');
                return;
            }
            const endpoint = addr.includes(':') ? addr : `${addr}:5555`;
            connectBtn.sensitive = false;
            row.set_subtitle(`Connecting to ${endpoint}…`);
            this._runAdbAsync([adbPath, 'connect', endpoint], (ok, out) => {
                connectBtn.sensitive = true;
                const firstLine = (out || '').split('\n').map(s => s.trim()).filter(Boolean)[0];
                row.set_subtitle(firstLine || (ok ? `Connected to ${endpoint}` : `Failed to connect to ${endpoint}`));
            });
        };

        entry.connect('activate', runConnect);
        connectBtn.connect('clicked', runConnect);

        box.append(entry);
        box.append(connectBtn);
        row.add_suffix(box);
        group.add(row);
    }

    _addWirelessPairRow({ window, group, settings }) {
        const row = new Adw.ActionRow({
            title: 'Pair New Phone (Android 11+)',
            subtitle: 'Pair once using Wireless debugging → Pair device with pairing code',
        });

        const pairBtn = new Gtk.Button({
            label: 'Pair…',
            valign: Gtk.Align.CENTER,
        });
        pairBtn.connect('clicked', () => this._openWirelessPairDialog(window, settings));

        row.add_suffix(pairBtn);
        group.add(row);
    }

    _openWirelessPairDialog(parentWindow, settings) {
        const dialog = new Gtk.Window({
            title: 'Pair Android Wireless Debugging',
            transient_for: parentWindow,
            modal: true,
            resizable: false,
            default_width: 400,
        });

        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 12,
            margin_top: 20,
            margin_bottom: 20,
            margin_start: 20,
            margin_end: 20,
        });

        const desc = new Gtk.Label({
            label: 'On your phone, open Developer options → Wireless debugging → Pair device with pairing code, then enter the values below.',
            wrap: true,
            xalign: 0,
            css_classes: ['dim-label'],
        });
        box.append(desc);

        const addrEntry = new Gtk.Entry({
            placeholder_text: 'Pairing IP:Port (e.g. 192.168.1.42:37123)',
        });
        const codeEntry = new Gtk.Entry({
            placeholder_text: '6-digit Wi-Fi pairing code',
        });
        box.append(addrEntry);
        box.append(codeEntry);

        const statusLabel = new Gtk.Label({
            label: '',
            wrap: true,
            xalign: 0,
            css_classes: ['dim-label'],
        });
        box.append(statusLabel);

        const btnBox = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
            halign: Gtk.Align.END,
        });

        const cancelBtn = new Gtk.Button({ label: 'Close' });
        cancelBtn.connect('clicked', () => dialog.close());

        const submitBtn = new Gtk.Button({
            label: 'Pair',
            css_classes: ['suggested-action'],
        });

        const doPair = () => {
            const adbPath = GLib.find_program_in_path('adb');
            if (!adbPath) {
                statusLabel.set_label('adb not found in PATH.');
                return;
            }
            const addr = addrEntry.get_text().trim();
            const code = codeEntry.get_text().replace(/[\s-]+/g, '').trim();
            if (!addr || !code) {
                statusLabel.set_label('Enter both the Pairing IP:Port and 6-digit code.');
                return;
            }
            submitBtn.sensitive = false;
            statusLabel.set_label(`Pairing with ${addr}…`);
            this._runAdbAsync([adbPath, 'pair', addr, code], (ok, out) => {
                submitBtn.sensitive = true;
                const firstLine = (out || '').split('\n').map(s => s.trim()).filter(Boolean)[0];
                if (ok && (out || '').toLowerCase().includes('successfully paired')) {
                    statusLabel.set_label('Paired! SlateOS will auto-connect via Wireless Debugging.');
                    // Trigger auto-connect refresh if wireless auto-connect is enabled
                    if (settings.get_boolean('phone-wireless-auto-connect')) {
                        const prev = settings.get_string('phone-wireless-address');
                        settings.set_string('phone-wireless-address', prev);
                    }
                } else {
                    statusLabel.set_label(firstLine || 'Pairing failed. Double-check the port and code.');
                }
            });
        };

        submitBtn.connect('clicked', doPair);
        codeEntry.connect('activate', doPair);

        btnBox.append(cancelBtn);
        btnBox.append(submitBtn);
        box.append(btnBox);

        dialog.set_child(box);
        dialog.present();
    }

    _runAdbAsync(argv, callback) {
        try {
            const proc = Gio.Subprocess.new(
                argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
            );
            proc.communicate_utf8_async(null, null, (source, res) => {
                try {
                    const [, stdout, stderr] = source.communicate_utf8_finish(res);
                    callback(source.get_successful(), `${stdout ?? ''}\n${stderr ?? ''}`.trim());
                } catch (e) {
                    callback(false, e.message);
                }
            });
        } catch (e) {
            callback(false, e.message);
        }
    }

    _showToast(window, title) {
        try {
            window.add_toast(new Adw.Toast({ title, timeout: 3 }));
        } catch {
            // Fallback if add_toast unavailable
        }
    }

    _addBackupRestoreRows({ window, group, settings }) {
        const exportRow = new Adw.ActionRow({
            title: 'Export Settings',
            subtitle: 'Save all SlateOS preferences and hotkeys to a JSON file',
        });
        const exportBtn = new Gtk.Button({
            label: 'Export…',
            valign: Gtk.Align.CENTER,
        });
        exportBtn.connect('clicked', () => this._exportSettingsJson(window, settings));
        exportRow.add_suffix(exportBtn);
        exportRow.activatable_widget = exportBtn;
        group.add(exportRow);

        const importRow = new Adw.ActionRow({
            title: 'Import Settings',
            subtitle: 'Restore SlateOS preferences and hotkeys from a previously exported JSON file',
        });
        const importBtn = new Gtk.Button({
            label: 'Import…',
            valign: Gtk.Align.CENTER,
        });
        importBtn.connect('clicked', () => this._importSettingsJson(window, settings));
        importRow.add_suffix(importBtn);
        importRow.activatable_widget = importBtn;
        group.add(importRow);
    }

    _exportSettingsJson(window, settings) {
        const schema = settings.settings_schema;
        if (!schema)
            return;

        const data = {};
        for (const key of schema.list_keys()) {
            const typeStr = schema.get_key(key).get_value_type().dup_string();
            if (typeStr === 'b')
                data[key] = settings.get_boolean(key);
            else if (typeStr === 'i')
                data[key] = settings.get_int(key);
            else if (typeStr === 's')
                data[key] = settings.get_string(key);
            else if (typeStr === 'as')
                data[key] = settings.get_strv(key);
        }

        const payload = JSON.stringify({
            format: 'slateos-settings',
            version: 1,
            exportedAt: new Date().toISOString(),
            settings: data,
        }, null, 2);

        const dialog = new Gtk.FileDialog({
            title: 'Export SlateOS Settings',
            initial_name: 'slateos-settings.json',
        });

        const filter = new Gtk.FileFilter();
        filter.set_name('JSON Files (*.json)');
        filter.add_pattern('*.json');
        const filters = new Gio.ListStore({ item_type: Gtk.FileFilter.$gtype });
        filters.append(filter);
        dialog.set_filters(filters);

        dialog.save(window, null, (dlg, res) => {
            try {
                const file = dlg.save_finish(res);
                if (!file)
                    return;
                const bytes = new TextEncoder().encode(payload);
                file.replace_contents_async(
                    bytes,
                    null,
                    false,
                    Gio.FileCreateFlags.REPLACE_DESTINATION,
                    null,
                    (f, writeRes) => {
                        try {
                            f.replace_contents_finish(writeRes);
                            this._showToast(window, `Exported ${Object.keys(data).length} SlateOS settings`);
                        } catch (e) {
                            this._showToast(window, `Export failed: ${e.message}`);
                        }
                    }
                );
            } catch {
                // User cancelled save dialog
            }
        });
    }

    _importSettingsJson(window, settings) {
        const schema = settings.settings_schema;
        if (!schema)
            return;

        const dialog = new Gtk.FileDialog({
            title: 'Import SlateOS Settings',
        });

        const filter = new Gtk.FileFilter();
        filter.set_name('JSON Files (*.json)');
        filter.add_pattern('*.json');
        const filters = new Gio.ListStore({ item_type: Gtk.FileFilter.$gtype });
        filters.append(filter);
        dialog.set_filters(filters);

        dialog.open(window, null, (dlg, res) => {
            try {
                const file = dlg.open_finish(res);
                if (!file)
                    return;

                file.load_contents_async(null, (f, readRes) => {
                    try {
                        const [ok, bytes] = f.load_contents_finish(readRes);
                        if (!ok || !bytes) {
                            this._showToast(window, 'Could not read settings file');
                            return;
                        }

                        const parsed = JSON.parse(new TextDecoder('utf-8').decode(bytes));
                        const entries = parsed?.format === 'slateos-settings' && typeof parsed.settings === 'object'
                            ? parsed.settings
                            : (parsed && typeof parsed === 'object' ? parsed : null);

                        if (!entries) {
                            this._showToast(window, 'Invalid SlateOS settings JSON file');
                            return;
                        }

                        let applied = 0;
                        for (const key of schema.list_keys()) {
                            if (!(key in entries))
                                continue;
                            const val = entries[key];
                            const schemaKey = schema.get_key(key);
                            const typeStr = schemaKey.get_value_type().dup_string();

                            try {
                                let variant = null;
                                if (typeStr === 'b' && typeof val === 'boolean')
                                    variant = GLib.Variant.new_boolean(val);
                                else if (typeStr === 'i' && typeof val === 'number' && Number.isFinite(val))
                                    variant = GLib.Variant.new_int32(Math.round(val));
                                else if (typeStr === 's' && typeof val === 'string')
                                    variant = GLib.Variant.new_string(val);
                                else if (typeStr === 'as' && Array.isArray(val) && val.every(x => typeof x === 'string'))
                                    variant = GLib.Variant.new_strv(val);

                                if (variant && schemaKey.range_check(variant)) {
                                    settings.set_value(key, variant);
                                    applied++;
                                }
                            } catch {
                                // Skip incompatible individual key
                            }
                        }

                        if (applied > 0)
                            this._showToast(window, `Imported ${applied} SlateOS settings`);
                        else
                            this._showToast(window, 'No valid SlateOS settings found in file');
                    } catch (e) {
                        this._showToast(window, `Import failed: ${e.message}`);
                    }
                });
            } catch {
                // User cancelled open dialog
            }
        });
    }
}
