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

test('the D-pad follows a finger that slides away: it keeps walking outside the circle and turns back at once', async ({ page }) => {
    const lastButtons = () => lastCall(page, 'buttons');
    const LEFT = 32;
    const touch = await fingers(page);
    const [dx, dy, dr] = await centre(page, 'DPAD');

    await touch.start([[1, dx + dr * 0.5, dy]]);
    await expect.poll(lastButtons).toBe(RIGHT);
    // Far outside the circle the finger still holds Right. The D-pad leans after it, a little.
    await touch.move([[1, dx + dr * 2.5, dy]]);
    await expect.poll(lastButtons).toBe(RIGHT);
    const [movedX] = await centre(page, 'DPAD');
    expect(movedX).toBeGreaterThan(dx + dr * 0.3);
    expect(movedX).toBeLessThan(dx + dr * 0.4);
    await expect(page.locator('.dpad-knob')).toHaveCSS('opacity', '1');
    // A short slide back turns to Left without walking back to where the D-pad was.
    await touch.move([[1, dx + dr * 1.9, dy]]);
    await expect.poll(lastButtons).toBe(LEFT);
    await touch.end();
    await expect.poll(lastButtons).toBe(0);
    const [homeX] = await centre(page, 'DPAD');
    expect(Math.abs(homeX - dx)).toBeLessThan(1);
});

test('the D-pad fades almost away after a second untouched, and a touch brings it back at once', async ({ page }) => {
    const dpad = page.locator('[data-control="DPAD"]');
    const opacity = () => dpad.evaluate((el) => Number(getComputedStyle(el).opacity));
    await expect.poll(opacity, { timeout: 3000 }).toBeLessThan(0.2);
    const touch = await fingers(page);
    const [dx, dy, dr] = await centre(page, 'DPAD');
    await touch.start([[1, dx + dr * 0.5, dy]]);
    await expect.poll(() => lastCall(page, 'buttons')).toBe(RIGHT);
    expect(await opacity()).toBe(1);
    // Held longer than a second it stays: only an untouched D-pad fades.
    await page.waitForTimeout(1300);
    expect(await opacity()).toBe(1);
    await touch.end();
    await page.waitForTimeout(500);
    expect(await opacity()).toBe(1);
    await expect.poll(opacity, { timeout: 3000 }).toBeLessThan(0.2);
});

test('out of the overworld (a battle, the Start menu) a touch leaves the D-pad faded; back in the world it wakes again', async ({ page }) => {
    const dpad = page.locator('[data-control="DPAD"]');
    const opacity = () => dpad.evaluate((el) => Number(getComputedStyle(el).opacity));
    const touch = await fingers(page);
    const [dx, dy, dr] = await centre(page, 'DPAD');
    for (const scene of [1, 2]) {
        await page.evaluate((s) => globalThis.engineCalls.scene(s), scene);
        await touch.start([[1, dx + dr * 0.5, dy]]);
        await expect.poll(() => lastCall(page, 'buttons')).toBe(RIGHT);
        await page.waitForTimeout(450);
        expect(await opacity()).toBeLessThan(0.2);
        await touch.end();
        await expect.poll(() => lastCall(page, 'buttons')).toBe(0);
    }
    await page.evaluate(() => globalThis.engineCalls.scene(0));
    await touch.start([[1, dx + dr * 0.5, dy]]);
    await expect.poll(opacity).toBe(1);
    await touch.end();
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

test('in landscape, with or without the address bar, no control covers another and Fast Forward sits in the middle', async ({ page }) => {
    for (const height of [340, 412]) {
        await page.setViewportSize({ width: 915, height });
        await page.waitForTimeout(300);
        const boxes = await page.evaluate(() => [...document.querySelectorAll('.touch-control, #toolbar')]
            .filter((e) => e.offsetParent)
            .map((e) => { const r = e.getBoundingClientRect(); return { id: e.dataset.control ?? e.id, r: [r.left, r.top, r.right, r.bottom] }; }));
        const overlaps = [];
        for (let i = 0; i < boxes.length; i++) {
            for (let j = i + 1; j < boxes.length; j++) {
                const [a, b] = [boxes[i].r, boxes[j].r];
                if (a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3]) overlaps.push(`${boxes[i].id}/${boxes[j].id}`);
            }
        }
        expect(overlaps, `at 915x${height}`).toEqual([]);
        const [x] = await centre(page, 'FAST');
        expect(Math.abs(x - 915 / 2)).toBeLessThan(2);
    }
});

test('a finger held on the game opens no context menu, and a touch between the controls reaches the game', async ({ page }) => {
    await page.setViewportSize({ width: 915, height: 412 });
    const canvas = await page.locator('#canvas').boundingBox();
    const [x, y] = [canvas.x + canvas.width / 2, canvas.y + canvas.height / 3];
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id, [x, y])).toBe('canvas');
    const prevented = await page.evaluate(([x, y]) => {
        const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: x, clientY: y });
        document.querySelector('#canvas').dispatchEvent(event);
        return event.defaultPrevented;
    }, [x, y]);
    expect(prevented).toBe(true);
});

