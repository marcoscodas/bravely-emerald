# Web build

Work in progress, proposed in [issue #19](https://github.com/marcoscodas/bravely-emerald/issues/19): Bravely
Emerald in the browser, served from GitHub Pages. It builds the classic 2D game (the GBA picture), or
with `WEB_3D=1` the HD-2D layer (voxel world, the port's own menus), in English or, with `WEB_LANG=es`,
in Spanish.

## No game data on the site

The site is `web/index.html`, `web/style.css`, `web/src/`, the engine in `web/engine/` and the offset
table `web/offsets/emerald.json`. None of them holds game data:

- **The engine has holes.** Every byte the game takes from its data files (INCBIN in C, `.incbin` in
  the data `.s` files, and the songs made from the `.mid` files) is in the ROM as is, because the
  decompilation rebuilds the original ROM. So `tools/web/build_engine.sh` compiles the engine with a
  hole of the same size in each of those places, and `tools/web/hollow.py` clears the holes.
- **The table holds only numbers.** For each hole: its address in the engine's memory (named
  `mem:<hex>`), the offset and length of its bytes in the ROM, and their SHA-1.
- **The browser fills the holes.** The page asks for the player's ROM once (a `.gba`, or the `.zip` it
  came in), checks it as `tools/fetch_assets.sh` does (size, title, game code, header checksum, SHA-1),
  cuts out each hole's bytes, checks their SHA-1 and keeps them in IndexedDB. At start-up it writes
  them into the engine's memory before `main()` runs. The ROM itself is not stored, and the page loads
  nothing from other origins (see the Content-Security-Policy in `index.html`).

Two details make the holes safe:

- **The compiler never sees the data.** Each whole INCBIN array becomes an `extern` declaration, and
  its bytes go into a data object of their own. Otherwise the compiler copies data into the code:
  `SetPartySlotTilemap` unrolls its loop and stores the tilemap's values as constants.
- **The build checks it.** The engine is built twice, with two different pseudo-random fillers in the
  holes. `hollow.py table` stops unless both builds have the same code and the same memory outside
  the holes. Random fillers rather than zeros keep the compiler from treating holes as a special
  case. The markers differ between the two builds too, in every byte: a marker byte that the
  compiler copies into the code (it once copied the first letter of the Spanish wild prefix, so a
  currency sign showed where the space goes) makes the code differ, and the build stops.

The downloaded instrument samples are partly re-recorded at a higher rate, so they are not in the ROM.
The web engine plays the ROM's own samples instead: `hollow.py rom-samples` finds each one where the
ROM lays it out, after the sample before it, and checks that the chain lands on the next sample that
is found as is. The songs keep the GBA alignment (`.p2align`), so their bytes match the ROM's.

## Building the engine and the table

With your own dump, after the game files and host tools are in place (`tools/fetch_assets.sh`, which
also runs `make_tools.mk` and `vita/assets.mk`):

```sh
source ~/emsdk/emsdk_env.sh                   # Emscripten (tested with 7.0.5)
tools/web/build_engine.sh /path/to/emerald.gba
cd web && node tests/serve.mjs 8765           # open http://127.0.0.1:8765/
```

The ROM is read only to find each hole's bytes in it and to take the instrument samples. The script
writes `web/engine/pokeemerald.mjs`, `web/engine/pokeemerald.wasm` and `web/offsets/emerald.json`
(git-ignored for now). They belong together: a new build gives a new table, and the page then asks for
the ROM again. Without them the page says it cannot read a ROM yet, or that the engine is not built.

## Spanish (BPES)

`WEB_LANG=es` builds the Spanish game for the Spanish dump (`POKEMON EMER` / `BPES`, SHA-1
`fe1558a3dcb0360ab558969e09b690888b846dd9`), which is then the ROM argument:

```sh
WEB_LANG=es tools/web/build_engine.sh /path/to/esmeralda.gba         # 2D
WEB_LANG=es WEB_3D=1 tools/web/build_engine.sh /path/to/esmeralda.gba  # HD-2D
```

It writes `web/engine-es/` and `web/offsets/emerald-es.json`. The page loads every table it finds and
picks the build whose `rom_sha1` matches the dump the player chooses. The stored game files name the
table they were cut for, so the next visit starts the same build.

