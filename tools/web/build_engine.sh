#!/bin/bash
# Builds the browser engine: the classic 2D game compiled to WebAssembly with Emscripten.
#
#     source ~/emsdk/emsdk_env.sh
#     tools/web/build_engine.sh            # -> web/engine/pokeemerald.{mjs,wasm}
#
# Needs the game files and host tools in place (tools/fetch_assets.sh, make_tools.mk,
# vita/assets.mk; tools/macos/build.sh or the Deck/Windows flows do all three), emcc, clang
# (any clang with the X86 target, to assemble the data for i386) and Python 3.
#
# The output contains the game's data: it is for running locally, never for publishing.
# The published site gets its data from the player's ROM (docs/WEB_BUILD.md).
#
# Steps, each redone only when its input is newer than its output:
#   1. C: cpp -> preproc (charmap strings, INCBIN) -> emcc -c, as the CMake build does.
#   2. Data and songs: preproc/cpp -> clang --target=i386 -c (GNU as syntax) -> elf2wasm_data.py
#      -> emcc -c. Pointers in the data become wasm relocations; C function pointers need each
#      function's signature, read from step 1's objects.
#   3. emcc link with SDL2, Asyncify and IDBFS.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
OUT="${WEB_BUILD_DIR:-build-web}"
JOBS="${WEB_JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)}"
HOST_CLANG="${WEB_HOST_CLANG:-clang}"
PY="${WEB_PYTHON:-python3}"
GAME_DEFINES="-DNONMATCHING -DPORTABLE -DPLATFORM_SDL2 -DRENDERER_FAST_DRAW -DMODERN=1 -DUBFIX -DPLATFORM_WEB"
# musl defines PAGE_SIZE in limits.h unless strict POSIX is asked for; pokedex.c uses the name.
LIBC_DEFINES="-D_POSIX_C_SOURCE=200809L"

die() { echo "ERROR: $*" >&2; exit 1; }
command -v emcc >/dev/null || die "emcc not found: source emsdk_env.sh first"
command -v "$HOST_CLANG" >/dev/null || die "clang not found (set WEB_HOST_CLANG)"
[ -x tools/preproc/preproc ] || die "host tools missing: make -f make_tools.mk"
[ -f .assets_ok ] || die "game files missing: tools/fetch_assets.sh <your ROM> (see docs/BUILD.md)"

GEN="$OUT/generated"
OBJ="$OUT/obj"
mkdir -p "$GEN" "$OBJ"
export ROOT OUT GEN OBJ GAME_DEFINES LIBC_DEFINES HOST_CLANG PY

newer() { [ ! -e "$2" ] || [ "$1" -nt "$2" ]; }
export -f newer

