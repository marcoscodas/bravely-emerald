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
