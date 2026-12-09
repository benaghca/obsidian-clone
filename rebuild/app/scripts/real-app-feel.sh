#!/usr/bin/env bash
# Drive the real Grove (WebKitGTK) inside a private headless sway, keyboard only
# (a headless seat has no pointer, so `swaymsg seat cursor` reaches no client).
# Never touches the user's session: its own XDG_RUNTIME_DIR and config dirs.
# The dev hitch meter (VITE_GROVE_HITCH_MS) prints frame gaps and per-second
# summaries to $OUT/vite.log; $OUT/marks.log times each step.
# Every run starts in a new private directory (mktemp, mode 700) under
# /tmp/grove-s1208-sm-*, holding a freshly generated vault (gen-vault.mjs is
# deterministic, so every run types into the same contents), the sway runtime
# and the app's state. Nothing outside it is written or deleted.
# Startup fails closed: no client starts before the private socket exists, and a
# timed-out wait stops the run with a non-zero exit. After the run the default steps
# are checked against the app's saved tab history: the run fails unless it opened the
# expected existing notes in order and the vault gained no files.
#
#   CARGO_TARGET_DIR=/mnt/build/cargo/<tree> cargo build --release --offline   # loads devUrl
#   BIN=/mnt/build/cargo/<tree>/release/grove [N=20000] bash scripts/real-app-feel.sh
set -euo pipefail
APP=$(cd "$(dirname "$0")/.." && pwd)
BIN=${BIN:?set BIN to a release build without custom-protocol}
N=${N:-20000}
OUT=$(mktemp -d /tmp/grove-s1208-sm-feel.XXXXXX)
RUN=$OUT/run
XDG=$OUT/xdg
VAULT=$OUT/vault
echo "output in $OUT"
command -v sway wtype grim python3 >/dev/null || { echo "needs sway, wtype, grim and python3"; exit 1; }
if curl -s -o /dev/null http://localhost:1420/; then echo "port 1420 is in use"; exit 1; fi
mkdir -m 700 "$RUN" "$XDG"; mkdir -p "$XDG/config/com.benaghca.grove" "$XDG/data" "$XDG/cache"
node "$APP/scripts/gen-vault.mjs" "$VAULT" "$N" > "$OUT/gen-vault.log"
node "$APP/scripts/real-app-vault.mjs" "$VAULT" "$XDG/config/com.benaghca.grove/config.json"
find "$VAULT" -type f -printf '%P\n' | sort > "$OUT/files.before"
printf 'output HEADLESS-1 resolution 1280x800\ndefault_border none\n' > "$RUN/sway.conf"
SWAY="" VITE="" GROVE=""
cleanup() { for pid in $GROVE $VITE $SWAY; do kill "$pid" 2>/dev/null || true; done; wait 2>/dev/null || true; }
trap cleanup EXIT
unset DISPLAY WAYLAND_DISPLAY WAYLAND_SOCKET SWAYSOCK HYPRLAND_INSTANCE_SIGNATURE I3SOCK
export XDG_RUNTIME_DIR=$RUN
WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 WLR_RENDERER=${WLR_RENDERER:-pixman} sway -c "$RUN/sway.conf" > "$OUT/sway.log" 2>&1 &
SWAY=$!
SOCK=""
for i in $(seq "${SWAY_WAIT:-50}"); do
  for name in wayland-0 wayland-1; do if [ -S "$RUN/$name" ] && [ -O "$RUN/$name" ]; then SOCK=$name; fi; done
  if [ -n "$SOCK" ] || ! kill -0 "$SWAY" 2>/dev/null; then break; fi
  sleep 0.2
done
if [ -z "$SOCK" ]; then echo "sway socket never appeared in $RUN; stopping"; exit 1; fi
export WAYLAND_DISPLAY=$SOCK GDK_BACKEND=wayland
echo "sway pid $SWAY socket $RUN/$SOCK"
(cd "$APP" && VITE_GROVE_HITCH_MS=${GAP:-34} exec node node_modules/vite/bin/vite.js --port 1420 --strictPort > "$OUT/vite.log" 2>&1) &
VITE=$!
up=""
for i in $(seq "${VITE_WAIT:-100}"); do
  if curl -s -o /dev/null http://localhost:1420/; then up=1; break; fi
  if ! kill -0 "$VITE" 2>/dev/null; then break; fi
  sleep 0.2
