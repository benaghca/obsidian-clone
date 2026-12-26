#!/usr/bin/env bash
# Round RY in the real Grove (WebKitGTK): typing into a date property for real. A click on the field
# (a virtual pointer added to the private session by real-app-pointer.c, built here), Escape for the
# calendar that opens, digits typed with wtype, then a click away; the note is read back from disk.
# Inside a private headless sway with its own XDG_RUNTIME_DIR and socket, DISPLAY unset, its own
# config dirs and a scratch vault in a new private directory (mode 700) under /tmp/grove-s1208-ry-app.*.
#
#   cd src-tauri && CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-ry cargo build --release --offline
#   BIN=/mnt/build/cargo/grove-s1208-ry/release/grove bash scripts/real-app-date.sh
# (With another dev server on 1420, build with TAURI_CONFIG='{"build":{"devUrl":"http://localhost:1427"}}' and set PORT=1427.)
#
# The last cases run the app again in an en_GB locale (24-hour), compiled with localedef into the run's
# private directory and given by LOCPATH; nothing outside it changes.
#
# LOCATE=1 only opens the first note and takes a screenshot. Exits 1 if a check fails (each prints FAIL).
set -euo pipefail
APP=$(cd "$(dirname "$0")/.." && pwd)
BIN=${BIN:?set BIN to a release build without custom-protocol (it loads the dev server)}
PORT=${PORT:-1420}
OUT=$(mktemp -d /tmp/grove-s1208-ry-app.XXXXXX)
chmod 700 "$OUT"
RUN=$OUT/run XDG=$OUT/xdg VAULT=$OUT/vault
echo "output in $OUT"
command -v sway wtype grim wayland-scanner gcc >/dev/null || { echo "needs sway, wtype, grim, wayland-scanner and gcc"; exit 1; }
VP_XML=${VP_XML:-$(ls "${CARGO_HOME:-$HOME/.cargo}"/registry/src/*/wayland-protocols-wlr-*/wlr-protocols/unstable/wlr-virtual-pointer-unstable-v1.xml /mnt/build/cargo-home/registry/src/*/wayland-protocols-wlr-*/wlr-protocols/unstable/wlr-virtual-pointer-unstable-v1.xml 2>/dev/null | head -1 || true)}
[ -f "$VP_XML" ] || { echo "wlr-virtual-pointer-unstable-v1.xml not found (set VP_XML)"; exit 1; }
mkdir -p "$OUT/pointer"
wayland-scanner client-header "$VP_XML" "$OUT/pointer/wlr-virtual-pointer-unstable-v1-client-protocol.h"
wayland-scanner private-code "$VP_XML" "$OUT/pointer/protocol.c"
gcc -O2 -I"$OUT/pointer" -o "$OUT/pointer/vpointer" "$APP/scripts/real-app-pointer.c" "$OUT/pointer/protocol.c" $(pkg-config --cflags --libs wayland-client)
if curl -s -o /dev/null "http://localhost:$PORT/"; then echo "port $PORT is in use"; exit 1; fi
mkdir -m 700 "$RUN" "$XDG"; mkdir -p "$XDG/config/com.benaghca.grove" "$XDG/data" "$XDG/cache" "$VAULT/.obsidian"
# One note per case, each with the date property first, so the field sits at the same place.
note() { printf -- '---\n%s\n---\nBody line.\n' "$2" > "$VAULT/$1.md"; }
note "Typed" "due: 2026-12-02"
note "Empty" "due:"
note "Day" "due: 2026-12-02"
note "Arrows" "due: 2026-12-02"
note "Enter" "due: 2026-12-02"
note "Cleared" "due: 2026-12-02"
note "Timed" "when: 2026-12-02T08:15"
note "Picked" "due: 2026-12-02"
note "Pasted" "due: 2026-12-02"
note "Refilled" "due: 2026-12-02"
note "Leap" "due:"
note "Slashes" "due:"
note "Colon" "when:"
note "Unfinished" "due:"
note "April" "due: 2026-04-02"
note "Tabbed" "due: 2026-12-02"
note "Overday" "due:"
note "Overmonth" "due:"
note "Shortyear" "due:"
note "Minutes" "when:"
note "Rolled" "due: 2026-12-02"
note "Chosen" "due: 2026-12-02"
note "Thirteen" "due: 2026-12-02"
note "Thirtynine" "due: 2026-12-02"
note "Seconds" "when: 2026-12-02T08:15:37"
note "Sixtynine" "when:"
note "Samepick" "due: 2026-12-02"
note "Badpick" "due: 2026-12-02"
note "Bare" "due: 2026-12-02"
note "Minuteonly" "when: 2026-12-02T08:15:37"
note "Native69" "when: 2026-12-02T08:15:37"
note "AmPm" "when: 2026-12-02T08:15:37"
note "AmPmBad" "when: 2026-12-02T08:15:37"
note "Gb69" "when: 2026-12-02T08:15:37"
note "Calkeys" "due: 2026-12-02"
note "Caldraft" "due: 2026-12-02"
note "Gb45" "when: 2026-12-02T08:15:37"
note "Gbclick" "when: 2026-12-02T08:15:37"
note "Handoff" "due: 2026-12-02"
note "AmPmShift" "when: 2026-12-02T08:15:37"
note "SwitchA" "due: 2026-12-02"
note "SwitchB" "due: 2026-10-01"
note "SwitchC" "due: 2026-12-02"
note "Paged" "due: 2026-12-02"
note "SplitA" "due: 2026-12-02"
note "SplitB" "due: 2026-10-01"
note "Recleared" "when: 2026-12-02T08:15:37"
note "Twocleared" "when: 2026-12-02T08:15:37"
note "Twobad" "when: 2026-12-02T08:15:37"
note "Navcleared" "when: 2026-12-02T08:15:37"
note "Twobad13" "when: 2026-12-02T08:13:37"
note "Twofixed" "when: 2026-12-02T08:15:37"
note "Twostep" "when: 2026-12-02T08:15:37"
note "Dayminute" "when: 2026-12-02T08:01:37"
note "Dayrepair" "when: 2026-12-02T08:01:37"
note "Twoclick" "when: 2026-12-02T08:15:37"
note "Twobadpage" "when: 2026-12-02T08:13:37"
note "Dayclick" "when: 2026-12-02T08:01:37"
note "Twoclick4" "when: 2026-12-02T08:15:37"
note "Ignored" "when: 2026-12-02T08:15:37"
note "Refixed" "when: 2026-12-02T08:15:37"
note "Rerouted" "when: 2026-12-02T08:15:37"
note "Tabin" "when: 2026-02-10T08:15:37"
note "Closed" "due: 2026-12-02"
note "Closedbad" "due: 2026-12-02"
note "Spread" "when: 2026-12-02T08:15:37"
note "Earlyyear" "when: 0001-12-02T08:15:37"
note "Gbdayclick" "when: 2026-12-02T08:01:37"
note "Hundred" "when: 2026-12-02T08:15:37"
note "Earlyday" "when: 0001-12-02T08:01:37"
note "Dayedge" "when: 2026-12-02T08:01:37"
note "Zoomday" "when: 2026-12-02T08:01:37"
note "Zoomminute" "when: 2026-12-02T08:01:37"
note "Zoomoutday" "when: 2026-12-02T08:01:37"
note "Zoomoutminute" "when: 2026-12-02T08:01:37"
printf '{"types":{"due":"date","when":"datetime"}}\n' > "$VAULT/.obsidian/types.json"
printf '{"vault":"%s"}' "$VAULT" > "$XDG/config/com.benaghca.grove/config.json"
# Alt+F4 closes the focused window, as a desktop's binding does (review r22's keyboard close).
printf 'output HEADLESS-1 resolution 1280x800\ndefault_border none\nbindsym Mod1+F4 kill\n' > "$RUN/sway.conf"
SWAY="" VITE="" GROVE="" POINTER="" COPY=""
cleanup() { exec 9>&- 2>/dev/null || true; for pid in $COPY $GROVE $POINTER $VITE $SWAY; do kill "$pid" 2>/dev/null || true; done; wait 2>/dev/null || true; }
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
mkfifo "$RUN/pointer.fifo"
"$OUT/pointer/vpointer" 1280 800 < "$RUN/pointer.fifo" > "$OUT/pointer.log" 2>&1 &
POINTER=$!
exec 9> "$RUN/pointer.fifo"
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
pointer() { echo "$*" >&9; sleep 0.05; }
tap() { pointer move "$1" "$2"; sleep 0.3; pointer down; sleep 0.08; pointer up; }
FAILED=0
pass() { echo "PASS $1"; }
fail() { echo "FAIL $1"; FAILED=1; }
# The value saved, or <missing> when the note has no such line (an empty value is a line with nothing after it).
saved() { grep -q "^$2:" "$VAULT/$1.md" && sed -n "s/^$2: *//p" "$VAULT/$1.md" || echo "<missing>"; }
open() { ctrl o; sleep 1; wt -d 110 "$1"; sleep 1; wt -k Return; sleep 2.5; }
sleep "${BOOT:-25}"
shot boot
open Typed
pointer move 1000 700; sleep 0.5
shot typed-open
if [ -n "${LOCATE:-}" ]; then echo "located; stopping"; exit 0; fi
# The field's parts (MM/DD/YYYY here) on the first property row, and a place in the body to click away to.
MONTH="636 212" DAY="658 212" YEAR="690 212" HOUR="723 212" MINUTE="745 212" AMPM="790 212" ICON="615 212" AWAY="900 500"
# One case: open the note, click a part, Escape for the calendar, then the keys (one wtype keyboard,
# kept connected while the shot is taken), then a click away; the saved value is read from disk.
case_() {
  local name=$1 at=$2 keys=$3 key=${4:-due}
  [ "$name" = Typed ] || open "$name"
  tap $at; sleep 1.2
  shot "$name-clicked"
  wt -k Escape; sleep 0.6
  wt $keys -s 1500 -k Shift_L & local typing=$!
  sleep "$(( ${#keys} / 8 + 2 ))"
  shot "$name-typed"
  wait $typing
  tap $AWAY; sleep 1.2
  shot "$name-away"
  echo "$name saved: $key: $(saved "$name" "$key")"
}
# The note read in the middle of a case: name, when, the value expected, the key.
mid() { local got; got=$(saved "$1" "${4:-due}"); [ "$got" = "$3" ] && pass "$1 $2: $got" || fail "$1 $2: expected $3, saved '$got'"; }
check() { [ "$(saved "$1" "${3:-due}")" = "$2" ] && pass "$1: $2" || fail "$1: expected $2, saved '$(saved "$1" "${3:-due}")'"; }
# A case whose note is read while the field is still being typed in (the keyboard still connected).
during() {
  local name=$1 at=$2 keys=$3 key=$4 want=$5
  open "$name"
  tap $at; sleep 1.2
  wt -k Escape; sleep 0.6
  wt $keys -s 6000 -k Shift_L & local typing=$!
  sleep 3.5
  shot "$name-typed"
  local got; got=$(saved "$name" "$key")
  [ "$got" = "$want" ] && pass "$name before leaving: $want" || fail "$name before leaving: expected $want, saved '$got'"
  wait $typing
  tap $AWAY; sleep 1.2
  shot "$name-away"
}
case_ Typed "$MONTH" "-d 120 11032026"; check Typed 2026-11-03
if [ -n "${ONLY_FIRST:-}" ]; then echo "first case only; stopping"; exit $FAILED; fi
case_ Empty "$MONTH" "-d 120 11032026"; check Empty 2026-11-03
case_ Day "$DAY" "-d 120 15"; check Day 2026-12-15
case_ Arrows "$MONTH" "-k Right -k Right -d 120 2027 -k Left -k Up"; check Arrows 2027-12-03
case_ Enter "$MONTH" "-d 120 11 -k Return"; check Enter 2026-11-02
# A part cleared and left is a half date, which the field doesn't hold: nothing is written (as before).
case_ Cleared "$MONTH" "-k BackSpace"; check Cleared 2026-12-02
case_ Refilled "$MONTH" "-k BackSpace -d 120 4"; check Refilled 2026-04-02
case_ Timed "$MONTH" "-d 120 110320260945 -d 120 00p" when; check Timed 2026-11-03T21:45 when
# Review r1: a leap day from an empty field in a non-leap year (2026), slashes and a colon right after a
# part that moved on by itself, one digit then Enter, a digit its part already shows, Tab past the end.
case_ Leap "$MONTH" "-d 120 02292028"; check Leap 2028-02-29
case_ Slashes "$MONTH" "-d 120 11/03/2026"; check Slashes 2026-11-03
case_ Colon "$MONTH" "-d 120 11/03/2026 -k space -d 120 09:45:00p" when; check Colon 2026-11-03T21:45 when
case_ Unfinished "$MONTH" "-d 120 0 -k Return"; check Unfinished ""
case_ April "$MONTH" "-d 120 415"; check April 2026-04-15
case_ Tabbed "$MONTH" "-d 120 11032027 -k Tab"; check Tabbed 2027-11-03
# Review r2: a part typed past its range, a two-digit year, a datetime without seconds, and an unfinished
# draft over a date: left, it keeps the saved date; a calendar choice made during it wins.
case_ Overday "$MONTH" "-d 120 12/39/2026 -k Return"; check Overday ""
case_ Overmonth "$MONTH" "-d 120 13/03/2026 -k Return"; check Overmonth ""
case_ Shortyear "$MONTH" "-d 120 11/03/20"; check Shortyear ""
case_ Minutes "$MONTH" "-d 120 11/03/2026 -k space -d 120 09:45p" when; check Minutes 2026-11-03T21:45 when
case_ Rolled "$MONTH" "-d 120 1103 -k Left -k BackSpace"; check Rolled 2026-12-02
# The keyboard stays connected until the date is chosen: WebKitGTK blurs the field when the window
# loses keyboard focus, which would end the draft first. The calendar opens on the draft's month
# (November, shown over the 2nd), so the click lands on the 10th.
open Chosen
tap $MONTH; sleep 1.2
wt -k Escape; sleep 0.6
wt -d 120 1103 -k Left -k BackSpace -s 7000 -k Shift_L & typing=$!
sleep 2.5
shot Chosen-typed
tap $ICON; sleep 1.5
shot Chosen-calendar
tap 627 339; sleep 1
shot Chosen-chosen
wait $typing
tap $AWAY; sleep 1.2
shot Chosen-away
check Chosen 2026-11-10
# Review r3: a part typed wrong over a date leaves the date saved before; cleared seconds are none;
# seconds typed as 69 are refused and a click goes back to them; a calendar choice after a part typed
# wrong is written, and a click on the day a draft shows sends nothing (GTK). Keyboards stay connected
# where a draft must stay live.
case_ Thirteen "$MONTH" "-d 120 13"; check Thirteen 2026-12-02
case_ Thirtynine "$DAY" "-d 120 39"; check Thirtynine 2026-12-02
case_ Seconds "$MONTH" "-d 120 110320260945 -k BackSpace -d 120 p" when; check Seconds 2026-11-03T21:45 when
open Sixtynine
tap $MONTH; sleep 1.2
wt -k Escape; sleep 0.6
wt -d 120 11/03/2026 -k space -d 120 09:45:69p -s 4000 -k Escape -s 600 -d 120 30 -s 1500 -k Shift_L & typing=$!
sleep 4
shot Sixtynine-typed
tap $MONTH
wait $typing
shot Sixtynine-fixed
tap $AWAY; sleep 1.2
check Sixtynine 2026-11-03T21:45:30 when
pick_() {
  local name=$1 keys=$2 x=$3 y=$4
  open "$name"
  tap $MONTH; sleep 1.2
  wt -k Escape; sleep 0.6
  wt $keys -s 7000 -k Shift_L & typing=$!
  sleep 2.5
  shot "$name-typed"
  tap $ICON; sleep 1.5
  shot "$name-calendar"
  tap "$x" "$y"; sleep 1
  shot "$name-chosen"
  wait $typing
  tap $AWAY; sleep 1.2
}
# The draft shows November 2; the calendar opens on it, and the 2nd is clicked. GTK's calendar sends
# nothing for the day it already has selected (it stays open, Samepick-chosen.png): nothing is chosen,
# the draft is left unfinished, and the date saved before stays.
pick_ Samepick "-d 120 1103 -k Left -k BackSpace" 595 320; check Samepick 2026-12-02
# 13 typed in the month (WebKitGTK shows 12), then the 15th of December clicked.
pick_ Badpick "-d 120 13" 627 339; check Badpick 2026-12-15
# Review r4: Backspace on a part of a date, left blank, then Enter keeps the date (Cleared above leaves
# with a click); minutes typed alone keep the seconds; with the field on its seconds (five Rights),
# 69 typed is refused: the 6 is the field's own, the 9 goes to Grove.
case_ Bare "$MONTH" "-k BackSpace -k Return"; check Bare 2026-12-02
case_ Minuteonly "$MONTH" "-d 120 1202 -k Right -k Right -d 120 45" when; check Minuteonly 2026-12-02T08:45:37 when
case_ Native69 "$MONTH" "-k Right -k Right -k Right -k Right -k Right -d 120 69" when; check Native69 2026-12-02T08:15:37 when
# Review r5: p typed on AM/PM (six Rights from the month) is typing: nothing is written before leaving,
# then 20:15:37; after 13 in the month, leaving keeps the date.
during AmPm "$MONTH" "-k Right -k Right -k Right -k Right -k Right -k Right -d 120 p" when 2026-12-02T08:15:37
check AmPm 2026-12-02T20:15:37 when
during AmPmBad "$MONTH" "-d 120 13 -k Right -k Right -k Right -k Right -k Right -k Right -d 120 p" when 2026-12-02T08:15:37
check AmPmBad 2026-12-02T08:15:37 when
# Review r7: p down, Shift down, p let go (its keyup reads "P", the same key), Shift let go: typing,
# written on leaving.
during AmPmShift "$MONTH" "-k Right -k Right -k Right -k Right -k Right -k Right -d 120 -P p -P Shift_L -p p -p Shift_L" when 2026-12-02T08:15:37
check AmPmShift 2026-12-02T20:15:37 when
# Review r10: AM/PM cleared with Backspace (the field has no value then), then p: whole again, written
# on leaving.
during Recleared "$MONTH" "-k Right -k Right -k Right -k Right -k Right -k Right -k BackSpace -d 120 p" when 2026-12-02T08:15:37
check Recleared 2026-12-02T20:15:37 when
# Review r11, r12: after the click on the month, Backspace, Right, Backspace (the month and the day blank, no
# value), Left, 1, Right, 05. The click hides which part the field is on, so the digits are looked for in
# the value once the field has one. WebKitGTK shows a value again at the 0 (01/01: 1 and 0 could be either
# part, both wrong for now); at the 5, 1 can only be the month and 05 the day. Nothing is written before
# leaving, then January 5. With 13 in the month instead (shown as 12), 13 is nowhere in the value: greyed,
# and leaving goes back.
during Twocleared "$MONTH" "-k BackSpace -k Right -k BackSpace -k Left -d 120 1 -k Right -d 120 05" when 2026-12-02T08:15:37
check Twocleared 2026-01-05T08:15:37 when
during Twobad "$MONTH" "-k BackSpace -k Right -k BackSpace -k Left -d 120 13 -k Right -d 120 05" when 2026-12-02T08:15:37
check Twobad 2026-12-02T08:15:37 when
# Review r12: 11 in the month (full), Right, Backspace on the day (no value), 05. After a full part the
# field's part isn't known (Chromium moves on by itself, WebKitGTK doesn't), and 05 is found as the day.
during Navcleared "$MONTH" "-d 120 11 -k Right -k BackSpace -d 120 05" when 2026-12-02T08:15:37
check Navcleared 2026-11-05T08:15:37 when
# Review r13: Twobad with the minutes at 13. The keys can't have gone in the minutes (the day changed, the
# seconds didn't), so 13 is the month's, shown as 12: greyed, and the note is never written (its file's
# time is the same after leaving).
stamp() { date -r "$VAULT/$1.md" +%s%N; }
before13=$(stamp Twobad13)
during Twobad13 "$MONTH" "-k BackSpace -k Right -k BackSpace -k Left -d 120 13 -k Right -d 120 05" when 2026-12-02T08:13:37
check Twobad13 2026-12-02T08:13:37 when
[ "$(stamp Twobad13)" = "$before13" ] && pass "Twobad13: not written" || fail "Twobad13: the note was written"
# Review r13: 1 in the month, Backspace, 2 (the day still blank), Right, 05: the 1 was taken back. February 5.
during Twofixed "$MONTH" "-k BackSpace -k Right -k BackSpace -k Left -d 120 1 -k BackSpace -d 120 2 -k Right -d 120 05" when 2026-12-02T08:15:37
check Twofixed 2026-02-05T08:15:37 when
# Review r13: 1 in the month, Right, Up in the blank day (the field picks its day): a step sets its part.
during Twostep "$MONTH" "-k BackSpace -k Right -k BackSpace -k Left -d 120 1 -k Right -k Up" when 2026-12-02T08:15:37
check Twostep 2026-01-01T08:15:37 when
# Review r14: on 08:01, the day cleared and a lone 0 typed (shown 01: the day begun, wrong), then a click on
# the minutes (one keyboard throughout, so the field isn't left), Escape, Backspace, 1. The minutes come
# back as 01, as they were, and the day shows 01 either way: the 1 may have gone in the minutes, so the day
# stays wrong. Nothing written before or on leaving (the file's time is the same).
before_dm=$(stamp Dayminute)
open Dayminute
tap $DAY; sleep 1.2
wt -k Escape; sleep 0.6
wt -k BackSpace -d 120 0 -s 3000 -k Escape -s 600 -k BackSpace -d 120 1 -s 6000 -k Shift_L & typing=$!
sleep 1.5
shot Dayminute-begun
tap $MINUTE; sleep 3
shot Dayminute-typed
mid Dayminute "before leaving" 2026-12-02T08:01:37 when
wait $typing
tap $AWAY; sleep 1.2
shot Dayminute-away
check Dayminute 2026-12-02T08:01:37 when
[ "$(stamp Dayminute)" = "$before_dm" ] && pass "Dayminute: not written" || fail "Dayminute: the note was written"
# The same with no click: Backspace and 1 go in the day the field is still on. December 1.
during Dayrepair "$DAY" "-k BackSpace -d 120 0 -k BackSpace -d 120 1" when 2026-12-02T08:01:37
check Dayrepair 2026-12-01T08:01:37 when
# Review r14: Twocleared with a click on the day (still blank) in place of Right: the 1 typed in the month
# still counts. January 5.
open Twoclick
tap $MONTH; sleep 1.2
wt -k Escape; sleep 0.6
wt -k BackSpace -k Right -k BackSpace -k Left -d 120 1 -s 3000 -k Escape -s 600 -d 120 05 -s 6000 -k Shift_L & typing=$!
sleep 1.5
shot Twoclick-month
tap $DAY; sleep 3
shot Twoclick-typed
mid Twoclick "before leaving" 2026-12-02T08:15:37 when
wait $typing
tap $AWAY; sleep 1.2
shot Twoclick-away
check Twoclick 2026-01-05T08:15:37 when
# Review r15: Twobad13 with Page Up on the month after 13 (WebKitGTK ignores it): the month is still 13,
# shown as 12. Greyed, and the note is never written.
before_bp=$(stamp Twobadpage)
during Twobadpage "$MONTH" "-k BackSpace -k Right -k BackSpace -k Left -d 120 13 -k Page_Up -k Right -d 120 05" when 2026-12-02T08:13:37
check Twobadpage 2026-12-02T08:13:37 when
[ "$(stamp Twobadpage)" = "$before_bp" ] && pass "Twobadpage: not written" || fail "Twobadpage: the note was written"
# Review r15: Dayminute with the day clicked again in place of the minutes. The click is told by where it
# lands (on the day, measured in the field's font), so Backspace and 1 set the day: December 1.
open Dayclick
tap $DAY; sleep 1.2
wt -k Escape; sleep 0.6
wt -k BackSpace -d 120 0 -s 3000 -k Escape -s 600 -k BackSpace -d 120 1 -s 6000 -k Shift_L & typing=$!
sleep 1.5
shot Dayclick-begun
tap $DAY; sleep 3
shot Dayclick-typed
mid Dayclick "before leaving" 2026-12-02T08:01:37 when
wait $typing
tap $AWAY; sleep 1.2
shot Dayclick-away
check Dayclick 2026-12-01T08:01:37 when
# Review r15: Twoclick with four clicks on the blank day (Escape after each) before 05. January 5.
open Twoclick4
tap $MONTH; sleep 1.2
wt -k Escape; sleep 0.6
# One keyboard throughout: each of the four clicks (about 1.6s, 2.6s, 3.6s, 4.6s in) is followed by an Escape
# in the same key stream (2.5s, 3.5s, 4.5s, 5.5s), then 05.
wt -k BackSpace -k Right -k BackSpace -k Left -d 120 1 -s 2000 -k Escape -s 1000 -k Escape -s 1000 -k Escape -s 1000 -k Escape -s 600 -d 120 05 -s 6000 -k Shift_L & typing=$!
sleep 1.2
for i in 1 2 3 4; do tap $DAY; sleep 0.6; done
shot Twoclick4-clicked
sleep 3
shot Twoclick4-typed
mid Twoclick4 "before leaving" 2026-12-02T08:15:37 when
wait $typing
tap $AWAY; sleep 1.2
shot Twoclick4-away
check Twoclick4 2026-01-05T08:15:37 when
# Review r19: the month and day cleared, 2 in the month, a click on the day (still blank, so not placed),
# 0 there, Right five times to AM/PM and 1, which AM/PM ignores. The day was never given a day: nothing is
# written, before leaving or after.
open Ignored
tap $MONTH; sleep 1.2
wt -k Escape; sleep 0.6
wt -k BackSpace -k Right -k BackSpace -k Left -d 120 2 -s 3000 -k Escape -s 600 -d 120 0 -s 600 -k Right -k Right -k Right -k Right -k Right -s 300 -d 120 1 -s 6000 -k Shift_L & typing=$!
sleep 1.5
tap $DAY; sleep 5
shot Ignored-typed
mid Ignored "before leaving" 2026-12-02T08:15:37 when
wait $typing
tap $AWAY; sleep 1.2
shot Ignored-away
check Ignored 2026-12-02T08:15:37 when
# Review r20: Ignored, then a click within 2px of the day's left edge (WebKitGTK focuses the day there while
# the keyboard stays connected; Grove doesn't place it), Escape and 1 in the day, which changes nothing.
# The day is the one part showing 1: February 1, written on leaving, not before.
open Refixed
tap $MONTH; sleep 1.2
wt -k Escape; sleep 0.6
wt -k BackSpace -k Right -k BackSpace -k Left -d 120 2 -s 3000 -k Escape -s 600 -d 120 0 -s 600 -k Right -k Right -k Right -k Right -k Right -s 300 -d 120 1 -s 2500 -k Escape -s 600 -d 120 1 -s 6000 -k Shift_L & typing=$!
sleep 1.5
tap $DAY; sleep 3.6
mid Refixed "after the 1 on AM/PM" 2026-12-02T08:15:37 when
tap 651 212; sleep 3
shot Refixed-typed
mid Refixed "before leaving" 2026-12-02T08:15:37 when
wait $typing
tap $AWAY; sleep 1.2
shot Refixed-away
check Refixed 2026-02-01T08:15:37 when
# Review r21: Refixed with Right five times after the Escape: the field is on AM/PM, which ignores the 1, and
# Grove knows only that it may be on the seconds or AM/PM. The day stays wrong: nothing is written.
open Rerouted
tap $MONTH; sleep 1.2
wt -k Escape; sleep 0.6
wt -k BackSpace -k Right -k BackSpace -k Left -d 120 2 -s 3000 -k Escape -s 600 -d 120 0 -s 600 -k Right -k Right -k Right -k Right -k Right -s 300 -d 120 1 -s 2500 -k Escape -s 600 -k Right -k Right -k Right -k Right -k Right -s 300 -d 120 1 -s 6000 -k Shift_L & typing=$!
sleep 1.5
tap $DAY; sleep 3.6
mid Rerouted "after the 1 on AM/PM" 2026-12-02T08:15:37 when
tap 651 212; sleep 3.5
shot Rerouted-typed
mid Rerouted "before leaving" 2026-12-02T08:15:37 when
wait $typing
tap $AWAY; sleep 1.2
shot Rerouted-away
check Rerouted 2026-12-02T08:15:37 when
# Review r22: a click on the property's name, then Tab into a datetime showing February 10: the field is on
# the month (WebKitGTK's own Tab and Shift+Tab move between its parts, so the name, before the field, is
# where Tab comes from). 2032026: the 2 the month already shows is the month's, and Grove takes the rest
# from the day. February 3, written on leaving.
open Tabin
tap 505 212; sleep 1.2
wt -k Tab -d 120 2032026 -s 3000 -k Shift_L & typing=$!
sleep 2.5
shot Tabin-typed
mid Tabin "before leaving" 2026-02-10T08:15:37 when
wait $typing
tap $AWAY; sleep 1.2
shot Tabin-away
check Tabin 2026-02-03T08:15:37 when
# Review r16: the year cleared from a part not known (a click at the month's left edge, which Grove doesn't
# place; Right, Right), then a click and a digit in each of month, day, hour and minute while the year is
# blank (Escape after each click), then a click on the year and 2027. One keyboard: each tap is about a
# second before its Escape. 2027-01-02T03:04:37, written on leaving.
open Spread
tap 628 212; sleep 1.2
wt -k Escape; sleep 0.6
wt -k Right -k Right -k BackSpace -s 2000 -k Escape -d 120 1 -s 2000 -k Escape -d 120 2 -s 2000 -k Escape -d 120 3 -s 2000 -k Escape -d 120 4 -s 2000 -k Escape -d 120 2027 -s 6000 -k Shift_L & typing=$!
sleep 0.8
for at in "$MONTH" "$DAY" "$HOUR" "$MINUTE" "$YEAR"; do tap $at; sleep 1.8; done
shot Spread-typed
mid Spread "before leaving" 2026-12-02T08:15:37 when
wait $typing
tap $AWAY; sleep 1.2
shot Spread-away
check Spread 2027-01-02T03:04:37 when
# Review r16: a year before 1000. The field draws 0001 (Intl writes 1), so Grove measures nothing and the
# click on the hour isn't placed; 11 typed there is the hour's.
case_ Earlyyear "$HOUR" "-d 120 11" when; check Earlyyear 0001-12-02T11:15:37 when
# Review r17: past the replay's budget. The year cleared from a part not known (a click on the year, then
# one within 2px of its left edge, which Grove doesn't place; Backspace), then a hundred clicks on AM/PM,
# each with Escape and 0 (AM/PM takes no digit), then a click on the year and 2027. Not knowing every way
# isn't a sign the edit is wrong. Review r18: then Up thirty times in the year with nothing clicked, the
# field changing each time. Nothing written before leaving, then 2057-12-02T08:15:37.
open Hundred
tap $YEAR; sleep 1.2
wt -k Escape; sleep 0.6
# One keyboard for the whole edit (WebKitGTK focuses a part on a click at its edge only while the field
# keeps its keyboard), the clicks timed against its start: the edge click at 0.5s, Escape 1.5s, Backspace
# 1.8s; then every 2s from 4s on an Escape and 0.3s later a 0, each about a second after the click on AM/PM before it.
keys=(-k Escape -s 1500 -k Escape -s 300 -k BackSpace -s 2200)
for i in $(seq 100); do keys+=(-k Escape -s 300 0 -s 1700); done
keys+=(-s 1000 -k Escape -s 300 -d 120 2027 -s 1500)
for i in $(seq 30); do keys+=(-k Up -s 150); done
keys+=(-s 6000 -k Shift_L)
wt "${keys[@]}" & typing=$!
T0=$EPOCHREALTIME
at() { local d; d=$(awk -v t="$1" -v s="$T0" -v n="$EPOCHREALTIME" 'BEGIN { d = s + t - n; print (d > 0 ? d : 0) }'); sleep "$d"; }
at 0.5; tap 674 212
at 2.4; shot Hundred-cleared
for i in $(seq 100); do at "$(( 2 * i )).8"; tap $AMPM; if [ "$i" = 1 ]; then shot Hundred-clicked; fi; done
at 203.7; tap $YEAR
at 206.8; shot Hundred-typed
at 217; shot Hundred-stepped
mid Hundred "before leaving" 2026-12-02T08:15:37 when
wait $typing
tap $AWAY; sleep 1.2
shot Hundred-away
check Hundred 2057-12-02T08:15:37 when
# Review r17: Dayclick on a year before 1000. The field draws 0001 and Grove measures the year so, so the
# click back on the day is placed: December 1 of year 1, written on leaving.
open Earlyday
tap $DAY; sleep 1.2
wt -k Escape; sleep 0.6
wt -k BackSpace -d 120 0 -s 3000 -k Escape -s 600 -k BackSpace -d 120 1 -s 6000 -k Shift_L & typing=$!
sleep 1.5
tap $DAY; sleep 3
shot Earlyday-typed
mid Earlyday "before leaving" 0001-12-02T08:01:37 when
wait $typing
tap $AWAY; sleep 1.2
shot Earlyday-away
check Earlyday 0001-12-01T08:01:37 when
# Review r17: Dayclick with the click back on the day within 2px of its left edge, which Grove doesn't
# place. The 1 may be the day's or the minutes' (already 01), and one of those leaves the day as it was
# (begun with 0), so it stays wrong: nothing written, and leaving goes back to 2026-12-02T08:01:37.
open Dayedge
tap $DAY; sleep 1.2
wt -k Escape; sleep 0.6
wt -k BackSpace -d 120 0 -s 3000 -k Escape -s 600 -k BackSpace -d 120 1 -s 6000 -k Shift_L & typing=$!
sleep 1.5
tap 651 212; sleep 3
shot Dayedge-typed
mid Dayedge "before leaving" 2026-12-02T08:01:37 when
wait $typing
tap $AWAY; sleep 1.2
shot Dayedge-away
check Dayedge 2026-12-02T08:01:37 when
# Review r17: the app's zoom (Ctrl+= and Ctrl+-, Grove's zoom level; the webview zooms, so the field's parts
# are drawn and clicked alike). Dayclick and Dayminute at 120% and at 83%, the parts located from
# screenshots at that zoom: the click back on the day is the day's (December 1, written); on the minutes,
# the minutes' (the day begun with 0 stays wrong: nothing written).
zoomed() {
  local name=$1 again=$2 want=$3
  open "$name"
  tap $ZDAY; sleep 1.2
  wt -k Escape; sleep 0.6
  wt -k BackSpace -d 120 0 -s 3000 -k Escape -s 600 -k BackSpace -d 120 1 -s 6000 -k Shift_L & typing=$!
  sleep 1.5
  tap $again; sleep 3
  shot "$name-typed"
  mid "$name" "before leaving" 2026-12-02T08:01:37 when
  wait $typing
  tap $AWAY; sleep 1.2
  shot "$name-away"
  check "$name" "$want" when
}
zoom() { for i in $(seq "$2"); do wt -M ctrl -k "$1" -m ctrl; sleep 1.2; done; sleep 1.5; }
zoom equal 2
shot Zoom-120
ZDAY="687 254"; zoomed Zoomday "$ZDAY" 2026-12-01T08:01:37; zoomed Zoomminute "784 254" 2026-12-02T08:01:37
zoom minus 4
shot Zoom-83
ZDAY="655 177"; zoomed Zoomoutday "$ZDAY" 2026-12-01T08:01:37; zoomed Zoomoutminute "723 177" 2026-12-02T08:01:37
zoom equal 2
open Dayclick; shot Zoom-back
# The calendar driven by keys (each key its own wtype keyboard). While it is open the page gets no key
# events. Five Tabs, then Down and Right, change nothing; Space then works its previous-month button: the
# field gets input and change with no key (11/02, then 11/30), a choice, written at once. Return after it
# changes nothing more. Again after 13 typed in the month (keyboard kept connected): the choice is written
# over the part typed wrong.
calkeys_() {
  local name=$1 keys=$2 typing="" got k
  open "$name"
  if [ -n "$keys" ]; then
    tap $MONTH; sleep 1.2
    wt -k Escape; sleep 0.6
    wt $keys -s 20000 -k Shift_L & typing=$!
    sleep 2.5
  fi
  tap $ICON; sleep 1.5
  for k in Tab Tab Tab Tab Tab Down Right; do wt -k $k; sleep 0.8; done
  shot "$name-keys"
  got=$(saved "$name" due)
  [ "$got" = 2026-12-02 ] && pass "$name after Tabs, Down and Right: 2026-12-02" || fail "$name after Tabs, Down and Right: expected 2026-12-02, saved '$got'"
  wt -k space; sleep 0.8
  wt -k Return; sleep 1
  shot "$name-chosen"
  got=$(saved "$name" due)
  [ "$got" = 2026-11-30 ] && pass "$name before leaving: 2026-11-30" || fail "$name before leaving: expected 2026-11-30, saved '$got'"
  [ -z "$typing" ] || wait $typing
  tap $AWAY; sleep 1.2
  shot "$name-away"
}
calkeys_ Calkeys ""; check Calkeys 2026-11-30
calkeys_ Caldraft "-d 120 13"; check Caldraft 2026-11-30
# Ctrl+V of a date: the native field takes no paste; nothing changes.
printf '2026-11-03' > "$OUT/clip.txt"
wl-copy --foreground < "$OUT/clip.txt" & COPY=$!
sleep 0.3
case_ Pasted "$MONTH" "-M ctrl v -m ctrl"; check Pasted 2026-12-02
# The calendar: a click on the 15th.
open Picked
tap $ICON; sleep 1.5
shot Picked-calendar
tap 627 339; sleep 1
tap $AWAY; sleep 1.2
shot Picked-away
check Picked 2026-12-15
# Review r7: a whole draft (1103 over 12/02/2026); the pointer hovers over the year, then clicks it,
# which opens the calendar; Escape closes it and 2030 is typed into the year, the keyboard connected
# throughout. Nothing is saved until the field is left, which writes 2030-11-03.
open Handoff
tap $MONTH; sleep 1.2
wt -k Escape; sleep 0.6
wt -d 120 1103 -s 6000 -k Escape -s 600 -d 120 2030 -s 4000 -k Shift_L & typing=$!
sleep 2.5
pointer move $YEAR; sleep 1
shot Handoff-hover
mid Handoff "after hover" 2026-12-02
pointer down; sleep 0.08; pointer up; sleep 1
shot Handoff-clicked
mid Handoff "after the click" 2026-12-02
sleep 4.5
shot Handoff-typed
mid Handoff "with 2030 typed" 2026-12-02
wait $typing
tap $AWAY; sleep 1.2
shot Handoff-away
check Handoff 2030-11-03
# Review r8: Ctrl+Tab to another tab while the field still has focus, the keyboard connected: what was
# typed (15 in the day, typed by the field) is written to the note being left, and the note shown next
# is untouched. Then the same with a whole draft handed to the field by a hover and a click on the year
# (the calendar opens; Escape closes it). Before r8 the typed date was lost.
open SwitchB
ctrl t; sleep 1
open SwitchA
tap $DAY; sleep 1.2
wt -k Escape; sleep 0.6
wt -d 120 15 -s 3000 -M ctrl -k Tab -m ctrl -s 5000 -k Shift_L & typing=$!
sleep 2
shot SwitchA-typed
mid SwitchA "before the switch" 2026-12-02
sleep 3
shot SwitchA-switched
mid SwitchA "after Ctrl+Tab" 2026-12-15
mid SwitchB "shown after Ctrl+Tab" 2026-10-01
wait $typing; sleep 1
ctrl t; sleep 1
open SwitchC
tap $MONTH; sleep 1.2
wt -k Escape; sleep 0.6
wt -d 120 1103 -s 6000 -k Escape -s 2000 -M ctrl -k Tab -m ctrl -s 5000 -k Shift_L & typing=$!
sleep 2.5
pointer move $YEAR; sleep 1
shot SwitchC-hover
pointer down; sleep 0.08; pointer up; sleep 1
shot SwitchC-clicked
mid SwitchC "after the click" 2026-12-02
sleep 6
shot SwitchC-switched
mid SwitchC "after Ctrl+Tab" 2026-11-03
mid SwitchB "shown after Ctrl+Tab" 2026-10-01
wait $typing; sleep 1
check SwitchC 2026-11-03
check SwitchB 2026-10-01
# Page Up in a draft: WebKitGTK's field does nothing with it (no input event), so the draft keeps the
# keys: 2030 goes on into its year, written on leaving.
open Paged
tap $MONTH; sleep 1.2
wt -k Escape; sleep 0.6
wt -d 120 1103 -s 2500 -k Page_Up -s 2500 -d 120 2030 -s 3000 -k Shift_L & typing=$!
sleep 4.5
shot Paged-pageup
mid Paged "after Page Up" 2026-12-02
sleep 2.5
shot Paged-typed
mid Paged "with 2030 typed" 2026-12-02
wait $typing
tap $AWAY; sleep 1.2
shot Paged-away
check Paged 2030-11-03
# Review r5: a 24-hour field, seconds last. The app again, in an en_GB locale compiled into this run's
# private directory (LOCPATH): WebKitGTK lays the field out 02/12/2026, 08:15:37. Five Rights from the
# first part to the seconds, then 69: the 6 is the field's own (06), the 9 rolls it to 59, and 69 is
# refused; 45 is written.
mkdir -p "$OUT/locales"
localedef -i en_GB -f UTF-8 "$OUT/locales/en_GB.UTF-8" > "$OUT/localedef.log" 2>&1 || true
kill "$GROVE"; wait "$GROVE" 2>/dev/null || true
LOCPATH=$OUT/locales LC_ALL=en_GB.UTF-8 XDG_CONFIG_HOME=$XDG/config XDG_DATA_HOME=$XDG/data XDG_CACHE_HOME=$XDG/cache "$BIN" > "$OUT/app-gb.log" 2>&1 &
GROVE=$!
sleep "${BOOT:-25}"
# Review r9: Ctrl+W closing a split's only tab. SplitB in the pane there is, then "Split down" and SplitA
# in the new pane below (its only tab). The pointer hovers over SplitA's date (day first here), clicks it,
# Escape closes the calendar, 15 is typed and Ctrl+W closes that pane, the keyboard still connected. The
# date is written to SplitA; SplitB, left on screen, is unchanged. SplitA opened again, Ctrl+Z takes it back.
open SplitB
ctrl p; sleep 1; wt -d 110 "Split down"; sleep 1; wt -k Return; sleep 2
open SplitA
shot Split-panes
pointer move 632 611; sleep 1
shot Split-hover
pointer down; sleep 0.08; pointer up; sleep 1.2
wt -k Escape; sleep 0.6
wt -d 120 15 -s 3000 -M ctrl -k w -m ctrl -s 4000 -k Shift_L & typing=$!
sleep 2
shot Split-typed
mid SplitA "before Ctrl+W" 2026-12-02
sleep 3
shot Split-closed
mid SplitA "after Ctrl+W" 2026-12-15
mid SplitB "shown after Ctrl+W" 2026-10-01
wait $typing; sleep 1
open SplitA
ctrl z; sleep 2
shot Split-undone
mid SplitA "after Ctrl+Z" 2026-12-02
check SplitB 2026-10-01
during Gb69 "$MONTH" "-k Right -k Right -k Right -k Right -k Right -d 120 69" when 2026-12-02T08:15:37
check Gb69 2026-12-02T08:15:37 when
case_ Gb45 "$MONTH" "-k Right -k Right -k Right -k Right -k Right -d 120 45" when; check Gb45 2026-12-02T08:15:45 when
# Review r6: 69 in the seconds, then the pointer hovers over the month part (nothing changes) and clicks
# it, with the keyboard still connected; leaving keeps 08:15:37. (WebKitGTK sends input for the rolled 9,
# so the 9 is placed before the click; the silent digit is in the unit tests.)
open Gbclick
tap $MONTH; sleep 1.2
wt -k Escape; sleep 0.6
wt -k Right -k Right -k Right -k Right -k Right -d 120 69 -s 9000 -k Shift_L & typing=$!
sleep 3
pointer move $DAY; sleep 1
shot Gbclick-hover
mid Gbclick "after hover" 2026-12-02T08:15:37 when
pointer down; sleep 0.08; pointer up; sleep 1
shot Gbclick-clicked
mid Gbclick "after the click" 2026-12-02T08:15:37 when
wait $typing
tap $AWAY; sleep 1.2
shot Gbclick-away
check Gbclick 2026-12-02T08:15:37 when
# Review r16: Dayclick in this layout (the day first): the day begun with 0, a click on the day again,
# Escape, Backspace, 1. December 1, written on leaving.
open Gbdayclick
tap $MONTH; sleep 1.2
wt -k Escape; sleep 0.6
wt -k BackSpace -d 120 0 -s 3000 -k Escape -s 600 -k BackSpace -d 120 1 -s 6000 -k Shift_L & typing=$!
sleep 1.5
tap $MONTH; sleep 3
shot Gbdayclick-typed
mid Gbdayclick "before leaving" 2026-12-02T08:01:37 when
wait $typing
tap $AWAY; sleep 1.2
shot Gbdayclick-away
check Gbdayclick 2026-12-01T08:01:37 when
# Review r22: the window closed from the keyboard (Alt+F4) with the date still focused: destroying it sends
# no blur and no beforeunload. The day (first here) clicked, 15 typed, Alt+F4 on the same keyboard: 15 is
# written before the window goes. Then the app again, and 39 in the day (not a day) before Alt+F4: nothing
# is written. Each checks the note on disk while typing, before the close, and once the app has exited.
closed() {
  local name=$1 keys=$2 want=$3
  open "$name"
  tap $MONTH; sleep 1.2
  wt -k Escape; sleep 0.6
  wt -d 120 "$keys" -s 3000 -M alt -k F4 -m alt -s 2000 -k Shift_L & typing=$!
  sleep 1.5
  shot "$name-typed"
  mid "$name" "before the close" 2026-12-02
  for i in $(seq 100); do kill -0 "$GROVE" 2>/dev/null || break; sleep 0.2; done
  if kill -0 "$GROVE" 2>/dev/null; then shot "$name-open"; fail "$name: the app is still running after Alt+F4"; kill "$GROVE"; else pass "$name: the window closed"; fi
  wait "$GROVE" 2>/dev/null; wait $typing 2>/dev/null
  check "$name" "$want"
}
closed Closed 15 2026-12-15
LOCPATH=$OUT/locales LC_ALL=en_GB.UTF-8 XDG_CONFIG_HOME=$XDG/config XDG_DATA_HOME=$XDG/data XDG_CACHE_HOME=$XDG/cache "$BIN" >> "$OUT/app-gb.log" 2>&1 &
GROVE=$!
sleep "${BOOT:-25}"
closed Closedbad 39 2026-12-02
echo "done: $OUT"
exit $FAILED
