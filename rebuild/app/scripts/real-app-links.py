#!/usr/bin/env python3
# Reads real-app-links.sh's screenshots (WebKitGTK, 1280x800, via ImageMagick).
#   sep <png>: the screen point of the " > " in the first link of the note: the link's glyphs are
#     the bright link colour (its underline is darker), grouped into words by gaps of 6px or more (4px at most inside a word);
#     "Tax prep > Plan" is four groups and the third is the ">". Prints "x y", or fails.
#   box <a.png> <b.png>: the box ("WxH+X+Y") of what differs between two shots, or "none".
import subprocess, sys

X0, X1, Y0, Y1 = 200, 1250, 60, 780


def rgb(path):
    w, h = X1 - X0, Y1 - Y0
    raw = subprocess.check_output(["magick", path, "-crop", f"{w}x{h}+{X0}+{Y0}", "+repage", "-depth", "8", "rgb:-"])
    return w, h, raw


def link_ink(r, g, b):
    return g - r > 90 and b - r > 80


def sep(path):
    w, h, raw = rgb(path)
    rows = [y for y in range(h) if any(link_ink(*raw[(y * w + x) * 3:(y * w + x) * 3 + 3]) for x in range(0, w, 1))]
    if not rows:
        sys.exit("no link on screen")
    band = [rows[0]]
    for y in rows[1:]:
        if y - band[-1] > 2: break
        band.append(y)
    # Glyph columns, counting anti-aliased link pixels too, but not the underline's rows (lines of
    # link colour across the whole link).
    soft = lambda y, x: (lambda r, g, b: g - r > 30 and b - r > 25)(*raw[(y * w + x) * 3:(y * w + x) * 3 + 3])
    hit = {y: [x for x in range(w) if soft(y, x)] for y in range(band[0] - 1, band[-1] + 4)}
    span = max(len(v) for v in hit.values())
    cols = sorted({x for y, xs in hit.items() if len(xs) < 0.6 * span for x in xs})
    groups, start, last = [], cols[0], cols[0]
    for x in cols[1:]:
        if x - last >= 6:
            groups.append((start, last)); start = x
        last = x
    groups.append((start, last))
    words = [(a + X0, b + X0) for a, b in groups]
    if len(groups) != 4:
        sys.exit(f"expected the four words of 'Tax prep > Plan', found {len(groups)} at x {words}")
    a, b = words[2]
    print((a + b) // 2, (band[0] + band[-1]) // 2 + Y0)


def box(a, b):
    out = subprocess.check_output(["magick", a, b, "-compose", "difference", "-composite", "-colorspace", "gray",
                                   "-threshold", "8%", "-format", "%@ %[fx:mean]", "info:"]).decode().split()
    print("none" if float(out[1]) == 0 else out[0])


if __name__ == "__main__":
    {"sep": sep, "box": box}[sys.argv[1]](*sys.argv[2:])
