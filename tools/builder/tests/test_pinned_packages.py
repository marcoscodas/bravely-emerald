"""The pinned MSYS2 packages (MSYS2 dropped python-pillow and libraqm from its mingw64 repository). No network."""
import os
import re
import sys
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
from core.constants import MSYS_PACKAGES, MSYS_PINNED_PACKAGES, MSYS_PINNED_BASE, pacman_install_script  # noqa: E402


class PinnedPackagesTests(unittest.TestCase):
    def test_entries_are_well_formed(self):
        self.assertTrue(MSYS_PINNED_BASE.startswith("https://repo.msys2.org/"))
        for name, f, sha in MSYS_PINNED_PACKAGES:
            self.assertRegex(sha, r"^[0-9a-f]{64}$")
            self.assertTrue(f.startswith(name + "-"), f)
            self.assertTrue(f.endswith(".pkg.tar.zst"), f)

    def test_pinned_names_are_not_asked_from_the_repository(self):
        for name, _f, _s in MSYS_PINNED_PACKAGES:
            self.assertNotIn(name, MSYS_PACKAGES)
        self.assertNotIn("mingw-w64-x86_64-python-pillow", MSYS_PACKAGES)

    def test_libraqm_is_installed_with_pillow_in_one_transaction(self):
        names = [n for n, _f, _s in MSYS_PINNED_PACKAGES]
        self.assertIn("mingw-w64-x86_64-libraqm", names)
        self.assertIn("mingw-w64-x86_64-python-pillow", names)
        script = pacman_install_script()
        self.assertEqual(len(re.findall(r"pacman --noconfirm --needed -U ", script)), 1)

    def test_script_checks_every_download(self):
        for flags_first in (False, True):
            script = pacman_install_script(flags_first)
            self.assertTrue(script.startswith("pacman --noconfirm"), script[:40])
            self.assertIn('"$@"', script)
            self.assertIn(" -S ", script)
            for _n, f, sha in MSYS_PINNED_PACKAGES:
                self.assertIn('echo "%s  %s" | sha256sum -c -' % (sha, f), script)
                self.assertIn(f + ".sig", script)
            self.assertIn("set -e", script)


if __name__ == "__main__":
    unittest.main()
