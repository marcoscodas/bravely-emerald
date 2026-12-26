// Plays the game's sound on the browser's audio thread (see audio_ring.js and game_audio.js).

import { AudioRing } from './audio_ring.js';

// How often, in 128-sample blocks, the fill level goes back to the page (about every 21 ms).
const REPORT_BLOCKS = 8;

class GameAudioProcessor extends AudioWorkletProcessor {
    constructor() {
        super();
        this.ring = new AudioRing(sampleRate);
        this.blocks = 0;
        this.port.onmessage = (event) => {
            if (event.data instanceof Float32Array) {
                this.ring.push(event.data);
            } else if (event.data === 'clear') {
                this.ring.clear();
            } else if (typeof event.data?.speed === 'number') {
                this.ring.setSpeed(event.data.speed);
            } else if (typeof event.data?.paused === 'boolean') {
                this.ring.setPaused(event.data.paused);
            }
        };
    }

    process(_inputs, outputs) {
        const [left, right = left] = outputs[0];
        this.ring.render(left, right);
        if (++this.blocks % REPORT_BLOCKS === 0) {
            this.port.postMessage({
                fill: this.ring.fill,
                received: this.ring.received,
                underruns: this.ring.underruns,
                dropped: this.ring.dropped,
            });
        }
        return true;
    }
}

registerProcessor('game-audio', GameAudioProcessor);
