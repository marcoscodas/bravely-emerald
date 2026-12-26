// Music for Fast Forward. The game's own sound stops while it runs faster than 1.5x (its music is
// tied to its frames; up to 1.5x it plays sped up), so instead of silence the page plays a calm underwater-style piece:
// soft pads, a bell arpeggio, a slow lead, echo and reverb. The piece is original, written for the
// web build, and synthesized with Web Audio (no audio files).
// Runs on the page's main thread. Original code for the web build (MIT).

import { GAME_SOUND_MAX_SPEED } from './audio_ring.js';

const BPM = 72;
const BEAT_S = 60 / BPM;
const BEATS_PER_BAR = 4;
const BAR_S = BEAT_S * BEATS_PER_BAR;
const LOOKAHEAD_S = 0.35;
const TICK_MS = 60;
const FADE_IN_S = 0.8;
const FADE_OUT_S = 0.7;
const LEVEL = 0.32;

/** The progression, as MIDI notes: a bass root, then the pad's voicing. */
const CHORDS = [
    { bass: 38, pad: [57, 61, 64, 66] }, // D major 9
    { bass: 35, pad: [54, 57, 61, 62] }, // B minor 9
    { bass: 31, pad: [54, 59, 61, 62] }, // G major 7 (#11 colour)
    { bass: 33, pad: [52, 55, 59, 62] }, // A sus with a 7th
];

/** The arpeggio walks these steps through the chord's pad notes and their octave (8 per bar). */
const ARP_STEPS = [0, 2, 4, 3, 1, 3, 5, 2];

/** The lead line: [bar of the progression, beat, MIDI note, length in beats]. */
const LEAD = [
    [0, 0, 81, 2], [0, 2, 78, 1], [0, 3, 76, 1],
    [1, 0, 74, 3], [1, 3, 73, 1],
    [2, 0, 71, 2], [2, 2, 74, 2],
    [3, 0, 76, 3], [3, 3, 69, 1],
];

/**
 * The notes of one bar of the loop.
 * @param {number} bar bar number since the piece started (it loops every CHORDS.length bars)
 * @returns {{voice: 'bass'|'pad'|'arp'|'lead', beat: number, midi: number, beats: number}[]}
 *          sorted by beat
 */
export function barNotes(bar) {
    const index = bar % CHORDS.length;
    const chord = CHORDS[index];
    const notes = [{ voice: 'bass', beat: 0, midi: chord.bass, beats: BEATS_PER_BAR }];
    for (const midi of chord.pad) {
        notes.push({ voice: 'pad', beat: 0, midi, beats: BEATS_PER_BAR });
    }
    // Every other time round, the arpeggio sits an octave higher.
    const lift = Math.floor(bar / CHORDS.length) % 2 === 1 ? 12 : 0;
    const tones = [...chord.pad, ...chord.pad.map((midi) => midi + 12)];
    ARP_STEPS.forEach((step, i) => {
        notes.push({ voice: 'arp', beat: i / 2, midi: tones[step] + 12 + lift, beats: 0.5 });
    });
    // The lead comes in on the second time round, so a short fast forward stays light.
    if (bar >= CHORDS.length) {
        for (const [at, beat, midi, beats] of LEAD) {
            if (at === index) notes.push({ voice: 'lead', beat, midi, beats });
        }
    }
    return notes.sort((a, b) => a.beat - b.beat);
}

export function midiToHz(midi) {
    return 440 * 2 ** ((midi - 69) / 12);
}

/** A reverb tail: two channels of noise that fades out over `seconds`. */
function impulse(context, seconds) {
    const length = Math.floor(context.sampleRate * seconds);
    const buffer = context.createBuffer(2, length, context.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
        const data = buffer.getChannelData(channel);
        for (let i = 0; i < length; i++) {
            data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 3;
        }
    }
    return buffer;
}

/** Whether the Fast Forward music plays at this game speed: only where the game's sound stops. */
export function fastMusicPlays(speed) {
    return speed > GAME_SOUND_MAX_SPEED;
}

export class FastMusic {
    /** @param {() => AudioContext} [makeContext] */
    constructor(makeContext = () => new AudioContext()) {
        this.makeContext = makeContext;
        this.context = null;
        this.playing = false;
        this.bar = 0;
        this.nextBarAt = 0;
        this.timer = 0;
        this.suspendTimer = 0;
        this.sources = new Set();
    }

    build() {
        const context = this.makeContext();
        this.context = context;
        this.master = context.createGain();
        this.master.gain.value = 0;
        const compressor = context.createDynamicsCompressor();
        this.master.connect(compressor).connect(context.destination);

        // Instruments feed this bus; it goes out dry, through an echo and through the reverb.
        this.bus = context.createGain();
        this.bus.connect(this.master);
        const delay = context.createDelay(2);
        delay.delayTime.value = BEAT_S * 0.75;
        const feedback = context.createGain();
        feedback.gain.value = 0.35;
        const tone = context.createBiquadFilter();
        tone.type = 'lowpass';
        tone.frequency.value = 2200;
        const echo = context.createGain();
        echo.gain.value = 0.3;
        this.bus.connect(delay).connect(tone).connect(feedback).connect(delay);
        tone.connect(echo).connect(this.master);
        const reverb = context.createConvolver();
        reverb.buffer = impulse(context, 3.5);
        const wet = context.createGain();
        wet.gain.value = 0.55;
        this.bus.connect(reverb).connect(wet).connect(this.master);
    }

