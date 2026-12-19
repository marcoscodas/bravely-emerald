#!/bin/bash
# macOS build. The game is a 32-bit x86 program and macOS runs no 32-bit code of its own, so this
# cross-compiles the Windows build (tools/windows) with a MinGW-w64 toolchain hosted on macOS and
# wraps it in "Bravely Emerald.app", which starts it through Wine. See docs/MACOS_BUILD.md.
#
#   tools/macos/build.sh /path/to/your/pokemon_emerald.gba [--clean]
#
# Needs: Xcode Command Line Tools (clang, make, git, python3), cmake, curl, and an internet connection.
# Everything else (MinGW-w64 GCC, GNU make, libpng, Pillow, SDL2) is downloaded into build-mac/.
# Result: build-mac/Bravely Emerald.app
# Every part that is already done is skipped with a line saying so.
set -eEo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
. "$ROOT/tools/windows/lib_cache.sh"
bravely_trap tools/macos/build.sh

ROM=""
CLEAN=0
for a in "$@"; do
    case "$a" in
        --clean) CLEAN=1 ;;
        *) ROM="$a" ;;
    esac
done

W="$ROOT/build-mac"
DL="$W/dl"
TC="$W/toolchain"
HOSTDEPS="$W/hostdeps"
DEPS="$W/deps"
BUILD_DIR="$W/out"
JOBS=$(sysctl -n hw.ncpu 2>/dev/null || echo 4)
step() { echo; echo "=== $* ==="; }
have() { echo "already done: $*"; }

[ "$(uname -s)" = "Darwin" ] || die "this script is for macOS"
case "$ROOT" in *"'"*) die "the folder path holds an apostrophe; move the repository somewhere else" ;; esac
for t in clang git curl cmake python3 shasum; do
    command -v "$t" >/dev/null || die "'$t' is needed (clang, git and python3 come with: xcode-select --install; cmake: https://cmake.org/download)"
done
[ "$CLEAN" -eq 1 ] && rm -rf "$BUILD_DIR"
mkdir -p "$DL"

# fetch <file> <url> <sha256>: download once into build-mac/dl and check it
fetch() {
    if [ -f "$DL/$1" ] && [ "$(shasum -a 256 "$DL/$1" | cut -d' ' -f1)" = "$3" ]; then
        echo "already downloaded: $1"
        return 0
    fi
    rm -f "$DL/$1" "$DL/$1.part"
    echo "downloading $1"
    curl -fL --retry 3 --retry-delay 5 --progress-bar -o "$DL/$1.part" "$2"
    [ "$(shasum -a 256 "$DL/$1.part" | cut -d' ' -f1)" = "$3" ] || die "$1: the download does not match its checksum"
    mv "$DL/$1.part" "$DL/$1"
}

# ---------------------------------------------------------------- MinGW-w64 GCC (cross compiler, 32-bit Windows target)
XPACK_VERSION=15.2.0-2
case "$(uname -m)" in
    arm64)  XPACK_ARCH=darwin-arm64; XPACK_SHA=c8fc4519e966678c47f150aba13f4ca7cea563806137c6486920ebcda3f991d7 ;;
    x86_64) XPACK_ARCH=darwin-x64;   XPACK_SHA=${XPACK_SHA_X64:-} ;;
    *) die "unknown machine $(uname -m)" ;;
esac
if [ -x "$TC/bin/i686-w64-mingw32-gcc" ] && [ "$(cat "$TC/.version" 2>/dev/null)" = "$XPACK_VERSION" ]; then
    have "MinGW-w64 GCC $XPACK_VERSION (build-mac/toolchain)"
else
    step "MinGW-w64 GCC $XPACK_VERSION (about 290 MB)"
    [ -n "$XPACK_SHA" ] || die "Intel Macs: set XPACK_SHA_X64 to the SHA-256 of xpack-mingw-w64-gcc-$XPACK_VERSION-darwin-x64.tar.gz (not verified by this script's author)"
    XPACK_FILE="xpack-mingw-w64-gcc-$XPACK_VERSION-$XPACK_ARCH.tar.gz"
    fetch "$XPACK_FILE" "https://github.com/xpack-dev-tools/mingw-w64-gcc-xpack/releases/download/v$XPACK_VERSION/$XPACK_FILE" "$XPACK_SHA"
    rm -rf "$TC"
    mkdir -p "$TC"
    tar xzf "$DL/$XPACK_FILE" -C "$TC" --strip-components 1
    echo "$XPACK_VERSION" > "$TC/.version"
