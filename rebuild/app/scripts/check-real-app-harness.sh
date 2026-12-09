#!/usr/bin/env bash
# Negative checks for the real-app harness: real-app-vault.mjs (its only writer into a
# vault and into Grove's config) and real-app-feel.sh's fail-closed startup (with a stub
# sway that never makes a socket, so nothing real starts). Works in its own mktemp dirs;
# prints PASS/FAIL lines and exits non-zero on any failure.
set -u
APP=$(cd "$(dirname "$0")/.." && pwd)
C=$(mktemp -d /tmp/grove-s1208-sm-check.XXXXXX) || exit 1
O=$(mktemp -d /tmp/grove-s1208-sm-checkopen.XXXXXX) || exit 1
trap 'rm -rf -- "$C" "$O"' EXIT
fails=0
check() { if [ "$1" = 0 ]; then echo "PASS $2"; else echo "FAIL $2"; fails=$((fails + 1)); fi; }
fixtures() { node "$APP/scripts/real-app-vault.mjs" "$@" > "$C/last.log" 2>&1; }

# Paths outside this round's scratch, or not canonical, are refused.
mkdir "$C/vault"; ln -s "$C/vault" "$C/link"
for bad in /tmp/grove-playground "$C/vault/.." "$C/link" "$C/vault/" "$C/missing" "relative"; do
  fixtures "$bad"; check $(( $? == 0 )) "refuses vault $bad"
done

# Only inside a private layout: a scratch top directory others can enter, or a directory
# on the way that others can write, could have a parent swapped between check and create.
chmod 755 "$O"; mkdir "$O/vault"
fixtures "$O/vault"; check $(( $? == 0 )) "refuses a vault inside a scratch directory that is not mode 700"
[ -z "$(ls -A "$O/vault")" ]; check $? "nothing was created there"
mkdir -m 775 "$C/shared"; chmod 775 "$C/shared"; mkdir "$C/shared/vault"
fixtures "$C/shared/vault"; check $(( $? == 0 )) "refuses a vault below a group-writable directory"
mkdir "$C/v5"
fixtures "$C/v5" "$O/config.json"; check $(( $? == 0 )) "refuses a config outside a private scratch directory"
[ ! -e "$O/config.json" ]; check $? "no config was created there"

# A backslash and a quote in the vault path reach the config as that exact path.
odd="$C/va\\l\"t \\n"
mkdir "$odd"
fixtures "$odd" "$C/config.json"; check $? "writes fixtures and config for a path with a backslash and a quote"
node -e 'const [file, want] = process.argv.slice(1); process.exit(JSON.parse(require("fs").readFileSync(file, "utf8")).vault === want ? 0 : 1)' "$C/config.json" "$odd"
check $? "the config names exactly that vault"

# An existing fixture name is never written through: a hard link to a file outside the
# vault keeps its contents, and so does a symlink's target.
mkdir "$C/v2" "$C/v3"; printf keep > "$C/outside.txt"; ln "$C/outside.txt" "$C/v2/Big.base"
fixtures "$C/v2"; check $(( $? == 0 )) "refuses to write a fixture over a hard link"
[ "$(cat "$C/outside.txt")" = keep ]; check $? "the hard link's other name is untouched"
ln -s "$C/elsewhere" "$C/v3/Lazy.md"
fixtures "$C/v3"; check $(( $? == 0 )) "refuses to write a fixture through a symlink"
[ ! -e "$C/elsewhere" ]; check $? "the symlink's target was not created"

# An existing config is not overwritten either.
printf '{"vault":"/elsewhere"}' > "$C/config2.json"; mkdir "$C/v4"
fixtures "$C/v4" "$C/config2.json"; check $(( $? == 0 )) "refuses to overwrite an existing config"
[ "$(cat "$C/config2.json")" = '{"vault":"/elsewhere"}' ]; check $? "the existing config is unchanged"

# The driver stops with a non-zero exit when sway never makes its socket, and starts no
# client: neither Vite nor the app.
F=$C/fakebin; mkdir "$F"
printf '#!/bin/sh\necho $$ > "$XDG_RUNTIME_DIR/fake-sway.pid"\nexec sleep 60\n' > "$F/sway"
printf '#!/bin/sh\nexit 0\n' > "$F/wtype"; cp "$F/wtype" "$F/grim"; chmod +x "$F"/*
PATH="$F:$PATH" BIN=/bin/true N=30 SWAY_WAIT=10 BOOT=0 timeout 150 bash "$APP/scripts/real-app-feel.sh" > "$C/driver.log" 2>&1; rc=$?
D=$(sed -n 's/^output in //p' "$C/driver.log")
check $(( rc == 0 || rc == 124 )) "the driver exits non-zero when sway's socket never appears (exit $rc)"
grep -q "sway socket never appeared" "$C/driver.log"; check $? "it says why"
[ -n "$D" ] && [ ! -e "$D/vite.log" ] && [ ! -e "$D/app.log" ]; check $? "it started neither Vite nor the app"
pid=$(cat "$D/run/fake-sway.pid" 2>/dev/null || true)
[ -n "$pid" ] && ! kill -0 "$pid" 2>/dev/null; check $? "it stopped the compositor"
case "$D" in /tmp/grove-s1208-sm-feel.*) rm -rf -- "$D";; esac

[ "$fails" = 0 ] && echo "all harness checks pass" || { echo "$fails harness checks failed"; exit 1; }
