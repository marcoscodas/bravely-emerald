"""Bakes the pixel UI fonts (Press Start 2P and VT323) into tools/ui2/fonts/ui_fonts.png + .json.

The glyphs are rasterised by design/stitch/_tools/font_bake.html?auto=1 in a headless browser
(the design server must be running: python -m http.server 8765 --directory design/stitch).
Then run tools/ui2/bake_theme_fonts.py and tools/ui2/build_atlas.py.

    python tools/ui2/bake_ui_fonts.py [path-to-chromium-browser]
"""
import html
import json
import os
import subprocess
import sys

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
FONTS = os.path.join(HERE, "fonts")
URL = "http://localhost:8765/_tools/font_bake.html?auto=1"
BROWSERS = [r"C:\Program Files\BraveSoftware\Brave-Browser\Application\brave.exe",
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            "/usr/bin/brave-browser",
            "/usr/bin/chromium",
            "/usr/bin/chromium-browser",
            "/usr/bin/google-chrome"]


def main():
    browser = sys.argv[1] if len(sys.argv) > 1 else next((b for b in BROWSERS if os.path.exists(b)), None)
    if browser is None:
        raise SystemExit("no Chromium browser found: pass its path")
    dom = subprocess.run([browser, "--headless=new", "--disable-gpu", "--virtual-time-budget=15000", "--dump-dom", URL],
                         capture_output=True, text=True, encoding="utf-8", check=True).stdout
    payload = html.unescape(dom.split('<pre id="out">')[-1].split("</pre>")[0])
    data = json.loads(payload)

    W = 512
    sheet = Image.new("RGBA", (W, 2048), (0, 0, 0, 0))
    for y in range(4):
        for x in range(4):
            sheet.putpixel((x, y), (255, 255, 255, 255))
    cx, cy, row_h = 6, 0, 4
    fonts = []
    for f in data:
        glyphs = []
        for g in f["glyphs"]:
            h = len(g["rows"])
            w = len(g["rows"][0]) if h else 0
            if cx + w + 1 > W:
                cx, cy, row_h = 0, cy + row_h + 1, 0
            for j, row in enumerate(g["rows"]):
                for i, bit in enumerate(row):
                    if bit == "1":
                        sheet.putpixel((cx + i, cy + j), (255, 255, 255, 255))
            glyphs.append([g["cp"], cx, cy, w, h, g["xoff"], g["yoff"], g["adv"]])
            cx += w + 1
            row_h = max(row_h, h)
        fonts.append({
            "face": f["face"],
            "family": f["family"],
            "px": f["px"],
            "ascent": f["ascent"],
            "descent": f["descent"],
            "lineH": f["lineH"],
            "glyphs": glyphs,
        })
    used = cy + row_h + 1
    out_h = 512 if used <= 512 else ((used + 63) & ~63)
    sheet.crop((0, 0, W, out_h)).save(os.path.join(FONTS, "ui_fonts.png"))
    with open(os.path.join(FONTS, "ui_fonts.json"), "w", encoding="utf-8") as fh:
        json.dump({"w": W, "h": out_h, "used": used, "white": [0, 0, 4, 4], "fonts": fonts}, fh)
    print(f"ui_fonts.png: {W}x{out_h} (used {used}), {len(fonts)} fonts")


if __name__ == "__main__":
    main()
