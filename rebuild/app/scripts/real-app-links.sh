#!/usr/bin/env bash
# Round RP in the real Grove (WebKitGTK): a heading link's display ("Tax prep > Plan") in Live
# Preview and Reading view, hover, Ctrl+hover and a click on its " > " (a virtual pointer added to
# the private session by real-app-pointer.c, built here), and the [[ menu's
# folder line, typed for real (wtype) inside a private headless sway; screenshots with grim. Same isolation as real-app-reading.sh: its own
# XDG_RUNTIME_DIR and socket, DISPLAY unset, its own config dirs, a scratch vault in a new private
# directory (mode 700) under /tmp/grove-s1208-rp-app.*. Nothing else is written.
#
#   cd src-tauri && CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-rv cargo build --release --offline
#   BIN=/mnt/build/cargo/grove-s1208-rv/release/grove bash scripts/real-app-links.sh
#
# Exits 1 if a check fails (each prints FAIL): the note changed on disk, no " > " found, a plain
# hover opened a preview, Ctrl+hover did not, the preview did not close, the click did not open
# Tax prep (the active tab the app saved, read from its local storage in the private data dir).
# Needs wayland-scanner, gcc, libwayland-client and wlr-virtual-pointer-unstable-v1.xml (found in
# the cargo registry's wayland-protocols-wlr sources, or set VP_XML).
set -euo pipefail
APP=$(cd "$(dirname "$0")/.." && pwd)
BIN=${BIN:?set BIN to a release build without custom-protocol (it loads the dev server)}
# The dev server's port, as built into BIN (tauri.conf.json's devUrl, or TAURI_CONFIG at build time).
PORT=${PORT:-1420}
OUT=$(mktemp -d /tmp/grove-s1208-rp-app.XXXXXX)
chmod 700 "$OUT"
RUN=$OUT/run XDG=$OUT/xdg VAULT=$OUT/vault
echo "output in $OUT"
command -v sway wtype grim magick wayland-scanner gcc sqlite3 >/dev/null || { echo "needs sway, wtype, grim, magick, wayland-scanner, gcc and sqlite3"; exit 1; }
VP_XML=${VP_XML:-$(ls "${CARGO_HOME:-$HOME/.cargo}"/registry/src/*/wayland-protocols-wlr-*/wlr-protocols/unstable/wlr-virtual-pointer-unstable-v1.xml /mnt/build/cargo-home/registry/src/*/wayland-protocols-wlr-*/wlr-protocols/unstable/wlr-virtual-pointer-unstable-v1.xml 2>/dev/null | head -1 || true)}
[ -f "$VP_XML" ] || { echo "wlr-virtual-pointer-unstable-v1.xml not found (set VP_XML)"; exit 1; }
mkdir -p "$OUT/pointer"
wayland-scanner client-header "$VP_XML" "$OUT/pointer/wlr-virtual-pointer-unstable-v1-client-protocol.h"
wayland-scanner private-code "$VP_XML" "$OUT/pointer/protocol.c"
gcc -O2 -I"$OUT/pointer" -o "$OUT/pointer/vpointer" "$APP/scripts/real-app-pointer.c" "$OUT/pointer/protocol.c" $(pkg-config --cflags --libs wayland-client)
if curl -s -o /dev/null "http://localhost:$PORT/"; then echo "port $PORT is in use"; exit 1; fi
mkdir -m 700 "$RUN" "$XDG"; mkdir -p "$XDG/config/com.benaghca.grove" "$XDG/data" "$XDG/cache" "$VAULT/Attachments"
mkdir -p "$VAULT/People"
printf '# Ada Park\n' > "$VAULT/People/Ada Park.md"
printf '# Ada Root\n' > "$VAULT/Ada Root.md"
printf '# Tax prep\n\nIntro.\n\n## Plan\n\nPlan body text. ^abc\n' > "$VAULT/Tax prep.md"
printf 'Plain [[Tax prep#Plan]] here.\n\nAlias [[Tax prep#Plan|the plan]] here.\n\nBlock [[Tax prep#^abc]] here.\n\nOwn [[#Local]] here.\n\n## Local\n\n![[Tax prep#Plan]]\n\nLast line.\n' > "$VAULT/Links.md"
cp "$VAULT/Links.md" "$OUT/Links.before.md"
printf '{"vault":"%s"}' "$VAULT" > "$XDG/config/com.benaghca.grove/config.json"
printf 'output HEADLESS-1 resolution 1280x800\ndefault_border none\n' > "$RUN/sway.conf"
SWAY="" VITE="" GROVE="" POINTER=""
cleanup() { exec 9>&- 2>/dev/null || true; for pid in $GROVE $POINTER $VITE $SWAY; do kill "$pid" 2>/dev/null || true; done; wait 2>/dev/null || true; }
trap cleanup EXIT
unset DISPLAY WAYLAND_DISPLAY WAYLAND_SOCKET SWAYSOCK HYPRLAND_INSTANCE_SIGNATURE I3SOCK
export XDG_RUNTIME_DIR=$RUN
WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 WLR_RENDERER=pixman sway -c "$RUN/sway.conf" > "$OUT/sway.log" 2>&1 &
SWAY=$!
SOCK=""
for i in $(seq 50); do
  for name in wayland-0 wayland-1; do if [ -S "$RUN/$name" ] && [ -O "$RUN/$name" ]; then SOCK=$name; fi; done
  if [ -n "$SOCK" ] || ! kill -0 "$SWAY" 2>/dev/null; then break; fi
  sleep 0.2
