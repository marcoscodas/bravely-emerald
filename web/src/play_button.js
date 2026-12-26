// The toolbar's Play/Pause button. A tap pauses or resumes the game. Five quick taps in a row
// turn on Fast Forward until the next tap, which goes back to normal speed (the game keeps
// running; the tap after that pauses again).
// Runs on the page's main thread. Original code for the web build (MIT).

/** Taps this many milliseconds apart, or closer, count as one quick series. */
export const QUICK_TAP_MS = 450;
/** Quick taps in a row that turn on Fast Forward. */
export const FAST_TAPS = 5;

export class PlayButton {
    constructor() {
        this.paused = false;
        this.fast = false;
        this.taps = 0;
        this.lastTap = -Infinity;
    }

    /** A tap at time `now` (ms). Returns the new state: { paused, fast }. */
    tap(now) {
        if (this.fast) {
            this.fast = false;
            this.paused = false;
            this.taps = 0;
            this.lastTap = -Infinity;
            return this.state;
        }
        this.taps = now - this.lastTap <= QUICK_TAP_MS ? this.taps + 1 : 1;
        this.lastTap = now;
        if (this.taps >= FAST_TAPS) {
            this.fast = true;
            this.paused = false;
            this.taps = 0;
        } else {
            this.paused = !this.paused;
        }
        return this.state;
    }

    get state() {
        return { paused: this.paused, fast: this.fast };
    }

    /** What the button shows and says: the action a tap takes. */
    get look() {
        if (this.fast) return { icon: 'fast', label: 'Normal Speed' };
        return this.paused ? { icon: 'play', label: 'Play' } : { icon: 'pause', label: 'Pause' };
    }
}
