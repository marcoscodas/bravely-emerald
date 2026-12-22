// Page logic of the web build: loads the offset table, reuses the stored game-file pack when there
// is one, and otherwise asks for the ROM once, checks it, extracts the pack and stores it. With the
// pack in place it starts the game engine and wires the player's controls, the saved games, Quick
// Save and the higher-quality instruments to it.
// Runs on the page's main thread. Original code for the web build (MIT).

import { BattleFade } from './battle_fade.js';
import { checkEmeraldHeader, sha1Hex } from './rom_check.js';
import { isZip, romFromZip } from './rom_zip.js';
import { extractAssets, validateTable } from './asset_pack.js';
import { clearPack, forgetStalePack, loadPack, requestPersistence, savePack } from './pack_store.js';
import { currentSpeed, Input, loadSpeeds } from './input.js';
import { ControlsSheet } from './settings.js';
import { hasTouchScreen, isMobile, TouchControls } from './touch.js';
import { checkSaveFile, downloadBlob, listSaves, readSave, writeSave } from './saves.js';
import {
    FILE_EXTENSION, hotkeyAction, listSlots, parseSlotFile, QuickSlots, quickSaveEnabled, readSlot,
    setQuickSaveEnabled, slotFile, StateBridge, writeSlot,
} from './quick_state.js';
import { QuickMenu } from './quick_menu.js';
import { FastMusic } from './fast_music.js';
import { PlayButton } from './play_button.js';
import { ScreenAwake } from './screen_awake.js';
import { bindCanvasScaling } from './canvas_scaling.js';
import { GameAudio } from './game_audio.js';
import { bindPerfLog, PerfLog } from './perf_log.js';
import { fetchFollowerTexts, followerLanguage, installFollowerTexts } from './follower_texts.js';
import { loadRenderScale, saveRenderScale } from './render_scale.js';
import {
    applySamples, clearSamples, downloadSamples, hasAll, musicChoice, offeredSamples, setMusicChoice,
    storedSamples,
} from './music.js';

/**
 * The engine builds the site can serve, one per supported dump: each is an engine with holes and
 * the offset table that fills them from that dump. A build whose table is missing is left out.
 */
const BUILDS = [
    { table: 'offsets/emerald.json', engine: '../engine/pokeemerald.mjs' },
    { table: 'offsets/emerald-es.json', engine: '../engine-es/pokeemerald.mjs' },
];
const TOOLBAR_IDLE_MS = 2500;
/** Two taps on the game this close (ms) show the toolbar on a touch screen. */
const DOUBLE_TAP_MS = 350;
const TOAST_MS = 2000;
const MEMORY_PREFIX = 'mem:';

/**
 * An engine file's address with the engine's version in it. The browser keeps the engine for a
 * while (GitHub Pages lets it for 10 minutes) but always fetches the offset table afresh; after a
 * deploy it could fill a new table's holes into the old engine, which then crashes ("table index
 * is out of bounds"). With the version in the address, a new engine is a new file.
 * @param {string} url
 * @param {string | undefined} version the table's engine_sha1
 */
function versioned(url, version) {
    return version ? `${url}${url.includes('?') ? '&' : '?'}v=${version}` : url;
}

/**
 * Writes the game's data into the engine's memory before main() runs: the engine is built with a
 * hole wherever its data goes, and the table names each hole as "mem:<hex address>".
 */
function fillHoles(heap, assets) {
    for (const [path, bytes] of assets) {
        if (path.startsWith(MEMORY_PREFIX)) {
            heap.set(bytes, Number.parseInt(path.slice(MEMORY_PREFIX.length), 16));
        }
    }
}

const ui = {
    setup: document.getElementById('setup'),
    status: document.getElementById('status'),
    picker: document.getElementById('rom-picker'),
    drop: document.getElementById('drop'),
    input: document.getElementById('rom-input'),
    ready: document.getElementById('ready'),
    readyDetail: document.getElementById('ready-detail'),
    forget: document.getElementById('forget'),
    progress: document.getElementById('progress'),
    play: document.getElementById('play'),
    canvas: document.getElementById('canvas'),
    battleFade: document.getElementById('battle-fade'),
    toolbar: document.getElementById('toolbar'),
    toast: document.getElementById('toast'),
    touch: document.getElementById('touch'),
    openSettings: document.getElementById('open-settings'),
    fullscreen: document.getElementById('fullscreen'),
    playPause: document.getElementById('play-pause'),
};

