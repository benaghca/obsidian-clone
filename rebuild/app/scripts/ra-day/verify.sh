#!/usr/bin/env bash
# S1208 RA: run this round's checks in one gate slot, one after another:
#   gheavy bash scripts/ra-day/verify.sh [new|old|all]
# new: typecheck, the unit tests this round touched, and the browser test.
# old: each regression test against the version of the file(s) it covers before its fix (main for
#      the round's fixes, 9a9099a for review r1's, 4907269 for review r2's). Each must fail, and
#      fail on the named test with an assertion, not on a load or startup error.
#
# The old-code checks rewrite source files in place. Every swapped file is put back on any exit,
# Ctrl+C included (trap), and the run stops if a file cannot be swapped or was not changed by it.
set -uo pipefail
cd "$(dirname "$0")/../.."
mode=${1:-all}
status=0
say() { printf '\n=== %s\n' "$*"; }
out=$(mktemp -d /tmp/grove-s1208-ra-verify.XXXX)

# Files swapped for an old-code check, with their saved copies; restored by `restore`.
swapped=()
restore() {
  local file
  for file in "${swapped[@]}"; do cp "$out/keep/$(echo "$file" | tr / _)" "$file"; done
  swapped=()
}
trap 'restore' EXIT
trap 'restore; exit 130' INT TERM
mkdir -p "$out/keep"

if [ "$mode" = new ] || [ "$mode" = all ]; then
  say "tsc"; npx tsc --noEmit -p . || status=1
  say "vitest (touched files)"
  if ! npx vitest run src/editor/mathPair.test.ts src/editor/merge3.test.ts src/saveMerge.test.ts src/replayBase.test.ts \
    src/reloadPlace.test.ts src/saveLoss.test.ts src/readOrdering.test.ts src/commands.test.ts src/saveEpoch.test.ts \
    src/saveBoundary.test.ts src/saveBarrier.test.ts src/saveFailureNotice.test.ts src/vault.events.test.ts \
    src/mock/backend.test.ts src/fileRecovery/restore.test.ts src/fileRecovery/restoreGuard.test.ts src/links/update.test.ts > "$out/vitest" 2>&1; then status=1; fi
  tail -25 "$out/vitest"
  say "test-ra-day.mjs"; node scripts/test-ra-day.mjs || status=1
fi

# swap REV FILE...: put FILE as it was at REV in place. Fails (and changes nothing more) when a
# file is missing at REV or the swap leaves it as it was, which would make the check meaningless.
swap() {
  local rev=$1 file; shift
  for file in "$@"; do
    cp "$file" "$out/keep/$(echo "$file" | tr / _)" || return 1
    swapped+=("$file")
    git show "$rev:rebuild/app/$file" > "$file" || { echo "cannot read $file at $rev"; return 1; }
    if cmp -s "$file" "$out/keep/$(echo "$file" | tr / _)"; then echo "SWAP DID NOTHING: $file is the same at $rev"; return 1; fi
  done
}

# judge KIND NAME LOG: the run failed on NAME with an assertion, and on nothing else.
judge() {
  local kind=$1 name=$2 log=$3 others
  if [ "$kind" = node ]; then
    # A browser check stops at its first failed assert: that AssertionError must name the check.
    if grep "AssertionError" "$log" | head -1 | grep -qF -- "$name"; then
      echo "fails on old code, as it should:"; grep "AssertionError" "$log" | head -2; return 0
    fi
    echo "FAILED FOR ANOTHER REASON"; grep -E "Error" "$log" | head -8; return 1
  fi
  # Vitest names each failed test on a "FAIL file > test" or "× test" line. With -t only the named
  # test runs, but every failed one must still be it, and the run must report an assertion.
  others=$(grep -E "^ *(FAIL|×)" "$log" | grep -vF -- "$name" || true)
  if ! grep -E "^ *(FAIL|×)" "$log" | grep -qF -- "$name"; then
    echo "FAILED FOR ANOTHER REASON (the named test did not fail)"; grep -E "Error|FAIL|×" "$log" | head -8; return 1
  elif [ -n "$others" ]; then
    echo "FAILED FOR ANOTHER REASON (other failures):"; echo "$others" | head -8; return 1
  elif ! grep -q "AssertionError" "$log"; then
    echo "FAILED FOR ANOTHER REASON (no assertion)"; grep -E "Error" "$log" | head -8; return 1
  fi
  echo "fails on old code, as it should:"; grep -E "AssertionError|×" "$log" | head -4
}

# expect_fail REV "FILE..." TEST-NAME CMD...: with each FILE as it was at REV, CMD fails on
# TEST-NAME with an assertion. A Vitest run is narrowed to the named test (-t).
expect_fail() {
  local rev=$1 files=$2 name=$3; shift 3
  say "old $files ($rev): $name"
  # shellcheck disable=SC2086
  if ! swap "$rev" $files; then status=1; restore; return; fi
  local cmd=("$@")
  if [ "${cmd[0]}" = npx ] && [ "${cmd[1]}" = vitest ]; then
    cmd+=(-t "$(printf '%s' "$name" | sed 's/[][\\.*^$?+(){}|/]/\\&/g')")
  fi
  if "${cmd[@]}" > "$out/old" 2>&1; then
    echo "UNEXPECTED PASS"; tail -5 "$out/old"; status=1
  else
    judge "$([ "${cmd[0]}" = node ] && echo node || echo vitest)" "$name" "$out/old" || status=1
  fi
  restore
}

