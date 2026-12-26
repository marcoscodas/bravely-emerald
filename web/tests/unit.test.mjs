// Unit tests for the ROM check, the pack extraction, the controls, saved games, quick save and the
// downloaded instruments. Run: node --test web/tests/
// Original code for the web build (MIT).

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { checkEmeraldHeader, sha1Hex } from '../src/rom_check.js';
import { extractAssets, validateTable } from '../src/asset_pack.js';
import {
    currentSpeed, DEFAULT_BINDINGS, DEFAULT_SPEEDS, fastHeld, keyLabel, loadBindings, loadSpeeds, maskFromKeys,
    maskFromPad, padLabel, rebind, saveBindings, saveSpeeds,
} from '../src/input.js';
import { controlsVisible, DEFAULT_LAYOUT, dpadMask, followCentre, isMobile, loadLayout, saveLayout } from '../src/touch.js';
import { loadRenderScale, renderScaleLabel, saveRenderScale } from '../src/render_scale.js';
import { isZip, romFromZip } from '../src/rom_zip.js';
import { canvasRendering } from '../src/canvas_scaling.js';
import { checkSaveFile, listSaves, SAVE_SIZE, saveSlots } from '../src/saves.js';
import {
    hotkeyAction, parseSlotFile, quickSaveEnabled, setQuickSaveEnabled, slotFile, StateBridge,
} from '../src/quick_state.js';
import { quickKeys } from '../src/settings.js';
import { fetchFollowerTexts, FOLLOWER_TEXT_SOURCE, followerLanguage, installFollowerTexts } from '../src/follower_texts.js';
import { ENGINE_STATS, perfLine, textureBytes } from '../src/perf_log.js';
import { AudioRing, FRAME_SAMPLES, MAX_FRAMES, TARGET_FRAMES } from '../src/audio_ring.js';
import { barNotes, fastMusicPlays, midiToHz } from '../src/fast_music.js';
import { aifToSample, applySamples, gitBlobId, hasAll, offeredSamples } from '../src/music.js';
import { BLOBS, makeAif, makeRom, makeTable, makeZip, sha1 } from './synthetic_rom.mjs';
import { FAST_TAPS, PlayButton, QUICK_TAP_MS } from '../src/play_button.js';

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

test('D-pad centre: stays while the finger is on the leash, then follows it', () => {
    const home = { x: 100, y: 100 };
    assert.equal(followCentre(home, 120, 100, 30), home);
    assert.deepEqual(followCentre(home, 200, 100, 30), { x: 170, y: 100 });
    const moved = followCentre(home, 100 + 30, 100 + 40, 30);
    assert.ok(Math.abs(Math.hypot(130 - moved.x, 140 - moved.y) - 30) < 1e-9);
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

const keyEvent = (code, { shift = false, alt = false, meta = false, ctrl = false } = {}) => ({
    code, shiftKey: shift, altKey: alt, metaKey: meta, ctrlKey: ctrl,
});

test('Shift+1..3 loads and Shift+Option+1..3 saves; nothing else is a quick-save key', () => {
    assert.deepEqual(hotkeyAction(keyEvent('Digit1', { shift: true })), { kind: 'load', slot: 1 });
    assert.deepEqual(hotkeyAction(keyEvent('Digit3', { shift: true, alt: true })), { kind: 'save', slot: 3 });
    assert.equal(hotkeyAction(keyEvent('Digit1')), null);
    assert.equal(hotkeyAction(keyEvent('Digit4', { shift: true })), null);
    assert.equal(hotkeyAction(keyEvent('KeyA', { shift: true })), null);
    assert.equal(hotkeyAction(keyEvent('Digit2', { shift: true, meta: true })), null);
    assert.equal(hotkeyAction(keyEvent('Digit2', { shift: true, ctrl: true })), null);
    assert.deepEqual(quickKeys(true), { save: '\u21e7\u2325', load: '\u21e7' });
    assert.deepEqual(quickKeys(false), { save: 'Shift+Alt+', load: 'Shift+' });
});

test('Quick Save is off until turned on', () => {
    const data = new Map();
    const storage = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v) };
    assert.equal(quickSaveEnabled(storage), false);
    setQuickSaveEnabled(true, storage);
    assert.equal(quickSaveEnabled(storage), true);
    setQuickSaveEnabled(false, storage);
    assert.equal(quickSaveEnabled(storage), false);
});

