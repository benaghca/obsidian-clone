#!/usr/bin/env bash
# S1208 RW: a long-lived private session for walking a day in the real app. ROUND=<name> (default
# rw) puts every path below under /tmp/grove-s1208-<name>-* instead (S1208 SP: ROUND=sp).
#
#   bash scripts/rw-day/session.sh up            # private headless sway, Vite on $PORT, input driver
#   bash scripts/rw-day/session.sh app [VAULT]   # (re)start the app on VAULT (default /tmp/grove-s1208-rw-vault)
#   bash scripts/rw-day/session.sh quit          # close the app's window the way a person does (sway kill)
#   bash scripts/rw-day/session.sh kill-app      # stop the app process (no close flow)
#   bash scripts/rw-day/session.sh down          # stop everything
#
# Everything lives under /tmp/grove-s1208-rw-run (XDG_RUNTIME_DIR, mode 700) and
# /tmp/grove-s1208-rw-home (the app's config, data and cache). The app, grim and
# the input driver only ever see WAYLAND_DISPLAY=<that dir>/wayland-N, GDK_BACKEND=wayland,
# DISPLAY unset. Drive it with scripts/rw-day/in.sh.
set -euo pipefail
APP=$(cd "$(dirname "$0")/../.." && pwd)
R=${ROUND:-rw}
# Only lowercase letters and digits (as sb-day-vault.mjs checks): a slash or ".." must never move
# a path below out of /tmp/grove-s1208-<round>-* (S1208 SP review r1).
[[ $R =~ ^[a-z0-9]+$ ]] || { echo "ROUND must be lowercase letters and digits, got: $R" >&2; exit 2; }
RUN=/tmp/grove-s1208-$R-run HOME2=/tmp/grove-s1208-$R-home
PORT=${PORT:-1440}
BIN=${BIN:-/mnt/build/cargo/grove-s1208-$R/debug/grove}
W=1600 H=1000
envf=$RUN/env

priv() {
  unset DISPLAY WAYLAND_SOCKET SWAYSOCK HYPRLAND_INSTANCE_SIGNATURE I3SOCK
  export XDG_RUNTIME_DIR=$RUN GDK_BACKEND=wayland
  # shellcheck disable=SC1090
  . "$envf"
  export WAYLAND_DISPLAY=$SOCK
  case "$WAYLAND_DISPLAY" in "$RUN"/wayland-*) ;; *) echo "not the private socket: $WAYLAND_DISPLAY"; exit 1;; esac
}

case "${1:-}" in
up)
  [ -e "$envf" ] && { echo "already up ($envf)"; exit 1; }
  mkdir -p -m 700 "$RUN"; mkdir -p "$HOME2/config/com.benaghca.grove" "$HOME2/data" "$HOME2/cache"
  printf 'output HEADLESS-1 resolution %sx%s\ndefault_border none\nfocus_follows_mouse no\n' $W $H > "$RUN/sway.conf"
  (unset DISPLAY WAYLAND_DISPLAY WAYLAND_SOCKET SWAYSOCK HYPRLAND_INSTANCE_SIGNATURE I3SOCK
   export XDG_RUNTIME_DIR=$RUN
   WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1 WLR_RENDERER=pixman setsid sway -c "$RUN/sway.conf" > "$RUN/sway.log" 2>&1 &
   echo $! > "$RUN/sway.pid")
  SOCK=""
  for _ in $(seq 50); do
    for n in wayland-0 wayland-1 wayland-2; do [ -S "$RUN/$n" ] && [ -O "$RUN/$n" ] && SOCK=$RUN/$n; done
    [ -n "$SOCK" ] && break; sleep 0.2
  done
  [ -n "$SOCK" ] || { echo "no sway socket"; exit 1; }
  SWAYSOCK_PATH=$(ls "$RUN"/sway-ipc.*.sock 2>/dev/null | head -1)
  printf 'SOCK=%s\nSWAYSOCK_PATH=%s\n' "$SOCK" "$SWAYSOCK_PATH" > "$envf"
  xkbcli compile-keymap --layout us > "$RUN/us.xkb"
  priv
  setsid python3 "$APP/scripts/ra-day/vinput.py" "$RUN/in.fifo" $W $H "$RUN/us.xkb" > "$RUN/vinput.log" 2>&1 &
  echo $! > "$RUN/vinput.pid"
  (cd "$APP" && setsid node node_modules/vite/bin/vite.js --port "$PORT" --strictPort > "$RUN/vite.log" 2>&1 &
   echo $! > "$RUN/vite.pid")
  for _ in $(seq 150); do curl -s -o /dev/null "http://localhost:$PORT/" && break; sleep 0.2; done
  echo "up: $SOCK, vite :$PORT"
  ;;
app)
  priv
  VAULT=${2:-/tmp/grove-s1208-$R-vault}
  case "$VAULT" in /tmp/grove-s1208-"$R"-*) ;; *) echo "vault must be under /tmp/grove-s1208-$R-"; exit 1;; esac
  [ -f "$RUN/app.pid" ] && kill "$(cat "$RUN/app.pid")" 2>/dev/null && sleep 1 || true
  [ -f "$HOME2/config/com.benaghca.grove/config.json" ] || printf '{"vault":"%s"}' "$VAULT" > "$HOME2/config/com.benaghca.grove/config.json"
  [ -n "${2:-}" ] && printf '{"vault":"%s"}' "$VAULT" > "$HOME2/config/com.benaghca.grove/config.json"
  # HOME too (S1208 SP): the print dialog's ~/<note>.pdf and any other ~ write stay in scratch.
  HOME=$HOME2 XDG_CONFIG_HOME=$HOME2/config XDG_DATA_HOME=$HOME2/data XDG_CACHE_HOME=$HOME2/cache \
    setsid "$BIN" >> "$RUN/app.log" 2>&1 &
  echo $! > "$RUN/app.pid"
  echo "app pid $(cat "$RUN/app.pid")"
  ;;
quit)
  priv
  SWAYSOCK=$SWAYSOCK_PATH swaymsg kill >/dev/null
  for _ in $(seq 50); do kill -0 "$(cat "$RUN/app.pid")" 2>/dev/null || { echo "app exited"; exit 0; }; sleep 0.2; done
  echo "app still running"
  ;;
kill-app)
  kill "$(cat "$RUN/app.pid")" 2>/dev/null || true
  ;;
down)
  for p in app vinput vite sway; do [ -f "$RUN/$p.pid" ] && kill "$(cat "$RUN/$p.pid")" 2>/dev/null || true; done
  sleep 1; rm -f "$envf" "$RUN"/*.pid "$RUN/in.fifo"
  echo down
  ;;
*) sed -n 2,15p "$0"; exit 1;;
esac
