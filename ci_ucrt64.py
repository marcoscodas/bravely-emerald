import os, subprocess, sys
sys.path.insert(0, os.path.join("tools", "builder"))
from core.constants import MSYS_PACKAGES, pacman_install_script
from core.builder import Builder
BASH = r"C:\msys64\usr\bin\bash.exe"
def sh(script, args=(), msystem="MSYS", check=True):
    print("\n>>>", msystem, script[:200], flush=True)
    r = subprocess.run([BASH, "-lc", script, "builder", *args], env=dict(os.environ, MSYSTEM=msystem, CHERE_INVOKING="1"))
    print("exit", r.returncode, flush=True)
    if check and r.returncode:
        sys.exit(1)
sh("pacman -Q | grep mingw-w64 || echo 'fresh: no mingw packages'")
sh("pacman --noconfirm -Syu", check=False)
sh("pacman --noconfirm -Syu")
sh(pacman_install_script(), MSYS_PACKAGES)
b = Builder(os.getcwd())
b.msys_root = r"C:\msys64"
missing = b._missing_packages()
print("missing:", missing, flush=True)
assert missing == ([], None), missing
sh("! pacman -Q | grep '^mingw-w64-x86_64-'")
sh('command -v python gcc pkg-config; python -c "import PIL; from PIL import Image, ImageDraw, ImageFont, features; Image.new(chr(82)+chr(71)+chr(66),(8,8)).save(\'t.png\'); print(PIL.__version__, features.check(\'raqm\'))"', msystem="UCRT64")
sh('make -f make_tools.mk -j4 CC="gcc -static" CXX="g++ -static"', msystem="UCRT64")
sh("ls -l tools/preproc/preproc.exe tools/gbagfx/gbagfx.exe; objdump -p tools/gbagfx/gbagfx.exe | grep 'DLL Name'; tools/gbagfx/gbagfx.exe t.png t.4bpp; echo gbagfx=$?", msystem="UCRT64")
sh('export PATH=/mingw32/bin:/ucrt64/bin:/usr/bin; test "$(gcc -dumpmachine)" = i686-w64-mingw32 && test "$(command -v python)" = /ucrt64/bin/python && test "$(command -v cmake)" && command -v cmake python gcc')
print("ALL OK")
