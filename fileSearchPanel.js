import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const SEARCH_DEBOUNCE_MS = 140;
const MAX_RAW_CANDIDATES = 140;
const MAX_DISPLAY_RESULTS = 30;

const LINEAR_UNITS = {
    // Length (meters)
    mm: { group: 'length', factor: 0.001, label: 'mm' },
    millimeter: { group: 'length', factor: 0.001, label: 'mm' },
    millimeters: { group: 'length', factor: 0.001, label: 'mm' },
    cm: { group: 'length', factor: 0.01, label: 'cm' },
    centimeter: { group: 'length', factor: 0.01, label: 'cm' },
    centimeters: { group: 'length', factor: 0.01, label: 'cm' },
    m: { group: 'length', factor: 1, label: 'm' },
    meter: { group: 'length', factor: 1, label: 'm' },
    meters: { group: 'length', factor: 1, label: 'm' },
    metre: { group: 'length', factor: 1, label: 'm' },
    metres: { group: 'length', factor: 1, label: 'm' },
    km: { group: 'length', factor: 1000, label: 'km' },
    kilometer: { group: 'length', factor: 1000, label: 'km' },
    kilometers: { group: 'length', factor: 1000, label: 'km' },
    in: { group: 'length', factor: 0.0254, label: 'in' },
    inch: { group: 'length', factor: 0.0254, label: 'in' },
    inches: { group: 'length', factor: 0.0254, label: 'in' },
    ft: { group: 'length', factor: 0.3048, label: 'ft' },
    foot: { group: 'length', factor: 0.3048, label: 'ft' },
    feet: { group: 'length', factor: 0.3048, label: 'ft' },
    yd: { group: 'length', factor: 0.9144, label: 'yd' },
    yard: { group: 'length', factor: 0.9144, label: 'yd' },
    yards: { group: 'length', factor: 0.9144, label: 'yd' },
    mi: { group: 'length', factor: 1609.344, label: 'mi' },
    mile: { group: 'length', factor: 1609.344, label: 'mi' },
    miles: { group: 'length', factor: 1609.344, label: 'mi' },
    // Mass (grams)
    mg: { group: 'mass', factor: 0.001, label: 'mg' },
    g: { group: 'mass', factor: 1, label: 'g' },
    gram: { group: 'mass', factor: 1, label: 'g' },
    grams: { group: 'mass', factor: 1, label: 'g' },
    kg: { group: 'mass', factor: 1000, label: 'kg' },
    kilogram: { group: 'mass', factor: 1000, label: 'kg' },
    kilograms: { group: 'mass', factor: 1000, label: 'kg' },
    oz: { group: 'mass', factor: 28.349523125, label: 'oz' },
    ounce: { group: 'mass', factor: 28.349523125, label: 'oz' },
    ounces: { group: 'mass', factor: 28.349523125, label: 'oz' },
    lb: { group: 'mass', factor: 453.59237, label: 'lb' },
    lbs: { group: 'mass', factor: 453.59237, label: 'lb' },
    pound: { group: 'mass', factor: 453.59237, label: 'lb' },
    pounds: { group: 'mass', factor: 453.59237, label: 'lb' },
    st: { group: 'mass', factor: 6350.29318, label: 'st' },
    stone: { group: 'mass', factor: 6350.29318, label: 'st' },
    // Volume (liters)
    ml: { group: 'volume', factor: 0.001, label: 'mL' },
    l: { group: 'volume', factor: 1, label: 'L' },
    liter: { group: 'volume', factor: 1, label: 'L' },
    liters: { group: 'volume', factor: 1, label: 'L' },
    litre: { group: 'volume', factor: 1, label: 'L' },
    litres: { group: 'volume', factor: 1, label: 'L' },
    floz: { group: 'volume', factor: 0.0295735296, label: 'fl oz' },
    cup: { group: 'volume', factor: 0.2365882365, label: 'cups' },
    cups: { group: 'volume', factor: 0.2365882365, label: 'cups' },
    pt: { group: 'volume', factor: 0.473176473, label: 'pt' },
    pint: { group: 'volume', factor: 0.473176473, label: 'pt' },
    gal: { group: 'volume', factor: 3.785411784, label: 'gal' },
    gallon: { group: 'volume', factor: 3.785411784, label: 'gal' },
    gallons: { group: 'volume', factor: 3.785411784, label: 'gal' },
    // Data (bytes, decimal)
    b: { group: 'data', factor: 1, label: 'B' },
    kb: { group: 'data', factor: 1e3, label: 'KB' },
    mb: { group: 'data', factor: 1e6, label: 'MB' },
    gb: { group: 'data', factor: 1e9, label: 'GB' },
    tb: { group: 'data', factor: 1e12, label: 'TB' },
    kib: { group: 'data', factor: 1024, label: 'KiB' },
    mib: { group: 'data', factor: 1024 ** 2, label: 'MiB' },
    gib: { group: 'data', factor: 1024 ** 3, label: 'GiB' },
    tib: { group: 'data', factor: 1024 ** 4, label: 'TiB' },
    // Speed (m/s)
    mps: { group: 'speed', factor: 1, label: 'm/s' },
    kmh: { group: 'speed', factor: 1 / 3.6, label: 'km/h' },
    kph: { group: 'speed', factor: 1 / 3.6, label: 'km/h' },
    mph: { group: 'speed', factor: 0.44704, label: 'mph' },
    knots: { group: 'speed', factor: 0.514444, label: 'kn' },
    kn: { group: 'speed', factor: 0.514444, label: 'kn' },
};