function show(state, message) {
    ui.status.dataset.state = state;
    ui.status.textContent = message;
    ui.picker.hidden = state !== 'need-rom' && state !== 'error';
    ui.ready.hidden = state !== 'ready';
    ui.progress.hidden = state !== 'extracting';
    ui.setup.hidden = state === 'playing';
    ui.play.hidden = state !== 'playing';
}

/** @returns {Promise<{table: object, tableId: string, engine: string} | null>} */
async function loadBuild({ table: url, engine }) {
    const response = await fetch(url, { cache: 'no-cache' });
    if (!response.ok) {
        return null;
    }
    const text = await response.text();
    const table = JSON.parse(text);
    const problem = validateTable(table);
    if (problem) {
        throw new Error(problem);
    }
    return { table, tableId: await sha1Hex(new TextEncoder().encode(text)), engine };
}

async function loadBuilds() {
    return (await Promise.all(BUILDS.map(loadBuild))).filter(Boolean);
}

async function importRom(file, builds) {
    let rom = new Uint8Array(await file.arrayBuffer());
    if (isZip(rom)) {
        show('extracting', 'Opening the zip file…');
        ({ rom } = await romFromZip(rom));
    }
    const header = checkEmeraldHeader(rom);
    if (!header.ok) {
        throw new Error(header.reason);
    }
    const romSha1 = await sha1Hex(rom);
    const build = builds.find((candidate) => candidate.table.rom_sha1 === romSha1);
    if (!build) {
        const supported = builds.map((candidate) => candidate.table.rom_label).join(', ');
        throw new Error(`This dump (${header.code}) isn’t one this site supports: ${supported}.`);
    }
    const { table, tableId } = build;
    show('extracting', 'Reading the game files from your ROM…');
    const assets = await extractAssets(rom, table, (done, total) => {
        ui.progress.max = total;
        ui.progress.value = done;
    });
    await savePack(tableId, header.code, assets);
    await requestPersistence();
    return { pack: await loadPack(tableId), build };
}

const music = {
    dialog: document.getElementById('music-offer'),
    size: document.getElementById('music-offer-size'),
    yes: document.getElementById('music-offer-yes'),
    no: document.getElementById('music-offer-no'),
};

function megabytes(bytes) {
    return `${(bytes / 1e6).toFixed(1)} MB`;
}

/**
 * After the ROM is read, asks once whether to download the higher-quality instruments, and does
 * so if asked. Resolves when the game can start; a failed download leaves the ROM's instruments.
 * @returns {Promise<string | null>} a message for the player when the download failed
 */
async function offerMusic(build) {
    const samples = offeredSamples(build.table);
    if (samples.length === 0 || musicChoice() !== null || !music.dialog) {
        return null;
    }
    music.size.textContent = megabytes(samples.reduce((sum, sample) => sum + sample.size, 0));
    const wanted = await new Promise((resolve) => {
        const answer = (value) => () => {
            music.dialog.close();
            resolve(value);
        };
        music.yes.onclick = answer(true);
        music.no.onclick = answer(false);
        music.dialog.oncancel = (event) => {
            event.preventDefault();
            answer(false)();
        };
        music.dialog.showModal();
        music.yes.focus();
    });
    setMusicChoice(wanted ? 'yes' : 'no');
    if (!wanted) {
        return null;
    }
    show('extracting', 'Downloading the instruments…');
    try {
        await downloadSamples(samples, (done, total) => {
            ui.progress.max = total;
            ui.progress.value = done;
        });
        return null;
    } catch (error) {
        return `${error.message} The game plays your ROM’s instruments; try again in Settings.`;
    }
}

async function removeGameFiles() {
    await clearPack();
    location.reload();
}

