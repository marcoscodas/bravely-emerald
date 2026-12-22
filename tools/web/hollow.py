#!/usr/bin/env python3
"""Builds the publishable browser engine: the game's code with holes where its data goes.

Every byte the game takes from its data files (INCBIN in C, .incbin in the data .s files, and the
songs made from the .mid files) is also in the ROM, byte for byte, because the decompilation
rebuilds the original ROM. So the engine is compiled with each of those byte ranges replaced by a
hole of the same size, and the browser fills the holes from the player's own ROM at start-up.

Each hole starts with an 8-byte marker (the build's MAGIC + the hole's id, masked per build);
holes too small for a marker carry
a symbol instead and are found in the link map. A hole's id comes from the bytes it stands for, so
equal data gives equal holes. The steps:

    hollow.py c   SEED IN.i SRC OUT.i OUT_DATA.s HOLES.json  # C, after cpp, before preproc
    hollow.py asm SEED IN.s SRC OUT.s HOLES.json    # data .s, after preproc: .incbin -> hole
    hollow.py text SEED OVERLAY OUT_DIR HOLES.json  # language overlay: its text lists -> holes
    (elf2wasm_data.py convert ... --hollow HOLES.json KEY SEED)  # songs: all but the pointers
    hollow.py table A.wasm A.map B.wasm B.map ROM HOLES_DIR OUT.wasm OUT_TABLE.json
    hollow.py rom-samples ROM SOUND_DATA.s OUT_DIR             # see rom_samples()
    hollow.py samples A.wasm A.map B.wasm B.map SOUND_DATA.s MANIFEST TABLE.json  # see offer_samples()

The engine is built twice, with the holes holding two different pseudo-random fillers (seeds a and
b). `table` checks that the two builds have the same code and the same memory outside the holes,
so the code does not depend on what the holes hold; then it finds each hole's bytes in the ROM,
clears the holes and writes the engine and the offset table the page uses (web/src/asset_pack.js
format 1: entries named "mem:<address>"). Random fillers rather than zeros keep the compiler from
treating the holes as a special case (all-zero arrays are laid out and optimized differently).

Original code for the web build (MIT).
"""

import hashlib
import json
import os
import pathlib
import shutil
import re
import struct
import sys

# Each build marks its holes differently, in every byte, so a marker byte that the compiler copies
# into the code (as it did with the first letter of a Spanish text) makes the two builds' code
# differ, and `table` refuses the engine instead of shipping that byte.
MAGIC = {"a": b"\xb7\xe3\x0d\x1e", "b": b"\x48\x1c\xf2\xe1"}
ID_MASK = {"a": 0, "b": 0xFFFFFFFF}
MARKER_SIZE = 8
TABLE_FORMAT = 1
ROM_SIZE = 16 * 1024 * 1024
KNOWN_DUMPS = {"f3ae088181bf583e55daf962a92bb46f4f1d07b7": "USA/Europe 1.0",
               "fe1558a3dcb0360ab558969e09b690888b846dd9": "Spain 1.0"}
# A whole array defined by INCBIN: `static const u16 sName[] = INCBIN_U16("a", "b");`.
INCBIN_ARRAY = re.compile(
    r"^(?P<lead>[ \t]*)(?P<decl>(?:(?:static|const|__attribute__\(\(aligned\(\d+\)\)\))\s+)*"
    r"(?P<type>[us](?:8|16|32))\s+(?:const\s+)?(?:__attribute__\(\(aligned\(\d+\)\)\)\s+)?"
    r"(?P<name>\w+)\s*(?P<dims>(?:\[[^\]\n]*\])+)\s*(?:__attribute__\(\(aligned\(\d+\)\)\)\s*)?)"
    r"=\s*INCBIN_(?P<sign>[US])(?P<bits>8|16|32)\s*\((?P<files>(?:\s*\"[^\"\n]*\"\s*,?)+)\)\s*;",
    re.M)
DIM_EXPR = re.compile(r"[0-9a-fA-FxX\s()+*/-]*")
INCBIN_C = re.compile(r"\bINCBIN_([US])(8|16|32)\s*\(((?:\s*\"[^\"\n]*\"\s*,?)+)\)")
INCBIN_ASM = re.compile(r'^(\s*)\.incbin\s+"([^"]+)"\s*$', re.M)
C_DECLARATOR = re.compile(r"(\w+)\s*\[[^\]]*\]\s*=\s*$")


