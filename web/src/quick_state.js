// Quick save and load of the web build: three slots, each a copy of the engine's whole memory
// taken between two frames (src/platform/web/web_state.c), so a slot can be taken anywhere in the
// game, battles and menus included. Slots are kept gzipped in IndexedDB, apart from the game's own
// save files, and can be downloaded and imported as files.
// Quick save is off until the player turns it on: it undoes the rules of a Nuzlocke run.
// Runs on the page's main thread. Original code for the web build (MIT).

export const SLOT_COUNT = 3;
const DB_NAME = 'bravely-emerald.states';
const STORE = 'slots';
const ENABLED_KEY = 'bravely-emerald.quick-save.v1';
/** A load waits this many frames for the game to come back to the depth its copy was taken at. */
const MAX_WAIT_FRAMES = 600;
/** Start of a downloaded quick-save file, then a 4-byte length, the JSON header and the gzip data. */
const FILE_MAGIC = new TextEncoder().encode('BEQS1\n');
export const FILE_EXTENSION = '.bequick';

export function quickSaveEnabled(storage = globalThis.localStorage) {
    return storage?.getItem(ENABLED_KEY) === '1';
}

export function setQuickSaveEnabled(on, storage = globalThis.localStorage) {
    storage.setItem(ENABLED_KEY, on ? '1' : '0');
}

/**
 * The quick-save action a key press asks for, or null: Shift+1..3 loads that slot and
 * Shift+Option+1..3 (Alt on Windows) saves it. Read from KeyboardEvent.code, so Option's
 * special characters on a Mac do not matter.
 * @param {{code: string, shiftKey: boolean, altKey: boolean, metaKey: boolean, ctrlKey: boolean}} event
 */
export function hotkeyAction(event) {
    const match = /^Digit([1-9])$/.exec(event.code);
    if (!match || !event.shiftKey || event.metaKey || event.ctrlKey) {
        return null;
    }
    const slot = Number(match[1]);
    if (slot > SLOT_COUNT) {
        return null;
    }
    return { kind: event.altKey ? 'save' : 'load', slot };
}

async function gzip(bytes) {
    return new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
}

async function gunzip(blob) {
    const buffer = await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
    return new Uint8Array(buffer);
}

function openDb() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE, { keyPath: 'slot' });
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function withStore(mode, use) {
    const db = await openDb();
    try {
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, mode);
            const result = use(tx.objectStore(STORE));
            tx.oncomplete = () => resolve(result.result);
            tx.onerror = () => reject(tx.error);
        });
    } finally {
        db.close();
    }
}

/**
 * Slot records: { slot, buildId, stack, savedAt (ms), size (bytes in memory), data (gzip Blob) }.
 * @returns {Promise<Map<number, object>>} the slots that hold something
 */
export async function listSlots() {
    const records = await withStore('readonly', (store) => store.getAll());
    return new Map(records.map((record) => [record.slot, record]));
}

export function readSlot(slot) {
    return withStore('readonly', (store) => store.get(slot));
}

export function writeSlot(record) {
    return withStore('readwrite', (store) => store.put(record));
}

/** A slot as a file to download: the header names the engine build it belongs to. */
export function slotFile(record) {
    const header = new TextEncoder().encode(JSON.stringify({
        buildId: record.buildId, stack: record.stack, savedAt: record.savedAt, size: record.size,
    }));
    const length = new Uint8Array(4);
    new DataView(length.buffer).setUint32(0, header.length);
    return new Blob([FILE_MAGIC, length, header, record.data], { type: 'application/octet-stream' });
}

/**
 * Reads a downloaded quick-save file back into a record for `slot`.
 * @returns {Promise<object>} the record; throws with a message for the player when it is not one
 */
