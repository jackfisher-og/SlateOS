import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import { InjectionManager } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

let GUdev = null;
try {
    GUdev = (await import('gi://GUdev')).default;
} catch {
    GUdev = null;
}

const STARTUP_GRACE_MS = 1500;
const LEVEL_HIDE_MS = 1800;
const STATUS_HIDE_MS = 2400;
const OSD_DEDUP_MS = 350;

const TONE_POSITIVE = '#81c995';
const TONE_WARN = '#f6c967';
const TONE_ALERT = '#f28b82';
const TONE_MUTED = '#9b9eb0';

const POWER_PROFILES_IFACE = `
<node>
  <interface name="org.freedesktop.UPower.PowerProfiles">
    <property name="ActiveProfile" type="s" access="readwrite"/>
  </interface>
</node>`;

const POWER_PROFILES_LEGACY_IFACE = `
<node>
  <interface name="net.hadess.PowerProfiles">
    <property name="ActiveProfile" type="s" access="readwrite"/>
  </interface>
</node>`;

const UPOWER_DEVICE_IFACE = `
<node>
  <interface name="org.freedesktop.UPower.Device">
    <property name="Type" type="u" access="read"/>
    <property name="State" type="u" access="read"/>
    <property name="Percentage" type="d" access="read"/>
    <property name="IsPresent" type="b" access="read"/>
  </interface>
</node>`;

const UPOWER_STATE_CHARGING = 1;
const UPOWER_STATE_DISCHARGING = 2;
const UPOWER_STATE_FULLY_CHARGED = 4;
const UPOWER_STATE_PENDING_CHARGE = 5;

function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
}

function getToggleFromIndicator(indicator) {
    if (!indicator)
        return null;
    if (indicator._wirelessToggle)
        return indicator._wirelessToggle;
    if (indicator._bluetoothToggle)
        return indicator._bluetoothToggle;
    if (indicator._rfkillToggle)
        return indicator._rfkillToggle;
    if (Array.isArray(indicator.quickSettingsItems) && indicator.quickSettingsItems.length > 0)
        return indicator.quickSettingsItems[0];
    return null;
}

function normalizeOsdArgs(args) {
    // GNOME 45-48: show(monitorIndex, icon, label, level, maxLevel)
    // GNOME 49-51:
    //   show(monitorsArray, icon, label, level, maxLevel)
    //   showOne(monitorIndex, icon, label, level, maxLevel)
    //   showAll(icon, label, level, maxLevel)
    if (args.length === 0)
        return null;

    let idx = 0;
    const first = args[0];
    if (
        typeof first === 'number' ||
        Array.isArray(first) ||
        first instanceof Set ||
        (first && !(first instanceof Gio.Icon) && args[1] instanceof Gio.Icon)
    )
        idx = 1;

    const icon = args[idx] ?? null;
    const label = typeof args[idx + 1] === 'string' ? args[idx + 1] : '';
    let level = typeof args[idx + 2] === 'number' && Number.isFinite(args[idx + 2])
        ? args[idx + 2]
        : null;
    let maxLevel = typeof args[idx + 3] === 'number' && Number.isFinite(args[idx + 3])
        ? args[idx + 3]
        : 1;

    if (level === null) {
        for (let i = idx + 1; i < args.length; i++) {
            const arg = args[i];
            if (typeof arg === 'number' && Number.isFinite(arg)) {
                level = arg;
                if (typeof args[i + 1] === 'number' && Number.isFinite(args[i + 1]))
                    maxLevel = args[i + 1];
                break;
            } else if (arg && typeof arg === 'object') {
                if (typeof arg.level === 'number' && Number.isFinite(arg.level)) {
                    level = arg.level;
                    if (typeof arg.maxLevel === 'number' && Number.isFinite(arg.maxLevel))
                        maxLevel = arg.maxLevel;
                    break;
                }
                if (typeof arg.value === 'number' && Number.isFinite(arg.value)) {
                    level = arg.value;
                    break;
                }
            }
        }
    }

    return { icon, label, level, maxLevel };
}