def game_file(path: str) -> str:
    """A data file as the build reads it: the language overlay's copy first (WEB_OVERLAY, as
    preproc -O does), then the tree's own."""
    overlay = os.environ.get("WEB_OVERLAY")
    if overlay and not os.path.isabs(path) and os.path.isfile(os.path.join(overlay, path)):
        return os.path.join(overlay, path)
    return path


def hole_id(data: bytes) -> int:
    return int.from_bytes(hashlib.sha1(data).digest()[:4], "little")


def filler(seed: str, ident: int, size: int) -> bytes:
    """Pseudo-random bytes, different for each seed: what a hole holds while it is compiled."""
    out, block = bytearray(), 0
    while len(out) < size:
        out += hashlib.sha256(f"{seed}:{ident}:{block}".encode()).digest()
        block += 1
    return bytes(out[:size])


def hole_bytes(ident: int, size: int, seed: str) -> bytes:
    """What the engine holds in place of the data while it is built: the marker, then filler."""
    if size < MARKER_SIZE:
        return filler(seed, ident, size)
    return marker(seed, ident) + filler(seed, ident, size - MARKER_SIZE)


def marker(seed: str, ident: int) -> bytes:
    """A hole's marker in build SEED: that build's MAGIC, then the id masked with its ID_MASK."""
    return MAGIC[seed] + struct.pack("<I", ident ^ ID_MASK[seed])


def write_holes(path: str, holes: list[dict]) -> None:
    pathlib.Path(path).parent.mkdir(parents=True, exist_ok=True)
    pathlib.Path(path).write_text(json.dumps(holes, indent=0) + "\n")


# --------------------------------------------------------------------------- C

