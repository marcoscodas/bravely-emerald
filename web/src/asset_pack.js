// Builds the game-file pack from the player's ROM with an offset table: each asset is cut out of
// the ROM by offset and length and checked against its SHA-1. The table holds numbers only (it is
// made with the engine by tools/web/hollow.py); no game data is part of the site.
// Runs on the page's main thread. Original code for the web build (MIT).

import { ROM_SIZE, sha1Hex } from './rom_check.js';

export const TABLE_FORMAT = 1;

/**
 * Checks the shape of a parsed offset table.
 * @param {unknown} table
 * @returns {string | null} what is wrong, or null when the table is usable
 */
export function validateTable(table) {
    if (table === null || typeof table !== 'object') {
        return 'the offset table is not an object';
    }
    if (table.format !== TABLE_FORMAT) {
        return `unsupported offset table format ${table.format}`;
    }
    if (typeof table.rom_sha1 !== 'string' || !Array.isArray(table.assets)) {
        return 'the offset table has no rom_sha1 or assets';
    }
    for (const asset of table.assets) {
        const inRange = Number.isInteger(asset.offset) && Number.isInteger(asset.length)
            && asset.offset >= 0 && asset.length > 0 && asset.offset + asset.length <= ROM_SIZE;
        if (typeof asset.path !== 'string' || typeof asset.sha1 !== 'string' || !inRange) {
            return `bad offset table entry: ${JSON.stringify(asset)}`;
        }
    }
    return null;
}

/**
 * Cuts every asset of the table out of the ROM and checks it.
 * @param {Uint8Array} rom the whole ROM, already checked with checkEmeraldHeader and its SHA-1
 * @param {{assets: {path: string, offset: number, length: number, sha1: string}[]}} table
 * @param {(done: number, total: number) => void} [onProgress]
 * @returns {Promise<Map<string, Uint8Array>>} path -> bytes (copies, so the ROM can be dropped)
 * @throws {Error} listing the first assets whose bytes do not match
 */
export async function extractAssets(rom, table, onProgress = () => {}) {
    const assets = new Map();
    const bad = [];
    const total = table.assets.length;
    for (let i = 0; i < total; i++) {
        const { path, offset, length, sha1 } = table.assets[i];
        const bytes = rom.slice(offset, offset + length);
        if ((await sha1Hex(bytes)) === sha1) {
            assets.set(path, bytes);
        } else {
            bad.push(path);
        }
        onProgress(i + 1, total);
    }
    if (bad.length > 0) {
        const shown = bad.slice(0, 5).join(', ');
        throw new Error(`${bad.length} game files do not match this ROM, e.g.: ${shown}`);
    }
    return assets;
}
