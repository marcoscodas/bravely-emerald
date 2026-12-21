"""Tests for gen_offset_table.py with a synthetic ROM (no game data).

Run: python3 -m unittest discover -s tools/web
Original code for the web build (MIT).
"""

import hashlib
import pathlib
import tempfile
import unittest

import gen_offset_table as gen


def make_rom(code: bytes = b"BPEE") -> bytearray:
    rom = bytearray(gen.ROM_SIZE)
    rom[0xA0:0xAC] = b"POKEMON EMER"
    rom[0xAC:0xB0] = code
    rom[0xBD] = (0 - (sum(rom[0xA0:0xBD]) + 0x19)) & 0xFF
    return rom


class BuildTableTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)
        self.rom = make_rom()
        self.blob = bytes(range(1, 65))
        self.rom[0x123400:0x123440] = self.blob
        self.write("graphics/test/a.4bpp", self.blob)
        self.write("data/test/missing.bin", bytes([9] * 40))
        self.write("graphics/test/a.png", self.blob)

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, relative: str, data: bytes) -> None:
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    def test_finds_converted_files_and_lists_missing_ones(self):
        table, missing = gen.build_table(bytes(self.rom), self.root)
        self.assertEqual(table["format"], 1)
        self.assertEqual(table["rom_sha1"], hashlib.sha1(self.rom).hexdigest())
        self.assertEqual(table["assets"], [{
            "path": "graphics/test/a.4bpp",
            "offset": 0x123400,
            "length": 64,
            "sha1": hashlib.sha1(self.blob).hexdigest(),
        }])
        self.assertEqual(missing, ["data/test/missing.bin"])

    def test_labels_unknown_dumps_by_code(self):
        table, _ = gen.build_table(bytes(self.rom), self.root)
        self.assertTrue(table["rom_label"].startswith("BPEE ("))

    def test_rejects_non_emerald_files(self):
        with self.assertRaises(SystemExit):
            gen.build_table(bytes(1024), self.root)
        bad = make_rom(b"AXVE")
        with self.assertRaises(SystemExit):
            gen.build_table(bytes(bad), self.root)


if __name__ == "__main__":
    unittest.main()
