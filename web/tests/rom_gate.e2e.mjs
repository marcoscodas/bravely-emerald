// End-to-end test of the ROM gate: asked once, extracted, kept across reloads, forgettable.
// Uses a synthetic ROM and table (no game data). Original code for the web build (MIT).

import { expect, test } from '@playwright/test';

import { makeRom, makeTable, makeZip } from './synthetic_rom.mjs';

const rom = makeRom();
const table = makeTable(rom);
const romFile = { name: 'emerald.gba', mimeType: 'application/octet-stream', buffer: Buffer.from(rom) };

test.beforeEach(async ({ page }) => {
    await page.route('**/offsets/emerald.json', (route) => route.fulfill({ json: table }));
    await page.route('**/engine/**', (route) => route.abort());
    await page.route('**/offsets/emerald-es.json', (route) => route.fulfill({ status: 404 }));
    await page.route('**/engine-es/**', (route) => route.abort());
});

test('asks for the ROM once and keeps the game files across reloads', async ({ page }) => {
    const status = page.locator('#status');
    await page.goto('/');
    await expect(status).toHaveAttribute('data-state', 'need-rom');

    await page.locator('#rom-input').setInputFiles(romFile);
    await expect(status).toHaveAttribute('data-state', 'ready');
    await expect(page.locator('#ready-detail')).toContainText('3 game files from your ROM (BPEE)');

    await page.reload();
    await expect(status).toHaveAttribute('data-state', 'ready');
    await expect(page.locator('#rom-picker')).toBeHidden();

    await page.locator('#forget').click();
    await expect(status).toHaveAttribute('data-state', 'need-rom');
});

test('rejects a file that is not Emerald and a dump the table does not cover', async ({ page }) => {
    const status = page.locator('#status');
    await page.goto('/');
    await page.locator('#rom-input').setInputFiles({ ...romFile, buffer: Buffer.alloc(1024) });
    await expect(status).toHaveAttribute('data-state', 'error');
    await expect(status).toContainText('size 1024 bytes');

    const spanish = makeRom({ code: 'BPES' });
    await page.locator('#rom-input').setInputFiles({ ...romFile, buffer: Buffer.from(spanish) });
    await expect(status).toContainText('(BPES) isn’t one this site supports: synthetic test ROM');
});

test('says so when the build has no offset table', async ({ page }) => {
    await page.unroute('**/offsets/emerald.json');
    await page.route('**/offsets/emerald.json', (route) => route.fulfill({ status: 404 }));
    await page.goto('/');
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'no-table');
});

test('takes the ROM straight from a zip file', async ({ page }) => {
    const status = page.locator('#status');
    await page.goto('/');
    const zip = makeZip([{ name: 'emerald.gba', data: rom }]);
    await page.locator('#rom-input').setInputFiles({ name: 'emerald.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) });
    await expect(status).toHaveAttribute('data-state', 'ready');
    await expect(page.locator('#ready-detail')).toContainText('3 game files from your ROM (BPEE)');
});

test('picks the build that fits the dump: the Spanish one for BPES', async ({ page }) => {
    const spanish = makeRom({ code: 'BPES' });
    const spanishTable = { ...makeTable(spanish), rom_label: 'synthetic Spanish ROM' };
    await page.unroute('**/offsets/emerald-es.json');
    await page.route('**/offsets/emerald-es.json', (route) => route.fulfill({ json: spanishTable }));
    const engines = [];
    page.on('request', (request) => {
        if (request.url().includes('pokeemerald.mjs')) {
            engines.push(new URL(request.url()).pathname);
        }
    });
    const status = page.locator('#status');
    await page.goto('/');
    await page.locator('#rom-input').setInputFiles({ ...romFile, buffer: Buffer.from(spanish) });
    await expect(status).toHaveAttribute('data-state', 'ready');
    await expect(page.locator('#ready-detail')).toContainText('(BPES)');
    expect(engines).toEqual(['/engine-es/pokeemerald.mjs']);

    await page.reload();
    await expect(status).toHaveAttribute('data-state', 'ready');
    await expect(page.locator('#ready-detail')).toContainText('(BPES)');
    expect(engines.at(-1)).toBe('/engine-es/pokeemerald.mjs');

    await page.locator('#forget').click();
    await expect(status).toHaveAttribute('data-state', 'need-rom');
    await page.locator('#rom-input').setInputFiles({ ...romFile, buffer: Buffer.alloc(1024) });
    await expect(status).toContainText('size 1024 bytes');
    await page.locator('#rom-input').setInputFiles({ ...romFile, buffer: Buffer.from(makeRom({ code: 'BPEF' })) });
    await expect(status).toContainText('isn’t one this site supports: synthetic test ROM, synthetic Spanish ROM');
});

test('after a new version: asks for the engine by its version and drops the old pack, keeping saves', async ({ page }) => {
    let served = { ...table, engine_sha1: 'aaaa' };
    await page.unroute('**/offsets/emerald.json');
    await page.route('**/offsets/emerald.json', (route) => route.fulfill({ json: served }));
    const engines = [];
    page.on('request', (request) => {
        if (request.url().includes('pokeemerald.mjs')) engines.push(new URL(request.url()).search);
    });
    const status = page.locator('#status');
    await page.goto('/');
    await page.locator('#rom-input').setInputFiles(romFile);
    await expect(status).toHaveAttribute('data-state', 'ready');
    expect(engines.at(-1)).toBe('?v=aaaa');
    // A save of the game, kept by the engine in its own database.
    await page.evaluate(() => new Promise((resolve) => {
        const open = indexedDB.open('/userdata', 21);
        open.onupgradeneeded = () => open.result.createObjectStore('FILE_DATA');
        open.onsuccess = () => {
            const tx = open.result.transaction('FILE_DATA', 'readwrite');
            tx.objectStore('FILE_DATA').put({ contents: new Uint8Array([1, 2, 3]) }, '/userdata/saves/pokeemerald.sav');
            tx.oncomplete = () => { open.result.close(); resolve(); };
        };
    }));

    // The next deploy: a new engine and its table.
    served = { ...table, engine_sha1: 'bbbb', assets: table.assets.map((a) => ({ ...a, path: `${a.path}x` })) };
    await page.reload();
    await expect(status).toHaveAttribute('data-state', 'need-rom');
    const left = await page.evaluate(() => new Promise((resolve) => {
        const pack = indexedDB.open('bravely-emerald');
        pack.onsuccess = () => {
            const get = pack.result.transaction('packs').objectStore('packs').get('game-files');
            get.onsuccess = () => {
                const save = indexedDB.open('/userdata');
                save.onsuccess = () => {
                    const s = save.result.transaction('FILE_DATA').objectStore('FILE_DATA').get('/userdata/saves/pokeemerald.sav');
                    s.onsuccess = () => resolve({ pack: get.result ?? null, save: s.result ? Array.from(s.result.contents) : null });
                };
            };
        };
    }));
    expect(left).toEqual({ pack: null, save: [1, 2, 3] });
    await page.locator('#rom-input').setInputFiles(romFile);
    await expect(status).toHaveAttribute('data-state', 'ready');
    expect(engines.at(-1)).toBe('?v=bbbb');
});
