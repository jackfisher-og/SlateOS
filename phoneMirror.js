import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const POLL_INTERVAL_SECONDS = 4;
const WIRELESS_POLL_EVERY_N_TICKS = 3; // ~12s between background wireless discovery checks
const USB_DEBOUNCE_MS = 600;
const ADB_SHORT_TIMEOUT_MS = 4500;
const ADB_CONNECT_TIMEOUT_MS = 7000;
const ADB_PAIR_TIMEOUT_MS = 12000;
const MDNS_FAIL_COOLDOWN_US = 30_000_000;
const SAVED_ADDR_COOLDOWN_US = 60_000_000;
const DEFAULT_TCPIP_PORT = 5555;

const TONE_POSITIVE = '#81c995';
const TONE_WARN = '#f6c967';
const TONE_ALERT = '#f28b82';

function isSuperKeySymbol(symbol) {
    return (
        symbol === Clutter.KEY_Super_L ||
        symbol === Clutter.KEY_Super_R ||
        symbol === Clutter.KEY_Meta_L ||
        symbol === Clutter.KEY_Meta_R
    );
}

export function isWirelessSerial(serial) {
    if (!serial)
        return false;
    if (serial.includes('_adb-tls-connect._tcp'))
        return true;
    return /^.+:\d+$/.test(serial);
}

function normalizeEndpoint(raw, defaultPort = null) {
    const trimmed = (raw ?? '').trim();
    if (!trimmed)
        return '';

    // Already has :port (IPv4:port, [IPv6]:port, or hostname:port)
    const portMatch = trimmed.match(/^(.*):(\d+)$/);
    if (portMatch) {
        const port = parseInt(portMatch[2], 10);
        if (port >= 1 && port <= 65535 && portMatch[1].length > 0)
            return trimmed;
        return '';
    }

    // Bare IPv4 or hostname with optional fallback port
    if (defaultPort && /^[a-zA-Z0-9.-]+$/.test(trimmed))
        return `${trimmed}:${defaultPort}`;

    return '';
}

function extractHost(endpoint) {
    if (!endpoint)
        return '';
    const idx = endpoint.lastIndexOf(':');
    return idx > 0 ? endpoint.slice(0, idx) : endpoint;
}

function parseAdbDevices(stdout) {
    if (!stdout)
        return [];

    const devices = [];
    const lines = stdout.split('\n');

    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('List of devices') || line.startsWith('*'))
            continue;

        const parts = line.split(/\s+/);
        if (parts.length < 2)
            continue;

        const serial = parts[0];
        const state = parts[1];
        if (state !== 'device' && state !== 'unauthorized')
            continue;

        let model = null;
        let deviceName = null;
        for (const token of parts.slice(2)) {
            if (token.startsWith('model:')) {
                model = token.slice('model:'.length).replace(/_/g, ' ').trim();
            } else if (token.startsWith('device:')) {
                deviceName = token.slice('device:'.length).replace(/_/g, ' ').trim();
            }
        }

        const transport = isWirelessSerial(serial) ? 'wireless' : 'usb';
        devices.push({
            serial,
            state,
            model: model || deviceName || null,
            transport,
        });
    }

    // Prefer authorized devices first, then USB over wireless (lower latency when plugged in)
    devices.sort((a, b) => {
        if (a.state !== b.state)
            return a.state === 'device' ? -1 : 1;
        if (a.transport !== b.transport)
            return a.transport === 'usb' ? -1 : 1;
        return a.serial.localeCompare(b.serial);
    });

    return devices;
}

function parseMdnsServices(stdout) {
    const connect = [];
    const pairing = [];
    if (!stdout)
        return { connect, pairing };

    const seenConnect = new Set();
    const seenPairing = new Set();

    for (const rawLine of stdout.split('\n')) {
        const line = rawLine.trim();
        if (!line || line.startsWith('List of') || line.startsWith('*'))
            continue;

        const parts = line.split(/\s+/);
        if (parts.length < 3)
            continue;

        const name = parts[0];
        const serviceType = parts[1];
        const address = parts[2];
        if (!normalizeEndpoint(address))
            continue;

        if (serviceType.includes('_adb-tls-connect._tcp')) {
            if (!seenConnect.has(address)) {
                seenConnect.add(address);
                connect.push({ name, type: serviceType, address });
            }
        } else if (serviceType.includes('_adb-tls-pairing._tcp')) {
            if (!seenPairing.has(address)) {
                seenPairing.add(address);
                pairing.push({ name, type: serviceType, address });
            }
        }
    }

    return { connect, pairing };
}

function parsePhoneWifiIp(stdout) {
    if (!stdout)
        return null;

    // Match `inet 192.168.x.y/24` (from `ip -f inet addr show wlan0`)
    const inetMatch = stdout.match(/\binet\s+(\d{1,3}(?:\.\d{1,3}){3})\//);
    if (inetMatch && !inetMatch[1].startsWith('127.'))
        return inetMatch[1];

    // Fallback: match `src 192.168.x.y` (from `ip route`)
    const srcMatch = stdout.match(/\bsrc\s+(\d{1,3}(?:\.\d{1,3}){3})\b/);
    if (srcMatch && !srcMatch[1].startsWith('127.'))
        return srcMatch[1];

    return null;
}

function delayMs(ms, cancellable = null) {
    return new Promise(resolve => {
        let cancelId = 0;
        let timeoutId = 0;

        const finish = () => {
            if (timeoutId) {
                GLib.Source.remove(timeoutId);
                timeoutId = 0;
            }
            if (cancelId && cancellable) {
                cancellable.disconnect(cancelId);
                cancelId = 0;
            }
            resolve();
        };

        if (cancellable?.is_cancelled()) {
            resolve();
            return;
        }

        if (cancellable)
            cancelId = cancellable.connect(() => finish());

        timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            timeoutId = 0;
            finish();
            return GLib.SOURCE_REMOVE;
        });
    });
}