As the CMake build does (`docs/SPANISH.md`), `tools/l10n/stage_spanish.py` reads the Spanish text and
graphics from the ROM into an overlay (`build-web-es/l10n/`). An overlay file replaces the tree's file
of the same path. The flags are the same as in CMake: `-DGAME_LANGUAGE_OVERRIDE=LANGUAGE_SPANISH`,
the overlay's `-iquote` folders, `preproc -O`, and `DECK_GAME_LANG "es"`.

The overlay is the player's data too, so the Spanish engine holds none of its text:

- **The text lists become holes.** The overlay holds the text already encoded, as `{0xCA,0xD5,...}` in
  C and `.byte 0xCA,0xD5,...` in the data files. `hollow.py text` copies the overlay twice, once per
  filler, with each such list replaced by a hole of the same size. Variant a builds from one copy and
  b from the other.
- **Short holes are found by their filler.** A hole of 8 bytes or more carries a marker. A shorter one
  is found where build a holds its filler a and build b, at the same address, its filler b.
- **Every list of 4 bytes or more is in the ROM as is.** That is 16,985 lists, about 1 MB.

Some lists stay as they are:

- **Lists under 4 bytes**, which are at most a letter and the end mark: too short to find again.
- **Lists without the end mark (0xFF).** These are tables of characters, not text: the naming
  screen's keyboard rows, the digits and the color codes. The compiler folds them into the code that
  reads them, so they could not be holes anyway.

The overlay's graphics are INCBIN files like the others: `hollow.py` reads them from the overlay
first, as `preproc -O` does.

## Higher-quality instruments

The engine plays the instrument samples in the player's ROM. The desktop and Deck builds play the
ones `tools/fetch_assets.sh` downloads instead, and 76 of them are recorded at a higher rate (about
42 kHz instead of 13 kHz). Those are not in the ROM, and the site does not serve them.

- **The player chooses.** After the ROM is read, the page asks once whether to download them (5.4 MB).
  Settings has an Instruments group to download them later or remove them.
- **The browser downloads them.** They come from the same public repository and commit as
  `fetch_assets.sh`, from `raw.githubusercontent.com` (the only other origin the page's CSP allows).
  Each `.aif` is checked against its git blob id in `tools/assets/manifest.txt`.
- **They are converted and kept.** `web/src/music.js` converts each one as `tools/aif2pcm` does,
  byte for byte the same on all 105 samples, and keeps the result in IndexedDB.
- **The engine plays them.** `hollow.py samples` lists in the offset table each sample that
  `rom-samples` took from the ROM: its address, and every address in the engine that points at it.
  Those pointers are found in both builds, so filler bytes that look like an address do not count.
  At the game's first frame the page copies each downloaded sample into memory it gets from
  `malloc` and points the instruments at it. That is before any note plays.

## Playing

The play screen shows the game and two buttons that hide when the pointer is still: Settings (also
Esc) and Full Screen (hidden where the browser has no Fullscreen API, as on iPhone). The canvas takes
the game's own shape, 3:2 in the 2D build and 960:544 in the HD-2D one, so the picture fills it; bars
remain only where the screen's shape differs. Settings is a sheet with the game speed, the controls,
the saved games and Quick Save; Cancel drops the changes and Done keeps them in `localStorage`. The
game pauses while the sheet is open or the tab is hidden.

- **Speed.** Game Speed (0.5x to 3x) applies all the time; Fast Forward runs the game at its own
  speed (1.5x to 8x, 3x by default) while its key or button is held. Up to 1.5x the game's own
  sound plays at the game's speed, faster and higher at 1.5x, slower and lower at 0.5x (its music
  follows its frames). Above 1.5x it stops, and the page plays a short original piece instead,
  synthesized with Web Audio in `web/src/fast_music.js`, that fades in and out with the speed. The engine runs frames back to back when they are due and shows the latest one per display
  refresh (`WebPlatform_SetSpeed`); a phone four times slower than a laptop still reaches about 9x.
- **Toolbar.** It fades after 2.5 seconds. A mouse brings it back as it moves; on a touch screen the
  on-screen controls never do, and a double tap on the game does.
- **Play/Pause.** The toolbar's middle button pauses and resumes. Five quick taps (under 450 ms
  apart) latch Fast Forward until the next tap, which goes back to normal speed
  (`web/src/play_button.js`).
- **Screen on.** In full screen the page holds a Screen Wake Lock, so the phone does not dim; after
  five minutes with nothing pressed it lets go and the phone sleeps as usual (`web/src/screen_awake.js`).
