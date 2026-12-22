// The Performance Log in Settings: once a second, one line of raw numbers about the game's speed,
// its sound and the page's memory, kept for the last minute, to copy into a bug report from a phone.
// The engine's own totals come from WebPerf_Read (src/platform/web/web_deck.c, HD-2D build); the
// rest is measured here. Nothing is sent anywhere. Original code for the web build (MIT).

export const PERF_LOG_SECONDS = 60;
const ENABLED_KEY = 'bravely-emerald.perf-log.v1';

// WebPerfStat's order (web_deck.h).
export const ENGINE_STATS = [
    'gameFrames', 'pictures', 'runMs', 'logicMs', 'mixMs', 'drawMs', 'worstRunMs', 'worstDrawMs',
    'audioFrames', 'voxel', 'lock30', 'sceneW', 'sceneH',
];
// A refresh gap this much longer than the display's usual one counts as a slow frame.
const SLOW_GAP = 1.5;

export function perfLogEnabled(storage = globalThis.localStorage) {
    return storage?.getItem(ENABLED_KEY) === '1';
}

export function setPerfLogEnabled(on, storage = globalThis.localStorage) {
    storage.setItem(ENABLED_KEY, on ? '1' : '0');
}

// What the page's WebGL calls cost, counted while the log records (watchGl).
const gl = { draws: 0, textures: 0, textureKB: 0, shaders: 0, shaderMs: 0, bufferKB: 0, syncs: 0, syncMs: 0 };
let glWatched = false;
let glCounting = false; // only while the log records: otherwise the wrappers just pass through

/**
 * The bytes a texImage2D or texSubImage2D call uploads (4 a pixel). The sized forms have 9 or
 * more arguments, with the width and height at 3 and 4 (texImage2D) or 4 and 5 (texSubImage2D);
 * the shorter ones end with an image, canvas or video.
 */
export function textureBytes(name, args) {
    if (args.length >= 9) {
        return name === 'texSubImage2D' ? args[4] * args[5] * 4 : args[3] * args[4] * 4;
    }
    const source = args[args.length - 1];
    return (source?.width ?? source?.videoWidth ?? 0) * (source?.height ?? source?.videoHeight ?? 0) * 4;
}

/**
 * Counts the WebGL calls that can stall a frame: draws, texture uploads, shader compiles and links
 * (and the status reads that wait for them), buffer uploads, and reads back from the GPU. Wraps the
 * context prototypes once; the engine's context, already made, calls through them too.
 */
export function watchGl() {
    if (glWatched) {
        return;
    }
    glWatched = true;
    const timed = (proto, name, add) => {
        const original = proto[name];
        if (typeof original !== 'function') {
            return;
        }
        proto[name] = function (...args) {
            if (!glCounting) {
                return original.apply(this, args);
            }
            const start = performance.now();
            const result = original.apply(this, args);
            add(performance.now() - start, args);
            return result;
        };
    };
    for (const Context of [globalThis.WebGLRenderingContext, globalThis.WebGL2RenderingContext]) {
        const proto = Context?.prototype;
        if (!proto) {
            continue;
        }
        for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
            timed(proto, name, () => { gl.draws++; });
        }
        for (const name of ['texImage2D', 'texSubImage2D']) {
            timed(proto, name, (_ms, args) => {
                gl.textures++;
                gl.textureKB += textureBytes(name, args) / 1024;
            });
        }
        for (const name of ['compileShader', 'linkProgram', 'getShaderParameter', 'getProgramParameter']) {
            timed(proto, name, (ms) => {
                if (name === 'compileShader') gl.shaders++;
                gl.shaderMs += ms;
            });
        }
        for (const name of ['bufferData', 'bufferSubData']) {
            timed(proto, name, (_ms, args) => {
                const data = args[name === 'bufferData' ? 1 : 2];
                gl.bufferKB += (typeof data === 'number' ? data : data?.byteLength ?? 0) / 1024;
            });
        }
        for (const name of ['readPixels', 'finish', 'getError']) {
            timed(proto, name, (ms) => {
                gl.syncs++;
                gl.syncMs += ms;
            });
        }
    }
}