test('a downloaded quick save reads back as the same slot, and other files are refused', async () => {
    const record = { slot: 1, buildId: 'abc', stack: 4096, savedAt: 1700000000000, size: 64, data: new Blob([new Uint8Array([1, 2, 3])]) };
    const back = await parseSlotFile(slotFile(record), 2);
    assert.equal(back.slot, 2);
    assert.equal(back.buildId, 'abc');
    assert.equal(back.stack, 4096);
    assert.equal(back.savedAt, 1700000000000);
    assert.equal(back.size, 64);
    assert.deepEqual([...new Uint8Array(await back.data.arrayBuffer())], [1, 2, 3]);
    await assert.rejects(parseSlotFile(new Blob([new Uint8Array(SAVE_SIZE)]), 1), /not a Bravely Emerald quick save/);
});

function fakeEngine({ top = 16, heap = 32, grow = true } = {}) {
    const engine = {
        HEAPU8: new Uint8Array(heap),
        top,
        released: 0,
        rebuilt: 0,
        _WebState_HeapTop: () => engine.top,
        _WebState_Reserve: (bytes) => {
            if (engine.HEAPU8.length >= bytes) return 1;
            if (!grow) return 0;
            const bigger = new Uint8Array(bytes);
            bigger.set(engine.HEAPU8);
            engine.HEAPU8 = bigger;
            return 1;
        },
        _WebState_BeforeRestore: () => engine.released++,
        _WebState_AfterRestore: () => engine.rebuilt++,
    };
    return engine;
}

test('the bridge copies memory up to the heap top and puts it back only at the same stack depth', async () => {
    const engine = fakeEngine();
    engine.HEAPU8.set([1, 2, 3, 4], 0);
    const bridge = new StateBridge();
    bridge.attach(engine);
    const taken = bridge.capture();
    bridge.service(500);
    const { memory, stack } = await taken;
    assert.equal(memory.length, 16);
    assert.equal(stack, 500);

    engine.HEAPU8.fill(9);
    engine.top = 24;
    let done = false;
    const restored = bridge.restore(memory, stack).then(() => {
        done = true;
    });
    bridge.service(600);   // a deeper or shallower caller: not here
    await Promise.resolve();
    assert.equal(done, false);
    assert.equal(engine.released, 0);
    bridge.service(500);
    await restored;
    assert.deepEqual([...engine.HEAPU8.slice(0, 4)], [1, 2, 3, 4]);
    assert.deepEqual([...engine.HEAPU8.slice(16, 24)], new Array(8).fill(0));   // freed again
    assert.equal(engine.HEAPU8[30], 9);   // past the old top: untouched
    assert.equal([engine.released, engine.rebuilt].join(), '1,1');
    assert.equal(bridge.busy, false);
});

test('the bridge grows memory for a larger copy and refuses a second job at once', async () => {
    const engine = fakeEngine({ heap: 8, top: 8 });
    const bridge = new StateBridge();
    await assert.rejects(bridge.capture(), /not started/);
    bridge.attach(engine);
    const big = new Uint8Array(20).fill(7);
    const restored = bridge.restore(big, 1);
    await assert.rejects(bridge.capture(), /Another quick save/);
    bridge.service(1);
    await restored;
    assert.equal(engine.HEAPU8.length, 20);
    assert.equal(engine.HEAPU8[19], 7);

    const stuck = fakeEngine({ heap: 8, top: 8, grow: false });
    const bridge2 = new StateBridge();
    bridge2.attach(stuck);
    const refused = bridge2.restore(big, 1);
    bridge2.service(1);
    await assert.rejects(refused, /not enough memory/);
});

