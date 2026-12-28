import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const POLL_INTERVAL_MS = 1500;
const INITIAL_CPU_SAMPLE_MS = 250;

const ACCENT_DEFAULT = '#c8cdfa';
const ACCENT_WARN = '#f6c967';
const ACCENT_HIGH = '#f28b82';

function readTextFile(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        if (!ok || !bytes)
            return null;
        return new TextDecoder('utf-8').decode(bytes);
    } catch {
        return null;
    }
}

function formatBytes(bytes, { binary = false } = {}) {
    if (!Number.isFinite(bytes) || bytes < 0)
        return '—';

    const base = binary ? 1024 : 1000;
    const units = binary
        ? ['B', 'KiB', 'MiB', 'GiB', 'TiB']
        : ['B', 'KB', 'MB', 'GB', 'TB'];

    let val = bytes;
    let idx = 0;
    while (val >= base && idx < units.length - 1) {
        val /= base;
        idx++;
    }

    if (idx === 0)
        return `${Math.round(val)} ${units[idx]}`;
    if (val >= 100)
        return `${val.toFixed(0)} ${units[idx]}`;
    return `${val.toFixed(1)} ${units[idx]}`;
}

function clampPct(value) {
    if (!Number.isFinite(value))
        return 0;
    return Math.max(0, Math.min(100, Math.round(value)));
}

function accentForPercent(pct, normalAccent = ACCENT_DEFAULT) {
    if (pct >= 90)
        return ACCENT_HIGH;
    if (pct >= 75)
        return ACCENT_WARN;
    return normalAccent || ACCENT_DEFAULT;
}

function shortenModelName(name) {
    if (!name)
        return '';
    return name
        .replace(/\(R\)|\(TM\)|\(C\)/gi, '')
        .replace(/\b(Processor|CPU|with Radeon Graphics|w\/ Radeon Graphics)\b/gi, '')
        .replace(/@\s*[\d.]+\s*GHz/gi, '')
        .replace(/\s+/g, ' ')
        .trim();
}

export class SystemMonitorPanel {
    constructor({ settings, onToggleShortcut }) {
        this._settings = settings;
        this._onToggleShortcut = onToggleShortcut;

        this._isOpen = false;
        this._grab = null;
        this._pollTimeoutId = 0;
        this._initialSampleId = 0;

        this._prevCpuSample = null;
        this._cpuModel = null;
        this._cpuCount = 0;
        this._cpuMaxGhz = 0;
        this._ssdModel = null;
        this._gpuStaticName = null;
        this._nvidiaSmiPath = GLib.find_program_in_path('nvidia-smi');
        this._nvidiaProc = null;
        this._lastNvidiaData = null;

        this._cards = {};
        this._accentColor = ACCENT_DEFAULT;

        this._probeStaticHardwareInfo();
        this._buildUI();
    }

    setAccentColor(hex) {
        if (!hex)
            return;
        this._accentColor = hex;
        if (this._isOpen)
            this._refreshAll();
    }

    get isOpen() {
        return this._isOpen;
    }

    _probeStaticHardwareInfo() {
        // CPU count & brand model
        const cpuInfo = readTextFile('/proc/cpuinfo');
        if (cpuInfo) {
            const matches = cpuInfo.match(/^processor\s*:/gm);
            this._cpuCount = matches ? matches.length : 0;

            const modelMatch = cpuInfo.match(/^model name\s*:\s*(.+)$/m);
            if (modelMatch)
                this._cpuModel = shortenModelName(modelMatch[1]);
        }
        if (!this._cpuCount)
            this._cpuCount = Math.max(1, GLib.get_num_processors());

        const maxFreqRaw =
            readTextFile('/sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq') ??
            readTextFile('/sys/devices/system/cpu/cpu0/cpufreq/scaling_max_freq');
        if (maxFreqRaw) {
            const khz = parseInt(maxFreqRaw.trim(), 10);
            if (Number.isFinite(khz) && khz > 0)
                this._cpuMaxGhz = khz / 1_000_000;
        }

        // Primary block device model (NVMe / SATA SSD)
        this._ssdModel = this._detectRootBlockModel();
    }