- **Scaling.** The browser scales the canvas pixel for pixel only when each canvas pixel covers a
  whole number of screen pixels; at a ratio such as 2.625 (a common phone) rows of 2 and 3 pixels
  would show as lines, so it scales smoothly instead (`web/src/canvas_scaling.js`).
- **Touch in the port's menus.** On the web a tap counts when the finger lifts without sliding; a
  finger that slides drags, and the Options list scrolls under it (`vita_ui.c`, `vita_ui_options.c`).
  Before, the press itself chose the row, so a swipe changed the option it started on.
- **2D Scaler.** NEAREST, BILINEAR and SHARP differ again: choosing BILINEAR no longer turns into
  SHARP (`vita_extras.c`), and SHARP enlarges the menu by a whole number with hard pixels before the
  bilinear step to the screen, so its edges stay crisp (`sdl2.c`, 3D build).
- **Keyboard and controller.** Maps the ten GBA buttons and Fast Forward. A key already in use swaps
  places, so no key drives two buttons. Default keys: arrows, Z = A, X = B, Return = Start,
  Backspace = Select, A = L, S = R, Space = Fast Forward; on a controller, the standard layout plus
  the left stick, and the right trigger for Fast Forward.
- **Touch.** On phones and tablets the page shows a D-pad, the GBA buttons and Fast Forward over the
  game (`src/touch.js`); several fingers work at once and a finger can slide between buttons. The
  D-pad (196 px, lower and nearer the middle than before) works like the floating joysticks of mobile games: the finger that lands on it holds it until
  it lifts, even outside the circle, and its centre follows a finger that slides away, so turning
  back takes a short slide. A knob shows where the finger is. Edit
  Layout lets the player drag them and set their size, with one layout for portrait and one for
  landscape. The behaviour follows EmulatorJS (mobile check, D-pad dead centre and 35 to 55 degree
  diagonals, 3x fast forward) and gbajs3 (dragging in an edit mode, a layout per orientation),
  re-implemented rather than copied. In landscape Fast Forward sits at the bottom centre, in reach of
  either thumb, and the toolbar at the top centre. A touch between the controls reaches the game, so
  its menus take taps as they take mouse clicks; a held finger opens no context menu (on Android
  that would vibrate). On a phone the first touch on the game enters full screen, which hides the
  browser's address bar.
- **Graphics (HD-2D, phones).** The 3D scene is never drawn with more pixels than the screen shows
  (a phone shows about 730 across, where the scene would be 1120 or more); the page's 3D Resolution
  (Screen, 75%, 50%; 75% by default) takes a share of that for a smoother game and a softer picture.
  Rooms outside battle are small and cheap to draw, so they always get the full share the screen
  shows; the setting applies outdoors and in battle. Rooms also skip ambient occlusion: furniture
  against a flat wall left dark halos on the wall (behind a tap, along a counter) that moved with the
  camera. Outdoors it stays. The UI keeps
  the screen's resolution (`deck_post.c`, `WebPlatform_SetRenderScale`). The game's own Effects
  Preset (World, Effects) lowers the effects. A computer draws the full scene; none of this applies.
- **Sound.** The game's sound plays from an AudioWorklet, on the browser's audio thread
  (`src/game_audio.js`, `src/game_audio_worklet.js`, `src/audio_ring.js`): the main thread, which
  runs and draws the game, only hands over each frame, so a slow frame on a phone no longer reaches
  the speakers as a stutter. The ring keeps a cushion of about five frames and resamples to the
  output's rate when the browser can't open it at 48 kHz; at 1x the frame clock leans up to 1%
  faster or slower to hold the cushion, as the native builds do (`src/platform/web/web_audio.c`).
  A browser without AudioWorklet gets SDL's output, which plays from the main thread.
- **3D frame rate.** In the browser the HD-2D view targets 60 frames a second (World, Renderer,
  Target Framerate), where the handheld builds start at 30.
- **Performance Log.** A switch in Settings records one line a second and keeps the last minute;
  Copy Last Minute puts it on the clipboard, with a header (browser, cores, GPU, screen, canvas,
  audio output and its latency, build and settings), to paste into a bug report from a phone. Each
  line has the display refresh rate and its worst gap, the game frames and pictures a second, the
  milliseconds of game logic, sound mixing and drawing (with the worst of each), the main thread's
  busy share, the 3D scene's size, the WebGL work (draw calls, texture uploads, shader compiles
  and their time, buffer uploads, waits on the GPU), long tasks, audio underruns, dropped frames and cushion, speed,
  pause, memory and battery (`src/perf_log.js`; the engine's totals come from `WebPerf_Read` in the
  HD-2D build). Nothing is sent anywhere.
