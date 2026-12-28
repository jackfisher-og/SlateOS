import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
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

export default class GoogleDockThemePreferences extends ExtensionPreferences {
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
            description: 'Customize the #1a1a1a dock layout, spacing, previews, and top bar styling.',
        });
        appearancePage.add(dockGroup);

        const resetButton = new Gtk.Button({
            label: 'Reset',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Reset appearance settings to defaults',
        });
        resetButton.connect('clicked', () => {
            settings.reset('dock-mode');
            settings.reset('dock-transparency');
            settings.reset('icon-gap');
            settings.reset('enable-window-previews');
            settings.reset('topbar-pills');
            settings.reset('accent-mode');
            settings.reset('override-system-theme');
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

        this._addSliderRow({
            group: dockGroup,
            settings,
            signalIds,
            key: 'dock-transparency',
            title: 'Dock Transparency',
            subtitle: '0% is solid #1a1a1a, 100% is fully transparent',
            min: 0,
            max: 100,
            step: 1,
            pageStep: 10,
            formatValue: value => `${value}%`,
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
            subtitle: 'Wrap desktop top bar buttons in translucent #1a1a1a pills until a window is maximized',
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
            description: 'Apply #1a1a1a dark surfaces and synced Material You accent colors across GNOME apps (reopen running apps to refresh).',
        });
        appearancePage.add(themeGroup);

        this._addSwitchRow({
            group: themeGroup,
            settings,
            signalIds,
            key: 'override-system-theme',
            title: 'Force #1a1a1a Dark Window Theme',
            subtitle: 'Overrides GTK4/Libadwaita and GTK3 window backgrounds, sidebars, headerbars, and accents',
        });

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
            title: 'GoogleOS Touch Keyboard',
            subtitle: 'Show a Pixel-styled QWERTY keyboard when tapping an input field on a touchscreen',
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
}
