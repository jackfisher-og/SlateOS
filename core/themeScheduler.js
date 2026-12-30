import GLib from 'gi://GLib';

const MIN_POLL_SECONDS = 15;
const MAX_POLL_SECONDS = 300; // Re-check at most every 5 min to stay resilient after suspend/resume

function parseTimeToMinutes(hhmm, fallbackMinutes) {
    if (!hhmm || typeof hhmm !== 'string')
        return fallbackMinutes;
    const match = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!match)
        return fallbackMinutes;
    const hours = parseInt(match[1], 10);
    const mins = parseInt(match[2], 10);
    if (!Number.isFinite(hours) || !Number.isFinite(mins) || hours < 0 || hours > 23 || mins < 0 || mins > 59)
        return fallbackMinutes;
    return hours * 60 + mins;
}

export class ThemeScheduler {
    constructor({ settings }) {
        this._settings = settings;
        this._timerId = 0;
        this._signalIds = [];
    }

    enable() {
        if (!this._settings)
            return;

        for (const key of ['auto-theme-schedule', 'theme-light-start', 'theme-dark-start']) {
            this._signalIds.push(
                this._settings.connect(`changed::${key}`, () => this.syncNow())
            );
        }

        this.syncNow();
    }

    _clearTimer() {
        if (this._timerId) {
            GLib.Source.remove(this._timerId);
            this._timerId = 0;
        }
    }

    _computeDesiredMode(now) {
        const lightMins = parseTimeToMinutes(this._settings.get_string('theme-light-start'), 7 * 60);
        const darkMins = parseTimeToMinutes(this._settings.get_string('theme-dark-start'), 19 * 60);
        if (lightMins === darkMins)
            return { desiredMode: null, secondsUntilNext: MAX_POLL_SECONDS };

        const nowMins = now.get_hour() * 60 + now.get_minute();
        const nowSec = nowMins * 60 + now.get_second();

        const isLight = lightMins < darkMins
            ? (nowMins >= lightMins && nowMins < darkMins)
            : (nowMins >= lightMins || nowMins < darkMins);

        const nextBoundaryMins = isLight ? darkMins : lightMins;
        let deltaSec = nextBoundaryMins * 60 - nowSec;
        if (deltaSec <= 0)
            deltaSec += 24 * 3600;

        return {
            desiredMode: isLight ? 'light' : 'dark',
            secondsUntilNext: deltaSec,
        };
    }

    syncNow() {
        this._clearTimer();
        if (!this._settings)
            return;

        let enabled = false;
        try {
            enabled = this._settings.get_boolean('auto-theme-schedule');
        } catch {
            enabled = false;
        }
        if (!enabled)
            return;

        const now = GLib.DateTime.new_now_local();
        if (!now)
            return;

        const { desiredMode, secondsUntilNext } = this._computeDesiredMode(now);
        if (desiredMode && this._settings.get_string('theme-mode') !== desiredMode)
            this._settings.set_string('theme-mode', desiredMode);

        const delaySec = Math.max(MIN_POLL_SECONDS, Math.min(secondsUntilNext + 1, MAX_POLL_SECONDS));
        this._timerId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, delaySec, () => {
            this._timerId = 0;
            this.syncNow();
            return GLib.SOURCE_REMOVE;
        });
    }

    disable() {
        this._clearTimer();
        if (this._settings && this._signalIds.length > 0) {
            for (const id of this._signalIds)
                this._settings.disconnect(id);
        }
        this._signalIds = [];
        this._settings = null;
    }
}
