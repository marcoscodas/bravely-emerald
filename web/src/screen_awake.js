// Keeps the phone's screen on while the game is in full screen, until the player has pressed
// nothing for five minutes; then the screen may sleep as usual. Uses the Screen Wake Lock API,
// which the browser releases by itself when the page is hidden, so the lock is asked for again
// when the page comes back.
// Runs on the page's main thread. Original code for the web build (MIT).

/** With no input for this long, the screen may sleep again. */
export const AWAKE_IDLE_MS = 5 * 60 * 1000;

export class ScreenAwake {
    /**
     * @param {object} [options]
     * @param {Navigator} [options.nav]
     * @param {Document} [options.doc]
     * @param {number} [options.idleMs]
     * @param {() => number} [options.now]
     */
    constructor({ nav = globalThis.navigator, doc = globalThis.document, idleMs = AWAKE_IDLE_MS,
        now = () => performance.now() } = {}) {
        this.nav = nav;
        this.doc = doc;
        this.idleMs = idleMs;
        this.now = now;
        this.lastInput = now();
        this.lock = null;
        this.asking = false;
        this.timer = 0;
        doc.addEventListener('fullscreenchange', () => this.update());
        doc.addEventListener('visibilitychange', () => this.update());
    }

    /** Whether the screen should stay on now. */
    get wanted() {
        return Boolean(this.doc.fullscreenElement) && this.doc.visibilityState === 'visible'
            && this.now() - this.lastInput < this.idleMs;
    }

    /** The player pressed something. */
    poke() {
        this.lastInput = this.now();
        this.update();
    }

    update() {
        clearTimeout(this.timer);
        if (!this.wanted) {
            this.release();
            return;
        }
        this.acquire();
        const left = this.idleMs - (this.now() - this.lastInput);
        this.timer = setTimeout(() => this.update(), Math.max(0, left) + 50);
    }

    async acquire() {
        if (this.lock || this.asking || !this.nav?.wakeLock) {
            return;
        }
        this.asking = true;
        try {
            const lock = await this.nav.wakeLock.request('screen');
            if (this.wanted) {
                this.lock = lock;
                lock.addEventListener?.('release', () => {
                    if (this.lock === lock) this.lock = null;
                });
            } else {
                lock.release();
            }
        } catch {
            // Refused (battery saver, or the page is not active): the screen sleeps as usual.
        } finally {
            this.asking = false;
        }
    }

    release() {
        const lock = this.lock;
        this.lock = null;
        lock?.release().catch(() => {});
    }
}
