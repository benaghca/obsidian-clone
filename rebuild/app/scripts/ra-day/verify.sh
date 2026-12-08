#!/usr/bin/env bash
# S1208 RA: run this round's checks in one gate slot, one after another:
#   gheavy bash scripts/ra-day/verify.sh [new|old|all]
# new: typecheck, the unit tests this round touched, and the browser test.
# old: each regression test against the version of the file it covers before its fix (main for
#      the round's fixes, 9a9099a for the review's). Each must fail, and fail on the named test
#      with an assertion, not on a load or startup error.
set -uo pipefail
cd "$(dirname "$0")/../.."
mode=${1:-all}
status=0
say() { printf '\n=== %s\n' "$*"; }
out=$(mktemp -d /tmp/grove-s1208-ra-verify.XXXX)

if [ "$mode" = new ] || [ "$mode" = all ]; then
  say "tsc"; npx tsc --noEmit -p . || status=1
  say "vitest (touched files)"
  if ! npx vitest run src/editor/mathPair.test.ts src/editor/merge3.test.ts src/saveMerge.test.ts src/reloadPlace.test.ts \
    src/saveLoss.test.ts src/readOrdering.test.ts src/commands.test.ts src/saveEpoch.test.ts src/saveBoundary.test.ts \
    src/saveBarrier.test.ts src/vault.events.test.ts src/mock/backend.test.ts > "$out/vitest" 2>&1; then status=1; fi
  tail -25 "$out/vitest"
  say "test-ra-day.mjs"; node scripts/test-ra-day.mjs || status=1
fi

if [ "$mode" = old ] || [ "$mode" = all ]; then
  main=$(git merge-base HEAD main)
  # expect_fail REV FILE TEST-NAME CMD...: with FILE as it was at REV, CMD fails on TEST-NAME with an assertion.
  expect_fail() {
    local rev=$1 file=$2 name=$3; shift 3
    local keep="$out/$(echo "$file" | tr / _)"
    cp "$file" "$keep"
    git show "$rev:rebuild/app/$file" > "$file"
    say "old $file ($rev): $name"
    if "$@" > "$out/old" 2>&1; then
      echo "UNEXPECTED PASS"; tail -5 "$out/old"; status=1
    elif grep -F -- "$name" "$out/old" | grep -qE "FAIL|AssertionError|×" && grep -q "AssertionError" "$out/old"; then
      echo "fails on old code, as it should:"; grep -E "AssertionError|×" "$out/old" | head -4
    else
      echo "FAILED FOR ANOTHER REASON"; grep -E "Error|FAIL" "$out/old" | head -8; status=1
    fi
    cp "$keep" "$file"
  }
  expect_fail "$main" src/shell/pane.ts "the note's pane is still the active one" node scripts/test-ra-day.mjs
  expect_fail "$main" src/noteEditors.ts "while an edit is pending its save is merged" npx vitest run src/reloadPlace.test.ts
  expect_fail "$main" src/editor/mathPair.ts "steps onto its closer instead of adding a second" npx vitest run src/editor/mathPair.test.ts
  expect_fail "$main" src/commands.ts "AZERTY Ctrl+Z is not Ctrl+W" npx vitest run src/commands.test.ts
  expect_fail "$main" src/quitFlush.ts "a close remembers the workspace" npx vitest run src/saveLoss.test.ts
  # The review's fixes, against the round as it was reviewed.
  expect_fail 9a9099a src/noteEditors.ts "an outside save during the save delay, before any watcher event" npx vitest run src/saveMerge.test.ts
  expect_fail 9a9099a src/noteEditors.ts "keeps the typed line and the outside version as a copy" npx vitest run src/reloadPlace.test.ts
  expect_fail 9a9099a src/editor/mathPair.ts "between two finished blocks" npx vitest run src/editor/mathPair.test.ts
  expect_fail 9a9099a src/commands.ts "a hotkey recorded from a press runs when the same press comes again" npx vitest run src/commands.test.ts
  expect_fail 9a9099a src/noteEditors.ts "an outside save arrives between two keys" node scripts/test-ra-day.mjs
  git diff --stat
fi
exit $status
