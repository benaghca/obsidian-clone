#!/usr/bin/env bash
# Round SI in the real Grove (WebKitGTK): Browse beside the first launch's vault path opens GTK's
# own folder chooser (the pick_folder command), Cancel leaves the typed path, and a folder chosen
# in it fills the path, which Enter then opens. Keys typed for real (wtype) in Grove and in the
# chooser, and the chooser's Cancel and Select buttons clicked with a virtual pointer added to the
# private session (real-app-pointer.c, built here), inside a private headless sway; screenshots
# with grim. Same isolation as real-app-links.sh: its own XDG_RUNTIME_DIR and
# socket, DISPLAY unset, no session bus (so GTK draws its own chooser in the private sway and never
# asks a desktop portal on the user's screen), its own config dirs (with no vault yet, so the first-launch prompt shows),
# and a scratch vault folder in a new private directory under /tmp/grove-s1208-si-app.*. The
# suggested path the prompt starts with is replaced by a scratch path before anything is confirmed,
# so no other folder is ever opened.
#
#   cd src-tauri && CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-si cargo build --offline
#   BIN=/mnt/build/cargo/grove-s1208-si/debug/grove bash scripts/real-app-browse.sh
#
# Exits 1 if a check fails (each prints FAIL): the chooser did not appear (no new window drawn over
# the prompt), Cancel opened a vault, or the vault the app saved is not the chosen folder.
set -euo pipefail
APP=$(cd "$(dirname "$0")/.." && pwd)
BIN=${BIN:?set BIN to a build without custom-protocol (it loads the dev server)}
PORT=${PORT:-1420}
OUT=$(mktemp -d /tmp/grove-s1208-si-app.XXXXXX)
chmod 700 "$OUT"
RUN=$OUT/run XDG=$OUT/xdg VAULT="$OUT/Chosen vault" TYPED=$OUT/typed-not-a-folder
echo "output in $OUT"
command -v sway wtype grim magick wayland-scanner gcc >/dev/null || { echo "needs sway, wtype, grim, magick, wayland-scanner and gcc"; exit 1; }
VP_XML=${VP_XML:-$(ls "${CARGO_HOME:-$HOME/.cargo}"/registry/src/*/wayland-protocols-wlr-*/wlr-protocols/unstable/wlr-virtual-pointer-unstable-v1.xml /mnt/build/cargo-home/registry/src/*/wayland-protocols-wlr-*/wlr-protocols/unstable/wlr-virtual-pointer-unstable-v1.xml 2>/dev/null | head -1 || true)}
[ -f "$VP_XML" ] || { echo "wlr-virtual-pointer-unstable-v1.xml not found (set VP_XML)"; exit 1; }
mkdir -p "$OUT/pointer"
wayland-scanner client-header "$VP_XML" "$OUT/pointer/wlr-virtual-pointer-unstable-v1-client-protocol.h"
wayland-scanner private-code "$VP_XML" "$OUT/pointer/protocol.c"
gcc -O2 -I"$OUT/pointer" -o "$OUT/pointer/vpointer" "$APP/scripts/real-app-pointer.c" "$OUT/pointer/protocol.c" $(pkg-config --cflags --libs wayland-client)
if curl -s -o /dev/null "http://localhost:$PORT/"; then echo "port $PORT is in use"; exit 1; fi
mkdir -m 700 "$RUN" "$XDG"; mkdir -p "$XDG/config/com.benaghca.grove" "$XDG/data" "$XDG/cache" "$VAULT"
printf '# Picked\n\nThis vault was chosen in the folder chooser.\n' > "$VAULT/Picked.md"
CONFIG=$XDG/config/com.benaghca.grove/config.json
printf 'output HEADLESS-1 resolution 1280x800\ndefault_border none\n' > "$RUN/sway.conf"
SWAY="" VITE="" GROVE="" POINTER=""
cleanup() { exec 9>&- 2>/dev/null || true; for pid in $GROVE $POINTER $VITE $SWAY; do kill "$pid" 2>/dev/null || true; done; wait 2>/dev/null || true; }
trap cleanup EXIT
unset DISPLAY WAYLAND_DISPLAY WAYLAND_SOCKET SWAYSOCK HYPRLAND_INSTANCE_SIGNATURE I3SOCK
export XDG_RUNTIME_DIR=$RUN
# No session bus: GTK's own chooser, never a desktop portal (which would draw on the user's
# screen), and no gvfs or accessibility bus from the user's session either.
export DBUS_SESSION_BUS_ADDRESS="unix:path=$RUN/no-session-bus" GTK_USE_PORTAL=0 GIO_USE_VFS=local NO_AT_BRIDGE=1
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
pointer() { echo "$*" >&9; sleep 0.05; }
# A click at x y (layout pixels): GTK's chooser fills the 1280x800 output, its header bar on top.
press_at() { pointer move "$1" "$2"; sleep 0.3; pointer down; sleep 0.08; pointer up; }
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
# Pixels that differ between two shots, as a whole number.
diff_px() { magick compare -metric AE "$OUT/$1.png" "$OUT/$2.png" null: 2>&1 | sed 's/ .*//; s/[.].*//; s/[^0-9].*//' || true; }
FAILED=0
pass() { echo "PASS $1"; }
fail() { echo "FAIL $1"; FAILED=1; }
vault_saved() { [ -f "$CONFIG" ] && python3 -c 'import json,sys; print(json.load(open(sys.argv[1])).get("vault") or "")' "$CONFIG" || true; }

