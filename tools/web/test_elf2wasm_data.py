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
        self.out = conv.convert({"ExternalFunc": "(i32) -> ()"}, self.obj)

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
