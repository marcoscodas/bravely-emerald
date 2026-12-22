// The game's sound output for the engine (src/platform/web/web_audio.c calls push, queuedFloats
// and clear on the module's gameAudio). The samples play on the browser's audio thread from an
// AudioWorklet, so a busy main thread only has to hand over one frame at a time. Without it the
// engine falls back to SDL's output, which plays from the main thread.

import { FRAME_SAMPLES, SOURCE_RATE, TARGET_FRAMES } from './audio_ring.js';

export class GameAudio {
    constructor() {
        this.context = null;
        this.node = null;
        this.sent = 0; // floats posted to the worklet
        this.received = 0; // of those, the ones it has taken, at its last report
        this.fill = 0; // samples (per channel) waiting there, at its last report
        this.underruns = 0;
        this.dropped = 0;
        // The lowest and highest fill since the Performance Log last read them (takeFillRange).
        this.minFill = Infinity;
        this.maxFill = 0;
    }

    /** Starts the output. Throws when the browser has no AudioWorklet. */
    async open() {
        // Interactive: a phone's 'balanced' output buffers about 400 ms, so a sound came that long
        // after what made it. The worklet's work per block is small, and the ring keeps the cushion.
        try {
            this.context = new AudioContext({ latencyHint: 'interactive', sampleRate: SOURCE_RATE });
        } catch {
            this.context = new AudioContext({ latencyHint: 'interactive' });
        }
        await this.context.audioWorklet.addModule(new URL('./game_audio_worklet.js', import.meta.url));
        this.node = new AudioWorkletNode(this.context, 'game-audio', {
            numberOfInputs: 0,
            outputChannelCount: [2],
        });
        this.node.port.onmessage = ({ data }) => {
            this.fill = data.fill;
            this.received = data.received;
            this.underruns = data.underruns;
            this.dropped = data.dropped;
            this.minFill = Math.min(this.minFill, data.fill);
            this.maxFill = Math.max(this.maxFill, data.fill);
        };
        this.node.connect(this.context.destination);
    }

    /** Lets the sound play once the page has had a tap or a key (the browser's autoplay rule). */
    resume() {
        if (this.context?.state === 'suspended') {
            this.context.resume().catch(() => {});
        }
    }

    /** @param {Float32Array} samples one game frame, interleaved stereo; handed over, not copied. */
    push(samples) {
        if (!this.node) {
            return;
        }
        this.sent += samples.length;
        this.node.port.postMessage(samples, [samples.buffer]);
    }

    /** Floats waiting to play, those still on their way included. */
    queuedFloats() {
        if (!this.node) {
            return TARGET_FRAMES * FRAME_SAMPLES * 2;
        }
        return this.fill * 2 + Math.max(0, this.sent - this.received);
    }

    /** The fill range, in samples per channel, since the last call; null with no report since. */
    takeFillRange() {
        const range = this.minFill === Infinity ? null : [this.minFill, this.maxFill];
        this.minFill = Infinity;
        this.maxFill = 0;
        return range;
    }

    /** The game's speed: the sound plays that much faster or slower (web_audio.c calls it). */
    setSpeed(speed) {
        this.node?.port.postMessage({ speed });
    }

    /** While the game is paused: silence, with the cushion kept for when it goes on. */
    setPaused(paused) {
        this.node?.port.postMessage({ paused });
    }

    clear() {
        this.node?.port.postMessage('clear');
    }
}
