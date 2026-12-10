#!/usr/bin/env python3
"""S1208 RA: time an action in the real app from outside, by screen pixels.

    measure.py "x,y wxh" settle_ms label -- cmd args...

Captures the region (grim, private sway only), runs cmd, then polls the region
(~15 ms a frame) and prints ms to the first changed frame and ms to the last
change before the region stayed still for settle_ms. Includes the ~15 ms grim
granularity, so it is an upper bound on what a person would see.
"""
import hashlib, os, subprocess, sys, time

if not os.environ.get("WAYLAND_DISPLAY", "").startswith("/tmp/grove-s1208-ra-"):
    sys.exit("WAYLAND_DISPLAY must be the private socket path")
region, settle, label = sys.argv[1], int(sys.argv[2]) / 1000, sys.argv[3]
cmd = sys.argv[sys.argv.index("--") + 1:]

def grab():
    return hashlib.md5(subprocess.run(["grim", "-t", "ppm", "-g", region, "-"], capture_output=True).stdout).digest()

base = grab()
t0 = time.monotonic()
subprocess.run(cmd)
first = last = None
changes = []
prev = base
while True:
    h = grab()
    now = time.monotonic()
    if h != prev:
        if first is None:
            first = now
        last = now
        prev = h
        changes.append(round((now - t0) * 1000))
    if last is not None and now - last >= settle:
        break
    if now - t0 > 15:
        break
fmt = lambda t: "none" if t is None else f"{(t - t0) * 1000:.0f}"
print(f"{label}: first change {fmt(first)} ms, settled {fmt(last)} ms; changes {changes[:12]}")
