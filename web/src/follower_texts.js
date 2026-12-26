// What the following Pokémon says when you talk to it. The game reads its lines from
// followers/text/<language>.bin (src/follower_mon.c), which the web build leaves out with the rest of
// followers/: they are Nintendo's text. The game's source project publishes them, so the page
// downloads the file for the game's language from there (a pinned commit, checked against its git
// blob id), as it does the instruments, and puts it where the engine looks. Without it the game says
// one of six short lines of its own. Runs on the page's main thread. Original code (MIT).

import { gitBlobId } from './music.js';

export const FOLLOWER_TEXT_SOURCE = 'https://raw.githubusercontent.com/marcoscodas/bravely-emerald/'
    + '6ff13996f105ad3d28808e1c4f3fef5945825d5c/assets/followers/text/';
// The git blob ids of the files at that commit.
export const FOLLOWER_TEXT_BLOBS = Object.freeze({
    en: '23d5be93d09add54e5001ec75e1980c86f9711a2',
    es: '37ab94ba6c5385baad05b7593ec04aeb20c43139',
});
// Where the engine's app0: files are (the HD-2D data package's mount point).
export const FOLLOWER_TEXT_DIR = '/app0/followers/text';
const TIMEOUT_MS = 5000;

/** The game's language from the ROM's game code: BPES is the Spanish Emerald. */
export function followerLanguage(romCode) {
    return romCode === 'BPES' ? 'es' : 'en';
}

/**
 * Downloads the lines for a language and checks them. Resolves null when the file is unknown,
 * the network fails or is slow, or the bytes are not the expected ones: the game keeps its own.
 */
export async function fetchFollowerTexts(language, fetcher = fetch, timeoutMs = TIMEOUT_MS) {
    const blob = FOLLOWER_TEXT_BLOBS[language];
    if (!blob) {
        return null;
    }
    try {
        const response = await fetcher(`${FOLLOWER_TEXT_SOURCE}${language}.bin`, {
            signal: AbortSignal.timeout(timeoutMs),
        });
        if (!response.ok) {
            return null;
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        return (await gitBlobId(bytes)) === blob ? bytes : null;
    } catch {
        return null;
    }
}

/** Writes the lines where the engine reads them (app0:followers/text/<language>.bin). */
export function installFollowerTexts(FS, language, bytes) {
    FS.mkdirTree(FOLLOWER_TEXT_DIR);
    FS.writeFile(`${FOLLOWER_TEXT_DIR}/${language}.bin`, bytes);
}