def hollow_c(text: str, src: str, seed: str) -> tuple[str, str, list[dict]]:
    """Whole INCBIN arrays become extern declarations of data defined in OUT_DATA.s, so the
    compiler cannot see their contents and fold them into the code (it does: an unrolled loop
    over a tilemap stores its values as constants). Other INCBINs (inside larger initializers)
    become holes in place, which the a/b check covers."""
    holes, data_lines, externs = [], [], {}

    def extern(match: re.Match) -> str:
        width = int(match.group("bits")) // 8
        paths = [game_file(p) for p in re.findall(r'"([^"]*)"', match.group("files"))]
        data = b"".join(pathlib.Path(p).read_bytes() for p in paths)
        dims = re.findall(r"\[([^\]]*)\]", match.group("dims"))
        try:
            inner = 1
            for dim in dims[1:]:
                if not DIM_EXPR.fullmatch(dim):
                    raise ValueError(dim)
                inner *= int(eval(dim, {"__builtins__": {}}))  # digits and arithmetic only
        except (ValueError, SyntaxError):
            return match.group(0)
        if not data or len(data) % (width * inner):
            return match.group(0)
        ident = hole_id(data)
        is_static = re.search(r"\bstatic\b", match.group("decl")) is not None
        # A static array gets a name of its own (several files use the same static names); a
        # global one keeps its name, which other files refer to.
        symbol = (f"__web_data_{ident:08x}_{hashlib.sha1(f'{src}:{len(holes)}'.encode()).hexdigest()[:8]}"
                  if is_static else match.group("name"))
        hole = {"id": ident, "size": len(data), "files": paths}
        if len(data) < MARKER_SIZE:
            hole["symbol"] = symbol
        holes.append(hole)
        aligned = re.findall(r"aligned\((\d+)\)", match.group("decl"))
        align = max([4] + [int(a) for a in aligned])
        content = hole_bytes(ident, len(data), seed)
        data_lines.extend([f'\t.section .rodata.{symbol},"",@', f"\t.globl {symbol}",
                           f"\t.p2align {align.bit_length() - 1}", f"{symbol}:"])
        data_lines.extend("\t.byte " + ",".join(map(str, content[i:i + 64])) for i in range(0, len(data), 64))
        data_lines.append(f"\t.size {symbol}, {len(data)}")
        outer = len(data) // (width * inner)
        decl = re.sub(r"\bstatic\s+", "", match.group("decl"))
        decl = decl.replace(match.group("dims"), f"[{outer}]" + "".join(f"[{d}]" for d in dims[1:]), 1)
        label = f' __asm__("{symbol}")' if is_static else ""
        externs[match.group("name")] = f'extern {decl.rstrip()}{label};'
        return match.group("lead") + externs[match.group("name")]

    text = INCBIN_ARRAY.sub(extern, text)
    if externs:
        # A forward declaration (`static const u8 sTiles[];`) must carry the same symbol, or the
        # uses before the definition would refer to a static that is never defined.
        forward = re.compile(r"^([ \t]*)(?:static\s+)?(?:const\s+)?[us](?:8|16|32)\s+(?:const\s+)?"
                             r"(" + "|".join(map(re.escape, externs)) + r")\s*\[\s*\]\s*;", re.M)
        text = forward.sub(lambda m: m.group(1) + externs[m.group(2)], text)

    def replace(match: re.Match) -> str:
        signed, bits = match.group(1) == "S", int(match.group(2))
        paths = [game_file(p) for p in re.findall(r'"([^"]*)"', match.group(3))]
        data = b"".join(pathlib.Path(p).read_bytes() for p in paths)
        size = len(data)
        width = bits // 8
        if size % width:
            sys.exit(f"{src}: {paths} is {size} bytes, not a multiple of {width}")
        ident = hole_id(data)
        hole = {"id": ident, "size": size, "files": paths}
        if 0 < size < MARKER_SIZE:
            declarator = C_DECLARATOR.search(text[:match.start()].rsplit(";", 1)[-1].rsplit("}", 1)[-1])
            if not declarator:
                sys.exit(f"{src}: a {size}-byte INCBIN needs to be a whole array to be found: {paths}")
            hole["symbol"] = declarator.group(1)
        holes.append(hole)
        fmt = {1: "b", 2: "h", 4: "i"}[width]
        fmt = fmt if signed else fmt.upper()
        values = struct.unpack(f"<{size // width}{fmt}", hole_bytes(ident, size, seed))
        suffix = "" if signed else "u"
        return "{" + ",".join(f"{v}{suffix}" for v in values) + "}"

    text = INCBIN_C.sub(replace, text)
    return text, "\n".join(data_lines) + "\n", holes


# --------------------------------------------------------------------------- data .s

def hollow_asm(text: str, src: str, seed: str) -> tuple[str, list[dict]]:
    holes = []

    def replace(match: re.Match) -> str:
        indent, path = match.group(1), game_file(match.group(2))
        data = pathlib.Path(path).read_bytes()
        size = len(data)
        ident = hole_id(data)
        hole = {"id": ident, "size": size, "files": [path]}
        lines = []
        if 0 < size < MARKER_SIZE:
            hole["symbol"] = f"__web_hole_{ident:08x}_{hashlib.sha1(f'{src}:{len(holes)}'.encode()).hexdigest()[:8]}"
            lines += [f"{indent}.global {hole['symbol']}", f"{hole['symbol']}:"]
        holes.append(hole)
        content = hole_bytes(ident, size, seed)
        for i in range(0, size, 64):
            lines.append(f"{indent}.byte " + ",".join(str(b) for b in content[i:i + 64]))
        return "\n".join(lines)

    return INCBIN_ASM.sub(replace, text), holes


# --------------------------------------------------------------------------- language overlay text

