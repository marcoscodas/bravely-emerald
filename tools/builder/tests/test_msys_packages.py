"""The MSYS2 package list: host tools and Pillow come from UCRT64 (MSYS2 is phasing out MINGW64). No network."""
import os
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from core.constants import MSYS_PACKAGES, pacman_install_script  # noqa: E402


class MsysPackagesTests(unittest.TestCase):
    def test_nothing_comes_from_mingw64(self):
        self.assertEqual([p for p in MSYS_PACKAGES if p.startswith("mingw-w64-x86_64-")], [])

    def test_pillow_is_in_the_list(self):
        self.assertIn("mingw-w64-ucrt-x86_64-python-pillow", MSYS_PACKAGES)

    def test_script_installs_the_arguments_and_checks_pillow(self):
        for flags_first in (False, True):
            script = pacman_install_script(flags_first)
            self.assertTrue(script.startswith("pacman --noconfirm"), script)
            self.assertIn(" -S ", script)
            self.assertIn('"$@"', script)
            self.assertTrue(script.endswith("&& pacman -Q mingw-w64-ucrt-x86_64-python-pillow"), script)


if __name__ == "__main__":
    unittest.main()
