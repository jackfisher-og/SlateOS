import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { ModalPanelBase } from '../core/modalPanelBase.js';

const MAX_HISTORY_ITEMS = 25;
const MAX_STORED_CHARS = 8000;

function formatRelativeTime(timestampUs) {
    const diffSec = Math.max(0, Math.floor((GLib.get_real_time() - timestampUs) / 1_000_000));
    if (diffSec < 10)
        return 'Just now';
    if (diffSec < 60)
        return `${diffSec}s ago`;
    const mins = Math.floor(diffSec / 60);
    if (mins < 60)
        return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24)
        return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
}

function summarizeSnippet(text) {
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    const first = lines[0] || text.trim();
    const compact = first.replace(/\s+/g, ' ');
    const lineCount = text.split(/\r?\n/).length;
    return {
        preview: compact.length > 140 ? `${compact.slice(0, 140)}…` : compact,
        meta: lineCount > 1
            ? `${lineCount} lines · ${text.length} chars`
            : `${text.length} chars`,
    };
}

export class ClipboardHistoryPanel extends ModalPanelBase {
    constructor({ settings, onToggleShortcut }) {
        super({
            settings,
            backdropName: 'slateOSClipboardBackdrop',
            backdropClass: 'slateos-clipboard-backdrop',
            panelName: 'slateOSClipboardPanel',
            panelClass: 'slateos-clipboard-panel',
            maxAlpha: 0.90,
            animation: 'slide',
            openDurationMs: 160,
            closeDurationMs: 120,
            lazyUI: true,
        });
        this._onToggleShortcut = onToggleShortcut;

        this._enabled = true;
        this._entries = []; // { id, text, pinned, timestampUs }
        this._nextId = 1;
        this._filteredEntries = [];
        this._rowButtons = [];
        this._selectedIndex = -1;
        this._ignoreNextOwnerChange = false;
        this._selectionSignalId = 0;
        this._selection = null;
        this._clipboard = St.Clipboard.get_default();

        this._connectSelectionWatcher();
    }

    setTrackingEnabled(enabled) {
        this._enabled = Boolean(enabled);
        if (this._enabled)
            this._captureCurrentClipboard();
    }

    _connectSelectionWatcher() {
        try {
            this._selection = global.display?.get_selection?.() ?? null;
            if (this._selection) {
                this._selectionSignalId = this._selection.connect(
                    'owner-changed',
                    (_sel, selectionType) => {
                        if (selectionType !== Meta.SelectionType.SELECTION_CLIPBOARD)
                            return;
                        if (!this._enabled)
                            return;
                        if (this._ignoreNextOwnerChange) {
                            this._ignoreNextOwnerChange = false;
                            return;
                        }
                        this._captureCurrentClipboard();
                    }
                );
            }
        } catch {
            this._selection = null;
        }

        if (this._enabled)
            this._captureCurrentClipboard();
    }

    _captureCurrentClipboard() {
        if (!this._clipboard || !this._enabled)
            return;

        try {
            this._clipboard.get_text(St.ClipboardType.CLIPBOARD, (_cb, text) => {
                if (!this._enabled || typeof text !== 'string')
                    return;
                if (!text.trim())
                    return;

                const trimmedLen = text.length > MAX_STORED_CHARS
                    ? text.slice(0, MAX_STORED_CHARS)
                    : text;
                this._recordEntry(trimmedLen);
            });
        } catch {
            // Clipboard unavailable
        }
    }

    _recordEntry(text) {
        const nowUs = GLib.get_real_time();
        const existingIdx = this._entries.findIndex(e => e.text === text);

        if (existingIdx >= 0) {
            const [existing] = this._entries.splice(existingIdx, 1);
            existing.timestampUs = nowUs;
            this._entries.unshift(existing);
        } else {
            this._entries.unshift({
                id: this._nextId++,
                text,
                pinned: false,
                timestampUs: nowUs,
            });
        }

        this._sortAndTrimEntries();

        if (this._isOpen)
            this._renderList();
    }

    _sortAndTrimEntries() {
        const pinned = this._entries.filter(e => e.pinned);
        const unpinned = this._entries.filter(e => !e.pinned);
        const maxUnpinned = Math.max(0, MAX_HISTORY_ITEMS - pinned.length);
        this._entries = [...pinned, ...unpinned.slice(0, maxUnpinned)];
    }

