#!/bin/bash
# Builds the browser engine: the classic 2D game compiled to WebAssembly with Emscripten.
#
#     source ~/emsdk/emsdk_env.sh
#     tools/web/build_engine.sh /path/to/your/emerald.gba
#
# Output, all without game data: web/engine/pokeemerald.{mjs,wasm}, the engine with a hole
# wherever the game's data goes, and web/offsets/emerald.json, the table the page uses to fill the
# holes from the player's ROM (tools/web/hollow.py). The ROM is read here only to find each hole's
# bytes in it, and the instrument samples that the downloaded files hold at a higher rate.
#
# Needs the game files and host tools in place (tools/fetch_assets.sh, make_tools.mk,
# vita/assets.mk; tools/macos/build.sh or the Deck/Windows flows do all three), emcc, clang
# (any clang with the X86 target, to assemble the data for i386) and Python 3.
#
# Steps, each redone only when its input is newer than its output. Whatever holds game data is
# built twice, as variants a and b with two different fillers in the holes (hollow.py):
#   1. C: cpp -> preproc (charmap strings) -> emcc -c, as the CMake build does. Before preproc,
#      hollow.py c moves each INCBIN array into a data object of its own, out of the compiler's
#      sight, and turns any other INCBIN into a hole in place.
#   2. Data and songs: preproc/cpp -> clang --target=i386 -c (GNU as syntax) -> elf2wasm_data.py
#      -> emcc -c. Pointers in the data become wasm relocations; C function pointers need each
#      function's signature, read from step 1's objects. .incbin becomes a hole (hollow.py asm);
#      the songs made from .mid files keep only their pointers (elf2wasm_data.py --hollow).
#   3. emcc link of both variants; hollow.py table checks that they differ only in the holes,
#      clears the holes and writes the offset table.
#
# WEB_LANG=es builds the Spanish game for the Spanish dump (BPES), which is then the ROM argument.
# As the CMake build does (docs/SPANISH.md), tools/l10n/stage_spanish.py reads the Spanish text
# and graphics from that ROM into an overlay that replaces the tree's files of the same path. The
# overlay is the player's data too: hollow.py text turns each of its text lists into a hole, and
# variants a and b are built from two copies of it with the two fillers. Output: web/engine-es/
# and web/offsets/emerald-es.json.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
ROM="${1:-}"
[ -f "$ROM" ] && ROM="$(cd "$(dirname "$ROM")" && pwd)/$(basename "$ROM")"
cd "$ROOT"
WEB_3D="${WEB_3D:-0}"
WEB_LANG="${WEB_LANG:-en}"
case "$WEB_LANG" in en) LANG_SUFFIX="" ;; es) LANG_SUFFIX="-es" ;; *) echo "ERROR: WEB_LANG is en or es" >&2; exit 1 ;; esac
if [ "$WEB_3D" = 1 ]; then OUT="${WEB_BUILD_DIR:-build-web3d$LANG_SUFFIX}"; else OUT="${WEB_BUILD_DIR:-build-web$LANG_SUFFIX}"; fi
JOBS="${WEB_JOBS:-$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)}"
HOST_CLANG="${WEB_HOST_CLANG:-clang}"
PY="${WEB_PYTHON:-python3}"
GAME_DEFINES="-DNONMATCHING -DPORTABLE -DPLATFORM_SDL2 -DRENDERER_FAST_DRAW -DMODERN=1 -DUBFIX -DPLATFORM_WEB"
# WEB_3D=1: the Deck's HD-2D layer (voxel world, new UI, post effects) on WebGL, with the Deck's
# defines; its OpenGL 2.1 fixed-function calls go through Emscripten's legacy GL emulation.
PLATFORM_INCLUDES=""
if [ "$WEB_3D" = 1 ]; then
    GAME_DEFINES="$GAME_DEFINES -DPLATFORM_VITA -DPLATFORM_DECK -DVOXEL_SUPPORTED -DVITA_PARALLEL_DRAW -DGL_GLEXT_PROTOTYPES"
    # -msse2: the parallel renderer converts pixels with SSE2, which Emscripten maps to wasm SIMD.
    PLATFORM_INCLUDES="-msimd128 -msse2 -I src/platform -I src/platform/deck/compat -I src/platform/vita -I $OUT/generated"
