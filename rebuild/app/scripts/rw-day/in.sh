#!/usr/bin/env bash
# S1208 RW: drive the private session (scripts/rw-day/session.sh up).
#
#   bash scripts/rw-day/in.sh 'key ctrl+o' 'type Ada' 'key Enter'   # waits until delivered
#   bash scripts/rw-day/in.sh shot NAME [x,y wxh]                    # grim into /tmp/grove-s1208-$ROUND-shots/NAME.png
#
# Input lines are vinput.py commands (move, click, dbl, drag, scroll, type, key, delay, sleep).
set -euo pipefail
R=${ROUND:-rw}
# Only lowercase letters and digits (as sb-day-vault.mjs checks): a slash or ".." must never move
# a path below out of /tmp/grove-s1208-<round>-* (S1208 SP review r1).
[[ $R =~ ^[a-z0-9]+$ ]] || { echo "ROUND must be lowercase letters and digits, got: $R" >&2; exit 2; }
RUN=/tmp/grove-s1208-$R-run SHOTS=/tmp/grove-s1208-$R-shots
unset DISPLAY WAYLAND_SOCKET
export XDG_RUNTIME_DIR=$RUN
# shellcheck disable=SC1090
. "$RUN/env"
export WAYLAND_DISPLAY=$SOCK
case "$WAYLAND_DISPLAY" in "$RUN"/wayland-*) ;; *) echo "not the private socket"; exit 1;; esac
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
