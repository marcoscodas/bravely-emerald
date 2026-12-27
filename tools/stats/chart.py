#!/usr/bin/env python3
"""Writes docs/screens/stats.svg: stars over time and builder downloads per release. Needs the gh CLI.

    python3 tools/stats/chart.py
"""
import datetime as dt
import json
import os
import subprocess

REPO = "marcoscodas/bravely-emerald"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "docs", "screens", "stats.svg")


def gh(path, jq, *extra):
    out = subprocess.check_output(["gh", "api", "--paginate", path, "--jq", jq, *extra], text=True)
    return out.split("\n")[:-1]


def day(text):
    return dt.date.fromisoformat(text[:10])


stars = sorted(day(s) for s in gh("repos/%s/stargazers?per_page=100" % REPO, ".[].starred_at",
                                  "-H", "Accept: application/vnd.github.star+json"))
rels = [json.loads(r) for r in gh("repos/%s/releases?per_page=100" % REPO,
                                  ".[] | {tag: .tag_name, at: .published_at, n: ([.assets[].download_count] | add)}")]
rels.sort(key=lambda r: r["at"])
start, end = min(day(rels[0]["at"]), stars[0]), max(dt.datetime.now(dt.timezone.utc).date(), stars[-1])
span = max((end - start).days, 1)
total = sum(r["n"] or 0 for r in rels)

W, L, R = 760, 56, 20
out = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d 520" width="%d" font-family="sans-serif" font-size="12">' % (W, W),
       '<rect width="%d" height="520" rx="8" fill="#ffffff"/>' % W]


def text(x, y, s, anchor="middle", size=12, color="#444444"):
    out.append('<text x="%.1f" y="%.1f" text-anchor="%s" font-size="%d" fill="%s">%s</text>' % (x, y, anchor, size, color, s))


def grid(top, bottom, peak):
    for i in range(5):
        y = bottom - (bottom - top) * i / 4
        out.append('<line x1="%d" y1="%.1f" x2="%d" y2="%.1f" stroke="#e4e4e4"/>' % (L, y, W - R, y))
        text(L - 6, y + 4, "%d" % round(peak * i / 4), "end")


def x_of(d):
    return L + (W - L - R) * (d - start).days / span


text(L, 28, "Stars over time (%d)" % len(stars), "start", 16, "#111111")
grid(44, 220, len(stars))
points, n = ["%.1f,220" % x_of(start)], 0
for d in stars:
    n += 1
    points.append("%.1f,%.1f" % (x_of(d), 220 - 176 * n / len(stars)))
points.append("%.1f,44" % x_of(end))
out.append('<polyline points="%s" fill="none" stroke="#2e9e5b" stroke-width="2.5"/>' % " ".join(points))
for i in range(5):
    d = start + dt.timedelta(days=round(span * i / 4))
    text(x_of(d), 238, d.strftime("%b %d"), "start" if i == 0 else "end" if i == 4 else "middle")

text(L, 282, "Builder downloads per release (%d in total)" % total, "start", 16, "#111111")
peak = max(r["n"] or 0 for r in rels) or 1
grid(306, 470, peak)
slot = (W - L - R) / len(rels)
for i, r in enumerate(rels):
    h = 164 * (r["n"] or 0) / peak
    x = L + slot * i
    out.append('<rect x="%.1f" y="%.1f" width="%.1f" height="%.1f" fill="#2e9e5b"/>' % (x + slot * 0.18, 470 - h, slot * 0.64, h))
    text(x + slot / 2, 465 - h, "%d" % (r["n"] or 0), size=11)
    text(x + slot / 2, 486, r["tag"], size=11)
    text(x + slot / 2, 500, day(r["at"]).strftime("%b %d"), size=10, color="#777777")
text(W - R, 514, "As of %s" % end.isoformat(), "end", 10, "#777777")
out.append("</svg>")

with open(OUT, "w", encoding="utf-8", newline="\n") as f:
    f.write("\n".join(out) + "\n")
print("%d stars, %d downloads, %d releases" % (len(stars), total, len(rels)))
