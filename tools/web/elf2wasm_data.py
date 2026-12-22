#!/usr/bin/env python3
"""Turns the game's assembled data (an i386 ELF object) into WebAssembly assembly.

The data and song files (data/*.s, sound/songs/**.s) are written for GNU as. The web build
assembles them with clang for i386, as the Deck build does with as --32, and this tool rewrites
the object as wasm32 assembly: every byte is kept, and every 32-bit pointer (an R_386_32
relocation) becomes a reference that wasm-ld resolves. Pointers to C functions (script
`callnative`, the specials table, animation tasks) become function-table references, which need
each function's exact signature; those are read from the C side's wasm objects:

    elf2wasm_data.py sigs OUT.json C_OBJECT.o...     # function signatures of the C side
    elf2wasm_data.py convert SIGS.json IN.o OUT.s    # one data object
    elf2wasm_data.py convert SIGS.json IN.o OUT.s --hollow HOLES.json KEY SEED

--hollow (for the songs, which are made from the .mid files) leaves the data out: every byte that
is not a pointer becomes a hole the browser fills from the player's ROM (tools/web/hollow.py); the
pointers stay, since they are the engine's own addresses.

Both 32-bit targets lay the data out the same way, so no offset changes.
Original code for the web build (MIT).
"""

import hashlib
import json
import pathlib
import re
import struct
import sys

# --------------------------------------------------------------------------- wasm objects

WASM_VALTYPES = {0x7F: "i32", 0x7E: "i64", 0x7D: "f32", 0x7C: "f64"}
WASM_SEC_CUSTOM, WASM_SEC_TYPE, WASM_SEC_IMPORT, WASM_SEC_FUNCTION = 0, 1, 2, 3
WASM_IMPORT_FUNC, WASM_IMPORT_TABLE, WASM_IMPORT_MEMORY, WASM_IMPORT_GLOBAL, WASM_IMPORT_TAG = range(5)
WASM_SYMTAB_SUBSECTION = 8
WASM_SYM_FUNCTION, WASM_SYM_DATA, WASM_SYM_GLOBAL, WASM_SYM_SECTION, WASM_SYM_TAG, WASM_SYM_TABLE = range(6)
WASM_SYM_BINDING_MASK = 0x3
WASM_SYM_BINDING_COMMON = 0x3  # -fcommon variables: size and alignment instead of a place
WASM_SYM_UNDEFINED = 0x10
WASM_SYM_EXPLICIT_NAME = 0x40


class Reader:
    def __init__(self, data: bytes, pos: int = 0):
        self.data, self.pos = data, pos

    def byte(self) -> int:
        self.pos += 1
        return self.data[self.pos - 1]

    def leb(self) -> int:
        result, shift = 0, 0
        while True:
            b = self.byte()
            result |= (b & 0x7F) << shift
            shift += 7
            if b < 0x80:
                return result

    def name(self) -> str:
        length = self.leb()
        self.pos += length
        return self.data[self.pos - length:self.pos].decode("utf-8")

    def limits(self) -> None:
        flags = self.leb()
        self.leb()
        if flags & 1:
            self.leb()


def wasm_function_signatures(path: pathlib.Path) -> dict[str, str]:
    """Signatures of the functions a wasm object defines, as '.functype' text: '(i32) -> ()'."""
    data = path.read_bytes()
    reader = Reader(data, 8)
    types, func_types, imported_funcs = [], [], 0
    symbols = []
    while reader.pos < len(data):
        section_id = reader.byte()
        size = reader.leb()
        end = reader.pos + size
        if section_id == WASM_SEC_TYPE:
            for _ in range(reader.leb()):
                reader.byte()  # 0x60
                params = [WASM_VALTYPES[reader.byte()] for _ in range(reader.leb())]
                results = [WASM_VALTYPES[reader.byte()] for _ in range(reader.leb())]
                types.append(f"({', '.join(params)}) -> ({', '.join(results)})")
        elif section_id == WASM_SEC_IMPORT:
            for _ in range(reader.leb()):
                reader.name()
                reader.name()
                kind = reader.byte()
                if kind == WASM_IMPORT_FUNC:
                    reader.leb()
                    imported_funcs += 1
                elif kind == WASM_IMPORT_TABLE:
                    reader.byte()
                    reader.limits()
                elif kind == WASM_IMPORT_MEMORY:
                    reader.limits()
                elif kind == WASM_IMPORT_GLOBAL:
                    reader.byte()
                    reader.byte()
                elif kind == WASM_IMPORT_TAG:
                    reader.byte()
                    reader.leb()
        elif section_id == WASM_SEC_FUNCTION:
            func_types = [reader.leb() for _ in range(reader.leb())]
        elif section_id == WASM_SEC_CUSTOM and reader.name() == "linking":
            symbols = read_symbol_table(reader, end)
        reader.pos = end
    signatures = {}
    for kind, flags, index, name in symbols:
        if kind == WASM_SYM_FUNCTION and not flags & WASM_SYM_UNDEFINED and index >= imported_funcs:
            signatures[name] = types[func_types[index - imported_funcs]]
    return signatures


