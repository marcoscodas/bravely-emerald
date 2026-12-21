// Page logic of the web build: loads the offset table, reuses the stored game-file pack when there
// is one, and otherwise asks for the ROM once, checks it, extracts the pack and stores it. With the
// pack in place it starts the game engine and wires the player's controls, the saved games and
// Quick Save to it.
// Runs on the page's main thread. Original code for the web build (MIT).

import { checkEmeraldHeader, sha1Hex } from './rom_check.js';
import { isZip, romFromZip } from './rom_zip.js';
import { extractAssets, validateTable } from './asset_pack.js';
import { clearPack, loadPack, requestPersistence, savePack } from './pack_store.js';
import { currentSpeed, Input, loadSpeeds } from './input.js';
import { ControlsSheet } from './settings.js';
import { hasTouchScreen, isMobile, TouchControls } from './touch.js';
import { checkSaveFile, downloadBlob, listSaves, readSave, writeSave } from './saves.js';
import {
    FILE_EXTENSION, hotkeyAction, listSlots, parseSlotFile, QuickSlots, quickSaveEnabled, readSlot,
    setQuickSaveEnabled, slotFile, StateBridge, writeSlot,
} from './quick_state.js';
import { QuickMenu } from './quick_menu.js';

const TABLE_URL = 'offsets/emerald.json';
const ENGINE_URL = '../engine/pokeemerald.mjs';
const TOOLBAR_IDLE_MS = 2500;
const TOAST_MS = 2000;
const MEMORY_PREFIX = 'mem:';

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
    toolbar: document.getElementById('toolbar'),
    toast: document.getElementById('toast'),
    touch: document.getElementById('touch'),
    openSettings: document.getElementById('open-settings'),
    fullscreen: document.getElementById('fullscreen'),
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

async function loadTable() {
    const response = await fetch(TABLE_URL, { cache: 'no-cache' });
    if (!response.ok) {
        return null;
    }
    const text = await response.text();
    const table = JSON.parse(text);
    const problem = validateTable(table);
    if (problem) {
        throw new Error(problem);
    }
    return { table, tableId: await sha1Hex(new TextEncoder().encode(text)) };
}

async function importRom(file, table, tableId) {
    let rom = new Uint8Array(await file.arrayBuffer());
    if (isZip(rom)) {
        show('extracting', 'Opening the zip file…');
        ({ rom } = await romFromZip(rom));
    }
    const header = checkEmeraldHeader(rom);
    if (!header.ok) {
        throw new Error(header.reason);
    }
    if ((await sha1Hex(rom)) !== table.rom_sha1) {
        throw new Error(`this dump (${header.code}) is not the one this build supports yet: ${table.rom_label}`);
    }
    show('extracting', 'Reading the game files from your ROM…');
    const assets = await extractAssets(rom, table, (done, total) => {
        ui.progress.max = total;
        ui.progress.value = done;
    });
    await savePack(tableId, header.code, assets);
    await requestPersistence();
    return loadPack(tableId);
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
 * @param {string} tableId the offset table's SHA-1, which names this engine build
 */
async function startGame(pack, tableId) {
    show('loading', 'Starting the game…');
    let createEngine;
    try {
        ({ default: createEngine } = await import(ENGINE_URL));
    } catch {
        ui.readyDetail.textContent = `${pack.assets.size} game files from your ROM (${pack.romCode}) are saved in this browser.`;
        show('ready', 'The game engine isn’t built yet. See docs/WEB_BUILD.md to build it.');
        return;
    }

    let engine = null;
    const paused = new Set();
    const setPaused = (reason, on) => {
        if (on) paused.add(reason); else paused.delete(reason);
        engine?._WebPlatform_SetPaused(paused.size > 0 ? 1 : 0);
    };
    let speeds = loadSpeeds();
    let fastHeld = false;
    const applySpeed = () => engine?._WebPlatform_SetSpeed(currentSpeed(speeds, fastHeld));
    const input = new Input({
        onMask: (mask) => engine?._WebInput_SetButtons(mask),
        onFast: (held) => {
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
    ui.play.addEventListener('pointermove', wake);
    ui.play.addEventListener('pointerdown', wake);
    ui.toolbar.addEventListener('focusin', wake);

    show('playing', '');
    wake();
    input.start();
    ui.canvas.focus();
    engine = await createEngine({
        canvas: ui.canvas,
        // Files the engine fetches next to itself (the 3D build's pokeemerald.data), found from
        // the engine's folder rather than the page's.
        locateFile: (path) => new URL(path, new URL(ENGINE_URL, import.meta.url)).href,
        print: () => {},
        printErr: () => {},
        preRun: [(module) => fillHoles(module.HEAPU8, pack.assets)],
        webStateService: bridge.service,
        onAbort: () => show('error', 'The game stopped. Reload the page to start again.'),
    });
    bridge.attach(engine);
    fitGameAspect(engine);
    engine._WebPlatform_SetPaused(paused.size > 0 ? 1 : 0);
    engine._WebInput_SetButtons(Math.max(input.mask, 0));
    applySpeed();
}

function watchPicker(table, tableId) {
    const take = async (file) => {
        if (!file) {
            return;
        }
        try {
            await startGame(await importRom(file, table, tableId), tableId);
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
    const loaded = await loadTable();
    if (!loaded) {
        show('no-table', 'This build has no offset table yet, so it can’t read a ROM. See docs/WEB_BUILD.md.');
        return;
    }
    const { table, tableId } = loaded;
    const pack = await loadPack(tableId);
    if (pack) {
        await startGame(pack, tableId);
        return;
    }
    show('need-rom', 'To play, choose your own Pokémon Emerald ROM.');
    watchPicker(table, tableId);
}

ui.forget.addEventListener('click', removeGameFiles);

start().catch((error) => show('error', error.message));