fi
MG="$TC/bin/i686-w64-mingw32"
[ "$("$MG-gcc" -dumpmachine)" = "i686-w64-mingw32" ] || die "wrong compiler"

# ---------------------------------------------------------------- GNU make 4 (Apple ships 3.81; the asset rules need 4)
MAKE_VERSION=4.4.1
GMAKE="$HOSTDEPS/bin/make"
if [ -x "$GMAKE" ]; then
    have "GNU make $MAKE_VERSION"
else
    step "GNU make $MAKE_VERSION"
    fetch "make-$MAKE_VERSION.tar.gz" "https://ftpmirror.gnu.org/make/make-$MAKE_VERSION.tar.gz" dd16fb1d67bfab79a72f5e8390735c49e3e8e70b4945a15ab1f81ddb78658fb3
    rm -rf "$W/src/make-$MAKE_VERSION"
    mkdir -p "$W/src"
    tar xzf "$DL/make-$MAKE_VERSION.tar.gz" -C "$W/src"
    (cd "$W/src/make-$MAKE_VERSION" && ./configure --quiet --prefix="$HOSTDEPS" --disable-nls --without-guile > /dev/null && sh build.sh > /dev/null && ./make --quiet install > /dev/null)
    [ -x "$GMAKE" ] || die "GNU make did not build"
fi

# ---------------------------------------------------------------- libpng for the host tools (gbagfx)
PNG_VERSION=1.6.50
if [ -f "$HOSTDEPS/lib/libpng16.a" ]; then
    have "libpng $PNG_VERSION for the host tools"
else
    step "libpng $PNG_VERSION for the host tools"
    fetch "libpng-$PNG_VERSION.tar.gz" "https://downloads.sourceforge.net/project/libpng/libpng16/$PNG_VERSION/libpng-$PNG_VERSION.tar.gz" 708f4398f996325819936d447f982e0db90b6b8212b7507e7672ea232210949a
    rm -rf "$W/src/libpng-$PNG_VERSION"
    mkdir -p "$W/src"
    tar xzf "$DL/libpng-$PNG_VERSION.tar.gz" -C "$W/src"
    cmake -S "$W/src/libpng-$PNG_VERSION" -B "$W/src/libpng-$PNG_VERSION/build" -DCMAKE_BUILD_TYPE=Release \
        -DCMAKE_MAKE_PROGRAM="$GMAKE" -G "Unix Makefiles" -DPNG_SHARED=OFF -DPNG_STATIC=ON -DPNG_FRAMEWORK=OFF \
        -DPNG_TESTS=OFF -DPNG_TOOLS=OFF -DCMAKE_INSTALL_PREFIX="$HOSTDEPS" > /dev/null
    cmake --build "$W/src/libpng-$PNG_VERSION/build" -j"$JOBS" > /dev/null
    cmake --install "$W/src/libpng-$PNG_VERSION/build" > /dev/null
fi
# The tool makefiles ask pkg-config where libpng is. This stand-in answers with the copy above, so the build needs no
# pkg-config and never picks a libpng made for another processor (an Intel Homebrew on an Apple Silicon Mac).
mkdir -p "$W/shim"
cat > "$W/shim/pkg-config" <<EOF
#!/bin/sh
for a in "\$@"; do
    case "\$a" in
        --cflags) printf '%s\n' "-I$HOSTDEPS/include" ;;
        --libs-only-L) printf '%s\n' "-L$HOSTDEPS/lib" ;;
        --libs) printf '%s\n' "-L$HOSTDEPS/lib -lpng16 -lz" ;;
    esac
done
EOF
chmod +x "$W/shim/pkg-config"

# ---------------------------------------------------------------- Python with Pillow (own venv, nothing installed system-wide)
PY="$W/venv/bin/python3"
if [ -x "$PY" ] && "$PY" -c "import PIL" 2>/dev/null; then
    have "Python with Pillow (build-mac/venv)"
else
    step "Python environment with Pillow"
    python3 -m venv "$W/venv"
    "$PY" -m pip install --quiet --disable-pip-version-check pillow