def read_symbol_table(reader: Reader, end: int) -> list[tuple[int, int, int, str]]:
    reader.leb()  # linking metadata version
    symbols = []
    while reader.pos < end:
        subsection, size = reader.byte(), reader.leb()
        sub_end = reader.pos + size
        if subsection == WASM_SYMTAB_SUBSECTION:
            for _ in range(reader.leb()):
                kind, flags = reader.byte(), reader.leb()
                index, name = -1, ""
                if kind in (WASM_SYM_FUNCTION, WASM_SYM_GLOBAL, WASM_SYM_TAG, WASM_SYM_TABLE):
                    index = reader.leb()
                    if not flags & WASM_SYM_UNDEFINED or flags & WASM_SYM_EXPLICIT_NAME:
                        name = reader.name()
                elif kind == WASM_SYM_DATA:
                    name = reader.name()
                    if flags & WASM_SYM_BINDING_MASK == WASM_SYM_BINDING_COMMON:
                        reader.leb()  # size
                        reader.leb()  # alignment
                    elif not flags & WASM_SYM_UNDEFINED:
                        reader.leb()  # segment
                        reader.leb()  # offset
                        reader.leb()  # size
                elif kind == WASM_SYM_SECTION:
                    index = reader.leb()
                symbols.append((kind, flags, index, name))
        reader.pos = sub_end
    return symbols


# --------------------------------------------------------------------------- i386 ELF objects

SHT_PROGBITS, SHT_SYMTAB, SHT_NOBITS, SHT_REL = 1, 2, 8, 9
SHF_ALLOC = 2
STT_SECTION, STT_FILE = 3, 4
STB_LOCAL = 0
SHN_UNDEF, SHN_ABS = 0, 0xFFF1
R_386_32 = 1
BYTES_PER_LINE = 32


class Section:
    def __init__(self, index, name, kind, flags, offset, size, link, info, align):
        self.index, self.name, self.kind, self.flags = index, name, kind, flags
        self.offset, self.size, self.link, self.info, self.align = offset, size, link, info, align


class Symbol:
    def __init__(self, name, value, size, info, shndx):
        self.name, self.value, self.size, self.shndx = name, value, size, shndx
        self.bind, self.type = info >> 4, info & 0xF


