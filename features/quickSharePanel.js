import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { applyPanelBlur } from '../core/modalPanelBase.js';

const DRAG_POLL_MS = 30;
const SCAN_POLL_MS = 4000;
const TOP_TRIGGER_MARGIN = 26;
const DRAG_EXIT_MARGIN = 96;

const TONE_POSITIVE = '#81c995';
const TONE_ALERT = '#f28b82';

function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0)
        return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let val = bytes;
    let idx = 0;
    while (val >= 1024 && idx < units.length - 1) {
        val /= 1024;
        idx++;
    }
    return `${val >= 10 || idx === 0 ? Math.round(val) : val.toFixed(1)} ${units[idx]}`;
}

function parseUriList(rawText) {
    if (!rawText)
        return [];

    const paths = [];
    for (const rawLine of rawText.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || line === 'copy' || line === 'cut')
            continue;
        if (!line.startsWith('file://'))
            continue;
        try {
            const file = Gio.File.new_for_uri(line);
            const path = file.get_path();
            if (path && GLib.file_test(path, GLib.FileTest.IS_REGULAR))
                paths.push(path);
        } catch {
            // Skip invalid URIs
        }
    }
    return paths;
}

function summarizeFiles(paths) {
    if (!paths || paths.length === 0)
        return '';
    let total = 0;
    for (const p of paths) {
        try {
            const info = Gio.File.new_for_path(p).query_info('standard::size', Gio.FileQueryInfoFlags.NONE, null);
            total += info.get_size();
        } catch {
            // Ignore
        }
    }
    if (paths.length === 1)
        return `${GLib.path_get_basename(paths[0])} · ${formatBytes(total)}`;
    return `${paths.length} files · ${formatBytes(total)}`;
}

function deviceIconName(deviceType) {
    if (deviceType === 'tablet')
        return 'tablet-symbolic';
    if (deviceType === 'laptop')
        return 'computer-symbolic';
    return 'phone-symbolic';
}

export class QuickShareDropDown {
    constructor({ settings, extensionPath, onNotify = null }) {
        this._settings = settings;
        this._extensionPath = extensionPath;
        this._onNotify = onNotify;

        this._enabled = true;
        this._destroyed = false;
        this._isOpen = false;
        this._mode = 'drag'; // 'drag' | 'transfer' | 'incoming'
        this._accentHex = '#c8cdfa';

        this._selection = null;
        this._selectionSigId = 0;
        this._transferCancellable = null;
        this._draggedPaths = [];
        this._activeDragFiles = [];
        this._dragPollId = 0;
        this._scanPollId = 0;
        this._autoCloseTimerId = 0;

        this._devices = [];
        this._devicesSignature = '';
        this._deviceCards = []; // { card, device }
        this._hoveredDeviceIndex = -1;
        this._lastHoveredDevice = null;

        this._activeTransferId = null;
        this._pendingIncoming = null;

        this._proc = null;
        this._stdin = null;
        this._stdoutStream = null;
        this._stdoutCancellable = null;
        this._helperReady = false;
        this._settingsSignalIds = [];

        this._buildUI();
    }

    get isOpen() {
        return this._isOpen;
    }

    setAccentColor(hex) {
        if (hex)
            this._accentHex = hex;
    }