const TEMP_UNIT_ALIASES = {
    c: 'C', celsius: 'C', degc: 'C',
    f: 'F', fahrenheit: 'F', degf: 'F',
    k: 'K', kelvin: 'K',
};

function formatComputedNumber(num) {
    if (!Number.isFinite(num))
        return null;
    const rounded = Math.abs(num) < 1e-12 ? 0 : num;
    if (Number.isInteger(rounded) && Math.abs(rounded) < 1e15)
        return rounded.toLocaleString('en-US');
    const str = Number(rounded.toPrecision(10)).toString();
    return str;
}

function tryUnitConversion(raw) {
    const m = raw.trim().match(/^(-?\d+(?:\.\d+)?)\s*°?\s*([a-zA-Z/]+)\s+(?:to|in|as|=)\s+°?\s*([a-zA-Z/]+)$/i);
    if (!m)
        return null;

    const inputVal = parseFloat(m[1]);
    if (!Number.isFinite(inputVal))
        return null;

    const uFrom = m[2].toLowerCase().replace('/', '');
    const uTo = m[3].toLowerCase().replace('/', '');

    const tFrom = TEMP_UNIT_ALIASES[uFrom];
    const tTo = TEMP_UNIT_ALIASES[uTo];
    if (tFrom && tTo) {
        let celsius = inputVal;
        if (tFrom === 'F')
            celsius = (inputVal - 32) * (5 / 9);
        else if (tFrom === 'K')
            celsius = inputVal - 273.15;

        let out = celsius;
        if (tTo === 'F')
            out = celsius * (9 / 5) + 32;
        else if (tTo === 'K')
            out = celsius + 273.15;

        const formatted = formatComputedNumber(Math.round(out * 100) / 100);
        if (!formatted)
            return null;
        const degFrom = tFrom === 'K' ? 'K' : `°${tFrom}`;
        const degTo = tTo === 'K' ? 'K' : `°${tTo}`;
        return {
            expression: `${inputVal}${degFrom} → ${degTo}`,
            answer: `${formatted}${degTo}`,
            copyText: `${formatted}${degTo}`,
            category: 'Unit Conversion',
        };
    }

    const fromDef = LINEAR_UNITS[uFrom];
    const toDef = LINEAR_UNITS[uTo];
    if (fromDef && toDef && fromDef.group === toDef.group) {
        const result = (inputVal * fromDef.factor) / toDef.factor;
        const formatted = formatComputedNumber(Math.round(result * 10000) / 10000);
        if (!formatted)
            return null;
        return {
            expression: `${inputVal} ${fromDef.label} → ${toDef.label}`,
            answer: `${formatted} ${toDef.label}`,
            copyText: `${formatted} ${toDef.label}`,
            category: 'Unit Conversion',
        };
    }

    return null;
}

