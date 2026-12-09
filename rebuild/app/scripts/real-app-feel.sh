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
command -v sway wtype grim >/dev/null || { echo "needs sway, wtype and grim"; exit 1; }
curl -s -o /dev/null http://localhost:1420/ && { echo "port 1420 is in use"; exit 1; }
mkdir -m 700 "$RUN" "$XDG"; mkdir -p "$XDG/config/com.benaghca.grove" "$XDG/data" "$XDG/cache"
node "$APP/scripts/gen-vault.mjs" "$VAULT" "$N" > "$OUT/gen-vault.log"
node "$APP/scripts/real-app-vault.mjs" "$VAULT" "$XDG/config/com.benaghca.grove/config.json"
set +e  # from here on, a failed step is logged and the run carries on to cleanup
printf 'output HEADLESS-1 resolution 1280x800\ndefault_border none\n' > "$RUN/sway.conf"
unset DISPLAY WAYLAND_DISPLAY SWAYSOCK HYPRLAND_INSTANCE_SIGNATURE I3SOCK
export XDG_RUNTIME_DIR=$RUN
WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 WLR_RENDERER=${WLR_RENDERER:-pixman} sway -c "$RUN/sway.conf" > "$OUT/sway.log" 2>&1 &
SWAY=$!
for i in $(seq 50); do [ -S "$RUN/wayland-1" ] || [ -S "$RUN/wayland-0" ] && break; sleep 0.2; done
SOCK=$(cd "$RUN" && ls wayland-? 2>/dev/null | head -1)
export WAYLAND_DISPLAY=$SOCK GDK_BACKEND=wayland
echo "sway pid $SWAY socket $RUN/$SOCK"
(cd "$APP" && VITE_GROVE_HITCH_MS=${GAP:-34} exec node node_modules/vite/bin/vite.js --port 1420 --strictPort > "$OUT/vite.log" 2>&1) &
VITE=$!
for i in $(seq 100); do curl -s -o /dev/null http://localhost:1420/ && break; sleep 0.2; done
XDG_CONFIG_HOME=$XDG/config XDG_DATA_HOME=$XDG/data XDG_CACHE_HOME=$XDG/cache "$BIN" > "$OUT/app.log" 2>&1 &
GROVE=$!
cleanup() { kill $GROVE 2>/dev/null; kill $VITE 2>/dev/null; kill $SWAY 2>/dev/null; wait 2>/dev/null; }
trap cleanup EXIT
mark() { echo "$(date +%T.%N | cut -c1-12) $1" >> "$OUT/marks.log"; echo "== $1"; }
shot() { grim "$OUT/$1.png"; }
# Each wtype call is a new virtual keyboard and the app drops its first key: spend it on Shift.
wt() { wtype -k Shift_L "$@"; }
key() { wt "$@"; }
ctrl() { wt -M ctrl "$1" -m ctrl; }
sleep ${BOOT:-25}
shot boot
if [ -n "${STEPS:-}" ]; then . "$STEPS"; else
open_note() { ctrl o; sleep 0.4; wt -d 110 "$1"; sleep 0.8; key -k Return; sleep ${2:-1.5}; }
mark "switcher+cold switch"
open_note "river stone 101"
open_note "garden cloud 7"
open_note "copper lantern 4040"
shot switch
mark "warm switch"
open_note "river stone 101"
open_note "garden cloud 7"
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