function runSubprocess(argv, timeoutMs = ADB_SHORT_TIMEOUT_MS, parentCancellable = null) {
    return new Promise(resolve => {
        if (parentCancellable?.is_cancelled()) {
            resolve({ ok: false, stdout: '', stderr: 'Cancelled', exitStatus: -1, timedOut: false });
            return;
        }

        let proc;
        try {
            proc = Gio.Subprocess.new(
                argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
            );
        } catch (e) {
            resolve({ ok: false, stdout: '', stderr: e.message, exitStatus: -1, timedOut: false });
            return;
        }

        const localCancellable = new Gio.Cancellable();
        let timedOut = false;
        let parentCancelId = 0;
        let timeoutId = 0;

        const cleanup = () => {
            if (timeoutId) {
                GLib.Source.remove(timeoutId);
                timeoutId = 0;
            }
            if (parentCancelId && parentCancellable) {
                parentCancellable.disconnect(parentCancelId);
                parentCancelId = 0;
            }
        };

        if (parentCancellable) {
            parentCancelId = parentCancellable.connect(() => {
                localCancellable.cancel();
                try {
                    proc.force_exit();
                } catch {
                    // Already exited
                }
            });
        }

        if (timeoutMs > 0) {
            timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, timeoutMs, () => {
                timeoutId = 0;
                timedOut = true;
                localCancellable.cancel();
                try {
                    proc.force_exit();
                } catch {
                    // Already exited
                }
                return GLib.SOURCE_REMOVE;
            });
        }

        proc.communicate_utf8_async(null, localCancellable, (source, res) => {
            cleanup();
            try {
                const [, stdout, stderr] = source.communicate_utf8_finish(res);
                const ok = source.get_successful();
                const exitStatus = source.get_if_exited() ? source.get_exit_status() : -1;
                resolve({
                    ok,
                    stdout: stdout ?? '',
                    stderr: stderr ?? '',
                    exitStatus,
                    timedOut,
                });
            } catch (e) {
                resolve({
                    ok: false,
                    stdout: '',
                    stderr: timedOut ? 'Timed out waiting for phone' : e.message,
                    exitStatus: -1,
                    timedOut,
                });
            }
        });
    });
}

