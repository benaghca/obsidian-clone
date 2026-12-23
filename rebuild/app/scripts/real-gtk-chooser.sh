#!/usr/bin/env bash
# Round SI: GTK's real folder chooser (folder_dialog.rs's `gtk_chooser`) over a real GTK window,
# driven through GTK's own signals by the ignored Rust test
# `gtk_chooser_answers_once_however_it_goes_away`: hidden with no response, destroyed with no
# response, Select and Cancel in GTK's own dialog, and the window that asked destroyed while it
# is open. Each must answer once and free Browse for the next chooser.
#
# It needs a display, so it runs in a private headless sway, isolated like real-app-browse.sh:
# its own XDG_RUNTIME_DIR and socket, DISPLAY unset, no session bus (GTK's own chooser, never a
# desktop portal on the user's screen). The folder it selects is a scratch folder whose name ends
# in a space, in a new private directory under /tmp/grove-s1208-si-gtk.*.
#
#   CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-si bash scripts/real-gtk-chooser.sh
set -euo pipefail
APP=$(cd "$(dirname "$0")/.." && pwd)
OUT=$(mktemp -d /tmp/grove-s1208-si-gtk.XXXXXX)
chmod 700 "$OUT"
RUN=$OUT/run
echo "output in $OUT"
command -v sway >/dev/null || { echo "needs sway"; exit 1; }
mkdir -p "$RUN" "$OUT/Vault "
chmod 700 "$RUN"
# Build the test first, outside the session.
(cd "$APP/src-tauri" && cargo test --offline --lib --no-run) > "$OUT/build.log" 2>&1 || { tail -20 "$OUT/build.log"; exit 1; }
printf 'output HEADLESS-1 resolution 1280x800\ndefault_border none\n' > "$RUN/sway.conf"
SWAY=""
cleanup() { [ -n "$SWAY" ] && kill "$SWAY" 2>/dev/null; wait 2>/dev/null || true; }
trap cleanup EXIT
unset DISPLAY WAYLAND_DISPLAY WAYLAND_SOCKET SWAYSOCK HYPRLAND_INSTANCE_SIGNATURE I3SOCK
export XDG_RUNTIME_DIR=$RUN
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
cd "$APP/src-tauri"
GROVE_SI_GTK_DIR="$OUT/Vault " cargo test --offline --lib -- --ignored --exact --nocapture --test-threads=1 \
  folder_dialog::tests::gtk_chooser_answers_once_however_it_goes_away 2>&1 | tee "$OUT/test.log" | grep -E "^PASS|panicked|^test |test result"
grep -q "test result: ok. 1 passed" "$OUT/test.log"