# The language overlay (tools/l10n/stage_spanish.py) holds the game's text read from the player's
# ROM, already encoded: `{0xCA,0xD5,...}` in C and `.byte 0xCA,0xD5,...` in the data files. Each
# such list that holds the end mark (0xFF) becomes a hole, so the published engine holds none of
# that text either. Lists under TEXT_MIN bytes (a letter and the end mark) stay: too short to find
# again without a marker. So do lists without the end mark: those are tables of characters (the
# naming screen's keyboard rows, the digits), which the compiler folds into the code that reads
# them, and they hold no text.
TEXT_C = re.compile(r"\{(0x[0-9A-Fa-f]{2}(?:,0x[0-9A-Fa-f]{2})+)\}")
TEXT_ASM = re.compile(r"^([ \t]*\.byte[ \t]+)(0x[0-9A-Fa-f]{2}(?:,0x[0-9A-Fa-f]{2})+)([ \t]*)$", re.M)
TEXT_SUFFIXES = (".c", ".h", ".s", ".inc")
TEXT_MIN = 4
TEXT_END = 0xFF
# C arrays that hold the end mark but are character tables too, which the code reads at fixed
# places: the naming screen's alphabet (A-Z, a-z, "!"). The build stops when one is missed (`table`).
TEXT_KEEP = {"sText_AlphabetUpperLower"}
C_ARRAY_NAME = re.compile(r"(\w+)\s*(?:\[[^\]\n]*\]\s*)+=\s*$")


def text_bytes(ident: int, size: int, seed: str) -> bytes:
    """A text hole while it is built: the marker when it fits, otherwise filler alone (found by
    its filler, which differs in the two builds)."""
    return hole_bytes(ident, size, seed) if size >= MARKER_SIZE else filler(seed, ident, size)


def hollow_text(text: str, src: str, seed: str, holes: dict) -> str:
    def swap(listed: str) -> str | None:
        data = bytes(int(x, 16) for x in listed.split(","))
        if len(data) < TEXT_MIN or TEXT_END not in data:
            return None
        ident = hole_id(data)
        holes.setdefault(ident, {"id": ident, "size": len(data), "data": data.hex(), "source": src,
                                 **({} if len(data) >= MARKER_SIZE else {"pattern": True})})
        return ",".join(f"0x{b:02X}" for b in text_bytes(ident, len(data), seed))

    def c_list(match: re.Match) -> str:
        name = C_ARRAY_NAME.search(text, text.rfind("\n", 0, match.start()) + 1, match.start())
        if name and name.group(1) in TEXT_KEEP:
            return match.group(0)
        new = swap(match.group(1))
        return match.group(0) if new is None else "{" + new + "}"

    def asm_list(match: re.Match) -> str:
        new = swap(match.group(2))
        return match.group(0) if new is None else match.group(1) + new + match.group(3)

    text = TEXT_C.sub(c_list, text) if src.endswith((".c", ".h")) else text
    return TEXT_ASM.sub(asm_list, text) if src.endswith((".s", ".inc")) else text


