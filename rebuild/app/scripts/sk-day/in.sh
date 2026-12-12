#!/usr/bin/env bash
# S1208 SK: drive the private session (scripts/sk-day/session.sh up).
#
#   bash scripts/sk-day/in.sh 'key ctrl+o' 'type Ada' 'key Enter'   # waits until delivered
#   bash scripts/sk-day/in.sh shot NAME [x,y wxh]                    # grim into /tmp/grove-s1208-sk-shots/NAME.png
#
# Input lines are vinput.py commands (move, click, dbl, drag, scroll, type, key, delay, sleep).
set -euo pipefail
RUN=/tmp/grove-s1208-sk-run SHOTS=/tmp/grove-s1208-sk-shots
unset DISPLAY WAYLAND_SOCKET
export XDG_RUNTIME_DIR=$RUN
# shellcheck disable=SC1090
. "$RUN/env"
export WAYLAND_DISPLAY=$SOCK
case "$WAYLAND_DISPLAY" in /tmp/grove-s1208-sk-run/wayland-*) ;; *) echo "not the private socket"; exit 1;; esac
if [ "${1:-}" = shot ]; then
  mkdir -p "$SHOTS"
  if [ -n "${3:-}" ]; then grim -g "$3" "$SHOTS/$2.png"; else grim "$SHOTS/$2.png"; fi
  echo "$SHOTS/$2.png"; exit 0
fi
m=$RUN/mark.$$
rm -f "$m"
{ for l in "$@"; do printf '%s\n' "$l"; done; printf 'mark %s\n' "$m"; } > "$RUN/in.fifo"
for _ in $(seq 600); do [ -e "$m" ] && { rm -f "$m"; exit 0; }; sleep 0.05; done
echo "input not delivered in 30 s"; exit 1
