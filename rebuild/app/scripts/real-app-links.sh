#!/usr/bin/env bash
# Round RP in the real Grove (WebKitGTK): a heading link's display ("Tax prep > Plan") in Live
# Preview and Reading view, and the [[ menu's folder line, typed for real (wtype) inside a private
# headless sway; screenshots with grim. Same isolation as real-app-reading.sh: its own
# XDG_RUNTIME_DIR and socket, DISPLAY unset, its own config dirs, a scratch vault in a new private
# directory (mode 700) under /tmp/grove-s1208-rp-app.*. Nothing else is written.
#
#   cd src-tauri && CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-rv cargo build --release --offline
#   BIN=/mnt/build/cargo/grove-s1208-rv/release/grove bash scripts/real-app-links.sh
set -euo pipefail
APP=$(cd "$(dirname "$0")/.." && pwd)
BIN=${BIN:?set BIN to a release build without custom-protocol (it loads the dev server)}
OUT=$(mktemp -d /tmp/grove-s1208-rp-app.XXXXXX)
chmod 700 "$OUT"
RUN=$OUT/run XDG=$OUT/xdg VAULT=$OUT/vault
echo "output in $OUT"
command -v sway wtype grim magick >/dev/null || { echo "needs sway, wtype, grim and magick"; exit 1; }
if curl -s -o /dev/null http://localhost:1420/; then echo "port 1420 is in use"; exit 1; fi
mkdir -m 700 "$RUN" "$XDG"; mkdir -p "$XDG/config/com.benaghca.grove" "$XDG/data" "$XDG/cache" "$VAULT/Attachments"
mkdir -p "$VAULT/People"
printf '# Ada Park\n' > "$VAULT/People/Ada Park.md"
printf '# Ada Root\n' > "$VAULT/Ada Root.md"
printf '# Tax prep\n\nIntro.\n\n## Plan\n\nPlan body text. ^abc\n' > "$VAULT/Tax prep.md"
printf 'Plain [[Tax prep#Plan]] here.\n\nAlias [[Tax prep#Plan|the plan]] here.\n\nBlock [[Tax prep#^abc]] here.\n\nOwn [[#Local]] here.\n\n## Local\n\n![[Tax prep#Plan]]\n\nLast line.\n' > "$VAULT/Links.md"
cp "$VAULT/Links.md" "$OUT/Links.before.md"
printf '{"vault":"%s"}' "$VAULT" > "$XDG/config/com.benaghca.grove/config.json"
printf 'output HEADLESS-1 resolution 1280x800\ndefault_border none\n' > "$RUN/sway.conf"
SWAY="" VITE="" GROVE=""
cleanup() { for pid in $GROVE $VITE $SWAY; do kill "$pid" 2>/dev/null || true; done; wait 2>/dev/null || true; }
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
(cd "$APP" && exec node node_modules/vite/bin/vite.js --port 1420 --strictPort > "$OUT/vite.log" 2>&1) &
VITE=$!
up=""
for i in $(seq 150); do
  if curl -s -o /dev/null http://localhost:1420/; then up=1; break; fi
  if ! kill -0 "$VITE" 2>/dev/null; then break; fi
  sleep 0.2
done
if [ -z "$up" ]; then echo "vite never answered on port 1420; stopping"; exit 1; fi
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
cmp -s "$VAULT/Links.md" "$OUT/Links.before.md" && echo "Links.md unchanged on disk" || echo "Links.md CHANGED on disk"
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