function flashWithSignature() {
    const flash = new Uint8Array(SAVE_SIZE);
    flash.set([0x25, 0x20, 0x01, 0x08], 3 * 0x1000 + 0xff8);
    return flash;
}

test('a save file is 128 KB with a signed sector; a clock block after it is dropped', () => {
    assert.equal(checkSaveFile(flashWithSignature()).length, SAVE_SIZE);
    const withClock = new Uint8Array(SAVE_SIZE + 16);
    withClock.set(flashWithSignature());
    assert.equal(checkSaveFile(withClock).length, SAVE_SIZE);
    assert.throws(() => checkSaveFile(new Uint8Array(1024)), /128 KB/);
    assert.throws(() => checkSaveFile(new Uint8Array(SAVE_SIZE)), /no Pokémon save/);
});

test('the HD-2D build has three save slots and the 2D build one, each with its date', () => {
    const files = new Map([['/userdata/saves/pokeemerald_2.sav', { mtime: new Date(1700000000000), size: SAVE_SIZE }]]);
    const fs = (hd) => ({
        analyzePath: (path) => ({ exists: hd && path === '/app0' }),
        stat: (path) => {
            if (!files.has(path)) throw new Error('ENOENT');
            return files.get(path);
        },
    });
    assert.deepEqual(saveSlots(fs(true)).map((s) => s.path), [
        '/userdata/saves/pokeemerald.sav', '/userdata/saves/pokeemerald_2.sav', '/userdata/saves/pokeemerald_3.sav',
    ]);
    assert.deepEqual(saveSlots(fs(false)).map((s) => s.label), ['Save File']);
    assert.deepEqual(listSaves(fs(true)).map((s) => s.savedAt), [null, 1700000000000, null]);
});

test('converts an AIFF sample as aif2pcm does: header, loop and 8-bit PCM', () => {
    const sample = aifToSample(makeAif({ frames: [1, 2, 3, 4, 5, 6, 7, 8], loop: { start: 2, end: 6 } }));
    const view = new DataView(sample.buffer);
    assert.equal(view.getUint32(0, true), 0x40000000);
    assert.equal(view.getUint32(4, true), 13379 * 1024);
    assert.equal(view.getUint32(8, true), 2);
    assert.equal(view.getUint32(12, true), 5); // the loop's end, less one
    assert.deepEqual([...sample.subarray(16)], [1, 2, 3, 4, 5, 6, 7, 8]);

    const plain = aifToSample(makeAif({ bits: 16, rate: 42048, frames: [0x1234, -2, 0x7f00] }));
    const plainView = new DataView(plain.buffer);
    assert.equal(plainView.getUint32(0, true), 0);
    assert.equal(plainView.getUint32(4, true), 42048 * 1024);
    assert.equal(plainView.getUint32(12, true), 2);
    assert.deepEqual([...plain.subarray(16)], [0x12, 0xff, 0x7f]); // the high byte of each
    assert.throws(() => aifToSample(new Uint8Array(32)), /not an AIFF/);
});

test('points every instrument that plays a sample at the downloaded one', () => {
    const heap = new Uint8Array(0x400);
    let next = 0x300;
    const engine = { HEAPU8: heap, _malloc: (size) => { const at = next; next += size; return at; } };
    const samples = [
        { name: 'a', blob: 'aa', size: 10, at: 0x40, pointers: [0x100, 0x10c] },
        { name: 'b', blob: 'bb', size: 10, at: 0x80, pointers: [0x118] },
    ];
    const stored = new Map([['aa', new Uint8Array([9, 8, 7])]]);
    assert.equal(applySamples(engine, samples, stored), 1);
    const view = new DataView(heap.buffer);
    assert.equal(view.getUint32(0x100, true), 0x300);
    assert.equal(view.getUint32(0x10c, true), 0x300);
    assert.equal(view.getUint32(0x118, true), 0); // not downloaded: keeps the ROM's
    assert.deepEqual([...heap.subarray(0x300, 0x303)], [9, 8, 7]);
    assert.equal(hasAll(samples, stored), false);
    assert.equal(hasAll(samples, new Map([['aa', 1], ['bb', 1]])), true);
    assert.deepEqual(offeredSamples({}), []);
});

