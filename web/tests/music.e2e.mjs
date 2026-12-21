// End-to-end test of the higher-quality instruments: offered once after the ROM is read, downloaded
// from the public repository only when the player says so, checked, kept across reloads and pointed
// at by the engine's instruments; removable in Settings. Against a fake engine, a synthetic ROM and
// table and a made-up .aif (no game data). Original code for the web build (MIT).

import { expect, test } from '@playwright/test';

import { FAKE_ENGINE } from './fake_engine.mjs';
import { makeAif, makeRom, makeTable, sha1 } from './synthetic_rom.mjs';

/** The git blob id of a file's contents, as tools/assets/manifest.txt lists it. */
const blobId = (bytes) => sha1(Buffer.concat([Buffer.from(`blob ${bytes.length}\0`), Buffer.from(bytes)]));

const rom = makeRom();
const aif = makeAif({ frames: [1, 2, 3, 4, 5, 6], loop: { start: 1, end: 5 } });
const table = {
    ...makeTable(rom),
    samples: [{
        name: 'test_bell', path: 'sound/direct_sound_samples/test_bell.aif', blob: blobId(aif), size: aif.length,
        at: 0x2000, pointers: [0x2100, 0x2200],
    }],
};
const romFile = { name: 'emerald.gba', mimeType: 'application/octet-stream', buffer: Buffer.from(rom) };
const SAMPLE_URL = '**/raw.githubusercontent.com/**/sound/direct_sound_samples/test_bell.aif';

/** The address the engine's first instrument holds. */
const pointerAt = (page, at) => page.evaluate((a) => new DataView(globalThis.engineCalls.heap.buffer).getUint32(a, true), at);

test.beforeEach(async ({ page }) => {
    await page.route('**/offsets/emerald.json', (route) => route.fulfill({ json: table }));
    await page.route('**/offsets/emerald-es.json', (route) => route.fulfill({ status: 404 }));
    await page.route('**/engine/pokeemerald.mjs', (route) =>
        route.fulfill({ contentType: 'text/javascript', body: FAKE_ENGINE }));
});

test('offers the instruments once, downloads them when asked and keeps them', async ({ page }) => {
    const downloads = [];
    await page.route(SAMPLE_URL, (route) => {
        downloads.push(route.request().url());
        route.fulfill({ body: Buffer.from(aif), headers: { 'access-control-allow-origin': '*' } });
    });
    await page.goto('/');
    await page.locator('#rom-input').setInputFiles(romFile);
    const offer = page.locator('#music-offer');
    await expect(offer).toBeVisible();
    await expect(offer).toContainText(`(${(aif.length / 1e6).toFixed(1)} MB)`);
    await page.locator('#music-offer-yes').click();
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'playing');
    await page.waitForFunction(() => globalThis.engineCalls);
    expect(downloads).toEqual([
        'https://raw.githubusercontent.com/gradenGnostic/pokeemerald-multiplatform/'
        + '501c6e63ca24e38b91d904099413caecf1d9c7c0/sound/direct_sound_samples/test_bell.aif',
    ]);
    await expect.poll(() => pointerAt(page, 0x2100)).toBeGreaterThanOrEqual(0x3000);
    const swapped = await pointerAt(page, 0x2100);
    expect(await pointerAt(page, 0x2200)).toBe(swapped);
    const header = await page.evaluate((at) => [...globalThis.engineCalls.heap.slice(at, at + 22)], swapped);
    expect(header.slice(16)).toEqual([1, 2, 3, 4, 5, 6]);

    await page.reload();
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'playing');
    await page.waitForFunction(() => globalThis.engineCalls);
    await expect(offer).toBeHidden();
    await expect.poll(() => pointerAt(page, 0x2100)).toBeGreaterThanOrEqual(0x3000);
    expect(downloads).toHaveLength(1);

    await page.keyboard.press('Escape');
    const row = page.locator('#music-row');
    await expect(row).toContainText('Downloaded');
    page.once('dialog', (dialog) => dialog.dismiss());
    await row.getByRole('button', { name: 'Remove Higher-Quality Instruments' }).click();
    await expect(page.locator('#music-note')).toContainText('applies the next time the game starts');
    await expect(row).toContainText('MB from GitHub');
});

test('Not Now downloads nothing and does not ask again', async ({ page }) => {
    let requested = false;
    await page.route(SAMPLE_URL, (route) => {
        requested = true;
        route.abort();
    });
    await page.goto('/');
    await page.locator('#rom-input').setInputFiles(romFile);
    await page.locator('#music-offer-no').click();
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'playing');
    await page.waitForFunction(() => globalThis.engineCalls);
    expect(await pointerAt(page, 0x2100)).toBe(0);
    await page.reload();
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'playing');
    await expect(page.locator('#music-offer')).toBeHidden();
    expect(requested).toBe(false);
});

test('a file that is not the expected one is refused and the game starts anyway', async ({ page }) => {
    await page.route(SAMPLE_URL, (route) =>
        route.fulfill({ body: Buffer.from(makeAif({ frames: [9, 9] })), headers: { 'access-control-allow-origin': '*' } }));
    await page.goto('/');
    await page.locator('#rom-input').setInputFiles(romFile);
    await page.locator('#music-offer-yes').click();
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'playing');
    await expect(page.locator('#toast')).toContainText('test_bell isn’t the expected file.');
    await page.waitForFunction(() => globalThis.engineCalls);
    expect(await pointerAt(page, 0x2100)).toBe(0);
});