export async function parseSlotFile(file, slot) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const magicOk = bytes.length > FILE_MAGIC.length + 4
        && FILE_MAGIC.every((byte, i) => bytes[i] === byte);
    if (!magicOk) {
        throw new Error('This file is not a Bravely Emerald quick save.');
    }
    const length = new DataView(bytes.buffer, FILE_MAGIC.length, 4).getUint32(0);
    const start = FILE_MAGIC.length + 4;
    let header;
    try {
        header = JSON.parse(new TextDecoder().decode(bytes.subarray(start, start + length)));
    } catch {
        header = null;
    }
    if (typeof header?.buildId !== 'string' || !Number.isInteger(header.stack) || !Number.isInteger(header.size)) {
        throw new Error('This quick save file is damaged.');
    }
    return {
        slot,
        buildId: header.buildId,
        stack: header.stack,
        savedAt: Number(header.savedAt) || Date.now(),
        size: header.size,
        data: new Blob([bytes.subarray(start + length)]),
    };
}

/**
 * Takes and puts back copies of the engine's memory. The engine calls `service` once a frame at
 * its safe point; a pending capture or restore runs there and nowhere else.
 */
export class StateBridge {
    constructor() {
        this.engine = null;
        this.job = null;
        this.service = this.service.bind(this);
    }

    attach(engine) {
        this.engine = engine;
    }

    get busy() {
        return this.job !== null;
    }

    /** @returns {Promise<{memory: Uint8Array, stack: number}>} at the next safe point */
    capture() {
        return this.queue({ kind: 'capture' });
    }

    /** Puts `memory` back at the next safe point with the same stack depth. */
    restore(memory, stack) {
        return this.queue({ kind: 'restore', memory, stack, frames: 0 });
    }

    queue(job) {
        if (!this.engine) {
            return Promise.reject(new Error('The game has not started yet.'));
        }
        if (this.job) {
            return Promise.reject(new Error('Another quick save or load is running.'));
        }
        return new Promise((resolve, reject) => {
            this.job = { ...job, resolve, reject };
        });
    }

    service(stack) {
        const job = this.job;
        if (!job || !this.engine) {
            return;
        }
        try {
            if (job.kind === 'capture') {
                const top = this.engine._WebState_HeapTop();
                this.job = null;
                job.resolve({ memory: this.engine.HEAPU8.slice(0, top), stack });
                return;
            }
            if (stack !== job.stack) {
                if (++job.frames > MAX_WAIT_FRAMES) {
                    this.job = null;
                    job.reject(new Error('The game never reached a point where this quick save fits.'));
                }
                return;
            }
            this.job = null;
            const top = this.engine._WebState_HeapTop();
            this.engine._WebState_BeforeRestore();
            if (!this.engine._WebState_Reserve(job.memory.length)) {
                throw new Error('There is not enough memory to load this quick save.');
            }
            // Growing the memory replaces the engine's views of it, so take HEAPU8 again.
            const heap = this.engine.HEAPU8;
            heap.set(job.memory, 0);
            // Memory past the copy's end is free again; free memory from sbrk is zero.
            if (top > job.memory.length) heap.fill(0, job.memory.length, top);
            this.engine._WebState_AfterRestore();
            job.resolve();
        } catch (error) {
            this.job = null;
            job.reject(error);
        }
    }
}

/** Saves and loads slots with a bridge, a build id and IndexedDB. */
export class QuickSlots {
    /**
     * @param {object} options
     * @param {StateBridge} options.bridge
     * @param {string} options.buildId the engine build the slots belong to (its offset table's SHA-1)
     */
    constructor({ bridge, buildId }) {
        this.bridge = bridge;
        this.buildId = buildId;
    }

    async save(slot) {
        const { memory, stack } = await this.bridge.capture();
        const record = {
            slot, buildId: this.buildId, stack, savedAt: Date.now(), size: memory.length, data: await gzip(memory),
        };
        await writeSlot(record);
        return record;
    }

    /** @returns {Promise<boolean>} false when the slot is empty */
    async load(slot) {
        const record = await readSlot(slot);
        if (!record) {
            return false;
        }
        if (record.buildId !== this.buildId) {
            throw new Error(`Slot ${slot} was saved with another version of the game and can’t be loaded.`);
        }
        await this.bridge.restore(await gunzip(record.data), record.stack);
        return true;
    }
}