test('checks a download by its git blob id, as the asset manifest lists it', async () => {
    // git hash-object of the five bytes "hello" (no newline).
    assert.equal(await gitBlobId(new TextEncoder().encode('hello')), 'b6fc4c620b67d95f953a5c1c1230aaab5db5a1b0');
});

test('Fast Forward music: each bar keeps to its chord, loops, and brings the lead in later', () => {
    assert.equal(midiToHz(69), 440);
    for (let bar = 0; bar < 16; bar++) {
        const notes = barNotes(bar);
        const pad = new Set(notes.filter((n) => n.voice === 'pad').map((n) => n.midi % 12));
        assert.equal(pad.size, 4);
        const arp = notes.filter((n) => n.voice === 'arp');
        assert.equal(arp.length, 8);
        for (const note of arp) assert.ok(pad.has(note.midi % 12), `bar ${bar}: ${note.midi} is in the chord`);
        for (const note of notes) assert.ok(note.beat >= 0 && note.beat + note.beats <= 4, 'inside the bar');
        assert.deepEqual(notes.map((n) => n.beat), [...notes.map((n) => n.beat)].sort((a, b) => a - b));
    }
    assert.equal(barNotes(0).filter((n) => n.voice === 'lead').length, 0);
    assert.ok(barNotes(4).some((n) => n.voice === 'lead'));
    assert.deepEqual(barNotes(5).filter((n) => n.voice !== 'arp'), barNotes(9).filter((n) => n.voice !== 'arp'));
});

test('3D Resolution: 75% by default, keeps a choice, ignores anything else and the old Screen default', () => {
    const store = new Map();
    const storage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) };
    storage.setItem('bravely-emerald.render-scale.v1', '100');
    assert.equal(loadRenderScale(storage), 75);
    saveRenderScale(50, storage);
    assert.equal(loadRenderScale(storage), 50);
    saveRenderScale(100, storage);
    assert.equal(loadRenderScale(storage), 100);
    storage.setItem('bravely-emerald.render-scale.v2', '33');
    assert.equal(loadRenderScale(storage), 75);
    assert.equal(renderScaleLabel(100), 'Screen');
    assert.equal(renderScaleLabel(75), '75%');
});

function audioFrame(value) {
    return new Float32Array(FRAME_SAMPLES * 2).fill(value);
}

test('game audio: silence until the cushion is full, then the frames in order', () => {
    const ring = new AudioRing();
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    for (let i = 1; i < TARGET_FRAMES; i++) {
        ring.push(audioFrame(i / 10));
    }
    ring.render(left, right);
    assert.equal(left[0], 0);
    assert.equal(ring.fill, (TARGET_FRAMES - 1) * FRAME_SAMPLES);
    ring.push(audioFrame(TARGET_FRAMES / 10));
    ring.render(left, right);
    assert.ok(Math.abs(left[0] - 0.1) < 1e-6 && Math.abs(right[127] - 0.1) < 1e-6);
    assert.equal(ring.fill, TARGET_FRAMES * FRAME_SAMPLES - 128);
});

test('game audio: running dry waits for a new cushion, a full ring drops frames, clear empties it', () => {
    const ring = new AudioRing();
    const left = new Float32Array(FRAME_SAMPLES);
    const right = new Float32Array(FRAME_SAMPLES);
    for (let i = 0; i < TARGET_FRAMES; i++) {
        ring.push(audioFrame(0.5));
    }
    for (let i = 0; i <= TARGET_FRAMES; i++) {
        ring.render(left, right);
    }
    assert.equal(ring.underruns, 1);
    assert.equal(left[FRAME_SAMPLES - 1], 0);
    ring.push(audioFrame(0.5));
    ring.render(left, right);
    assert.equal(left[0], 0, 'one frame is not a cushion');

    for (let i = 0; i < MAX_FRAMES + 3; i++) {
        ring.push(audioFrame(0.5));
    }
    assert.ok(ring.fill <= MAX_FRAMES * FRAME_SAMPLES);
    assert.equal(ring.push(audioFrame(0.5)), false);
    ring.clear();
    assert.equal(ring.fill, 0);
    ring.render(left, right);
    assert.equal(left[0], 0);
});

