# Spanish Support (BPES)

Bravely Emerald can be built in **English** (default) or **Spanish** from the same source tree, without storing or distributing Nintendo ROMs, texts, or graphics.

## Requirements

- **English build (`--lang en` / `-DGAME_LANG=en`):** unchanged; accepts any valid Pokémon Emerald dump to verify ownership and download the base decompilation assets.
- **Spanish build (`--lang es` / `-DGAME_LANG=es`):** requires your own clean **Pokémon Edición Esmeralda (Spain, `BPES`)** dump:
  - Size: `16,777,216` bytes (16 MiB)
  - Header title: `POKEMON EMER`, game code: `BPES`
  - SHA-1: `fe1558a3dcb0360ab558969e09b690888b846dd9`

To verify your ROM's SHA-1 locally before building:

```bash
# Linux / Steam Deck
sha1sum /path/to/esmeralda_bpes.gba
```

```powershell
# Windows (PowerShell)
Get-FileHash -Algorithm SHA1 C:\path\to\esmeralda_bpes.gba
```

## How It Works (Out-of-Source Overlay)

1. `tools/l10n/stage_spanish.py` verifies the BPES ROM SHA-1 and the SHA-256 fingerprints of all 449 source files listed in `tools/l10n/manifests/spanish.json.gz`.
2. Localized sources, 55-page credits, Trainer Hill floor blobs (`INCBIN_U32`, portable between Linux ELF and Windows MinGW COFF), Easy Chat alphabetical tables (`tools/l10n/locale_lists.py`), Spanish UI2 town mottos (`ui_town_signs.h`), and 109 BPES graphics (4-byte-aligned `.lz` + uncompressed `.4bpp`) are staged strictly into an out-of-source directory (`<build>/l10n/`). The git working tree is never modified.
3. `CMakeLists.txt` compiles with `-DGAME_LANGUAGE_OVERRIDE=LANGUAGE_SPANISH`, passes `-O <overlay>` to `tools/preproc/preproc`, and builds a localized `app0/ui2/ui_atlas.bin` via `tools/ui2/build_atlas.py --overlay <overlay>` with Spanish status/type icons and full Latin-1 glyphs (`áéíóúüñÁÉÍÓÚÜÑ¡¿ºª`).

## Building

### Builder GUI (Easiest — Windows, Linux & Steam Deck)

1. Open **Bravely Emerald Builder**, select your ROM, pick an install folder, tick the downloads consent box, and click **Build**.
2. By default, **Settings → Game language** is set to **Auto (match ROM)**:
   - Selecting a clean Spanish Pokémon Esmeralda (`BPES`) ROM automatically builds the game in **Spanish** (the status line confirms `Pokemon Emerald found (Spanish - will build in Spanish).`).
   - Selecting a USA/Europe (`BPEE`) or any other Emerald ROM builds in **English**.
3. You can also open **Settings → Game language** to force **English** (even with a Spanish ROM) or **Spanish (BPES)** explicitly.

### Linux / Steam Deck (CLI)

```bash
# English (default, unchanged)
bash tools/deck/build_deck.sh --rom /path/to/emerald.gba --dir "$HOME/emerald-deck"

# Spanish (BPES)
bash tools/deck/build_deck.sh --lang es --rom /path/to/esmeralda_bpes.gba --dir "$HOME/emerald-deck-es"
```

### Windows (MSYS2 MSYS shell)

```bash
# English (default, unchanged)
tools/windows/build.sh
tools/windows/package.sh

# Spanish (BPES)
tools/windows/build.sh --lang es --rom /c/path/to/esmeralda_bpes.gba
tools/windows/package.sh --lang es
```

### Direct CMake (inside Distrobox or MSYS2)

```bash
# English
cmake -S . -B build-en -DDECK=ON -DDECK_DEPS32=/path/to/deps32 -DGAME_LANG=en -DCMAKE_BUILD_TYPE=Release
cmake --build build-en -j4

# Spanish
cmake -S . -B build-es -DDECK=ON -DDECK_DEPS32=/path/to/deps32 -DGAME_LANG=es -DBPES_ROM=/path/to/esmeralda_bpes.gba -DCMAKE_BUILD_TYPE=Release
cmake --build build-es -j4
```

### Builder CLI

```bash
# Auto-detects Spanish when given a clean BPES ROM
python3 tools/builder/cli.py build --lang auto --rom /path/to/esmeralda_bpes.gba --out "$HOME/emerald-deck-es"
```

## Running Side by Side (English and Spanish)

Language is selected at **compile time**, so English is never replaced and both executables can coexist from the same checkout:

- **Direct CMake builds:** `build-en/dist/` (English) and `build-es/dist/` (Spanish). Launch on Linux/Steam Deck via `distrobox enter emerald-build -- ./run.sh` inside the corresponding `dist/` folder.
- **Deck script installs:** pass a separate `--dir` (for example `$HOME/emerald-deck` vs. `$HOME/emerald-deck-es`) so saves and `settings.txt` stay isolated.
- **Windows packages:** `dist-win/` (`pokeemerald-win.zip`) vs. `dist-win-es/` (`pokeemerald-win-es.zip`).

## Save Compatibility

- Raw 128 KB GBA flash saves (`.sav`) from an original Spanish Pokémon Esmeralda (`BPES`) cartridge or emulator load directly.
- Opening an English (`BPEE`) save on a Spanish build (or vice versa) works structurally, but existing Pokémon retain their original `MON_DATA_LANGUAGE` and saved nicknames. Keep separate install/save directories per language if you want clean separation.

## Current Limitations

- **Windows verification:** the Trainer Hill floor blobs use portable `INCBIN_U32` (replacing Emerald 3DS's ELF-only `__asm__`), and `tools/windows/{build,package}.sh` pass `bash -n`, but the Windows MSYS2 Spanish build has not yet been compiled or run on real Windows hardware.
- **Playthrough coverage:** in-engine title/HD-2D startup (`Language: es`, shaders, VRAM art), early overworld/follower dialog, 3D wild battles (`PS`, `Nv`, trailing `salvaje` suffix), and automated non-ROM tests were verified; a full playthrough covering New UI (`ui_v2`) text widths, Battle Frontier/Trainer Hill, contests, and credits is still pending.
- **54 unmapped source texts:** inherited from Emerald 3DS's `spanish.json.gz` manifest (`unmapped_source_texts`); some unused/debug or port-added strings may still appear in English.

## Automated Tests (No ROM Required)

```bash
python3 -m unittest discover -s tools/l10n -p "test_*.py" -v
```

## Attribution

The BPES offset manifest, symbol table, and `LANGUAGE_SPANISH` layout guards are adapted from [Emerald 3DS](https://github.com/ZallaxDev/emerald-3ds) (commit `95b4913`, originally contributed by Jesus Oliva) under **CC BY-NC-SA 4.0**. See [NOTICE.md](../NOTICE.md).