/** The HD-2D build draws a 960 by 544 picture (DECK_LOGICAL_WIDTH and _HEIGHT in deck_video.h). */
const HD_ASPECT = 960 / 544;

/**
 * Gives the canvas the game's own shape, so the picture fills it without black bars: style.css
 * sizes the canvas from --game-aspect, 3:2 by default as in the 2D build. The HD-2D engine sizes
 * its drawing buffer from the canvas's box, so its shape cannot come from the canvas; it is known
 * from the engine's data, mounted at /app0.
 */
function fitGameAspect(engine) {
    if (engine.FS?.analyzePath('/app0').exists) {
        ui.play.style.setProperty('--game-aspect', String(HD_ASPECT));
        // SDL sizes the drawing buffer from the canvas's box when the window resizes.
        dispatchEvent(new Event('resize'));
    }
}

/**
 * Starts the engine, or says it is missing. Resolves once the game runs.
 * @param {{tableId: string, engine: string, table: object}} build the engine build the pack fills;
 *        its tableId (the offset table's SHA-1) names the build
 * @param {string | null} [notice] a message to show once the game runs
 */
async function startGame(pack, { tableId, engine: engineUrl, table }, notice = null) {
    show('loading', 'Starting the game…');
    let createEngine;
    try {
        ({ default: createEngine } = await import(versioned(engineUrl, table.engine_sha1)));
    } catch {
        ui.readyDetail.textContent = `${pack.assets.size} game files from your ROM (${pack.romCode}) are saved in this browser.`;
        show('ready', 'The game engine isn’t built yet. See docs/WEB_BUILD.md to build it.');
        return;
    }

    // The following Pokémon's lines, downloaded while the engine loads (follower_texts.js).
    const followerLang = followerLanguage(pack.romCode);
    const followerTexts = fetchFollowerTexts(followerLang);
    const samples = offeredSamples(table);
    const stored = samples.length > 0 ? await storedSamples() : new Map();
    let samplesPending = stored.size > 0;
    let engineModule = null;

    let engine = null;
    const paused = new Set();
    // The game's sound output (game_audio.js), once the game starts.
    let gameAudio;
    const setPaused = (reason, on) => {
        if (on) paused.add(reason); else paused.delete(reason);
        engine?._WebPlatform_SetPaused(paused.size > 0 ? 1 : 0);
        gameAudio?.setPaused(paused.size > 0);
        applySpeed();
    };
    let speeds = loadSpeeds();
    let renderScale = loadRenderScale();
    let fastHeld = false;
    // Fast Forward latched by five quick taps on Play/Pause, until the next tap.
    let fastLatched = false;
    // Above 1.5x the game's own sound stops; the page plays its Fast Forward music instead.
    const fastMusic = new FastMusic();
    const applySpeed = () => {
        const speed = currentSpeed(speeds, fastHeld || fastLatched);
        engine?._WebPlatform_SetSpeed(speed);
        fastMusic.follow(engine && paused.size === 0 ? speed : 1);
    };
    // In full screen the phone stays awake until nothing has been pressed for five minutes.
    const screenAwake = new ScreenAwake();
    const input = new Input({
        onMask: (mask) => {
            engine?._WebInput_SetButtons(mask);
            screenAwake.poke();
        },
        onFast: (held) => {
            screenAwake.poke();
            fastHeld = held;
            applySpeed();
        },
    });

    // Quick save: copies of the engine's memory in three slots, off until the player turns it on.
    const bridge = new StateBridge();
    const quickSlots = new QuickSlots({ bridge, buildId: tableId });
    let quickOn = quickSaveEnabled();
    let toastTimer = 0;
    const toast = (message) => {
        ui.toast.textContent = message;
        ui.toast.hidden = false;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
            ui.toast.hidden = true;
        }, TOAST_MS);
    };
    const runQuick = async (kind, slot) => {
        if (!quickOn || !engine || bridge.busy) {
            return;
        }
        try {
            if (kind === 'save') {
                await quickSlots.save(slot);
                toast(`Saved to Slot ${slot}`);
            } else {
                toast((await quickSlots.load(slot)) ? `Loaded Slot ${slot}` : `Slot ${slot} is empty`);
            }
        } catch (error) {
            toast(error.message);
        }
    };
    const quickMenu = new QuickMenu({
        list: listSlots,
        onAction: runQuick,
        onOpenChange: (open) => {
            setPaused('quick-menu', open);
            if (open) touch?.release();
        },
    });

    const touch = isMobile() || hasTouchScreen()
        ? new TouchControls({
            root: ui.touch,
            input,
            onEditChange: (editing) => {
                setPaused('edit', editing);
                ui.toolbar.hidden = editing;
            },
            onQuickSave: () => quickMenu.open(),
        })
        : null;
    touch?.show(touch.visible);
    touch?.setQuickSave(quickOn);
    const sheet = new ControlsSheet({
        input,
        touch,
        speeds,
        onSpeeds: (next) => {
            speeds = next;
            applySpeed();
        },
        onOpenChange: (open) => {
            setPaused('sheet', open);
            if (open) touch?.release();
            if (!open) ui.canvas.focus();
        },
        onRemoveFiles: removeGameFiles,
        music: samples.length === 0 ? null : {
            size: samples.reduce((sum, sample) => sum + sample.size, 0),
            stored: () => hasAll(samples, stored),
            download: async (onProgress) => {
                const all = await downloadSamples(samples, onProgress);
                setMusicChoice('yes');
                for (const [sha1, bytes] of all) stored.set(sha1, bytes);
            },
            remove: async () => {
                await clearSamples();
                setMusicChoice('no');
                stored.clear();
            },
            restart: () => location.reload(),
        },
        graphics: {
            // Phones only: a computer draws the full picture.
            available: () => isMobile() && typeof engine?._WebPlatform_SetRenderScale === 'function',
            scale: () => renderScale,
            setScale: (scale) => {
                renderScale = scale;
                saveRenderScale(scale);
                engine._WebPlatform_SetRenderScale(scale);
            },
        },
        savedGames: {
            available: () => Boolean(engine?.FS),
            list: () => listSaves(engine.FS),
            download: (save) => downloadBlob(new Blob([readSave(engine.FS, save.path)]), save.name),
            check: async (file) => checkSaveFile(new Uint8Array(await file.arrayBuffer())),
            import: async (save, flash) => {
                await writeSave(engine.FS, save.path, flash);
                location.reload();
            },
        },
        quickSave: {
            enabled: () => quickOn,
            setEnabled: (on) => {
                quickOn = on;
                setQuickSaveEnabled(on);
                touch?.setQuickSave(on);
            },
            list: listSlots,
            download: async (slot) => {
                const record = await readSlot(slot);
                if (record) downloadBlob(slotFile(record), `bravely-emerald-quick-${slot}${FILE_EXTENSION}`);
            },
            import: async (slot, file) => {
                const record = await parseSlotFile(file, slot);
                if (record.buildId !== tableId) {
                    throw new Error('This quick save is from another version of the game and can’t be loaded here.');
                }
                await writeSlot(record);
            },
        },
    });
    // Shift+Option+1..3 saves and Shift+1..3 loads (Alt on Windows), while Quick Save is on and the
    // game is in front. Read before input.js, so these keys never reach the game.
    addEventListener('keydown', (event) => {
        const action = quickOn && !event.repeat && paused.size === 0 ? hotkeyAction(event) : null;
        if (action) {
            event.preventDefault();
            event.stopImmediatePropagation();
            runQuick(action.kind, action.slot);
        }
    }, { capture: true });

    ui.openSettings.addEventListener('click', () => sheet.open());
    const playButton = new PlayButton();
    ui.playPause.addEventListener('click', (event) => {
        const { paused: stopped, fast } = playButton.tap(event.timeStamp);
        fastLatched = fast;
        setPaused('button', stopped);
        const { icon, label } = playButton.look;
        ui.playPause.dataset.icon = icon;
        ui.playPause.setAttribute('aria-label', label);
        ui.playPause.title = icon === 'fast' ? 'Normal Speed' : `${label} (five quick taps: Fast Forward)`;
    });
    // Safari on iPhone has no Fullscreen API for a page; there the button would do nothing.
    ui.fullscreen.hidden = !document.fullscreenEnabled;
    ui.fullscreen.addEventListener('click', () => {
        if (document.fullscreenElement) {
            document.exitFullscreen();
        } else {
            ui.play.requestFullscreen?.().catch(() => {});
        }
        ui.canvas.focus();
    });
    // A finger held on the game must not open the browser's context menu (on Android that also
    // makes the phone vibrate).
    ui.play.addEventListener('contextmenu', (event) => event.preventDefault());
    // On a phone the first touch on the game also hides the browser's address bar (full screen).
    // Once only: a player who leaves full screen stays out. A touch's activation comes on release.
    if (isMobile() && document.fullscreenEnabled) {
        ui.play.addEventListener('pointerup', (event) => {
            if (event.pointerType === 'touch' && !document.fullscreenElement) {
                ui.play.requestFullscreen?.().catch(() => {});
            }
        }, { capture: true, once: true });
    }
    document.addEventListener('fullscreenchange', () => {
        ui.fullscreen.setAttribute('aria-label', document.fullscreenElement ? 'Exit Full Screen' : 'Full Screen');
    });
    addEventListener('keydown', (event) => {
        if (event.code === 'Escape' && !sheet.isOpen && !quickMenu.isOpen && !document.fullscreenElement) {
            event.preventDefault();
            sheet.open();
        }
    });
    document.addEventListener('visibilitychange', () => setPaused('hidden', document.hidden));

    let idleTimer = 0;
    const wake = () => {
        ui.toolbar.classList.remove('idle');
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => {
            if (!ui.toolbar.matches(':hover, :focus-within')) ui.toolbar.classList.add('idle');
        }, TOOLBAR_IDLE_MS);
    };
    // A mouse shows the toolbar as it moves. On a touch screen the on-screen controls never do, so
    // the toolbar fades while the player only uses them; a double tap away from them shows it, and
    // a third tap in a row hides it at once.
    const hideToolbar = () => {
        clearTimeout(idleTimer);
        ui.toolbar.classList.add('idle');
    };
    let lastTap = -Infinity;
    let taps = 0;
    ui.play.addEventListener('pointermove', (event) => {
        if (event.pointerType === 'mouse') wake();
    });
    ui.play.addEventListener('pointerdown', (event) => {
        if (event.pointerType === 'mouse' || event.target.closest?.('#toolbar')) {
            wake();
            return;
        }
        if (event.target.closest?.('[data-control]')) {
            return;
        }
        taps = event.timeStamp - lastTap <= DOUBLE_TAP_MS ? taps + 1 : 1;
        lastTap = event.timeStamp;
        if (taps === 2) {
            wake();
        } else if (taps === 3) {
            hideToolbar();
            taps = 0;
            lastTap = -Infinity;
        }
    });
    ui.play.addEventListener('pointerdown', () => screenAwake.poke());
    ui.toolbar.addEventListener('focusin', wake);

    show('playing', '');
    wake();
    input.start();
    ui.canvas.focus();
    // The game's sound plays from an AudioWorklet; without one the engine uses SDL's output.
    gameAudio = new GameAudio();
    try {
        await gameAudio.open();
        for (const type of ['pointerdown', 'keydown']) {
            addEventListener(type, () => gameAudio.resume(), { capture: true });
        }
        gameAudio.resume();
        gameAudio.setPaused(paused.size > 0);
    } catch {
        gameAudio.context?.close().catch(() => {});
        gameAudio = undefined;
    }
    const battleFade = new BattleFade(ui.battleFade);
    engine = await createEngine({
        gameAudio,
        canvas: ui.canvas,
        // The HD-2D engine says when it moves between the overworld, a battle and the Start menu.
        onScene: (scene) => {
            touch?.setScene(scene);
            battleFade.onScene(scene);
        },
        // Files the engine fetches next to itself (the 3D build's pokeemerald.data), found from
        // the engine's folder rather than the page's.
        locateFile: (path) => versioned(new URL(path, new URL(engineUrl, import.meta.url)).href, table.engine_sha1),
        print: () => {},
        printErr: () => {},
        preRun: [(module) => {
            fillHoles(module.HEAPU8, pack.assets);
            engineModule = module;
            // The game starts once its lines are in place (or did not come): it reads them once.
            module.addRunDependency?.('follower-texts');
            followerTexts.then((bytes) => {
                if (bytes && module.FS) installFollowerTexts(module.FS, followerLang, bytes);
            }).catch(() => {}).finally(() => module.removeRunDependency?.('follower-texts'));
        }],
        webStateService: (stack) => {
            // The downloaded instruments go in at the first frame: the game runs, so malloc is
            // safe, and no note has played yet.
            if (samplesPending && typeof engineModule?._malloc === 'function') {
                samplesPending = false;
                applySamples(engineModule, samples, stored);
            }
            bridge.service(stack);
        },
        onAbort: () => show('error', 'The game stopped. Reload the page to start again.'),
    });
    bridge.attach(engine);
    fitGameAspect(engine);
    bindCanvasScaling(ui.canvas);
    if (notice) {
        toast(notice);
    }
    engine._WebPlatform_SetPaused(paused.size > 0 ? 1 : 0);
    if (isMobile()) {
        engine._WebPlatform_SetRenderScale?.(renderScale);
    }
    engine._WebInput_SetButtons(Math.max(input.mask, 0));
    applySpeed();
    bindPerfLog(new PerfLog({
        engine: () => engine,
        gameAudio: () => gameAudio,
        state: () => ({ speed: currentSpeed(speeds, fastHeld || fastLatched), paused: [...paused].join(',') }),
        about: () => ({
            build: `${engineUrl} (engine ${table.engine_sha1?.slice(0, 12) ?? '?'}, ROM ${pack.romCode})`,
            settings: `speed ${speeds.game}x, fast ${speeds.fast}x | 3D resolution`
                + ` ${isMobile() ? `${renderScale}%` : 'full (computer)'} | touch controls`
                + ` ${touch?.visible ? 'on' : 'off'} | instruments ${samplesPending || stored.size ? 'downloaded' : 'ROM'}`,
        }),
    }));
}

