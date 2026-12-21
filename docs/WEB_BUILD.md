# Web build

Work in progress, proposed in [issue #19](https://github.com/marcoscodas/bravely-emerald/issues/19): Bravely
Emerald in a desktop browser, served from GitHub Pages. This first part is the **ROM gate**: the page
that asks for the player's dump once, cuts the game files out of it, and keeps them in the browser. The
WebAssembly engine that uses those files comes next.

## No game data on the site

The site is `web/index.html`, `web/style.css`, `web/src/` and `web/offsets/emerald.json`. The offset
table holds only numbers: for each converted game file, its path, offset and length in the ROM, and its
SHA-1. The browser reads the player's ROM, checks it as `tools/fetch_assets.sh` does (size, title, game
code, header checksum, SHA-1), cuts each file out, checks its SHA-1, and stores the result in IndexedDB.
The ROM itself is not stored, and the page loads nothing from other origins (see the
Content-Security-Policy in `index.html`).

## Making the offset table

With your own dump, after the game files are in place (`tools/fetch_assets.sh`, then
`make -f vita/assets.mk`):

```sh
python3 tools/web/gen_offset_table.py --rom /path/to/emerald.gba --out web/offsets/emerald.json
```

It prints how many converted files it found in the ROM, and lists on stderr the ones that are not in it
byte for byte (for example the songs, which the ROM holds compiled, with GBA pointers in them).
Without a table the page says it cannot read a ROM yet.

## Running it locally

```sh
cd web
node tests/serve.mjs 8765      # then open http://127.0.0.1:8765/
```

## The engine (classic 2D, local only for now)

`tools/web/build_engine.sh` compiles the game to WebAssembly with Emscripten and runs the classic GBA
picture in a canvas: intro, title screen and menus run at 60 FPS. The HD-2D layer (voxel world, native
UI) is not part of it yet; `src/platform/web/web_hooks.c` answers its hooks with "off".

**Its output contains the game data, so it is for your own machine only. Do not publish it.** The
published build will take the data from the player's ROM through the offset table above.

```sh
source ~/emsdk/emsdk_env.sh        # Emscripten (tested with 7.0.5)
tools/web/build_engine.sh          # needs the game files and host tools from BUILD.md steps 0-2
cd web && node tests/serve.mjs 8765   # open http://127.0.0.1:8765/
```

The script writes `web/engine/pokeemerald.mjs` and `pokeemerald.wasm` (git-ignored). The page starts
the engine only once the game files from the ROM are in place, so the first visit still asks for the
ROM. Without `web/engine/` the page says the engine is not built yet.

The play screen shows the game and two buttons that hide when the pointer is still: Controls (also
Esc) and Full Screen. Controls is a sheet that maps the ten GBA buttons to keys and to controller
buttons; Cancel drops the changes and Done keeps them in `localStorage`. A key already in use swaps
places, so no key drives two buttons. The game pauses while the sheet is open or the tab is hidden.
Default keys: arrows, Z = A, X = B, Return = Start, Backspace = Select, A = L, S = R; on a controller,
the standard layout plus the left stick. `src/input.js` reads the keyboard and the Gamepad API and
hands the held-button mask to the engine (`WebInput_SetButtons`); the engine reads no input itself.

Saves and the platform settings go to `/userdata`, an IDBFS mount kept in IndexedDB, so they survive
reloads. Remove Game Files clears the game files only, not the save.

How it is put together:

- **One thread, Asyncify.** `AgbMain()` runs on the browser's main thread. Each `VBlankIntrWait()`
  draws the frame with the software renderer (`gba_fast_draw.c`, which also runs the line events and
  the sound mixer, as in the original single-threaded PC port), raises the VBlank interrupt and sleeps
  until the next 1/60 s, which hands control back to the browser. No pthreads, so no
  `SharedArrayBuffer` or COOP/COEP headers are needed.
- **Data and songs.** The `.s` files are written for GNU as. They are assembled by clang for i386, the
  same layout as the Deck build, and `tools/web/elf2wasm_data.py` rewrites each object as wasm
  assembly: bytes stay as they are, and every pointer becomes a wasm relocation. Pointers to C
  functions (`callnative`, the specials table, animation tasks) get each function's exact signature,
  read from the C objects, because wasm checks the signature of every indirect call.
- **Signatures.** The link runs with `--fatal-warnings`: in wasm a call through the wrong signature
  aborts, where x86 lets it pass. Three places needed a fix (`GetMonData2`/`GetBoxMonData2` aliases,
  the GameCube multiboot stubs, a missing prototype in `party_menu.c`), and two assembler details
  (`.ifc` in `trainerbattle_*`, `STR_VAR_*` values in a web-only prelude).

## Tests

```sh
cd web
npm ci
npm test                                          # ROM check and extraction (node:test)
python3 -I -m unittest discover -s ../tools/web   # offset table generator
npx playwright install chromium && npm run test:e2e  # the whole flow in headless Chromium
```

The tests use a synthetic 16 MB file with a made-up header and made-up blobs, never a real ROM.

## Deploying

`.github/workflows/web.yml` runs the tests on every change to `web/` or `tools/web/`. The deploy to
GitHub Pages is manual (Actions → Web → Run workflow) and needs Pages set to "GitHub Actions" in the
repository settings.