/** This second's WebGL counts, and a fresh start for the next. */
function takeGl() {
    const taken = { ...gl };
    for (const key of Object.keys(gl)) gl[key] = 0;
    return taken;
}

const fixed = (value, digits = 1) => (Number.isFinite(value) ? value.toFixed(digits) : '-');
const per = (total, count) => (count > 0 ? total / count : NaN);

/**
 * One line of the log from two engine readings a second apart and what the page measured.
 * @param {number} second seconds since recording started
 * @param {object|null} before engine totals at the last line (ENGINE_STATS keys), or null
 * @param {object|null} now engine totals now, or null for an engine without WebPerf_Read
 * @param {object} page this second's page numbers
 */
export function perfLine(second, before, now, page) {
    const parts = [`${String(second).padStart(3)}s`];
    parts.push(`screen ${fixed(page.refreshes, 0)}Hz worst ${fixed(page.worstGapMs, 0)}ms slow ${page.slowRefreshes}`);
    if (now && before) {
        const d = (key) => now[key] - before[key];
        const frames = d('gameFrames');
        const pictures = d('pictures');
        parts.push(`game ${frames}/s pics ${pictures}/s`);
        parts.push(`run ${fixed(per(d('runMs'), frames))}ms (max ${fixed(now.worstRunMs)}) `
            + `logic ${fixed(per(d('logicMs'), frames))} mix ${fixed(per(d('mixMs'), frames))} `
            + `draw ${fixed(per(d('drawMs'), pictures))}ms (max ${fixed(now.worstDrawMs)})`);
        parts.push(`busy ${fixed((d('runMs') + d('drawMs')) / 10, 0)}%`);
        parts.push(`3D ${now.voxel ? 'on' : 'off'}${now.lock30 ? ' lock30' : ''} scene ${now.sceneW}x${now.sceneH}`);
        parts.push(`snd ${d('audioFrames')}/s`);
    }
    if (page.gl) {
        const g = page.gl;
        parts.push(`gl draws ${g.draws} tex ${g.textures}/${fixed(g.textureKB, 0)}KB shaders ${g.shaders}/${fixed(g.shaderMs, 0)}ms`
            + ` buf ${fixed(g.bufferKB, 0)}KB sync ${g.syncs}/${fixed(g.syncMs, 0)}ms`);
    }
    parts.push(`long ${page.longTasks}/${fixed(page.longTaskMs, 0)}ms`);
    if (page.audio) {
        const fill = page.audio.fill ? page.audio.fill.map((s) => fixed(s / 48, 0)).join('-') : '-';
        parts.push(`audio under +${page.audio.underruns} drop +${page.audio.dropped} buf ${fill}ms`);
    } else {
        parts.push('audio sdl');
    }
    parts.push(`x${page.speed}${page.paused ? ` paused(${page.paused})` : ''}`);
    if (page.heapMB !== undefined) {
        parts.push(`js ${fixed(page.heapMB, 0)}MB`);
    }
    if (page.wasmMB !== undefined) {
        parts.push(`wasm ${fixed(page.wasmMB, 0)}MB`);
    }
    if (page.hidden) {
        parts.push('hidden');
    }
    if (page.battery) {
        parts.push(`batt ${page.battery}`);
    }
    return parts.join(' | ');
}

/** The GPU and WebGL limits, from a throwaway context (the engine's own is left alone). */
function gpuInfo() {
    try {
        const canvas = document.createElement('canvas');
        const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
        if (!gl) {
            return 'no WebGL';
        }
        const debug = gl.getExtension('WEBGL_debug_renderer_info');
        const renderer = debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
        const vendor = debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : gl.getParameter(gl.VENDOR);
        const info = `${vendor} / ${renderer} | ${gl instanceof WebGL2RenderingContext ? 'webgl2' : 'webgl1'}`
            + ` maxTex ${gl.getParameter(gl.MAX_TEXTURE_SIZE)}`;
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return info;
    } catch (error) {
        return `GPU unknown (${error.message})`;
    }
}

