#!/usr/bin/env bash
# S1208 SS (from SK): a long-lived private session for walking a day in the real app.
#
#   bash scripts/ss-day/session.sh up            # private headless sway, Vite on $PORT, input driver
#   bash scripts/ss-day/session.sh app [VAULT]   # (re)start the app on VAULT (default /tmp/grove-s1208-ss-vault)
#   bash scripts/ss-day/session.sh quit          # close the app's window the way a person does (sway kill)
#   bash scripts/ss-day/session.sh kill-app      # stop the app process (no close flow)
#   bash scripts/ss-day/session.sh down          # stop everything
#
# Everything lives under /tmp/grove-s1208-ss-run (XDG_RUNTIME_DIR, mode 700) and
# /tmp/grove-s1208-ss-home (the app's config, data and cache). The app, grim and
# the input driver only ever see WAYLAND_DISPLAY=<that dir>/wayland-N, GDK_BACKEND=wayland,
# DISPLAY unset. Drive it with scripts/ss-day/in.sh.
set -euo pipefail
APP=$(cd "$(dirname "$0")/../.." && pwd)
RUN=/tmp/grove-s1208-ss-run HOME2=/tmp/grove-s1208-ss-home
PORT=1420
BIN=${BIN:-/mnt/build/cargo/grove-s1208-ss/debug/grove}
W=1600 H=1000
envf=$RUN/env

priv() {
  unset DISPLAY WAYLAND_SOCKET SWAYSOCK HYPRLAND_INSTANCE_SIGNATURE I3SOCK
  export XDG_RUNTIME_DIR=$RUN GDK_BACKEND=wayland
  # shellcheck disable=SC1090
  . "$envf"
  export WAYLAND_DISPLAY=$SOCK
  case "$WAYLAND_DISPLAY" in /tmp/grove-s1208-ss-run/wayland-*) ;; *) echo "not the private socket: $WAYLAND_DISPLAY"; exit 1;; esac
}

# This worktree's probe server, by pid: its command line and its working directory.
vites() { for p in $(pgrep -f -- "--config scripts/ss-day/probe.config.mjs --port $PORT" || true); do [ "$(readlink "/proc/$p/cwd")" = "$APP" ] && echo "$p"; done; return 0; }

# Nothing started here keeps the build gate's lock (fd 9 of heavy): a server left running after
# its run would hold every queued job (S1208 SK review r5).
exec 9>&-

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
  (cd "$APP" && setsid node node_modules/vite/bin/vite.js --config scripts/ss-day/probe.config.mjs --port "$PORT" --strictPort > "$RUN/vite.log" 2>&1 &
   echo $! > "$RUN/vite.pid")
  for _ in $(seq 150); do curl -s -o /dev/null "http://localhost:$PORT/" && break; sleep 0.2; done
  # setsid may fork, so $! can be a pid that already exited: keep the server's own pid.
  vp=$(vites | head -1); [ -n "$vp" ] && echo "$vp" > "$RUN/vite.pid"
  echo "up: $SOCK, vite :$PORT"
  ;;
app)
  priv
  # The vault the app opens is the real path, checked here every time: a directory of mine
  # directly in /tmp named grove-s1208-ss-*, reached through no symlink or "..".
  VAULT=$(realpath -e -- "${2:-/tmp/grove-s1208-ss-vault}" 2>/dev/null) || { echo "no such vault"; exit 1; }
  [[ "$VAULT" =~ ^/tmp/grove-s1208-ss-[A-Za-z0-9._-]+$ && -d "$VAULT" && -O "$VAULT" && ! -L "$VAULT" ]] || { echo "vault must be a directory of mine at /tmp/grove-s1208-ss-*"; exit 1; }
  [ -f "$RUN/app.pid" ] && kill "$(cat "$RUN/app.pid")" 2>/dev/null && sleep 1 || true
  # Written each launch, so a saved choice from an earlier run is never reused unchecked.
  printf '{"vault":"%s"}' "$VAULT" > "$HOME2/config/com.benaghca.grove/config.json"
  XDG_CONFIG_HOME=$HOME2/config XDG_DATA_HOME=$HOME2/data XDG_CACHE_HOME=$HOME2/cache \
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
  for p in $(vites); do kill "$p" 2>/dev/null || true; done
  sleep 1; rm -f "$envf" "$RUN"/*.pid "$RUN/in.fifo"
  echo down
  ;;
*) sed -n 2,15p "$0"; exit 1;;
esac
