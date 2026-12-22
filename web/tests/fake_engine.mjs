// A fake engine module for the browser tests: it runs the page's preRun on a small heap and records
// every call the page makes, in globalThis.engineCalls. It has a bump malloc, for the downloaded
// instruments. Like the HD-2D engine it has a file system
// with three save slots (one file in Slot 2), calls the page's quick-save service every frame and
// reports Performance Log totals. A test reports the screen it shows with engineCalls.scene.
// Original code for the web build (MIT).

export const FAKE_ENGINE = `
export default async function createEngine(options) {
    let next = 0x3000;
    const module = { HEAPU8: new Uint8Array(0x4000), _malloc: (size) => { const at = next; next += size; return at; } };
    for (const run of options.preRun ?? []) run(module);
    const calls = (globalThis.engineCalls = {
        buttons: [], paused: [], speed: [], heap: module.HEAPU8, restores: 0, writes: [],
        // A test moves the game between screens as the HD-2D engine reports them (scene.js).
        scene: (scene) => options.onScene?.(scene),
    });
    const files = new Map([['/userdata/saves/pokeemerald_2.sav', { data: new Uint8Array(0x20000), mtime: new Date(1700000000000) }]]);
    const FS = {
        analyzePath: (path) => ({ exists: path === '/app0' || path === '/userdata/saves' }),
        stat: (path) => {
            const file = files.get(path);
            if (!file) throw new Error('ENOENT');
            return { mtime: file.mtime, size: file.data.length };
        },
        readFile: (path) => files.get(path).data,
        writeFile: (path, data) => {
            files.set(path, { data, mtime: new Date() });
            calls.writes.push(path);
        },
        mkdirTree: () => {},
        syncfs: (populate, done) => done(null),
    };
    let paused = 0;
    const started = performance.now();
    setInterval(() => !paused && options.webStateService?.(4096), 16);
    return {
        HEAPU8: module.HEAPU8,
        _malloc: module._malloc,
        FS,
        _WebInput_SetButtons: (mask) => calls.buttons.push(mask),
        _WebPlatform_SetPaused: (value) => {
            paused = value;
            calls.paused.push(value);
        },
        _WebPlatform_SetSpeed: (speed) => calls.speed.push(speed),
        _WebState_HeapTop: () => 0x1000,
        _WebState_Reserve: () => 1,
        _WebState_BeforeRestore: () => {},
        _WebState_AfterRestore: () => calls.restores++,
        // The Performance Log's totals (WebPerfStat order): a steady 60 frames a second in 3D.
        _WebPerf_Read: (which) => {
            const frames = Math.floor((performance.now() - started) * 0.06);
            return [frames, frames, frames * 4, frames * 2, frames, frames * 6, 9, 12, frames, 1, 0, 544, 310][which];
        },
    };
}`;

export const lastCall = (page, kind) => page.evaluate((k) => globalThis.engineCalls[k].at(-1), kind);
