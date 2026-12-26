// End-to-end test of the saved games and Quick Save: Quick Save starts off, asks before it turns
// on, then saves and loads with its keys and from the phone's Quick Save button; the Saved Games
// group lists the engine's save files and asks before an import. Against a fake engine and a
// synthetic ROM and table (no game data). Original code for the web build (MIT).

import { devices, expect, test } from '@playwright/test';

import { FAKE_ENGINE } from './fake_engine.mjs';
import { makeRom, makeTable } from './synthetic_rom.mjs';

const rom = makeRom();
const table = makeTable(rom);
const romFile = { name: 'emerald.gba', mimeType: 'application/octet-stream', buffer: Buffer.from(rom) };

async function play(page) {
    await page.route('**/offsets/emerald.json', (route) => route.fulfill({ json: table }));
    await page.route('**/offsets/emerald-es.json', (route) => route.fulfill({ status: 404 }));
    await page.route('**/engine/pokeemerald.mjs', (route) =>
        route.fulfill({ contentType: 'text/javascript', body: FAKE_ENGINE }));
    await page.goto('/');
    await page.locator('#rom-input').setInputFiles(romFile);
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'playing');
    await page.waitForFunction(() => globalThis.engineCalls);
}

test.describe('on a computer', () => {
    test('Quick Save starts off, asks first, then saves and loads with its keys', async ({ page }) => {
        await play(page);
        const toast = page.locator('#toast');

        await page.keyboard.press('Shift+Alt+Digit1');
        await page.waitForTimeout(200);
        await expect(toast).toBeHidden();

        await page.keyboard.press('Escape');
        const enabled = page.locator('#quick-enabled');
        await expect(enabled).not.toBeChecked();
        await expect(page.locator('#quick-slots')).toBeHidden();
        await expect(page.locator('#quick-note')).toContainText('Nuzlocke');

        const prompts = [];
        page.once('dialog', (dialog) => {
            prompts.push(dialog.message());
            dialog.dismiss();
        });
        await enabled.click();
        await expect(enabled).not.toBeChecked();
        expect(prompts[0]).toContain('Nuzlocke');

        page.once('dialog', (dialog) => dialog.accept());
        await enabled.click();
        await expect(enabled).toBeChecked();
        await expect(page.locator('#quick-slots [role="listitem"]')).toHaveCount(3);
        await expect(page.locator('#quick-slots')).toContainText('Empty');
        await page.locator('#settings-done').click();

        await page.keyboard.press('Shift+Alt+Digit1');
        await expect(toast).toHaveText('Saved to Slot 1');
        await page.keyboard.press('Shift+Digit1');
        await expect(toast).toHaveText('Loaded Slot 1');
        expect(await page.evaluate(() => globalThis.engineCalls.restores)).toBe(1);
        await page.keyboard.press('Shift+Digit2');
        await expect(toast).toHaveText('Slot 2 is empty');

        // The choice and the slot are kept.
        await page.reload();
        await page.waitForFunction(() => globalThis.engineCalls);
        await page.keyboard.press('Escape');
        await expect(page.locator('#quick-enabled')).toBeChecked();
        await expect(page.locator('#quick-slots [role="listitem"]').first()).not.toContainText('Empty');
        await expect(page.locator('#quick-slots button[aria-label="Download Slot 1"]')).toBeEnabled();
    });

    test('Saved Games lists the save slots and asks before an import', async ({ page }) => {
        await play(page);
        await page.keyboard.press('Escape');
        const rows = page.locator('#saved-games [role="listitem"]');
        await expect(rows).toHaveCount(3);
        await expect(rows.nth(0)).toContainText('Slot 1');
        await expect(rows.nth(0)).toContainText('Empty');
        await expect(page.locator('button[aria-label="Download Slot 1"]')).toBeDisabled();
        await expect(page.locator('button[aria-label="Download Slot 2"]')).toBeEnabled();

        const flash = Buffer.alloc(0x20000);
        flash.set([0x25, 0x20, 0x01, 0x08], 0xff8);
        const prompts = [];
        page.once('dialog', (dialog) => {
            prompts.push(dialog.message());
            dialog.dismiss();
        });
        const chooser = page.waitForEvent('filechooser');
        await page.locator('button[aria-label="Import Slot 3"]').click();
        await (await chooser).setFiles({ name: 'mine.sav', mimeType: 'application/octet-stream', buffer: flash });
        await expect.poll(() => prompts.length).toBe(1);
        expect(prompts[0]).toContain('Replace Slot 3 with mine.sav');
        expect(await page.evaluate(() => globalThis.engineCalls.writes)).toEqual([]);

        const notASave = page.waitForEvent('filechooser');
        await page.locator('button[aria-label="Import Slot 3"]').click();
        await (await notASave).setFiles({ name: 'photo.sav', mimeType: 'application/octet-stream', buffer: Buffer.alloc(10) });
        await expect(page.locator('#saves-note')).toContainText('128 KB');
    });
});

test.describe('on a phone', () => {
    const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7'];
    test.use({ ...pixel });

    test('the Quick Save button shows only when Quick Save is on and opens the slots', async ({ page }) => {
        await play(page);
        const button = page.locator('[data-control="STATE"]');
        await expect(button).toBeHidden();

        await page.evaluate(() => localStorage.setItem('bravely-emerald.quick-save.v1', '1'));
        await page.reload();
        await page.waitForFunction(() => globalThis.engineCalls);
        await expect(button).toBeVisible();
        await button.tap();
        const menu = page.locator('#quick-menu');
        await expect(menu).toBeVisible();
        await expect(menu.locator('[role="listitem"]')).toHaveCount(3);
        await expect(menu.locator('button[aria-label="Load Slot 1"]')).toBeDisabled();
        expect(await page.evaluate(() => globalThis.engineCalls.paused.at(-1))).toBe(1);

        await menu.locator('button[aria-label="Save Slot 1"]').tap();
        await expect(menu).toBeHidden();
        await expect(page.locator('#toast')).toHaveText('Saved to Slot 1');
        await button.tap();
        await menu.locator('button[aria-label="Load Slot 1"]').tap();
        await expect(page.locator('#toast')).toHaveText('Loaded Slot 1');
    });
});