function evalSafeArithmetic(expr) {
    // Handle "X% of Y"
    const pctMatch = expr.trim().match(/^(-?\d+(?:\.\d+)?)\s*%\s+of\s+(-?\d+(?:\.\d+)?)$/i);
    if (pctMatch) {
        const p = parseFloat(pctMatch[1]);
        const base = parseFloat(pctMatch[2]);
        const val = (p / 100) * base;
        const formatted = formatComputedNumber(val);
        return formatted
            ? { expression: `${p}% of ${base}`, answer: formatted, copyText: String(val), category: 'Calculator' }
            : null;
    }

    const normalized = expr.trim()
        .replace(/×/g, '*')
        .replace(/÷/g, '/')
        .replace(/−/g, '-');

    // Require at least one operator or function so plain numbers like "2026" don't trigger calculator
    if (!/[+\-*/^%()]|\bsqrt\b/i.test(normalized))
        return null;
    if (/^[+-]?\d+(?:\.\d+)?$/.test(normalized))
        return null;

    // Tokenize numbers, operators, parentheses, sqrt, pi
    const tokens = [];
    let i = 0;
    while (i < normalized.length) {
        const ch = normalized[i];
        if (/\s/.test(ch)) {
            i++;
            continue;
        }
        if (/\d|\./.test(ch)) {
            let j = i;
            let dotCount = 0;
            while (j < normalized.length && /[\d.]/.test(normalized[j])) {
                if (normalized[j] === '.')
                    dotCount++;
                j++;
            }
            if (dotCount > 1)
                return null;
            const num = parseFloat(normalized.slice(i, j));
            if (!Number.isFinite(num))
                return null;
            tokens.push({ type: 'num', val: num });
            i = j;
            continue;
        }
        if ('+-*/^%()'.includes(ch)) {
            tokens.push({ type: 'op', val: ch });
            i++;
            continue;
        }
        if (/[a-zA-Z]/.test(ch)) {
            let j = i;
            while (j < normalized.length && /[a-zA-Z]/.test(normalized[j]))
                j++;
            const word = normalized.slice(i, j).toLowerCase();
            if (word === 'sqrt')
                tokens.push({ type: 'fn', val: 'sqrt' });
            else if (word === 'pi')
                tokens.push({ type: 'num', val: Math.PI });
            else
                return null;
            i = j;
            continue;
        }
        return null;
    }

    if (tokens.length === 0)
        return null;

    let pos = 0;
    const peek = () => tokens[pos] ?? null;
    const consume = () => tokens[pos++];

    const parseExpr = () => {
        let left = parseTerm();
        if (left === null)
            return null;
        while (peek()?.type === 'op' && (peek().val === '+' || peek().val === '-')) {
            const op = consume().val;
            const right = parseTerm();
            if (right === null)
                return null;
            left = op === '+' ? left + right : left - right;
        }
        return left;
    };

    const parseTerm = () => {
        let left = parsePower();
        if (left === null)
            return null;
        while (peek()?.type === 'op' && (peek().val === '*' || peek().val === '/' || peek().val === '%')) {
            const op = consume().val;
            const right = parsePower();
            if (right === null)
                return null;
            if ((op === '/' || op === '%') && right === 0)
                return null;
            left = op === '*' ? left * right : (op === '/' ? left / right : left % right);
        }
        return left;
    };

    const parsePower = () => {
        const base = parseUnary();
        if (base === null)
            return null;
        if (peek()?.type === 'op' && peek().val === '^') {
            consume();
            const exp = parsePower();
            if (exp === null)
                return null;
            return Math.pow(base, exp);
        }
        return base;
    };

    const parseUnary = () => {
        if (peek()?.type === 'op' && (peek().val === '+' || peek().val === '-')) {
            const op = consume().val;
            const inner = parseUnary();
            return inner === null ? null : (op === '-' ? -inner : inner);
        }
        return parsePrimary();
    };

    const parsePrimary = () => {
        const tok = peek();
        if (!tok)
            return null;
        if (tok.type === 'num') {
            consume();
            return tok.val;
        }
        if (tok.type === 'fn' && tok.val === 'sqrt') {
            consume();
            if (peek()?.type !== 'op' || peek().val !== '(')
                return null;
            consume();
            const val = parseExpr();
            if (val === null || val < 0 || peek()?.val !== ')')
                return null;
            consume();
            return Math.sqrt(val);
        }
        if (tok.type === 'op' && tok.val === '(') {
            consume();
            const val = parseExpr();
            if (val === null || peek()?.val !== ')')
                return null;
            consume();
            return val;
        }
        return null;
    };

    const value = parseExpr();
    if (value === null || pos !== tokens.length || !Number.isFinite(value))
        return null;

    const formatted = formatComputedNumber(value);
    if (!formatted)
        return null;

    return {
        expression: normalized,
        answer: formatted,
        copyText: Number(value.toPrecision(10)).toString(),
        category: 'Calculator',
    };
}

function evaluateInlineAnswer(rawQuery) {
    if (!rawQuery || rawQuery.trim().length < 2)
        return null;
    return tryUnitConversion(rawQuery) ?? evalSafeArithmetic(rawQuery);
}

const PRUNED_DIR_NAMES = new Set([
    '.cache',
    '.git',
    '.hg',
    '.svn',
    'node_modules',
    '__pycache__',
    '.venv',
    '.tox',
    '.npm',
    '.cargo',
    '.rustup',
    '.mozilla',
    '.steam',
    '.var',
    '.thumbnails',
    'Trash',
]);

const PRIORITY_HOME_DIRS = [
    'Desktop',
    'Documents',
    'Downloads',
    'Pictures',
    'Music',
    'Videos',
];

function escapeFindGlob(token) {
    return token.replace(/([\\*?[\]])/g, '\\$1');
}

