#!/usr/bin/env python3
"""Easy Chat's move and Pokemon word groups in the order of the player's ROM.

Adapted from Emerald 3DS (https://github.com/ZallaxDev/emerald-3ds, commit 95b4913,
CC BY-NC-SA 4.0) for out-of-source overlay staging in Bravely Emerald.

Nothing from the ROM is stored in the repository.
"""
from __future__ import annotations

import gzip
import re
import struct
from collections import Counter
from pathlib import Path

GROUPS = (
    ("gEasyChatGroup_Move1", "src/data/easy_chat/easy_chat_group_move_1.h", "include/constants/moves.h"),
    ("gEasyChatGroup_Move2", "src/data/easy_chat/easy_chat_group_move_2.h", "include/constants/moves.h"),
    ("gEasyChatGroup_Pokemon", "src/data/easy_chat/easy_chat_group_pokemon.h", "include/constants/species.h"),
    ("gEasyChatGroup_Pokemon2", "src/data/easy_chat/easy_chat_group_pokemon2.h", "include/constants/species.h"),
)


def read_symbol(symbols: str, name: str) -> tuple[int, int]:
    address = re.search(r"^\.equ %s, (\d+)$" % re.escape(name), symbols, re.M)
    size = re.search(r"^\.size %s, (\d+)$" % re.escape(name), symbols, re.M)
    if not address or not size:
        raise ValueError("Reference symbols lack " + name)
    return int(address.group(1)) - 0x08000000, int(size.group(1))


def stage_id_lists(root: Path, out: Path, source: bytes, symbols_text: str, writes: dict[Path, bytes]) -> None:
    for name, relative, constants in GROUPS:
        src_path = root / relative
        dst_path = out / relative
        if not src_path.is_file():
            continue
        text = writes[dst_path].decode("utf-8") if dst_path in writes else src_path.read_text(encoding="utf-8")
        names = re.findall(r"^[ \t]*((?:MOVE|SPECIES)_\w+),[ \t]*$", text, re.M)
        defines = dict(re.findall(r"^#define\s+((?:MOVE|SPECIES)_\w+)\s+(\d+)\b",
                                  (root / constants).read_text(encoding="utf-8"), re.M))
        by_id = {}
        for entry in names:
            if entry not in defines:
                raise ValueError("%s: %s has no numeric value" % (relative, entry))
            by_id[int(defines[entry])] = entry
        offset, size = read_symbol(symbols_text, name)
        if size != 2 * len(names) or not 0 <= offset <= len(source) - size:
            raise ValueError("%s: the ROM's list does not fit the source list" % name)
        ids = list(struct.unpack_from("<%dH" % len(names), source, offset))
        if Counter(ids) != Counter(int(defines[entry]) for entry in names):
            raise ValueError("%s: the ROM's list holds other IDs than the source list" % name)
        order = [by_id[value] for value in ids]
        if order == names:
            continue
        lines = iter(order)
        writes[dst_path] = re.sub(r"^([ \t]*)(?:MOVE|SPECIES)_\w+,[ \t]*$",
                                  lambda m: m.group(1) + next(lines) + ",", text, flags=re.M).encode("utf-8")
