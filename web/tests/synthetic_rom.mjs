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