function formatFileSize(bytes) {
    if (!Number.isFinite(bytes) || bytes < 0)
        return '';
    if (bytes < 1024)
        return `${bytes} B`;
    const units = ['KB', 'MB', 'GB', 'TB'];
    let val = bytes / 1024;
    let idx = 0;
    while (val >= 1024 && idx < units.length - 1) {
        val /= 1024;
        idx++;
    }
    return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

function shortenPathForDisplay(fullPath, homeDir) {
    const dir = GLib.path_get_dirname(fullPath);
    if (dir === homeDir)
        return '~';
    if (homeDir && dir.startsWith(`${homeDir}/`))
        return `~${dir.slice(homeDir.length)}`;
    return dir;
}

function scoreMatch(fullPath, queryLower, tokens, homeDir, queryWantsHidden) {
    const base = GLib.path_get_basename(fullPath).toLowerCase();
    const rel = homeDir && fullPath.startsWith(`${homeDir}/`)
        ? fullPath.slice(homeDir.length + 1)
        : fullPath;
    const isHidden = /(^|\/)\.[^/]/.test(rel);
    const depth = rel.split('/').length;

    let rank = 40;
    if (base === queryLower)
        rank = 0;
    else if (base.startsWith(queryLower))
        rank = 10;
    else if (base.includes(queryLower))
        rank = 20;
    else if (tokens.every(t => base.includes(t)))
        rank = 25;

    if (isHidden && !queryWantsHidden)
        rank += 50;

    return rank * 1000 + Math.min(depth, 50) * 10 + Math.min(base.length, 99);
}

export class FileSearchPanel {
    constructor({ settings, onToggleShortcut }) {
        this._settings = settings;
        this._onToggleShortcut = onToggleShortcut;

        this._isOpen = false;
        this._grab = null;
        this._debounceId = 0;
        this._previewTimerId = 0;
        this._searchSeq = 0;
        this._activeProc = null;
        this._activeCancellable = null;

        this._homeDir = GLib.get_home_dir() || '/';
        this._findPath = GLib.find_program_in_path('find');

        this._results = [];
        this._rowButtons = [];
        this._selectedIndex = -1;
        this._inlineAnswer = null;
        this._calculatorEnabled = this._settings?.get_boolean('enable-inline-calculator') ?? true;

        this._buildUI();
    }

    setCalculatorEnabled(enabled) {
        this._calculatorEnabled = Boolean(enabled);
        if (!this._calculatorEnabled)
            this._hideCalcCard();
    }

    get isOpen() {
        return this._isOpen;
    }

    _buildUI() {
        this._backdrop = new St.Widget({
            name: 'slateOSFileSearchBackdrop',
            style_class: 'slateos-filesearch-backdrop',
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
            const hasAlt = Boolean(state & Clutter.ModifierType.MOD1_MASK);

            if (hasSuper && hasAlt && symbol === Clutter.KEY_space) {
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

            if (symbol === Clutter.KEY_Down) {
                if (this._results.length > 0) {
                    this._setSelectedIndex((this._selectedIndex + 1) % this._results.length);
                    return Clutter.EVENT_STOP;
                }
            } else if (symbol === Clutter.KEY_Up) {
                if (this._results.length > 0) {
                    const next = this._selectedIndex <= 0
                        ? this._results.length - 1
                        : this._selectedIndex - 1;
                    this._setSelectedIndex(next);
                    return Clutter.EVENT_STOP;
                }
            } else if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter) {
                if (this._inlineAnswer && this._results.length === 0) {
                    this._copyInlineAnswer();
                    return Clutter.EVENT_STOP;
                }
                if (this._results.length > 0) {
                    const idx = this._selectedIndex >= 0 ? this._selectedIndex : 0;
                    const item = this._results[idx];
                    if (item) {
                        const reveal = Boolean(state & Clutter.ModifierType.SHIFT_MASK);
                        if (reveal)
                            this._revealInFileManager(item.path);
                        else
                            this._openFilePath(item.path);
                        return Clutter.EVENT_STOP;
                    }
                }
            }

            return Clutter.EVENT_PROPAGATE;
        });

        this._panel = new St.BoxLayout({
            name: 'slateOSFileSearchPanel',
            style_class: 'slateos-filesearch-panel',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
        });

        // Search bar at top
        const searchIcon = new St.Icon({
            style_class: 'slateos-filesearch-icon',
            icon_name: 'edit-find-symbolic',
            icon_size: 18,
        });

        this._clearIcon = new St.Icon({
            style_class: 'slateos-filesearch-clear-icon',
            icon_name: 'edit-clear-symbolic',
            icon_size: 16,
        });

        this._searchEntry = new St.Entry({
            style_class: 'slateos-filesearch-entry',
            hint_text: 'Search files on your system...',
            can_focus: true,
            track_hover: true,
            x_expand: true,
            primary_icon: searchIcon,
        });

        this._searchEntry.connect('secondary-icon-clicked', () => {
            this._searchEntry.set_text('');
            this._searchEntry.grab_key_focus();
            global.stage.set_key_focus(this._searchEntry.clutter_text);
        });

        this._searchEntry.clutter_text.connect('text-changed', () => {
            const text = this._searchEntry.get_text();
            this._searchEntry.secondary_icon = text.length > 0 ? this._clearIcon : null;
            this._scheduleSearch(text);
        });

        this._panel.add_child(this._searchEntry);

        // Instant inline Calculator / Unit Conversion card (hidden unless query evaluates)
        this._calcCard = new St.BoxLayout({
            style_class: 'slateos-filesearch-calc-card',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });

        const calcTextCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._calcMetaLabel = new St.Label({
            style_class: 'slateos-filesearch-calc-meta',
            x_align: Clutter.ActorAlign.START,
        });
        this._calcValueLabel = new St.Label({
            style_class: 'slateos-filesearch-calc-value',
            x_align: Clutter.ActorAlign.START,
        });
        calcTextCol.add_child(this._calcMetaLabel);
        calcTextCol.add_child(this._calcValueLabel);

        const calcCopyBtn = new St.Button({
            style_class: 'slateos-filesearch-calc-copy',
            label: 'Copy',
            can_focus: true,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        calcCopyBtn.connect('clicked', () => this._copyInlineAnswer());

        this._calcCard.add_child(calcTextCol);
        this._calcCard.add_child(calcCopyBtn);
        this._panel.add_child(this._calcCard);

        // Scrollable results list below the search input
        this._scrollView = new St.ScrollView({
            style_class: 'slateos-filesearch-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: false,
            enable_mouse_scrolling: true,
            x_expand: true,
            y_expand: true,
            visible: false,
        });

        this._resultsBox = new St.BoxLayout({
            style_class: 'slateos-filesearch-list',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        this._scrollView.set_child(this._resultsBox);
        this._panel.add_child(this._scrollView);

        // Status / hint footer
        this._statusLabel = new St.Label({
            style_class: 'slateos-filesearch-status',
            text: 'Type to search files & folders · Super + Alt + Space to close',
            x_align: Clutter.ActorAlign.START,
        });
        this._panel.add_child(this._statusLabel);

        this._backdrop.add_child(this._panel);
        Main.uiGroup.add_child(this._backdrop);

        this.applyTransparency();
    }

    _cancelActiveSearch() {
        if (this._debounceId) {
            GLib.Source.remove(this._debounceId);
            this._debounceId = 0;
        }

        if (this._previewTimerId) {
            GLib.Source.remove(this._previewTimerId);
            this._previewTimerId = 0;
        }

        if (this._activeCancellable) {
            this._activeCancellable.cancel();
            this._activeCancellable = null;
        }

        if (this._activeProc) {
            try {
                this._activeProc.force_exit();
            } catch {
                // Already exited
            }
            this._activeProc = null;
        }
    }

    _hideCalcCard() {
        this._inlineAnswer = null;
        if (this._calcCard)
            this._calcCard.hide();
    }

    _updateCalcCard(rawQuery) {
        if (!this._calculatorEnabled) {
            this._hideCalcCard();
            return;
        }

        const result = evaluateInlineAnswer(rawQuery);
        if (!result) {
            this._hideCalcCard();
            return;
        }

        this._inlineAnswer = result;
        this._calcMetaLabel.text = `${result.category} · ${result.expression}`;
        this._calcValueLabel.text = `= ${result.answer}`;
        this._calcCard.show();
    }

    _copyInlineAnswer() {
        if (!this._inlineAnswer)
            return;

        const clipboard = St.Clipboard.get_default();
        clipboard.set_text(St.ClipboardType.CLIPBOARD, this._inlineAnswer.copyText);
        clipboard.set_text(St.ClipboardType.PRIMARY, this._inlineAnswer.copyText);
        this.close();
    }

    _scheduleSearch(rawText) {
        this._cancelActiveSearch();
        this._searchSeq++;

        const query = rawText.trim();
        this._updateCalcCard(query);

        if (!query) {
            this._clearResults('Type to search files, calculate, or convert units · Super + Alt + Space to close');
            return;
        }

        const seq = this._searchSeq;
        this._statusLabel.text = this._inlineAnswer
            ? 'Enter to copy answer · Searching matching files...'
            : 'Searching files...';

        this._debounceId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, SEARCH_DEBOUNCE_MS, () => {
            this._debounceId = 0;
            if (this._isOpen && seq === this._searchSeq)
                this._runFileSearch(query, seq);
            return GLib.SOURCE_REMOVE;
        });
    }

    _getOrderedSearchRoots(queryWantsHidden) {
        const home = this._homeDir;
        const priority = [];
        const visible = [];
        const hidden = [];

        try {
            const dir = Gio.File.new_for_path(home);
            const enumerator = dir.enumerate_children(
                'standard::name',
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                null
            );
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                const name = info.get_name();
                if (PRUNED_DIR_NAMES.has(name))
                    continue;

                const fullPath = GLib.build_filenamev([home, name]);
                const prioIdx = PRIORITY_HOME_DIRS.indexOf(name);
                if (prioIdx >= 0)
                    priority.push({ idx: prioIdx, path: fullPath });
                else if (name.startsWith('.'))
                    hidden.push(fullPath);
                else
                    visible.push(fullPath);
            }
            enumerator.close(null);
        } catch {
            return [home];
        }

        priority.sort((a, b) => a.idx - b.idx);
        visible.sort();
        hidden.sort();

        const roots = [
            ...priority.map(p => p.path),
            ...visible,
            ...(queryWantsHidden ? hidden : []),
        ];

        // Also include remaining hidden roots last if user didn't start with '.'
        if (!queryWantsHidden)
            roots.push(...hidden);

        return roots.length > 0 ? roots : [home];
    }

    _runFileSearch(query, seq) {
        if (!this._findPath) {
            this._clearResults('File search utility (find) not available');
            return;
        }

        const tokens = query.split(/\s+/).filter(Boolean);
        if (tokens.length === 0)
            return;

        const queryLower = query.toLowerCase();
        const queryWantsHidden = tokens.some(t => t.startsWith('.'));
        const roots = this._getOrderedSearchRoots(queryWantsHidden);

        const pruneArgs = [];
        for (const dirName of PRUNED_DIR_NAMES) {
            if (pruneArgs.length > 0)
                pruneArgs.push('-o');
            pruneArgs.push('-name', dirName);
        }

        const matchArgs = [];
        for (const token of tokens) {
            const escaped = escapeFindGlob(token);
            if (token.includes('/'))
                matchArgs.push('-ipath', `*${escaped}*`);
            else
                matchArgs.push('-iname', `*${escaped}*`);
        }

        const argv = [
            this._findPath,
            ...roots,
            '(', ...pruneArgs, ')', '-prune', '-o',
            '(', '-type', 'f', '-o', '-type', 'd', ')',
            '!', '-name', '*.desktop',
            ...matchArgs,
            '-print',
        ];

        let proc;
        try {
            proc = Gio.Subprocess.new(
                argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
            );
        } catch (e) {
            this._clearResults(`Search failed: ${e.message}`);
            return;
        }

        const cancellable = new Gio.Cancellable();
        this._activeProc = proc;
        this._activeCancellable = cancellable;

        const stdout = proc.get_stdout_pipe();
        const stream = new Gio.DataInputStream({ base_stream: stdout });
        const rawPaths = [];
        const seen = new Set();
        let finished = false;

        const schedulePreview = () => {
            if (this._previewTimerId || finished)
                return;
            this._previewTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 200, () => {
                this._previewTimerId = 0;
                if (!finished && this._isOpen && seq === this._searchSeq && rawPaths.length > 0)
                    this._renderCandidates(rawPaths.slice(), queryLower, tokens, queryWantsHidden, true);
                return GLib.SOURCE_REMOVE;
            });
        };

        const finishSearch = () => {
            if (finished)
                return;
            finished = true;

            if (this._previewTimerId) {
                GLib.Source.remove(this._previewTimerId);
                this._previewTimerId = 0;
            }
            if (this._activeProc === proc)
                this._activeProc = null;
            if (this._activeCancellable === cancellable)
                this._activeCancellable = null;

            try {
                stream.close(null);
            } catch {
                // Ignore stream close errors
            }

            if (!this._isOpen || seq !== this._searchSeq)
                return;

            this._renderCandidates(rawPaths, queryLower, tokens, queryWantsHidden, false);
        };

        const readNextLine = () => {
            stream.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (s, res) => {
                if (seq !== this._searchSeq || !this._isOpen) {
                    try {
                        proc.force_exit();
                    } catch {
                        // Already finished
                    }
                    try {
                        s.close(null);
                    } catch {
                        // Ignore
                    }
                    return;
                }

                let lineBytes;
                try {
                    [lineBytes] = s.read_line_finish(res);
                } catch {
                    finishSearch();
                    return;
                }

                if (lineBytes === null) {
                    finishSearch();
                    return;
                }

                const path = new TextDecoder('utf-8').decode(lineBytes).trim();
                if (path && !seen.has(path)) {
                    seen.add(path);
                    rawPaths.push(path);
                    schedulePreview();
                }

                if (rawPaths.length >= MAX_RAW_CANDIDATES) {
                    try {
                        proc.force_exit();
                    } catch {
                        // Ignore
                    }
                    finishSearch();
                    return;
                }

                readNextLine();
            });
        };

        readNextLine();
    }

    _renderCandidates(rawPaths, queryLower, tokens, queryWantsHidden, isPartial = false) {
        if (rawPaths.length === 0) {
            this._clearResults(
                this._inlineAnswer
                    ? 'Enter to copy answer · No matching files'
                    : 'No matching files found'
            );
            return;
        }

        const scored = rawPaths.map(path => ({
            path,
            score: scoreMatch(path, queryLower, tokens, this._homeDir, queryWantsHidden),
        }));
        scored.sort((a, b) => a.score - b.score || a.path.localeCompare(b.path));

        const top = scored.slice(0, MAX_DISPLAY_RESULTS).map(entry => {
            const path = entry.path;
            const file = Gio.File.new_for_path(path);
            let isDir = false;
            let size = -1;
            let gicon = null;

            try {
                const info = file.query_info(
                    'standard::type,standard::size,standard::icon',
                    Gio.FileQueryInfoFlags.NONE,
                    null
                );
                isDir = info.get_file_type() === Gio.FileType.DIRECTORY;
                size = isDir ? -1 : info.get_size();
                gicon = info.get_icon();
            } catch {
                // Fall back to generic icon
            }

            if (!gicon) {
                gicon = new Gio.ThemedIcon({
                    name: isDir ? 'folder-symbolic' : 'text-x-generic-symbolic',
                });
            }

            return {
                path,
                name: GLib.path_get_basename(path),
                dirDisplay: shortenPathForDisplay(path, this._homeDir),
                isDir,
                metaText: isDir ? 'Folder' : formatFileSize(size),
                gicon,
            };
        });

        this._results = top;
        this._rowButtons = [];
        this._resultsBox.destroy_all_children();

        for (let i = 0; i < top.length; i++) {
            const rowBtn = this._createResultRow(top[i], i);
            this._rowButtons.push(rowBtn);
            this._resultsBox.add_child(rowBtn);
        }

        this._scrollView.show();
        if (this._scrollView.vadjustment)
            this._scrollView.vadjustment.value = 0;

        this._selectedIndex = -1;
        this._setSelectedIndex(0);

        const countSuffix = (isPartial || rawPaths.length >= MAX_RAW_CANDIDATES) ? '+' : '';
        const searchingSuffix = isPartial ? ' (searching...)' : '';
        this._statusLabel.text =
            `${top.length}${countSuffix} result${top.length === 1 ? '' : 's'}${searchingSuffix} · Enter to open · Shift+Enter to show folder`;

        this._positionPanel();
    }

    _createResultRow(item, index) {
        const row = new St.Button({
            style_class: 'slateos-filesearch-row',
            can_focus: false,
            track_hover: true,
            x_expand: true,
        });

        const hbox = new St.BoxLayout({
            style_class: 'slateos-filesearch-row-box',
            orientation: Clutter.Orientation.HORIZONTAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const iconBadge = new St.Bin({
            style_class: 'slateos-filesearch-row-icon-badge',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                gicon: item.gicon,
                icon_size: 20,
                style_class: 'slateos-filesearch-row-icon',
            }),
        });

        const textCol = new St.BoxLayout({
            style_class: 'slateos-filesearch-row-text',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const nameLabel = new St.Label({
            style_class: 'slateos-filesearch-row-name',
            text: item.name,
            x_align: Clutter.ActorAlign.START,
        });
        nameLabel.clutter_text.set({
            ellipsize: Pango.EllipsizeMode.END,
            line_wrap: false,
            single_line_mode: true,
        });

        const pathLabel = new St.Label({
            style_class: 'slateos-filesearch-row-path',
            text: item.dirDisplay,
            x_align: Clutter.ActorAlign.START,
        });
        pathLabel.clutter_text.set({
            ellipsize: Pango.EllipsizeMode.MIDDLE,
            line_wrap: false,
            single_line_mode: true,
        });

        textCol.add_child(nameLabel);
        textCol.add_child(pathLabel);

        const metaLabel = new St.Label({
            style_class: 'slateos-filesearch-row-meta',
            text: item.metaText,
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });

        const revealBtn = new St.Button({
            style_class: 'slateos-filesearch-reveal-btn',
            can_focus: false,
            track_hover: true,
            y_align: Clutter.ActorAlign.CENTER,
            child: new St.Icon({
                icon_name: 'folder-open-symbolic',
                icon_size: 14,
            }),
        });

        revealBtn.connect('button-press-event', () => Clutter.EVENT_STOP);
        revealBtn.connect('button-release-event', (_actor, event) => {
            if (event.get_button() === 1)
                this._revealInFileManager(item.path);
            return Clutter.EVENT_STOP;
        });

        hbox.add_child(iconBadge);
        hbox.add_child(textCol);
        hbox.add_child(metaLabel);
        hbox.add_child(revealBtn);
        row.set_child(hbox);

        row.connect('enter-event', () => {
            this._setSelectedIndex(index, { scroll: false });
            return Clutter.EVENT_PROPAGATE;
        });

        row.connect('clicked', () => {
            this._openFilePath(item.path);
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
        const selectedBtn = this._rowButtons[clamped];
        if (!selectedBtn)
            return;

        selectedBtn.add_style_class_name('selected');

        if (scroll && this._scrollView.vadjustment) {
            const adj = this._scrollView.vadjustment;
            const alloc = selectedBtn.get_allocation_box();
            const top = alloc.y1;
            const bottom = alloc.y2;
            const pageStart = adj.value;
            const pageEnd = pageStart + adj.page_size;

            if (top < pageStart)
                adj.value = top;
            else if (bottom > pageEnd)
                adj.value = Math.max(0, bottom - adj.page_size);
        }
    }

    _clearResults(statusText) {
        this._results = [];
        this._rowButtons = [];
        this._selectedIndex = -1;
        this._resultsBox.destroy_all_children();
        this._scrollView.hide();
        this._statusLabel.text = statusText;
        if (this._isOpen)
            this._positionPanel();
    }

    _openFilePath(filePath) {
        this.close();
        try {
            const uri = Gio.File.new_for_path(filePath).get_uri();
            Gio.AppInfo.launch_default_for_uri(uri, null);
        } catch (e) {
            console.error(`[SlateOS] Failed to open file ${filePath}: ${e.message}`);
        }
    }

    _revealInFileManager(filePath) {
        this.close();
        try {
            const uri = Gio.File.new_for_path(filePath).get_uri();
            Gio.DBus.session.call(
                'org.freedesktop.FileManager1',
                '/org/freedesktop/FileManager1',
                'org.freedesktop.FileManager1',
                'ShowItems',
                new GLib.Variant('(ass)', [[uri], '']),
                null,
                Gio.DBusCallFlags.NONE,
                -1,
                null,
                (_conn, res) => {
                    try {
                        Gio.DBus.session.call_finish(res);
                    } catch {
                        // Fallback: open parent directory
                        try {
                            const parentPath = GLib.path_get_dirname(filePath);
                            const parentUri = Gio.File.new_for_path(parentPath).get_uri();
                            Gio.AppInfo.launch_default_for_uri(parentUri, null);
                        } catch {
                            // Ignore fallback failure
                        }
                    }
                }
            );
        } catch {
            try {
                const parentPath = GLib.path_get_dirname(filePath);
                Gio.AppInfo.launch_default_for_uri(
                    Gio.File.new_for_path(parentPath).get_uri(),
                    null
                );
            } catch {
                // Ignore
            }
        }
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
            Math.round(620 * scaleFactor),
            Math.floor(monitor.width * 0.92)
        );

        this._backdrop.set_position(monitor.x, monitor.y);
        this._backdrop.set_size(monitor.width, monitor.height);

        const maxPanelHeight = Math.min(
            Math.round(540 * scaleFactor),
            Math.floor(monitor.height * 0.78)
        );

        this._panel.set_width(panelWidth);

        if (this._results.length > 0) {
            const maxScrollH = Math.max(
                Math.round(140 * scaleFactor),
                maxPanelHeight - Math.round(124 * scaleFactor)
            );
            const [, rowsNatH] = this._resultsBox.get_preferred_height(
                Math.max(100, panelWidth - Math.round(40 * scaleFactor))
            );
            const targetScrollH = Math.min(
                Math.max(rowsNatH, Math.round(56 * scaleFactor)),
                maxScrollH
            );
            this._scrollView.set_height(targetScrollH);
        } else {
            this._scrollView.set_height(0);
        }

        const [, natHeight] = this._panel.get_preferred_height(panelWidth);
        const panelHeight = Math.min(natHeight, maxPanelHeight);

        const panelX = Math.round((monitor.width - panelWidth) / 2);
        // Keep the top edge gently anchored around upper-center so typing doesn't jump the search bar wildly
        const centeredY = Math.round((monitor.height - panelHeight) / 2);
        const anchorY = Math.round(monitor.height * 0.24);
        const panelY = this._results.length > 0
            ? Math.max(Math.round(48 * scaleFactor), Math.min(centeredY, anchorY))
            : centeredY;

        this._panel.set_position(panelX, panelY);
    }

    open() {
        if (this._isOpen)
            return;

        if (Main.overview.visible)
            Main.overview.hide();

        this._isOpen = true;
        this._cancelActiveSearch();

        this._searchEntry.set_text('');
        this._searchEntry.secondary_icon = null;
        this._hideCalcCard();
        this._clearResults('Type to search files, calculate, or convert units · Super + Alt + Space to close');

        this.applyTransparency();
        this._backdrop.show();
        Main.uiGroup.set_child_above_sibling(this._backdrop, null);
        this._positionPanel();

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._panel.remove_all_transitions();
        this._panel.opacity = 0;
        this._panel.translation_y = Math.round(12 * scaleFactor);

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
            duration: 160,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });

        this._searchEntry.grab_key_focus();
        global.stage.set_key_focus(this._searchEntry.clutter_text);
    }

    close({ immediate = false } = {}) {
        this._cancelActiveSearch();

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
        this._cancelActiveSearch();

        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }

        this._isOpen = false;
        this._results = [];
        this._rowButtons = [];

        if (this._backdrop) {
            this._backdrop.destroy();
            this._backdrop = null;
            this._panel = null;
        }

        this._settings = null;
        this._onToggleShortcut = null;
    }
}