    /** Starts (or keeps) the music; call when the game goes faster than 1.5x. */
    start() {
        if (this.playing) return;
        this.playing = true;
        if (!this.context) this.build();
        clearTimeout(this.suspendTimer);
        const { context } = this;
        context.resume?.();
        const now = context.currentTime;
        this.master.gain.cancelScheduledValues(now);
        this.master.gain.setValueAtTime(this.master.gain.value, now);
        this.master.gain.linearRampToValueAtTime(LEVEL, now + FADE_IN_S);
        this.bar = 0;
        this.nextBarAt = now + 0.05;
        this.schedule();
        this.timer = setInterval(() => this.schedule(), TICK_MS);
    }

    /** Fades the music out; call when the game is back to 1x. */
    stop() {
        if (!this.playing) return;
        this.playing = false;
        clearInterval(this.timer);
        const { context } = this;
        const now = context.currentTime;
        this.master.gain.cancelScheduledValues(now);
        this.master.gain.setValueAtTime(this.master.gain.value, now);
        this.master.gain.linearRampToValueAtTime(0, now + FADE_OUT_S);
        this.suspendTimer = setTimeout(() => {
            for (const source of this.sources) {
                try { source.stop(); } catch { /* already ended */ }
            }
            this.sources.clear();
            context.suspend?.();
        }, (FADE_OUT_S + 0.1) * 1000);
    }

    /** Follows the game's speed: music above 1.5x, none at 1.5x or below. */
    follow(speed) {
        if (fastMusicPlays(speed)) this.start(); else this.stop();
    }

    schedule() {
        while (this.nextBarAt < this.context.currentTime + LOOKAHEAD_S) {
            for (const note of barNotes(this.bar)) {
                this.play(note, this.nextBarAt + note.beat * BEAT_S);
            }
            this.bar++;
            this.nextBarAt += BAR_S;
        }
    }

    play({ voice, midi, beats }, at) {
        const context = this.context;
        const length = beats * BEAT_S;
        const hz = midiToHz(midi);
        const envelope = context.createGain();
        envelope.gain.value = 0;
        envelope.connect(this.bus);
        const oscillators = [];
        const add = (type, frequency, detune = 0, level = 1) => {
            const oscillator = context.createOscillator();
            oscillator.type = type;
            oscillator.frequency.value = frequency;
            oscillator.detune.value = detune;
            let out = oscillator;
            if (level !== 1) {
                const gain = context.createGain();
                gain.gain.value = level;
                out = oscillator.connect(gain);
            }
            oscillators.push({ oscillator, out });
            return oscillator;
        };
        const gain = envelope.gain;
        let end;
        if (voice === 'pad') {
            // Two detuned saws through a soft low-pass: a warm, slow swell.
            const filter = context.createBiquadFilter();
            filter.type = 'lowpass';
            filter.frequency.value = 900;
            filter.connect(envelope);
            add('sawtooth', hz, -7);
            add('sawtooth', hz, 7);
            for (const { out } of oscillators) out.connect(filter);
            end = at + length + 1.2;
            gain.setValueAtTime(0, at);
            gain.linearRampToValueAtTime(0.045, at + 1.3);
            gain.setValueAtTime(0.045, at + length - 0.2);
            gain.linearRampToValueAtTime(0, end);
        } else if (voice === 'bass') {
            add('sine', hz);
            end = at + length + 0.3;
            gain.setValueAtTime(0, at);
            gain.linearRampToValueAtTime(0.2, at + 0.08);
            gain.exponentialRampToValueAtTime(0.06, at + length);
            gain.linearRampToValueAtTime(0, end);
        } else if (voice === 'arp') {
            // A bell: a sine and a quieter octave, struck and left to ring.
            add('sine', hz);
            add('sine', hz * 2, 0, 0.25);
            end = at + 1.6;
            gain.setValueAtTime(0, at);
            gain.linearRampToValueAtTime(0.07, at + 0.01);
            gain.exponentialRampToValueAtTime(0.0005, end);
        } else {
            // The lead: a triangle with a gentle vibrato.
            const lead = add('triangle', hz);
            const vibrato = context.createOscillator();
            vibrato.frequency.value = 5;
            const depth = context.createGain();
            depth.gain.value = 8;
            vibrato.connect(depth).connect(lead.detune);
            vibrato.start(at);
            vibrato.stop(at + length + 0.5);
            end = at + length + 0.5;
            gain.setValueAtTime(0, at);
            gain.linearRampToValueAtTime(0.06, at + 0.12);
            gain.setValueAtTime(0.06, at + length - 0.1);
            gain.linearRampToValueAtTime(0, end);
        }
        if (voice !== 'pad') {
            for (const { out } of oscillators) out.connect(envelope);
        }
        for (const { oscillator } of oscillators) {
            oscillator.start(at);
            oscillator.stop(end);
            this.sources.add(oscillator);
            oscillator.onended = () => this.sources.delete(oscillator);
        }
    }
}