export class PerfLog {
    /**
     * @param {object} options
     * @param {() => object|null} options.engine the running engine module, or null
     * @param {() => object|undefined} options.gameAudio the page's audio output (game_audio.js)
     * @param {() => {speed: number, paused: string}} options.state speed and pause reasons
     * @param {() => Record<string, string>} options.about build and settings for the header
     */
    constructor({ engine, gameAudio, state, about }) {
        this.engine = engine;
        this.gameAudio = gameAudio;
        this.state = state;
        this.about = about;
        this.lines = [];
        this.timer = 0;
        this.gpu = null;
        this.battery = null;
    }

    get running() {
        return this.timer !== 0;
    }

    start() {
        if (this.running) {
            return;
        }
        this.lines = [];
        this.second = 0;
        this.before = this.readEngine();
        this.audioBefore = this.audioTotals();
        this.gpu ??= gpuInfo();
        navigator.getBattery?.().then((battery) => {
            this.battery = battery;
        }).catch(() => {});
        watchGl();
        takeGl();
        glCounting = true;
        this.resetSecond();
        const frame = (time) => {
            if (!this.running) {
                return;
            }
            if (this.lastRefresh !== undefined) {
                this.gaps.push(time - this.lastRefresh);
            }
            this.lastRefresh = time;
            this.raf = requestAnimationFrame(frame);
        };
        this.raf = requestAnimationFrame(frame);
        try {
            this.observer = new PerformanceObserver((list) => {
                for (const entry of list.getEntries()) {
                    this.longTasks++;
                    this.longTaskMs += entry.duration;
                }
            });
            this.observer.observe({ type: 'longtask' });
        } catch {
            this.observer = null; // a browser without long-task timing
        }
        this.timer = setInterval(() => this.tick(), 1000);
    }

    stop() {
        glCounting = false;
        clearInterval(this.timer);
        this.timer = 0;
        cancelAnimationFrame(this.raf);
        this.observer?.disconnect();
        this.lastRefresh = undefined;
    }

    resetSecond() {
        this.gaps = [];
        this.longTasks = 0;
        this.longTaskMs = 0;
    }

    readEngine() {
        const engine = this.engine();
        if (typeof engine?._WebPerf_Read !== 'function') {
            return null;
        }
        return Object.fromEntries(ENGINE_STATS.map((key, i) => [key, engine._WebPerf_Read(i)]));
    }

    audioTotals() {
        const audio = this.gameAudio();
        return audio ? { underruns: audio.underruns, dropped: audio.dropped } : null;
    }

    tick() {
        this.second++;
        const now = this.readEngine();
        const audio = this.gameAudio();
        const totals = this.audioTotals();
        const gaps = [...this.gaps].sort((a, b) => a - b);
        const usual = gaps.length ? gaps[gaps.length >> 1] : 0;
        const { speed, paused } = this.state();
        const page = {
            refreshes: gaps.length,
            worstGapMs: gaps.length ? gaps[gaps.length - 1] : NaN,
            slowRefreshes: gaps.filter((gap) => gap > usual * SLOW_GAP).length,
            longTasks: this.longTasks,
            longTaskMs: this.longTaskMs,
            gl: takeGl(),
            audio: totals && {
                underruns: totals.underruns - (this.audioBefore?.underruns ?? 0),
                dropped: totals.dropped - (this.audioBefore?.dropped ?? 0),
                fill: audio.takeFillRange(),
            },
            speed,
            paused,
            heapMB: performance.memory ? performance.memory.usedJSHeapSize / 2 ** 20 : undefined,
            wasmMB: this.engine()?.HEAPU8 ? this.engine().HEAPU8.length / 2 ** 20 : undefined,
            hidden: document.hidden,
            battery: this.battery
                ? `${Math.round(this.battery.level * 100)}%${this.battery.charging ? '+' : ''}` : '',
        };
        this.lines.push(perfLine(this.second, this.before, now, page));
        if (this.lines.length > PERF_LOG_SECONDS) {
            this.lines.shift();
        }
        this.before = now;
        this.audioBefore = totals;
        this.resetSecond();
        this.onLine?.();
    }

