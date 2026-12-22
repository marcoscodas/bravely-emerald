// End-to-end test of Settings' Performance Log: off by default, a line a second once on, kept
// after a reload, and Copy puts the header and the lines on the clipboard.
// Uses a synthetic ROM and table (no game data). Original code for the web build (MIT).

import { expect, test } from '@playwright/test';

import { FAKE_ENGINE } from './fake_engine.mjs';
import { makeRom, makeTable } from './synthetic_rom.mjs';

const rom = makeRom();
const table = makeTable(rom);
const romFile = { name: 'emerald.gba', mimeType: 'application/octet-stream', buffer: Buffer.from(rom) };

test.beforeEach(async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.route('**/offsets/emerald.json', (route) => route.fulfill({ json: table }));
    await page.route('**/engine/pokeemerald.mjs', (route) =>
        route.fulfill({ contentType: 'text/javascript', body: FAKE_ENGINE }));
    await page.goto('/');
    await page.locator('#rom-input').setInputFiles(romFile);
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'playing');
});

test('records a line a second once switched on, and Copy takes the last minute', async ({ page }) => {
    await page.keyboard.press('Escape');
    const toggle = page.locator('#perf-enabled');
    await expect(toggle).not.toBeChecked();
    await expect(page.locator('#perf-copy')).toBeHidden();

    await toggle.check();
    const text = page.locator('#perf-text');
    await expect(text).toContainText(/ {2}2s \| screen /, { timeout: 5000 });
    // The fake engine counts frames by the clock, so a late tick on a busy machine reads 59 or 61.
    await expect(text).toContainText(/game (5[5-9]|6[0-5])\/s/);
    await expect(text).toContainText('3D on scene 544x310');
    await expect(text).toContainText('paused(sheet)');

    await page.locator('#perf-copy').click();
    await expect(page.locator('#perf-note')).toContainText('Copied');
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied).toMatch(/^Bravely Emerald performance log/);
    expect(copied).toContain('gpu: ');
    expect(copied).toMatch(/\n {2}1s \| screen /);

    // The switch stays on after a reload, and recording starts with the game.
    await page.reload();
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'playing');
    await page.waitForTimeout(2200);
    await page.keyboard.press('Escape');
    await expect(toggle).toBeChecked();
    await expect(text).toContainText(/ {2}2s \| screen .*x1(?! paused)/);
});
