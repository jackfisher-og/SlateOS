import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const POLL_INTERVAL_MS = 2000;
const POST_KILL_REFRESH_MS = 450;

function formatRssKiB(kib) {
    if (!Number.isFinite(kib) || kib < 0)
        return '—';
    const bytes = kib * 1024;
    if (bytes < 1024 * 1024)
        return `${Math.round(kib)} KB`;
    const mib = bytes / (1024 * 1024);
    if (mib < 1024)
        return `${mib >= 100 ? mib.toFixed(0) : mib.toFixed(1)} MB`;
    return `${(mib / 1024).toFixed(2)} GB`;
}

function extractProcessName(args, fallback = 'process') {
    const trimmed = (args ?? '').trim();
    if (!trimmed)
        return fallback;
    const firstToken = trimmed.split(/\s+/, 1)[0];
    const cleanToken = firstToken.replace(/^-+/, '').replace(/:$/, '');
    const base = GLib.path_get_basename(cleanToken || firstToken);
    return base || fallback;
}

export class TaskManagerPanel {
    constructor({ settings, onToggleShortcut }) {
        this._settings = settings;
        this._onToggleShortcut = onToggleShortcut;

        this._isOpen = false;
        this._grab = null;
        this._pollTimeoutId = 0;
        this._postKillRefreshId = 0;
        this._activePsProc = null;
        this._statusResetId = 0;

        this._filterMode = 'all'; // 'all' | 'foreground' | 'background'
        this._tasks = [];
        this._sigtermedPids = new Set();

        this._currentUser = GLib.get_user_name() || '';
        this._psPath = GLib.find_program_in_path('ps') || '/usr/bin/ps';
        this._killPath = GLib.find_program_in_path('kill') || '/usr/bin/kill';

        this._tabButtons = {};

        this._buildUI();
    }

    get isOpen() {
        return this._isOpen;
    }

