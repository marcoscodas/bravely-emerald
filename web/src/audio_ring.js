// The game's sound between the engine and the speakers: a ring of stereo samples that the audio
// thread reads (game_audio_worklet.js). The engine pushes one game frame at a time from the page's
// main thread, the thread that also runs and draws the game; the ring keeps a cushion of a few
// frames so a slow frame on a phone doesn't reach the speakers as a click.

// The engine mixes at 48 kHz, 800 samples (per channel) a game frame at 60 frames a second.
export const SOURCE_RATE = 48000;
export const FRAME_SAMPLES = SOURCE_RATE / 60;
// The cushion it waits for before playing (at the start, or after it ran dry), and the most it
// holds: a frame pushed beyond that is dropped rather than adding delay.
export const TARGET_FRAMES = 5;
export const MAX_FRAMES = 12;
// Up to this speed the game's sound plays, faster or slower with the game; above it the page's
// Fast Forward music does (WEB_GAME_SOUND_MAX_SPEED in src/platform/web/web_audio.h).
export const GAME_SOUND_MAX_SPEED = 1.5;
const CAPACITY_FRAMES = 32;

export class AudioRing {
    /**
     * @param {number} outRate the output's sample rate; the ring resamples to it (linear).
     */
    constructor(outRate = SOURCE_RATE) {
        this.capacity = CAPACITY_FRAMES * FRAME_SAMPLES;
        this.data = new Float32Array(this.capacity * 2);
        this.outRate = outRate;
        this.step = SOURCE_RATE / outRate;
        this.written = 0; // samples (per channel) ever written
        this.position = 0; // read position on the same count, fractional when resampling
        this.priming = true;
        this.paused = false;
        this.received = 0; // floats ever pushed, dropped ones included
        this.underruns = 0;
        this.dropped = 0; // frames pushed while the ring was full
    }

    /** Samples (per channel) waiting to play. */
    get fill() {
        return Math.max(0, this.written - Math.floor(this.position));
    }

    /**
     * Adds one game frame of interleaved stereo samples.
     * @param {Float32Array} samples
     * @returns {boolean} false when the ring was already full and the frame was dropped.
     */
    push(samples) {
        this.received += samples.length;
        const count = samples.length >> 1;
        if (this.fill + count > MAX_FRAMES * FRAME_SAMPLES) {
            this.dropped++;
            return false;
        }
        for (let i = 0; i < count; i++) {
            const at = ((this.written + i) % this.capacity) * 2;
            this.data[at] = samples[i * 2];
            this.data[at + 1] = samples[i * 2 + 1];
        }
        this.written += count;
        return true;
    }

    /**
     * Reads the sound at the game's speed: at 1.5x the game makes 1.5 times the frames a second,
     * so they play that much faster (and higher), as a sped-up record does.
     * @param {number} speed
     */
    setSpeed(speed) {
        this.step = (SOURCE_RATE / this.outRate) * speed;
    }

    /**
     * While the game is paused nothing new comes: play silence and keep the cushion, instead of
     * running dry (an underrun) and starting over after a gap.
     * @param {boolean} paused
     */
    setPaused(paused) {
        this.paused = paused;
    }

    /** Drops what is waiting (fast forward, a reset): the next sound starts after a new cushion. */
    clear() {
        this.position = this.written;
        this.priming = true;
    }

    /**
     * Fills one block of output, silence while the cushion builds.
     * @param {Float32Array} left
     * @param {Float32Array} right
     */
    render(left, right) {
        let i = 0;
        if (this.paused) {
            left.fill(0);
            right.fill(0);
            return;
        }
        if (this.priming && this.fill >= TARGET_FRAMES * FRAME_SAMPLES) {
            this.priming = false;
        }
        if (!this.priming) {
            for (; i < left.length; i++) {
                const base = Math.floor(this.position);
                if (base + 1 >= this.written) {
                    // Ran dry: wait for a full cushion again instead of clicking at every block.
                    this.priming = true;
                    this.underruns++;
                    break;
                }
                const frac = this.position - base;
                const a = (base % this.capacity) * 2;
                const b = ((base + 1) % this.capacity) * 2;
                left[i] = this.data[a] + (this.data[b] - this.data[a]) * frac;
                right[i] = this.data[a + 1] + (this.data[b + 1] - this.data[a + 1]) * frac;
                this.position += this.step;
            }
        }
        left.fill(0, i);
        right.fill(0, i);
    }
}
