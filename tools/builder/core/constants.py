"""Facts taken from the repository's own docs and scripts."""
import os
import re
import sys

# --- facts taken from the repository's own docs and scripts ---------------------------------
ROM_SIZE = 16 * 1024 * 1024            # tools/fetch_assets.sh: size 16777216
ROM_TITLE = b"POKEMON EMER"            # offset 0xA0, 12 bytes
EMERALD_US_SHA1 = "f3ae088181bf583e55daf962a92bb46f4f1d07b7"   # tools/fetch_assets.sh EMERALD_US_SHA1
EMERALD_ES_SHA1 = "fe1558a3dcb0360ab558969e09b690888b846dd9"   # clean Pokemon Emerald Spain (BPES)
MSYS_PACKAGES = [                       # docs/WINDOWS_BUILD.md, Rebuild step 1
    "make", "git", "cmake", "tar", "patch", "diffutils", "python", "zip", "unzip",
    "mingw-w64-i686-toolchain", "mingw-w64-i686-cmake", "mingw-w64-i686-ninja",
    "mingw-w64-x86_64-gcc", "mingw-w64-x86_64-libpng", "mingw-w64-x86_64-pkgconf",
    "mingw-w64-x86_64-python",          # Pillow goes into this Python; the pinned package does not pull it in
]
# MSYS2 is phasing out its MINGW64 environment (https://www.msys2.org/news/, 2026-03-15 and 2026-10-24) and has dropped
# Pillow and some of its libraries from the mingw64 repository, so `pacman -S` answers "target not found". The package files stay on
# repo.msys2.org, so they are installed from there, checked against these SHA-256 sums, libraries first
# (Pillow needs libraqm and libavif, libavif needs libyuv). Python Pillow 13.0.0 is built for Python 3.14: a stopgap until the host tools move to UCRT64.
MSYS_PINNED_BASE = "https://repo.msys2.org/mingw/mingw64"
MSYS_PINNED_PACKAGES = [                # (package name, file on MSYS_PINNED_BASE, sha256 of the file)
    ("mingw-w64-x86_64-libyuv", "mingw-w64-x86_64-libyuv-1924.r2921.644251f25-2-any.pkg.tar.zst",
     "6a1457f9ec1873f80cbc907138a207897bada49efba56062e2b40bda4269dd6d"),
    ("mingw-w64-x86_64-libavif", "mingw-w64-x86_64-libavif-1.4.2-2-any.pkg.tar.zst",
     "44b3a5e9a0993d8effe1d7270c3a5109c25d53971c7266274e26271523148887"),
    ("mingw-w64-x86_64-libraqm", "mingw-w64-x86_64-libraqm-0.11.0-1-any.pkg.tar.zst",
     "6d3b67be482b20a6bc1bec30b4fdf54dfee4731cf9ca1ece3c8398e76bc27b2b"),
    ("mingw-w64-x86_64-python-pillow", "mingw-w64-x86_64-python-pillow-13.0.0-1-any.pkg.tar.zst",
     "43bfd8de0cb4523f23f32e64cb7c923810a09e37257e06e579ccff072d7944e9"),
]


def pinned_install_script():
    """Shell text appended to the pacman install script: download, check and install the pinned packages."""
    parts = ['d=$(mktemp -d)', 'cd "$d"']
    for _name, f, sha in MSYS_PINNED_PACKAGES:
        url = "%s/%s" % (MSYS_PINNED_BASE, f)
        parts.append('curl -fsSL --retry 3 --retry-delay 5 -o %s %s' % (f, url))
        parts.append('curl -fsSL --retry 3 --retry-delay 5 -o %s.sig %s.sig' % (f, url))
        parts.append('echo "%s  %s" | sha256sum -c -' % (sha, f))
    parts.append('pacman --noconfirm --needed -U %s' % " ".join(f for _n, f, _s in MSYS_PINNED_PACKAGES))
    # With --noconfirm, pacman skips a package whose dependency it cannot find and still exits 0.
    parts.append('pacman -Q %s' % " ".join(n for n, _f, _s in MSYS_PINNED_PACKAGES))
    return " && ( set -e; " + "; ".join(parts) + " )"


def pacman_install_script(flags_first=False):
    """The install step's script: the repository packages (arguments), then the pinned ones."""
    base = 'pacman --noconfirm -S --needed "$@"' if flags_first else 'pacman --noconfirm --needed -S "$@"'
    return base + pinned_install_script()

APP_VERSION = "1.5.0"
MSYS_DEFAULT_ROOT = "C:\\msys64"
SDL2_VERSION = "2.32.10"
SDL2_IMAGE_VERSION = "2.8.12"
# rough download sizes in MB, shown by the plan (the real ones are logged by the build)
DOWNLOAD_MB = {"msys2": 85, "packages": 900, "deps": 12, "assets": 40}
# A dated release with its checksum, not "latest": GitHub's latest became the nightly build, which publishes no checksum.
# The build updates the MSYS2 packages afterwards, so an older installer is fine. To move it, change all three lines; the
# hash is in the release's .sha256 file.
MSYS_INSTALLER_FILE = "msys2-x86_64-20261120.exe"
MSYS_INSTALLER_URL = "https://github.com/msys2/msys2-installer/releases/download/2026-11-20/" + MSYS_INSTALLER_FILE
MSYS_INSTALLER_SHA256 = "8b715fa9e2a667f5c21b34a02d75185eead325370b9a7e5851cf56ae09160370"
MSYS_INSTALLER_HOST_OK = ("https://github.com/msys2/msys2-installer/",)
MIN_FREE_GB = 15
HARD_MIN_FREE_GB = 4

SETTING_KEYS = {"targets": list, "rom": str, "dir": str, "jobs": int, "low_priority": bool,
                "run_test": bool, "container": str, "msys_root": str,
                "own_checkout": str, "classic_font": bool, "source_dir": str, "cpu": str, "lang": str}
CONTAINER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,40}$")

LEGAL_NOTE = ("Build from your own Pokemon Emerald cartridge dump only. The result contains Nintendo's game data: "
              "use it yourself and do not share it. This repository and this app hold no ROM and no game data.")

REPO_URL = "https://github.com/marcoscodas/bravely-emerald"
