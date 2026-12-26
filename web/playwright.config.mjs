// Browser tests of the web build: headless Chromium against tests/serve.mjs.
// Original code for the web build (MIT).

import { defineConfig } from '@playwright/test';

const PORT = Number(process.env.WEB_TEST_PORT ?? 8765);

export default defineConfig({
    testDir: 'tests',
    // Every test runs alone in its own page, so tests in a file can run side by side too.
    fullyParallel: true,
    testMatch: '*.e2e.mjs',
    // --mute-audio: tests never play sound through the speakers.
    use: { baseURL: `http://127.0.0.1:${PORT}`, headless: true, launchOptions: { args: ['--mute-audio'] } },
    webServer: { command: `node tests/serve.mjs ${PORT}`, url: `http://127.0.0.1:${PORT}/`, reuseExistingServer: false },
    projects: [{ name: 'chromium', use: { browserName: 'chromium' } }],
});
