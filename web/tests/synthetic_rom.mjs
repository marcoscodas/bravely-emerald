// Builds a synthetic 16 MB file with a valid-looking Emerald header and some made-up blobs, for the
// tests. It holds no game data. Original code for the web build (MIT).

import { createHash } from 'node:crypto';
import { crc32, deflateRawSync } from 'node:zlib';

export const ROM_SIZE = 16 * 1024 * 1024;

/**
 * Made-up blobs placed in the synthetic ROM, named as the engine's offset table names its holes
 * ("mem:<hex address in the engine's memory>"): name -> [ROM offset, bytes].
 */
export const BLOBS = {
    'mem:1000': [0x100000, Uint8Array.from({ length: 64 }, (_, i) => i + 1)],
    'mem:2040': [0x200000, Uint8Array.from({ length: 32 }, (_, i) => 255 - i)],
    'mem:3004': [0x300004, Uint8Array.from({ length: 128 }, (_, i) => (i * 7) & 0xff)],
};

export function sha1(bytes) {
    return createHash('sha1').update(bytes).digest('hex');
}

/**
 * @param {{title?: string, code?: string, breakChecksum?: boolean}} [options]
 * @returns {Uint8Array}
 */
export function makeRom({ title = 'POKEMON EMER', code = 'BPEE', breakChecksum = false } = {}) {
    const rom = new Uint8Array(ROM_SIZE);
    rom.set(new TextEncoder().encode(title), 0xa0);
    rom.set(new TextEncoder().encode(code), 0xac);
    let sum = 0;
    for (let i = 0xa0; i <= 0xbc; i++) {
        sum += rom[i];
    }
    rom[0xbd] = ((0 - (sum + 0x19)) & 0xff) ^ (breakChecksum ? 1 : 0);
    for (const [offset, bytes] of Object.values(BLOBS)) {
        rom.set(bytes, offset);
    }
    return rom;
}

/** The offset table tools/web/hollow.py table would write for makeRom(). */
export function makeTable(rom) {
    return {
        format: 1,
        rom_sha1: sha1(rom),
        rom_label: 'synthetic test ROM',
        assets: Object.entries(BLOBS).map(([path, [offset, bytes]]) => ({
            path, offset, length: bytes.length, sha1: sha1(bytes),
        })),
    };
}

/**
 * Packs files into a zip archive, deflated or stored, the way common zip tools write them.
 * @param {{name: string, data: Uint8Array, store?: boolean}[]} files
 */
export function makeZip(files) {
    const locals = [];
    const centrals = [];
    let offset = 0;
    for (const { name, data, store = false } of files) {
        const nameBytes = Buffer.from(name);
        const packed = store ? Buffer.from(data) : deflateRawSync(data);
        const crc = crc32(data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(store ? 0 : 8, 8);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(packed.length, 18);
        local.writeUInt32LE(data.length, 22);
        local.writeUInt16LE(nameBytes.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0);
        central.writeUInt16LE(20, 4);
        central.writeUInt16LE(20, 6);
        central.writeUInt16LE(store ? 0 : 8, 10);
        central.writeUInt32LE(crc, 16);
        central.writeUInt32LE(packed.length, 20);
        central.writeUInt32LE(data.length, 24);
        central.writeUInt16LE(nameBytes.length, 28);
        central.writeUInt32LE(offset, 42);
        locals.push(local, nameBytes, packed);
        centrals.push(central, nameBytes);
        offset += local.length + nameBytes.length + packed.length;
    }
    const directory = Buffer.concat(centrals);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return new Uint8Array(Buffer.concat([...locals, directory, end]));
}

/**
 * A made-up mono AIFF instrument sample, laid out as the pokeemerald .aif files are: COMM, MARK and
 * INST (a sustain loop between two markers), then SSND.
 * @param {{bits?: 8 | 16, rate?: number, frames: number[], loop?: {start: number, end: number} | null}} options
 */
export function makeAif({ bits = 8, rate = 13379, frames, loop = null }) {
    const chunk = (id, body) => {
        const head = Buffer.alloc(8);
        head.write(id, 0, 'latin1');
        head.writeUInt32BE(body.length, 4);
        return Buffer.concat([head, body, body.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
    };
    const comm = Buffer.alloc(18);
    comm.writeUInt16BE(1, 0);
    comm.writeUInt32BE(frames.length, 2);
    comm.writeUInt16BE(bits, 6);
    const exponent = Math.floor(Math.log2(rate));
    comm.writeUInt16BE(16383 + exponent, 8);
    comm.writeUInt32BE((rate * 2 ** (31 - exponent)) >>> 0, 10);
    const parts = [chunk('COMM', comm)];
    if (loop) {
        const marker = (id, position, name) => {
            const label = Buffer.from(name, 'latin1');
            const padded = Buffer.concat([Buffer.from([label.length]), label, label.length % 2 ? Buffer.alloc(0) : Buffer.alloc(1)]);
            const head = Buffer.alloc(6);
            head.writeUInt16BE(id, 0);
            head.writeUInt32BE(position, 2);
            return Buffer.concat([head, padded]);
        };
        const count = Buffer.alloc(2);
        count.writeUInt16BE(2, 0);
        parts.push(chunk('MARK', Buffer.concat([count, marker(1, loop.start, 'START'), marker(2, loop.end, 'END')])));
        const inst = Buffer.alloc(20);
        inst[0] = 60;
        inst.writeUInt16BE(1, 8);
        inst.writeUInt16BE(1, 10);
        inst.writeUInt16BE(2, 12);
        parts.push(chunk('INST', inst));
    }
    const pcm = bits === 8 ? Buffer.from(frames.map((v) => v & 0xff))
        : Buffer.concat(frames.map((v) => { const b = Buffer.alloc(2); b.writeInt16BE(v, 0); return b; }));
    parts.push(chunk('SSND', Buffer.concat([Buffer.alloc(8), pcm])));
    const body = Buffer.concat([Buffer.from('AIFF', 'latin1'), ...parts]);
    const form = Buffer.alloc(8);
    form.write('FORM', 0, 'latin1');
    form.writeUInt32BE(body.length, 4);
    return new Uint8Array(Buffer.concat([form, body]));
}