    _buildUI() {
        this._backdrop = new St.Widget({
            name: 'googleDockTaskMgrBackdrop',
            style_class: 'google-dock-taskmgr-backdrop',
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

            if (hasSuper && (symbol === Clutter.KEY_t || symbol === Clutter.KEY_T)) {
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

            return Clutter.EVENT_PROPAGATE;
        });

        this._panel = new St.BoxLayout({
            name: 'googleDockTaskMgrPanel',
            style_class: 'google-dock-taskmgr-panel',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
        });

        // Header bar
        const header = new St.BoxLayout({
            style_class: 'google-dock-taskmgr-header',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const titleCol = new St.BoxLayout({
            style_class: 'google-dock-taskmgr-title-col',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        titleCol.add_child(new St.Label({
            style_class: 'google-dock-taskmgr-title',
            text: 'Task Manager',
            x_align: Clutter.ActorAlign.START,
        }));

        this._countsLabel = new St.Label({
            style_class: 'google-dock-taskmgr-subtitle',
            text: 'Loading running tasks...',
            x_align: Clutter.ActorAlign.START,
        });
        titleCol.add_child(this._countsLabel);

        const shortcutChip = new St.Label({
            style_class: 'google-dock-taskmgr-shortcut',
            text: 'Super + T',
            y_align: Clutter.ActorAlign.CENTER,
        });

        const closeBtn = new St.Button({
            style_class: 'google-dock-taskmgr-close',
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
        header.add_child(shortcutChip);
        header.add_child(closeBtn);
        this._panel.add_child(header);

        // Toolbar: filter entry + All / Foreground / Background pills
        const toolbar = new St.BoxLayout({
            style_class: 'google-dock-taskmgr-toolbar',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._clearIcon = new St.Icon({
            style_class: 'google-dock-taskmgr-search-icon',
            icon_name: 'edit-clear-symbolic',
            icon_size: 14,
        });

        this._searchEntry = new St.Entry({
            style_class: 'google-dock-taskmgr-search',
            hint_text: 'Filter tasks by name or PID...',
            can_focus: true,
            track_hover: true,
            x_expand: true,
            primary_icon: new St.Icon({
                style_class: 'google-dock-taskmgr-search-icon',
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
            this._renderTaskList();
        });

        const tabsBox = new St.BoxLayout({
            style_class: 'google-dock-taskmgr-tabs',
            orientation: Clutter.Orientation.HORIZONTAL,
            y_align: Clutter.ActorAlign.CENTER,
        });

        for (const [id, label] of [
            ['all', 'All'],
            ['foreground', 'Foreground'],
            ['background', 'Background'],
        ]) {
            const btn = new St.Button({
                style_class: 'google-dock-taskmgr-tab',
                label,
                can_focus: true,
                track_hover: true,
            });
            btn.connect('clicked', () => this._setFilterMode(id));
            this._tabButtons[id] = btn;
            tabsBox.add_child(btn);
        }
        this._syncTabStyles();

        toolbar.add_child(this._searchEntry);
        toolbar.add_child(tabsBox);
        this._panel.add_child(toolbar);

        // Column header strip
        const colHeader = new St.BoxLayout({
            style_class: 'google-dock-taskmgr-col-header',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
        });
        colHeader.add_child(new St.Label({
            style_class: 'google-dock-taskmgr-col-task',
            text: 'TASK',
            x_expand: true,
            x_align: Clutter.ActorAlign.START,
        }));
        colHeader.add_child(new St.Label({
            style_class: 'google-dock-taskmgr-col-cpu',
            text: 'CPU',
            x_align: Clutter.ActorAlign.END,
        }));
        colHeader.add_child(new St.Label({
            style_class: 'google-dock-taskmgr-col-mem',
            text: 'RAM',
            x_align: Clutter.ActorAlign.END,
        }));
        colHeader.add_child(new St.Label({
            style_class: 'google-dock-taskmgr-col-action',
            text: 'ACTION',
            x_align: Clutter.ActorAlign.CENTER,
        }));
        this._panel.add_child(colHeader);

        // Scrollable task list
        this._scrollView = new St.ScrollView({
            style_class: 'google-dock-taskmgr-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: false,
            enable_mouse_scrolling: true,
            x_expand: true,
            y_expand: true,
        });

        this._listBox = new St.BoxLayout({
            style_class: 'google-dock-taskmgr-list',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        this._scrollView.set_child(this._listBox);
        this._panel.add_child(this._scrollView);

        // Footer feedback line
        this._statusLabel = new St.Label({
            style_class: 'google-dock-taskmgr-status',
            text: 'Click End to terminate gracefully (Shift+Click to force kill)',
            x_align: Clutter.ActorAlign.START,
        });
        this._panel.add_child(this._statusLabel);

        this._backdrop.add_child(this._panel);
        Main.uiGroup.add_child(this._backdrop);

        this.applyTransparency();
    }

    _setFilterMode(mode) {
        if (this._filterMode === mode)
            return;
        this._filterMode = mode;
        this._syncTabStyles();
        if (this._scrollView.vadjustment)
            this._scrollView.vadjustment.value = 0;
        this._renderTaskList();
    }

    _syncTabStyles() {
        for (const [id, btn] of Object.entries(this._tabButtons)) {
            if (id === this._filterMode)
                btn.add_style_class_name('active');
            else
                btn.remove_style_class_name('active');
        }
    }

    _setTransientStatus(message, isError = false) {
        if (this._statusResetId) {
            GLib.Source.remove(this._statusResetId);
            this._statusResetId = 0;
        }

        this._statusLabel.text = message;
        if (isError)
            this._statusLabel.add_style_class_name('error');
        else
            this._statusLabel.remove_style_class_name('error');

        this._statusResetId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3500, () => {
            this._statusResetId = 0;
            this._statusLabel.remove_style_class_name('error');
            this._statusLabel.text = 'Click End to terminate gracefully (Shift+Click to force kill)';
            return GLib.SOURCE_REMOVE;
        });
    }

    _collectForegroundInfo() {
        const fgByPid = new Map();
        const tracker = Shell.WindowTracker.get_default();
        const shellWindows = global.display?.list_all_windows?.() ?? [];

        for (const win of shellWindows) {
            if (!win || win.is_override_redirect?.())
                continue;
            const wt = win.window_type;
            if (wt !== Meta.WindowType.NORMAL &&
                wt !== Meta.WindowType.DIALOG &&
                wt !== Meta.WindowType.MODAL_DIALOG &&
                wt !== Meta.WindowType.UTILITY)
                continue;

            const pid = win.get_pid?.() ?? 0;
            const app = tracker.get_window_app(win);
            const appName = app?.get_name?.() || win.get_wm_class?.() || win.get_title?.() || '';
            const title = win.get_title?.() || '';
            const gicon = app?.get_app_info?.()?.get_icon?.() ?? null;

            if (pid > 0 && !fgByPid.has(pid)) {
                fgByPid.set(pid, {
                    app,
                    appName,
                    title,
                    gicon,
                });
            }

            // Also tag all PIDs owned by that foreground Shell.App
            if (app) {
                for (const appPid of app.get_pids?.() ?? []) {
                    if (appPid > 0 && !fgByPid.has(appPid)) {
                        fgByPid.set(appPid, {
                            app,
                            appName,
                            title,
                            gicon,
                        });
                    }
                }
            }
        }

        return fgByPid;
    }

    _pollTasksAsync() {
        if (this._activePsProc)
            return;

        let proc;
        try {
            proc = Gio.Subprocess.new(
                [
                    this._psPath,
                    '-eo',
                    'pid=,ppid=,pcpu=,rss=,stat=,user:32=,args=',
                    '--no-headers',
                ],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
            );
        } catch (e) {
            this._countsLabel.text = `Failed to list processes: ${e.message}`;
            return;
        }

        this._activePsProc = proc;

        proc.communicate_utf8_async(null, null, (p, res) => {
            if (this._activePsProc === p)
                this._activePsProc = null;

            let stdout = '';
            try {
                [, stdout] = p.communicate_utf8_finish(res);
            } catch {
                return;
            }

            if (!this._isOpen || !p.get_successful() || !stdout)
                return;

            this._parseAndDisplayTasks(stdout);
        });
    }

    _parseAndDisplayTasks(psOutput) {
        const fgByPid = this._collectForegroundInfo();
        const tasks = [];
        const activePids = new Set();

        for (const rawLine of psOutput.split('\n')) {
            const line = rawLine.trim();
            if (!line)
                continue;

            const m = line.match(/^(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/);
            if (!m)
                continue;

            const pid = parseInt(m[1], 10);
            const ppid = parseInt(m[2], 10);
            const cpu = parseFloat(m[3]) || 0;
            const rssKiB = parseInt(m[4], 10) || 0;
            const stat = m[5];
            const user = m[6];
            const args = m[7].trim();

            // Skip kernel threads & our own short-lived ps subprocess
            if (pid === 2 || ppid === 2)
                continue;
            if (rssKiB === 0 && /^\[.+\]$/.test(args))
                continue;
            if (stat.startsWith('Z'))
                continue;
            if (args.startsWith(`${this._psPath} -eo pid=`) || args.startsWith('ps -eo pid='))
                continue;

            activePids.add(pid);

            const fgInfo = fgByPid.get(pid) ?? null;
            const isForeground = Boolean(fgInfo);
            const procName = extractProcessName(args);
            const displayName = fgInfo?.appName || procName;

            const isProtected =
                pid === 1 ||
                procName === 'gnome-shell' ||
                procName === 'systemd' && pid === 1;

            let detail = `PID ${pid}`;
            if (fgInfo?.title && fgInfo.title !== displayName)
                detail += ` · ${fgInfo.title}`;
            else if (args && args !== displayName)
                detail += ` · ${args}`;
            if (user && user !== this._currentUser)
                detail += ` · ${user}`;

            tasks.push({
                pid,
                ppid,
                cpu,
                rssKiB,
                user,
                args,
                procName,
                displayName,
                detail,
                isForeground,
                isProtected,
                app: fgInfo?.app ?? null,
                gicon: fgInfo?.gicon ?? null,
            });
        }

        // Prune terminated PIDs from the sigterm tracker
        for (const pid of [...this._sigtermedPids]) {
            if (!activePids.has(pid))
                this._sigtermedPids.delete(pid);
        }

        tasks.sort((a, b) => {
            if (a.isForeground !== b.isForeground)
                return a.isForeground ? -1 : 1;
            if (Math.abs(b.cpu - a.cpu) >= 0.1)
                return b.cpu - a.cpu;
            if (b.rssKiB !== a.rssKiB)
                return b.rssKiB - a.rssKiB;
            return a.displayName.localeCompare(b.displayName);
        });

        this._tasks = tasks;

        let fgCount = 0;
        let bgCount = 0;
        for (const t of tasks) {
            if (t.isForeground)
                fgCount++;
            else
                bgCount++;
        }
        this._countsLabel.text = `${fgCount} foreground · ${bgCount} background`;

        this._renderTaskList();
    }

    _renderTaskList() {
        const query = this._searchEntry.get_text().trim().toLowerCase();
        const prevScroll = this._scrollView.vadjustment?.value ?? 0;

        const filtered = this._tasks.filter(t => {
            if (this._filterMode === 'foreground' && !t.isForeground)
                return false;
            if (this._filterMode === 'background' && t.isForeground)
                return false;

            if (!query)
                return true;

            return (
                t.displayName.toLowerCase().includes(query) ||
                t.procName.toLowerCase().includes(query) ||
                t.args.toLowerCase().includes(query) ||
                t.user.toLowerCase().includes(query) ||
                String(t.pid).includes(query)
            );
        });

        this._listBox.destroy_all_children();

        if (filtered.length === 0) {
            this._listBox.add_child(new St.Label({
                style_class: 'google-dock-taskmgr-empty',
                text: query ? 'No matching tasks found' : 'No tasks in this category',
                x_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
            }));
            return;
        }

        const fgTasks = filtered.filter(t => t.isForeground);
        const bgTasks = filtered.filter(t => !t.isForeground);

        if (this._filterMode === 'all') {
            if (fgTasks.length > 0) {
                this._listBox.add_child(new St.Label({
                    style_class: 'google-dock-taskmgr-section',
                    text: `FOREGROUND (${fgTasks.length})`,
                    x_align: Clutter.ActorAlign.START,
                }));
                for (const t of fgTasks)
                    this._listBox.add_child(this._createTaskRow(t));
            }

            if (bgTasks.length > 0) {
                this._listBox.add_child(new St.Label({
                    style_class: 'google-dock-taskmgr-section',
                    text: `BACKGROUND (${bgTasks.length})`,
                    x_align: Clutter.ActorAlign.START,
                }));
                for (const t of bgTasks)
                    this._listBox.add_child(this._createTaskRow(t));
            }
        } else {
            for (const t of filtered)
                this._listBox.add_child(this._createTaskRow(t));
        }

        if (this._scrollView.vadjustment) {
            const adj = this._scrollView.vadjustment;
            const maxVal = Math.max(0, adj.upper - adj.page_size);
            adj.value = Math.min(prevScroll, maxVal);
        }
    }

    _createTaskRow(task) {
        const row = new St.BoxLayout({
            style_class: 'google-dock-taskmgr-row',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        // Icon badge
        let iconActor = null;
        if (task.app)
            iconActor = task.app.create_icon_texture(18);
        if (!iconActor) {
            iconActor = new St.Icon({
                gicon: task.gicon ?? Gio.ThemedIcon.new_from_names(
                    task.isForeground
                        ? ['application-x-executable-symbolic', 'window-new-symbolic']
                        : ['system-run-symbolic', 'application-x-executable-symbolic']
                ),
                icon_size: 16,
                style_class: 'google-dock-taskmgr-row-icon',
            });
        }

        const iconBadge = new St.Bin({
            style_class: task.isForeground
                ? 'google-dock-taskmgr-icon-badge foreground'
                : 'google-dock-taskmgr-icon-badge background',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            child: iconActor,
        });

        // Task name & PID/command subtitle
        const textCol = new St.BoxLayout({
            style_class: 'google-dock-taskmgr-row-text',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const nameLabel = new St.Label({
            style_class: 'google-dock-taskmgr-row-name',
            text: task.displayName,
            x_align: Clutter.ActorAlign.START,
        });
        nameLabel.clutter_text.set({
            ellipsize: Pango.EllipsizeMode.END,
            line_wrap: false,
            single_line_mode: true,
        });

        const detailLabel = new St.Label({
            style_class: 'google-dock-taskmgr-row-detail',
            text: task.detail,
            x_align: Clutter.ActorAlign.START,
        });
        detailLabel.clutter_text.set({
            ellipsize: Pango.EllipsizeMode.END,
            line_wrap: false,
            single_line_mode: true,
        });

        textCol.add_child(nameLabel);
        textCol.add_child(detailLabel);

        // CPU %
        const cpuLabel = new St.Label({
            style_class: task.cpu >= 50
                ? 'google-dock-taskmgr-row-cpu high'
                : 'google-dock-taskmgr-row-cpu',
            text: `${task.cpu.toFixed(1)}%`,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });

        // RAM
        const memLabel = new St.Label({
            style_class: 'google-dock-taskmgr-row-mem',
            text: formatRssKiB(task.rssKiB),
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });

        // Terminate button or protected badge
        let actionWidget;
        if (task.isProtected) {
            actionWidget = new St.Label({
                style_class: 'google-dock-taskmgr-protected',
                text: 'System',
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
        } else {
            const alreadyTermed = this._sigtermedPids.has(task.pid);
            const endBtn = new St.Button({
                style_class: alreadyTermed
                    ? 'google-dock-taskmgr-end-btn force'
                    : 'google-dock-taskmgr-end-btn',
                label: alreadyTermed ? 'Force' : 'End',
                can_focus: true,
                track_hover: true,
                y_align: Clutter.ActorAlign.CENTER,
            });

            let shiftClick = false;
            endBtn.connect('button-press-event', (_actor, event) => {
                shiftClick = Boolean(event.get_state() & Clutter.ModifierType.SHIFT_MASK);
                return Clutter.EVENT_PROPAGATE;
            });

            endBtn.connect('clicked', () => {
                const force = alreadyTermed || shiftClick;
                shiftClick = false;
                this._terminateTask(task, force);
            });

            actionWidget = endBtn;
        }

        row.add_child(iconBadge);
        row.add_child(textCol);
        row.add_child(cpuLabel);
        row.add_child(memLabel);
        row.add_child(actionWidget);

        return row;
    }

    _terminateTask(task, forceKill = false) {
        if (!task || task.isProtected)
            return;

        const signal = forceKill ? '-KILL' : '-TERM';
        if (!forceKill)
            this._sigtermedPids.add(task.pid);

        try {
            const proc = Gio.Subprocess.new(
                [this._killPath, signal, String(task.pid)],
                Gio.SubprocessFlags.STDERR_PIPE
            );

            proc.communicate_utf8_async(null, null, (p, res) => {
                let stderr = '';
                try {
                    [, , stderr] = p.communicate_utf8_finish(res);
                } catch {
                    return;
                }

                if (!this._isOpen)
                    return;

                if (p.get_successful()) {
                    this._setTransientStatus(
                        forceKill
                            ? `Force killed ${task.displayName} (PID ${task.pid})`
                            : `Sent terminate signal to ${task.displayName} (PID ${task.pid})`
                    );
                    this._schedulePostKillRefresh();
                } else {
                    const errText = (stderr || '').trim();
                    const permDenied = /operation not permitted|permission denied/i.test(errText);
                    this._setTransientStatus(
                        permDenied
                            ? `Permission denied terminating ${task.displayName} (owned by ${task.user})`
                            : `Could not terminate PID ${task.pid}${errText ? `: ${errText}` : ''}`,
                        true
                    );
                    this._schedulePostKillRefresh();
                }
            });
        } catch (e) {
            this._setTransientStatus(`Failed to terminate PID ${task.pid}: ${e.message}`, true);
        }
    }

    _schedulePostKillRefresh() {
        if (this._postKillRefreshId)
            GLib.Source.remove(this._postKillRefreshId);

        this._postKillRefreshId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POST_KILL_REFRESH_MS, () => {
            this._postKillRefreshId = 0;
            if (this._isOpen)
                this._pollTasksAsync();
            return GLib.SOURCE_REMOVE;
        });
    }

    _startPolling() {
        this._stopPolling();
        this._pollTasksAsync();

        this._pollTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, POLL_INTERVAL_MS, () => {
            if (!this._isOpen) {
                this._pollTimeoutId = 0;
                return GLib.SOURCE_REMOVE;
            }
            this._pollTasksAsync();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _stopPolling() {
        if (this._pollTimeoutId) {
            GLib.Source.remove(this._pollTimeoutId);
            this._pollTimeoutId = 0;
        }
        if (this._postKillRefreshId) {
            GLib.Source.remove(this._postKillRefreshId);
            this._postKillRefreshId = 0;
        }
        if (this._statusResetId) {
            GLib.Source.remove(this._statusResetId);
            this._statusResetId = 0;
        }
    }

    applyTransparency() {
        if (!this._panel || !this._settings)
            return;

        const transparency = this._settings.get_int('dock-transparency');
        const alpha = Math.max(0, Math.min(1, (100 - transparency) / 100));

        this._panel.set_style(
            `background-color: rgba(26, 26, 26, ${alpha.toFixed(2)});`
        );
    }

    _positionPanel() {
        const monitor = Main.layoutManager.primaryMonitor;
        if (!monitor)
            return;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const panelWidth = Math.min(
            Math.round(700 * scaleFactor),
            Math.floor(monitor.width * 0.92)
        );
        const panelHeight = Math.min(
            Math.round(600 * scaleFactor),
            Math.floor(monitor.height * 0.82)
        );

        this._backdrop.set_position(monitor.x, monitor.y);
        this._backdrop.set_size(monitor.width, monitor.height);

        const panelX = Math.round((monitor.width - panelWidth) / 2);
        const panelY = Math.round((monitor.height - panelHeight) / 2);

        this._panel.set_size(panelWidth, panelHeight);
        this._panel.set_position(panelX, panelY);
    }

    open() {
        if (this._isOpen)
            return;

        if (Main.overview.visible)
            Main.overview.hide();

        this._isOpen = true;
        this._sigtermedPids.clear();
        this._searchEntry.set_text('');
        this._searchEntry.secondary_icon = null;
        this._statusLabel.remove_style_class_name('error');
        this._statusLabel.text = 'Click End to terminate gracefully (Shift+Click to force kill)';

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

        this._searchEntry.grab_key_focus();
        global.stage.set_key_focus(this._searchEntry.clutter_text);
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
        this._activePsProc = null;
        this._tasks = [];
        this._sigtermedPids.clear();

        if (this._backdrop) {
            this._backdrop.destroy();
            this._backdrop = null;
            this._panel = null;
        }

        this._tabButtons = {};
        this._settings = null;
        this._onToggleShortcut = null;
    }
}
