# macOS build

The game is a 32-bit x86 program (its data is assembled with 4-byte pointers), and macOS has run no
32-bit programs of its own since 10.15. So the Mac version is the Windows build, cross-compiled on
the Mac and started through Wine, wrapped in `Bravely Emerald.app`. Wine translates the Windows
calls; on Apple Silicon, Rosetta 2 runs the x86 code.

Like every build of this project it starts from a dump of your own Pokémon Emerald cartridge, and
the result is for your own use. Do not share the app: it holds the game's data.

## What you need

- macOS on Apple Silicon (an Intel Mac needs `XPACK_SHA_X64`, see `tools/macos/build.sh`; not tried).
- Xcode Command Line Tools (`xcode-select --install`) and [CMake](https://cmake.org/download).
- A Wine that runs 32-bit programs, to play: [Whisky](https://getwhisky.app), CrossOver, or Wine 9+.
  The build itself does not need it.
- About 4 GB of disk space and an internet connection.

## Build

```sh
tools/macos/build.sh /path/to/your/pokemon_emerald.gba
```

The script downloads what it needs into `build-mac/` (nothing is installed system-wide), each
download checked against a pinned SHA-256:

| Part | Why |
|---|---|
| xPack MinGW-w64 GCC 15.2 | the cross compiler and GNU binutils for 32-bit Windows |
| GNU make 4.4.1 | Apple ships 3.81 |
| libpng 1.6.50 | for the host tool `gbagfx` |
| Pillow, in a Python venv | the port's image generators |
| SDL2 2.32.10, SDL2_image 2.8.12 | built static for 32-bit Windows, as in `tools/windows/build_deps.sh` |

It then runs the same steps as the Windows flow ([BUILD.md](BUILD.md)): `tools/fetch_assets.sh`,
the host tools, `vita/assets.mk`, and CMake with `-DWINDOWS=ON`. The result is
`build-mac/Bravely Emerald.app`; move it wherever you like. Run the script again after a `git pull`
(no ROM needed then); `--clean` drops the compiled game and builds it again.

## Play

Open the app. The first start takes about 20 seconds while Wine sets up its folder.

- Saves and settings: `~/Library/Application Support/Bravely Emerald/userdata` (outside the app, so
  a rebuild keeps them). A save from the Windows or Deck build can be copied in.
- Logs: `wine.log` in that folder's parent, and `userdata/debug.log`.
- Another Wine: `BRAVELY_WINE=/path/to/wine open "Bravely Emerald.app"`.

The game asks for an OpenGL 2.1 compatibility context, which macOS still provides (on top of Metal),
with the extensions the effects use (framebuffer objects, float and depth textures).

## Status

Built and played on one machine: an M1 Mac, macOS 26.5, with Whisky's Wine. Every step of the script has run
there (over several runs, not one clean pass), the game starts, the shader self-test passes and it saves. `GL_ARB_timer_query`
is not offered by macOS, so the GPU timer in the performance log stays off.

Not tried: an Intel Mac, other Wine builds (CrossOver, Wine 9+), game controllers, and the full
smoke list in [CONTRIBUTING.md](../CONTRIBUTING.md).
