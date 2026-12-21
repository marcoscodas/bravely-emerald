// Takes the ROM out of a .zip, the way most dumps are kept, so the player can pick the archive as it
// is. Reads the zip's central directory and inflates the first .gba entry with the browser's own
// DecompressionStream: no library, nothing leaves the tab. Original code for the web build (MIT).

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const STORED = 0;
const DEFLATE = 8;

/** Whether the bytes start like a zip archive ("PK\3\4"). */
export function isZip(bytes) {
    return bytes.length >= 4 && new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true) === LOCAL_SIGNATURE;
}

function findEndOfDirectory(view) {
    // The end record is 22 bytes plus a comment of at most 65535 bytes.
    const lowest = Math.max(0, view.byteLength - 22 - 0xffff);
    for (let at = view.byteLength - 22; at >= lowest; at--) {
        if (view.getUint32(at, true) === EOCD_SIGNATURE) {
            return at;
        }
    }
    throw new Error('this zip file is damaged: its directory is missing');
}

async function inflate(data) {
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/**
 * Returns the bytes of the first .gba file in a zip archive.
 * @param {Uint8Array} bytes the whole archive
 * @returns {Promise<{name: string, rom: Uint8Array}>}
 */
export async function romFromZip(bytes) {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const end = findEndOfDirectory(view);
    const count = view.getUint16(end + 10, true);
    let at = view.getUint32(end + 16, true);
    const names = new TextDecoder();
    for (let i = 0; i < count; i++) {
        if (view.getUint32(at, true) !== CENTRAL_SIGNATURE) {
            throw new Error('this zip file is damaged: its directory is broken');
        }
        const flags = view.getUint16(at + 8, true);
        const method = view.getUint16(at + 10, true);
        const packedSize = view.getUint32(at + 20, true);
        const size = view.getUint32(at + 24, true);
        const nameLength = view.getUint16(at + 28, true);
        const extraLength = view.getUint16(at + 30, true);
        const commentLength = view.getUint16(at + 32, true);
        const localAt = view.getUint32(at + 42, true);
        const name = names.decode(bytes.subarray(at + 46, at + 46 + nameLength));
        at += 46 + nameLength + extraLength + commentLength;
        if (!/\.gba$/i.test(name) || name.endsWith('/')) {
            continue;
        }
        if (flags & 1) {
            throw new Error('this zip file is password-protected: unzip it and pick the .gba file');
        }
        if (view.getUint32(localAt, true) !== LOCAL_SIGNATURE) {
            throw new Error('this zip file is damaged');
        }
        const dataAt = localAt + 30 + view.getUint16(localAt + 26, true) + view.getUint16(localAt + 28, true);
        const packed = bytes.subarray(dataAt, dataAt + packedSize);
        let rom;
        if (method === STORED) {
            rom = packed.slice();
        } else if (method === DEFLATE) {
            rom = await inflate(packed);
        } else {
            throw new Error(`this zip file uses a compression this page can't read (method ${method}): unzip it and pick the .gba file`);
        }
        if (rom.length !== size) {
            throw new Error('this zip file is damaged: the .gba inside is incomplete');
        }
        return { name, rom };
    }
    throw new Error('this zip file has no .gba file in it');
}