test('game audio: resamples 48 kHz to a 44.1 kHz output without gaps', () => {
    const ring = new AudioRing(44100);
    for (let i = 0; i < TARGET_FRAMES + 2; i++) {
        const frame = new Float32Array(FRAME_SAMPLES * 2);
        for (let j = 0; j < FRAME_SAMPLES; j++) {
            frame[j * 2] = frame[j * 2 + 1] = (i * FRAME_SAMPLES + j) / 1e4;
        }
        ring.push(frame);
    }
    const left = new Float32Array(441);
    const right = new Float32Array(441);
    ring.render(left, right);
    // A ramp stays a ramp: each output sample advances 48000/44100 source samples.
    const step = 48000 / 44100 / 1e4;
    for (let i = 1; i < left.length; i++) {
        assert.ok(Math.abs(left[i] - left[i - 1] - step) < 1e-6, `sample ${i}`);
    }
    assert.equal(ring.underruns, 0);
});

test('Performance Log: a line works out rates and averages from two readings a second apart', () => {
    const reading = (frames, pictures, runMs, drawMs) => Object.fromEntries(ENGINE_STATS.map((key) => [key, ({
        gameFrames: frames, pictures, runMs, logicMs: frames * 2, mixMs: frames, drawMs, worstRunMs: 9,
        worstDrawMs: 31, audioFrames: frames, voxel: 1, lock30: 0, sceneW: 546, sceneH: 310,
    })[key]]));
    const page = {
        refreshes: 60, worstGapMs: 34.2, slowRefreshes: 2, longTasks: 1, longTaskMs: 68,
        audio: { underruns: 1, dropped: 0, fill: [2400, 4800] }, speed: 1, paused: '', heapMB: 40.4, wasmMB: 512,
        hidden: false, battery: '80%',
    };
    const line = perfLine(7, reading(600, 590, 2400, 5000), reading(660, 640, 2700, 5600), page);
    assert.equal(line, '  7s | screen 60Hz worst 34ms slow 2 | game 60/s pics 50/s'
        + ' | run 5.0ms (max 9.0) logic 2.0 mix 1.0 draw 12.0ms (max 31.0) | busy 90%'
        + ' | 3D on scene 546x310 | snd 60/s | long 1/68ms | audio under +1 drop +0 buf 50-100ms | x1'
        + ' | js 40MB | wasm 512MB | batt 80%');
    assert.match(perfLine(1, null, null, { ...page, audio: null, paused: 'sheet' }), /audio sdl \| x1 paused\(sheet\)/);
});

test('game audio: at 1.5x it reads the frames 1.5 times as fast, and back at 1x at their own pace', () => {
    const ring = new AudioRing();
    for (let i = 0; i < MAX_FRAMES; i++) {
        ring.push(audioFrame(0.25));
    }
    const left = new Float32Array(FRAME_SAMPLES);
    const right = new Float32Array(FRAME_SAMPLES);
    ring.setSpeed(1.5);
    const before = ring.fill;
    ring.render(left, right);
    assert.equal(before - ring.fill, FRAME_SAMPLES * 1.5);
    ring.setSpeed(1);
    ring.render(left, right);
    assert.equal(before - ring.fill, FRAME_SAMPLES * 2.5);
    assert.equal(ring.underruns, 0);
});

test('Fast Forward music: only above 1.5x, where the game sound stops', () => {
    assert.deepEqual([0.5, 1, 1.5, 2, 3, 8].map(fastMusicPlays), [false, false, false, true, true, true]);
});