    /** The header (device, GPU, screen, sound, settings) and the lines, ready to paste. */
    text() {
        const audio = this.gameAudio();
        const context = audio?.context;
        const nav = navigator;
        const header = [
            `Bravely Emerald performance log, ${new Date().toISOString()}`,
            ...Object.entries(this.about()).map(([key, value]) => `${key}: ${value}`),
            `browser: ${nav.userAgent}`,
            `cpu cores ${nav.hardwareConcurrency ?? '?'} | memory ${nav.deviceMemory ?? '?'}GB`
                + ` | network ${nav.connection?.effectiveType ?? '?'}${nav.connection?.saveData ? ' save-data' : ''}`,
            `gpu: ${this.gpu ?? gpuInfo()}`,
            `screen ${screen.width}x${screen.height} @${devicePixelRatio} | window ${innerWidth}x${innerHeight}`
                + ` | ${screen.orientation?.type ?? '?'}${document.fullscreenElement ? ' | full screen' : ''}`,
            `canvas ${this.canvasInfo()}`,
            context
                ? `audio worklet | ${context.sampleRate} Hz | ${context.state} | base ${fixed((context.baseLatency ?? NaN) * 1000)}ms`
                    + ` out ${fixed((context.outputLatency ?? NaN) * 1000)}ms | underruns ${audio.underruns} dropped ${audio.dropped}`
                : 'audio: SDL (main thread)',
            'columns: screen = display refreshes a second, worst gap, slow refreshes | game = game frames a second,'
                + ' pics = pictures drawn | run/logic/mix ms per game frame, draw ms per picture | busy = main thread'
                + ' share in the game | gl = WebGL draws, texture uploads, shader compiles, buffer uploads, GPU waits'
                + ' | long = long tasks | audio under/drop this second, buf = cushion range',
            '',
        ];
        return [...header, ...this.lines].join('\n');
    }

    canvasInfo() {
        const canvas = document.getElementById('canvas');
        if (!canvas) {
            return '-';
        }
        const box = canvas.getBoundingClientRect();
        return `${canvas.width}x${canvas.height} drawn, ${Math.round(box.width)}x${Math.round(box.height)} shown`;
    }
}

/** Copies text, with the old selection-and-copy way for a browser without the clipboard API. */
async function copyText(text, fallbackElement) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch {
        const range = document.createRange();
        range.selectNodeContents(fallbackElement);
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        const done = document.execCommand?.('copy') ?? false;
        selection.removeAllRanges();
        return done;
    }
}

/**
 * Wires Settings' Performance Log group (index.html): the switch records at once (it is no game
 * setting, so it skips Done), the text follows the log while the sheet is open, Copy takes it all.
 * @param {PerfLog} log
 */
export function bindPerfLog(log) {
    const toggle = document.getElementById('perf-enabled');
    const copy = document.getElementById('perf-copy');
    const output = document.getElementById('perf-text');
    const note = document.getElementById('perf-note');
    const noteText = note.textContent;
    const dialog = document.getElementById('settings');
    const show = () => {
        toggle.checked = log.running;
        copy.hidden = !log.running;
        output.hidden = !log.running;
        if (log.running && dialog.open) {
            output.textContent = log.lines.length ? log.text() : 'Recording: the first line comes in a second.';
        }
    };
    log.onLine = show;
    toggle.addEventListener('change', () => {
        setPerfLogEnabled(toggle.checked);
        if (toggle.checked) {
            log.start();
        } else {
            log.stop();
        }
        note.textContent = noteText;
        show();
    });
    copy.addEventListener('click', async () => {
        const text = log.text();
        output.textContent = text;
        const done = await copyText(text, output);
        note.textContent = done
            ? `Copied ${log.lines.length} seconds. Paste them in the chat.`
            : 'Copying failed: select the text above and copy it.';
    });
    new MutationObserver(show).observe(dialog, { attributes: true, attributeFilter: ['open'] });
    if (perfLogEnabled()) {
        log.start();
    }
    show();
}