export class PhoneMirrorManager {
    constructor(optionsOrCallback) {
        if (typeof optionsOrCallback === 'function') {
            this._onDeviceChanged = optionsOrCallback;
            this._settings = null;
            this._onNotify = null;
            this._onRequestWirelessSetup = null;
        } else {
            this._onDeviceChanged = optionsOrCallback?.onDeviceChanged ?? null;
            this._settings = optionsOrCallback?.settings ?? null;
            this._onNotify = optionsOrCallback?.onNotify ?? null;
            this._onRequestWirelessSetup = optionsOrCallback?.onRequestWirelessSetup ?? null;
        }

        this._destroyed = false;
        this._checking = false;
        this._wirelessScanning = false;
        this._pollTick = 0;
        this._devices = [];
        this._currentDevice = null;
        this._failedEndpoints = new Map();
        this._cancellable = new Gio.Cancellable();
        this._pollTimeoutId = 0;
        this._debounceTimeoutId = 0;
        this._volumeMonitor = null;
        this._volumeSignalIds = [];
        this._networkMonitor = null;
        this._networkSignalId = 0;
        this._udevClient = null;
        this._udevSignalId = 0;
        this._settingsSignalIds = [];
        this._stateListeners = new Set();

        this._scrcpyPath = GLib.find_program_in_path('scrcpy');
        this._adbPath = GLib.find_program_in_path('adb');

        if (!this.isAvailable)
            return;

        this._setupMonitors();
        this._watchSettings();
        this._checkDevices();
        this._maybeAutoConnectWireless();

        this._pollTimeoutId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT_IDLE,
            POLL_INTERVAL_SECONDS,
            () => {
                if (this._destroyed)
                    return GLib.SOURCE_REMOVE;
                this._pollTick++;
                this._checkDevices();
                if (this._pollTick % WIRELESS_POLL_EVERY_N_TICKS === 0)
                    this._maybeAutoConnectWireless();
                return GLib.SOURCE_CONTINUE;
            }
        );
    }

    get isAvailable() {
        return Boolean(this._scrcpyPath && this._adbPath);
    }

    get currentDevice() {
        return this._currentDevice;
    }

    get devices() {
        return this._devices.slice();
    }

    get hasWirelessDevice() {
        return this._devices.some(d => d.transport === 'wireless');
    }

    get usbDevice() {
        return this._devices.find(d => d.transport === 'usb' && d.state === 'device') ?? null;
    }

    get wirelessDevice() {
        return this._devices.find(d => d.transport === 'wireless' && d.state === 'device') ?? null;
    }

    get savedWirelessAddress() {
        try {
            return (this._settings?.get_string('phone-wireless-address') ?? '').trim();
        } catch {
            return '';
        }
    }

    get autoConnectWireless() {
        try {
            return this._settings?.get_boolean('phone-wireless-auto-connect') ?? true;
        } catch {
            return true;
        }
    }

    addStateListener(fn) {
        this._stateListeners.add(fn);
    }

    removeStateListener(fn) {
        this._stateListeners.delete(fn);
    }

    _watchSettings() {
        if (!this._settings)
            return;

        try {
            this._settingsSignalIds.push(
                this._settings.connect('changed::phone-wireless-auto-connect', () => {
                    if (this.autoConnectWireless) {
                        this._failedEndpoints.clear();
                        this._maybeAutoConnectWireless();
                    }
                }),
                this._settings.connect('changed::phone-wireless-address', () => {
                    const addr = this.savedWirelessAddress;
                    if (addr) {
                        this._failedEndpoints.delete(addr);
                        if (this.autoConnectWireless)
                            this._maybeAutoConnectWireless();
                    }
                })
            );
        } catch {
            // Schema keys not present
        }
    }

    _setupMonitors() {
        // Watch Gio.VolumeMonitor for USB phone plug/unplug events
        try {
            this._volumeMonitor = Gio.VolumeMonitor.get();
            const schedule = () => this._scheduleCheck();
            for (const sig of ['drive-connected', 'drive-disconnected', 'volume-added', 'volume-removed'])
                this._volumeSignalIds.push(this._volumeMonitor.connect(sig, schedule));
        } catch {
            this._volumeMonitor = null;
        }

        // Watch network changes so joining Wi-Fi immediately discovers/reconnects wireless debugging
        try {
            this._networkMonitor = Gio.NetworkMonitor.get_default();
            this._networkSignalId = this._networkMonitor.connect('network-changed', (_mon, available) => {
                if (this._destroyed)
                    return;
                if (available) {
                    this._failedEndpoints.clear();
                    this._scheduleCheck();
                    this._maybeAutoConnectWireless();
                } else {
                    this._scheduleCheck();
                }
            });
        } catch {
            this._networkMonitor = null;
        }

        // Also try GUdev for instant raw USB device plug/unplug detection (even in charge-only/ADB mode)
        this._initUdevMonitor();
    }

    async _initUdevMonitor() {
        try {
            const { default: GUdev } = await import('gi://GUdev');
            if (this._destroyed)
                return;

            this._udevClient = new GUdev.Client({ subsystems: ['usb'] });
            this._udevSignalId = this._udevClient.connect('uevent', (_client, action) => {
                if (action === 'add' || action === 'remove' || action === 'change')
                    this._scheduleCheck();
            });
        } catch {
            // GUdev typelib not installed; VolumeMonitor + periodic ADB check still handle detection
        }
    }

    _scheduleCheck() {
        if (this._destroyed || !this.isAvailable)
            return;

        if (this._debounceTimeoutId) {
            GLib.Source.remove(this._debounceTimeoutId);
            this._debounceTimeoutId = 0;
        }

        this._debounceTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT_IDLE,
            USB_DEBOUNCE_MS,
            () => {
                this._debounceTimeoutId = 0;
                if (!this._destroyed)
                    this._checkDevices();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    async refreshNow({ triggerWirelessAutoConnect = false } = {}) {
        if (this._destroyed || !this.isAvailable)
            return [];

        if (triggerWirelessAutoConnect) {
            this._failedEndpoints.clear();
            await this._maybeAutoConnectWireless();
        }
        return this._checkDevices();
    }

    async _checkDevices() {
        if (this._destroyed || this._checking || !this.isAvailable)
            return this._devices;

        this._checking = true;
        try {
            const res = await runSubprocess(
                [this._adbPath, 'devices', '-l'],
                ADB_SHORT_TIMEOUT_MS,
                this._cancellable
            );
            if (this._destroyed)
                return [];

            if (res.ok) {
                const devices = parseAdbDevices(res.stdout);
                this._setDevices(devices);
            }
        } finally {
            this._checking = false;
        }

        return this._devices;
    }

    _setDevices(nextDevices) {
        const prev = this._devices;
        let unchanged = prev.length === nextDevices.length;
        if (unchanged) {
            for (let i = 0; i < prev.length; i++) {
                if (prev[i].serial !== nextDevices[i].serial ||
                    prev[i].state !== nextDevices[i].state ||
                    prev[i].model !== nextDevices[i].model ||
                    prev[i].transport !== nextDevices[i].transport) {
                    unchanged = false;
                    break;
                }
            }
        }

        if (unchanged)
            return;

        this._devices = nextDevices;
        this._currentDevice = nextDevices.length > 0 ? nextDevices[0] : null;
        this._onDeviceChanged?.(this._currentDevice, this._devices);
        for (const fn of this._stateListeners) {
            try {
                fn(this._currentDevice, this._devices);
            } catch {
                // Ignore listener error
            }
        }
    }

    async discoverMdnsServices() {
        if (this._destroyed || !this.isAvailable)
            return { connect: [], pairing: [] };

        const res = await runSubprocess(
            [this._adbPath, 'mdns', 'services'],
            ADB_SHORT_TIMEOUT_MS,
            this._cancellable
        );
        if (!res.ok)
            return { connect: [], pairing: [] };

        return parseMdnsServices(res.stdout);
    }

    async _maybeAutoConnectWireless() {
        if (this._destroyed || !this.isAvailable || this._wirelessScanning)
            return;
        if (!this.autoConnectWireless)
            return;
        if (this._networkMonitor && !this._networkMonitor.get_network_available())
            return;
        // Skip background auto-connect if a wireless device is already connected
        if (this.hasWirelessDevice)
            return;

        this._wirelessScanning = true;
        try {
            const nowUs = GLib.get_monotonic_time();
            const connectedSerials = new Set(this._devices.map(d => d.serial));
            let connectedAny = false;

            // 1. Discover Android 11+ Wireless Debugging mDNS connect services
            const { connect } = await this.discoverMdnsServices();
            if (this._destroyed)
                return;

            for (const svc of connect) {
                if (this._destroyed)
                    return;
                if (connectedSerials.has(svc.address))
                    continue;
                const lastFail = this._failedEndpoints.get(svc.address) ?? 0;
                if (lastFail > 0 && (nowUs - lastFail) < MDNS_FAIL_COOLDOWN_US)
                    continue;

                const result = await this.connectWireless(svc.address, { save: false, silent: true });
                if (result.ok) {
                    connectedAny = true;
                    break;
                }
                this._failedEndpoints.set(svc.address, GLib.get_monotonic_time());
            }

            // 2. Fallback to saved static IP:port (e.g. tcpip 5555 or manually connected endpoint)
            if (!connectedAny && !this._destroyed) {
                const saved = this.savedWirelessAddress;
                if (saved && !connectedSerials.has(saved)) {
                    const lastFail = this._failedEndpoints.get(saved) ?? 0;
                    if (lastFail === 0 || (nowUs - lastFail) >= SAVED_ADDR_COOLDOWN_US) {
                        const result = await this.connectWireless(saved, { save: false, silent: true });
                        if (!result.ok)
                            this._failedEndpoints.set(saved, GLib.get_monotonic_time());
                    }
                }
            }
        } finally {
            this._wirelessScanning = false;
        }
    }

    async connectWireless(rawAddress, { save = true, silent = false } = {}) {
        if (!this.isAvailable)
            return { ok: false, message: 'adb or scrcpy is not installed.' };

        const endpoint = normalizeEndpoint(rawAddress, DEFAULT_TCPIP_PORT);
        if (!endpoint)
            return { ok: false, message: 'Enter a valid IP:Port (e.g. 192.168.1.42:41357).' };

        const res = await runSubprocess(
            [this._adbPath, 'connect', endpoint],
            ADB_CONNECT_TIMEOUT_MS,
            this._cancellable
        );

        const combined = `${res.stdout}\n${res.stderr}`.trim();
        const lower = combined.toLowerCase();
        const succeeded =
            res.ok &&
            (lower.includes('connected to') || lower.includes('already connected to')) &&
            !lower.includes('failed') &&
            !lower.includes('cannot') &&
            !lower.includes('unable') &&
            !lower.includes('refused');

        if (!succeeded) {
            const firstLine = combined.split('\n').map(s => s.trim()).filter(Boolean)[0];
            return {
                ok: false,
                message: firstLine || `Could not connect to ${endpoint}`,
                address: endpoint,
            };
        }

        this._failedEndpoints.delete(endpoint);

        if (save && this._settings) {
            try {
                if (this._settings.get_string('phone-wireless-address') !== endpoint)
                    this._settings.set_string('phone-wireless-address', endpoint);
            } catch {
                // Ignore schema write errors
            }
        }

        await this._checkDevices();

        if (!silent) {
            const label = this.wirelessDevice?.model ?? endpoint;
            this._onNotify?.({
                iconName: 'network-wireless-signal-excellent-symbolic',
                text: `${label} Connected (Wireless)`,
                tone: TONE_POSITIVE,
            });
        }

        return {
            ok: true,
            message: `Connected to ${endpoint}`,
            address: endpoint,
        };
    }

    async pairWireless(rawAddress, rawCode) {
        if (!this.isAvailable)
            return { ok: false, message: 'adb or scrcpy is not installed.' };

        const endpoint = normalizeEndpoint(rawAddress);
        if (!endpoint)
            return { ok: false, message: 'Enter the Pairing IP:Port shown on your phone.' };

        const code = (rawCode ?? '').replace(/[\s-]+/g, '').trim();
        if (!code)
            return { ok: false, message: 'Enter the 6-digit Wi-Fi pairing code from your phone.' };

        const res = await runSubprocess(
            [this._adbPath, 'pair', endpoint, code],
            ADB_PAIR_TIMEOUT_MS,
            this._cancellable
        );

        const combined = `${res.stdout}\n${res.stderr}`.trim();
        const lower = combined.toLowerCase();
        const paired = res.ok && lower.includes('successfully paired');

        if (!paired) {
            const firstLine = combined.split('\n').map(s => s.trim()).filter(Boolean)[0];
            return {
                ok: false,
                message: firstLine || 'Pairing failed. Check the IP, port, and 6-digit code.',
            };
        }

        // Wait briefly for Android's _adb-tls-connect._tcp mDNS service to settle, then auto-connect
        const pairHost = extractHost(endpoint);
        let connectedAddress = null;

        for (let attempt = 0; attempt < 2; attempt++) {
            await delayMs(attempt === 0 ? 700 : 900, this._cancellable);
            if (this._destroyed)
                return { ok: true, message: 'Paired.', connected: false };

            // First check if adb's built-in mDNS already auto-connected the phone
            await this._checkDevices();
            if (this.wirelessDevice) {
                connectedAddress = this.wirelessDevice.serial;
                break;
            }

            const { connect } = await this.discoverMdnsServices();
            const match =
                connect.find(s => extractHost(s.address) === pairHost) ??
                connect[0] ??
                null;

            if (match) {
                const conn = await this.connectWireless(match.address, { save: true, silent: true });
                if (conn.ok) {
                    connectedAddress = match.address;
                    break;
                }
            }
        }

        if (connectedAddress) {
            const label = this.wirelessDevice?.model ?? connectedAddress;
            this._onNotify?.({
                iconName: 'network-wireless-signal-excellent-symbolic',
                text: `Paired & Connected ${label}`,
                tone: TONE_POSITIVE,
            });
            return {
                ok: true,
                connected: true,
                connectedAddress,
                message: `Paired and connected to ${label}.`,
            };
        }

        this._onNotify?.({
            iconName: 'emblem-ok-symbolic',
            text: 'Phone Paired — Enter Connect Port if Needed',
            tone: TONE_POSITIVE,
        });
        return {
            ok: true,
            connected: false,
            message: 'Paired! Switch to Connect and enter the IP:Port shown on Wireless debugging.',
        };
    }

    async enableWirelessFromUsb(device = null) {
        if (!this.isAvailable)
            return { ok: false, message: 'adb or scrcpy is not installed.' };

        const usb = device?.transport === 'usb' ? device : this.usbDevice;
        if (!usb)
            return { ok: false, message: 'No USB-connected phone found.' };

        // 1. Discover the phone's Wi-Fi IP address
        let ip = null;
        const wlanRes = await runSubprocess(
            [this._adbPath, '-s', usb.serial, 'shell', 'ip', '-f', 'inet', 'addr', 'show', 'wlan0'],
            ADB_SHORT_TIMEOUT_MS,
            this._cancellable
        );
        ip = parsePhoneWifiIp(wlanRes.stdout);

        if (!ip) {
            const routeRes = await runSubprocess(
                [this._adbPath, '-s', usb.serial, 'shell', 'ip', 'route'],
                ADB_SHORT_TIMEOUT_MS,
                this._cancellable
            );
            ip = parsePhoneWifiIp(routeRes.stdout);
        }

        if (!ip) {
            return {
                ok: false,
                message: 'Could not detect phone Wi-Fi IP. Make sure the phone is on the same Wi-Fi network.',
            };
        }

        // 2. Switch adbd on the phone to TCP/IP mode on port 5555
        const tcpRes = await runSubprocess(
            [this._adbPath, '-s', usb.serial, 'tcpip', String(DEFAULT_TCPIP_PORT)],
            ADB_SHORT_TIMEOUT_MS,
            this._cancellable
        );
        if (!tcpRes.ok) {
            const msg = `${tcpRes.stdout}\n${tcpRes.stderr}`.trim().split('\n')[0];
            return { ok: false, message: msg || 'Failed to enable TCP/IP mode on phone.' };
        }

        // 3. Give adbd a moment to restart on port 5555, then connect
        await delayMs(1200, this._cancellable);
        if (this._destroyed)
            return { ok: false, message: 'Cancelled.' };

        const target = `${ip}:${DEFAULT_TCPIP_PORT}`;
        let conn = await this.connectWireless(target, { save: true, silent: true });
        if (!conn.ok && !this._destroyed) {
            await delayMs(800, this._cancellable);
            conn = await this.connectWireless(target, { save: true, silent: true });
        }

        if (conn.ok) {
            this._onNotify?.({
                iconName: 'network-wireless-signal-excellent-symbolic',
                text: `Wireless Ready (${target}) — You can unplug USB`,
                tone: TONE_POSITIVE,
                durationMs: 3600,
            });
            return {
                ok: true,
                address: target,
                message: `Connected wirelessly to ${target}. You can unplug the USB cable.`,
            };
        }

        return conn;
    }

    async disconnectWireless(serial = null) {
        if (!this.isAvailable)
            return { ok: false, message: 'adb is not installed.' };

        const argv = serial
            ? [this._adbPath, 'disconnect', serial]
            : [this._adbPath, 'disconnect'];

        const res = await runSubprocess(argv, ADB_SHORT_TIMEOUT_MS, this._cancellable);
        if (serial)
            this._failedEndpoints.set(serial, GLib.get_monotonic_time());
        else if (this.savedWirelessAddress)
            this._failedEndpoints.set(this.savedWirelessAddress, GLib.get_monotonic_time());

        await this._checkDevices();

        this._onNotify?.({
            iconName: 'network-wireless-offline-symbolic',
            text: 'Wireless Phone Disconnected',
            tone: TONE_WARN,
        });

        return {
            ok: res.ok,
            message: `${res.stdout}\n${res.stderr}`.trim() || 'Disconnected.',
        };
    }

    _findExistingScrcpyWindow() {
        try {
            const windows = global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null);
            for (const win of windows) {
                const wmClass = (win.get_wm_class?.() ?? '').toLowerCase();
                const wmInstance = (win.get_wm_class_instance?.() ?? '').toLowerCase();
                if (wmClass === 'scrcpy' || wmInstance === 'scrcpy')
                    return win;
            }
        } catch {
            return null;
        }
        return null;
    }

    launch(targetDevice = null) {
        if (!this.isAvailable)
            return;

        const device = targetDevice ?? this._currentDevice;
        if (!device) {
            this._onRequestWirelessSetup?.();
            this._checkDevices();
            return;
        }

        if (device.state === 'unauthorized') {
            const promptType = device.transport === 'wireless'
                ? 'Wireless Debugging'
                : 'USB Debugging';
            Main.notify(
                'Phone Mirroring',
                `Unlock your phone and tap "Allow" on the ${promptType} prompt, then click the phone button again.`
            );
            this._checkDevices();
            return;
        }

        const existingWin = this._findExistingScrcpyWindow();
        if (existingWin && !targetDevice) {
            Main.activateWindow(existingWin);
            return;
        }

        try {
            const argv = [this._scrcpyPath, '-s', device.serial];
            const proc = Gio.Subprocess.new(argv, Gio.SubprocessFlags.NONE);
            proc.wait_check_async(null, (source, res) => {
                try {
                    source.wait_check_finish(res);
                } catch (e) {
                    if (!this._destroyed)
                        console.warn(`[SlateOS] scrcpy exited with error: ${e.message}`);
                }
            });
        } catch (e) {
            Main.notify('Phone Mirroring', `Failed to launch scrcpy: ${e.message}`);
        }
    }

    destroy() {
        this._destroyed = true;
        this._onDeviceChanged = null;
        this._onNotify = null;
        this._onRequestWirelessSetup = null;
        this._stateListeners.clear();

        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }

        if (this._pollTimeoutId) {
            GLib.Source.remove(this._pollTimeoutId);
            this._pollTimeoutId = 0;
        }

        if (this._debounceTimeoutId) {
            GLib.Source.remove(this._debounceTimeoutId);
            this._debounceTimeoutId = 0;
        }

        if (this._volumeMonitor) {
            for (const id of this._volumeSignalIds)
                this._volumeMonitor.disconnect(id);
            this._volumeSignalIds = [];
            this._volumeMonitor = null;
        }

        if (this._networkMonitor && this._networkSignalId) {
            this._networkMonitor.disconnect(this._networkSignalId);
            this._networkSignalId = 0;
            this._networkMonitor = null;
        }

        if (this._udevClient && this._udevSignalId) {
            this._udevClient.disconnect(this._udevSignalId);
            this._udevSignalId = 0;
            this._udevClient = null;
        }

        if (this._settings && this._settingsSignalIds.length > 0) {
            for (const id of this._settingsSignalIds)
                this._settings.disconnect(id);
        }
        this._settingsSignalIds = [];
        this._settings = null;
        this._devices = [];
        this._currentDevice = null;
        this._failedEndpoints.clear();
    }
}