# ------------------------------------------------------------------ 1. C
compile_c() {
    local src="$1" out="$OBJ/${1%.c}" warn="-w"
    newer "$src" "$out.o" || return 0
    mkdir -p "$(dirname "$out")"
    case "$src" in src/platform/web/*) warn="-Wall -Wextra -Wno-unused-parameter" ;; esac
    emcc -E -sUSE_SDL=2 -std=gnu99 -Wno-trigraphs -iquote include -iquote gflib $GAME_DEFINES $LIBC_DEFINES \
        -include stddef.h "$src" -o "$out.i"
    tools/preproc/preproc "$out.i" charmap.txt > "$out.pp.c"
    emcc -c -sUSE_SDL=2 -x c -std=gnu99 -O2 -fno-strict-aliasing -fwrapv -fno-builtin -fcommon -I . -I sound \
        -iquote include -iquote "$(dirname "$src")" $warn -Wno-implicit-function-declaration \
        -Wno-error=incompatible-pointer-types -Wno-error=int-conversion -Wno-error=implicit-int \
        "$out.pp.c" -o "$out.o" || { echo "FAILED: $src" >&2; return 1; }
}
export -f compile_c

{
    ls src/*.c
    ls src/platform/web/*.c
    printf '%s\n' src/platform/bios.c src/platform/dma.c src/platform/cgb_audio.c \
        src/platform/gba_fast_draw.c src/platform/mods/mod_manager.c src/platform/voxel/3ds_field_view.c
} > "$OUT/c_sources.txt"
echo "=== C: $(wc -l < "$OUT/c_sources.txt" | tr -d ' ') files"
xargs -P "$JOBS" -I{} bash -ec 'compile_c "$@"' _ {} < "$OUT/c_sources.txt"
sed "s|^\(.*\)\.c$|$OBJ/\1.o|" "$OUT/c_sources.txt" > "$OUT/c_objects.txt"

# ------------------------------------------------------------------ 2. data and songs
awk '/^[[:space:]]+def_special[[:space:]]/ { printf ".set SPECIAL_%s, %d\n", $2, id++ }' data/specials.inc \
    > "$GEN/special_ids.inc"
# GNU as treats STR_VAR_1..3 as equal-to-themselves symbols in the stringvar macro; LLVM needs
# values. Any value above a byte keeps them apart from the numeric ids the macro also takes.
printf '.set STR_VAR_1, 0x10001\n.set STR_VAR_2, 0x10002\n.set STR_VAR_3, 0x10003\n' > "$GEN/web_asm_prelude.inc"

assemble() {
    local src="$1" out="$GEN/${1%.s}"
    newer "$src" "$out.o" || return 0
    mkdir -p "$(dirname "$out")"
    case "$src" in
    sound/songs/*)
        sed -e 's/\.4byte/.long/g;s/\.2byte/.short/g' "$src" > "$out.s" ;;
    *)
        { printf '.include "special_ids.inc"\n.include "web_asm_prelude.inc"\n'
          tools/preproc/preproc "$src" charmap.txt \
            | "$HOST_CLANG" -E -P -x assembler-with-cpp -I include -DMODERN=1 -DPORTABLE -DUBFIX - \
            | tools/preproc/preproc -ie "$src" charmap.txt; } > "$out.s" ;;
    esac
    "$HOST_CLANG" --target=i386-unknown-linux-gnu -c -I . -I sound -I "$GEN" -o "$out.o" "$out.s" \
        || { echo "FAILED: $src" >&2; return 1; }
}
export -f assemble

{ ls data/*.s; ls sound/songs/*.s sound/songs/midi/*.s; } > "$OUT/asm_sources.txt"
echo "=== Data and songs: $(wc -l < "$OUT/asm_sources.txt" | tr -d ' ') files"
xargs -P "$JOBS" -I{} bash -ec 'assemble "$@"' _ {} < "$OUT/asm_sources.txt"

echo "=== Function signatures of the C side"
"$PY" -I tools/web/elf2wasm_data.py sigs "$OUT/sigs.json" $(cat "$OUT/c_objects.txt")

to_wasm() {
    local elf="$GEN/${1%.s}.o" out="$GEN/${1%.s}.wasm"
    newer "$elf" "$out.o" || newer "$OUT/sigs.json" "$out.o" || return 0
    "$PY" -I tools/web/elf2wasm_data.py convert "$OUT/sigs.json" "$elf" "$out.s"
    emcc -c "$out.s" -o "$out.o" || { echo "FAILED: $1" >&2; return 1; }
}
export -f to_wasm
xargs -P "$JOBS" -I{} bash -ec 'to_wasm "$@"' _ {} < "$OUT/asm_sources.txt"
sed "s|^\(.*\)\.s$|$GEN/\1.wasm.o|" "$OUT/asm_sources.txt" > "$OUT/asm_objects.txt"

# ------------------------------------------------------------------ 3. link
echo "=== Linking"
cat "$OUT/c_objects.txt" "$OUT/asm_objects.txt" > "$OUT/link.rsp"
ENGINE_DIR="${WEB_ENGINE_DIR:-web/engine}"
mkdir -p "$ENGINE_DIR"
# An ES module the page imports (web/src/main.js): no Emscripten shell page, nothing printed.
emcc -O2 @"$OUT/link.rsp" -o "$ENGINE_DIR/pokeemerald.mjs" \
    -sUSE_SDL=2 -sASYNCIFY -sASYNCIFY_STACK_SIZE=262144 -sSTACK_SIZE=4MB \
    -sINITIAL_MEMORY=128MB -sALLOW_MEMORY_GROWTH -sFORCE_FILESYSTEM -lidbfs.js \
    -sMODULARIZE -sEXPORT_ES6 -sEXPORT_NAME=createEngine -sENVIRONMENT=web \
    -sEXPORTED_FUNCTIONS=_main,_WebInput_SetButtons,_WebPlatform_SetPaused \
    -Wl,--fatal-warnings --pre-js src/platform/web/web_pre.js
ls -la "$ENGINE_DIR"
echo "=== Done: cd web && node tests/serve.mjs 8765, then open http://127.0.0.1:8765/"
