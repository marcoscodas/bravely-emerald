// A fake engine module for the browser tests: it runs the page's preRun on a small heap and records
// every call the page makes, in globalThis.engineCalls. Original code for the web build (MIT).

export const FAKE_ENGINE = `
export default async function createEngine(options) {
    const module = { HEAPU8: new Uint8Array(0x4000) };
    for (const run of options.preRun ?? []) run(module);
    const calls = (globalThis.engineCalls = { buttons: [], paused: [], speed: [], heap: module.HEAPU8 });
    return {
        _WebInput_SetButtons: (mask) => calls.buttons.push(mask),
        _WebPlatform_SetPaused: (paused) => calls.paused.push(paused),
        _WebPlatform_SetSpeed: (speed) => calls.speed.push(speed),
    };
}`;

export const lastCall = (page, kind) => page.evaluate((k) => globalThis.engineCalls[k].at(-1), kind);