done
if [ -z "$up" ]; then echo "vite never answered on port 1420; stopping"; exit 1; fi
XDG_CONFIG_HOME=$XDG/config XDG_DATA_HOME=$XDG/data XDG_CACHE_HOME=$XDG/cache "$BIN" > "$OUT/app.log" 2>&1 &
GROVE=$!
mark() { echo "$(date +%T.%N | cut -c1-12) $1" >> "$OUT/marks.log"; echo "== $1"; }
shot() { grim "$OUT/$1.png"; }
# Each wtype call is a new virtual keyboard and the app drops its first key: spend it on Shift.
wt() { wtype -k Shift_L "$@"; }
key() { wt "$@"; }
ctrl() { wt -M ctrl "$1" -m ctrl; }
sleep ${BOOT:-25}
shot boot
# Three existing generated notes (20–60 lines each), found by number, opened by their full names.
note() { local p; p=$(cd "$VAULT" && find . -name "* $1.md" -printf '%P\n'); [ "$(printf '%s\n' "$p" | wc -l)" = 1 ] && [ -n "$p" ] || { echo "no unique note $1"; exit 1; }; printf '%s' "$p"; }
NOTE1=$(note 101)
NOTE2=$(note 7)
NOTE3=$(note 4040)
echo "notes: $NOTE1 | $NOTE2 | $NOTE3"
if [ -n "${STEPS:-}" ]; then . "$STEPS"; else
open_note() { ctrl o; sleep 0.4; wt -d 110 "$1"; sleep 0.8; key -k Return; sleep ${2:-1.5}; }
name() { basename "$1" .md; }
mark "switcher+cold switch"
open_note "$(name "$NOTE1")"
open_note "$(name "$NOTE2")"
open_note "$(name "$NOTE3")"
shot switch
mark "warm switch"
open_note "$(name "$NOTE1")"
open_note "$(name "$NOTE2")"
mark "long note open"
open_note "Long math" 3
shot longnote
mark "long note paging"
for i in $(seq 40); do key -k Next; sleep 0.03; done; sleep 1.5
mark "long note typing"
wt -d 40 " typing in the middle of a long note with math and footnotes"
key -k Return
wt -d 40 "and a new line"
sleep 2.5
shot typing
mark "search"
wt -M ctrl -M shift f -m shift -m ctrl; sleep 0.6
wt -d 120 "meeting river"
sleep 3
shot search
key -k Escape
mark "graph open"
ctrl g; sleep 6
shot graph
ctrl w; sleep 0.5
mark "canvas open"
open_note "Big.canvas" 5
shot canvas
mark "canvas fit"
wt -M shift 1 -m shift; sleep 3
mark "base open"
open_note "Big.base" 4
shot base
mark "end"
fi
sleep 1
cleanup; trap - EXIT
if [ -n "${STEPS:-}" ]; then exit 0; fi
# The steps must have opened the expected existing files, in order, and created none.
find "$VAULT" -type f -printf '%P\n' | sort > "$OUT/files.after"
if ! diff "$OUT/files.before" "$OUT/files.after" > "$OUT/files.diff"; then echo "INVALID RUN: files appeared or vanished in the vault:"; cat "$OUT/files.diff"; exit 1; fi
python3 - "$XDG/data/com.benaghca.grove/localstorage/http_localhost_1420.localstorage" "$VAULT" "$NOTE1" "$NOTE2" "$NOTE3" <<'PY'
import json, sqlite3, sys
db, vault, n1, n2, n3 = sys.argv[1:]
rows = sqlite3.connect(f"file:{db}?mode=ro", uri=True).execute("select value from ItemTable where key = ?", (f"grove.workspace:{vault}",)).fetchall()
if not rows: sys.exit("INVALID RUN: no saved workspace for the vault")
value = rows[0][0]; value = value.decode("utf-16-le") if isinstance(value, bytes) else value
tab = json.loads(value)["root"]["tabs"][0]
seen = tab["back"] + [tab.get("path") or tab.get("file")]
want = [n1, n2, n3, n1, n2, "Long math.md", "\0canvas\0Big.canvas", "Big.base"]
if seen[-len(want):] != want: sys.exit(f"INVALID RUN: opened {seen[-len(want):]}, expected {want}")
print("verified: opened", ", ".join(want[:5]), "then the long note, canvas and base; no files created")
PY

