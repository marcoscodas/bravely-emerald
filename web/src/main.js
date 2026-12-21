// Page logic of the web build: loads the offset table, reuses the stored game-file pack when there
// is one, and otherwise asks for the ROM once, checks it, extracts the pack and stores it.
// Runs on the page's main thread. Original code for the web build (MIT).

import { checkEmeraldHeader, sha1Hex } from './rom_check.js';
import { extractAssets, validateTable } from './asset_pack.js';
import { clearPack, loadPack, requestPersistence, savePack } from './pack_store.js';

const TABLE_URL = 'offsets/emerald.json';

const ui = {
    status: document.getElementById('status'),
    picker: document.getElementById('rom-picker'),
    input: document.getElementById('rom-input'),
    ready: document.getElementById('ready'),
    readyDetail: document.getElementById('ready-detail'),
    forget: document.getElementById('forget'),
    progress: document.getElementById('progress'),
};

function show(state, message) {
    ui.status.dataset.state = state;
    ui.status.textContent = message;
    ui.picker.hidden = state !== 'need-rom' && state !== 'error';
    ui.ready.hidden = state !== 'ready';
    ui.progress.hidden = state !== 'extracting';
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

function showReady(pack) {
    const date = new Date(pack.savedAt).toLocaleString();
    ui.readyDetail.textContent = `${pack.assets.size} game files from your ROM (${pack.romCode}), saved ${date}.`;
    show('ready', 'Game files ready. You will not be asked for the ROM again in this browser.');
}

async function importRom(file, table, tableId) {
    const rom = new Uint8Array(await file.arrayBuffer());
    const header = checkEmeraldHeader(rom);
    if (!header.ok) {
        throw new Error(header.reason);
    }
    if ((await sha1Hex(rom)) !== table.rom_sha1) {
        throw new Error(`this dump (${header.code}) is not the one this build supports yet: ${table.rom_label}`);
    }
    show('extracting', 'Extracting the game files from your ROM...');
    const assets = await extractAssets(rom, table, (done, total) => {
        ui.progress.max = total;
        ui.progress.value = done;
    });
    await savePack(tableId, header.code, assets);
    await requestPersistence();
    return loadPack(tableId);
}

async function start() {
    const loaded = await loadTable();
    if (!loaded) {
        show('no-table', 'This build has no offset table yet, so it cannot read a ROM. See docs/WEB_BUILD.md.');
        return;
    }
    const { table, tableId } = loaded;
    const pack = await loadPack(tableId);
    if (pack) {
        showReady(pack);
        return;
    }
    show('need-rom', 'Pick your Pokémon Emerald dump. It stays in this browser and is read only once.');
    ui.input.addEventListener('change', async () => {
        const file = ui.input.files?.[0];
        ui.input.value = '';
        if (!file) {
            return;
        }
        try {
            showReady(await importRom(file, table, tableId));
        } catch (error) {
            show('error', error.message);
        }
    });
}

ui.forget.addEventListener('click', async () => {
    await clearPack();
    location.reload();
});

start().catch((error) => show('error', error.message));