fi
# Tools first on PATH: our make (as "make" and "gmake"), the pkg-config stand-in, the venv's python3 and python.
ln -sf "$GMAKE" "$HOSTDEPS/bin/gmake"
[ -e "$W/venv/bin/python" ] || ln -s python3 "$W/venv/bin/python"
export PATH="$W/shim:$HOSTDEPS/bin:$W/venv/bin:$PATH"

# ---------------------------------------------------------------- SDL2 and SDL2_image (static, 32-bit Windows)
cat > "$W/mingw32.cmake" <<EOF
set(CMAKE_SYSTEM_NAME Windows)
set(CMAKE_SYSTEM_PROCESSOR i686)
set(CMAKE_C_COMPILER "$MG-gcc")
set(CMAKE_CXX_COMPILER "$MG-g++")
set(CMAKE_RC_COMPILER "$MG-windres")
set(CMAKE_AR "$MG-ar")
set(CMAKE_RANLIB "$MG-ranlib")
set(CMAKE_FIND_ROOT_PATH "$TC/i686-w64-mingw32" "$DEPS")
set(CMAKE_FIND_ROOT_PATH_MODE_PROGRAM NEVER)
set(CMAKE_FIND_ROOT_PATH_MODE_LIBRARY ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_INCLUDE ONLY)
set(CMAKE_FIND_ROOT_PATH_MODE_PACKAGE ONLY)
EOF
if [ "$(deps_state "$DEPS")" = "present" ]; then
    have "SDL2 $SDL2_VERSION and SDL2_image $SDL2_IMAGE_VERSION are built (build-mac/deps)"
else
    step "SDL2 and SDL2_image (static, 32-bit)"
    SDL=SDL2-$SDL2_VERSION
    IMG=SDL2_image-$SDL2_IMAGE_VERSION
    fetch $SDL.tar.gz "https://github.com/libsdl-org/SDL/releases/download/release-$SDL2_VERSION/$SDL.tar.gz" 5f5993c530f084535c65a6879e9b26ad441169b3e25d789d83287040a9ca5165
    fetch $IMG.tar.gz "https://github.com/libsdl-org/SDL_image/releases/download/release-$SDL2_IMAGE_VERSION/$IMG.tar.gz" 393f5efb50536ec13ca4f4affb69cc9966d3c3f969e6c5e701faddf9f9785381
    rm -rf "$DEPS" "$W/src/$SDL" "$W/src/$IMG"
    mkdir -p "$W/src" "$DEPS"
    tar xzf "$DL/$SDL.tar.gz" -C "$W/src"
    tar xzf "$DL/$IMG.tar.gz" -C "$W/src"
    CM=(-G "Unix Makefiles" -DCMAKE_MAKE_PROGRAM="$GMAKE" -DCMAKE_TOOLCHAIN_FILE="$W/mingw32.cmake" -DCMAKE_BUILD_TYPE=Release -DCMAKE_INSTALL_PREFIX="$DEPS")
    run_logged "$W/last-deps.log" cmake -S "$W/src/$SDL" -B "$W/src/$SDL/build" "${CM[@]}" -DSDL_STATIC=ON -DSDL_SHARED=OFF -DSDL_TESTS=OFF > /dev/null
    run_logged "$W/last-deps.log" cmake --build "$W/src/$SDL/build" -j"$JOBS" > /dev/null
    cmake --install "$W/src/$SDL/build" > /dev/null
    run_logged "$W/last-deps.log" cmake -S "$W/src/$IMG" -B "$W/src/$IMG/build" "${CM[@]}" -DBUILD_SHARED_LIBS=OFF \
        -DCMAKE_PREFIX_PATH="$DEPS" -DSDL2IMAGE_VENDORED=OFF -DSDL2IMAGE_SAMPLES=OFF \
        -DSDL2IMAGE_TESTS=OFF -DSDL2IMAGE_DEPS_SHARED=OFF -DSDL2IMAGE_PNG=ON -DSDL2IMAGE_JPG=OFF \
        -DSDL2IMAGE_TIF=OFF -DSDL2IMAGE_WEBP=OFF -DSDL2IMAGE_AVIF=OFF -DSDL2IMAGE_JXL=OFF -DSDL2IMAGE_QOI=OFF > /dev/null
    run_logged "$W/last-deps.log" cmake --build "$W/src/$IMG/build" -j"$JOBS" > /dev/null
    cmake --install "$W/src/$IMG/build" > /dev/null
    [ "$(deps_state "$DEPS")" = present ] || die "the SDL2 build finished but $DEPS is not complete"
