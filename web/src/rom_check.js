// Checks that a file is a Pokémon Emerald cartridge dump, with the same tests as
// tools/fetch_assets.sh: size, internal title, game code and header checksum, then SHA-1.
// Runs on the page's main thread. Original code for the web build (MIT).

export const ROM_SIZE = 16 * 1024 * 1024;

const TITLE_OFFSET = 0xa0;
const TITLE_LENGTH = 12;
const CODE_OFFSET = 0xac;
const CODE_LENGTH = 4;
const CHECKSUM_START = 0xa0;
const CHECKSUM_END = 0xbc;
const CHECKSUM_OFFSET = 0xbd;
const CHECKSUM_BIAS = 0x19;
const EXPECTED_TITLE = 'POKEMON EMER';
const CODE_PREFIX = 'BPE';

function readAscii(bytes, offset, length) {
    let text = '';
    for (let i = offset; i < offset + length; i++) {
        if (bytes[i] === 0) {
            break;
        }
        text += String.fromCharCode(bytes[i]);
    }
    return text;
}

/**
 * GBA header complement check: the byte at 0xBD makes the sum of 0xA0..0xBC, plus 0x19, end in 0.
 * @param {Uint8Array} bytes the whole ROM
 * @returns {boolean}
 */
export function headerChecksumOk(bytes) {
    let sum = 0;
    for (let i = CHECKSUM_START; i <= CHECKSUM_END; i++) {
        sum += bytes[i];
    }
    const expected = (0 - (sum + CHECKSUM_BIAS)) & 0xff;
    return expected === bytes[CHECKSUM_OFFSET];
}

/**
 * Checks size, title, game code and header checksum. Reads nothing else from the ROM.
 * @param {Uint8Array} bytes the whole file
 * @returns {{ok: true, code: string} | {ok: false, reason: string}}
 */
export function checkEmeraldHeader(bytes) {
    if (bytes.length !== ROM_SIZE) {
        return { ok: false, reason: `not a Pokémon Emerald dump (size ${bytes.length} bytes, expected 16 MB)` };
    }
    const title = readAscii(bytes, TITLE_OFFSET, TITLE_LENGTH);
    if (title !== EXPECTED_TITLE) {
        return { ok: false, reason: `not a Pokémon Emerald dump (title '${title}')` };
    }
    const code = readAscii(bytes, CODE_OFFSET, CODE_LENGTH);
    if (code.length !== CODE_LENGTH || !code.startsWith(CODE_PREFIX)) {
        return { ok: false, reason: `not a Pokémon Emerald dump (game code '${code}')` };
    }
    if (!headerChecksumOk(bytes)) {
        return { ok: false, reason: 'the ROM header is damaged (checksum)' };
    }
    return { ok: true, code };
}

/**
 * @param {Uint8Array} bytes
 * @returns {Promise<string>} lowercase hex SHA-1
 */
export async function sha1Hex(bytes) {
    const digest = await crypto.subtle.digest('SHA-1', bytes);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}
