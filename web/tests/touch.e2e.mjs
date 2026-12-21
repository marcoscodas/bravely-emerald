// End-to-end test of the on-screen controls on a phone: real touch events (several fingers, a
// finger sliding across the D-pad), Fast Forward held on screen, and Edit Layout.
// Uses a synthetic ROM and table (no game data). Original code for the web build (MIT).

import { devices, expect, test } from '@playwright/test';

import { FAKE_ENGINE, lastCall } from './fake_engine.mjs';
import { makeRom, makeTable } from './synthetic_rom.mjs';

const rom = makeRom();
const table = makeTable(rom);
const romFile = { name: 'emerald.gba', mimeType: 'application/octet-stream', buffer: Buffer.from(rom) };
const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7'];
const [A, B, UP, RIGHT, START] = [1, 2, 64, 16, 8];

test.use({ ...pixel });

test.beforeEach(async ({ page }) => {
    await page.route('**/offsets/emerald.json', (route) => route.fulfill({ json: table }));
    await page.route('**/engine/pokeemerald.mjs', (route) =>
        route.fulfill({ contentType: 'text/javascript', body: FAKE_ENGINE }));
    await page.goto('/');
    await page.locator('#rom-input').setInputFiles(romFile);
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'playing');
    await page.waitForFunction(() => globalThis.engineCalls);
});

/** Sends touch events through the DevTools protocol, as a real screen would. */
async function fingers(page) {
    const cdp = await page.context().newCDPSession(page);
    const send = (type, points) => cdp.send('Input.dispatchTouchEvent', {
        type, touchPoints: points.map(([id, x, y]) => ({ id, x, y, radiusX: 4, radiusY: 4, force: 1 })),
    });
    return { start: (p) => send('touchStart', p), move: (p) => send('touchMove', p), end: () => send('touchEnd', []) };
}

async function centre(page, id) {
    const box = await page.locator(`[data-control="${id}"]`).boundingBox();
    return [box.x + box.width / 2, box.y + box.height / 2, box.width / 2];
}

test('shows the on-screen controls on a phone and plays with them', async ({ page }) => {
    const lastButtons = () => lastCall(page, 'buttons');
    await expect(page.locator('#touch')).toBeVisible();
    for (const id of ['DPAD', 'A', 'B', 'L', 'R', 'START', 'SELECT', 'FAST']) {
        await expect(page.locator(`[data-control="${id}"]`)).toBeInViewport();
    }
    // In portrait the game is above the controls, not under them.
    const canvas = await page.locator('#canvas').boundingBox();
    const dpadTop = (await page.locator('[data-control="DPAD"]').boundingBox()).y;
    expect(canvas.y + canvas.height).toBeLessThanOrEqual(dpadTop);

    const touch = await fingers(page);
    const [ax, ay] = await centre(page, 'A');
    const [bx, by] = await centre(page, 'B');
    const [dx, dy, dr] = await centre(page, 'DPAD');

    await touch.start([[1, ax, ay]]);
    await expect.poll(lastButtons).toBe(A);
    await touch.start([[1, ax, ay], [2, dx, dy - dr * 0.7]]);
    await expect.poll(lastButtons).toBe(A | UP);
    // The D-pad finger slides to the right arm; then the A finger slides onto B.
    await touch.move([[1, ax, ay], [2, dx + dr * 0.7, dy]]);
    await expect.poll(lastButtons).toBe(A | RIGHT);
    await touch.move([[1, bx, by], [2, dx + dr * 0.7, dy]]);
    await expect.poll(lastButtons).toBe(B | RIGHT);
    await touch.end();
    await expect.poll(lastButtons).toBe(0);

    const [sx, sy] = await centre(page, 'START');
    await touch.start([[3, sx, sy]]);
    await expect.poll(lastButtons).toBe(START);
    await touch.end();

    const [fx, fy] = await centre(page, 'FAST');
    await touch.start([[4, fx, fy]]);
    await expect.poll(() => lastCall(page, 'speed')).toBe(3);
    await touch.end();
    await expect.poll(() => lastCall(page, 'speed')).toBe(1);
});

test('Edit Layout moves a control, keeps it after a reload, and Restore Defaults puts it back', async ({ page }) => {
    await page.locator('#open-settings').click();
    await expect(page.locator('[data-device="touch"]')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#touch-visible')).toBeChecked();
    await page.locator('#edit-layout').click();
    await expect(page.locator('#settings')).toBeHidden();
    await expect(page.locator('#touch-edit')).toBeVisible();
    await expect(page.locator('#toolbar')).toBeHidden();
    await expect.poll(() => lastCall(page, 'paused')).toBe(1);

    const touch = await fingers(page);
    const [ax, ay] = await centre(page, 'A');
    const before = await page.evaluate(() => globalThis.engineCalls.buttons.length);
    await touch.start([[1, ax, ay]]);
    await touch.move([[1, ax - 120, ay - 200]]);
    await touch.end();
    // Dragging presses nothing.
    expect(await page.evaluate(() => globalThis.engineCalls.buttons.length)).toBe(before);
    const [mx, my] = await centre(page, 'A');
    expect(Math.abs(mx - (ax - 120))).toBeLessThan(2);
    expect(Math.abs(my - (ay - 200))).toBeLessThan(2);
    await page.locator('#touch-done').click();
    await expect(page.locator('#touch-edit')).toBeHidden();
    await expect(page.locator('#toolbar')).toBeVisible();
    await expect.poll(() => lastCall(page, 'paused')).toBe(0);

    await page.reload();
    await page.waitForFunction(() => globalThis.engineCalls);
    const [rx, ry] = await centre(page, 'A');
    expect(Math.abs(rx - mx)).toBeLessThan(2);
    expect(Math.abs(ry - my)).toBeLessThan(2);

    await page.locator('#open-settings').click();
    await page.locator('#restore').click();
    await page.locator('#settings-done').click();
    const [bx, by] = await centre(page, 'A');
    expect(Math.abs(bx - ax)).toBeLessThan(2);
    expect(Math.abs(by - ay)).toBeLessThan(2);

    await page.locator('#open-settings').click();
    await page.locator('#touch-visible').click();
    await page.locator('#settings-done').click();
    await expect(page.locator('#touch')).toBeHidden();
});