fi
BRAVELY_LOG=""

# ---------------------------------------------------------------- the game files
# fetch_assets.sh checks the ROM, downloads the decompilation's files and generates the port's own. Its last step
# reads the converted graphics, so on a clean tree it runs twice with the host tools and the conversion in between.
if [ -f .assets_ok ] && [ -f graphics/pokemon/bulbasaur/front.png ] && [ -f assets/ui2/ui_atlas.bin ]; then
    have "game files (.assets_ok)"
    FIRST_FETCH=0
else
    [ -n "$ROM" ] || die "the game files are missing: run tools/macos/build.sh <your Pokemon Emerald .gba dump>"
    [ -f "$ROM" ] || die "'$ROM' does not exist"
    step "Game files, first pass"
    FETCH_NO_CONVERT=1 bash ./tools/fetch_assets.sh "$ROM" || true   # stops at the generators on a clean tree; checked below
    [ -f graphics/pokemon/bulbasaur/front.png ] || die "the game files were not downloaded (see the messages above)"
    FIRST_FETCH=1
fi

TOOLS_BUILT=1
for t in aif2pcm gbagfx jsonproc mapjson mid2agb preproc scaninc; do
    [ -x "tools/$t/$t" ] || TOOLS_BUILT=0
done
if [ "$TOOLS_BUILT" -eq 1 ]; then
    have "host tools are built"
else
    step "Building the host tools"
    # A Command Line Tools update can leave a stale, half-empty usr/include/c++/v1 behind that clang++ searches before
    # the SDK's complete one ("'string' file not found"). When a one-line program fails that way, name the SDK's copy.
    HOST_CXX="clang++"
    if ! printf '#include <string>\nint main(){return 0;}\n' | clang++ -x c++ -fsyntax-only - 2>/dev/null; then
        HOST_CXX="clang++ -nostdinc++ -isystem $(xcrun --show-sdk-path)/usr/include/c++/v1"
        printf '#include <string>\nint main(){return 0;}\n' | $HOST_CXX -x c++ -fsyntax-only - ||
            die "clang++ cannot find the C++ headers: reinstall the Command Line Tools (xcode-select --install)"
        echo "clang++ does not find its own C++ headers: using the SDK's copy"
    fi
    "$GMAKE" -f make_tools.mk -j"$JOBS" CC=clang CXX="$HOST_CXX"
fi

step "Converting the game files (make only redoes what changed)"
"$GMAKE" -f vita/assets.mk -j"$JOBS"

if [ "$FIRST_FETCH" -eq 1 ]; then
    step "Game files, second pass (the port's own files)"
    FETCH_NO_CONVERT=1 bash ./tools/fetch_assets.sh "$ROM"
fi
[ -f .assets_ok ] || die "the game files are not complete"

if [ ! -f assets/ui/intro_margins.bin ]; then
    step "Intro margins"
    "$PY" tools/ui_gen/gen_intro_margins.py --output assets/ui/intro_margins.bin
else
    have "intro margins"
fi

# ---------------------------------------------------------------- the game (pokeemerald.exe)
step "Configuring CMake in build-mac/out"
drop_foreign_build "$BUILD_DIR" "$ROOT"
# The binutils are passed by name: CMakeLists.txt looks for plain "cpp", "as", "ld" next to the compiler, and a cross
# toolchain calls them i686-w64-mingw32-*.
run_logged "$W/last-configure.log" cmake -S . -B "$BUILD_DIR" -G "Unix Makefiles" -DCMAKE_MAKE_PROGRAM="$GMAKE" \
    -DCMAKE_TOOLCHAIN_FILE="$W/mingw32.cmake" -DWINDOWS=ON -DCMAKE_BUILD_TYPE=Release -DDECK_DEPS32="$DEPS" \
    -DVITA_CPP="$MG-cpp" -DVITA_AS="$MG-as" -DVITA_LD="$MG-ld" -DVITA_OBJCOPY="$MG-objcopy"

step "Building pokeemerald.exe"
run_logged "$W/last-compile.log" cmake --build "$BUILD_DIR" -j"$JOBS"
[ -f "$BUILD_DIR/dist/pokeemerald.exe" ] || die "the build finished without pokeemerald.exe"

# ---------------------------------------------------------------- Bravely Emerald.app
step "Packing Bravely Emerald.app"
sh "$ROOT/tools/macos/package.sh"
