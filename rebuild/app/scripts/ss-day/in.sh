#!/usr/bin/env bash
# S1208 SS (from SK): drive the private session (scripts/ss-day/session.sh up).
#
#   bash scripts/ss-day/in.sh 'key ctrl+o' 'type Ada' 'key Enter'   # waits until delivered
#   bash scripts/ss-day/in.sh shot NAME [x,y wxh]                    # grim into /tmp/grove-s1208-ss-shots/NAME.png
#
# Input lines are vinput.py commands (move, click, dbl, drag, scroll, type, key, delay, sleep).
set -euo pipefail
RUN=/tmp/grove-s1208-ss-run SHOTS=/tmp/grove-s1208-ss-shots
unset DISPLAY WAYLAND_SOCKET
export XDG_RUNTIME_DIR=$RUN
# shellcheck disable=SC1090
. "$RUN/env"
export WAYLAND_DISPLAY=$SOCK
case "$WAYLAND_DISPLAY" in /tmp/grove-s1208-ss-run/wayland-*) ;; *) echo "not the private socket"; exit 1;; esac
if [ "${1:-}" = shot ]; then
  mkdir -p "$SHOTS"
  if [ -n "${3:-}" ]; then grim -g "$3" "$SHOTS/$2.png"; else grim "$SHOTS/$2.png"; fi
  echo "$SHOTS/$2.png"; exit 0
fi
# A pointer command names an on-screen position. One without (a lookup that found nothing) used
# to reach the input driver, which crashed on it and left the caller waiting (review r3).
for l in "$@"; do
  read -r -a w <<< "$l"
  case "${w[0]:-}" in
    move|click|dbl)
      if ! [[ "${w[1]:-}" =~ ^[0-9]+$ && "${w[2]:-}" =~ ^[0-9]+$ ]] || [ "${w[1]}" -ge 1600 ] || [ "${w[2]}" -ge 1000 ]; then
        echo "refused: '$l' needs an on-screen x y (1600x1000)"; exit 2
      fi;;
    drag)
      for v in "${w[1]:-}" "${w[2]:-}" "${w[3]:-}" "${w[4]:-}"; do [[ "$v" =~ ^[0-9]+$ ]] || { echo "refused: '$l' needs x1 y1 x2 y2"; exit 2; }; done;;
  esac
done
m=$RUN/mark.$$
rm -f "$m"
{ for l in "$@"; do printf '%s\n' "$l"; done; printf 'mark %s\n' "$m"; } > "$RUN/in.fifo"
for _ in $(seq 600); do [ -e "$m" ] && { rm -f "$m"; exit 0; }; sleep 0.05; done
echo "input not delivered in 30 s"; exit 1