done
if [ -z "$SOCK" ]; then echo "sway socket never appeared in $RUN; stopping"; exit 1; fi
export WAYLAND_DISPLAY=$SOCK GDK_BACKEND=wayland
echo "sway pid $SWAY socket $RUN/$SOCK"
# The pointer, in this session only (WAYLAND_DISPLAY is its socket), fed through a FIFO on fd 9.
mkfifo "$RUN/pointer.fifo"
"$OUT/pointer/vpointer" 1280 800 < "$RUN/pointer.fifo" > "$OUT/pointer.log" 2>&1 &
POINTER=$!
exec 9> "$RUN/pointer.fifo"
(cd "$APP" && exec node node_modules/vite/bin/vite.js --port "$PORT" --strictPort > "$OUT/vite.log" 2>&1) &
VITE=$!
up=""
for i in $(seq 150); do
  if curl -s -o /dev/null "http://localhost:$PORT/"; then up=1; break; fi
  if ! kill -0 "$VITE" 2>/dev/null; then break; fi
  sleep 0.2
done
if [ -z "$up" ]; then echo "vite never answered on port $PORT; stopping"; exit 1; fi
XDG_CONFIG_HOME=$XDG/config XDG_DATA_HOME=$XDG/data XDG_CACHE_HOME=$XDG/cache "$BIN" > "$OUT/app.log" 2>&1 &
GROVE=$!
shot() { grim "$OUT/$1.png"; echo "shot $1"; }
# Each wtype call is a new virtual keyboard and the app drops its first key: spend it on Shift.
wt() { wtype -k Shift_L "$@"; }
ctrl() { wt -M ctrl "$1" -m ctrl; }
sleep "${BOOT:-25}"
shot boot
ctrl o; sleep 1; wt -d 110 "Links"; sleep 1; wt -k Return; sleep 2.5
sleep 0.6
shot links-live
ctrl e; sleep 1.5
shot links-reading
ctrl e; sleep 1.5
FAILED=0
pass() { echo "PASS $1"; }
fail() { echo "FAIL $1"; FAILED=1; }
cmp -s "$VAULT/Links.md" "$OUT/Links.before.md" && pass "Links.md unchanged on disk" || fail "Links.md changed on disk"

