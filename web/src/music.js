// Better-quality instruments, on the player's request. The engine plays the instrument samples it
// finds in the player's ROM. The desktop build plays the ones tools/fetch_assets.sh downloads from
// the public pokeemerald-multiplatform repository instead, many recorded at a higher rate. Those
// are not in the ROM, and this site does not serve them. When the player asks, the browser
// downloads them from that repository (the same commit and git blob ids as fetch_assets.sh), converts
// each .aif as tools/aif2pcm does, keeps them in IndexedDB, and points the engine's instruments
// at them before the game starts.
// The offset table lists which samples to swap and where the engine points at each
// (tools/web/hollow.py samples). Original code for the web build (MIT).

import { sha1Hex } from './rom_check.js';

/** The repository and commit tools/fetch_assets.sh downloads from. */
export const MUSIC_SOURCE = 'https://raw.githubusercontent.com/gradenGnostic/pokeemerald-multiplatform/'
    + '501c6e63ca24e38b91d904099413caecf1d9c7c0/';
const DB_NAME = 'bravely-emerald.music';
const STORE = 'samples';
const CHOICE_KEY = 'bravely-emerald.music.v1';
const HEADER_SIZE = 16;
const LOOP_FLAG = 0x40000000;

/**
 * @typedef {{name: string, path: string, blob: string, size: number, at: number, pointers: number[]}} Sample
 * name: the sample (sound/direct_sound_samples/<name>.aif); path: its file in the repository;
 * blob: that file's git blob id (tools/assets/manifest.txt); size: its length; at: the ROM sample's address in the engine; pointers: the engine
 * addresses that hold `at` (the instruments that play it).
 */

/** The id git gives a file's contents: the SHA-1 of "blob <length>\0" and the bytes. */
export function gitBlobId(bytes) {
    const head = new TextEncoder().encode(`blob ${bytes.length}\0`);
    const all = new Uint8Array(head.length + bytes.length);
    all.set(head);
    all.set(bytes, head.length);
    return sha1Hex(all);
}

/** @returns {Sample[]} the samples the table offers, or none */
export function offeredSamples(table) {
    return Array.isArray(table?.samples) ? table.samples : [];
}

/** @returns {'yes' | 'no' | null} what the player chose about the download, if anything */
export function musicChoice() {
    const value = globalThis.localStorage?.getItem(CHOICE_KEY);
    return value === 'yes' || value === 'no' ? value : null;
}

export function setMusicChoice(choice) {
    globalThis.localStorage?.setItem(CHOICE_KEY, choice);
}

function readU16(bytes, at) {
    return (bytes[at] << 8) | bytes[at + 1];
}

function readU32(bytes, at) {
    return ((bytes[at] << 24) >>> 0) + (bytes[at + 1] << 16) + (bytes[at + 2] << 8) + bytes[at + 3];
}

/** An 80-bit IEEE 754 extended float, big endian (the AIFF sample rate). */
function readExtended(bytes, at) {
    const sign = bytes[at] >> 7 ? -1 : 1;
    const exponent = ((bytes[at] & 0x7f) << 8) | bytes[at + 1];
    const high = readU32(bytes, at + 2);
    const low = readU32(bytes, at + 6);
    if (exponent === 0 && high === 0 && low === 0) {
        return 0;
    }
    return sign * (high * 2 ** (exponent - 16383 - 31) + low * 2 ** (exponent - 16383 - 63));
}

/**
 * Converts an .aif instrument sample to the GBA's sample format, as tools/aif2pcm does without
 * --compress: a 16-byte header (flags, rate * 1024, loop start, length - 1), then signed 8-bit PCM.
 * @param {Uint8Array} aif
 * @returns {Uint8Array}
 */