fi
ASM_LANG_DEFINES=""
if [ "$WEB_LANG" = es ]; then
    GAME_DEFINES="$GAME_DEFINES -DGAME_LANGUAGE_OVERRIDE=LANGUAGE_SPANISH"
    ASM_LANG_DEFINES="-DGAME_LANGUAGE_OVERRIDE=LANGUAGE_SPANISH"
fi
# musl defines PAGE_SIZE in limits.h unless strict POSIX is asked for; pokedex.c uses the name.
LIBC_DEFINES="-D_POSIX_C_SOURCE=200809L"

die() { echo "ERROR: $*" >&2; exit 1; }
[ -f "$ROM" ] || die "usage: tools/web/build_engine.sh /path/to/your/emerald.gba"
command -v emcc >/dev/null || die "emcc not found: source emsdk_env.sh first"
command -v "$HOST_CLANG" >/dev/null || die "clang not found (set WEB_HOST_CLANG)"
[ -x tools/preproc/preproc ] || die "host tools missing: make -f make_tools.mk"
[ -f .assets_ok ] || die "game files missing: tools/fetch_assets.sh <your ROM> (see docs/BUILD.md)"

newer() { [ ! -e "$2" ] || [ "$1" -nt "$2" ]; }
export -f newer

GEN="$OUT/generated"
OBJ="$OUT/obj"
HOLES="$OUT/holes"
mkdir -p "$GEN" "$OBJ" "$HOLES"
L10N="$OUT/l10n"
if [ "$WEB_LANG" = es ]; then
    if [ ! -f "$L10N/.l10n_ok" ]; then
        echo "=== Staging the Spanish overlay from the ROM"
        "$PY" -I tools/l10n/stage_spanish.py --root . --out "$L10N" --rom "$ROM"
    fi
    for v in a b; do
        "$PY" -I tools/web/hollow.py text "$v" "$L10N" "$L10N.$v" "$HOLES/text/overlay.json"
    done
fi
# The overlay copy variant $1 reads (WEB_LANG=es), or nothing.
overlay_of() { if [ "$WEB_LANG" = es ]; then echo "$L10N.$1"; fi; }
export -f overlay_of
# Whether any file of variant $1's overlay copy is newer than $2. A data file pulls in many
# overlay files through .include, so it is redone when any of them changes.
overlay_changed() { [ ! -e "$2" ] || [ -n "$(find "$L10N.$1" -newer "$2" -type f -print -quit)" ]; }
export -f overlay_changed
export ROOT ROM OUT GEN OBJ HOLES GAME_DEFINES LIBC_DEFINES HOST_CLANG PY PLATFORM_INCLUDES WEB_3D WEB_LANG L10N ASM_LANG_DEFINES


# ------------------------------------------------------------------ 1. C
cc_object() {
    emcc -c -sUSE_SDL=2 $PLATFORM_INCLUDES -x c -std=gnu99 -O2 -fno-strict-aliasing -fwrapv -fno-builtin -fcommon -I . -I sound \
        -iquote include -iquote "$(dirname "$1")" $3 -Wno-implicit-function-declaration \
        -Wno-error=incompatible-pointer-types -Wno-error=int-conversion -Wno-error=implicit-int \
        "$2" -o "$4" || { echo "FAILED: $1" >&2; return 1; }
}
export -f cc_object