test('a finger held on a control starts no long press (Android vibrates for one), and the control still works', async ({ page }) => {
    await page.setViewportSize({ width: 915, height: 412 });
    await page.evaluate(() => {
        globalThis.touchPrevented = [];
        // Last in the bubbling path, so it sees what the page's own listeners decided.
        addEventListener('touchstart', (event) => globalThis.touchPrevented.push(event.defaultPrevented), { passive: true });
        // The controls move to the landscape layout on the next frames.
        return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    const touch = await fingers(page);
    const [x, y] = await centre(page, 'A');
    await touch.start([[1, x, y]]);
    await page.waitForTimeout(800);
    expect((await lastCall(page, 'buttons')) & A).toBe(A);
    await touch.end();
    expect(await page.evaluate(() => globalThis.touchPrevented)).toEqual([true]);
    await expect.poll(async () => (await lastCall(page, 'buttons')) & A).toBe(0);
});

test('a switch hides the Fast Forward button, and the choice stays after a reload', async ({ page }) => {
    const fast = page.locator('[data-control="FAST"]');
    await expect(fast).toBeVisible();
    await page.locator('#open-settings').click();
    await page.locator('[data-device="touch"]').click();
    await expect(page.locator('#touch-fast')).toBeChecked();
    await page.locator('#touch-fast').click();
    await page.locator('#settings-done').click();
    await expect(fast).toBeHidden();
    await expect(page.locator('[data-control="A"]')).toBeVisible();

    await page.reload();
    await expect(page.locator('#status')).toHaveAttribute('data-state', 'playing');
    await expect(page.locator('[data-control="A"]')).toBeVisible();
    await expect(fast).toBeHidden();
    await page.locator('#open-settings').click();
    await page.locator('[data-device="touch"]').click();
    await expect(page.locator('#touch-fast')).not.toBeChecked();
    await page.locator('#touch-fast').click();
    await page.locator('#settings-done').click();
    await expect(fast).toBeVisible();
});

test('the toolbar fades while only the controls are touched, a double tap on the game shows it and a triple tap hides it', async ({ page }) => {
    const toolbar = page.locator('#toolbar');
    const touch = await fingers(page);
    const [ax, ay] = await centre(page, 'A');
    // Taps on A for longer than the toolbar's idle time: it still fades.
    for (let i = 0; i < 8; i++) {
        await touch.start([[1, ax, ay]]);
        await touch.end();
        await page.waitForTimeout(400);
    }
    // Right after the last tap on A: had the taps counted, the toolbar would still show.
    await expect(toolbar).toHaveClass(/idle/, { timeout: 300 });
    // One tap on the game is for the game; it does not bring the toolbar back.
    const canvas = await page.locator('#canvas').boundingBox();
    const [gx, gy] = [canvas.x + canvas.width / 2, canvas.y + canvas.height / 2];
    await touch.start([[2, gx, gy]]);
    await touch.end();
    await page.waitForTimeout(500);
    await expect(toolbar).toHaveClass(/idle/);
    // A double tap on the game shows it.
    await touch.start([[3, gx, gy]]);
    await touch.end();
    await page.waitForTimeout(120);
    await touch.start([[4, gx, gy]]);
    await touch.end();
    await expect(toolbar).not.toHaveClass(/idle/);
    // A third tap in a row hides it at once, well before the idle time.
    await page.waitForTimeout(120);
    await touch.start([[5, gx, gy]]);
    await touch.end();
    await expect(toolbar).toHaveClass(/idle/, { timeout: 300 });
});