def read_elf(data: bytes) -> tuple[list[Section], list[Symbol], dict[int, list[tuple[int, int]]]]:
    if data[:4] != b"\x7fELF" or data[4] != 1:
        sys.exit("not a 32-bit ELF object")
    shoff, = struct.unpack_from("<I", data, 0x20)
    shentsize, shnum, shstrndx = struct.unpack_from("<HHH", data, 0x2E)
    raw = [struct.unpack_from("<10I", data, shoff + i * shentsize) for i in range(shnum)]
    names_at = raw[shstrndx][4]

    def cstr(base, off):
        end = data.index(b"\0", base + off)
        return data[base + off:end].decode("utf-8")

    sections = [Section(i, cstr(names_at, r[0]), r[1], r[2], r[4], r[5], r[6], r[7], r[8])
                for i, r in enumerate(raw)]
    symbols, relocs = [], {}
    for sec in sections:
        if sec.kind == SHT_SYMTAB:
            strtab = sections[sec.link].offset
            for i in range(sec.size // 16):
                name, value, size, info, _, shndx = struct.unpack_from("<IIIBBH", data, sec.offset + i * 16)
                symbols.append(Symbol(cstr(strtab, name), value, size, info, shndx))
    for sec in sections:
        if sec.kind == SHT_REL:
            entries = []
            for i in range(sec.size // 8):
                offset, info = struct.unpack_from("<II", data, sec.offset + i * 8)
                if info & 0xFF != R_386_32:
                    sys.exit(f"unsupported relocation type {info & 0xFF} in {sec.name}")
                entries.append((offset, info >> 8))
            relocs[sec.info] = entries
    return sections, symbols, relocs


MARKER_SIZE = 8


def marker(seed: str, ident: int) -> bytes:
    """As tools/web/hollow.py marker: a hole's marker, different in every byte for each build."""
    magic = {"a": b"\xb7\xe3\x0d\x1e", "b": b"\x48\x1c\xf2\xe1"}[seed]
    return magic + struct.pack("<I", ident ^ {"a": 0, "b": 0xFFFFFFFF}[seed])


def filler(seed: str, ident: int, size: int) -> bytes:
    """As tools/web/hollow.py filler: pseudo-random bytes, different for each seed."""
    out, block = bytearray(), 0
    while len(out) < size:
        out += hashlib.sha256(f"{seed}:{ident}:{block}".encode()).digest()
        block += 1
    return bytes(out[:size])


def hollow_section(body: bytes, rels, key: str, labels: list[tuple[str, int]], seed: str) -> tuple[bytes, dict]:
    """The section with every non-pointer byte replaced by filler and a marker in its first long
    run; a section with no run long enough is found by one of its global labels in the link map."""
    pointer = bytearray(len(body))
    for offset, _ in rels:
        pointer[offset:offset + 4] = b"\1\1\1\1"
    runs, start = [], None
    for i in range(len(body) + 1):
        inside = i < len(body) and not pointer[i]
        if inside and start is None:
            start = i
        elif not inside and start is not None:
            runs.append([start, i - start])
            start = None
    marker_at = next((s for s, n in runs if n >= MARKER_SIZE), None)
    ident = int.from_bytes(hashlib.sha1(body).digest()[:4], "little")  # as hollow.hole_id
    out = bytearray(filler(seed, ident, len(body)))
    for offset, _ in rels:
        out[offset:offset + 4] = body[offset:offset + 4]  # the addend wasm-ld adds to the target
    hole = {"id": ident, "size": len(body), "source": key, "data": body.hex(), "runs": runs}
    if marker_at is not None:
        out[marker_at:marker_at + MARKER_SIZE] = marker(seed, ident)
        hole["marker_at"] = marker_at
    elif labels:
        hole["symbol"], hole["symbol_at"] = labels[0]
    else:
        sys.exit(f"{key}: no run of {MARKER_SIZE} bytes without pointers and no label to find the hole")
    return bytes(out), hole


def convert(sigs: dict[str, str], obj_path: pathlib.Path, hollow_key: str | None = None,
            seed: str = "a") -> tuple[str, list]:
    data = obj_path.read_bytes()
    sections, symbols, relocs = read_elf(data)
    holes = []
    if hollow_key:
        data = bytearray(data)
        for sec in sections:
            if sec.flags & SHF_ALLOC and sec.kind == SHT_PROGBITS and sec.size > 0:
                body = bytes(data[sec.offset:sec.offset + sec.size])
                labels = [(sym.name, sym.value) for sym in symbols if sym.shndx == sec.index
                          and sym.bind != STB_LOCAL and sym.type not in (STT_SECTION, STT_FILE)]
                new, hole = hollow_section(body, relocs.get(sec.index, []), f"song:{hollow_key}:{sec.index}",
                                           labels, seed)
                data[sec.offset:sec.offset + sec.size] = new
                holes.append(hole)
        data = bytes(data)
    tag = re.sub(r"\W", "_", obj_path.stem) + "_" + hashlib.sha1(str(obj_path).encode()).hexdigest()[:8]
    anchor = {sec.index: f"__elfsec_{tag}_{sec.index}" for sec in sections}
    out, functypes = [], set()

    def target(sym_index: int, addend: int) -> str:
        sym = symbols[sym_index]
        if sym.shndx == SHN_ABS:
            return str((sym.value + addend) & 0xFFFFFFFF)
        if sym.shndx != SHN_UNDEF and (sym.type == STT_SECTION or sym.bind == STB_LOCAL):
            return f"{anchor[sym.shndx]}+{sym.value + addend}"
        if sym.name in sigs:
            if addend:
                sys.exit(f"{obj_path}: function {sym.name} referenced with offset {addend}")
            functypes.add(sym.name)
            return sym.name
        return f"{sym.name}+{addend}" if addend else sym.name

    exported_in = {s.shndx for s in symbols if s.bind != STB_LOCAL and s.shndx not in (SHN_UNDEF, SHN_ABS)}
    for sec in sections:
        if not sec.flags & SHF_ALLOC or sec.kind not in (SHT_PROGBITS, SHT_NOBITS):
            continue
        if sec.size == 0 and sec.index not in exported_in:
            continue  # an empty section still matters when C refers to its labels (start/end markers)
        out.extend(emit_section(sec, data, symbols, relocs.get(sec.index, []), anchor[sec.index], tag, target))
    header = [f"\t.functype {name} {sigs[name]}" for name in sorted(functypes)]
    return "\n".join(header + out) + "\n", holes


def label_sizes(labels: list[Symbol], section_size: int) -> dict[str, int]:
    offsets = sorted({sym.value for sym in labels} | {section_size})
    sizes = {}
    for sym in labels:
        following = next((o for o in offsets if o > sym.value), section_size)
        sizes[sym.name] = sym.size or following - sym.value
    return sizes


def emit_section(sec, data, symbols, rels, anchor_name, tag, target):
    is_bss = sec.kind == SHT_NOBITS
    prefix = ".bss" if is_bss else ".data"
    align = max(sec.align, 1).bit_length() - 1
    labels = [s for s in symbols if s.shndx == sec.index and s.bind != STB_LOCAL
              and s.type not in (STT_SECTION, STT_FILE)]
    sizes = label_sizes(labels, sec.size)
    by_offset = {}
    for sym in labels:
        by_offset.setdefault(sym.value, []).append(sym.name)
    lines = [f'\t.section {prefix}.{tag}.{sec.index},"",@', f"\t.p2align {align}", f"{anchor_name}:"]

    def put_labels(offset):
        for name in by_offset.get(offset, []):
            lines.extend([f"\t.globl {name}", f"{name}:"])

    if is_bss:
        points = sorted(set(by_offset) | {sec.size})
        cursor = 0
        for point in points:
            if point > cursor:
                lines.append(f"\t.skip {point - cursor}")
                cursor = point
            put_labels(point)
    else:
        body = data[sec.offset:sec.offset + sec.size]
        rel_at = {offset: sym for offset, sym in rels}
        cursor, run = 0, []

        def flush():
            for i in range(0, len(run), BYTES_PER_LINE):
                lines.append("\t.byte " + ",".join(map(str, run[i:i + BYTES_PER_LINE])))
            run.clear()

        while cursor < sec.size:
            if cursor in by_offset:
                flush()
                put_labels(cursor)
            if cursor in rel_at:
                flush()
                addend, = struct.unpack_from("<i", body, cursor)
                lines.append(f"\t.int32 {target(rel_at[cursor], addend)}")
                cursor += 4
                continue
            run.append(body[cursor])
            cursor += 1
        flush()
        put_labels(sec.size)
    lines.extend(f"\t.size {name}, {size}" for name, size in sizes.items())
    lines.append(f"\t.size {anchor_name}, {sec.size}")
    return lines


def main() -> None:
    if len(sys.argv) >= 3 and sys.argv[1] == "sigs":
        sigs = {}
        for path in sys.argv[3:]:
            sigs.update(wasm_function_signatures(pathlib.Path(path)))
        pathlib.Path(sys.argv[2]).write_text(json.dumps(sigs, sort_keys=True, indent=0) + "\n")
        print(f"{len(sigs)} function signatures")
    elif len(sys.argv) in (5, 9) and sys.argv[1] == "convert" and (len(sys.argv) == 5 or sys.argv[5] == "--hollow"):
        sigs = json.loads(pathlib.Path(sys.argv[2]).read_text())
        key, seed = (sys.argv[7], sys.argv[8]) if len(sys.argv) == 9 else (None, "a")
        text, holes = convert(sigs, pathlib.Path(sys.argv[3]), key, seed)
        pathlib.Path(sys.argv[4]).write_text(text)
        if key:
            holes_path = pathlib.Path(sys.argv[6])
            holes_path.parent.mkdir(parents=True, exist_ok=True)
            holes_path.write_text(json.dumps(holes, indent=0) + "\n")
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
