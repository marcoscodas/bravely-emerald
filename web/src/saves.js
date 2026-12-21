// The game's own save files, for the Settings sheet: lists them with their dates, downloads one as
// a .sav file and imports a .sav from another emulator or browser. The files live in the engine's
// /userdata folder, kept in IndexedDB; the page goes through the engine's file system so the
// engine's next write does not undo an import.
// Runs on the page's main thread. Original code for the web build (MIT).

/** A GBA flash save: 128 KiB in 32 sectors of 4 KiB. */
export const SAVE_SIZE = 0x20000;
const SECTOR_SIZE = 0x1000;
/** Every used sector ends its data with this word at 0xff8 (little endian 0x08012025). */
const SECTOR_SIGNATURE = [0x25, 0x20, 0x01, 0x08];
const SIGNATURE_OFFSET = 0xff8;
/** Some emulators add a real-time clock block after the flash; it is dropped on import. */
const MAX_TRAILER = 0x100;

/**
 * The save files the engine can use. The HD-2D build (its data mounted at /app0) has three save
 * slots, chosen in the game's own menu; the 2D build has one.
 * @returns {{path: string, label: string, name: string}[]}
 */
export function saveSlots(FS) {
    if (FS.analyzePath('/app0').exists) {
        return [1, 2, 3].map((n) => ({
            path: `/userdata/saves/pokeemerald${n === 1 ? '' : `_${n}`}.sav`,
            label: `Slot ${n}`,
            name: `bravely-emerald-slot-${n}.sav`,
        }));
    }
    return [{ path: '/userdata/pokeemerald.sav', label: 'Save File', name: 'bravely-emerald.sav' }];
}

/** Each slot with its file's date (ms) and size, or null when the slot has no file yet. */
export function listSaves(FS) {
    return saveSlots(FS).map((slot) => {
        let stat = null;
        try {
            stat = FS.stat(slot.path);
        } catch {
            stat = null;
        }
        return { ...slot, savedAt: stat ? new Date(stat.mtime).getTime() : null, size: stat?.size ?? 0 };
    });
}

/**
 * Checks a file the player picked and returns the 128 KiB flash it holds.
 * @param {Uint8Array} bytes
 * @returns {Uint8Array}
 */
export function checkSaveFile(bytes) {
    if (bytes.length < SAVE_SIZE || bytes.length > SAVE_SIZE + MAX_TRAILER) {
        throw new Error('This is not a Pokémon Emerald save: a save file is 128 KB.');
    }
    const flash = bytes.subarray(0, SAVE_SIZE);
    for (let sector = 0; sector < SAVE_SIZE; sector += SECTOR_SIZE) {
        const at = sector + SIGNATURE_OFFSET;
        if (SECTOR_SIGNATURE.every((byte, i) => flash[at + i] === byte)) {
            return flash;
        }
    }
    throw new Error('This file holds no Pokémon save.');
}

export function readSave(FS, path) {
    return FS.readFile(path);
}

/** Writes `flash` to `path` and waits until IndexedDB has it. */
export function writeSave(FS, path, flash) {
    const folder = path.slice(0, path.lastIndexOf('/'));
    if (!FS.analyzePath(folder).exists) {
        FS.mkdirTree(folder);
    }
    FS.writeFile(path, flash);
    return new Promise((resolve, reject) => {
        FS.syncfs(false, (error) => (error ? reject(error) : resolve()));
    });
}

/** Offers `blob` to the player as a downloaded file called `name`. */
export function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** "Dec 21, 4:31 PM", or "Empty" for null. */
export function formatDate(ms) {
    if (!ms) {
        return 'Empty';
    }
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(ms));
}
