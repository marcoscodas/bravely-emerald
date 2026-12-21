// Builds a synthetic 16 MB file with a valid-looking Emerald header and some made-up blobs, for the
// tests. It holds no game data. Original code for the web build (MIT).

import { createHash } from 'node:crypto';

export const ROM_SIZE = 16 * 1024 * 1024;

/** Made-up blobs placed in the synthetic ROM: path -> [offset, bytes]. */
export const BLOBS = {
    'graphics/test/a.4bpp': [0x100000, Uint8Array.from({ length: 64 }, (_, i) => i + 1)],
    'graphics/test/a.gbapal': [0x200000, Uint8Array.from({ length: 32 }, (_, i) => 255 - i)],
    'data/test/layout.bin': [0x300004, Uint8Array.from({ length: 128 }, (_, i) => (i * 7) & 0xff)],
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

/** The offset table tools/web/gen_offset_table.py would write for makeRom(). */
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
