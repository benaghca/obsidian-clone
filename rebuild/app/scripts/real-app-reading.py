#!/usr/bin/env python3
# Measures real-app-reading.sh's screenshots (WebKitGTK, 1280x800): row ink profiles of the note's
# text column (via ImageMagick), each text line found again in the other shot by its profile.
#  - Ctrl+E holds: the first whole text line in the pane in Live Preview is at the same height
#    in Reading view and back in Live Preview (within 2px).
#  - Reading view's rhythm: from the top of the note, Reading view moves each line up by 8px per
#    blank line above it (24px blank lines in Live Preview, 16px gaps in Reading view; headings
#    keep their 40px), so the shift between the views only ever steps by 0 or -8.
#   python3 scripts/real-app-reading.py <output dir> [x0 x1 y0]
import subprocess, sys

out = sys.argv[1]
X0, X1, Y0 = (int(v) for v in (sys.argv[2:5] if len(sys.argv) >= 5 else (0, 0, 90)))


def profile(name):
    """Ink per row of the text column, from y0 down: pixels that differ from the background (either theme)."""
    path = f"{out}/{name}.png"
    w, h = (int(v) for v in subprocess.check_output(["magick", "identify", "-format", "%w %h", path]).split())
    x0, x1 = (X0, X1) if X1 else (int(w * 0.35), int(w * 0.85))
    cw, ch = x1 - x0, h - Y0
    raw = subprocess.check_output(["magick", path, "-crop", f"{cw}x{ch}+{x0}+{Y0}", "+repage", "-colorspace", "gray", "-depth", "8", "gray:-"])
    bg = sorted(raw[::97])[len(raw[::97]) // 2]  # the most common shade: the page
    return [sum(1 for v in raw[y * cw:(y + 1) * cw] if abs(v - bg) > 40) for y in range(ch)]


def runs(rows, ink=0):
    out, start = [], None
    for y, v in enumerate(rows + [0]):
        if v > ink and start is None: start = y
        elif v <= ink and start is not None:
            out.append((start, y)); start = None
    return out


def find(strip, rows, near, span):
    """Where `strip` (a profile) sits in `rows`, searched within `span` of `near`."""
    best, at = None, None
    for y in range(max(0, near - span), min(len(rows) - len(strip), near + span) + 1):
        d = sum((a - b) ** 2 for a, b in zip(strip, rows[y:y + len(strip)]))
        if best is None or d < best: best, at = d, y
    return at, best


ok = True
# 1. Ctrl+E holds the first whole text line in the pane.
live, reading, back = profile("live-mid"), profile("reading-mid"), profile("live-mid2")
lines = [r for r in runs(live) if r[0] > 2 and r[1] - r[0] >= 6]
if not lines:
    print("FAIL no text line found in live-mid"); sys.exit(1)
top, bottom = lines[0]
strip = live[top - 2:bottom + 2]
for name, rows in (("reading-mid", reading), ("live-mid2", back)):
    at, d = find(strip, rows, top - 2, 60)
    moved = at - (top - 2)
    good = abs(moved) <= 2
    ok &= good
    print(f"{'PASS' if good else 'FAIL'} Ctrl+E holds the first whole line in the pane (at {top + Y0}px in Live Preview): {name} has it {moved:+d}px off")

# 2. The rhythm: line by line from the top of the note, the shift steps by 0 or -8 only.
live, reading = profile("live-top"), profile("reading-top")
shifts = []
for t, b in runs(live):
    if b - t < 6 or t < 2: continue
    at, d = find(live[t - 2:b + 2], reading, t - 2 + (shifts[-1][1] if shifts else 0), 20)
    shifts.append((t + Y0, at - (t - 2)))
steps = [b[1] - a[1] for a, b in zip(shifts, shifts[1:])]
odd = [s for s in steps if not (abs(s) <= 1 or abs(s + 8) <= 1)]
eights = sum(1 for s in steps if abs(s + 8) <= 1)
print("Live Preview line top -> shift in Reading view:", ", ".join(f"{t}:{s:+d}" for t, s in shifts))
good = not odd and eights >= 3
ok &= good
print(f"{'PASS' if good else 'FAIL'} Reading view's gaps: the shift steps by 0 or -8 only ({eights} steps of -8, others {odd or 'none'})")
sys.exit(0 if ok else 1)