# The Rust save: the old `write_note_based` (REV) put into today's vault.rs in place of the new
# one and its helpers, so today's tests and test hooks run against the old function.
expect_fail_rust() {
  local rev=$1 name=$2 file=src-tauri/src/vault.rs
  say "old write_note_based ($rev): $name"
  cp "$file" "$out/keep/$(echo "$file" | tr / _)" && swapped+=("$file")
  if ! git show "$rev:rebuild/app/$file" > "$out/old-vault.rs" || ! python3 - "$out/old-vault.rs" "$file" <<'PY'
import sys
old = open(sys.argv[1]).read()
path = sys.argv[2]
new = open(path).read()
start = old.index("    pub fn write_note_based(")
body = old[start:old.index("\n    fn replace_note(", start)]
sig = "base: &str) -> Result<Option<String>, String> {"
if sig not in body:
    sys.exit("the old signature is not where it was expected")
body = body.replace(sig, "base: &str, _preserve: &mut dyn FnMut(&str, &str) -> Result<(), String>) -> Result<Option<String>, String> {", 1)
a = new.index("    pub fn write_note_based(")
b = new.index("\n    fn replace_note(", a)
hybrid = new[:a] + body + new[b:]
if hybrid == new:
    sys.exit("the hybrid is the same as today's file")
open(path, "w").write(hybrid)
PY
  then echo "cannot build the hybrid"; status=1; restore; return; fi
  # The new function's helpers are unused in this build: warnings only.
  if (cd src-tauri && CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-ra cargo test --offline --lib -- --exact "vault::tests::$name") > "$out/old" 2>&1; then
    echo "UNEXPECTED PASS"; tail -5 "$out/old"; status=1
  elif grep -q "^test vault::tests::$name \.\.\. FAILED" "$out/old" && grep -q "panicked" "$out/old" && grep -q " 1 failed" "$out/old"; then
    echo "fails on old code, as it should:"; grep -A4 "panicked" "$out/old" | head -5
  else
    echo "FAILED FOR ANOTHER REASON"; grep -E "^error|FAILED|panicked" "$out/old" | head -8; status=1
  fi
  restore
}

if [ "$mode" = old ] || [ "$mode" = all ]; then
  main=$(git merge-base HEAD main)
  expect_fail "$main" src/shell/pane.ts "the note's pane is still the active one" node scripts/test-ra-day.mjs
  expect_fail "$main" src/noteEditors.ts "while an edit is pending its save is merged" npx vitest run src/reloadPlace.test.ts
  expect_fail "$main" src/editor/mathPair.ts "steps onto its closer instead of adding a second" npx vitest run src/editor/mathPair.test.ts
  expect_fail "$main" src/commands.ts "AZERTY Ctrl+Z is not Ctrl+W" npx vitest run src/commands.test.ts
  expect_fail "$main" src/quitFlush.ts "a close remembers the workspace" npx vitest run src/saveLoss.test.ts
  # Review r1's fixes, against the round as it was reviewed.
  expect_fail 9a9099a src/noteEditors.ts "an outside save during the save delay, before any watcher event" npx vitest run src/saveMerge.test.ts
  expect_fail 9a9099a src/noteEditors.ts "keeps the typed line and the outside version as a copy" npx vitest run src/reloadPlace.test.ts
  expect_fail 9a9099a src/editor/mathPair.ts "between two finished blocks" npx vitest run src/editor/mathPair.test.ts
  expect_fail 9a9099a src/commands.ts "a hotkey recorded from a press runs when the same press comes again" npx vitest run src/commands.test.ts
  expect_fail 9a9099a src/noteEditors.ts "an outside save arrives between two keys" node scripts/test-ra-day.mjs
  # Review r2's fixes, against the branch as it was reviewed.
  expect_fail 4907269 "src/noteEditors.ts src/vaultWrite.ts" "an outside version that contains the reply words is still merged" npx vitest run src/saveMerge.test.ts
  expect_fail 4907269 src/vaultWrite.ts "a save queued during a vault switch keeps its base" npx vitest run src/replayBase.test.ts
  expect_fail 4907269 src/vaultWrite.ts "a replay whose lines the outside edit also changed" npx vitest run src/replayBase.test.ts
  expect_fail 4907269 "src/noteEditors.ts src/vaultWrite.ts" "the base survives the switch's page reload" npx vitest run src/replayBase.test.ts
  expect_fail 4907269 src/fileOps.ts "a link update on a note that is not open merges an outside edit" npx vitest run src/replayBase.test.ts
  expect_fail 4907269 src/commands.ts "with both Ctrl+Shift+? and Ctrl+Shift+/ bound" npx vitest run src/commands.test.ts
  expect_fail_rust 4907269 an_editor_save_rollback_keeps_a_newer_outside_save_that_replaced_its_bytes
  expect_fail_rust 4907269 an_editor_save_creates_a_missing_note_only_while_it_is_still_missing
  expect_fail_rust 4907269 without_rename_exchange_an_editor_save_still_replaces_only_its_base
  restore
  git diff --stat
fi
exit $status
