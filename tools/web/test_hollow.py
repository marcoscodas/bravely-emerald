"""Tests for hollow.py with made-up files, ROM and wasm modules (no game data).

Run: python3 -I -m unittest discover -s tools/web
Original code for the web build (MIT).
"""

import json
import os
import pathlib
import re
import struct
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).parent))
import hollow  # noqa: E402

ROM_SIZE = 16 * 1024 * 1024


def leb(n: int) -> bytes:
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        out.append(b | (0x80 if n else 0))
        if not n:
            return bytes(out)


def wasm_module(segments: list[tuple[int, bytes]], code: bytes = b"") -> bytes:
    """A module with a custom section standing in for code, and active data segments."""
    body = leb(len(segments))
    for address, payload in segments:
        body += b"\0\x41" + leb(address) + b"\x0b" + leb(len(payload)) + payload
    custom = leb(4) + b"code" + code
    return (b"\0asm\1\0\0\0" + b"\0" + leb(len(custom)) + custom
            + b"\x0b" + leb(len(body)) + body)


class Workdir(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = pathlib.Path(self.tmp.name)
        self.old = os.getcwd()
        os.chdir(self.dir)

    def tearDown(self):
        os.chdir(self.old)
        self.tmp.cleanup()


class HollowSources(Workdir):
    def test_whole_c_arrays_become_extern_data_the_compiler_cannot_see(self):
        pathlib.Path("a.bin").write_bytes(bytes(range(1, 13)))
        pathlib.Path("b.bin").write_bytes(bytes(range(20, 24)))
        text = ('static const u16 __attribute__((aligned(4))) gA[] = INCBIN_U16("a.bin", "b.bin");\n'
                'const u8 gTable[][4] = INCBIN_U8("a.bin");\n')
        out, data, holes = hollow.hollow_c(text, "src/x.c", "a")
        self.assertEqual([h["size"] for h in holes], [16, 12])
        self.assertEqual(holes[0]["files"], ["a.bin", "b.bin"])
        first, second = out.splitlines()
        self.assertRegex(first, r'^extern const u16 __attribute__\(\(aligned\(4\)\)\) gA\[8\] __asm__\("__web_data_')
        self.assertEqual(second, "extern const u8 gTable[3][4];")  # global: keeps its name
        self.assertIn("gTable:", data)
        self.assertNotIn("INCBIN", out)
        symbol = re.search(r'__asm__\("(\w+)"\)', first).group(1)
        self.assertIn(f"{symbol}:", data)
        self.assertIn(f".size {symbol}, 16", data)
        emitted = bytes(int(v) for line in data.splitlines() if line.startswith("\t.byte")
                        for v in line.split(" ", 1)[1].split(","))
        self.assertEqual(emitted[:16], hollow.hole_bytes(holes[0]["id"], 16, "a"))

    def test_a_forward_declaration_gets_the_same_symbol(self):
        pathlib.Path("a.bin").write_bytes(bytes(range(16)))
        text = ('static const u8 sTiles[];\nvoid *p = sTiles;\n'
                'static const u8 sTiles[] = INCBIN_U8("a.bin");\n')
        out, _, _ = hollow.hollow_c(text, "src/f.c", "a")
        lines = out.splitlines()
        self.assertEqual(lines[0], lines[2])
        self.assertTrue(lines[0].startswith("extern const u8 sTiles[16] __asm__("))

    def test_incbin_inside_a_larger_initializer_becomes_a_hole_in_place(self):
        pathlib.Path("a.bin").write_bytes(bytes(range(1, 17)))
        text = 'static const struct S s[] = {{.x = 1, .image = INCBIN_U16("a.bin")}};\n'
        out, data, holes = hollow.hollow_c(text, "src/y.c", "b")
        values = [int(v.rstrip("u")) for v in out[out.index("{", out.index(".image")) + 1:out.index("}")].split(",")]
        self.assertEqual(struct.pack("<8H", *values), hollow.hole_bytes(holes[0]["id"], 16, "b"))
        self.assertEqual(data.strip(), "")

    def test_equal_data_gives_equal_holes(self):
        pathlib.Path("a.bin").write_bytes(bytes(range(16)))
        pathlib.Path("copy.bin").write_bytes(bytes(range(16)))
        text = 'static const u8 x[] = INCBIN_U8("a.bin");\nstatic const u8 y[] = INCBIN_U8("copy.bin");\n'
        _, _, holes = hollow.hollow_c(text, "src/m.c", "a")
        self.assertEqual(holes[0]["id"], holes[1]["id"])

    def test_tiny_holes_are_found_by_symbol(self):
        pathlib.Path("t.bin").write_bytes(b"\1\2\3\4")
        out, _, holes = hollow.hollow_c('const u16 gTiny[] = INCBIN_U16("t.bin");', "src/y.c", "a")
        self.assertIn(holes[0]["symbol"], out)
        out, holes = hollow.hollow_asm('\t.incbin "t.bin"\n', "data/z.s", "a")
        self.assertIn(f"{holes[0]['symbol']}:", out)
        self.assertNotIn("1,2,3,4", out)

    def test_asm_incbin_keeps_its_size(self):
        pathlib.Path("m.bin").write_bytes(bytes(100))
        out, holes = hollow.hollow_asm('x:\n\t.incbin "m.bin"\n\t.byte 1\n', "data/m.s", "a")
        emitted = [int(v) for line in out.splitlines()[1:-1] for v in line.split(".byte ")[1].split(",")]
        self.assertEqual(bytes(emitted), hollow.hole_bytes(holes[0]["id"], 100, "a"))
        self.assertNotEqual(hollow.hole_bytes(holes[0]["id"], 100, "a"), hollow.hole_bytes(holes[0]["id"], 100, "b"))
        self.assertTrue(out.endswith("\t.byte 1\n"))


class OverlayText(Workdir):
    """The language overlay: its encoded text lists become holes; the rest is copied as is."""

    def stage(self, seed):
        overlay = pathlib.Path("l10n")
        (overlay / "src").mkdir(parents=True)
        (overlay / "data" / "text").mkdir(parents=True)
        (overlay / "graphics").mkdir()
        (overlay / "src" / "s.c").write_text(
            "const u8 gLong[] = {0xC1,0xC2,0xC3,0xC4,0xC5,0xC6,0xC7,0xC8,0xFF};\n"
            "const u8 gShort[] = {0xD1,0xD2,0xD3,0xFF};\n"
            "const u8 gTiny[] = {0xE1,0xFF};\n"
            "const u8 gKeys[] = {0xBB,0xBC,0xBD,0xBE,0x00,0xAD};\n"
            "static const u8 sText_AlphabetUpperLower[] = {0xBB,0xBC,0xBD,0xBE,0xAB,0xFF};\n"
            "int gValues[] = {0x10, 0x20, 0x30, 0x40};\n")
        (overlay / "data" / "text" / "t.inc").write_text(
            "gText_X::\n\t.byte 0xC1,0xC2,0xC3,0xC4,0xC5,0xC6,0xC7,0xC8,0xFF\n\t.byte 0\n")
        (overlay / "graphics" / "p.4bpp").write_bytes(b"\x01\x02")
        hollow.stage_text(seed, "l10n", f"l10n.{seed}", "holes.json")
        return pathlib.Path(f"l10n.{seed}")

    def test_text_lists_become_holes_of_the_same_size(self):
        out = self.stage("a")
        holes = {bytes.fromhex(h["data"]): h for h in json.loads(pathlib.Path("holes.json").read_text())}
        long_text, short_text = bytes([0xC1, 0xC2, 0xC3, 0xC4, 0xC5, 0xC6, 0xC7, 0xC8, 0xFF]), bytes([0xD1, 0xD2, 0xD3, 0xFF])
        self.assertEqual(set(holes), {long_text, short_text})  # one hole for the equal C and asm lists
        self.assertTrue(holes[short_text]["pattern"])
        self.assertNotIn("pattern", holes[long_text])
        c = (out / "src" / "s.c").read_text()
        marked = ",".join(f"0x{b:02X}" for b in hollow.hole_bytes(holes[long_text]["id"], 9, "a"))
        self.assertIn("gLong[] = {" + marked + "};", c)
        filled = ",".join(f"0x{b:02X}" for b in hollow.filler("a", holes[short_text]["id"], 4))
        self.assertIn("gShort[] = {" + filled + "};", c)
        self.assertIn("gTiny[] = {0xE1,0xFF};", c)  # too short to find again: stays
        self.assertIn("gKeys[] = {0xBB,0xBC,0xBD,0xBE,0x00,0xAD};", c)  # no end mark: not text
        self.assertIn("sText_AlphabetUpperLower[] = {0xBB,0xBC,0xBD,0xBE,0xAB,0xFF};", c)  # a table
        self.assertIn("{0x10, 0x20, 0x30, 0x40}", c)  # not an encoded list
        self.assertEqual((out / "data" / "text" / "t.inc").read_text(),
                         f"gText_X::\n\t.byte {marked}\n\t.byte 0\n")
        self.assertEqual((out / "graphics" / "p.4bpp").read_bytes(), b"\x01\x02")

    def test_the_build_reads_data_files_from_the_overlay_first(self):
        self.stage("a")
        pathlib.Path("graphics").mkdir()
        pathlib.Path("graphics/p.4bpp").write_bytes(b"\x09" * 16)
        pathlib.Path("graphics/q.4bpp").write_bytes(b"\x07" * 16)
        os.environ["WEB_OVERLAY"] = "l10n.a"
        try:
            _, holes = hollow.hollow_asm('\t.incbin "graphics/p.4bpp"\n\t.incbin "graphics/q.4bpp"\n', "data/g.s", "a")
        finally:
            del os.environ["WEB_OVERLAY"]
        self.assertEqual([h["files"] for h in holes], [["l10n.a/graphics/p.4bpp"], ["graphics/q.4bpp"]])


class OfferSamples(Workdir):
    def test_lists_each_rom_sample_with_the_instruments_that_play_it(self):
        address = 0x1040
        pointer = struct.pack("<I", address)
        # Two instruments point at the sample in both builds; filler bytes that look like the
        # address in build a only do not count.
        build_a = wasm_module([(0x1000, bytes(64) + b"\xAA" * 16 + pointer + bytes(12) + pointer + pointer)])
        build_b = wasm_module([(0x1000, bytes(64) + b"\xBB" * 16 + pointer + bytes(12) + pointer + b"\xBB" * 4)])
        pathlib.Path("a.wasm").write_bytes(build_a)
        pathlib.Path("b.wasm").write_bytes(build_b)
        pathlib.Path("link.map").write_text("    1040     1040       10     1 DirectSoundWaveData_test_bell\n")
        pathlib.Path("sound_data.s").write_text(
            'DirectSoundWaveData_test_bell: ; .global DirectSoundWaveData_test_bell\n'
            ' .incbin "build-web/rom_samples/test_bell.bin"\n'
            'DirectSoundWaveData_kept:\n .incbin "sound/direct_sound_samples/kept.bin"\n')
        pathlib.Path("sound/direct_sound_samples").mkdir(parents=True)
        pathlib.Path("sound/direct_sound_samples/test_bell.aif").write_bytes(b"x" * 30)
        pathlib.Path("manifest.txt").write_text("ab" * 20 + "  sound/direct_sound_samples/test_bell.aif\n")
        pathlib.Path("table.json").write_text(json.dumps({"format": 1, "assets": []}))
        hollow.offer_samples("a.wasm", "link.map", "b.wasm", "link.map", "sound_data.s", "manifest.txt", "table.json")
        table = json.loads(pathlib.Path("table.json").read_text())
        self.assertEqual(table["samples"], [{
            "name": "test_bell", "path": "sound/direct_sound_samples/test_bell.aif", "blob": "ab" * 20,
            "size": 30, "at": 0x1040, "pointers": [0x1050, 0x1060],
        }])


class Table(Workdir):
    """Two builds of a made-up engine, with the holes holding fillers a and b."""

    def make(self, code_b=b"same", outside_b=b"\1" * 64, code_a=b"same"):
        blob = bytes((i * 7 + 3) & 0xFF for i in range(300))
        song = bytes((i * 13 + 1) & 0xFF for i in range(40))
        pathlib.Path("g.bin").write_bytes(blob)
        _, holes = hollow.hollow_asm('\t.incbin "g.bin"\n', "data/g.s", "a")
        rom = bytearray(ROM_SIZE)
        rom[0xAC:0xB0] = b"BPEE"
        rom[0x123456:0x123456 + 300] = blob
        # A song: bytes 16..20 are a pointer, which the ROM holds as a GBA address.
        song_rom = bytearray(song)
        song_rom[16:20] = struct.pack("<I", 0x08ABCDEF)
        rom[0x200000:0x200028] = song_rom
        song_id = hollow.hole_id(song)
        song_hole = {"id": song_id, "size": 40, "source": "song:mus_x.s:1", "data": song.hex(),
                     "runs": [[0, 16], [20, 20]], "marker_at": 0}
        holes_dir = pathlib.Path("holes")
        (holes_dir / "s").mkdir(parents=True)
        (holes_dir / "s" / "g.json").write_text(json.dumps(holes))
        (holes_dir / "s" / "song.json").write_text(json.dumps([song_hole]))
        pointer = struct.pack("<I", 0x4000)

        # Overlay text: a long list (marker) that the game holds twice, and a short one (filler).
        long_text, short_text = b"\xC1\xC2\xC3\xC4\xC5\xC6\xC7\xC8\xC9\xFF", b"\xD1\xD2\xD3\xFF"
        rom[0x300000:0x30000A] = long_text
        rom[0x300100:0x300104] = short_text
        text_holes = [{"id": hollow.hole_id(t), "size": len(t), "data": t.hex(), "source": "src/s.c",
                       **({"pattern": True} if len(t) < 8 else {})} for t in (long_text, short_text)]
        (holes_dir / "text").mkdir()
        (holes_dir / "text" / "overlay.json").write_text(json.dumps(text_holes))

        def build(seed, code, outside):
            song_body = bytearray(hollow.hole_bytes(song_id, 40, seed))
            song_body[16:20] = pointer
            text = b"".join(hollow.text_bytes(h["id"], h["size"], seed) + b"\0\0"
                            for h in (text_holes[0], text_holes[1], text_holes[0]))
            return wasm_module([(0x1000, outside + hollow.hole_bytes(holes[0]["id"], 300, seed)),
                                (0x2000, bytes(song_body)), (0x3000, text)], code)

        pathlib.Path("a.wasm").write_bytes(build("a", code_a, b"\1" * 64))
        pathlib.Path("b.wasm").write_bytes(build("b", code_b, outside_b))
        pathlib.Path("rom.gba").write_bytes(rom)
        pathlib.Path("link.map").write_text("")
        return blob

    def run_table(self):
        return subprocess.run(
            [sys.executable, "-I", str(pathlib.Path(hollow.__file__)), "table", "a.wasm", "link.map",
             "b.wasm", "link.map", "rom.gba", "holes", "out.wasm", "table.json"],
            capture_output=True, text=True)

    def test_finds_every_hole_in_the_rom_and_clears_it(self):
        blob = self.make()
        result = self.run_table()
        self.assertEqual(result.returncode, 0, result.stderr)
        table = json.loads(pathlib.Path("table.json").read_text())
        entries = {e["path"]: (e["offset"], e["length"]) for e in table["assets"]}
        self.assertEqual(entries, {
            "mem:1040": (0x123456, 300),
            "mem:2000": (0x200000, 16),
            "mem:2014": (0x200014, 20),
            "mem:3000": (0x300000, 10),
            "mem:300c": (0x300100, 4),
            "mem:3012": (0x300000, 10),
        })
        out = pathlib.Path("out.wasm").read_bytes()
        self.assertNotIn(hollow.MAGIC["a"], out)
        self.assertNotIn(blob[:32], out)
        image = hollow.memory_image(out)
        self.assertEqual(image[0x1040:0x1040 + 300], bytes(300))
        self.assertEqual(image[0x2010:0x2014], struct.pack("<I", 0x4000))  # the pointer stays
        self.assertEqual(image[0x3000:0x301C], bytes(28))

    def test_refuses_when_the_code_depends_on_the_holes(self):
        self.make(code_b=b"folded 7")
        result = self.run_table()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("code depends", result.stderr)

    def test_refuses_when_the_code_holds_a_byte_of_a_marker(self):
        # The compiler copied the first byte of a text's marker into the code (the "salvaje" bug:
        # the Spanish wild prefix showed the marker's first byte, a currency sign, for its space).
        self.make(code_a=b"same" + hollow.MAGIC["a"][:1], code_b=b"same" + hollow.MAGIC["b"][:1])
        result = self.run_table()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("code depends", result.stderr)

    def test_refuses_when_the_builds_differ_outside_the_holes(self):
        self.make(outside_b=b"\2" + b"\1" * 63)
        result = self.run_table()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("differ outside the holes", result.stderr)


if __name__ == "__main__":
    unittest.main()