export class PhoneWirelessPanel {
    constructor({ settings, phoneMirror }) {
        this._settings = settings;
        this._phoneMirror = phoneMirror;

        this._isOpen = false;
        this._grab = null;
        this._activeTab = 'pair'; // 'pair' | 'connect'
        this._busy = false;
        this._mdnsPollId = 0;
        this._superKeyDown = false;
        this._superComboUsed = false;
        this._lastDiscovered = { connect: [], pairing: [] };

        this._stateListener = () => {
            if (this._isOpen)
                this._rebuildDevicesSection();
        };
        this._phoneMirror?.addStateListener(this._stateListener);

        this._buildUI();
    }

    get isOpen() {
        return this._isOpen;
    }

    _buildUI() {
        this._backdrop = new St.Widget({
            name: 'slateOSPhoneWirelessBackdrop',
            style_class: 'slateos-wireless-backdrop',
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
            const type = event.type();

            if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN) {
                if (type === Clutter.EventType.BUTTON_PRESS && this._superKeyDown)
                    this._superComboUsed = true;

                const source = event.get_source?.();
                const inPanel = Boolean(source && this._panel.contains(source));
                const inAnyEntry =
                    Boolean(source && this._pairAddrEntry?.contains(source)) ||
                    Boolean(source && this._pairCodeEntry?.contains(source)) ||
                    Boolean(source && this._connectAddrEntry?.contains(source));

                if (inPanel && !inAnyEntry && this._hasEntryFocus())
                    global.stage.set_key_focus(this._backdrop);

                return Clutter.EVENT_PROPAGATE;
            }

            if (type === Clutter.EventType.KEY_PRESS) {
                const sym = event.get_key_symbol();
                if (isSuperKeySymbol(sym)) {
                    this._superKeyDown = true;
                    this._superComboUsed = false;
                    return Clutter.EVENT_PROPAGATE;
                }
                if (this._superKeyDown)
                    this._superComboUsed = true;

                if (sym === Clutter.KEY_Escape) {
                    this.close();
                    return Clutter.EVENT_STOP;
                }
            } else if (type === Clutter.EventType.KEY_RELEASE) {
                const sym = event.get_key_symbol();
                if (isSuperKeySymbol(sym)) {
                    const wasCombo = this._superComboUsed;
                    this._superKeyDown = false;
                    this._superComboUsed = false;
                    if (!wasCombo && this._isOpen) {
                        this.close();
                        return Clutter.EVENT_STOP;
                    }
                }
            }

            return Clutter.EVENT_PROPAGATE;
        });

