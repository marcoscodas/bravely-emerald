// Unit tests for the ROM check and the pack extraction. Run: node --test web/tests/
// Original code for the web build (MIT).

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkEmeraldHeader, sha1Hex } from '../src/rom_check.js';
import { extractAssets, validateTable } from '../src/asset_pack.js';
import { BLOBS, makeRom, makeTable, sha1 } from './synthetic_rom.mjs';

test('accepts an Emerald header of any language', () => {
    assert.deepEqual(checkEmeraldHeader(makeRom()), { ok: true, code: 'BPEE' });
    assert.deepEqual(checkEmeraldHeader(makeRom({ code: 'BPES' })), { ok: true, code: 'BPES' });
});

test('rejects wrong size, title, game code and checksum', () => {
    assert.match(checkEmeraldHeader(new Uint8Array(1024)).reason, /size 1024/);
    assert.match(checkEmeraldHeader(makeRom({ title: 'POKEMON RUBY' })).reason, /title 'POKEMON RUBY'/);
    assert.match(checkEmeraldHeader(makeRom({ code: 'AXVE' })).reason, /game code 'AXVE'/);
    assert.match(checkEmeraldHeader(makeRom({ breakChecksum: true })).reason, /checksum/);
});

test('sha1Hex matches node:crypto', async () => {
    const rom = makeRom();
    assert.equal(await sha1Hex(rom), sha1(rom));
});

test('extracts every asset and reports progress', async () => {
    const rom = makeRom();
    const table = makeTable(rom);
    const seen = [];
    const assets = await extractAssets(rom, table, (done, total) => seen.push(`${done}/${total}`));
    assert.equal(assets.size, Object.keys(BLOBS).length);
    for (const [path, [, bytes]] of Object.entries(BLOBS)) {
        assert.deepEqual(assets.get(path), bytes);
    }
    assert.deepEqual(seen, ['1/3', '2/3', '3/3']);
});

test('fails when the ROM bytes differ from the table', async () => {
    const rom = makeRom();
    const table = makeTable(rom);
    rom[0x100000] ^= 0xff;
    await assert.rejects(extractAssets(rom, table), /1 game files do not match this ROM, e.g.: graphics\/test\/a.4bpp/);
});

test('validateTable rejects malformed tables', () => {
    const table = makeTable(makeRom());
    assert.equal(validateTable(table), null);
    assert.match(validateTable({ ...table, format: 2 }), /format 2/);
    assert.match(validateTable({ format: 1 }), /no rom_sha1/);
    const outOfRange = { ...table, assets: [{ path: 'x', offset: 16 * 1024 * 1024, length: 1, sha1: 'a' }] };
    assert.match(validateTable(outOfRange), /bad offset table entry/);
});