export function aifToSample(aif) {
    const text = (at) => String.fromCharCode(...aif.subarray(at, at + 4));
    if (text(0) !== 'FORM' || text(8) !== 'AIFF' || readU32(aif, 4) !== aif.length - 8) {
        throw new Error('not an AIFF file');
    }
    let sampleSize = 8;
    let rate = 0;
    let frames = 0;
    let midiLoop = null;
    let markers = null;
    let pcm = null;
    let pos = 12;
    while (pos + 8 < aif.length) {
        const name = text(pos);
        const size = readU32(aif, pos + 4);
        pos += 8;
        if (pos + size > aif.length) {
            throw new Error(`the ${name} chunk runs past the end of the file`);
        }
        if (name === 'COMM') {
            if (readU16(aif, pos) !== 1) {
                throw new Error('a sample must have one channel');
            }
            frames = readU32(aif, pos + 2);
            sampleSize = readU16(aif, pos + 6);
            if (sampleSize !== 8 && sampleSize !== 16) {
                throw new Error('a sample must be 8 or 16 bits');
            }
            rate = readExtended(aif, pos + 8);
        } else if (name === 'MARK') {
            markers = [];
            let at = pos + 2;
            for (let i = readU16(aif, pos); i > 0; i -= 1) {
                markers.push({ id: readU16(aif, at), position: readU32(aif, at + 2) });
                const nameSize = aif[at + 6];
                at += 7 + nameSize + (nameSize & 1 ? 0 : 1);
            }
        } else if (name === 'INST') {
            // midiNote, detune, low/high note and velocity, gain (8 bytes), then the sustain loop.
            const looping = readU16(aif, pos + 8) !== 0;
            midiLoop = looping ? { start: readU16(aif, pos + 10), end: readU16(aif, pos + 12) } : { start: 0, end: 0 };
        } else if (name === 'SSND') {
            const data = aif.subarray(pos + 8, pos + size);
            pcm = sampleSize === 8 ? data.slice() : data.filter((_, i) => i % 2 === 0).slice(0, (size - 8) >> 1);
        }
        pos += size;
    }
    if (!pcm) {
        throw new Error('the file has no sound data');
    }
    let numSamples = frames;
    let loopOffset = 0;
    let hasLoop = false;
    if (markers) {
        const loop = midiLoop ?? { start: 0, end: 0 };
        const start = markers.find((marker) => marker.id === loop.start);
        if (start) {
            loopOffset = start.position;
            hasLoop = true;
        }
        const end = markers.find((marker) => marker.id === loop.end);
        if (end) {
            if (end.position < loopOffset) {
                loopOffset = end.position;
                hasLoop = true;
            }
            numSamples = end.position;
        }
    }
    const out = new Uint8Array(HEADER_SIZE + pcm.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, hasLoop ? LOOP_FLAG : 0, true);
    view.setUint32(4, Math.trunc(rate * 1024) >>> 0, true);
    view.setUint32(8, loopOffset >>> 0, true);
    view.setUint32(12, (numSamples - 1) >>> 0, true);
    out.set(pcm, HEADER_SIZE);
    return out;
}

function openDb() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function withStore(mode, action) {
    const db = await openDb();
    try {
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, mode);
            const request = action(tx.objectStore(STORE));
            tx.oncomplete = () => resolve(request?.result);
            tx.onerror = () => reject(tx.error);
        });
    } finally {
        db.close();
    }
}

/**
 * The stored samples, converted, keyed by the .aif's blob id (so a new engine build reuses them).
 * @returns {Promise<Map<string, Uint8Array>>}
 */
export async function storedSamples() {
    const record = await withStore('readonly', (store) => store.get('all'));
    return record instanceof Map ? record : new Map();
}

export function clearSamples() {
    return withStore('readwrite', (store) => store.delete('all'));
}

/** @returns {boolean} whether every offered sample is stored */
export function hasAll(samples, stored) {
    return samples.length > 0 && samples.every((sample) => stored.has(sample.blob));
}

/**
 * Downloads the samples not stored yet, checks each against its blob id, converts and stores them.
 * @param {Sample[]} samples
 * @param {(done: number, total: number) => void} [onProgress] bytes downloaded so far
 * @param {(url: string) => Promise<Response>} [fetcher]
 */
export async function downloadSamples(samples, onProgress = () => {}, fetcher = fetch) {
    const stored = await storedSamples();
    const total = samples.reduce((sum, sample) => sum + sample.size, 0);
    let done = samples.filter((sample) => stored.has(sample.blob)).reduce((sum, sample) => sum + sample.size, 0);
    onProgress(done, total);
    for (const sample of samples) {
        if (stored.has(sample.blob)) {
            continue;
        }
        const response = await fetcher(MUSIC_SOURCE + sample.path);
        if (!response.ok) {
            throw new Error(`Couldn’t download ${sample.name} (HTTP ${response.status}).`);
        }
        const aif = new Uint8Array(await response.arrayBuffer());
        if ((await gitBlobId(aif)) !== sample.blob) {
            throw new Error(`${sample.name} isn’t the expected file.`);
        }
        stored.set(sample.blob, aifToSample(aif));
        done += sample.size;
        onProgress(done, total);
    }
    await withStore('readwrite', (store) => store.put(stored, 'all'));
    return stored;
}

/**
 * Points the engine's instruments at the stored samples. Runs at the game's first frame, when
 * malloc is safe and before any note plays. A sample that is not stored keeps the ROM's.
 * @returns {number} how many samples were swapped
 */
export function applySamples(engine, samples, stored) {
    let swapped = 0;
    for (const sample of samples) {
        const bytes = stored.get(sample.blob);
        if (!bytes) {
            continue;
        }
        const at = engine._malloc(bytes.length);
        if (!at) {
            break;
        }
        engine.HEAPU8.set(bytes, at);
        const heap = new DataView(engine.HEAPU8.buffer);
        for (const pointer of sample.pointers) {
            heap.setUint32(pointer, at, true);
        }
        swapped += 1;
    }
    return swapped;
}