function readCurrentBrightnessRatio() {
    // 1. GNOME 49-51 native BrightnessManager (globalScale / scales)
    try {
        const bm = Main.brightnessManager;
        const gVal = bm?.globalScale?.value;
        if (typeof gVal === 'number' && Number.isFinite(gVal) && gVal >= 0)
            return clamp(gVal > 1 ? gVal / 100 : gVal, 0, 1);

        const scales = bm?.scales;
        if (Array.isArray(scales) && scales.length > 0) {
            const sVal = scales[0]?.value;
            if (typeof sVal === 'number' && Number.isFinite(sVal) && sVal >= 0)
                return clamp(sVal > 1 ? sVal / 100 : sVal, 0, 1);
        }
    } catch {
        // Ignore if brightnessManager unavailable
    }

    // 2. Quick Settings brightness slider fallback
    try {
        const qsSlider = Main.panel?.statusArea?.quickSettings?._brightness?.quickSettingsItems?.[0]?.slider;
        if (qsSlider && typeof qsSlider.value === 'number' && Number.isFinite(qsSlider.value))
            return clamp(qsSlider.value, 0, 1);
    } catch {
        // Ignore
    }

    // 3. Kernel sysfs /sys/class/backlight fallback
    try {
        const blDir = Gio.File.new_for_path('/sys/class/backlight');
        if (blDir.query_exists(null)) {
            const enumerator = blDir.enumerate_children(
                'standard::name',
                Gio.FileQueryInfoFlags.NONE,
                null
            );
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                const name = info.get_name();
                const [okCur, curBytes] = GLib.file_get_contents(`/sys/class/backlight/${name}/brightness`);
                const [okMax, maxBytes] = GLib.file_get_contents(`/sys/class/backlight/${name}/max_brightness`);
                if (okCur && okMax) {
                    const cur = parseFloat(new TextDecoder('utf-8').decode(curBytes).trim());
                    const max = parseFloat(new TextDecoder('utf-8').decode(maxBytes).trim());
                    if (Number.isFinite(cur) && Number.isFinite(max) && max > 0) {
                        enumerator.close(null);
                        return clamp(cur / max, 0, 1);
                    }
                }
            }
            enumerator.close(null);
        }
    } catch {
        // Ignore sysfs errors
    }

    return null;
}

function unpackChangedProperty(changedVariant, propName) {
    if (!changedVariant)
        return undefined;

    if (typeof changedVariant.recursiveUnpack === 'function') {
        const obj = changedVariant.recursiveUnpack();
        if (obj && propName in obj)
            return obj[propName];
        return undefined;
    }

    const shallow = changedVariant.deepUnpack?.();
    if (!shallow || !(propName in shallow))
        return undefined;

    const raw = shallow[propName];
    if (raw instanceof GLib.Variant)
        return raw.recursiveUnpack?.() ?? raw.deepUnpack?.();
    return raw;
}

function iconNameFromGIcon(gicon) {
    if (!gicon)
        return '';
    if (typeof gicon.get_names === 'function')
        return (gicon.get_names()[0] ?? '').toLowerCase();
    if (typeof gicon.to_string === 'function')
        return (gicon.to_string() ?? '').toLowerCase();
    return '';
}