    _onCapturedEvent(event) {
        if (event.type() !== Clutter.EventType.KEY_PRESS)
            return Clutter.EVENT_PROPAGATE;

        const symbol = event.get_key_symbol();
        const state = event.get_state();
        const hasSuper = Boolean(
            (state & Clutter.ModifierType.SUPER_MASK) ||
            (state & Clutter.ModifierType.MOD4_MASK)
        );
        const hasAlt = Boolean(state & Clutter.ModifierType.MOD1_MASK);

        if (hasSuper && hasAlt && (symbol === Clutter.KEY_v || symbol === Clutter.KEY_V)) {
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

        if (symbol === Clutter.KEY_Down && this._filteredEntries.length > 0) {
            this._setSelectedIndex((this._selectedIndex + 1) % this._filteredEntries.length);
            return Clutter.EVENT_STOP;
        }

        if (symbol === Clutter.KEY_Up && this._filteredEntries.length > 0) {
            const next = this._selectedIndex <= 0
                ? this._filteredEntries.length - 1
                : this._selectedIndex - 1;
            this._setSelectedIndex(next);
            return Clutter.EVENT_STOP;
        }

        if ((symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) &&
            this._filteredEntries.length > 0) {
            const idx = this._selectedIndex >= 0 ? this._selectedIndex : 0;
            const entry = this._filteredEntries[idx];
            if (entry) {
                this._selectEntry(entry);
                return Clutter.EVENT_STOP;
            }
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _buildPanelContent() {

        // Header
        const header = new St.BoxLayout({
            style_class: 'slateos-clipboard-header',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const titleCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        titleCol.add_child(new St.Label({
            style_class: 'slateos-clipboard-title',
            text: 'Clipboard History',
            x_align: Clutter.ActorAlign.START,
        }));

        this._countLabel = new St.Label({
            style_class: 'slateos-clipboard-subtitle',
            text: '0 items saved',
            x_align: Clutter.ActorAlign.START,
        });
        titleCol.add_child(this._countLabel);

        const clearBtn = new St.Button({
            style_class: 'slateos-clipboard-clear-btn',
            label: 'Clear',
            can_focus: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        clearBtn.connect('clicked', () => {
            this._entries = this._entries.filter(e => e.pinned);
            this._renderList();
        });

        const shortcutChip = new St.Label({
            style_class: 'slateos-clipboard-shortcut',
            text: 'Super + Alt + V',
            y_align: Clutter.ActorAlign.CENTER,
        });

        const closeBtn = new St.Button({
            style_class: 'slateos-clipboard-close',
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
        header.add_child(clearBtn);
        header.add_child(shortcutChip);
        header.add_child(closeBtn);
        this._panel.add_child(header);

        // Search input
        this._clearIcon = new St.Icon({
            style_class: 'slateos-clipboard-search-icon',
            icon_name: 'edit-clear-symbolic',
            icon_size: 14,
        });

        this._searchEntry = new St.Entry({
            style_class: 'slateos-clipboard-search',
            hint_text: 'Search copied items...',
            can_focus: true,
            track_hover: true,
            x_expand: true,
            primary_icon: new St.Icon({
                style_class: 'slateos-clipboard-search-icon',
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

        this._panel.add_child(this._searchEntry);

        // Scrollable list (dedicated scrollbar gutter)
        this._scrollView = new St.ScrollView({
            style_class: 'slateos-clipboard-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: false,
            enable_mouse_scrolling: true,
            x_expand: true,
            y_expand: true,
        });

        this._listBox = new St.BoxLayout({
            style_class: 'slateos-clipboard-list',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        this._scrollView.set_child(this._listBox);
        this._panel.add_child(this._scrollView);

        // Footer hint
        this._statusLabel = new St.Label({
            style_class: 'slateos-clipboard-status',
            text: 'Click or press Enter to copy back to clipboard · Pin items to keep them',
            x_align: Clutter.ActorAlign.START,
        });
        this._panel.add_child(this._statusLabel);
    }

    _renderList() {
        const query = this._searchEntry.get_text().trim().toLowerCase();
        this._filteredEntries = query
            ? this._entries.filter(e => e.text.toLowerCase().includes(query))
            : this._entries.slice();

        const pinnedCount = this._entries.filter(e => e.pinned).length;
        this._countLabel.text = pinnedCount > 0
            ? `${this._entries.length} item${this._entries.length === 1 ? '' : 's'} · ${pinnedCount} pinned`
            : `${this._entries.length} item${this._entries.length === 1 ? '' : 's'} saved`;

        this._rowButtons = [];
        this._listBox.destroy_all_children();

        if (this._filteredEntries.length === 0) {
            this._listBox.add_child(new St.Label({
                style_class: 'slateos-clipboard-empty',
                text: query
                    ? 'No matching clipboard items'
                    : (this._enabled ? 'Copy some text to build your clipboard history' : 'Clipboard history tracking is paused in Settings'),
                x_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
            }));
            this._selectedIndex = -1;
            return;
        }

        for (let i = 0; i < this._filteredEntries.length; i++) {
            const btn = this._createEntryRow(this._filteredEntries[i], i);
            this._rowButtons.push(btn);
            this._listBox.add_child(btn);
        }

        this._selectedIndex = -1;
        this._setSelectedIndex(0, { scroll: false });
    }

    _createEntryRow(entry, index) {
        const { preview, meta } = summarizeSnippet(entry.text);

        const row = new St.Button({
            style_class: 'slateos-clipboard-row',
            can_focus: false,
            track_hover: true,
            x_expand: true,
        });

        const hbox = new St.BoxLayout({
            style_class: 'slateos-clipboard-row-box',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const textCol = new St.BoxLayout({
            style_class: 'slateos-clipboard-row-text',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const previewLabel = new St.Label({
            style_class: 'slateos-clipboard-row-preview',
            text: preview,
            x_align: Clutter.ActorAlign.START,
        });
        previewLabel.clutter_text.set({
            ellipsize: Pango.EllipsizeMode.END,
            line_wrap: false,
            single_line_mode: true,
        });

        const metaLabel = new St.Label({
            style_class: 'slateos-clipboard-row-meta',
            text: `${meta} · ${formatRelativeTime(entry.timestampUs)}${entry.pinned ? ' · Pinned' : ''}`,
            x_align: Clutter.ActorAlign.START,
        });

        textCol.add_child(previewLabel);
        textCol.add_child(metaLabel);

        const pinBtn = new St.Button({
            style_class: entry.pinned
                ? 'slateos-clipboard-pin-btn pinned'
                : 'slateos-clipboard-pin-btn',
            can_focus: false,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                icon_name: entry.pinned ? 'starred-symbolic' : 'non-starred-symbolic',
                icon_size: 14,
            }),
        });
        pinBtn.connect('button-press-event', () => Clutter.EVENT_STOP);
        pinBtn.connect('button-release-event', (_actor, event) => {
            if (event.get_button() === 1) {
                entry.pinned = !entry.pinned;
                this._sortAndTrimEntries();
                this._renderList();
            }
            return Clutter.EVENT_STOP;
        });

        const delBtn = new St.Button({
            style_class: 'slateos-clipboard-del-btn',
            can_focus: false,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                icon_name: 'user-trash-symbolic',
                icon_size: 14,
            }),
        });
        delBtn.connect('button-press-event', () => Clutter.EVENT_STOP);
        delBtn.connect('button-release-event', (_actor, event) => {
            if (event.get_button() === 1) {
                this._entries = this._entries.filter(e => e.id !== entry.id);
                this._renderList();
            }
            return Clutter.EVENT_STOP;
        });

        hbox.add_child(textCol);
        hbox.add_child(pinBtn);
        hbox.add_child(delBtn);
        row.set_child(hbox);

        row.connect('enter-event', () => {
            this._setSelectedIndex(index, { scroll: false });
            return Clutter.EVENT_PROPAGATE;
        });

        row.connect('clicked', () => {
            this._selectEntry(entry);
        });

        return row;
    }

    _setSelectedIndex(index, { scroll = true } = {}) {
        if (this._rowButtons.length === 0) {
            this._selectedIndex = -1;
            return;
        }

        const clamped = Math.max(0, Math.min(index, this._rowButtons.length - 1));
        if (this._selectedIndex >= 0 && this._rowButtons[this._selectedIndex])
            this._rowButtons[this._selectedIndex].remove_style_class_name('selected');

        this._selectedIndex = clamped;
        const btn = this._rowButtons[clamped];
        if (!btn)
            return;

        btn.add_style_class_name('selected');

        if (scroll && this._scrollView.vadjustment) {
            const adj = this._scrollView.vadjustment;
            const alloc = btn.get_allocation_box();
            if (alloc.y1 < adj.value)
                adj.value = alloc.y1;
            else if (alloc.y2 > adj.value + adj.page_size)
                adj.value = Math.max(0, alloc.y2 - adj.page_size);
        }
    }

    _selectEntry(entry) {
        if (!entry || !this._clipboard)
            return;

        this._ignoreNextOwnerChange = true;
        this._clipboard.set_text(St.ClipboardType.CLIPBOARD, entry.text);
        this._clipboard.set_text(St.ClipboardType.PRIMARY, entry.text);

        entry.timestampUs = GLib.get_real_time();
        this._entries = [entry, ...this._entries.filter(e => e.id !== entry.id)];
        this._sortAndTrimEntries();

        this.close();
    }

    _computePanelGeometry(monitor, scaleFactor) {
        return {
            width: Math.min(Math.round(580 * scaleFactor), Math.floor(monitor.width * 0.92)),
            height: Math.min(Math.round(520 * scaleFactor), Math.floor(monitor.height * 0.78)),
        };
    }

    _onBeforeOpen() {
        if (Main.overview.visible)
            Main.overview.hide();
        this._searchEntry.set_text('');
        this._searchEntry.secondary_icon = null;
        if (this._enabled)
            this._captureCurrentClipboard();
        this._renderList();
    }

    _onAfterOpen() {
        this._searchEntry.grab_key_focus();
        global.stage.set_key_focus(this._searchEntry.clutter_text);
    }

    _onDestroy() {
        if (this._selection && this._selectionSignalId) {
            try {
                this._selection.disconnect(this._selectionSignalId);
            } catch {
                // Already disconnected
            }
            this._selectionSignalId = 0;
            this._selection = null;
        }

        this._entries = [];
        this._filteredEntries = [];
        this._rowButtons = [];
        this._onToggleShortcut = null;
        this._clipboard = null;
    }
}
