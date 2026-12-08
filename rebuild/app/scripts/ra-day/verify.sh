#!/usr/bin/env bash
# S1208 RA: run this round's checks in one gate slot, one after another:
#   gheavy bash scripts/ra-day/verify.sh [new|old|all]
# new: typecheck, the unit tests this round touched, and the browser test.
# old: each regression test against main's version of the file it covers (each must FAIL).
set -u
cd "$(dirname "$0")/../.."
mode=${1:-all}
status=0
say() { printf '\n=== %s\n' "$*"; }

if [ "$mode" = new ] || [ "$mode" = all ]; then
  say "tsc"; npx tsc --noEmit -p . || status=1
  say "vitest (touched files)"
  npx vitest run src/editor/mathPair.test.ts src/reloadPlace.test.ts src/saveLoss.test.ts src/readOrdering.test.ts \
    src/commands.test.ts src/saveEpoch.test.ts src/saveBoundary.test.ts src/saveBarrier.test.ts src/vault.events.test.ts 2>&1 | tail -25 || status=1
  say "test-ra-day.mjs"; node scripts/test-ra-day.mjs || status=1
fi

if [ "$mode" = old ] || [ "$mode" = all ]; then
  base=$(git merge-base HEAD main)
  backup=$(mktemp -d /tmp/grove-s1208-ra-verify.XXXX)
  swap() { cp "$1" "$backup/$(echo "$1" | tr / _)"; git show "$base:rebuild/app/$1" > "$1"; }
  restore() { cp "$backup/$(echo "$1" | tr / _)" "$1"; }
  expect_fail() {
    local file=$1; shift
    swap "$file"
    say "old $file: $*"
    if "$@" > "$backup/out" 2>&1; then echo "UNEXPECTED PASS on old code"; tail -5 "$backup/out"; status=1
    else echo "fails on old code, as it should:"; grep -E "FAIL|AssertionError|Error:|✗|×" "$backup/out" | head -6; fi
    restore "$file"
  }
  expect_fail src/shell/pane.ts node scripts/test-ra-day.mjs
  expect_fail src/noteEditors.ts npx vitest run src/reloadPlace.test.ts
  expect_fail src/editor/mathPair.ts npx vitest run src/editor/mathPair.test.ts
  expect_fail src/commands.ts npx vitest run src/commands.test.ts
  expect_fail src/quitFlush.ts npx vitest run src/saveLoss.test.ts
  git diff --stat
fi
exit $status