sleep "${BOOT:-30}"
pointer move 640 600
shot boot
# The first-launch prompt starts from the suggested path. Clear it with the prompt's clear button
# (a click; it sits between the path and Browse) and type a scratch path, so nothing but scratch
# paths is ever confirmed.
press_at 892 144; sleep 0.6
shot cleared
wt -d 30 "$TYPED"; sleep 0.8
shot typed
PX=$(diff_px boot cleared); echo "cleared vs boot: $PX px differ"
[ "${PX:-0}" -gt 500 ] && pass "the clear button beside Browse empties the suggested path ($PX px)" || fail "the clear button did nothing ($PX px)"

# Tab to Browse, Enter: GTK's chooser. Its Cancel button closes it.
wt -k Tab; sleep 0.4; wt -k Return; sleep 2.5
shot chooser-cancel
PX=$(diff_px typed chooser-cancel); echo "chooser vs prompt: $PX px differ"
[ "${PX:-0}" -gt 40000 ] && pass "Browse opens the folder chooser over the window ($PX px changed)" || fail "no folder chooser appeared ($PX px changed)"
press_at 84 22; sleep 1.5
shot cancelled
PX=$(diff_px typed cancelled); echo "after Cancel vs before: $PX px differ"
[ "${PX:-0}" -lt 5000 ] && pass "Cancel closes the chooser and leaves the prompt and its path as they were ($PX px)" || fail "the window changed after Cancel ($PX px)"
[ -z "$(vault_saved)" ] && pass "Cancel opened no vault" || fail "a vault was saved after Cancel: $(vault_saved)"
# Cancel puts the keyboard back in the path: a key typed now lands there (the path stays a
# scratch path that is not a folder).
wt -d 30 "z"; sleep 0.6
shot typed-after-cancel
PX=$(diff_px cancelled typed-after-cancel); echo "typed after Cancel: $PX px differ"
[ "${PX:-0}" -gt 20 ] && [ "${PX:-0}" -lt 5000 ] && pass "typing right after Cancel goes into the path field ($PX px)" || fail "typing after Cancel did not reach the path field ($PX px)"

# Browse again (Tab from the path, Enter): type the folder into the chooser's location field
# (Ctrl+L), go into it (Enter), then click Select.
wt -k Tab; sleep 0.4; wt -k Return; sleep 2.5
shot chooser
# The location field takes a moment to open, and once lost the "t" of "/tmp" typed right after
# its "/": type the "/" alone, then the rest, slowly.
ctrl l; sleep 1; wt "/"; sleep 0.8; wt -d 60 "${VAULT#/}/"; sleep 1; wt -k Return; sleep 1.5
shot chooser-typed
press_at 1192 22; sleep 1.5
shot filled
PX=$(diff_px typed-after-cancel filled); echo "filled vs typed: $PX px differ"
[ "${PX:-0}" -gt 50 ] && [ "${PX:-0}" -lt 40000 ] && pass "the chooser closed and the path field changed ($PX px)" || fail "the path field did not change, or the chooser is still open ($PX px)"
[ -z "$(vault_saved)" ] && pass "choosing a folder only fills the path" || fail "a vault opened before Enter: $(vault_saved)"

# Enter in the path field opens the chosen folder (Browse put the focus back in the field).
wt -k Return
SAVED=""
for i in $(seq 30); do SAVED=$(vault_saved); [ -n "$SAVED" ] && break; sleep 0.5; done
sleep 3
shot opened
[ "$SAVED" = "$VAULT" ] && pass "Enter opened the chosen folder ($SAVED)" || fail "the saved vault is '${SAVED}', not $VAULT"

cleanup; trap - EXIT
echo "done: $OUT"
exit $FAILED