def stage_text(seed: str, overlay: str, out: str, holes_path: str) -> None:
    """Copies the overlay to OUT with every text list turned into a hole (same size). A file whose
    copy would not change is left alone, so the build redoes only what changed."""
    src_root, out_root, holes = pathlib.Path(overlay), pathlib.Path(out), {}
    for path in sorted(src_root.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(src_root).as_posix()
        target = out_root / rel
        target.parent.mkdir(parents=True, exist_ok=True)
        if path.suffix in TEXT_SUFFIXES:
            text = path.read_text(errors="surrogateescape")
            content = hollow_text(text, rel, seed, holes).encode("utf-8", "surrogateescape")
        else:
            content = path.read_bytes()
        if not target.is_file() or target.read_bytes() != content:
            target.write_bytes(content)
    write_holes(holes_path, list(holes.values()))
    print(f"{len(holes)} text holes ({sum(h['size'] for h in holes.values())} bytes) in {out}")


# --------------------------------------------------------------------------- sound samples

SAMPLE_INCBIN = re.compile(r'(\.incbin\s+")(sound/direct_sound_samples/[^"]+\.bin)(")')
SAMPLE_HEADER = 16


SAMPLE_SEARCH = 4 * 1024 * 1024


def sample_length(header: bytes) -> int:
    """A sample's length in the ROM from its header: 16 bytes, then size + 1 bytes of PCM."""
    return SAMPLE_HEADER + int.from_bytes(header[12:16], "little") + 1


def plausible_sample(header: bytes) -> bool:
    kind, flags, size = header[0:2], header[2:4], int.from_bytes(header[12:16], "little")
    return kind in (b"\0\0", b"\1\0") and flags in (b"\0\0", b"\0\x40") and 0 < size < SAMPLE_SEARCH


def chain(rom: bytes, at: int, count: int) -> list[tuple[int, int]] | None:
    """Where `count` consecutive samples lie when the first is at `at` (or near, 4-aligned)."""
    spans = []
    for _ in range(count):
        at = (at + 3) & ~3
        header = rom[at:at + SAMPLE_HEADER]
        if not plausible_sample(header):
            return None
        spans.append((at, at + sample_length(header)))
        at = spans[-1][1]
    return spans


def rom_samples(rom: bytes, text: str, out_dir: pathlib.Path) -> tuple[str, int]:
    """Points sound_data.s at the ROM's own instrument samples where the downloaded ones differ.

    The downloaded samples are partly re-recorded at a higher rate, so those are not in the ROM.
    The ROM lays the samples out in sound_data.s order, each 4-byte aligned, so each one that
    differs is read where the previous one ends; the chain must land exactly on the next sample
    that is found as is. The engine then plays the ROM's own samples."""
    paths = [p for _, p, _ in SAMPLE_INCBIN.findall(text)]
    found = [rom.find(pathlib.Path(p).read_bytes()) for p in paths]
    replaced = {}
    i = 0
    while i < len(paths):
        if found[i] >= 0:
            i += 1
            continue
        first = i
        while i < len(paths) and found[i] < 0:
            i += 1
        count, target = i - first, found[i] if i < len(paths) else None
        if first > 0:
            spans = chain(rom, found[first - 1] + len(pathlib.Path(paths[first - 1]).read_bytes()), count)
            if spans is None or (target is not None and (spans[-1][1] + 3) & ~3 != target):
                sys.exit(f"the ROM's samples from {paths[first]} on do not line up after the one before")
        elif target is not None:
            # Nothing found before: try starts back from the next sample found, nearest first.
            spans = next((c for start in range(target - 4, max(0, target - SAMPLE_SEARCH), -4)
                          if (c := chain(rom, start, count)) and (c[-1][1] + 3) & ~3 == target), None)
            if spans is None:
                sys.exit(f"the ROM's samples before {paths[i]} were not found")
        else:
            sys.exit("no instrument sample is in the ROM as is: is this the right ROM?")
        for path, span in zip(paths[first:i], spans):
            replaced[path] = span
    out_dir.mkdir(parents=True, exist_ok=True)
    for path, (start, end) in replaced.items():
        (out_dir / pathlib.Path(path).name).write_bytes(rom[start:end])

    def point(match: re.Match) -> str:
        path = match.group(2)
        if path not in replaced:
            return match.group(0)
        return match.group(1) + (out_dir / pathlib.Path(path).name).as_posix() + match.group(3)

    return SAMPLE_INCBIN.sub(point, text), len(replaced)


SAMPLE_LABEL = re.compile(r'^(DirectSoundWaveData_\w+):[^\n]*\n\s*\.incbin\s+"[^"]*/rom_samples/(\w+)\.bin"', re.M)


def offer_samples(a_path, a_map, b_path, b_map, sound_data, manifest, table_path) -> None:
    """Adds to the table the instrument samples the page may swap for the downloaded ones (see
    web/src/music.js): those rom_samples() took from the ROM because the downloaded file differs.
    For each, the .aif the player's browser downloads (path, git blob id from the asset manifest, as
    tools/fetch_assets.sh checks it, and size), the ROM sample's address in the engine, and every address
    that holds that address (the instruments that play it). Those are found in both builds and must
    agree, so filler bytes that happen to look like an address do not count."""
    blobs = {}
    for line in pathlib.Path(manifest).read_text().splitlines():
        parts = line.split()
        if len(parts) == 2:
            blobs[parts[1]] = parts[0]
    images = [memory_image(pathlib.Path(p).read_bytes()) for p in (a_path, b_path)]
    maps = [map_symbols(pathlib.Path(m).read_text()) for m in (a_map, b_map)]
    samples = []
    for label, name in SAMPLE_LABEL.findall(pathlib.Path(sound_data).read_text()):
        path = f"sound/direct_sound_samples/{name}.aif"
        at = maps[0].get(label)
        if at is None or maps[1].get(label) != at:
            sys.exit(f"{label} is not in both link maps at the same address")
        if path not in blobs or not pathlib.Path(path).is_file():
            sys.exit(f"{path} is not in the asset manifest or not downloaded")
        needle = struct.pack("<I", at)
        pointers, found = [], images[0].find(needle)
        while found >= 0:
            if images[1][found:found + 4] == needle:
                pointers.append(found)
            found = images[0].find(needle, found + 1)
        if not pointers:
            sys.exit(f"nothing in the engine points at {label}")
        samples.append({"name": name, "path": path, "blob": blobs[path],
                        "size": pathlib.Path(path).stat().st_size, "at": at, "pointers": pointers})
    table = json.loads(pathlib.Path(table_path).read_text())
    table["samples"] = samples
    pathlib.Path(table_path).write_text(json.dumps(table, separators=(",", ":")) + "\n")
    print(f"{len(samples)} instrument samples the page may swap "
          f"({sum(s['size'] for s in samples)} bytes to download, {sum(len(s['pointers']) for s in samples)} pointers)")


# --------------------------------------------------------------------------- wasm module

def leb(data: bytes, pos: int) -> tuple[int, int]:
    result, shift = 0, 0
    while True:
        b = data[pos]
        pos += 1
        result |= (b & 0x7F) << shift
        shift += 7
        if b < 0x80:
            return result, pos


def wasm_sections(data: bytes) -> list[tuple[int, int, int]]:
    """(id, payload start, payload end) of each section."""
    if data[:4] != b"\0asm":
        sys.exit("not a wasm module")
    pos, out = 8, []
    while pos < len(data):
        sid = data[pos]
        size, start = leb(data, pos + 1)
        out.append((sid, start, start + size))
        pos = start + size
    return out


def data_segments(data: bytes) -> list[tuple[int, int, int]]:
    """(memory address, payload start, length) of each active data segment."""
    segments = []
    for sid, start, _ in wasm_sections(data):
        if sid != 11:
            continue
        count, pos = leb(data, start)
        for _ in range(count):
            flags, pos = leb(data, pos)
            if flags == 2:
                _, pos = leb(data, pos)
            elif flags != 0:
                sys.exit("passive data segments are not supported")
            if data[pos] != 0x41:
                sys.exit("a data segment's offset is not an i32.const")
            address, pos = leb(data, pos + 1)  # small positive addresses: plain LEB is enough
            if data[pos] != 0x0B:
                sys.exit("a data segment's offset is not a single i32.const")
            length, pos = leb(data, pos + 1)
            segments.append((address, pos, length))
            pos += length
    return segments


def memory_image(data: bytes) -> bytearray:
    segments = data_segments(data)
    image = bytearray(max(a + n for a, _, n in segments))
    for address, start, length in segments:
        image[address:address + length] = data[start:start + length]
    return image


def code_sections(data: bytes) -> bytes:
    """Every section but the data: what the data's contents must not change."""
    return b"".join(data[s:e] for sid, s, e in wasm_sections(data) if sid not in (11, 12))


def map_symbols(map_text: str) -> dict[str, int]:
    """Data symbol -> address, from wasm-ld's --Map output."""
    symbols = {}
    for line in map_text.splitlines():
        parts = line.split()
        if len(parts) >= 3 and re.fullmatch(r"[0-9a-f]+", parts[0]) and re.fullmatch(r"[0-9a-f]+", parts[1]):
            symbols.setdefault(parts[-1], int(parts[0], 16))
    return symbols


# --------------------------------------------------------------------------- the table

def real_bytes(hole: dict) -> bytes:
    if "data" in hole:
        return bytes.fromhex(hole["data"])
    return b"".join(pathlib.Path(p).read_bytes() for p in hole["files"])


def runs_of(hole: dict) -> list[tuple[int, int]]:
    """The byte ranges of a hole that come from the ROM (songs leave their pointers out)."""
    return [tuple(r) for r in hole.get("runs", [[0, hole["size"]]])]


def find_in_rom(rom: bytes, data: bytes, runs: list[tuple[int, int]], cache: dict) -> int:
    """ROM offset where the hole's bytes lie (only its runs are compared), or -1."""
    key = (data, tuple(runs))
    if key in cache:
        return cache[key]
    anchor_start, anchor_len = max(runs, key=lambda r: r[1])
    anchor = data[anchor_start:anchor_start + anchor_len]
    found, at = -1, rom.find(anchor)
    while at >= 0:
        base = at - anchor_start
        if base >= 0 and base + len(data) <= len(rom) and all(
                rom[base + s:base + s + n] == data[s:s + n] for s, n in runs):
            found = base
            break
        at = rom.find(anchor, at + 1)
    cache[key] = found
    return found


def first_moved_symbol(hollow_map: str, full_map: str) -> str:
    """The lowest data symbol that lies elsewhere in the two engines, to say what to look at."""
    hollow, full = map_symbols(hollow_map), map_symbols(full_map)
    moved = [(address, name) for name, address in full.items()
             if name in hollow and hollow[name] != address and not name.startswith(".")]
    if not moved:
        return "no data symbol moved"
    address, name = min(moved)
    return f"first data symbol that moved: {name} ({address:#x} with the data, {hollow[name]:#x} with holes)"


def locate(wasm: bytes, map_text: str, holes: dict, by_symbol: dict, seed: str) -> list[tuple[int, dict]]:
    """Where each hole landed in build SEED: markers in the data segments, symbols in the link map."""
    placed = []
    for address, start, length in data_segments(wasm):
        payload = wasm[start:start + length]
        at = payload.find(MAGIC[seed])
        while at >= 0:
            if at + MARKER_SIZE <= length:
                ident = struct.unpack_from("<I", payload, at + 4)[0] ^ ID_MASK[seed]
                if ident in holes:
                    placed.append((address + at - holes[ident].get("marker_at", 0), holes[ident]))
            at = payload.find(MAGIC[seed], at + 1)
    symbols = map_symbols(map_text)
    for name, hole in by_symbol.items():
        if name in symbols:
            placed.append((symbols[name] - hole.get("symbol_at", 0), hole))
    return sorted(placed, key=lambda p: p[0])


def locate_patterns(image_a: bytes, image_b: bytes, patterns: dict) -> list[tuple[int, dict]]:
    """Holes too small for a marker and without a symbol (short text): every place where build a
    holds the hole's filler a and build b, at the same address, its filler b."""
    placed = []
    for hole in patterns.values():
        mine, other = (filler(seed, hole["id"], hole["size"]) for seed in ("a", "b"))
        at = image_a.find(mine)
        while at >= 0:
            if image_b[at:at + len(other)] == other:
                placed.append((at, hole))
            at = image_a.find(mine, at + 1)
    return placed


def clear(wasm: bytearray, spans: list[tuple[int, int]]) -> None:
    """Zeroes memory ranges [address, address + length) in the module's data segments."""
    for address, start, length in data_segments(bytes(wasm)):
        for at, size in spans:
            lo, hi = max(at, address), min(at + size, address + length)
            if lo < hi:
                wasm[start + lo - address:start + hi - address] = bytes(hi - lo)


def build_table(a_path, a_map, b_path, b_map, rom_path, holes_dir, out_wasm, out_table) -> None:
    a, b = bytearray(pathlib.Path(a_path).read_bytes()), bytearray(pathlib.Path(b_path).read_bytes())
    a_map_text, b_map_text = pathlib.Path(a_map).read_text(), pathlib.Path(b_map).read_text()
    rom = pathlib.Path(rom_path).read_bytes()
    if len(rom) != ROM_SIZE:
        sys.exit(f"{rom_path} is not a 16 MB ROM")
    holes, by_symbol, patterns = {}, {}, {}
    for sidecar in sorted(pathlib.Path(holes_dir).rglob("*.json")):
        for hole in json.loads(sidecar.read_text()):
            if "symbol" in hole:
                by_symbol[hole["symbol"]] = hole
                continue
            if hole.get("pattern"):
                patterns[hole["id"]] = hole
                continue
            known = holes.get(hole["id"])
            if known and (real_bytes(known), runs_of(known)) != (real_bytes(hole), runs_of(hole)):
                sys.exit(f"two different holes share the id {hole['id']:08x}")
            holes[hole["id"]] = hole

    # The check: built with two different fillers, the engines must be the same but for the holes.
    # Then the code does not depend on what the holes hold, and the ROM's bytes can go in them.
    if code_sections(bytes(a)) != code_sections(bytes(b)):
        sys.exit("the engine's code depends on what its holes hold: "
                 + first_moved_symbol(b_map_text, a_map_text)
                 + "; if none moved, the compiler folded a hole's contents into the code")
    placed = locate(bytes(a), a_map_text, holes, by_symbol, "a")
    if [p for p, _ in placed] != [p for p, _ in locate(bytes(b), b_map_text, holes, by_symbol, "b")]:
        sys.exit("the holes lie in different places in the two builds")
    placed = sorted(placed + locate_patterns(memory_image(bytes(a)), memory_image(bytes(b)), patterns),
                    key=lambda p: p[0])
    spans = [(address + start, length) for address, hole in placed for start, length in runs_of(hole)]
    clear(a, spans)
    clear(b, spans)
    image_a, image_b = memory_image(bytes(a)), memory_image(bytes(b))
    if image_a != image_b:
        first = next((i for i in range(min(len(image_a), len(image_b))) if image_a[i] != image_b[i]),
                     min(len(image_a), len(image_b)))
        sys.exit(f"the two builds differ outside the holes, first at {first:#x}: the compiler copied "
                 "a hole's contents somewhere else")

    entries, missing, cache = [], [], {}
    for address, hole in placed:
        data, runs = real_bytes(hole), runs_of(hole)
        offset = find_in_rom(rom, data, runs, cache)
        if offset < 0:
            missing.append(hole.get("files") or hole.get("source"))
            continue
        for start, length in runs:
            piece = rom[offset + start:offset + start + length]
            entries.append({
                "path": f"mem:{address + start:x}",
                "offset": offset + start,
                "length": length,
                "sha1": hashlib.sha1(piece).hexdigest(),
            })
    if missing:
        shown = "\n  ".join(str(m) for m in missing[:20])
        sys.exit(f"{len(missing)} holes are not in this ROM byte for byte, e.g.:\n  {shown}")

    rom_sha1 = hashlib.sha1(rom).hexdigest()
    code = rom[0xAC:0xB0].decode("ascii", "replace")
    table = {
        "format": TABLE_FORMAT,
        "rom_sha1": rom_sha1,
        "rom_label": KNOWN_DUMPS.get(rom_sha1, f"{code} ({rom_sha1[:8]})"),
        "engine_sha1": hashlib.sha1(a).hexdigest(),
        "assets": entries,
    }
    pathlib.Path(out_wasm).write_bytes(a)
    pathlib.Path(out_table).write_text(json.dumps(table, separators=(",", ":")) + "\n")
    total = sum(e["length"] for e in entries)
    print(f"{len(placed)} holes ({total} bytes) in {len(entries)} table entries; "
          "the code does not depend on their contents")


def main() -> None:
    args = sys.argv[1:]
    if len(args) == 7 and args[0] == "c":
        _, seed, src_in, src, out, data_out, holes_path = args
        text = pathlib.Path(src_in).read_text(errors="surrogateescape")
        new, data, holes = hollow_c(text, src, seed)
        pathlib.Path(out).write_text(new, errors="surrogateescape")
        pathlib.Path(data_out).write_text(data)
        write_holes(holes_path, holes)
    elif len(args) == 6 and args[0] == "asm":
        _, seed, src_in, src, out, holes_path = args
        text = pathlib.Path(src_in).read_text(errors="surrogateescape")
        new, holes = hollow_asm(text, src, seed)
        pathlib.Path(out).write_text(new, errors="surrogateescape")
        write_holes(holes_path, holes)
    elif len(args) == 5 and args[0] == "text":
        stage_text(*args[1:])
    elif len(args) == 9 and args[0] == "table":
        build_table(*args[1:])
    elif len(args) == 8 and args[0] == "samples":
        offer_samples(*args[1:])
    elif len(args) == 4 and args[0] == "rom-samples":
        rom = pathlib.Path(args[1]).read_bytes()
        text, count = rom_samples(rom, pathlib.Path(args[2]).read_text(), pathlib.Path(args[3]))
        pathlib.Path(args[2]).write_text(text)
        print(f"{count} instrument samples taken from the ROM")
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