    _detectRootBlockModel() {
        try {
            const mounts = readTextFile('/proc/mounts');
            if (mounts) {
                for (const line of mounts.split('\n')) {
                    const parts = line.split(' ');
                    if (parts.length < 2 || parts[1] !== '/')
                        continue;

                    let dev = parts[0];
                    if (dev.startsWith('/dev/')) {
                        // Resolve /dev/mapper/... or symlinks if possible
                        try {
                            const resolved = GLib.file_read_link(dev);
                            if (resolved) {
                                dev = resolved.startsWith('/')
                                    ? resolved
                                    : GLib.build_filenamev(['/dev', resolved]);
                            }
                        } catch {
                            // Not a symlink
                        }

                        const base = GLib.path_get_basename(dev);
                        let parentDev = base;
                        if (/^nvme\d+n\d+p\d+$/.test(base))
                            parentDev = base.replace(/p\d+$/, '');
                        else if (/^(sd|vd|hd)[a-z]+\d+$/.test(base))
                            parentDev = base.replace(/\d+$/, '');
                        else if (/^mmcblk\d+p\d+$/.test(base))
                            parentDev = base.replace(/p\d+$/, '');

                        const model = readTextFile(`/sys/block/${parentDev}/device/model`);
                        if (model && model.trim())
                            return model.trim();
                    }
                }
            }

            // Fallback: check first nvme/sd block device with a model
            const blockDir = Gio.File.new_for_path('/sys/block');
            if (blockDir.query_exists(null)) {
                const enumerator = blockDir.enumerate_children(
                    'standard::name',
                    Gio.FileQueryInfoFlags.NONE,
                    null
                );
                let info;
                while ((info = enumerator.next_file(null)) !== null) {
                    const name = info.get_name();
                    if (!/^(nvme\d+n\d+|sd[a-z]+)$/.test(name))
                        continue;
                    const model = readTextFile(`/sys/block/${name}/device/model`);
                    if (model && model.trim()) {
                        enumerator.close(null);
                        return model.trim();
                    }
                }
                enumerator.close(null);
            }
        } catch {
            // Fall through to default subtitle
        }

        return 'Root Storage';
    }

