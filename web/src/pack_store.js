// Keeps the extracted game-file pack in IndexedDB, so the ROM is asked for only once. The pack is
// tied to the offset table it was made with: a new table means a new extraction. The ROM itself is
// never stored. Runs on the page's main thread. Original code for the web build (MIT).

const DB_NAME = 'bravely-emerald';
const DB_VERSION = 1;
const STORE = 'packs';
const PACK_KEY = 'game-files';

function openDb() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = () => request.result.createObjectStore(STORE);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

async function withStore(mode, action) {
    const db = await openDb();
    try {
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, mode);
            const request = action(tx.objectStore(STORE));
            tx.oncomplete = () => resolve(request.result);
            tx.onerror = () => reject(tx.error);
            tx.onabort = () => reject(tx.error);
        });
    } finally {
        db.close();
    }
}

/**
 * Asks the browser not to evict the site's storage under pressure (it may say no).
 * @returns {Promise<boolean>} whether storage is persistent
 */
export async function requestPersistence() {
    if (!navigator.storage?.persist) {
        return false;
    }
    return (await navigator.storage.persisted()) || navigator.storage.persist();
}

/**
 * @param {string} tableId SHA-1 of the offset table the pack was made from
 * @param {string} romCode game code of the ROM (BPEE, BPES, ...)
 * @param {Map<string, Uint8Array>} assets
 */
export function savePack(tableId, romCode, assets) {
    const record = { tableId, romCode, savedAt: Date.now(), assets };
    return withStore('readwrite', (store) => store.put(record, PACK_KEY));
}

/**
 * @param {string} tableId the current offset table's SHA-1
 * @returns {Promise<{tableId: string, romCode: string, savedAt: number, assets: Map<string, Uint8Array>} | null>}
 *          the stored pack, or null when there is none or it was made from another table
 */
export async function loadPack(tableId) {
    const record = await withStore('readonly', (store) => store.get(PACK_KEY));
    if (!record || record.tableId !== tableId) {
        return null;
    }
    return record;
}

/** Deletes the stored pack; the next visit asks for the ROM again. */
export function clearPack() {
    return withStore('readwrite', (store) => store.delete(PACK_KEY));
}

/**
 * After a new version of the site, drops a stored pack that no build can use any more: its holes
 * are addresses in an engine that is gone, so it could only be filled into the wrong places. The
 * game's saves, quick saves and downloaded instruments are kept elsewhere and stay.
 * @param {string[]} tableIds the SHA-1s of the offset tables this version serves
 * @returns {Promise<boolean>} whether a stale pack was dropped
 */
export async function forgetStalePack(tableIds) {
    const record = await withStore('readonly', (store) => store.get(PACK_KEY));
    if (!record || tableIds.includes(record.tableId)) {
        return false;
    }
    await clearPack();
    return true;
}
