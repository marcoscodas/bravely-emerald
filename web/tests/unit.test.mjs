// Unit tests for the ROM check and the pack extraction. Run: node --test web/tests/
// Original code for the web build (MIT).

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkEmeraldHeader, sha1Hex } from '../src/rom_check.js';
import { extractAssets, validateTable } from '../src/asset_pack.js';
import {
    currentSpeed, DEFAULT_BINDINGS, DEFAULT_SPEEDS, fastHeld, keyLabel, loadBindings, loadSpeeds, maskFromKeys,
    maskFromPad, padLabel, rebind, saveBindings, saveSpeeds,
} from '../src/input.js';
import { controlsVisible, DEFAULT_LAYOUT, dpadMask, isMobile, loadLayout, saveLayout } from '../src/touch.js';
import { isZip, romFromZip } from '../src/rom_zip.js';
import { BLOBS, makeRom, makeTable, makeZip, sha1 } from './synthetic_rom.mjs';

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
    await assert.rejects(extractAssets(rom, table), /1 game files do not match this ROM, e.g.: mem:1000/);
});

test('validateTable rejects malformed tables', () => {
    const table = makeTable(makeRom());
    assert.equal(validateTable(table), null);
    assert.match(validateTable({ ...table, format: 2 }), /format 2/);
    assert.match(validateTable({ format: 1 }), /no rom_sha1/);
    const outOfRange = { ...table, assets: [{ path: 'x', offset: 16 * 1024 * 1024, length: 1, sha1: 'a' }] };
    assert.match(validateTable(outOfRange), /bad offset table entry/);
});

test('maps held keys and controller state to the GBA KEYINPUT bits', () => {
    assert.equal(maskFromKeys(new Set(['KeyZ', 'Enter', 'ArrowUp']), DEFAULT_BINDINGS.keyboard), 1 | 8 | 64);
    assert.equal(maskFromKeys(new Set(['KeyQ']), DEFAULT_BINDINGS.keyboard), 0);
    const buttons = Array.from({ length: 17 }, (_, i) => ({ pressed: i === 1 || i === 4 }));
    assert.equal(maskFromPad({ buttons, axes: [0.9, -0.9] }, DEFAULT_BINDINGS.gamepad), 2 | 512 | 16 | 64);
});

test('rebinding swaps a key already in use, so no key drives two buttons', () => {
    const next = rebind(DEFAULT_BINDINGS.keyboard, 'A', 'KeyX');
    assert.equal(next.A, 'KeyX');
    assert.equal(next.B, 'KeyZ');
    assert.equal(new Set(Object.values(next)).size, Object.keys(next).length);
    assert.equal(rebind(DEFAULT_BINDINGS.keyboard, 'A', 'KeyK').B, 'KeyX');
});

test('keeps the mapping in storage and ignores what it cannot use', () => {
    const store = new Map();
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    assert.deepEqual(loadBindings(storage), DEFAULT_BINDINGS);
    saveBindings({ keyboard: { ...DEFAULT_BINDINGS.keyboard, A: 'KeyK', B: 'Escape' }, gamepad: { A: 'x' } }, storage);
    const loaded = loadBindings(storage);
    assert.equal(loaded.keyboard.A, 'KeyK');
    assert.equal(loaded.keyboard.B, 'KeyX');
    assert.equal(loaded.gamepad.A, 0);
    store.set('bravely-emerald.bindings.v1', '{not json');
    assert.deepEqual(loadBindings(storage), DEFAULT_BINDINGS);
});

test('names keys and controller buttons the way the hardware prints them', () => {
    assert.equal(keyLabel('KeyZ'), 'Z');
    assert.equal(keyLabel('ArrowLeft'), '←');
    assert.equal(padLabel(0, 'Xbox Wireless Controller (STANDARD GAMEPAD Vendor: 045e)'), 'A');
    assert.equal(padLabel(0, 'DualSense Wireless Controller (STANDARD GAMEPAD Vendor: 054c Product: 0ce6)'), 'Cross');
});

