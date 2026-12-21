// End-to-end test of the play screen and the Controls sheet, against a fake engine module that
// records what the page sends it. Uses a synthetic ROM and table (no game data).
// Original code for the web build (MIT).

import { expect, test } from '@playwright/test';

import { BLOBS, makeRom, makeTable } from './synthetic_rom.mjs';

const rom = makeRom();
const table = makeTable(rom);
const romFile = { name: 'emerald.gba', mimeType: 'application/octet-stream', buffer: Buffer.from(rom) };

const FAKE_ENGINE = `
export default async function createEngine(options) {
    const module = { HEAPU8: new Uint8Array(0x4000) };
    for (const run of options.preRun ?? []) run(module);
    const calls = (globalThis.engineCalls = { buttons: [], paused: [], heap: module.HEAPU8 });
    return {
        _WebInput_SetButtons: (mask) => calls.buttons.push(mask),
        _WebPlatform_SetPaused: (paused) => calls.paused.push(paused),
    };
}`;

const lastButtons = (page) => page.evaluate(() => globalThis.engineCalls.buttons.at(-1));
const lastPaused = (page) => page.evaluate(() => globalThis.engineCalls.paused.at(-1));

test.beforeEach(async ({ page }) => {
    await page.route('**/offsets/emerald.json', (route) => route.fulfill({ json: table }));
    await page.route('**/engine/pokeemerald.mjs', (route) =>
        route.fulfill({ contentType: 'text/javascript', body: FAKE_ENGINE }));
});

test('plays after the ROM, remaps a key, keeps it, and pauses while the sheet is open', async ({ page }) => {
    await page.goto('/');
    await page.locator('#rom-input').setInputFiles(romFile);
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'playing');
    await expect(page.locator('#setup')).toBeHidden();
    await expect(page.locator('#canvas')).toBeVisible();
    await page.waitForFunction(() => globalThis.engineCalls);

    // The page wrote each hole's bytes, cut from the ROM, where the table says, before main().
    for (const [name, [, bytes]] of Object.entries(BLOBS)) {
        const address = Number.parseInt(name.slice(4), 16);
        const heap = await page.evaluate(([at, n]) => [...globalThis.engineCalls.heap.slice(at, at + n)],
            [address, bytes.length]);
        expect(heap).toEqual([...bytes]);
    }

    await page.keyboard.down('z');
    await expect.poll(() => lastButtons(page)).toBe(1);
    await page.keyboard.up('z');
    await expect.poll(() => lastButtons(page)).toBe(0);

    await page.keyboard.press('Escape');
    await expect(page.locator('#settings')).toBeVisible();
    await expect.poll(() => lastPaused(page)).toBe(1);

    const rowA = page.locator('#bindings [data-button="A"]');
    await expect(rowA).toContainText('Z');
    await rowA.click();
    await expect(rowA).toContainText('Press a key…');
    await page.keyboard.press('k');
    await expect(rowA).toContainText('K');
    await page.locator('#settings-done').click();
    await expect(page.locator('#settings')).toBeHidden();
    await expect.poll(() => lastPaused(page)).toBe(0);

    await page.keyboard.down('k');
    await expect.poll(() => lastButtons(page)).toBe(1);
    await page.keyboard.up('k');

    await page.reload();
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'playing');
    await page.waitForFunction(() => globalThis.engineCalls);
    await page.locator('#canvas').focus();
    await page.keyboard.down('k');
    await expect.poll(() => lastButtons(page)).toBe(1);
    await page.keyboard.up('k');
});

test('swaps a key already in use, and Cancel drops the change', async ({ page }) => {
    await page.goto('/');
    await page.locator('#rom-input').setInputFiles(romFile);
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'playing');
    await page.locator('#open-settings').click();

    await page.locator('#bindings [data-button="A"]').click();
    await page.keyboard.press('x');
    await expect(page.locator('#bindings [data-button="A"]')).toContainText('X');
    await expect(page.locator('#bindings [data-button="B"]')).toContainText('Z');

    await page.locator('#settings-cancel').click();
    await page.locator('#open-settings').click();
    await expect(page.locator('#bindings [data-button="A"]')).toContainText('Z');

    await page.locator('[data-device="gamepad"]').click();
    await expect(page.locator('#bindings [data-button="START"]')).toContainText('Menu');
    await expect(page.locator('#device-note')).toContainText('Connect a controller');
});