    _buildUI() {
        this._panel = new St.BoxLayout({
            name: 'slateOSQuickShareDropDown',
            style_class: 'slateos-quickshare-panel',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
            visible: false,
        });

        // Header
        const header = new St.BoxLayout({
            style_class: 'slateos-quickshare-header',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const iconBadge = new St.Bin({
            style_class: 'slateos-quickshare-badge',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                icon_name: 'emblem-shared-symbolic',
                icon_size: 16,
                style_class: 'slateos-quickshare-badge-icon',
            }),
        });

        const titleCol = new St.BoxLayout({
            style_class: 'slateos-quickshare-title-col',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._titleLabel = new St.Label({
            style_class: 'slateos-quickshare-title',
            text: 'Quick Share',
            x_align: Clutter.ActorAlign.START,
        });

        this._subtitleLabel = new St.Label({
            style_class: 'slateos-quickshare-subtitle',
            text: 'Drop onto a nearby Android device',
            x_align: Clutter.ActorAlign.START,
        });
        this._subtitleLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

        titleCol.add_child(this._titleLabel);
        titleCol.add_child(this._subtitleLabel);

        this._pinBadge = new St.Label({
            style_class: 'slateos-quickshare-pin',
            text: '',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        this._rescanBtn = new St.Button({
            style_class: 'slateos-quickshare-icon-btn',
            can_focus: false,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                icon_name: 'view-refresh-symbolic',
                icon_size: 14,
            }),
        });
        this._rescanBtn.connect('clicked', () => this._requestScan());

        this._closeBtn = new St.Button({
            style_class: 'slateos-quickshare-close',
            can_focus: false,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                icon_name: 'window-close-symbolic',
                icon_size: 14,
            }),
        });
        this._closeBtn.connect('clicked', () => {
            if (this._mode === 'incoming' && this._pendingIncoming) {
                this._respondIncoming(false);
            } else if (this._mode === 'transfer' && this._activeTransferId) {
                this._sendCommand({ cmd: 'cancel', transferId: this._activeTransferId });
                this._activeTransferId = null;
            }
            this.close();
        });

        header.add_child(iconBadge);
        header.add_child(titleCol);
        header.add_child(this._pinBadge);
        header.add_child(this._rescanBtn);
        header.add_child(this._closeBtn);
        this._panel.add_child(header);

        // Devices row (shown in drag mode)
        this._devicesBox = new St.BoxLayout({
            style_class: 'slateos-quickshare-devices',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        this._panel.add_child(this._devicesBox);

        // Empty / scanning state label
        this._emptyLabel = new St.Label({
            style_class: 'slateos-quickshare-empty',
            text: 'Scanning for nearby Quick Share devices (set phone visibility to Everyone)…',
            x_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        this._emptyLabel.clutter_text.line_wrap = true;
        this._panel.add_child(this._emptyLabel);

        // Transfer progress section (shown in transfer mode)
        this._transferBox = new St.BoxLayout({
            style_class: 'slateos-quickshare-transfer',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            visible: false,
        });

        this._transferStatusLabel = new St.Label({
            style_class: 'slateos-quickshare-status',
            text: '',
            x_align: Clutter.ActorAlign.START,
        });

        this._barTrack = new St.Bin({
            style_class: 'slateos-quickshare-bar-track',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
        });
        this._barFill = new St.Widget({
            style_class: 'slateos-quickshare-bar-fill',
            width: 0,
        });
        this._barTrack.set_child(this._barFill);

        const transferActions = new St.BoxLayout({
            style_class: 'slateos-quickshare-actions',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_align: Clutter.ActorAlign.END,
            x_expand: true,
        });

        this._cancelTransferBtn = new St.Button({
            style_class: 'slateos-quickshare-secondary-btn',
            label: 'Cancel',
            can_focus: false,
            track_hover: true,
        });
        this._cancelTransferBtn.connect('clicked', () => {
            if (this._activeTransferId) {
                this._sendCommand({ cmd: 'cancel', transferId: this._activeTransferId });
                this._activeTransferId = null;
            }
            this.close();
        });
        transferActions.add_child(this._cancelTransferBtn);

        this._transferBox.add_child(this._transferStatusLabel);
        this._transferBox.add_child(this._barTrack);
        this._transferBox.add_child(transferActions);
        this._panel.add_child(this._transferBox);

        // Incoming Accept / Decline section (shown in incoming mode)
        this._incomingBox = new St.BoxLayout({
            style_class: 'slateos-quickshare-incoming',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_align: Clutter.ActorAlign.END,
            x_expand: true,
            visible: false,
        });

        this._declineBtn = new St.Button({
            style_class: 'slateos-quickshare-secondary-btn',
            label: 'Decline',
            can_focus: false,
            track_hover: true,
        });
        this._declineBtn.connect('clicked', () => this._respondIncoming(false));

        this._acceptBtn = new St.Button({
            style_class: 'slateos-quickshare-primary-btn',
            label: 'Accept',
            can_focus: false,
            track_hover: true,
        });
        this._acceptBtn.connect('clicked', () => this._respondIncoming(true));

        this._incomingBox.add_child(this._declineBtn);
        this._incomingBox.add_child(this._acceptBtn);
        this._panel.add_child(this._incomingBox);

        // Add as chrome so pointer clicks work cleanly without stealing active drag grabs
        Main.layoutManager.addChrome(this._panel, {
            trackFullscreen: false,
        });

        this.applyTransparency();
    }

    enable() {
        this._enabled = this._readBoolSetting('enable-quick-share', true);
        this._watchSettings();

        if (this._enabled) {
            this._startSelectionWatcher();
            this._startHelper();
        }
    }

    _readBoolSetting(key, fallback) {
        try {
            return this._settings?.get_boolean(key) ?? fallback;
        } catch {
            return fallback;
        }
    }

    _readStringSetting(key, fallback) {
        try {
            return this._settings?.get_string(key) ?? fallback;
        } catch {
            return fallback;
        }
    }

    _watchSettings() {
        if (!this._settings)
            return;

        try {
            this._settingsSignalIds.push(
                this._settings.connect('changed::enable-quick-share', () => {
                    const next = this._readBoolSetting('enable-quick-share', true);
                    if (next === this._enabled)
                        return;
                    this._enabled = next;
                    if (next) {
                        this._startSelectionWatcher();
                        this._startHelper();
                    } else {
                        this.close({ immediate: true });
                        this._stopDragPoll();
                        this._stopSelectionWatcher();
                        this._stopHelper();
                    }
                }),
                this._settings.connect('changed::quick-share-receive-enabled', () => {
                    this._syncReceiveSetting();
                }),
                this._settings.connect('changed::quick-share-device-name', () => {
                    this._syncReceiveSetting();
                })
            );
        } catch {
            // Schema keys missing
        }
    }

    _syncReceiveSetting() {
        if (!this._enabled || !this._helperReady)
            return;
        const recvEnabled = this._readBoolSetting('quick-share-receive-enabled', true);
        const deviceName = this._readStringSetting('quick-share-device-name', '');
        this._sendCommand({
            cmd: 'set_receive',
            enabled: recvEnabled,
            deviceName,
        });
    }

    _startHelper() {
        if (this._proc || this._destroyed || !this._extensionPath)
            return;

        const pythonPath = GLib.find_program_in_path('python3');
        const scriptPath = GLib.build_filenamev([this._extensionPath, 'features', 'quickShareHelper.py']);
        if (!pythonPath || !GLib.file_test(scriptPath, GLib.FileTest.IS_REGULAR))
            return;

        try {
            this._proc = Gio.Subprocess.new(
                [pythonPath, '-u', scriptPath],
                Gio.SubprocessFlags.STDIN_PIPE |
                Gio.SubprocessFlags.STDOUT_PIPE |
                Gio.SubprocessFlags.STDERR_SILENCE
            );
            this._stdin = this._proc.get_stdin_pipe();
            this._stdoutStream = new Gio.DataInputStream({
                base_stream: this._proc.get_stdout_pipe(),
            });
            this._stdoutCancellable = new Gio.Cancellable();
            this._readHelperLine();
        } catch (e) {
            console.error(`[SlateOS] Failed to start Quick Share helper: ${e.message}`);
            this._proc = null;
        }
    }

    _stopHelper() {
        this._helperReady = false;
        if (this._stdin) {
            try {
                this._sendCommand({ cmd: 'quit' });
            } catch {
                // Ignore
            }
        }
        if (this._stdoutCancellable) {
            this._stdoutCancellable.cancel();
            this._stdoutCancellable = null;
        }
        if (this._stdoutStream) {
            try {
                this._stdoutStream.close(null);
            } catch {
                // Ignore
            }
            this._stdoutStream = null;
        }
        if (this._stdin) {
            try {
                this._stdin.close(null);
            } catch {
                // Ignore
            }
            this._stdin = null;
        }
        if (this._proc) {
            try {
                this._proc.force_exit();
            } catch {
                // Already exited
            }
            this._proc = null;
        }
    }

    _sendCommand(obj) {
        if (!this._stdin)
            return;
        try {
            const payload = `${JSON.stringify(obj)}\n`;
            const bytes = new TextEncoder().encode(payload);
            this._stdin.write_all(bytes, null);
            this._stdin.flush(null);
        } catch {
            // Helper pipe closed
        }
    }

    _readHelperLine() {
        if (!this._stdoutStream || !this._stdoutCancellable || this._destroyed)
            return;

        const stream = this._stdoutStream;
        const cancellable = this._stdoutCancellable;

        stream.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (s, res) => {
            if (this._destroyed || s !== this._stdoutStream)
                return;

            let lineBytes;
            try {
                [lineBytes] = s.read_line_finish(res);
            } catch {
                return;
            }

            if (lineBytes === null) {
                this._helperReady = false;
                this._proc = null;
                return;
            }

            try {
                const text = new TextDecoder('utf-8').decode(lineBytes).trim();
                if (text) {
                    const msg = JSON.parse(text);
                    this._handleHelperEvent(msg);
                }
            } catch {
                // Ignore non-JSON lines
            }

            this._readHelperLine();
        });
    }

    _handleHelperEvent(msg) {
        if (!msg || typeof msg !== 'object')
            return;

        switch (msg.event) {
            case 'ready':
                this._helperReady = true;
                this._syncReceiveSetting();
                this._requestScan();
                break;

            case 'devices': {
                const nextDevices = Array.isArray(msg.devices) ? msg.devices : [];
                // During an active drag, never wipe already-displayed devices on a transient empty scan
                if (this._isOpen && this._mode === 'drag' && nextDevices.length === 0 && this._devices.length > 0)
                    break;
                this._devices = nextDevices;
                if (this._isOpen && this._mode === 'drag')
                    this._rebuildDeviceCards();
                break;
            }

            case 'transfer_pin':
                if (msg.transferId === this._activeTransferId && msg.pin) {
                    this._pinBadge.text = `PIN ${msg.pin}`;
                    this._pinBadge.show();
                    this._positionPanel();
                }
                break;

            case 'transfer_status':
                if (msg.transferId === this._activeTransferId) {
                    this._transferStatusLabel.text = msg.status || '';
                    this._positionPanel();
                }
                break;

            case 'transfer_progress':
                if (msg.transferId === this._activeTransferId) {
                    const pct = Math.max(0, Math.min(100, Number(msg.percent) || 0));
                    const verb = msg.direction === 'receive' ? 'Receiving' : 'Sending';
                    this._transferStatusLabel.text = `${verb} ${msg.fileName || ''} · ${pct}%`;
                    this._setProgressRatio(pct / 100);
                }
                break;

            case 'transfer_done':
                this._onTransferDone(msg);
                break;

            case 'incoming_request':
                this._openIncomingRequest(msg);
                break;

            default:
                break;
        }
    }

    _onTransferDone(msg) {
        if (msg.transferId !== this._activeTransferId)
            return;

        this._activeTransferId = null;

        if (msg.ok) {
            this._setProgressRatio(1);
            const text = msg.direction === 'receive'
                ? `Saved ${msg.savedPaths?.length || 1} file(s) from ${msg.senderName || 'Android'} to Downloads`
                : `Sent to ${msg.deviceName || 'Android'}`;
            this._transferStatusLabel.text = text;
            this._onNotify?.({
                iconName: 'emblem-ok-symbolic',
                text,
                tone: TONE_POSITIVE,
                durationMs: 3600,
            });
            this._scheduleAutoClose(1400);
        } else {
            const err = msg.error || 'Transfer failed';
            this._transferStatusLabel.text = err;
            if (err !== 'Cancelled') {
                this._onNotify?.({
                    iconName: 'dialog-error-symbolic',
                    text: `Quick Share: ${err}`,
                    tone: TONE_ALERT,
                    durationMs: 4000,
                });
            }
            this._scheduleAutoClose(2000);
        }
    }

    _scheduleAutoClose(ms) {
        if (this._autoCloseTimerId) {
            GLib.Source.remove(this._autoCloseTimerId);
            this._autoCloseTimerId = 0;
        }
        this._autoCloseTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            this._autoCloseTimerId = 0;
            this.close();
            return GLib.SOURCE_REMOVE;
        });
    }

    _startSelectionWatcher() {
        this._stopSelectionWatcher();
        try {
            this._selection = global.display.get_selection?.();
            if (!this._selection)
                return;

            this._selectionSigId = this._selection.connect(
                'owner-changed',
                (_sel, selectionType, selectionSource) => {
                    if (selectionType !== Meta.SelectionType.SELECTION_DND)
                        return;

                    if (!selectionSource) {
                        // Wayland clears SELECTION_DND on mouse-up BEFORE our poll ticks:
                        // commit the drop immediately if the Quick Share panel is open in drag mode!
                        if (this._isOpen && this._mode === 'drag' && this._activeDragFiles.length > 0) {
                            this._commitDragDrop();
                        } else {
                            this._draggedPaths = [];
                        }
                        return;
                    }

                    const mimes = selectionSource.get_mimetypes?.() ?? [];
                    const preferred = mimes.find(m =>
                        m === 'text/uri-list' || m === 'x-special/gnome-copied-files'
                    );
                    if (!preferred) {
                        this._draggedPaths = [];
                        return;
                    }

                    this._readDraggedUris(preferred);
                }
            );
        } catch {
            this._selection = null;
        }
    }

    _stopSelectionWatcher() {
        if (this._transferCancellable) {
            this._transferCancellable.cancel();
            this._transferCancellable = null;
        }
        if (this._selection && this._selectionSigId) {
            try {
                this._selection.disconnect(this._selectionSigId);
            } catch {
                // Ignore
            }
            this._selectionSigId = 0;
        }
        this._selection = null;
        this._draggedPaths = [];
        this._activeDragFiles = [];
    }

    _readDraggedUris(preferredMime) {
        if (!this._selection || !this._enabled)
            return;

        if (this._transferCancellable)
            this._transferCancellable.cancel();
        const cancellable = new Gio.Cancellable();
        this._transferCancellable = cancellable;

        const stream = Gio.MemoryOutputStream.new_resizable();
        try {
            this._selection.transfer_async(
                Meta.SelectionType.SELECTION_DND,
                preferredMime,
                -1,
                stream,
                cancellable,
                (sel, res) => {
                    if (this._transferCancellable === cancellable)
                        this._transferCancellable = null;

                    let paths = [];
                    try {
                        sel.transfer_finish(res);
                        stream.close(null);
                        const bytes = stream.steal_as_bytes();
                        const data = bytes?.get_data?.();
                        if (data) {
                            const text = new TextDecoder('utf-8').decode(data);
                            paths = parseUriList(text);
                        }
                    } catch {
                        paths = [];
                    }

                    this._draggedPaths = paths;
                    if (paths.length > 0 && this._enabled)
                        this._startDragPoll();
                }
            );
        } catch {
            this._draggedPaths = [];
        }
    }

    _commitDragDrop() {
        this._stopDragPoll();

        if (!this._isOpen || this._mode !== 'drag') {
            this._activeDragFiles = [];
            this._draggedPaths = [];
            return;
        }

        const files = this._activeDragFiles.length > 0
            ? this._activeDragFiles.slice()
            : this._draggedPaths.slice();
        this._activeDragFiles = [];
        this._draggedPaths = [];

        if (files.length === 0) {
            this.close();
            return;
        }

        const [px, py] = global.get_pointer();
        this._updateHoveredDevice(px, py);

        let targetDevice = null;
        if (this._hoveredDeviceIndex >= 0 && this._deviceCards[this._hoveredDeviceIndex]) {
            targetDevice = this._deviceCards[this._hoveredDeviceIndex].device;
        } else if (this._isPointInsidePanel(px, py)) {
            if (this._deviceCards.length === 1) {
                // Single nearby device: dropping anywhere on the Quick Share panel sends to it
                targetDevice = this._deviceCards[0].device;
            } else if (this._lastHoveredDevice &&
                       this._devices.some(d => d.ip === this._lastHoveredDevice.ip && d.port === this._lastHoveredDevice.port)) {
                targetDevice = this._lastHoveredDevice;
            } else if (this._deviceCards.length > 1) {
                // Pick the closest device card horizontally if dropped on padding between cards
                let bestDist = Infinity;
                for (const entry of this._deviceCards) {
                    const [cx] = entry.card.get_transformed_position();
                    const [cw] = entry.card.get_transformed_size();
                    const dist = Math.abs(px - (cx + cw / 2));
                    if (dist < bestDist) {
                        bestDist = dist;
                        targetDevice = entry.device;
                    }
                }
            }
        }

        if (targetDevice)
            this._beginSendToDevice(targetDevice, files);
        else
            this.close();
    }

    _isPointInsidePanel(px, py) {
        if (!this._panel || !this._panel.visible)
            return false;
        const [panelX, panelY] = this._panel.get_transformed_position();
        const [panelW, panelH] = this._panel.get_transformed_size();
        const pad = 14;
        return (
            px >= panelX - pad && px <= panelX + panelW + pad &&
            py >= panelY - pad && py <= panelY + panelH + pad
        );
    }

    _startDragPoll() {
        this._stopDragPoll();

        this._dragPollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DRAG_POLL_MS, () => {
            const hasFiles = this._draggedPaths.length > 0 || this._activeDragFiles.length > 0;
            if (this._destroyed || !this._enabled || !hasFiles) {
                this._dragPollId = 0;
                return GLib.SOURCE_REMOVE;
            }

            const [px, py, mods] = global.get_pointer();
            const button1Held = Boolean(mods & Clutter.ModifierType.BUTTON1_MASK);
            const monitor = Main.layoutManager.primaryMonitor;
            if (!monitor) {
                this._dragPollId = 0;
                return GLib.SOURCE_REMOVE;
            }

            const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            const topBarH = Main.panel?.height ?? Math.round(32 * scaleFactor);
            const triggerBottom = monitor.y + topBarH + Math.round(TOP_TRIGGER_MARGIN * scaleFactor);

            if (!button1Held) {
                this._dragPollId = 0;
                if (this._isOpen && this._mode === 'drag') {
                    this._commitDragDrop();
                } else {
                    this._draggedPaths = [];
                    this._activeDragFiles = [];
                }
                return GLib.SOURCE_REMOVE;
            }

            // Button 1 still held: open drop-down when dragged to top edge
            if (!this._isOpen && py <= triggerBottom &&
                px >= monitor.x && px <= monitor.x + monitor.width) {
                this._openForDrag(this._draggedPaths);
            } else if (this._isOpen && this._mode === 'drag') {
                this._updateHoveredDevice(px, py);

                const [, panelY] = this._panel.get_transformed_position();
                const [, panelH] = this._panel.get_transformed_size();
                const exitY = panelY + panelH + Math.round(DRAG_EXIT_MARGIN * scaleFactor);
                if (py > exitY) {
                    this._activeDragFiles = [];
                    this.close();
                }
            }

            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopDragPoll() {
        if (this._dragPollId) {
            GLib.Source.remove(this._dragPollId);
            this._dragPollId = 0;
        }
    }

    _startScanPoll() {
        this._stopScanPoll();
        this._requestScan();
        this._scanPollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SCAN_POLL_MS, () => {
            if (!this._isOpen || this._mode !== 'drag') {
                this._scanPollId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._requestScan();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopScanPoll() {
        if (this._scanPollId) {
            GLib.Source.remove(this._scanPollId);
            this._scanPollId = 0;
        }
    }

    _requestScan() {
        if (!this._proc && this._enabled)
            this._startHelper();
        this._sendCommand({ cmd: 'scan' });
    }

    _openForDrag(paths) {
        if (Main.sessionMode.isLocked || Main.sessionMode.currentMode === 'unlock-dialog')
            return;

        this._mode = 'drag';
        this._activeDragFiles = paths.slice();
        this._hoveredDeviceIndex = -1;
        this._lastHoveredDevice = null;
        this._devicesSignature = '';
        this._titleLabel.text = 'Quick Share';
        this._subtitleLabel.text = `Drop onto a device · ${summarizeFiles(this._activeDragFiles)}`;
        this._pinBadge.hide();
        this._rescanBtn.show();
        this._transferBox.hide();
        this._incomingBox.hide();
        this._devicesBox.show();

        this._rebuildDeviceCards();
        this._showDropDown();
        this._startScanPoll();
    }

    _openIncomingRequest(msg) {
        if (!this._enabled || Main.sessionMode.isLocked || Main.sessionMode.currentMode === 'unlock-dialog')
            return;

        this._pendingIncoming = msg;
        this._activeTransferId = msg.transferId;
        this._mode = 'incoming';

        const files = msg.files ?? [];
        const fileSummary = files.length === 1
            ? `${files[0].name} · ${formatBytes(files[0].size)}`
            : `${files.length} files · ${formatBytes(msg.totalBytes || 0)}`;

        this._titleLabel.text = `${msg.senderName || 'Android Device'} wants to share`;
        this._subtitleLabel.text = fileSummary;
        if (msg.pin) {
            this._pinBadge.text = `PIN ${msg.pin}`;
            this._pinBadge.show();
        } else {
            this._pinBadge.hide();
        }

        this._rescanBtn.hide();
        this._devicesBox.hide();
        this._emptyLabel.hide();
        this._transferBox.hide();
        this._incomingBox.show();

        this._showDropDown();
    }

    _respondIncoming(accept) {
        const pending = this._pendingIncoming;
        this._pendingIncoming = null;
        if (!pending)
            return;

        this._sendCommand({
            cmd: 'respond_incoming',
            transferId: pending.transferId,
            accept,
        });

        if (!accept) {
            this._activeTransferId = null;
            this.close();
            return;
        }

        this._mode = 'transfer';
        this._incomingBox.hide();
        this._transferBox.show();
        this._transferStatusLabel.text = `Receiving from ${pending.senderName || 'Android'}…`;
        this._setProgressRatio(0.05);
        this._positionPanel();
    }

    _beginSendToDevice(device, files) {
        this._stopScanPoll();
        this._mode = 'transfer';
        const transferId = `out-${Date.now()}`;
        this._activeTransferId = transferId;

        this._titleLabel.text = `Sending to ${device.name}`;
        this._subtitleLabel.text = summarizeFiles(files);
        this._pinBadge.hide();
        this._rescanBtn.hide();
        this._devicesBox.hide();
        this._emptyLabel.hide();
        this._incomingBox.hide();
        this._transferBox.show();
        this._transferStatusLabel.text = `Connecting to ${device.name}…`;
        this._setProgressRatio(0.05);
        this._positionPanel();

        this._sendCommand({
            cmd: 'send',
            transferId,
            ip: device.ip,
            port: device.port,
            deviceName: device.name,
            files,
        });
    }

    _rebuildDeviceCards() {
        const sig = this._devices
            .map(d => `${d.ip}:${d.port}:${d.name}:${d.deviceType}`)
            .join('|');
        if (sig === this._devicesSignature && this._deviceCards.length === this._devices.length)
            return;
        this._devicesSignature = sig;

        this._devicesBox.destroy_all_children();
        this._deviceCards = [];
        this._hoveredDeviceIndex = -1;

        if (this._devices.length === 0) {
            this._devicesBox.hide();
            this._emptyLabel.show();
            this._positionPanel();
            return;
        }

        this._emptyLabel.hide();
        this._devicesBox.show();

        for (const dev of this._devices) {
            const card = new St.Button({
                style_class: 'slateos-quickshare-device-card',
                can_focus: false,
                track_hover: true,
                x_expand: true,
            });

            const col = new St.BoxLayout({
                style_class: 'slateos-quickshare-device-col',
                orientation: Clutter.Orientation.VERTICAL,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
            });

            const badge = new St.Bin({
                style_class: 'slateos-quickshare-device-badge',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                child: new St.Icon({
                    icon_name: deviceIconName(dev.deviceType),
                    icon_size: 20,
                    style_class: 'slateos-quickshare-device-icon',
                }),
            });

            const nameLabel = new St.Label({
                style_class: 'slateos-quickshare-device-name',
                text: dev.name,
                x_align: Clutter.ActorAlign.CENTER,
            });
            nameLabel.clutter_text.ellipsize = Pango.EllipsizeMode.END;

            col.add_child(badge);
            col.add_child(nameLabel);
            card.set_child(col);

            card.connect('clicked', () => {
                const files = this._activeDragFiles.length > 0
                    ? this._activeDragFiles.slice()
                    : this._draggedPaths.slice();
                if (this._mode === 'drag' && files.length > 0) {
                    this._activeDragFiles = [];
                    this._draggedPaths = [];
                    this._beginSendToDevice(dev, files);
                }
            });

            this._deviceCards.push({ card, device: dev });
            this._devicesBox.add_child(card);
        }

        this._positionPanel();
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (this._isOpen && this._mode === 'drag') {
                const [px, py] = global.get_pointer();
                this._updateHoveredDevice(px, py);
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _updateHoveredDevice(px, py) {
        let nextIdx = -1;
        for (let i = 0; i < this._deviceCards.length; i++) {
            const { card } = this._deviceCards[i];
            const [cx, cy] = card.get_transformed_position();
            const [cw, ch] = card.get_transformed_size();
            if (cw <= 0 || ch <= 0)
                continue;
            const pad = 8;
            if (px >= cx - pad && px <= cx + cw + pad && py >= cy - pad && py <= cy + ch + pad) {
                nextIdx = i;
                break;
            }
        }

        if (nextIdx === this._hoveredDeviceIndex)
            return;

        if (this._hoveredDeviceIndex >= 0 && this._deviceCards[this._hoveredDeviceIndex])
            this._deviceCards[this._hoveredDeviceIndex].card.remove_style_class_name('drag-hover');

        this._hoveredDeviceIndex = nextIdx;
        if (nextIdx >= 0 && this._deviceCards[nextIdx]) {
            const { card, device } = this._deviceCards[nextIdx];
            card.add_style_class_name('drag-hover');
            this._lastHoveredDevice = device;
            this._subtitleLabel.text = `Release to send to ${device.name}`;
        } else {
            const files = this._activeDragFiles.length > 0 ? this._activeDragFiles : this._draggedPaths;
            if (files.length > 0)
                this._subtitleLabel.text = `Drop onto a device · ${summarizeFiles(files)}`;
        }
    }

    _setProgressRatio(ratio) {
        const clamped = Math.max(0, Math.min(1, ratio));
        const trackW = this._barTrack.width || 360;
        this._barFill.set_width(Math.round(trackW * clamped));
    }

    applyTransparency() {
        if (!this._panel || !this._settings)
            return;

        const transparency = this._settings.get_int('dock-transparency');
        const alpha = Math.max(0.82, Math.min(1, (100 - transparency) / 100));
        const rgb = this._settings.get_string('theme-mode') === 'light'
            ? '247, 247, 247'
            : '26, 26, 26';
        this._panel.set_style(
            `background-color: rgba(${rgb}, ${alpha.toFixed(2)});`
        );

        let blurEnabled = false;
        try {
            blurEnabled = this._settings.get_boolean('enable-panel-blur');
        } catch {
            blurEnabled = false;
        }
        applyPanelBlur(this._panel, blurEnabled && alpha < 0.99, { radius: 22 });
    }

    _positionPanel() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor || !this._panel)
            return;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const topBarH = Main.panel?.height ?? Math.round(32 * scaleFactor);
        const panelWidth = Math.min(
            Math.round(520 * scaleFactor),
            Math.floor(monitor.width * 0.90)
        );

        this._panel.set_width(panelWidth);
        const targetX = monitor.x + Math.round((monitor.width - panelWidth) / 2);
        const targetY = monitor.y + topBarH + Math.round(8 * scaleFactor);
        this._panel.set_position(targetX, targetY);
        Main.layoutManager._queueUpdateRegions?.();
    }

    _showDropDown() {
        if (this._autoCloseTimerId) {
            GLib.Source.remove(this._autoCloseTimerId);
            this._autoCloseTimerId = 0;
        }

        const wasOpen = this._isOpen;
        this._isOpen = true;
        this.applyTransparency();
        this._panel.show();
        Main.uiGroup.set_child_above_sibling(this._panel, null);
        this._positionPanel();

        if (!wasOpen) {
            const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
            this._panel.remove_all_transitions();
            this._panel.opacity = 0;
            this._panel.translation_y = Math.round(-28 * scaleFactor);
            this._panel.ease({
                opacity: 255,
                translation_y: 0,
                duration: 200,
                mode: Clutter.AnimationMode.EASE_OUT_QUAD,
                onComplete: () => Main.layoutManager._queueUpdateRegions?.(),
            });
        }
    }

    close({ immediate = false } = {}) {
        this._stopScanPoll();
        if (this._autoCloseTimerId) {
            GLib.Source.remove(this._autoCloseTimerId);
            this._autoCloseTimerId = 0;
        }

        if (!this._isOpen)
            return;

        this._isOpen = false;
        this._hoveredDeviceIndex = -1;
        this._panel.remove_all_transitions();

        if (immediate) {
            this._panel.opacity = 0;
            this._panel.translation_y = 0;
            this._panel.hide();
            Main.layoutManager._queueUpdateRegions?.();
            return;
        }

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._panel.ease({
            opacity: 0,
            translation_y: Math.round(-22 * scaleFactor),
            duration: 150,
            mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => {
                if (!this._isOpen && this._panel) {
                    this._panel.hide();
                    Main.layoutManager._queueUpdateRegions?.();
                }
            },
        });
    }

    repositionIfOpen() {
        if (this._isOpen)
            this._positionPanel();
    }

    disable() {
        this._destroyed = true;
        this.close({ immediate: true });
        this._stopDragPoll();
        this._stopSelectionWatcher();
        this._stopHelper();

        if (this._settings && this._settingsSignalIds.length > 0) {
            for (const id of this._settingsSignalIds)
                this._settings.disconnect(id);
        }
        this._settingsSignalIds = [];

        if (this._panel) {
            Main.layoutManager.removeChrome(this._panel);
            this._panel.destroy();
            this._panel = null;
        }

        this._deviceCards = [];
        this._devices = [];
        this._settings = null;
        this._onNotify = null;
    }
}