        this._panel = new St.BoxLayout({
            name: 'slateOSPhoneWirelessPanel',
            style_class: 'slateos-wireless-panel',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
        });

        // Header
        const header = new St.BoxLayout({
            style_class: 'slateos-wireless-header',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const titleCol = new St.BoxLayout({
            style_class: 'slateos-wireless-title-col',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        titleCol.add_child(new St.Label({
            style_class: 'slateos-wireless-title',
            text: 'Wireless Phone Mirroring',
            x_align: Clutter.ActorAlign.START,
        }));

        titleCol.add_child(new St.Label({
            style_class: 'slateos-wireless-subtitle',
            text: 'Pair via Android Wireless Debugging or connect over Wi-Fi',
            x_align: Clutter.ActorAlign.START,
        }));

        this._scanBtn = new St.Button({
            style_class: 'slateos-wireless-icon-btn',
            can_focus: false,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                icon_name: 'view-refresh-symbolic',
                icon_size: 15,
            }),
        });
        this._scanBtn.connect('clicked', () => this._scanServicesAndDevices(true));

        const closeBtn = new St.Button({
            style_class: 'slateos-wireless-close',
            can_focus: false,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                icon_name: 'window-close-symbolic',
                icon_size: 15,
            }),
        });
        closeBtn.connect('clicked', () => this.close());