- **Saved games.** Lists the game's save files with their dates (three slots in the HD-2D build, one
  in the 2D build), downloads one as a `.sav`, and imports a `.sav` from another emulator: the file
  must be 128 KB with a signed save sector, the page asks before it replaces a slot, writes it through
  the engine's file system and restarts the game (`src/saves.js`).
- **Quick Save.** Three slots that save and load at any moment, battles and menus included. It is off
  by default and asks before it turns on, because loading undoes the rules of a Nuzlocke run. Keys:
  Shift+Option+1 to 3 saves (Shift+Alt on Windows) and Shift+1 to 3 loads; on a touch screen a
  bookmark button opens the slots. Each slot can be downloaded and imported as a `.bequick` file
  (`src/quick_state.js`, `src/quick_menu.js`).

`src/input.js` reads the keyboard, the Gamepad API and the on-screen controls and hands the
held-button mask to the engine (`WebInput_SetButtons`); the engine reads no input itself.

Saves and the platform settings go to `/userdata`, an IDBFS mount kept in IndexedDB, so they survive
reloads and closing the browser; the engine writes them back after every save. Remove Game Files
clears the game files only, not the save.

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
- **Quick Save.** A slot is a copy of the engine's whole WebAssembly memory, up to the heap top,
  gzipped into IndexedDB (about 70 MB in memory, 9 MB stored in the HD-2D build). The main loop calls
  `WebState_Service()` between two frames, outside any Asyncify sleep (Asyncify allocates each
  sleep's data with malloc, so a copy taken during one could not go back); the page acts only there,
  and puts a copy back only at the stack depth it was taken at. WebGL objects are outside the copy:
  those made at power on are the same every time, and those made later (the 3D world, a few caches)
  are deleted before a load and made again from the loaded state (`src/platform/web/web_state.c`).
  A slot names the engine build (the offset table's SHA-1), and another build refuses it.
- **Calls through a pointer of another type.** The game calls every script special as
  `u16 (*)(void)` though most return nothing, and casts a few callbacks (the player's movement
  callback, the m4a placeholders, both now given their real signatures). WebAssembly traps on such an
  indirect call; the link uses `-sEMULATE_FUNCTION_POINTER_CASTS`, which adapts them at run time for
  under 3% of the frame time.

## Tests

```sh
cd web
npm ci
npm test                                          # ROM check, extraction, controls, saves (node:test)
python3 -I -m unittest discover -s ../tools/web   # holes, offset table, data converter
npx playwright install chromium && npm run test:e2e  # the whole flow in headless Chromium
```

The tests use a synthetic 16 MB file with a made-up header and made-up blobs, and made-up wasm
modules, never a real ROM.

## Deploying

The page also carries what search engines and link previews read: a description, a canonical URL,
Open Graph and Twitter tags, JSON-LD (`WebApplication`), `robots.txt`, `sitemap.xml`, and
`site.webmanifest` (installable, full screen), with the emerald icon `web/favicon.svg` (original art).
A project site lives under `/bravely-emerald/`, where crawlers do not read `robots.txt`; the sitemap
counts once it is submitted in Search Console.

`.github/workflows/web.yml` runs the tests on every change to `web/` or `tools/web/`. The deploy to
GitHub Pages is manual (Actions → Web → Run workflow) and needs Pages set to "GitHub Actions" in the
repository settings.

The workflow cannot build the engine and its table: that needs a ROM, which CI does not have. They are
built with `tools/web/build_engine.sh` and attached to a release of the repository, which holds no game
data either:

```sh
gh release create web-engine-<commit> web/engine/pokeemerald.mjs web/engine/pokeemerald.wasm \
    web/offsets/emerald.json --target <commit> --title "Web engine <commit>"
```

Add `web/engine/pokeemerald.data` when the engine is the HD-2D build (`WEB_3D=1`). The Spanish build
goes in a release of its own, with `web/engine-es/pokeemerald.*` and `web/offsets/emerald-es.json`.

Then run the workflow with `engine_release` set to that tag, and `engine_release_es` to the Spanish
one. The deploy checks that each table was made for that exact engine (its `engine_sha1`). Without
`engine_release` it deploys the page alone, which says it cannot read a ROM yet.