    _buildUI() {
        this._backdrop = new St.Widget({
            name: 'slateOSSysMonBackdrop',
            style_class: 'slateos-sysmon-backdrop',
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
            if (event.type() === Clutter.EventType.KEY_PRESS) {
                const symbol = event.get_key_symbol();
                if (symbol === Clutter.KEY_Escape) {
                    this.close();
                    return Clutter.EVENT_STOP;
                }

                const state = event.get_state();
                const hasSuper = Boolean(
                    (state & Clutter.ModifierType.SUPER_MASK) ||
                    (state & Clutter.ModifierType.MOD4_MASK)
                );
                if (hasSuper && (symbol === Clutter.KEY_c || symbol === Clutter.KEY_C)) {
                    this._onToggleShortcut?.();
                    return Clutter.EVENT_STOP;
                }
            }
            return Clutter.EVENT_PROPAGATE;
        });

        this._panel = new St.BoxLayout({
            name: 'slateOSSysMonPanel',
            style_class: 'slateos-sysmon-panel',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
        });

        // Header bar
        const header = new St.BoxLayout({
            style_class: 'slateos-sysmon-header',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const titleBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const titleLabel = new St.Label({
            style_class: 'slateos-sysmon-title',
            text: 'System Capacity',
            x_align: Clutter.ActorAlign.START,
        });
        titleBox.add_child(titleLabel);

        const shortcutChip = new St.Label({
            style_class: 'slateos-sysmon-shortcut',
            text: 'Super + C',
            y_align: Clutter.ActorAlign.CENTER,
        });

        const closeBtn = new St.Button({
            style_class: 'slateos-sysmon-close',
            can_focus: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                icon_name: 'window-close-symbolic',
                icon_size: 16,
            }),
        });
        closeBtn.connect('clicked', () => this.close());

        header.add_child(titleBox);
        header.add_child(shortcutChip);
        header.add_child(closeBtn);
        this._panel.add_child(header);

        // 2x2 Grid of containers: CPU, RAM (top) | SSD, GPU (bottom)
        const grid = new St.BoxLayout({
            style_class: 'slateos-sysmon-grid',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_expand: true,
        });

        const row1 = new St.BoxLayout({
            style_class: 'slateos-sysmon-row',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        row1.layout_manager.homogeneous = true;

        const row2 = new St.BoxLayout({
            style_class: 'slateos-sysmon-row',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        row2.layout_manager.homogeneous = true;

        this._cards.cpu = this._createMetricCard({
            title: 'CPU',
            subtitle: this._cpuModel || `${this._cpuCount} Threads`,
            iconNames: ['processor-symbolic', 'cpu-symbolic', 'computer-symbolic'],
        });
        this._cards.ram = this._createMetricCard({
            title: 'RAM',
            subtitle: 'System Memory',
            iconNames: [
                'ram-symbolic',
                'memory-symbolic',
                'media-memory-symbolic',
                'preferences-system-symbolic',
            ],
        });
        this._cards.ssd = this._createMetricCard({
            title: 'SSD',
            subtitle: this._ssdModel || 'Root Storage',
            iconNames: [
                'drive-harddisk-solidstate-symbolic',
                'drive-harddisk-symbolic',
            ],
        });
        this._cards.gpu = this._createMetricCard({
            title: 'GPU',
            subtitle: 'Graphics Processor',
            iconNames: ['gpu-symbolic', 'video-display-symbolic', 'computer-symbolic'],
        });

        row1.add_child(this._cards.cpu.actor);
        row1.add_child(this._cards.ram.actor);
        row2.add_child(this._cards.ssd.actor);
        row2.add_child(this._cards.gpu.actor);

        grid.add_child(row1);
        grid.add_child(row2);
        this._panel.add_child(grid);

        this._backdrop.add_child(this._panel);
        Main.uiGroup.add_child(this._backdrop);

        this.applyTransparency();
    }

    _createMetricCard({ title, subtitle, iconNames }) {
        const card = new St.BoxLayout({
            style_class: 'slateos-sysmon-card',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        // Top row: icon badge + title/subtitle + percentage
        const topRow = new St.BoxLayout({
            style_class: 'slateos-sysmon-card-top',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const iconBadge = new St.Bin({
            style_class: 'slateos-sysmon-icon-badge',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                gicon: Gio.ThemedIcon.new_from_names(iconNames),
                icon_size: 18,
                style_class: 'slateos-sysmon-card-icon',
            }),
        });

        const metaBox = new St.BoxLayout({
            style_class: 'slateos-sysmon-card-meta',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const nameLabel = new St.Label({
            style_class: 'slateos-sysmon-card-title',
            text: title,
            x_align: Clutter.ActorAlign.START,
        });

        const subtitleLabel = new St.Label({
            style_class: 'slateos-sysmon-card-subtitle',
            text: subtitle,
            x_align: Clutter.ActorAlign.START,
        });
        subtitleLabel.clutter_text.set({
            ellipsize: Pango.EllipsizeMode.END,
            line_wrap: false,
            single_line_mode: true,
        });

        metaBox.add_child(nameLabel);
        metaBox.add_child(subtitleLabel);

        const pctLabel = new St.Label({
            style_class: 'slateos-sysmon-card-pct',
            text: '—%',
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });

        topRow.add_child(iconBadge);
        topRow.add_child(metaBox);
        topRow.add_child(pctLabel);
        card.add_child(topRow);

        // Progress track & fill bar
        const track = new St.Bin({
            style_class: 'slateos-sysmon-bar-track',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const fill = new St.Widget({
            style_class: 'slateos-sysmon-bar-fill',
            x_align: Clutter.ActorAlign.START,
            y_align: Clutter.ActorAlign.FILL,
            y_expand: true,
        });
        track.set_child(fill);
        card.add_child(track);

        // Bottom stats: Used (left) & Maximum (right)
        const statsRow = new St.BoxLayout({
            style_class: 'slateos-sysmon-stats-row',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });

        const usedCol = new St.BoxLayout({
            style_class: 'slateos-sysmon-stat-col',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
        });
        usedCol.add_child(new St.Label({
            style_class: 'slateos-sysmon-stat-label',
            text: 'USED',
            x_align: Clutter.ActorAlign.START,
        }));
        const usedValue = new St.Label({
            style_class: 'slateos-sysmon-stat-value',
            text: '—',
            x_align: Clutter.ActorAlign.START,
        });
        usedCol.add_child(usedValue);

        const maxCol = new St.BoxLayout({
            style_class: 'slateos-sysmon-stat-col',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            x_align: Clutter.ActorAlign.END,
        });
        maxCol.add_child(new St.Label({
            style_class: 'slateos-sysmon-stat-label',
            text: 'MAXIMUM',
            x_align: Clutter.ActorAlign.END,
        }));
        const maxValue = new St.Label({
            style_class: 'slateos-sysmon-stat-value slateos-sysmon-stat-max',
            text: '—',
            x_align: Clutter.ActorAlign.END,
        });
        maxCol.add_child(maxValue);

        statsRow.add_child(usedCol);
        statsRow.add_child(maxCol);
        card.add_child(statsRow);

        const state = {
            actor: card,
            subtitleLabel,
            pctLabel,
            track,
            fill,
            usedValue,
            maxValue,
            pct: 0,
            hasPct: false,
        };

        const syncBarWidth = () => {
            const trackW = track.width;
            if (trackW <= 0)
                return;
            if (!state.hasPct || state.pct <= 0) {
                fill.set_width(0);
                return;
            }
            const minVisible = Math.min(trackW, Math.round(track.height || 10));
            const targetW = Math.max(minVisible, Math.round((trackW * state.pct) / 100));
            fill.set_width(Math.min(trackW, targetW));
        };

        track.connect('notify::allocation', syncBarWidth);
        state.syncBarWidth = syncBarWidth;

        return state;
    }

    _updateCard(card, { pct, usedText, maxText, subtitle }) {
        if (!card)
            return;

        if (subtitle)
            card.subtitleLabel.text = subtitle;

        card.usedValue.text = usedText ?? '—';
        card.maxValue.text = maxText ?? '—';

        if (pct === null || pct === undefined || !Number.isFinite(pct)) {
            card.hasPct = false;
            card.pct = 0;
            card.pctLabel.text = 'N/A';
            card.pctLabel.set_style('color: #8f92a6;');
            card.fill.set_style('background-color: #464756;');
        } else {
            const clamped = clampPct(pct);
            const accent = accentForPercent(clamped, this._accentColor);
            card.hasPct = true;
            card.pct = clamped;
            card.pctLabel.text = `${clamped}%`;
            card.pctLabel.set_style(`color: ${accent};`);
            card.fill.set_style(`background-color: ${accent};`);
        }

        card.syncBarWidth();
    }

    _readCpuSample() {
        const stat = readTextFile('/proc/stat');
        if (!stat)
            return null;

        const firstLine = stat.split('\n', 1)[0];
        if (!firstLine?.startsWith('cpu '))
            return null;

        const nums = firstLine.trim().split(/\s+/).slice(1).map(n => parseInt(n, 10) || 0);
        if (nums.length < 4)
            return null;

        const idle = (nums[3] || 0) + (nums[4] || 0); // idle + iowait
        let total = 0;
        for (const n of nums)
            total += n;

        return { idle, total };
    }

    _readAverageCpuFreqGhz() {
        let sumKhz = 0;
        let count = 0;
        const limit = Math.min(this._cpuCount, 64);

        for (let i = 0; i < limit; i++) {
            const raw = readTextFile(`/sys/devices/system/cpu/cpu${i}/cpufreq/scaling_cur_freq`);
            if (!raw)
                break;
            const khz = parseInt(raw.trim(), 10);
            if (Number.isFinite(khz) && khz > 0) {
                sumKhz += khz;
                count++;
            }
        }

        return count > 0 ? (sumKhz / count) / 1_000_000 : 0;
    }

    _refreshCpu() {
        const sample = this._readCpuSample();
        let pct = 0;

        if (sample && this._prevCpuSample) {
            const dTotal = sample.total - this._prevCpuSample.total;
            const dIdle = sample.idle - this._prevCpuSample.idle;
            if (dTotal > 0)
                pct = clampPct(((dTotal - dIdle) / dTotal) * 100);
        }
        if (sample)
            this._prevCpuSample = sample;

        const activeThreads = (pct / 100) * this._cpuCount;
        const curGhz = this._readAverageCpuFreqGhz();

        const usedText = `${activeThreads.toFixed(1)} threads`;
        const maxText = this._cpuMaxGhz > 0
            ? `${this._cpuCount}T · ${this._cpuMaxGhz.toFixed(1)} GHz`
            : `${this._cpuCount} threads`;

        let subtitle = this._cpuModel || `${this._cpuCount} Threads`;
        if (curGhz > 0)
            subtitle = `${subtitle} · ${curGhz.toFixed(2)} GHz`;

        this._updateCard(this._cards.cpu, {
            pct,
            usedText,
            maxText,
            subtitle,
        });
    }

    _refreshRam() {
        const memInfo = readTextFile('/proc/meminfo');
        if (!memInfo) {
            this._updateCard(this._cards.ram, { pct: null, usedText: 'N/A', maxText: 'N/A' });
            return;
        }

        const values = {};
        for (const line of memInfo.split('\n')) {
            const m = line.match(/^(\w+):\s+(\d+)/);
            if (m)
                values[m[1]] = parseInt(m[2], 10) * 1024; // kB -> bytes
        }

        const total = values.MemTotal ?? 0;
        const avail = values.MemAvailable ?? (
            (values.MemFree ?? 0) +
            (values.Buffers ?? 0) +
            (values.Cached ?? 0) +
            (values.SReclaimable ?? 0)
        );

        if (total <= 0) {
            this._updateCard(this._cards.ram, { pct: null, usedText: 'N/A', maxText: 'N/A' });
            return;
        }

        const used = Math.max(0, total - avail);
        const pct = (used / total) * 100;

        let subtitle = 'System Memory';
        const swapTotal = values.SwapTotal ?? 0;
        const swapFree = values.SwapFree ?? swapTotal;
        if (swapTotal > 0) {
            const swapUsed = Math.max(0, swapTotal - swapFree);
            subtitle = `Swap ${formatBytes(swapUsed, { binary: true })} / ${formatBytes(swapTotal, { binary: true })}`;
        }

        this._updateCard(this._cards.ram, {
            pct,
            usedText: formatBytes(used, { binary: true }),
            maxText: formatBytes(total, { binary: true }),
            subtitle,
        });
    }

    _refreshSsd() {
        try {
            const queryFs = path => {
                const file = Gio.File.new_for_path(path);
                const fsInfo = file.query_filesystem_info(
                    'filesystem::size,filesystem::free,filesystem::used',
                    null
                );
                const idInfo = file.query_info(
                    'id::filesystem',
                    Gio.FileQueryInfoFlags.NONE,
                    null
                );

                const size = fsInfo.get_attribute_uint64('filesystem::size');
                const free = fsInfo.get_attribute_uint64('filesystem::free');
                const usedAttr = fsInfo.has_attribute('filesystem::used')
                    ? fsInfo.get_attribute_uint64('filesystem::used')
                    : Math.max(0, size - free);
                const fsId = idInfo.get_attribute_string('id::filesystem') ?? path;
                return { size, used: usedAttr, fsId };
            };

            const rootFs = queryFs('/');
            let totalBytes = rootFs.size;
            let usedBytes = rootFs.used;

            // Include /home if it lives on a separate partition (avoid double-counting Btrfs subvolumes)
            try {
                const homeDir = GLib.get_home_dir();
                if (homeDir && homeDir !== '/') {
                    const homeFs = queryFs(homeDir);
                    if (homeFs.fsId !== rootFs.fsId && homeFs.size > 0) {
                        totalBytes += homeFs.size;
                        usedBytes += homeFs.used;
                    }
                }
            } catch {
                // Ignore if /home cannot be queried separately
            }

            if (totalBytes <= 0) {
                this._updateCard(this._cards.ssd, { pct: null, usedText: 'N/A', maxText: 'N/A' });
                return;
            }

            const pct = (usedBytes / totalBytes) * 100;
            this._updateCard(this._cards.ssd, {
                pct,
                usedText: formatBytes(usedBytes, { binary: false }),
                maxText: formatBytes(totalBytes, { binary: false }),
                subtitle: this._ssdModel || 'Root Storage',
            });
        } catch {
            this._updateCard(this._cards.ssd, { pct: null, usedText: 'N/A', maxText: 'N/A' });
        }
    }

    _pollNvidiaAsync() {
        if (!this._nvidiaSmiPath || this._nvidiaProc)
            return;

        try {
            const proc = Gio.Subprocess.new(
                [
                    this._nvidiaSmiPath,
                    '--query-gpu=name,utilization.gpu,memory.used,memory.total',
                    '--format=csv,noheader,nounits',
                ],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
            );
            this._nvidiaProc = proc;

            proc.communicate_utf8_async(null, null, (p, res) => {
                if (this._nvidiaProc === p)
                    this._nvidiaProc = null;

                try {
                    const [, stdout] = p.communicate_utf8_finish(res);
                    if (!p.get_successful() || !stdout)
                        return;

                    const firstLine = stdout.trim().split('\n')[0];
                    const parts = firstLine.split(',').map(s => s.trim());
                    if (parts.length >= 4) {
                        const name = shortenModelName(parts[0]);
                        const util = parseFloat(parts[1]);
                        const memUsedMiB = parseFloat(parts[2]);
                        const memTotalMiB = parseFloat(parts[3]);

                        this._lastNvidiaData = {
                            name,
                            util: Number.isFinite(util) ? util : null,
                            usedBytes: Number.isFinite(memUsedMiB) ? memUsedMiB * 1024 * 1024 : null,
                            totalBytes: Number.isFinite(memTotalMiB) ? memTotalMiB * 1024 * 1024 : null,
                        };

                        if (this._isOpen)
                            this._applyNvidiaGpuData(this._lastNvidiaData);
                    }
                } catch {
                    // Ignore cancelled / failed nvidia-smi probe
                }
            });
        } catch {
            this._nvidiaProc = null;
        }
    }

    _applyNvidiaGpuData(data) {
        if (!data)
            return;

        const hasVram = data.usedBytes !== null && data.totalBytes !== null && data.totalBytes > 0;
        const vramPct = hasVram ? (data.usedBytes / data.totalBytes) * 100 : null;
        const pct = data.util !== null ? data.util : vramPct;

        let subtitle = data.name || 'NVIDIA GPU';
        if (hasVram && data.util !== null)
            subtitle = `${subtitle} · VRAM ${clampPct(vramPct)}%`;

        this._updateCard(this._cards.gpu, {
            pct,
            usedText: hasVram ? formatBytes(data.usedBytes, { binary: true }) : `${clampPct(pct)}% load`,
            maxText: hasVram ? formatBytes(data.totalBytes, { binary: true }) : '100%',
            subtitle,
        });
    }

    _readDrmGpuMetrics() {
        const drmDir = Gio.File.new_for_path('/sys/class/drm');
        if (!drmDir.query_exists(null))
            return null;

        let best = null;

        try {
            const enumerator = drmDir.enumerate_children(
                'standard::name',
                Gio.FileQueryInfoFlags.NONE,
                null
            );
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                const name = info.get_name();
                if (!/^card\d+$/.test(name))
                    continue;

                const cardPath = `/sys/class/drm/${name}`;
                const devPath = `${cardPath}/device`;

                const uevent = readTextFile(`${devPath}/uevent`) ?? '';
                const driverMatch = uevent.match(/^DRIVER=(.+)$/m);
                const driver = driverMatch ? driverMatch[1].trim() : '';

                // AMD (amdgpu) or discrete GPU exposing gpu_busy_percent / VRAM
                const busyRaw = readTextFile(`${devPath}/gpu_busy_percent`);
                const vramUsedRaw = readTextFile(`${devPath}/mem_info_vram_used`);
                const vramTotalRaw = readTextFile(`${devPath}/mem_info_vram_total`);

                if (busyRaw !== null || vramTotalRaw !== null) {
                    const busyPct = busyRaw !== null ? parseFloat(busyRaw.trim()) : null;
                    const vramUsed = vramUsedRaw !== null ? parseInt(vramUsedRaw.trim(), 10) : null;
                    const vramTotal = vramTotalRaw !== null ? parseInt(vramTotalRaw.trim(), 10) : null;
                    const hasVram = Number.isFinite(vramUsed) && Number.isFinite(vramTotal) && vramTotal > 0;
                    const vramPct = hasVram ? (vramUsed / vramTotal) * 100 : null;
                    const pct = Number.isFinite(busyPct) ? busyPct : vramPct;

                    const prodName = readTextFile(`${devPath}/product_name`)?.trim();
                    const baseLabel = prodName ||
                        (driver === 'amdgpu' ? 'AMD Radeon' : driver ? driver.toUpperCase() : 'GPU');

                    let subtitle = baseLabel;
                    if (hasVram && Number.isFinite(busyPct))
                        subtitle = `${baseLabel} · VRAM ${clampPct(vramPct)}%`;

                    const candidate = {
                        score: (hasVram ? 20 : 10) + (Number.isFinite(busyPct) ? 5 : 0),
                        pct,
                        usedText: hasVram
                            ? formatBytes(vramUsed, { binary: true })
                            : `${clampPct(pct)}% load`,
                        maxText: hasVram
                            ? formatBytes(vramTotal, { binary: true })
                            : '100%',
                        subtitle,
                    };

                    if (!best || candidate.score > best.score)
                        best = candidate;
                    continue;
                }

                // Intel i915 / xe GPU frequency capacity
                const curFreqRaw =
                    readTextFile(`${cardPath}/gt_cur_freq_mhz`) ??
                    readTextFile(`${cardPath}/gt/gt0/rps_cur_freq_mhz`) ??
                    readTextFile(`${devPath}/tile0/gt0/freq0/cur_freq`);
                const maxFreqRaw =
                    readTextFile(`${cardPath}/gt_max_freq_mhz`) ??
                    readTextFile(`${cardPath}/gt/gt0/rps_max_freq_mhz`) ??
                    readTextFile(`${devPath}/tile0/gt0/freq0/max_freq`);

                if (curFreqRaw !== null && maxFreqRaw !== null) {
                    const curMhz = parseFloat(curFreqRaw.trim());
                    const maxMhz = parseFloat(maxFreqRaw.trim());
                    if (Number.isFinite(curMhz) && Number.isFinite(maxMhz) && maxMhz > 0) {
                        const pct = (curMhz / maxMhz) * 100;
                        const label = driver === 'xe' || driver === 'i915'
                            ? 'Intel Graphics'
                            : (driver ? driver.toUpperCase() : 'Integrated GPU');

                        const candidate = {
                            score: 8,
                            pct,
                            usedText: `${Math.round(curMhz)} MHz`,
                            maxText: `${Math.round(maxMhz)} MHz`,
                            subtitle: label,
                        };
                        if (!best || candidate.score > best.score)
                            best = candidate;
                    }
                }
            }
            enumerator.close(null);
        } catch {
            // Fall through
        }

        return best;
    }

    _refreshGpu() {
        if (this._nvidiaSmiPath) {
            this._pollNvidiaAsync();
            if (this._lastNvidiaData) {
                this._applyNvidiaGpuData(this._lastNvidiaData);
                return;
            }
        }

        const drm = this._readDrmGpuMetrics();
        if (drm) {
            this._updateCard(this._cards.gpu, drm);
            return;
        }

        this._updateCard(this._cards.gpu, {
            pct: null,
            usedText: 'Unavailable',
            maxText: 'Unavailable',
            subtitle: 'No GPU telemetry found',
        });
    }

    _refreshAll() {
        this._refreshCpu();
        this._refreshRam();
        this._refreshSsd();
        this._refreshGpu();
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
            Math.round(640 * scaleFactor),
            Math.floor(monitor.width * 0.92)
        );

        this._backdrop.set_position(monitor.x, monitor.y);
        this._backdrop.set_size(monitor.width, monitor.height);

        this._panel.set_width(panelWidth);
        const [, natHeight] = this._panel.get_preferred_height(panelWidth);
        const clampedHeight = Math.min(
            Math.max(natHeight, Math.round(320 * scaleFactor)),
            Math.floor(monitor.height * 0.88)
        );

        const panelX = Math.round((monitor.width - panelWidth) / 2);
        const panelY = Math.round((monitor.height - clampedHeight) / 2);

        this._panel.set_position(panelX, panelY);
    }

    _startPolling() {
        this._stopPolling();

        // Take a baseline CPU sample now and do a fast follow-up sample in 250ms
        // so the initial CPU % reflects real live usage right away.
        this._prevCpuSample = this._readCpuSample();
        this._refreshRam();
        this._refreshSsd();
        this._refreshGpu();
        this._refreshCpu();

        this._initialSampleId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, INITIAL_CPU_SAMPLE_MS, () => {
            this._initialSampleId = 0;
            if (this._isOpen)
                this._refreshCpu();
            return GLib.SOURCE_REMOVE;
        });

        this._pollTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL_MS, () => {
            if (!this._isOpen) {
                this._pollTimeoutId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._refreshAll();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopPolling() {
        if (this._initialSampleId) {
            GLib.Source.remove(this._initialSampleId);
            this._initialSampleId = 0;
        }
        if (this._pollTimeoutId) {
            GLib.Source.remove(this._pollTimeoutId);
            this._pollTimeoutId = 0;
        }
    }

    open() {
        if (this._isOpen)
            return;

        if (Main.overview.visible)
            Main.overview.hide();

        this._isOpen = true;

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

        this._startPolling();

        this._panel.ease({
            opacity: 255,
            translation_y: 0,
            duration: 180,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    close({ immediate = false } = {}) {
        this._stopPolling();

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
        this._stopPolling();

        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }

        this._isOpen = false;
        this._nvidiaProc = null;

        if (this._backdrop) {
            this._backdrop.destroy();
            this._backdrop = null;
            this._panel = null;
        }

        this._cards = {};
        this._settings = null;
        this._onToggleShortcut = null;
    }
}
