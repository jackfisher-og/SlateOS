import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';

import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class GoogleDockThemePreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const signalIds = [];

        const page = new Adw.PreferencesPage({
            title: 'Appearance',
            icon_name: 'applications-graphics-symbolic',
        });
        window.add(page);

        const group = new Adw.PreferencesGroup({
            title: 'Dock Style',
            description: 'Customize the #1a1a1a dock appearance and icon spacing.',
        });
        page.add(group);

        const resetButton = new Gtk.Button({
            label: 'Reset',
            valign: Gtk.Align.CENTER,
            tooltip_text: 'Reset settings to defaults',
        });
        resetButton.connect('clicked', () => {
            settings.reset('dock-mode');
            settings.reset('dock-transparency');
            settings.reset('icon-gap');
            settings.reset('override-system-theme');
        });
        group.set_header_suffix(resetButton);

        const modeValues = ['full', 'floating'];
        const modeRow = new Adw.ComboRow({
            title: 'Dock Layout',
            subtitle: 'Full spans the screen width; Floating renders a pill 10px above the bottom',
            model: Gtk.StringList.new(['Full', 'Floating']),
        });

        const syncModeRow = () => {
            const current = settings.get_string('dock-mode');
            const idx = modeValues.indexOf(current);
            const targetIdx = idx >= 0 ? idx : 0;
            if (modeRow.get_selected() !== targetIdx)
                modeRow.set_selected(targetIdx);
        };
        syncModeRow();

        let updatingMode = false;
        modeRow.connect('notify::selected', () => {
            if (updatingMode)
                return;
            const selected = modeRow.get_selected();
            const val = modeValues[selected] ?? 'full';
            if (settings.get_string('dock-mode') !== val) {
                updatingMode = true;
                settings.set_string('dock-mode', val);
                updatingMode = false;
            }
        });

        const modeChangedId = settings.connect('changed::dock-mode', () => {
            if (updatingMode)
                return;
            updatingMode = true;
            syncModeRow();
            updatingMode = false;
        });
        signalIds.push(modeChangedId);

        group.add(modeRow);

        this._addSliderRow({
            group,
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
            group,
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

        const themeGroup = new Adw.PreferencesGroup({
            title: 'System Theme',
            description: 'Apply the #1a1a1a dark theme and darker accent panels across compatible GNOME apps (reopen running apps to refresh).',
        });
        page.add(themeGroup);

        const themeRow = new Adw.SwitchRow({
            title: 'Force #1a1a1a Dark Window Theme',
            subtitle: 'Overrides GTK4/Libadwaita and GTK3 window backgrounds, sidebars, and headerbars',
            active: settings.get_boolean('override-system-theme'),
        });

        let updatingSwitch = false;
        themeRow.connect('notify::active', () => {
            if (updatingSwitch)
                return;
            const active = themeRow.get_active();
            if (settings.get_boolean('override-system-theme') !== active) {
                updatingSwitch = true;
                settings.set_boolean('override-system-theme', active);
                updatingSwitch = false;
            }
        });

        const themeChangedId = settings.connect('changed::override-system-theme', () => {
            if (updatingSwitch)
                return;
            const active = settings.get_boolean('override-system-theme');
            if (themeRow.get_active() !== active) {
                updatingSwitch = true;
                themeRow.set_active(active);
                updatingSwitch = false;
            }
        });
        signalIds.push(themeChangedId);

        themeGroup.add(themeRow);

        window.connect('close-request', () => {
            for (const id of signalIds)
                settings.disconnect(id);
            return false;
        });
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

        scale.set_format_value_func((_scale, val) => formatValue(Math.round(val)));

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