test('game audio: paused, it plays silence, keeps its cushion and counts no underrun', () => {
    const ring = new AudioRing();
    for (let i = 0; i < TARGET_FRAMES; i++) {
        ring.push(audioFrame(0.5));
    }
    const left = new Float32Array(FRAME_SAMPLES);
    const right = new Float32Array(FRAME_SAMPLES);
    ring.render(left, right);
    ring.setPaused(true);
    const kept = ring.fill;
    for (let i = 0; i < 2 * TARGET_FRAMES; i++) {
        ring.render(left, right);
    }
    assert.equal(left[0], 0);
    assert.equal(ring.fill, kept);
    assert.equal(ring.underruns, 0);
    ring.setPaused(false);
    ring.render(left, right);
    assert.equal(left[0], 0.5, 'plays on from the cushion it kept');
});

test('Performance Log: texture upload sizes, and the WebGL column', () => {
    assert.equal(textureBytes('texImage2D', [0, 0, 0, 512, 256, 0, 0, 0, null]), 512 * 256 * 4);
    assert.equal(textureBytes('texSubImage2D', [0, 0, 8, 8, 64, 32, 0, 0, null]), 64 * 32 * 4);
    assert.equal(textureBytes('texImage2D', [0, 0, 0, 0, 0, { width: 10, height: 20 }]), 800);
    const page = {
        refreshes: 60, worstGapMs: 17, slowRefreshes: 0, longTasks: 0, longTaskMs: 0, audio: null, speed: 1, paused: '',
        gl: { draws: 900, textures: 12, textureKB: 2048.4, shaders: 3, shaderMs: 141.6, bufferKB: 96, syncs: 2, syncMs: 1 },
    };
    assert.match(perfLine(1, null, null, page),
        /\| gl draws 900 tex 12\/2048KB shaders 3\/142ms buf 96KB sync 2\/1ms \| long 0\/0ms/);
});

test('follower lines: the ROM picks the language, a download is kept only with its blob id', async () => {
    assert.equal(followerLanguage('BPES'), 'es');
    assert.equal(followerLanguage('BPEE'), 'en');
    const bytes = new TextEncoder().encode('not the real file');
    const urls = [];
    const fetcher = async (url) => {
        urls.push(url);
        return { ok: true, arrayBuffer: async () => bytes.buffer };
    };
    assert.equal(await fetchFollowerTexts('es', fetcher), null, 'wrong bytes are refused');
    assert.deepEqual(urls, [`${FOLLOWER_TEXT_SOURCE}es.bin`]);
    assert.equal(await fetchFollowerTexts('de', fetcher), null, 'no language without a known file');
    assert.equal(await fetchFollowerTexts('es', async () => { throw new Error('offline'); }), null);
    const written = [];
    installFollowerTexts({ mkdirTree: (dir) => written.push(dir), writeFile: (path) => written.push(path) }, 'es', bytes);
    assert.deepEqual(written, ['/app0/followers/text', '/app0/followers/text/es.bin']);
});

test('Play/Pause: a tap pauses or resumes; five quick taps latch Fast Forward until the next tap', () => {
    const button = new PlayButton();
    assert.deepEqual(button.tap(0), { paused: true, fast: false });
    assert.deepEqual(button.tap(5000), { paused: false, fast: false });
    assert.equal(button.look.label, 'Pause');
    // Slow taps never latch Fast Forward.
    for (let i = 1; i <= 6; i++) button.tap(5000 + i * (QUICK_TAP_MS + 1));
    assert.equal(button.fast, false);
    let state;
    for (let i = 0; i < FAST_TAPS; i++) state = button.tap(20000 + i * 200);
    assert.deepEqual(state, { paused: false, fast: true });
    assert.equal(button.look.icon, 'fast');
    // The next tap goes back to normal speed with the game running; the one after pauses.
    assert.deepEqual(button.tap(20000 + FAST_TAPS * 200), { paused: false, fast: false });
    assert.deepEqual(button.tap(40000), { paused: true, fast: false });
    assert.equal(button.look.label, 'Play');
});