compile_c() {
    local src="$1" out="$OBJ/${1%.c}" warn="-w" v stage=""
    mkdir -p "$(dirname "$out")"
    case "$src" in src/platform/web/*) warn="-Wall -Wextra -Wno-unused-parameter" ;; esac
    # As in CMakeLists.txt: the stage scenes report their VBlank callbacks to vita_stage.c.
    if [ "$WEB_3D" = 1 ]; then
        case "$src" in src/intro.c|src/title_screen.c|src/credits.c|src/cable_car.c|src/rayquaza_scene.c)
            stage="-DCTR_GBA_STAGE -include src/platform/vita/compat/ctr_gba_stage.h" ;;
        esac
    fi
    if [ "$WEB_LANG" = es ]; then
        # Each variant reads its own copy of the overlay (hollow.py text); a file that the overlay
        # does not touch comes out the same from both and goes on as one.
        local input
        for v in a b; do
            input="$src"
            [ -e "$L10N.$v/$src" ] && input="$L10N.$v/$src"
            if newer "$input" "$out.cpp.$v.i"; then
                emcc -E -sUSE_SDL=2 -std=gnu99 -Wno-trigraphs -iquote "$L10N.$v/include" -iquote "$L10N.$v/src" \
                    -iquote "$L10N.$v" -iquote src -iquote include -iquote gflib $GAME_DEFINES $LIBC_DEFINES \
                    $PLATFORM_INCLUDES $stage -include stddef.h "$input" -o "$out.cpp.$v.i.tmp"
                # The overlay's path in line markers would make the two variants differ.
                sed "s|$L10N\.$v/||g" "$out.cpp.$v.i.tmp" > "$out.cpp.$v.i"
                rm -f "$out.cpp.$v.i.tmp"
            fi
        done
        if cmp -s "$out.cpp.a.i" "$out.cpp.b.i"; then
            cmp -s "$out.cpp.a.i" "$out.i" || cp "$out.cpp.a.i" "$out.i"
        else
            rm -f "$out.i" "$out.o"
        fi
    elif newer "$src" "$out.i"; then
        emcc -E -sUSE_SDL=2 -std=gnu99 -Wno-trigraphs -iquote include -iquote gflib $GAME_DEFINES \
            $LIBC_DEFINES $PLATFORM_INCLUDES $stage -include stddef.h "$src" -o "$out.i"
    fi
    if [ ! -e "$out.i" ] || grep -q 'INCBIN_[US]' "$out.i"; then
        rm -f "$out.o"
        for v in a b; do
            local in_i="$out.i"
            [ -e "$out.i" ] || in_i="$out.cpp.$v.i"
            newer "$in_i" "$out.$v.o" || continue
            WEB_OVERLAY="$(overlay_of "$v")" "$PY" -I tools/web/hollow.py c "$v" "$in_i" "$src" "$out.$v.i" "$out.$v.data.s" \
                "$HOLES/c/${src%.c}.json"
            tools/preproc/preproc "$out.$v.i" charmap.txt > "$out.$v.pp.c"
            cc_object "$src" "$out.$v.pp.c" "$warn" "$out.$v.o"
            emcc -c "$out.$v.data.s" -o "$out.$v.data.o" || { echo "FAILED: $src (data, $v)" >&2; return 1; }
        done
    elif newer "$out.i" "$out.o"; then
        rm -f "$out.a.o" "$out.b.o" "$HOLES/c/${src%.c}.json"
        tools/preproc/preproc "$out.i" charmap.txt > "$out.pp.c"
        cc_object "$src" "$out.pp.c" "$warn" "$out.o"
    fi
}
export -f compile_c

# The object of variant $2 for build path $1 (without .o): the variant's own, or the shared one.
variant() { if [ -e "$1.$2.o" ]; then echo "$1.$2.o"; else echo "$1.o"; fi; }
export -f variant

if [ "$WEB_3D" = 1 ]; then
    mkdir -p "$GEN"
    printf '#define DECK_GAME_VERSION "%s"\n#define DECK_GAME_COMMIT "%s"\n#define DECK_GAME_LANG "%s"\n' \
        "$(head -n 1 VERSION | tr -d '[:space:]')" "$(git rev-parse --short=10 HEAD 2>/dev/null || echo unknown)" "$WEB_LANG" \
        > "$GEN/deck_version.h.tmp"
    cmp -s "$GEN/deck_version.h.tmp" "$GEN/deck_version.h" || mv "$GEN/deck_version.h.tmp" "$GEN/deck_version.h"
    rm -f "$GEN/deck_version.h.tmp"
    {
        ls src/*.c
        ls src/platform/web/*.c | grep -Ev '/(web_hooks|web_main)\.c$'
        ls src/platform/vita/*.c | grep -Ev '/(vita_platform|vita_input|vita_reset)\.c$'
        ls src/platform/voxel/*.c src/platform/ui/*.c
        ls src/platform/deck/*.c | grep -v '/win_gl\.c$'
        printf '%s\n' src/platform/sdl2.c src/platform/widescreen.c src/platform/bios.c src/platform/dma.c \
            src/platform/cgb_audio.c src/platform/gba_fast_draw.c src/platform/gba_fast_draw_b.c \
            src/platform/gba_fast_draw_c.c src/platform/mods/mod_manager.c
    } > "$OUT/c_sources.txt"
else
    {
        ls src/*.c
        ls src/platform/web/*.c | grep -v '/web_deck\.c$'
        printf '%s\n' src/platform/bios.c src/platform/dma.c src/platform/cgb_audio.c \
            src/platform/gba_fast_draw.c src/platform/mods/mod_manager.c src/platform/voxel/3ds_field_view.c
    } > "$OUT/c_sources.txt"
fi
echo "=== C: $(wc -l < "$OUT/c_sources.txt" | tr -d ' ') files"
xargs -P "$JOBS" -I{} bash -ec 'compile_c "$@"' _ {} < "$OUT/c_sources.txt"

# ------------------------------------------------------------------ 2. data and songs
awk '/^[[:space:]]+def_special[[:space:]]/ { printf ".set SPECIAL_%s, %d\n", $2, id++ }' data/specials.inc \
    > "$GEN/special_ids.inc"
# GNU as treats STR_VAR_1..3 as equal-to-themselves symbols in the stringvar macro; LLVM needs
# values. Any value above a byte keeps them apart from the numeric ids the macro also takes.
printf '.set STR_VAR_1, 0x10001\n.set STR_VAR_2, 0x10002\n.set STR_VAR_3, 0x10003\n' > "$GEN/web_asm_prelude.inc"
# constants/tms_hms.inc runs "enum_start ITEM_TM01" in data files that never include items.h. GNU as takes the
# undefined symbol; LLVM refuses to count up from it, so give it the two values.
awk '$1 == "#define" && ($2 == "ITEM_TM01" || $2 == "ITEM_HM01") { printf ".set %s, %s\n", $2, $3 }' \
    include/constants/items.h >> "$GEN/web_asm_prelude.inc"

# The data file $1 for variant $2, preprocessed as the CMake build does, to stdout.
preprocess_asm() {
    local overlay input="$1"
    overlay="$(overlay_of "$2")"
    [ -n "$overlay" ] && [ -e "$overlay/$1" ] && input="$overlay/$1"
    printf '.include "special_ids.inc"\n.include "web_asm_prelude.inc"\n'
    tools/preproc/preproc ${overlay:+-O "$overlay"} "$input" charmap.txt \
        | "$HOST_CLANG" -E -P -x assembler-with-cpp -I include -DMODERN=1 -DPORTABLE -DUBFIX $ASM_LANG_DEFINES - \
        | tools/preproc/preproc -ie "$input" charmap.txt
}
export -f preprocess_asm

assemble() {
    local src="$1" out="$GEN/${1%.s}" v
    mkdir -p "$(dirname "$out")"
    if [ "$WEB_LANG" = es ] && [ "${src#data/}" != "$src" ]; then
        # As in compile_c: each variant from its own overlay copy, one file when they agree.
        for v in a b; do
            if newer "$src" "$out.pp.$v.s" || overlay_changed "$v" "$out.pp.$v.s"; then
                preprocess_asm "$src" "$v" | sed "s|$L10N\.$v/||g" > "$out.pp.$v.s.tmp"
                if [ "$src" = data/sound_data.s ]; then
                    "$PY" -I tools/web/hollow.py rom-samples "$ROM" "$out.pp.$v.s.tmp" "$OUT/rom_samples"
                fi
                mv "$out.pp.$v.s.tmp" "$out.pp.$v.s"
            fi
        done
        if cmp -s "$out.pp.a.s" "$out.pp.b.s"; then
            cmp -s "$out.pp.a.s" "$out.s" || cp "$out.pp.a.s" "$out.s"
        else
            rm -f "$out.s" "$out.o"
        fi
    elif newer "$src" "$out.s"; then
        case "$src" in
        sound/songs/*)
            # GNU as for ARM reads ".align n" as 2^n bytes, for i386 as n bytes: .p2align keeps
            # the GBA layout, so the songs match the ROM's.
            sed -E -e 's/\.4byte/.long/g;s/\.2byte/.short/g' \
                -e 's/^([[:space:]]*)\.align([[:space:]])/\1.p2align\2/' "$src" > "$out.s" ;;
        *)
            preprocess_asm "$src" en > "$out.s.tmp"
            if [ "$src" = data/sound_data.s ]; then
                "$PY" -I tools/web/hollow.py rom-samples "$ROM" "$out.s.tmp" "$OUT/rom_samples"
            fi
            mv "$out.s.tmp" "$out.s" ;;
        esac
    fi
    if [ ! -e "$out.s" ] || grep -q '\.incbin' "$out.s"; then
        rm -f "$out.o"
        for v in a b; do
            local in_s="$out.s"
            [ -e "$out.s" ] || in_s="$out.pp.$v.s"
            newer "$in_s" "$out.$v.o" || continue
            WEB_OVERLAY="$(overlay_of "$v")" "$PY" -I tools/web/hollow.py asm "$v" "$in_s" "$src" "$out.$v.s" "$HOLES/s/${src%.s}.json"
            "$HOST_CLANG" --target=i386-unknown-linux-gnu -c -I . -I sound -I "$GEN" -o "$out.$v.o" "$out.$v.s" \
                || { echo "FAILED: $src ($v)" >&2; return 1; }
        done
    elif newer "$out.s" "$out.o"; then
        "$HOST_CLANG" --target=i386-unknown-linux-gnu -c -I . -I sound -I "$GEN" -o "$out.o" "$out.s" \
            || { echo "FAILED: $src" >&2; return 1; }
    fi
}
export -f assemble

{ ls data/*.s; ls sound/songs/*.s sound/songs/midi/*.s; } > "$OUT/asm_sources.txt"
echo "=== Data and songs: $(wc -l < "$OUT/asm_sources.txt" | tr -d ' ') files"
xargs -P "$JOBS" -I{} bash -ec 'assemble "$@"' _ {} < "$OUT/asm_sources.txt"

echo "=== Function signatures of the C side"
"$PY" -I tools/web/elf2wasm_data.py sigs "$OUT/sigs.json" \
    $(sed 's/\.c$//' "$OUT/c_sources.txt" | while read -r s; do variant "$OBJ/$s" a; done)

to_wasm() {
    local base="$GEN/${1%.s}" v elf out
    for v in a b; do
        case "$1" in
        sound/songs/midi/*)
            # Every byte of these songs comes from the downloaded .mid files: all but the pointers
            # become a hole.
            elf="$base.o" out="$base.$v.wasm"
            newer "$elf" "$out.o" || newer "$OUT/sigs.json" "$out.o" || continue
            "$PY" -I tools/web/elf2wasm_data.py convert "$OUT/sigs.json" "$elf" "$out.s" \
                --hollow "$HOLES/songs/${1%.s}.json" "$1" "$v" ;;
        *)
            elf="$(variant "$base" "$v")" out="${elf%.o}.wasm"
            newer "$elf" "$out.o" || newer "$OUT/sigs.json" "$out.o" || continue
            "$PY" -I tools/web/elf2wasm_data.py convert "$OUT/sigs.json" "$elf" "$out.s" ;;
        esac
        emcc -c "$out.s" -o "$out.o" || { echo "FAILED: $1 ($v)" >&2; return 1; }
    done
}
export -f to_wasm
xargs -P "$JOBS" -I{} bash -ec 'to_wasm "$@"' _ {} < "$OUT/asm_sources.txt"

for v in a b; do
    { sed 's/\.c$//' "$OUT/c_sources.txt" | while read -r s; do
          variant "$OBJ/$s" "$v"
          [ ! -e "$OBJ/$s.$v.data.o" ] || echo "$OBJ/$s.$v.data.o"
      done
      sed 's/\.s$//' "$OUT/asm_sources.txt" | while read -r s; do
          case "$s" in
          sound/songs/midi/*) echo "$GEN/$s.$v.wasm.o" ;;
          *) o="$(variant "$GEN/$s" "$v")"; echo "${o%.o}.wasm.o" ;;
          esac
      done; } > "$OUT/link.$v.rsp"
done

# ------------------------------------------------------------------ 3. link
ENGINE_DIR="${WEB_ENGINE_DIR:-web/engine$LANG_SUFFIX}"
TABLE="${WEB_TABLE:-web/offsets/emerald$LANG_SUFFIX.json}"
# An ES module the page imports (web/src/main.js): no Emscripten shell page, nothing printed. The
# page fills the holes from preRun, so it needs HEAPU8.
# EMULATE_FUNCTION_POINTER_CASTS: the game calls many functions through pointers of another type
# (every script special as u16 (*)(void), callnative targets, casts in C). The GBA does not mind;
# WebAssembly traps on any indirect call whose signature differs, so these calls are adapted.
LINK_3D=""
EXPORTS_3D=""
if [ "$WEB_3D" = 1 ]; then
    # The 3D scene's resolution, from the page's Resolution setting (web_deck.c).
    EXPORTS_3D=",_WebPlatform_SetRenderScale,_WebPerf_Read"
    # The voxel and UI files the Deck build ships next to the game (assets/voxel, assets/ui): made
    # by this project, so they can be served. followers/ and ui2/ hold Nintendo's sprites and stay
    # out; the game runs without them, as on the Deck.
    # GL_UNSAFE_OPTS=0: with the default on, the emulation skips setting the vertex attributes
    # again when only the bound VBO changed, so chunk after chunk drew from the previous chunk's
    # buffer (ground missing or stretched).
    LINK_3D="-sLEGACY_GL_EMULATION -sGL_UNSAFE_OPTS=0 --js-library src/platform/web/web_glemu.js -Wl,--wrap=fopen
        --preload-file assets/voxel@/app0/voxel --preload-file assets/ui@/app0/ui"
fi
for v in a b; do
    echo "=== Linking variant $v"
    mkdir -p "$OUT/$v"
    emcc -O2 @"$OUT/link.$v.rsp" -o "$OUT/$v/pokeemerald.mjs" -Wl,--Map="$OUT/$v/link.map" \
        -sUSE_SDL=2 -sASYNCIFY -sASYNCIFY_STACK_SIZE=262144 -sSTACK_SIZE=4MB -sEMULATE_FUNCTION_POINTER_CASTS \
        -sINITIAL_MEMORY=128MB -sALLOW_MEMORY_GROWTH -sFORCE_FILESYSTEM -lidbfs.js \
        -sMODULARIZE -sEXPORT_ES6 -sEXPORT_NAME=createEngine -sENVIRONMENT=web \
        -sEXPORTED_FUNCTIONS=_main,_WebInput_SetButtons,_WebPlatform_SetPaused,_WebPlatform_SetSpeed,_WebState_HeapTop,_WebState_Reserve,_WebState_BeforeRestore,_WebState_AfterRestore,_malloc$EXPORTS_3D \
        -sEXPORTED_RUNTIME_METHODS=HEAPU8,FS \
        $LINK_3D -Wl,--fatal-warnings --pre-js src/platform/web/web_pre.js
done

echo "=== Checking the holes and finding their bytes in the ROM"
mkdir -p "$ENGINE_DIR" "$(dirname "$TABLE")"
"$PY" -I tools/web/hollow.py table "$OUT/a/pokeemerald.wasm" "$OUT/a/link.map" \
    "$OUT/b/pokeemerald.wasm" "$OUT/b/link.map" "$ROM" "$HOLES" "$ENGINE_DIR/pokeemerald.wasm" "$TABLE"
# The instruments the page may swap for the downloaded ones, on the player's request (web/src/music.js).
SOUND_DATA="$GEN/data/sound_data.s"
[ -e "$SOUND_DATA" ] || SOUND_DATA="$GEN/data/sound_data.pp.a.s"
"$PY" -I tools/web/hollow.py samples "$OUT/a/pokeemerald.wasm" "$OUT/a/link.map" \
    "$OUT/b/pokeemerald.wasm" "$OUT/b/link.map" "$SOUND_DATA" tools/assets/manifest.txt "$TABLE"
cp "$OUT/a/pokeemerald.mjs" "$ENGINE_DIR/pokeemerald.mjs"
# The 3D build's voxel and UI files, which the module fetches next to itself.
[ "$WEB_3D" = 1 ] && cp "$OUT/a/pokeemerald.data" "$ENGINE_DIR/pokeemerald.data"
ls -la "$ENGINE_DIR" "$TABLE"
echo "=== Done: cd web && node tests/serve.mjs 8765, then open http://127.0.0.1:8765/"
