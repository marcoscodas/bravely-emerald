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
    await expect(status).toContainText('(BPES) is not the one this build supports yet: synthetic test ROM');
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