test('a saved layout with the D-pad at its old default place gets the new place; a moved one stays', () => {
    const store = (layout) => ({ getItem: () => JSON.stringify(layout) });
    const old = { portrait: { DPAD: { x: 0.23, y: 0.76 } }, landscape: { DPAD: { x: 0.1, y: 0.65 } } };
    const moved = { portrait: { DPAD: { x: 0.3, y: 0.7 } }, landscape: { DPAD: { x: 0.1, y: 0.65 } } };
    assert.deepEqual(loadLayout(store(old)).portrait.DPAD, DEFAULT_LAYOUT.portrait.DPAD);
    assert.deepEqual(loadLayout(store(old)).landscape.DPAD, DEFAULT_LAYOUT.landscape.DPAD);
    assert.deepEqual(loadLayout(store(moved)).portrait.DPAD, { x: 0.3, y: 0.7 });
});

test('screen wake lock: held in full screen, let go after five minutes without input', async () => {
    const { ScreenAwake, AWAKE_IDLE_MS } = await import('../src/screen_awake.js');
    let clock = 0;
    const events = new EventTarget();
    const doc = Object.assign(events, { fullscreenElement: null, visibilityState: 'visible' });
    const held = [];
    const nav = { wakeLock: { request: async () => {
        const lock = { released: false, release: async () => { lock.released = true; } };
        held.push(lock);
        return lock;
    } } };
    const awake = new ScreenAwake({ nav, doc, now: () => clock });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    awake.poke();
    await settle();
    assert.equal(held.length, 0, 'not in full screen: no lock');
    doc.fullscreenElement = {};
    awake.poke();
    await settle();
    assert.equal(held.length, 1);
    assert.equal(held[0].released, false);
    clock += AWAKE_IDLE_MS + 1;
    awake.update();
    await settle();
    assert.equal(held[0].released, true, 'idle for five minutes: let go');
    awake.poke();
    await settle();
    assert.equal(held.length, 2, 'input again: held again');
    doc.fullscreenElement = null;
    awake.update();
    await settle();
    assert.equal(held[1].released, true, 'left full screen: let go');
    clearTimeout(awake.timer);
});

test('the canvas is pixelated only at a whole scale', () => {
    assert.equal(canvasRendering(727, 727, 1), 'pixelated');
    assert.equal(canvasRendering(960, 960, 2), 'pixelated');
    assert.equal(canvasRendering(1280, 640, 1), 'pixelated');
    assert.equal(canvasRendering(727, 727, 2.625), 'auto', 'phone: rows of 2 and 3 screen pixels');
    assert.equal(canvasRendering(1280, 960, 1), 'auto');
    assert.equal(canvasRendering(480, 960, 1), 'auto', 'shrunk: smooth');
    assert.equal(canvasRendering(0, 960, 1), 'pixelated', 'not laid out yet');
});

test('a battle ending flashes white, then fades once the overworld is back', async () => {
    const { nextFade } = await import('../src/battle_fade.js');
    const { SCENE } = await import('../src/scene.js');
    const run = (scenes) => {
        let state = { inBattle: false, held: false };
        return scenes.map((scene) => {
            const out = nextFade(state, scene);
            state = out.state;
            return out.action;
        });
    };
    // The battle's own party menu does not end it; the transition scene holds the white.
    assert.deepEqual(run([SCENE.WORLD, SCENE.BATTLE, SCENE.MENU, SCENE.BATTLE, SCENE.OTHER, SCENE.WORLD]),
        ['', '', '', '', 'flash', 'fade']);
    // Straight back to the overworld: flash and fade at once.
    assert.deepEqual(run([SCENE.BATTLE, SCENE.DIALOG]), ['', 'flash-fade']);
    // No battle, no flash.
    assert.deepEqual(run([SCENE.WORLD, SCENE.MENU, SCENE.WORLD, SCENE.OTHER, SCENE.WORLD]), ['', '', '', '', '']);
});
