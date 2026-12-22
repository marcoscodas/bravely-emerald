"""Tests for elf2wasm_data.py: a small GNU-as data file with pointers, assembled for i386 by clang.

Run: python3 -m unittest discover -s tools/web   (skipped when clang cannot target i386)
Original code for the web build (MIT).
"""

import pathlib
import shutil
import subprocess
import tempfile
import unittest

import elf2wasm_data as conv
import hollow

SOURCE = """
    .section .rodata
    .global gTable
gTable:
    .byte 1, 2, 3, 4
    .4byte ExternalFunc
    .4byte gOtherData + 8
    .4byte local_label
local_label:
    .byte 9
    .global gEmptyStart
    .section .rodata.empty
gEmptyStart:
    .bss
    .global gBuffer
gBuffer:
    .space 64
"""


def clang_targets_i386() -> bool:
    if shutil.which("clang") is None:
        return False
    probe = subprocess.run(["clang", "--target=i386-unknown-linux-gnu", "-c", "-x", "assembler", "-",
                            "-o", "/dev/null"], input=b"", capture_output=True)
    return probe.returncode == 0


@unittest.skipUnless(clang_targets_i386(), "clang with the X86 target is needed")
class ConvertTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        tmp = pathlib.Path(self.tmp.name)
        (tmp / "data.s").write_text(SOURCE)
        self.obj = tmp / "data.o"
        subprocess.run(["clang", "--target=i386-unknown-linux-gnu", "-c", str(tmp / "data.s"),
                        "-o", str(self.obj)], check=True)
        self.out, _ = conv.convert({"ExternalFunc": "(i32) -> ()"}, self.obj)

    def tearDown(self):
        self.tmp.cleanup()

    def test_function_pointers_get_their_signature(self):
        self.assertIn("\t.functype ExternalFunc (i32) -> ()", self.out)
        self.assertIn("\t.int32 ExternalFunc\n", self.out)

    def test_data_pointers_keep_their_offset(self):
        self.assertIn("\t.int32 gOtherData+8\n", self.out)

    def test_local_pointers_point_into_the_section(self):
        self.assertRegex(self.out, r"\t\.int32 __elfsec_data_\w+\+16\n")

    def test_bytes_labels_and_sizes(self):
        self.assertIn("\t.globl gTable\ngTable:\n\t.byte 1,2,3,4\n", self.out)
        self.assertIn("\t.size gTable, 17", self.out)
        self.assertIn("\t.globl gBuffer\ngBuffer:\n\t.skip 64\n", self.out)

    def test_empty_sections_keep_their_labels(self):
        self.assertIn("gEmptyStart:", self.out)
        self.assertIn("\t.size gEmptyStart, 0", self.out)


if __name__ == "__main__":
    unittest.main()


class HollowSongTest(unittest.TestCase):
    """--hollow: a song keeps only its pointers; the rest is filler and a marker to find it by."""

    BODY = bytes(range(1, 41))
    RELS = [(16, 0)]

    def test_keeps_the_pointers_and_marks_the_first_long_run(self):
        out, hole = conv.hollow_section(self.BODY, self.RELS, "song:x.s:1", [], "a")
        self.assertEqual(hole["runs"], [[0, 16], [20, 20]])
        self.assertEqual(hole["marker_at"], 0)
        self.assertEqual(out[:8], conv.marker("a", hole["id"]))
        self.assertEqual(out[16:20], self.BODY[16:20])  # the pointer's addend stays for wasm-ld
        self.assertNotIn(self.BODY[20:36], out)
        other, _ = conv.hollow_section(self.BODY, self.RELS, "song:x.s:1", [], "b")
        # The two builds' markers differ in every byte, so a marker copied into code is caught.
        self.assertTrue(all(x != y for x, y in zip(other[:8], out[:8])))
        self.assertEqual(conv.marker("b", hole["id"]), hollow.marker("b", hole["id"]))
        self.assertNotEqual(other[20:], out[20:])

    def test_a_song_too_short_for_a_marker_is_found_by_its_label(self):
        body = b"\0\0\0\x28" + b"\0\0\0\0"
        _, hole = conv.hollow_section(body, [(4, 0)], "song:dummy.s:3", [("mus_dummy", 0)], "a")
        self.assertEqual((hole["symbol"], hole["symbol_at"]), ("mus_dummy", 0))
        self.assertNotIn("marker_at", hole)
