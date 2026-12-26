// End-to-end test of the play screen and the Settings sheet, against a fake engine module that
// records what the page sends it. Uses a synthetic ROM and table (no game data).
// Original code for the web build (MIT).

import { expect, test } from '@playwright/test';

import { FAKE_ENGINE, lastCall } from './fake_engine.mjs';
import { BLOBS, makeRom, makeTable } from './synthetic_rom.mjs';

const rom = makeRom();
const table = makeTable(rom);
const romFile = { name: 'emerald.gba', mimeType: 'application/octet-stream', buffer: Buffer.from(rom) };

const lastButtons = (page) => lastCall(page, 'buttons');
const lastPaused = (page) => lastCall(page, 'paused');

test.beforeEach(async ({ page }) => {
    await page.route('**/offsets/emerald.json', (route) => route.fulfill({ json: table }));
    await page.route('**/offsets/emerald-es.json', (route) => route.fulfill({ status: 404 }));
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

test('plays the Fast Forward music while the game runs faster, and fades it out after', async ({ page }) => {
    await page.addInitScript(() => {
        // Counts the music's notes and follows its context; the browser is muted (--mute-audio).
        globalThis.music = { notes: 0, context: null };
        const make = AudioContext.prototype.createOscillator;
        AudioContext.prototype.createOscillator = function () {
            globalThis.music.notes++;
            globalThis.music.context = this;
            return make.call(this);
        };
    });
    await page.goto('/');
    await page.locator('#rom-input').setInputFiles(romFile);
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'playing');
    await page.waitForFunction(() => globalThis.engineCalls);
    expect(await page.evaluate(() => globalThis.music.notes)).toBe(0);

    await page.keyboard.down('Space');
    await expect.poll(() => page.evaluate(() => globalThis.music.notes)).toBeGreaterThan(0);
    await expect.poll(() => page.evaluate(() => globalThis.music.context?.state)).toBe('running');
    await page.keyboard.up('Space');
    await expect.poll(() => page.evaluate(() => globalThis.music.context.state)).toBe('suspended');
});

test('runs faster while Fast Forward is held, at the speeds chosen in Settings, and keeps them', async ({ page }) => {
    await page.goto('/');
    await page.locator('#rom-input').setInputFiles(romFile);
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'playing');
    await page.waitForFunction(() => globalThis.engineCalls);
    const lastSpeed = () => lastCall(page, 'speed');
    await expect.poll(lastSpeed).toBe(1);

    await page.keyboard.down('Space');
    await expect.poll(lastSpeed).toBe(3);
    await expect.poll(() => lastButtons(page)).toBe(0);
    await page.keyboard.up('Space');
    await expect.poll(lastSpeed).toBe(1);

    await page.locator('#open-settings').click();
    await expect(page.locator('#bindings [data-button="FAST"]')).toContainText('Space');
    await page.locator('#game-speed [data-speed="2"]').click();
    await page.locator('#fast-speed [data-speed="8"]').click();
    await expect(page.locator('#game-speed [data-speed="2"]')).toHaveAttribute('aria-pressed', 'true');
    await page.locator('#settings-done').click();
    await expect.poll(lastSpeed).toBe(2);
    await page.keyboard.down('Space');
    await expect.poll(lastSpeed).toBe(8);
    await page.keyboard.up('Space');

    await page.reload();
    await page.waitForFunction(() => globalThis.engineCalls);
    await expect.poll(lastSpeed).toBe(2);
    // Off a phone there are no on-screen controls and no Touch tab.
    await expect(page.locator('#touch')).toBeHidden();
    await page.locator('#open-settings').click();
    await expect(page.locator('[data-device="touch"]')).toBeHidden();
});

test('Play/Pause pauses and resumes; five quick taps latch Fast Forward until the next tap', async ({ page }) => {
    await page.goto('/');
    await page.locator('#rom-input').setInputFiles(romFile);
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'playing');
    await page.waitForFunction(() => globalThis.engineCalls);
    const button = page.locator('#play-pause');
    const lastSpeed = () => lastCall(page, 'speed');

    await button.click();
    await expect.poll(() => lastPaused(page)).toBe(1);
    await expect(button).toHaveAttribute('aria-label', 'Play');
    await page.waitForTimeout(600);
    await button.click();
    await expect.poll(() => lastPaused(page)).toBe(0);
    await expect(button).toHaveAttribute('aria-label', 'Pause');

    await page.waitForTimeout(600);
    for (let i = 0; i < 5; i++) await button.click({ delay: 10 });
    await expect.poll(lastSpeed).toBe(3);
    await expect.poll(() => lastPaused(page)).toBe(0);
    await expect(button).toHaveAttribute('data-icon', 'fast');
    await expect(button).toHaveAttribute('aria-label', 'Normal Speed');

    await button.click();
    await expect.poll(lastSpeed).toBe(1);
    await expect.poll(() => lastPaused(page)).toBe(0);
    await expect(button).toHaveAttribute('aria-label', 'Pause');
});
