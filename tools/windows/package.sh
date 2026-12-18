#!/bin/bash
# Packs the build into dist-win/ (the game folder) and pokeemerald-win.zip. Never copies saves:
# only settings.txt is seeded into userdata/. Run after build.sh (build.bat does both).
set -eEo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
. "$ROOT/tools/windows/lib_cache.sh"
bravely_trap package.sh
STUBS="${BRAVELY_STUBS:+$BRAVELY_STUBS:}"          # tests only: stand-in tools first
export PATH="${STUBS}/mingw64/bin:/usr/bin"
MG32="${BRAVELY_STUBS:-/mingw32/bin}"
LANG_CODE="en"
while [ $# -gt 0 ]; do
    case "$1" in
        --lang) LANG_CODE="${2:-}"; shift 2 ;;
        *) echo "ERROR: unknown argument: $1" >&2; exit 1 ;;
    esac
done
case "$LANG_CODE" in en|es) ;; *) echo "ERROR: --lang must be 'en' or 'es'" >&2; exit 1 ;; esac
if [ "$LANG_CODE" = "es" ]; then
    SRC="build-win-es/out/dist"
    OUT="dist-win-es"
    ZIP="pokeemerald-win-es.zip"
else
    SRC="build-win/out/dist"
    OUT="dist-win"
    ZIP="pokeemerald-win.zip"
fi
[ -f "$SRC/pokeemerald.exe" ] || { echo "ERROR: build first (tools/windows/build.sh)" >&2; exit 1; }
rm -rf "$OUT" "$ZIP"
mkdir -p "$OUT/userdata"
cp "$SRC/pokeemerald.exe" "$SRC/run.bat" "$OUT/"
"$MG32/strip" "$OUT/pokeemerald.exe"   # 32 MB with symbols, about a third without
cp -r "$SRC/app0" "$OUT/app0"
cp "$SRC/userdata/settings.txt" "$OUT/userdata/settings.txt"
cp tools/windows/README_WINDOWS.txt "$OUT/README.txt"
# SDL2 is linked statically; list any DLL the exe still needs besides the Windows ones
if command -v objdump >/dev/null; then
    echo "DLL imports of pokeemerald.exe:"
    "$MG32/objdump" -p "$OUT/pokeemerald.exe" | grep "DLL Name" | sort -u
fi
python -m zipfile -c "$ZIP" "$OUT"
ls -l "$ZIP"
