#!/usr/bin/env python3
"""Makes the web build's offset table: where each converted game file lies in a Pokémon Emerald ROM.

Run it after tools/fetch_assets.sh and `make -f vita/assets.mk`, with your own dump:

    python3 tools/web/gen_offset_table.py --rom /path/to/emerald.gba --out web/offsets/emerald.json

For every converted file under graphics/, sound/ and data/ (.4bpp, .lz, .gbapal, .bin ...) it looks
for the file's exact bytes in the ROM. The table holds only the path, offset, length and SHA-1 of each
file found, no game data, so it can be published; the browser cuts the files out of the player's own
ROM with it (web/src/asset_pack.js). Files that are not in the ROM byte for byte are listed on stderr.

Original code for the web build (MIT).
"""

import argparse
import hashlib
import json
import pathlib
import sys

ROM_SIZE = 16 * 1024 * 1024
TABLE_FORMAT = 1
KNOWN_DUMPS = {"f3ae088181bf583e55daf962a92bb46f4f1d07b7": "USA/Europe 1.0"}
ASSET_DIRS = ("graphics", "sound", "data")
ASSET_SUFFIXES = {".1bpp", ".4bpp", ".8bpp", ".gbapal", ".lz", ".rl", ".bin", ".pcm"}
MISSING_SHOWN = 20


def check_header(rom: bytes) -> str:
    """Same checks as tools/fetch_assets.sh; returns the game code or exits with the reason."""
    if len(rom) != ROM_SIZE:
        sys.exit(f"not a Pokémon Emerald dump (size {len(rom)} bytes, expected 16 MB)")
    title = rom[0xA0:0xAC].rstrip(b"\0").decode("ascii", "replace")
    code = rom[0xAC:0xB0].decode("ascii", "replace")
    if title != "POKEMON EMER" or not code.startswith("BPE"):
        sys.exit(f"not a Pokémon Emerald dump (title '{title}', game code '{code}')")
    expected = (0 - (sum(rom[0xA0:0xBD]) + 0x19)) & 0xFF
    if expected != rom[0xBD]:
        sys.exit("the ROM header is damaged (checksum)")
    return code


def converted_files(root: pathlib.Path) -> list[pathlib.Path]:
    found = []
    for name in ASSET_DIRS:
        for path in (root / name).rglob("*"):
            if path.is_file() and path.suffix in ASSET_SUFFIXES:
                found.append(path)
    return sorted(found)


def build_table(rom: bytes, root: pathlib.Path) -> tuple[dict, list[str]]:
    code = check_header(rom)
    rom_sha1 = hashlib.sha1(rom).hexdigest()
    assets, missing = [], []
    for path in converted_files(root):
        data = path.read_bytes()
        relative = path.relative_to(root).as_posix()
        offset = rom.find(data) if data else -1
        if offset < 0:
            missing.append(relative)
            continue
        assets.append({
            "path": relative,
            "offset": offset,
            "length": len(data),
            "sha1": hashlib.sha1(data).hexdigest(),
        })
    table = {
        "format": TABLE_FORMAT,
        "rom_sha1": rom_sha1,
        "rom_label": KNOWN_DUMPS.get(rom_sha1, f"{code} ({rom_sha1[:8]})"),
        "assets": assets,
    }
    return table, missing


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--rom", required=True, type=pathlib.Path, help="your Pokémon Emerald dump")
    parser.add_argument("--root", default=pathlib.Path("."), type=pathlib.Path, help="repository root")
    parser.add_argument("--out", required=True, type=pathlib.Path, help="the JSON table to write")
    args = parser.parse_args()

    table, missing = build_table(args.rom.read_bytes(), args.root)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(json.dumps(table, indent=1) + "\n", encoding="utf-8")
    print(f"{len(table['assets'])} files found in the ROM ({table['rom_label']}), {len(missing)} not found")
    for relative in missing[:MISSING_SHOWN]:
        print(f"  not in the ROM byte for byte: {relative}", file=sys.stderr)


if __name__ == "__main__":
    main()