        header.add_child(titleCol);
        header.add_child(this._scanBtn);
        header.add_child(closeBtn);
        this._panel.add_child(header);

        // Connected devices list (hidden when empty)
        this._devicesSection = new St.BoxLayout({
            style_class: 'slateos-wireless-devices',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });
        this._panel.add_child(this._devicesSection);

        // Mode Tabs: Pair (Android 11+) | Connect (IP:Port)
        const tabsRow = new St.BoxLayout({
            style_class: 'slateos-wireless-tabs',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });

        this._pairTabBtn = new St.Button({
            style_class: 'slateos-wireless-tab active',
            label: 'Pair (Android 11+)',
            can_focus: false,
            track_hover: true,
            x_expand: true,
        });
        this._pairTabBtn.connect('clicked', () => this._setActiveTab('pair'));

        this._connectTabBtn = new St.Button({
            style_class: 'slateos-wireless-tab',
            label: 'Connect (IP:Port)',
            can_focus: false,
            track_hover: true,
            x_expand: true,
        });
        this._connectTabBtn.connect('clicked', () => this._setActiveTab('connect'));

        tabsRow.add_child(this._pairTabBtn);
        tabsRow.add_child(this._connectTabBtn);
        this._panel.add_child(tabsRow);

        // --- Pair Tab Body ---
        this._pairBody = new St.BoxLayout({
            style_class: 'slateos-wireless-body',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        const pairHint = new St.Label({
            style_class: 'slateos-wireless-hint',
            text: 'On your phone: Developer options → Wireless debugging → Pair device with pairing code.',
            x_align: Clutter.ActorAlign.START,
        });
        pairHint.clutter_text.line_wrap = true;
        this._pairBody.add_child(pairHint);

        this._pairingChipsBox = new St.BoxLayout({
            style_class: 'slateos-wireless-chips',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });
        this._pairBody.add_child(this._pairingChipsBox);

        this._pairAddrEntry = this._createEntry('Pairing IP:Port (e.g. 192.168.1.42:37123)');
        this._pairCodeEntry = this._createEntry('6-digit Wi-Fi pairing code (e.g. 482910)');

        this._pairAddrEntry.clutter_text.connect('activate', () => {
            this._pairCodeEntry.grab_key_focus();
            global.stage.set_key_focus(this._pairCodeEntry.clutter_text);
        });
        this._pairCodeEntry.clutter_text.connect('activate', () => this._submitPair());

        this._pairSubmitBtn = new St.Button({
            style_class: 'slateos-wireless-primary-btn',
            label: 'Pair & Connect',
            can_focus: false,
            track_hover: true,
            x_expand: true,
        });
        this._pairSubmitBtn.connect('clicked', () => this._submitPair());

        this._pairBody.add_child(this._pairAddrEntry);
        this._pairBody.add_child(this._pairCodeEntry);
        this._pairBody.add_child(this._pairSubmitBtn);
        this._panel.add_child(this._pairBody);

        // --- Connect Tab Body ---
        this._connectBody = new St.BoxLayout({
            style_class: 'slateos-wireless-body',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });

        const connectHint = new St.Label({
            style_class: 'slateos-wireless-hint',
            text: 'Enter the IP:Port shown under Wireless debugging, or a TCP/IP address (defaults to port 5555).',
            x_align: Clutter.ActorAlign.START,
        });
        connectHint.clutter_text.line_wrap = true;
        this._connectBody.add_child(connectHint);

        this._connectChipsBox = new St.BoxLayout({
            style_class: 'slateos-wireless-chips',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });
        this._connectBody.add_child(this._connectChipsBox);

        this._connectAddrEntry = this._createEntry('IP:Port (e.g. 192.168.1.42:41357 or 192.168.1.42:5555)');
        this._connectAddrEntry.clutter_text.connect('activate', () => this._submitConnect());

        this._connectSubmitBtn = new St.Button({
            style_class: 'slateos-wireless-primary-btn',
            label: 'Connect Wirelessly',
            can_focus: false,
            track_hover: true,
            x_expand: true,
        });
        this._connectSubmitBtn.connect('clicked', () => this._submitConnect());

        this._connectBody.add_child(this._connectAddrEntry);
        this._connectBody.add_child(this._connectSubmitBtn);
        this._panel.add_child(this._connectBody);

        // Status footer
        this._statusLabel = new St.Label({
            style_class: 'slateos-wireless-status',
            text: 'Scanning Wi-Fi for Android Wireless Debugging…',
            x_align: Clutter.ActorAlign.START,
        });
        this._statusLabel.clutter_text.line_wrap = true;
        this._panel.add_child(this._statusLabel);

        this._backdrop.add_child(this._panel);
        Main.uiGroup.add_child(this._backdrop);
        this.applyTransparency();
    }

    _createEntry(hintText) {
        const entry = new St.Entry({
            style_class: 'slateos-wireless-entry',
            hint_text: hintText,
            can_focus: true,
            track_hover: true,
            x_expand: true,
        });
        const activate = () => {
            entry.grab_key_focus();
            global.stage.set_key_focus(entry.clutter_text);
        };
        entry.connect('button-press-event', () => {
            activate();
            return Clutter.EVENT_PROPAGATE;
        });
        entry.connect('touch-event', (_actor, event) => {
            if (event.type() === Clutter.EventType.TOUCH_BEGIN)
                activate();
            return Clutter.EVENT_PROPAGATE;
        });
        return entry;
    }

    _hasEntryFocus() {
        const focus = global.stage.key_focus;
        return Boolean(
            focus && (
                focus === this._pairAddrEntry ||
                focus === this._pairAddrEntry?.clutter_text ||
                focus === this._pairCodeEntry ||
                focus === this._pairCodeEntry?.clutter_text ||
                focus === this._connectAddrEntry ||
                focus === this._connectAddrEntry?.clutter_text
            )
        );
    }

    _setActiveTab(tab) {
        this._activeTab = tab;
        const isPair = tab === 'pair';

        this._pairBody.visible = isPair;
        this._connectBody.visible = !isPair;

        if (isPair) {
            this._pairTabBtn.add_style_class_name('active');
            this._connectTabBtn.remove_style_class_name('active');
        } else {
            this._connectTabBtn.add_style_class_name('active');
            this._pairTabBtn.remove_style_class_name('active');
        }

        if (this._isOpen)
            this._positionPanel();
    }

    _setStatus(text, tone = 'neutral') {
        this._statusLabel.text = text;
        this._statusLabel.remove_style_class_name('success');
        this._statusLabel.remove_style_class_name('error');
        if (tone === 'success')
            this._statusLabel.add_style_class_name('success');
        else if (tone === 'error')
            this._statusLabel.add_style_class_name('error');
    }

    _setBusy(busy) {
        this._busy = busy;
        this._pairSubmitBtn.reactive = !busy;
        this._connectSubmitBtn.reactive = !busy;
        this._pairSubmitBtn.opacity = busy ? 150 : 255;
        this._connectSubmitBtn.opacity = busy ? 150 : 255;
    }

    _rebuildDevicesSection() {
        this._devicesSection.destroy_all_children();
        const devices = this._phoneMirror?.devices ?? [];
        if (devices.length === 0) {
            this._devicesSection.hide();
            if (this._isOpen)
                this._positionPanel();
            return;
        }

        this._devicesSection.add_child(new St.Label({
            style_class: 'slateos-wireless-section-label',
            text: 'CONNECTED DEVICES',
            x_align: Clutter.ActorAlign.START,
        }));

        for (const dev of devices) {
            const row = new St.BoxLayout({
                style_class: 'slateos-wireless-device-row',
                orientation: Clutter.Orientation.HORIZONTAL,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const iconName = dev.transport === 'wireless'
                ? 'network-wireless-signal-excellent-symbolic'
                : 'phone-symbolic';

            const iconBadge = new St.Bin({
                style_class: 'slateos-wireless-device-badge',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                child: new St.Icon({
                    icon_name: iconName,
                    icon_size: 16,
                    style_class: 'slateos-wireless-device-icon',
                }),
            });

            const infoCol = new St.BoxLayout({
                style_class: 'slateos-wireless-device-info',
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                y_align: Clutter.ActorAlign.CENTER,
            });

            const nameLabel = new St.Label({
                style_class: 'slateos-wireless-device-name',
                text: `${dev.model || 'Android Phone'} · ${dev.transport === 'wireless' ? 'Wireless' : 'USB'}`,
                x_align: Clutter.ActorAlign.START,
            });
            nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

            const serialLabel = new St.Label({
                style_class: 'slateos-wireless-device-serial',
                text: dev.state === 'unauthorized' ? 'Unauthorized — tap Allow on phone' : dev.serial,
                x_align: Clutter.ActorAlign.START,
            });
            serialLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

            infoCol.add_child(nameLabel);
            infoCol.add_child(serialLabel);
            row.add_child(iconBadge);
            row.add_child(infoCol);

            if (dev.transport === 'usb' && dev.state === 'device') {
                const goWirelessBtn = new St.Button({
                    style_class: 'slateos-wireless-secondary-btn',
                    label: 'Go Wireless',
                    can_focus: false,
                    track_hover: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                goWirelessBtn.connect('clicked', () => this._switchUsbToWireless(dev));
                row.add_child(goWirelessBtn);
            } else if (dev.transport === 'wireless') {
                const discBtn = new St.Button({
                    style_class: 'slateos-wireless-danger-btn',
                    label: 'Disconnect',
                    can_focus: false,
                    track_hover: true,
                    y_align: Clutter.ActorAlign.CENTER,
                });
                discBtn.connect('clicked', () => this._disconnectDevice(dev.serial));
                row.add_child(discBtn);
            }

            const mirrorBtn = new St.Button({
                style_class: 'slateos-wireless-mirror-btn',
                label: 'Mirror',
                can_focus: false,
                track_hover: true,
                y_align: Clutter.ActorAlign.CENTER,
            });
            mirrorBtn.connect('clicked', () => {
                this.close();
                this._phoneMirror?.launch(dev);
            });
            row.add_child(mirrorBtn);

            this._devicesSection.add_child(row);
        }

        this._devicesSection.show();
        if (this._isOpen)
            this._positionPanel();
    }

    _rebuildDiscoveredChips({ connect, pairing }) {
        this._pairingChipsBox.destroy_all_children();
        if (pairing.length > 0) {
            this._pairingChipsBox.add_child(new St.Label({
                style_class: 'slateos-wireless-section-label',
                text: 'DETECTED PAIRING SERVICE ON WI-FI',
                x_align: Clutter.ActorAlign.START,
            }));
            for (const svc of pairing) {
                const chip = new St.Button({
                    style_class: 'slateos-wireless-chip',
                    label: `Use ${svc.address}`,
                    can_focus: false,
                    track_hover: true,
                    x_align: Clutter.ActorAlign.START,
                });
                chip.connect('clicked', () => {
                    this._pairAddrEntry.set_text(svc.address);
                    this._pairCodeEntry.grab_key_focus();
                    global.stage.set_key_focus(this._pairCodeEntry.clutter_text);
                    this._setStatus(`Filled pairing address ${svc.address}. Enter the 6-digit code.`);
                });
                this._pairingChipsBox.add_child(chip);
            }
            this._pairingChipsBox.show();

            // Auto-fill pairing IP:Port if field is currently empty
            if (!this._pairAddrEntry.get_text().trim())
                this._pairAddrEntry.set_text(pairing[0].address);
        } else {
            this._pairingChipsBox.hide();
        }

        this._connectChipsBox.destroy_all_children();
        if (connect.length > 0) {
            this._connectChipsBox.add_child(new St.Label({
                style_class: 'slateos-wireless-section-label',
                text: 'DETECTED WIRELESS DEBUGGING ON WI-FI',
                x_align: Clutter.ActorAlign.START,
            }));
            for (const svc of connect) {
                const chip = new St.Button({
                    style_class: 'slateos-wireless-chip',
                    label: `Connect to ${svc.address}`,
                    can_focus: false,
                    track_hover: true,
                    x_align: Clutter.ActorAlign.START,
                });
                chip.connect('clicked', () => {
                    this._connectAddrEntry.set_text(svc.address);
                    this._submitConnect();
                });
                this._connectChipsBox.add_child(chip);
            }
            this._connectChipsBox.show();

            if (!this._connectAddrEntry.get_text().trim())
                this._connectAddrEntry.set_text(connect[0].address);
        } else {
            this._connectChipsBox.hide();
        }

        if (this._isOpen)
            this._positionPanel();
    }

    async _scanServicesAndDevices(manual = false) {
        if (!this._isOpen || !this._phoneMirror)
            return;

        if (manual)
            this._setStatus('Scanning Wi-Fi for Android Wireless Debugging…');

        await this._phoneMirror.refreshNow({ triggerWirelessAutoConnect: false });
        const discovered = await this._phoneMirror.discoverMdnsServices();
        if (!this._isOpen)
            return;

        this._lastDiscovered = discovered;
        this._rebuildDevicesSection();
        this._rebuildDiscoveredChips(discovered);

        if (!this._busy) {
            const total = discovered.pairing.length + discovered.connect.length;
            if (total > 0) {
                this._setStatus(
                    `Found ${discovered.pairing.length} pairing and ${discovered.connect.length} wireless debugging service(s) on Wi-Fi.`
                );
            } else if (manual) {
                this._setStatus('No mDNS services detected. Enter your phone\'s IP:Port manually.');
            } else {
                this._setStatus('Waiting for phone on Wi-Fi, or enter IP:Port manually.');
            }
        }
    }

    async _submitPair() {
        if (this._busy || !this._phoneMirror)
            return;

        const addr = this._pairAddrEntry.get_text().trim();
        const code = this._pairCodeEntry.get_text().trim();

        this._setBusy(true);
        this._setStatus(`Pairing with ${addr || 'phone'}…`);

        try {
            const res = await this._phoneMirror.pairWireless(addr, code);
            if (!this._isOpen)
                return;

            if (res.ok) {
                this._pairCodeEntry.set_text('');
                this._setStatus(res.message, 'success');
                this._rebuildDevicesSection();
                if (!res.connected)
                    this._setActiveTab('connect');
            } else {
                this._setStatus(res.message, 'error');
            }
        } finally {
            this._setBusy(false);
        }
    }

    async _submitConnect() {
        if (this._busy || !this._phoneMirror)
            return;

        const addr = this._connectAddrEntry.get_text().trim();

        this._setBusy(true);
        this._setStatus(`Connecting to ${addr || 'phone'}…`);

        try {
            const res = await this._phoneMirror.connectWireless(addr, { save: true });
            if (!this._isOpen)
                return;

            if (res.ok) {
                this._setStatus(`${res.message} — Click Mirror to start.`, 'success');
                this._rebuildDevicesSection();
            } else {
                this._setStatus(res.message, 'error');
            }
        } finally {
            this._setBusy(false);
        }
    }

    async _switchUsbToWireless(dev) {
        if (this._busy || !this._phoneMirror)
            return;

        this._setBusy(true);
        this._setStatus('Enabling Wireless TCP/IP (port 5555) on USB phone…');

        try {
            const res = await this._phoneMirror.enableWirelessFromUsb(dev);
            if (!this._isOpen)
                return;
            this._setStatus(res.message, res.ok ? 'success' : 'error');
            this._rebuildDevicesSection();
        } finally {
            this._setBusy(false);
        }
    }

    async _disconnectDevice(serial) {
        if (this._busy || !this._phoneMirror)
            return;

        this._setBusy(true);
        this._setStatus(`Disconnecting ${serial}…`);

        try {
            await this._phoneMirror.disconnectWireless(serial);
            if (!this._isOpen)
                return;
            this._setStatus(`Disconnected ${serial}.`);
            this._rebuildDevicesSection();
        } finally {
            this._setBusy(false);
        }
    }

    applyTransparency() {
        if (!this._panel || !this._settings)
            return;

        const transparency = this._settings.get_int('dock-transparency');
        const alpha = Math.max(0, Math.min(1, (100 - transparency) / 100));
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
            Math.round(520 * scaleFactor),
            Math.floor(monitor.width * 0.92)
        );

        this._backdrop.set_position(monitor.x, monitor.y);
        this._backdrop.set_size(monitor.width, monitor.height);

        this._panel.set_width(panelWidth);
        const [, natHeight] = this._panel.get_preferred_height(panelWidth);
        const clampedHeight = Math.min(natHeight, Math.floor(monitor.height * 0.84));

        const panelX = Math.round((monitor.width - panelWidth) / 2);
        const panelY = Math.round((monitor.height - clampedHeight) / 2);
        this._panel.set_position(panelX, panelY);
    }

    _startMdnsPolling() {
        this._stopMdnsPolling();
        this._mdnsPollId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 4, () => {
            if (!this._isOpen) {
                this._mdnsPollId = 0;
                return GLib.SOURCE_REMOVE;
            }
            if (!this._busy)
                this._scanServicesAndDevices(false);
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopMdnsPolling() {
        if (this._mdnsPollId) {
            GLib.Source.remove(this._mdnsPollId);
            this._mdnsPollId = 0;
        }
    }

    open(initialTab = null) {
        if (this._isOpen) {
            if (initialTab)
                this._setActiveTab(initialTab);
            return;
        }

        if (Main.overview.visible)
            Main.overview.hide();

        this._isOpen = true;
        this._superKeyDown = false;
        this._superComboUsed = false;

        const saved = this._phoneMirror?.savedWirelessAddress ?? '';
        if (saved && !this._connectAddrEntry.get_text().trim())
            this._connectAddrEntry.set_text(saved);

        this._setActiveTab(initialTab ?? (saved ? 'connect' : 'pair'));
        this._rebuildDevicesSection();
        this._setStatus('Scanning Wi-Fi for Android Wireless Debugging…');

        this.applyTransparency();
        this._backdrop.show();
        Main.uiGroup.set_child_above_sibling(this._backdrop, null);
        this._positionPanel();

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._panel.remove_all_transitions();
        this._panel.opacity = 0;
        this._panel.translation_y = Math.round(14 * scaleFactor);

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

        this._scanServicesAndDevices(false);
        this._startMdnsPolling();
    }

    close({ immediate = false } = {}) {
        this._stopMdnsPolling();

        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._superKeyDown = false;
        this._superComboUsed = false;

        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }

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
            translation_y: Math.round(10 * scaleFactor),
            duration: 120,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onComplete: () => {
                if (!this._isOpen && this._backdrop)
                    this._backdrop.hide();
            },
        });
    }

    repositionIfOpen() {
        if (this._isOpen)
            this._positionPanel();
    }

    destroy() {
        this._stopMdnsPolling();

        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }

        this._isOpen = false;
        this._phoneMirror?.removeStateListener(this._stateListener);

        if (this._backdrop) {
            this._backdrop.destroy();
            this._backdrop = null;
            this._panel = null;
        }

        this._settings = null;
        this._phoneMirror = null;
    }
}
