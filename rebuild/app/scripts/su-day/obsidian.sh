#!/usr/bin/env bash
# S1208 SU: Obsidian, for side-by-side behaviour checks, in the private session (session.sh up) only.
#
#   bash scripts/su-day/obsidian.sh start VAULT   # VAULT: a directory of mine at /tmp/grove-s1208-su-*
#   bash scripts/su-day/obsidian.sh stop
#
# Offline (its own network namespace: unshare -rn) with a scratch HOME and config, so the owner's
# ~/.config/obsidian and vaults are never read or written. Only behaviour is observed: nothing of
# Obsidian's code, CSS or assets is opened or copied.
set -euo pipefail
RUN=/tmp/grove-s1208-su-run OHOME=/tmp/grove-s1208-su-obshome
unset DISPLAY WAYLAND_SOCKET SWAYSOCK HYPRLAND_INSTANCE_SIGNATURE I3SOCK
exec 9>&-
case "${1:-}" in
start)
  VAULT=$(realpath -e -- "${2:-}" 2>/dev/null) || { echo "no such vault"; exit 1; }
  [[ "$VAULT" =~ ^/tmp/grove-s1208-su-[A-Za-z0-9._-]+$ && -d "$VAULT" && -O "$VAULT" && ! -L "$VAULT" ]] || { echo "vault must be a directory of mine at /tmp/grove-s1208-su-*"; exit 1; }
  # shellcheck disable=SC1090
  . "$RUN/env"
  case "$SOCK" in /tmp/grove-s1208-su-run/wayland-*) ;; *) echo "not the private socket"; exit 1;; esac
  mkdir -p "$OHOME/.config/obsidian"
  printf '{"vaults":{"5u5u5u5u5u5u5u5u":{"path":"%s","ts":1765000000000,"open":true}}}' "$VAULT" > "$OHOME/.config/obsidian/obsidian.json"
  HOME=$OHOME XDG_CONFIG_HOME=$OHOME/.config XDG_RUNTIME_DIR=$RUN WAYLAND_DISPLAY=$SOCK GDK_BACKEND=wayland \
    setsid unshare -rn electron43 /usr/lib/obsidian/app.asar --ozone-platform=wayland --no-sandbox > "$RUN/obsidian.log" 2>&1 &
  echo $! > "$RUN/obsidian.pid"; echo "obsidian pid $(cat "$RUN/obsidian.pid")"
  ;;
stop)
  [ -f "$RUN/obsidian.pid" ] && pkill -P "$(cat "$RUN/obsidian.pid")" 2>/dev/null; [ -f "$RUN/obsidian.pid" ] && kill "$(cat "$RUN/obsidian.pid")" 2>/dev/null || true
  rm -f "$RUN/obsidian.pid"; echo stopped
  ;;
*) sed -n 2,9p "$0"; exit 1;;
esac