test('takes the ROM out of a zip, deflated or stored, skipping other files', async () => {
    const rom = makeRom();
    const notes = new TextEncoder().encode('readme');
    for (const store of [false, true]) {
        const zip = makeZip([{ name: 'readme.txt', data: notes }, { name: 'Emerald (USA).GBA', data: rom, store }]);
        assert.ok(isZip(zip));
        const found = await romFromZip(zip);
        assert.equal(found.name, 'Emerald (USA).GBA');
        assert.equal(sha1(found.rom), sha1(rom));
    }
    assert.ok(!isZip(rom));
    await assert.rejects(romFromZip(makeZip([{ name: 'readme.txt', data: notes }])), /no \.gba file/);
    await assert.rejects(romFromZip(new Uint8Array(64)), /damaged/);
});

function memoryStorage() {
    const items = new Map();
    return { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => items.set(k, String(v)) };
}

test('Fast Forward is bound like a button but never reaches the GBA mask', () => {
    const { keyboard, gamepad } = DEFAULT_BINDINGS;
    assert.equal(keyboard.FAST, 'Space');
    assert.equal(gamepad.FAST, 7);
    assert.equal(maskFromKeys(new Set(['Space']), keyboard), 0);
    assert.equal(fastHeld(new Set(['Space']), null, DEFAULT_BINDINGS), true);
    assert.equal(fastHeld(new Set(), null, DEFAULT_BINDINGS), false);
    const pad = { buttons: Array.from({ length: 17 }, (_, i) => ({ pressed: i === 7 })), axes: [0, 0] };
    assert.equal(maskFromPad(pad, gamepad), 0);
    assert.equal(fastHeld(new Set(), pad, DEFAULT_BINDINGS), true);
});

test('speeds: defaults, saved values, rejects values not offered, and Fast Forward wins while held', () => {
    const storage = memoryStorage();
    assert.deepEqual(loadSpeeds(storage), DEFAULT_SPEEDS);
    saveSpeeds({ game: 1.5, fast: 8 }, storage);
    assert.deepEqual(loadSpeeds(storage), { game: 1.5, fast: 8 });
    storage.setItem('bravely-emerald.speed.v1', JSON.stringify({ game: 99, fast: 'x' }));
    assert.deepEqual(loadSpeeds(storage), DEFAULT_SPEEDS);
    assert.equal(currentSpeed({ game: 1, fast: 3 }, false), 1);
    assert.equal(currentSpeed({ game: 1, fast: 3 }, true), 3);
    assert.equal(currentSpeed({ game: 3, fast: 2 }, true), 3);
});

test('D-pad: dead centre, wide arms, diagonals only between 35 and 55 degrees', () => {
    const [UP, DOWN, LEFT, RIGHT] = [64, 128, 32, 16];
    const at = (degrees, r = 50) => dpadMask(Math.cos(degrees * Math.PI / 180) * r, Math.sin(degrees * Math.PI / 180) * r, 74);
    assert.equal(dpadMask(3, -4, 74), 0);
    assert.equal(at(0), RIGHT);
    assert.equal(at(30), RIGHT);
    assert.equal(at(45), RIGHT | DOWN);
    assert.equal(at(60), DOWN);
    assert.equal(at(-90), UP);
    assert.equal(at(-135), UP | LEFT);
    assert.equal(at(180), LEFT);
    assert.equal(at(140), DOWN | LEFT);
});

test('touch layout: defaults, saved spots clamped to the screen, and on by default only on phones', () => {
    const storage = memoryStorage();
    assert.deepEqual(loadLayout(storage), JSON.parse(JSON.stringify(DEFAULT_LAYOUT)));
    const layout = loadLayout(storage);
    layout.portrait.A = { x: 1.7, y: -2 };
    layout.size = 9;
    saveLayout(layout, storage);
    const back = loadLayout(storage);
    assert.deepEqual(back.portrait.A, { x: 1, y: 0 });
    assert.equal(back.size, 1.5);
    assert.deepEqual(back.landscape.A, DEFAULT_LAYOUT.landscape.A);

    const iphone = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', maxTouchPoints: 5 };
    const ipad = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 5 };
    const mac = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', maxTouchPoints: 0 };
    const android = { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9)', maxTouchPoints: 5 };
    assert.equal(isMobile(iphone), true);
    assert.equal(isMobile(ipad), true);
    assert.equal(isMobile(android), true);
    assert.equal(isMobile(mac), false);
    assert.equal(controlsVisible({ visible: null }, android), true);
    assert.equal(controlsVisible({ visible: null }, mac), false);
    assert.equal(controlsVisible({ visible: false }, android), false);
});