function watchPicker(builds) {
    const take = async (file) => {
        if (!file) {
            return;
        }
        try {
            const { pack, build } = await importRom(file, builds);
            const problem = await offerMusic(build);
            await startGame(pack, build, problem);
        } catch (error) {
            show('error', error.message);
        }
    };
    ui.input.addEventListener('change', () => {
        const file = ui.input.files?.[0];
        ui.input.value = '';
        take(file);
    });
    for (const type of ['dragenter', 'dragover']) {
        ui.drop.addEventListener(type, (event) => {
            event.preventDefault();
            ui.drop.classList.add('drop--over');
        });
    }
    ui.drop.addEventListener('dragleave', () => ui.drop.classList.remove('drop--over'));
    ui.drop.addEventListener('drop', (event) => {
        event.preventDefault();
        ui.drop.classList.remove('drop--over');
        take(event.dataTransfer?.files?.[0]);
    });
}

async function start() {
    const builds = await loadBuilds();
    if (builds.length === 0) {
        show('no-table', 'This build has no offset table yet, so it can’t read a ROM. See docs/WEB_BUILD.md.');
        return;
    }
    // A pack from an earlier version of the site fits no engine served now: drop it (saves stay).
    await forgetStalePack(builds.map((build) => build.tableId));
    // The stored pack names the build it was made for: the dump the player chose last.
    for (const build of builds) {
        const pack = await loadPack(build.tableId);
        if (pack) {
            await startGame(pack, build);
            return;
        }
    }
    show('need-rom', 'To play, choose your own Pokémon Emerald ROM.');
    watchPicker(builds);
}

ui.forget.addEventListener('click', removeGameFiles);

start().catch((error) => show('error', error.message));
