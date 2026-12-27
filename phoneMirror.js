import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const POLL_INTERVAL_SECONDS = 4;
const USB_DEBOUNCE_MS = 600;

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
        for (const token of parts.slice(2)) {
            if (token.startsWith('model:')) {
                model = token.slice('model:'.length).replace(/_/g, ' ').trim();
                break;
            }
        }

        devices.push({ serial, state, model });
    }

    // Prefer authorized devices first
    devices.sort((a, b) => {
        if (a.state === b.state)
            return 0;
        return a.state === 'device' ? -1 : 1;
    });

    return devices;
}

export class PhoneMirrorManager {
    constructor(onDeviceChanged) {
        this._onDeviceChanged = onDeviceChanged;
        this._destroyed = false;
        this._checking = false;
        this._currentDevice = null;
        this._cancellable = new Gio.Cancellable();
        this._pollTimeoutId = 0;
        this._debounceTimeoutId = 0;
        this._volumeMonitor = null;
        this._volumeSignalIds = [];
        this._udevClient = null;
        this._udevSignalId = 0;

        this._scrcpyPath = GLib.find_program_in_path('scrcpy');
        this._adbPath = GLib.find_program_in_path('adb');

        if (!this.isAvailable)
            return;

        this._setupMonitors();
        this._checkDevices();

        this._pollTimeoutId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT_IDLE,
            POLL_INTERVAL_SECONDS,
            () => {
                if (this._destroyed)
                    return GLib.SOURCE_REMOVE;
                this._checkDevices();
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

    _checkDevices() {
        if (this._destroyed || this._checking || !this.isAvailable)
            return;

        this._checking = true;

        try {
            const proc = Gio.Subprocess.new(
                [this._adbPath, 'devices', '-l'],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
            );

            proc.communicate_utf8_async(null, this._cancellable, (source, res) => {
                this._checking = false;
                if (this._destroyed)
                    return;

                try {
                    const [, stdout] = source.communicate_utf8_finish(res);
                    const devices = parseAdbDevices(stdout);
                    const nextDevice = devices.length > 0 ? devices[0] : null;
                    this._setCurrentDevice(nextDevice);
                } catch {
                    // Cancelled or adb check failed
                }
            });
        } catch {
            this._checking = false;
        }
    }

    _setCurrentDevice(nextDevice) {
        const prev = this._currentDevice;
        const unchanged =
            prev?.serial === nextDevice?.serial &&
            prev?.state === nextDevice?.state &&
            prev?.model === nextDevice?.model;

        if (unchanged)
            return;

        this._currentDevice = nextDevice;
        this._onDeviceChanged?.(nextDevice);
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

    launch() {
        if (!this.isAvailable)
            return;

        const device = this._currentDevice;
        if (!device) {
            this._checkDevices();
            return;
        }

        if (device.state === 'unauthorized') {
            Main.notify(
                'Phone Mirroring',
                'Unlock your phone and tap "Allow" on the USB Debugging prompt, then click the phone button again.'
            );
            this._checkDevices();
            return;
        }

        const existingWin = this._findExistingScrcpyWindow();
        if (existingWin) {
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
                        console.warn(`[GoogleDockTheme] scrcpy exited with error: ${e.message}`);
                }
            });
        } catch (e) {
            Main.notify('Phone Mirroring', `Failed to launch scrcpy: ${e.message}`);
        }
    }

    destroy() {
        this._destroyed = true;
        this._onDeviceChanged = null;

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

        if (this._udevClient && this._udevSignalId) {
            this._udevClient.disconnect(this._udevSignalId);
            this._udevSignalId = 0;
            this._udevClient = null;
        }

        this._currentDevice = null;
    }
}