pointer() { echo "$*" >&9; sleep 0.05; }
active() { python3 - "$XDG/data/com.benaghca.grove/localstorage/http_localhost_$PORT.localstorage" "$VAULT" <<'PY'
import json, sqlite3, sys
db = sqlite3.connect(f"file:{sys.argv[1]}?mode=ro", uri=True)
row = db.execute("select value from ItemTable where key = ?", (f"grove.workspace:{sys.argv[2]}",)).fetchone()
value = row[0].decode("utf-16-le") if isinstance(row[0], bytes) else row[0]
group = json.loads(value)["root"]
print(group["tabs"][group["active"]]["path"])
PY
}
box() { python3 "$APP/scripts/real-app-links.py" box "$OUT/$1.png" "$OUT/$2.png"; }
pointer move 1000 700; sleep 0.8
shot pointer-away
if SEP=$(python3 "$APP/scripts/real-app-links.py" sep "$OUT/pointer-away.png" 2>&1); then
  read -r SX SY <<< "$SEP"
  pass "the \" > \" of [[Tax prep#Plan]] is at $SX,$SY"
  pointer move "$SX" "$SY"; sleep 1.2
  shot hover-plain
  B=$(box pointer-away hover-plain); echo "plain hover changed: $B"
  [ "$B" = none ] || [ "$(echo "$B" | sed 's/x.*//')" -lt 200 ] && pass "a plain hover on the \" > \" opens no preview ($B)" || fail "a plain hover opened something ($B)"
  # Hold Ctrl (a wtype keyboard kept connected), then move onto the " > " again.
  wtype -k Shift_L -M ctrl -s 2500 -m ctrl & HOLD=$!
  sleep 0.5; pointer move "$((SX + 1))" "$SY"; sleep 1.5
  shot hover-ctrl
  wait $HOLD
  B=$(box pointer-away hover-ctrl); echo "Ctrl+hover changed: $B"
  W=$(echo "$B" | sed -n 's/^\([0-9]*\)x\([0-9]*\)+\([0-9]*\)+\([0-9]*\)$/\1/p'); H=$(echo "$B" | sed -n 's/^\([0-9]*\)x\([0-9]*\)+.*/\2/p')
  [ -n "$W" ] && [ "$W" -ge 250 ] && [ "$H" -ge 80 ] && pass "Ctrl+hover on the \" > \" opens a preview ($B)" || fail "Ctrl+hover on the \" > \" opened no preview ($B)"
  pointer move 1000 700; sleep 1.2
  shot hover-gone
  B=$(box pointer-away hover-gone)
  [ "$B" = none ] || [ "$(echo "$B" | sed 's/x.*//')" -lt 200 ] && pass "the preview closes when the pointer leaves ($B)" || fail "the preview stayed ($B)"
  pointer move "$SX" "$SY"; sleep 0.4
  pointer down; sleep 0.08; pointer up; sleep 2.5
  shot clicked
  # The app saves its tabs a moment after a change; WebKit writes local storage soon after.
  AT=""; for i in $(seq 10); do AT=$(active 2>/dev/null || true); [ "$AT" = "Tax prep.md" ] && break; sleep 0.5; done
  [ "$AT" = "Tax prep.md" ] && pass "a click on the \" > \" opens Tax prep (active tab $AT)" || fail "the click did not open Tax prep (active tab ${AT:-unknown})"
  cmp -s "$VAULT/Links.md" "$OUT/Links.before.md" && pass "Links.md unchanged on disk after the pointer" || fail "Links.md changed on disk after the pointer"
  pointer move 1000 700
else
  fail "no \" > \" found on screen: $SEP"
fi

# A new note (its title takes the keys), Return into its body, then the [[ menu typed for real.
# wtype's keyboard goes when it exits, and the window's focus with it (the menu closes): the
# typing ends with a pause that keeps it connected while the shot is taken.
ctrl n; sleep 1.5; wt -k Return; sleep 0.5
wt -d 120 "[[Ada" -s 4000 -k Shift_L & TYPING=$!
sleep 2.5
shot menu
wait $TYPING
wt -k Escape; sleep 0.3
sleep 0.5
cleanup; trap - EXIT
if ! kill -0 "$SWAY" 2>/dev/null; then echo "sway stopped"; fi
echo "done: $OUT"
exit $FAILED
