#!/usr/bin/env bash
# Negative checks for real-app-vault.mjs (the real-app harness's only writer into a
# vault and into Grove's config). Works in its own mktemp dir; prints PASS/FAIL lines
# and exits non-zero on any failure.
set -u
APP=$(cd "$(dirname "$0")/.." && pwd)
C=$(mktemp -d /tmp/grove-s1208-sm-check.XXXXXX) || exit 1
trap 'rm -rf -- "$C"' EXIT
fails=0
check() { if [ "$1" = 0 ]; then echo "PASS $2"; else echo "FAIL $2"; fails=$((fails + 1)); fi; }
fixtures() { node "$APP/scripts/real-app-vault.mjs" "$@" > "$C/last.log" 2>&1; }

# Paths outside this round's scratch, or not canonical, are refused.
mkdir "$C/vault"; ln -s "$C/vault" "$C/link"
for bad in /tmp/grove-playground "$C/vault/.." "$C/link" "$C/vault/" "$C/missing" "relative"; do
  fixtures "$bad"; check $(( $? == 0 )) "refuses vault $bad"
done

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

[ "$fails" = 0 ] && echo "all harness checks pass" || { echo "$fails harness checks failed"; exit 1; }