function cleanDeviceLabel(raw) {
    const s = (raw ?? '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
    if (!s || /^(usb|hid|linux foundation|root hub)/i.test(s))
        return '';
    return s.length > 26 ? `${s.slice(0, 25)}…` : s;
}

export class TopBarOsdPill {
    constructor() {
        this._accentHex = '#c8cdfa';
        this._ready = false;
        this._readyTimerId = 0;
        this._hideTimerId = 0;
        this._isVisible = false;

        this._injectionManager = null;
        this._signalConns = [];
        this._dbusProxies = [];
        this._boundToggles = new Set();

        this._lastOsdCategory = '';
        this._lastOsdTimeUs = 0;

        // Mixer tracking
        this._mixer = null;
        this._defaultSink = null;
        this._defaultSource = null;
        this._sinkSignals = [];
        this._sourceSignals = [];
        this._lastSinkVol = null;
        this._lastSinkMuted = null;
        this._lastSourceMuted = null;

        // Quick settings & GSettings tracking
        this._notifSettings = null;
        this._colorSettings = null;
        this._prevWifi = null;
        this._prevBt = null;
        this._prevAirplane = null;
        this._prevDnd = null;
        this._prevNightLight = null;
        this._prevPowerProfile = null;
        this._prevCharging = null;

        // Device tracking
        this._udevClient = null;
        this._udevDevices = new Map(); // sysfsPath -> friendly label
        this._volumeMonitor = null;
        this._lastDeviceEventUs = 0;

        this._buildUI();
    }

    _buildUI() {
        this._pill = new St.BoxLayout({
            name: 'googleDockTopOsdPill',
            style_class: 'google-dock-top-osd-pill',
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
            x_align: Clutter.ActorAlign.CENTER,
            reactive: false,
            visible: false,
        });
        this._pill.set_pivot_point(0.5, 0.5);

        this._icon = new St.Icon({
            style_class: 'google-dock-top-osd-icon',
            icon_size: 18,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._label = new St.Label({
            style_class: 'google-dock-top-osd-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._label.clutter_text.set({
            ellipsize: Pango.EllipsizeMode.END,
            line_wrap: false,
            single_line_mode: true,
        });

        this._barTrack = new St.Bin({
            style_class: 'google-dock-top-osd-bar-track',
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        this._barFill = new St.Widget({
            style_class: 'google-dock-top-osd-bar-fill',
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.FILL,
            y_expand: true,
        });
        this._barTrack.set_child(this._barFill);

        this._pctLabel = new St.Label({
            style_class: 'google-dock-top-osd-pct',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        this._pill.add_child(this._icon);
        this._pill.add_child(this._label);
        this._pill.add_child(this._barTrack);
        this._pill.add_child(this._pctLabel);

        this._pill.connect('notify::allocation', () => {
            if (this._isVisible)
                this._positionPill();
        });
    }

    _positionPill() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || !this._pill)
            return;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const [, natW] = this._pill.get_preferred_width(-1);
        const pillW = Math.min(natW, Math.floor(monitor.width * 0.85));
        const targetX = monitor.x + Math.round((monitor.width - pillW) / 2);
        const isMaximized = Main.panel?.has_style_class_name?.('google-dock-panel-maximized');
        const panelH = Main.panel?.height || Math.round(32 * scaleFactor);
        const targetY = isMaximized
            ? monitor.y + panelH + Math.round(8 * scaleFactor)
            : monitor.y + Math.round(6 * scaleFactor);

        if (this._pill.x !== targetX || this._pill.y !== targetY)
            this._pill.set_position(targetX, targetY);
    }

    setAccentColor(hex) {
        if (hex)
            this._accentHex = hex;
    }

    enable() {
        if (this._pill.get_parent() !== Main.uiGroup)
            Main.uiGroup.add_child(this._pill);

        this._interceptNativeOsd();
        this._watchAudioMixer();
        this._watchQuickSettingsToggles();
        this._watchGSettingsToggles();
        this._watchPowerProfileDbus();
        this._watchUPowerDbus();
        this._watchDevices();

        this._ready = false;
        this._readyTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, STARTUP_GRACE_MS, () => {
            this._readyTimerId = 0;
            // Re-scan Quick Settings toggles in case async clients (e.g. NM) finished after enable()
            this._watchQuickSettingsToggles();
            this._ready = true;
            return GLib.SOURCE_REMOVE;
        });
    }

    _connect(obj, signal, handler) {
        if (!obj || typeof obj.connect !== 'function')
            return;
        const id = obj.connect(signal, handler);
        this._signalConns.push({ obj, id });
    }

    _interceptNativeOsd() {
        const mgr = Main.osdWindowManager;
        if (!mgr)
            return;

        this._injectionManager = new InjectionManager();
        const proto = Object.getPrototypeOf(mgr);
        const self = this;

        const makeOverride = () => {
            return function (...args) {
                const parsed = normalizeOsdArgs(args);
                if (parsed)
                    self._handleNativeOsd(parsed);
            };
        };

        for (const methodName of ['show', 'showAll', 'showOne']) {
            if (typeof proto?.[methodName] === 'function')
                this._injectionManager.overrideMethod(proto, methodName, makeOverride);
        }
    }

    _handleNativeOsd({ icon, label, level, maxLevel }) {
        const iconName = iconNameFromGIcon(icon);
        let resolvedLevel = typeof level === 'number' && Number.isFinite(level) ? level : null;
        let resolvedMax = typeof maxLevel === 'number' && Number.isFinite(maxLevel) ? maxLevel : 1;

        if (resolvedLevel === null && iconName.includes('brightness')) {
            const liveRatio = readCurrentBrightnessRatio();
            if (liveRatio !== null) {
                resolvedLevel = liveRatio;
                resolvedMax = 1;
            }
        }

        const hasLevel = resolvedLevel !== null;
        const isHundredScale = resolvedMax > 2;
        const barRatio = hasLevel
            ? clamp(isHundredScale ? resolvedLevel / resolvedMax : resolvedLevel, 0, 1)
            : null;
        const pct = hasLevel
            ? clamp(
                Math.round(isHundredScale ? (resolvedLevel / resolvedMax) * 100 : resolvedLevel * 100),
                0,
                isHundredScale ? 100 : Math.round((resolvedMax || 1) * 100)
            )
            : null;

        let text = label;
        let tone = this._accentHex;
        let category = 'osd';
        let showBar = hasLevel;

        if (iconName.includes('microphone') || iconName.includes('audio-input')) {
            category = 'mic';
            const muted = iconName.includes('muted') || (hasLevel && resolvedLevel <= 0);
            text = muted ? 'Mic Muted' : (label || 'Mic Active');
            tone = muted ? TONE_ALERT : this._accentHex;
            showBar = !muted && hasLevel && resolvedLevel > 0;
        } else if (iconName.includes('audio-volume')) {
            category = 'volume';
            const muted = iconName.includes('muted') || (hasLevel && resolvedLevel <= 0);
            text = muted ? 'Muted' : (label || 'Volume');
            tone = muted ? TONE_ALERT : (pct !== null && pct > 100 ? TONE_WARN : this._accentHex);
            showBar = !muted && hasLevel;
        } else if (iconName.includes('brightness')) {
            category = 'brightness';
            text = label || 'Brightness';
            tone = this._accentHex;
            showBar = hasLevel;
        } else if (iconName.includes('airplane')) {
            category = 'airplane';
            text = label || 'Aeroplane Mode';
            tone = TONE_WARN;
        } else if (!text) {
            text = 'System';
        }

        this._lastOsdCategory = category;
        this._lastOsdTimeUs = GLib.get_monotonic_time();

        this.showPill({
            gicon: icon,
            iconName: icon ? null : 'dialog-information-symbolic',
            text,
            level: showBar ? barRatio : null,
            pct: showBar ? pct : null,
            tone,
            durationMs: showBar ? LEVEL_HIDE_MS : STATUS_HIDE_MS,
        });
    }

    _wasRecentlyHandledByOsd(category) {
        if (this._lastOsdCategory !== category)
            return false;
        return (GLib.get_monotonic_time() - this._lastOsdTimeUs) / 1000 < OSD_DEDUP_MS;
    }

    _watchAudioMixer() {
        try {
            this._mixer = Volume.getMixerControl();
        } catch {
            this._mixer = null;
        }
        if (!this._mixer)
            return;

        const bindSink = () => {
            this._clearStreamSignals(this._defaultSink, this._sinkSignals);
            this._defaultSink = this._mixer.get_default_sink?.() ?? null;
            if (!this._defaultSink)
                return;

            const maxVol = this._mixer.get_vol_max_norm?.() || 65536;
            this._lastSinkVol = this._defaultSink.volume;
            this._lastSinkMuted = this._defaultSink.is_muted;

            const onSinkChanged = () => {
                if (!this._ready || !this._defaultSink)
                    return;
                const vol = this._defaultSink.volume;
                const muted = this._defaultSink.is_muted;
                if (vol === this._lastSinkVol && muted === this._lastSinkMuted)
                    return;

                this._lastSinkVol = vol;
                this._lastSinkMuted = muted;

                if (this._wasRecentlyHandledByOsd('volume'))
                    return;

                const ratio = maxVol > 0 ? vol / maxVol : 0;
                const pct = Math.round(ratio * 100);
                if (muted || pct <= 0) {
                    this.showPill({
                        iconName: 'audio-volume-muted-symbolic',
                        text: 'Volume Muted',
                        tone: TONE_ALERT,
                        durationMs: LEVEL_HIDE_MS,
                    });
                } else {
                    const iconName = pct > 100
                        ? 'audio-volume-overamplified-symbolic'
                        : pct >= 66
                            ? 'audio-volume-high-symbolic'
                            : pct >= 33
                                ? 'audio-volume-medium-symbolic'
                                : 'audio-volume-low-symbolic';
                    this.showPill({
                        iconName,
                        text: 'Volume',
                        level: clamp(ratio, 0, 1),
                        pct,
                        tone: pct > 100 ? TONE_WARN : this._accentHex,
                        durationMs: LEVEL_HIDE_MS,
                    });
                }
            };

            this._sinkSignals.push(
                this._defaultSink.connect('notify::volume', onSinkChanged),
                this._defaultSink.connect('notify::is-muted', onSinkChanged)
            );
        };

        const bindSource = () => {
            this._clearStreamSignals(this._defaultSource, this._sourceSignals);
            this._defaultSource = this._mixer.get_default_source?.() ?? null;
            if (!this._defaultSource)
                return;

            this._lastSourceMuted = this._defaultSource.is_muted;
            this._sourceSignals.push(
                this._defaultSource.connect('notify::is-muted', () => {
                    if (!this._ready || !this._defaultSource)
                        return;
                    const muted = this._defaultSource.is_muted;
                    if (muted === this._lastSourceMuted)
                        return;
                    this._lastSourceMuted = muted;

                    if (this._wasRecentlyHandledByOsd('mic'))
                        return;

                    this.showPill({
                        iconName: muted
                            ? 'microphone-sensitivity-muted-symbolic'
                            : 'microphone-sensitivity-high-symbolic',
                        text: muted ? 'Mic Muted' : 'Mic Unmuted',
                        tone: muted ? TONE_ALERT : this._accentHex,
                        durationMs: STATUS_HIDE_MS,
                    });
                })
            );
        };

        this._connect(this._mixer, 'default-sink-changed', bindSink);
        this._connect(this._mixer, 'default-source-changed', bindSource);
        this._connect(this._mixer, 'state-changed', () => {
            bindSink();
            bindSource();
        });

        bindSink();
        bindSource();
    }

    _clearStreamSignals(stream, ids) {
        if (stream) {
            for (const id of ids) {
                try {
                    stream.disconnect(id);
                } catch {
                    // Stream already disposed
                }
            }
        }
        ids.length = 0;
    }

    _findToggle(indicator, matcher) {
        if (!indicator)
            return null;
        const direct = getToggleFromIndicator(indicator);
        if (direct && (!matcher || matcher(direct)))
            return direct;
        for (const item of indicator.quickSettingsItems ?? []) {
            if (item && (!matcher || matcher(item)))
                return item;
        }
        return null;
    }

    _watchQuickSettingsToggles() {
        const qs = Main.panel?.statusArea?.quickSettings;
        if (!qs)
            return;

        // Wi-Fi toggle
        const wifiToggle = this._findToggle(
            qs._network,
            item => {
                const icon = (item.iconName ?? item.icon_name ?? '').toLowerCase();
                const title = (item.title ?? '').toLowerCase();
                return icon.includes('wireless') || icon.includes('wifi') || title.includes('wi-fi') || title.includes('wifi');
            }
        );
        if (wifiToggle && 'checked' in wifiToggle && !this._boundToggles.has(wifiToggle)) {
            this._boundToggles.add(wifiToggle);
            this._prevWifi = wifiToggle.checked;
            this._connect(wifiToggle, 'notify::checked', () => {
                const on = Boolean(wifiToggle.checked);
                if (on === this._prevWifi)
                    return;
                this._prevWifi = on;
                if (!this._ready)
                    return;
                this.showPill({
                    iconName: on
                        ? 'network-wireless-signal-excellent-symbolic'
                        : 'network-wireless-offline-symbolic',
                    text: on ? 'Wi-Fi On' : 'Wi-Fi Off',
                    tone: on ? this._accentHex : TONE_MUTED,
                });
            });
        }

        // Bluetooth toggle
        const btToggle = this._findToggle(qs._bluetooth);
        if (btToggle && 'checked' in btToggle && !this._boundToggles.has(btToggle)) {
            this._boundToggles.add(btToggle);
            this._prevBt = btToggle.checked;
            this._connect(btToggle, 'notify::checked', () => {
                const on = Boolean(btToggle.checked);
                if (on === this._prevBt)
                    return;
                this._prevBt = on;
                if (!this._ready)
                    return;
                this.showPill({
                    iconName: on ? 'bluetooth-active-symbolic' : 'bluetooth-disabled-symbolic',
                    text: on ? 'Bluetooth On' : 'Bluetooth Off',
                    tone: on ? this._accentHex : TONE_MUTED,
                });
            });
        }

        // Aeroplane Mode toggle
        const rfkillToggle = this._findToggle(qs._rfkill);
        if (rfkillToggle && 'checked' in rfkillToggle && !this._boundToggles.has(rfkillToggle)) {
            this._boundToggles.add(rfkillToggle);
            this._prevAirplane = rfkillToggle.checked;
            this._connect(rfkillToggle, 'notify::checked', () => {
                const on = Boolean(rfkillToggle.checked);
                if (on === this._prevAirplane)
                    return;
                this._prevAirplane = on;
                if (!this._ready || this._wasRecentlyHandledByOsd('airplane'))
                    return;
                this.showPill({
                    iconName: 'airplane-mode-symbolic',
                    text: on ? 'Aeroplane Mode On' : 'Aeroplane Mode Off',
                    tone: on ? TONE_WARN : this._accentHex,
                });
            });
        }

        // Brightness (GNOME 49-51 BrightnessManager globalScale + Quick Settings slider)
        const globalScale = Main.brightnessManager?.globalScale ?? null;
        if (globalScale && !this._boundToggles.has(globalScale)) {
            this._boundToggles.add(globalScale);
            this._connect(globalScale, 'notify::value', () => {
                if (!this._ready || this._wasRecentlyHandledByOsd('brightness'))
                    return;
                const raw = globalScale.value;
                if (typeof raw !== 'number' || !Number.isFinite(raw))
                    return;
                const val = clamp(raw > 1 ? raw / 100 : raw, 0, 1);
                this.showPill({
                    iconName: 'display-brightness-symbolic',
                    text: 'Brightness',
                    level: val,
                    pct: Math.round(val * 100),
                    tone: this._accentHex,
                    durationMs: LEVEL_HIDE_MS,
                });
            });
        }

        const brightItem = qs._brightness?.quickSettingsItems?.[0];
        const brightSlider = brightItem?.slider ?? null;
        if (brightSlider && !this._boundToggles.has(brightSlider)) {
            this._boundToggles.add(brightSlider);
            this._connect(brightSlider, 'notify::value', () => {
                if (!this._ready || this._wasRecentlyHandledByOsd('brightness'))
                    return;
                const val = clamp(brightSlider.value, 0, 1);
                this.showPill({
                    iconName: 'display-brightness-symbolic',
                    text: 'Brightness',
                    level: val,
                    pct: Math.round(val * 100),
                    tone: this._accentHex,
                    durationMs: LEVEL_HIDE_MS,
                });
            });
        }
    }

    _watchGSettingsToggles() {
        // Do Not Disturb
        try {
            this._notifSettings = new Gio.Settings({
                schema_id: 'org.gnome.desktop.notifications',
            });
            this._prevDnd = !this._notifSettings.get_boolean('show-banners');
            this._connect(this._notifSettings, 'changed::show-banners', () => {
                const dnd = !this._notifSettings.get_boolean('show-banners');
                if (dnd === this._prevDnd)
                    return;
                this._prevDnd = dnd;
                if (!this._ready)
                    return;
                this.showPill({
                    iconName: dnd
                        ? 'notifications-disabled-symbolic'
                        : 'preferences-system-notifications-symbolic',
                    text: dnd ? 'Do Not Disturb On' : 'Do Not Disturb Off',
                    tone: dnd ? this._accentHex : TONE_MUTED,
                });
            });
        } catch {
            this._notifSettings = null;
        }

        // Night Light
        try {
            this._colorSettings = new Gio.Settings({
                schema_id: 'org.gnome.settings-daemon.plugins.color',
            });
            this._prevNightLight = this._colorSettings.get_boolean('night-light-enabled');
            this._connect(this._colorSettings, 'changed::night-light-enabled', () => {
                const on = this._colorSettings.get_boolean('night-light-enabled');
                if (on === this._prevNightLight)
                    return;
                this._prevNightLight = on;
                if (!this._ready)
                    return;
                this.showPill({
                    iconName: 'night-light-symbolic',
                    text: on ? 'Night Light On' : 'Night Light Off',
                    tone: on ? TONE_WARN : TONE_MUTED,
                });
            });
        } catch {
            this._colorSettings = null;
        }
    }

    _watchPowerProfileDbus() {
        const attachProxy = (busName, objectPath, xml) => {
            try {
                const ProxyClass = Gio.DBusProxy.makeProxyWrapper(xml);
                const proxy = new ProxyClass(
                    Gio.DBus.system,
                    busName,
                    objectPath,
                    (p, err) => {
                        if (err || !p)
                            return;
                        if (this._prevPowerProfile === null && p.ActiveProfile)
                            this._prevPowerProfile = p.ActiveProfile;
                    }
                );
                this._dbusProxies.push(proxy);

                this._connect(proxy, 'g-properties-changed', (_p, changed) => {
                    const profile = unpackChangedProperty(changed, 'ActiveProfile');
                    if (typeof profile !== 'string' || !profile || profile === this._prevPowerProfile)
                        return;
                    this._prevPowerProfile = profile;
                    if (!this._ready)
                        return;

                    const map = {
                        'performance': {
                            text: 'Performance Mode',
                            icon: 'power-profile-performance-symbolic',
                            tone: TONE_WARN,
                        },
                        'balanced': {
                            text: 'Balanced Mode',
                            icon: 'power-profile-balanced-symbolic',
                            tone: this._accentHex,
                        },
                        'power-saver': {
                            text: 'Power Saver Mode',
                            icon: 'power-profile-power-saver-symbolic',
                            tone: TONE_POSITIVE,
                        },
                    };
                    const cfg = map[profile] ?? {
                        text: `Power: ${profile}`,
                        icon: 'power-profile-balanced-symbolic',
                        tone: this._accentHex,
                    };
                    this.showPill({
                        iconName: cfg.icon,
                        text: cfg.text,
                        tone: cfg.tone,
                    });
                });
            } catch {
                // Service not present
            }
        };

        attachProxy(
            'org.freedesktop.UPower.PowerProfiles',
            '/org/freedesktop/UPower/PowerProfiles',
            POWER_PROFILES_IFACE
        );
        attachProxy(
            'net.hadess.PowerProfiles',
            '/net/hadess/PowerProfiles',
            POWER_PROFILES_LEGACY_IFACE
        );
    }

    _watchUPowerDbus() {
        try {
            const ProxyClass = Gio.DBusProxy.makeProxyWrapper(UPOWER_DEVICE_IFACE);
            const proxy = new ProxyClass(
                Gio.DBus.system,
                'org.freedesktop.UPower',
                '/org/freedesktop/UPower/devices/DisplayDevice',
                (p, err) => {
                    if (err || !p)
                        return;
                    const st = p.State;
                    if (st === UPOWER_STATE_CHARGING ||
                        st === UPOWER_STATE_FULLY_CHARGED ||
                        st === UPOWER_STATE_PENDING_CHARGE)
                        this._prevCharging = true;
                    else if (st === UPOWER_STATE_DISCHARGING)
                        this._prevCharging = false;
                }
            );
            this._dbusProxies.push(proxy);

            this._connect(proxy, 'g-properties-changed', (p, changed) => {
                const st = unpackChangedProperty(changed, 'State');
                if (typeof st !== 'number')
                    return;
                let nowCharging = null;
                if (st === UPOWER_STATE_CHARGING ||
                    st === UPOWER_STATE_FULLY_CHARGED ||
                    st === UPOWER_STATE_PENDING_CHARGE)
                    nowCharging = true;
                else if (st === UPOWER_STATE_DISCHARGING)
                    nowCharging = false;

                if (nowCharging === null || nowCharging === this._prevCharging)
                    return;

                const hadPrev = this._prevCharging !== null;
                this._prevCharging = nowCharging;
                if (!this._ready || !hadPrev)
                    return;

                const pct = Number.isFinite(p.Percentage) ? Math.round(p.Percentage) : null;
                const pctSuffix = pct !== null ? ` · ${pct}%` : '';

                if (nowCharging) {
                    const label = st === UPOWER_STATE_FULLY_CHARGED
                        ? `Plugged In${pctSuffix}`
                        : `Charging${pctSuffix}`;
                    this.showPill({
                        iconName: 'battery-good-charging-symbolic',
                        text: label,
                        tone: TONE_POSITIVE,
                    });
                } else {
                    this.showPill({
                        iconName: 'battery-good-symbolic',
                        text: `Unplugged${pctSuffix}`,
                        tone: TONE_WARN,
                    });
                }
            });
        } catch {
            // Desktop without UPower battery
        }
    }

    _watchDevices() {
        // 1. USB / Bluetooth hardware events via GUdev
        if (GUdev) {
            try {
                this._udevClient = new GUdev.Client({ subsystems: ['usb', 'bluetooth'] });

                // Seed currently connected USB devices so disconnect shows their friendly name
                for (const dev of this._udevClient.query_by_subsystem('usb') ?? []) {
                    if (dev.get_devtype?.() === 'usb_device') {
                        const path = dev.get_sysfs_path?.();
                        const label = cleanDeviceLabel(
                            dev.get_property?.('ID_MODEL_FROM_DATABASE') ||
                            dev.get_property?.('ID_MODEL') ||
                            dev.get_sysfs_attr?.('product')
                        );
                        if (path && label)
                            this._udevDevices.set(path, label);
                    }
                }

                this._connect(this._udevClient, 'uevent', (_client, action, device) => {
                    if (!this._ready || (action !== 'add' && action !== 'remove'))
                        return;

                    const subsys = device.get_subsystem?.();
                    const devtype = device.get_devtype?.();
                    const sysPath = device.get_sysfs_path?.() ?? '';

                    if (subsys === 'usb' && devtype !== 'usb_device')
                        return;
                    if (subsys === 'bluetooth' && devtype !== 'link')
                        return;

                    let name = '';
                    if (action === 'add') {
                        name = cleanDeviceLabel(
                            device.get_property?.('ID_MODEL_FROM_DATABASE') ||
                            device.get_property?.('ID_MODEL') ||
                            device.get_sysfs_attr?.('product')
                        );
                        if (sysPath && name)
                            this._udevDevices.set(sysPath, name);
                    } else {
                        name = this._udevDevices.get(sysPath) || '';
                        if (sysPath)
                            this._udevDevices.delete(sysPath);
                    }

                    const fallback = subsys === 'bluetooth' ? 'Bluetooth Device' : 'Device';
                    const display = name || fallback;
                    const connected = action === 'add';

                    this._showDevicePill({
                        connected,
                        name: display,
                        isBluetooth: subsys === 'bluetooth',
                    });
                });
            } catch {
                this._udevClient = null;
            }
        }

        // 2. Removable storage volumes via Gio.VolumeMonitor
        try {
            this._volumeMonitor = Gio.VolumeMonitor.get();
            this._connect(this._volumeMonitor, 'volume-added', (_mon, vol) => {
                if (!this._ready)
                    return;
                const name = cleanDeviceLabel(vol?.get_name?.()) || 'Drive';
                this._showDevicePill({ connected: true, name, isDrive: true });
            });
            this._connect(this._volumeMonitor, 'volume-removed', (_mon, vol) => {
                if (!this._ready)
                    return;
                const name = cleanDeviceLabel(vol?.get_name?.()) || 'Drive';
                this._showDevicePill({ connected: false, name, isDrive: true });
            });
        } catch {
            this._volumeMonitor = null;
        }
    }

    _showDevicePill({ connected, name, isBluetooth = false, isDrive = false }) {
        const nowUs = GLib.get_monotonic_time();
        // Coalesce burst uevent + volume-monitor events for the same plug/unplug
        if (this._lastDeviceEventUs > 0 && (nowUs - this._lastDeviceEventUs) < 450_000) {
            // Allow volume-monitor's nicer drive label to refine generic "Device"
            if (!isDrive)
                return;
        }
        this._lastDeviceEventUs = nowUs;

        const iconName = isBluetooth
            ? (connected ? 'bluetooth-active-symbolic' : 'bluetooth-disabled-symbolic')
            : isDrive
                ? 'drive-removable-media-symbolic'
                : 'media-removable-symbolic';

        this.showPill({
            iconName,
            text: `${name} ${connected ? 'Connected' : 'Disconnected'}`,
            tone: connected ? TONE_POSITIVE : TONE_MUTED,
            durationMs: STATUS_HIDE_MS,
        });
    }

    showPill({
        gicon = null,
        iconName = null,
        text = '',
        level = null,
        pct = null,
        tone = null,
        durationMs = STATUS_HIDE_MS,
    }) {
        if (!this._pill || Main.sessionMode.isLocked || Main.sessionMode.currentMode === 'unlock-dialog')
            return;

        const color = tone || this._accentHex;

        if (gicon) {
            this._icon.gicon = gicon;
        } else if (iconName) {
            this._icon.icon_name = iconName;
        }
        this._icon.set_style(`color: ${color};`);

        this._label.text = text;

        const hasLevel = typeof level === 'number' && Number.isFinite(level);
        if (hasLevel) {
            const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const trackW = Math.round(112 * scaleFactor);
            const fillW = Math.round(trackW * clamp(level, 0, 1));
            this._barTrack.set_width(trackW);
            this._barFill.set_width(fillW);
            this._barFill.set_style(`background-color: ${color};`);
            this._barTrack.show();

            if (pct !== null && pct !== undefined) {
                this._pctLabel.text = `${pct}%`;
                this._pctLabel.show();
            } else {
                this._pctLabel.hide();
            }
        } else {
            this._barTrack.hide();
            this._pctLabel.hide();
        }

        if (this._hideTimerId) {
            GLib.Source.remove(this._hideTimerId);
            this._hideTimerId = 0;
        }

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._pill.remove_all_transitions();

        Main.uiGroup.set_child_above_sibling(this._pill, null);

        if (!this._isVisible) {
            this._isVisible = true;
            this._pill.opacity = 0;
            this._pill.scale_x = 0.92;
            this._pill.scale_y = 0.92;
            this._pill.translation_y = Math.round(-8 * scaleFactor);
            this._pill.show();
            this._positionPill();

            this._pill.ease({
                opacity: 255,
                scale_x: 1.0,
                scale_y: 1.0,
                translation_y: 0,
                duration: 180,
                mode: Clutter.AnimationMode.EASE_OUT_BACK,
            });
        } else {
            this._pill.opacity = 255;
            this._pill.scale_x = 1.0;
            this._pill.scale_y = 1.0;
            this._pill.translation_y = 0;
            this._pill.show();
            this._positionPill();
        }

        this._hideTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, durationMs, () => {
            this._hideTimerId = 0;
            this.hide();
            return GLib.SOURCE_REMOVE;
        });
    }

    hide() {
        if (this._hideTimerId) {
            GLib.Source.remove(this._hideTimerId);
            this._hideTimerId = 0;
        }

        if (!this._isVisible || !this._pill)
            return;

        this._isVisible = false;
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._pill.remove_all_transitions();
        this._pill.ease({
            opacity: 0,
            scale_x: 0.94,
            scale_y: 0.94,
            translation_y: Math.round(-6 * scaleFactor),
            duration: 140,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                if (!this._isVisible && this._pill)
                    this._pill.hide();
            },
        });
    }

    disable() {
        if (this._readyTimerId) {
            GLib.Source.remove(this._readyTimerId);
            this._readyTimerId = 0;
        }
        if (this._hideTimerId) {
            GLib.Source.remove(this._hideTimerId);
            this._hideTimerId = 0;
        }

        if (this._injectionManager) {
            this._injectionManager.clear();
            this._injectionManager = null;
        }

        this._clearStreamSignals(this._defaultSink, this._sinkSignals);
        this._clearStreamSignals(this._defaultSource, this._sourceSignals);
        this._defaultSink = null;
        this._defaultSource = null;
        this._mixer = null;

        for (const { obj, id } of this._signalConns) {
            try {
                obj.disconnect(id);
            } catch {
                // Already disconnected
            }
        }
        this._signalConns = [];
        this._boundToggles.clear();
        this._dbusProxies = [];
        this._notifSettings = null;
        this._colorSettings = null;
        this._udevClient = null;
        this._udevDevices.clear();
        this._volumeMonitor = null;

        if (this._pill) {
            const parent = this._pill.get_parent();
            if (parent)
                parent.remove_child(this._pill);
            this._pill.destroy();
            this._pill = null;
        }
    }
}
