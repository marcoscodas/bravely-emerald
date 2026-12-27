#!/usr/bin/env python3
"""Writes docs/screens/downloads.svg: total downloads (estimated) and stars over time, drawn like star-history. Needs gh.

    python3 tools/stats/chart.py

GitHub keeps no download history. Each release's total is spread from its release date to the next release (the
latest one: to today), and the line between those dates is straight. The xkcd font (github.com/ipython/xkcd-font, CC BY-NC 3.0) is taken from star-history's chart.
"""
import datetime as dt
import json
import os
import random
import re
import subprocess
import urllib.request

REPO = "marcoscodas/bravely-emerald"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "docs", "screens", "downloads.svg")

raw = subprocess.check_output(["gh", "api", "--paginate", "repos/%s/releases?per_page=100" % REPO, "--jq",
                               ".[] | {at: .published_at, n: ([.assets[].download_count] | add)}"], text=True)
rels = sorted((json.loads(r) for r in raw.splitlines()), key=lambda r: r["at"])
req = urllib.request.Request("https://api.star-history.com/svg?repos=%s&type=Date" % REPO, headers={"User-Agent": "readme-chart"})
stars = sorted(dt.date.fromisoformat(s[:10]) for s in subprocess.check_output(
    ["gh", "api", "--paginate", "repos/%s/stargazers?per_page=100" % REPO, "--jq", ".[].starred_at",
     "-H", "Accept: application/vnd.github.star+json"], text=True).split())
with urllib.request.urlopen(req) as res:
    font = re.search(r"@font-face\{.*?\}", res.read().decode()).group(0)

# A release is downloaded until the next one replaces it: its total is reached on the next release's date, or today.
dates = [dt.date.fromisoformat(r["at"][:10]) for r in rels]
dates.append(max(dt.datetime.now(dt.timezone.utc).date(), dates[-1]))
days, total = {dates[0]: 0}, 0
for r, until in zip(rels, dates[1:]):
    total += r["n"] or 0
    days[until] = total
start, end = min(days), max(days)
start, end = min(start, stars[0]), max(end, stars[-1])
span = max((end - start).days, 1)
star_top = (len(stars) // 100 + 1) * 100
top = (total // 2000 + 1) * 2000
W, H, L, R, T, B = 800, 440, 90, 80, 56, 388
rnd = random.Random(1)  # the same wobble on every run


def x_of(d):
    return L + (W - L - R) * (d - start).days / span


def y_of(n):
    return B - (B - T) * n / top


def sketch(points, color):
    """A polyline cut into short pieces, each nudged, so it looks drawn by hand."""
    pts = [points[0]]
    for (ax, ay), (bx, by) in zip(points, points[1:]):
        steps = max(int(((bx - ax) ** 2 + (by - ay) ** 2) ** 0.5 // 14), 1)
        for i in range(1, steps + 1):
            f = i / steps
            pts.append((ax + (bx - ax) * f + rnd.uniform(-0.9, 0.9), ay + (by - ay) * f + rnd.uniform(-0.9, 0.9)))
    d = "M" + " L".join("%.1f %.1f" % p for p in pts)
    return '<path d="%s" fill="none" stroke="%s" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>' % (d, color)


def text(x, y, s, anchor="middle", size=16):
    return '<text x="%.1f" y="%.1f" text-anchor="%s" font-size="%d">%s</text>' % (x, y, anchor, size, s)


out = ['<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d" style="font-family:xkcd,cursive">'
       % (W, H, W, H), "<style>%s</style>" % font, '<rect width="100%" height="100%" fill="#fff"/>',
       text(W / 2, 34, "Total Downloads and Stars (dates approx.)", size=20)]
out.append(sketch([(L, T), (L, B), (W - R, B), (W - R, T)], "#000"))
for n in range(0, top + 1, top // 4):
    if n:
        out.append(text(L - 10, y_of(n) + 5, "{:,}".format(n), "end"))
for i in range(5):
    d = start + dt.timedelta(days=round(span * i / 4))
    out.append(text(x_of(d), B + 22, d.strftime("%b %d"), "start" if i == 0 else "end" if i == 4 else "middle"))
out.append(text((L + W - R) / 2, H - 8, "Date"))
out.append('<text transform="translate(22 %d) rotate(-90)" text-anchor="middle" font-size="16">Total downloads</text>' % ((T + B) / 2))
out += [text(W - R + 10, B - (B - T) * i / 4 + 5, "{:,}".format(star_top * i // 4), "start") for i in range(1, 5)]
out.append('<text transform="translate(%d %d) rotate(90)" text-anchor="middle" font-size="16">Stars</text>' % (W - 16, (T + B) / 2))
out.append(sketch([(x_of(start), B)] + [(x_of(d), B - (B - T) * (i + 1) / star_top) for i, d in enumerate(stars)
                                        if i + 1 == len(stars) or stars[i + 1] != d], "#dd4528"))
for i, (name, color) in enumerate((("Total downloads", "#2e9e5b"), ("Stars", "#dd4528"))):
    out.append('<rect x="%d" y="%d" width="12" height="12" rx="2" fill="%s"/>' % (L + 16, T + 6 + 22 * i, color))
    out.append(text(L + 36, T + 17 + 22 * i, name, "start"))
# Estimated points every second day between the known ones: uneven daily steps that still add up to each total.
daily, known = {}, sorted(days.items())
for (d0, n0), (d1, n1) in zip(known, known[1:]):
    steps = [rnd.uniform(0.4, 1.6) for _ in range((d1 - d0).days)]
    done = 0.0
    for i, s in enumerate(steps):
        daily[d0 + dt.timedelta(days=i)] = n0 + (n1 - n0) * done / sum(steps)
        done += s
daily[known[-1][0]] = known[-1][1]
points = [(x_of(d), y_of(n)) for i, (d, n) in enumerate(sorted(daily.items())) if i % 2 == 0 or d == known[-1][0]]
out.append(sketch(points, "#2e9e5b"))
out += ['<circle cx="%.1f" cy="%.1f" r="4" fill="#2e9e5b"/>' % p for p in points]
out.append(text(points[-1][0] - 6, points[-1][1] - 12, "{:,} downloads, {:,} stars".format(total, len(stars)), "end"))
out.append("</svg>")

with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    f.write("\n".join(out) + "\n")
print("%d downloads, %d releases" % (total, len(rels)))
