#!/usr/bin/env bash
# S1208 RA: run this round's checks in one gate slot, one after another:
#   gheavy bash scripts/ra-day/verify.sh [new|old|all]
# new: typecheck, the unit tests this round touched, and the browser test.
# old: each regression test against the version of the file(s) it covers before its fix (main for
#      the round's fixes, 9a9099a for review r1's, 4907269 for r2's, aced35b for r3's, 5d3f0e2 for
#      r4's, 25c1a0c for r5's, f04e450 for r6's, e5f61aa for r7's, dee154f for r8's, 933e08d for r9's, 2145a37 for r10's, 3e88c43 for r11's, c404987 for r12's, the
#      merge 2550d01 for r14's, 9fa7be6 for r15's, 50d7b0f for r16's,
#      74908f9 for r17's, 4c24cd6 for r18's, 9f1a476 for r19's, cc96a31 for r20's, 81919f7 for r21's, 2daf82b for r22's). Each must
#      fail, and fail on the named test with an assertion, not on a load or startup error. A Rust
#      check puts back only the fixed function (scripts/ra-day/old-rust.py), as the tests need
#      today's test hooks.
#
# The old-code checks rewrite source files in place. Every swapped file is put back on any exit,
# Ctrl+C included (trap). A file that cannot be saved first, swapped, or put back stops the check
# and fails the run. A file that cannot be put back stops the whole run at once (exit 3), and its
# original stays in its copy under the temp dir; a later backup never overwrites that copy.
set -uo pipefail
cd "$(dirname "$0")/../.."
mode=${1:-all}
status=0
say() { printf '\n=== %s\n' "$*"; }
out=$(mktemp -d /tmp/grove-s1208-ra-verify.XXXX)

# The file swaps: backup, restore (scripts/ra-day/swap-lib.sh).
source scripts/ra-day/swap-lib.sh
trap 'restore' EXIT
trap 'restore; exit 130' INT TERM
mkdir -p "$out/keep" || exit 1

if [ "$mode" = new ] || [ "$mode" = all ]; then
  say "tsc"; npx tsc --noEmit -p . || status=1
  say "vitest (touched files)"
  if ! npx vitest run src/editor/mathPair.test.ts src/editor/merge3.test.ts src/saveMerge.test.ts src/replayBase.test.ts \
    src/reloadPlace.test.ts src/saveLoss.test.ts src/readOrdering.test.ts src/commands.test.ts src/saveEpoch.test.ts \
    src/saveBoundary.test.ts src/saveBarrier.test.ts src/saveFailureNotice.test.ts src/vault.events.test.ts \
    src/mock/backend.test.ts src/fileRecovery/restore.test.ts src/fileRecovery/restoreGuard.test.ts src/links/update.test.ts > "$out/vitest" 2>&1; then status=1; fi
  tail -25 "$out/vitest"
  say "test-ra-day.mjs"; node scripts/test-ra-day.mjs || status=1
  say "test-close-freeze.mjs"; node scripts/test-close-freeze.mjs || status=1
  say "test-link-switch-guard.mjs"; node scripts/test-link-switch-guard.mjs || status=1
  say "test-swap-lib.sh"; bash scripts/ra-day/test-swap-lib.sh || status=1
fi

# swap REV FILE...: put FILE as it was at REV in place. Fails (and changes nothing more) when a
# file is missing at REV or the swap leaves it as it was, which would make the check meaningless.
swap() {
  local rev=$1 file; shift
  for file in "$@"; do
    backup "$file" || return 1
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

# expect_fail_rust REV PATCH TEST: with one fix's old code put back (old-rust.py PATCH REV),
# the Rust test TEST (module::tests::name) is the one failure, on a panic.
expect_fail_rust() {
  local rev=$1 patch=$2 test=$3 file
  say "old $patch ($rev): $test"
  case $patch in based) file=src-tauri/src/vault.rs ;; last-resort|exclusive|recovery|claim|claim-lookup) file=src-tauri/src/fsutil.rs ;; *) echo "unknown patch"; status=1; return ;; esac
  backup "$file" || { status=1; return; }
  if ! python3 scripts/ra-day/old-rust.py "$patch" "$rev" > /dev/null; then echo "cannot build the hybrid"; status=1; restore; return; fi
  # The new code's helpers are unused in this build: warnings only.
  if (cd src-tauri && CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-ra cargo test --offline --lib -- --exact "$test") > "$out/old" 2>&1; then
    echo "UNEXPECTED PASS"; tail -5 "$out/old"; status=1
  elif grep -q "^test $test \.\.\. FAILED" "$out/old" && grep -q "panicked" "$out/old" && grep -q " 1 failed" "$out/old"; then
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
  expect_fail_rust 4907269 based vault::tests::an_editor_save_creates_a_missing_note_only_while_it_is_still_missing
  expect_fail_rust 4907269 based vault::tests::without_rename_exchange_an_editor_save_still_replaces_only_its_base
  # Review r3's fixes, against the branch as it was reviewed.
  expect_fail_rust aced35b based vault::tests::an_editor_save_keeps_every_version_it_displaces_while_more_saves_race_it
  expect_fail_rust aced35b based vault::tests::a_displaced_version_is_kept_byte_for_byte_whatever_its_size_or_encoding
  expect_fail_rust aced35b based vault::tests::a_crash_right_after_the_exchange_loses_no_version
  expect_fail_rust aced35b based vault::tests::a_crash_after_moving_a_note_aside_is_undone_on_the_next_open
  expect_fail_rust aced35b based vault::tests::an_editor_save_keeps_a_replace_that_lands_after_its_check_as_a_copy
  expect_fail_rust aced35b last-resort fsutil::tests::the_last_no_replace_fallback_never_replaces_a_file_that_appears_meanwhile
  expect_fail aced35b "src/noteEditors.ts src/vaultWrite.ts" "a save the backend wrote beside another writer's copy is done" npx vitest run src/saveMerge.test.ts
  expect_fail aced35b src/vaultWrite.ts "a replay the backend wrote beside another writer's copy is acknowledged" npx vitest run src/replayBase.test.ts
  # Review r4's fixes, against the branch as it was reviewed.
  expect_fail_rust 5d3f0e2 exclusive vault::tests::without_an_atomic_no_replace_publish_a_save_is_refused_and_the_note_left_whole
  expect_fail_rust 5d3f0e2 exclusive fsutil::tests::a_move_that_cannot_be_published_atomically_keeps_its_source
  expect_fail_rust 5d3f0e2 exclusive fsutil::tests::a_no_replace_publish_receipt_describes_the_file_at_the_path
  expect_fail_rust 5d3f0e2 recovery vault::tests::recovery_takes_only_asides_it_can_prove_abandoned_and_tells_its_own_bytes_from_a_version
  # Review r5's fixes, against the branch as it was reviewed.
  expect_fail_rust 25c1a0c recovery vault::tests::recovery_never_removes_a_note_that_a_writer_it_takes_for_dead_moves_in_meanwhile
  expect_fail_rust 25c1a0c recovery vault::tests::an_aside_from_an_earlier_build_is_left_and_reported
  expect_fail 25c1a0c "src/quitFlush.ts src/main.ts" "a save the backend refuses every time is not discarded by a normal close" npx vitest run src/saveLoss.test.ts
  # Review r6's fixes, against the branch as it was reviewed.
  expect_fail f04e450 "src/quitFlush.ts src/main.ts" "a key typed while another save holds the close is saved before the window closes" npx vitest run src/saveLoss.test.ts
  expect_fail f04e450 src/quitFlush.ts "a close whose window could not be destroyed can be tried again" npx vitest run src/saveLoss.test.ts
  expect_fail_rust f04e450 claim vault::tests::recovery_without_rename_noreplace_claims_an_aside_in_one_step
  # Review r7's fixes, against the branch as it was reviewed.
  expect_fail e5f61aa "src/quitFlush.ts src/main.ts" "editing stays frozen while the window waits for its native destruction" npx vitest run src/saveLoss.test.ts
  expect_fail e5f61aa src/quitFlush.ts "every pass of the close drain shares one deadline" npx vitest run src/saveLoss.test.ts
  expect_fail e5f61aa src/quitFlush.ts "a close blocks the page's own input until it is thawed" npx vitest run src/saveLoss.test.ts
  expect_fail_rust e5f61aa claim-lookup vault::tests::a_claim_whose_target_cannot_be_looked_up_leaves_the_aside
  # Review r8's fixes, against the branch as it was reviewed. The browser checks take every file
  # the close's freeze touched back to dee154f; the test rebuilds dee154f's freeze from its parts.
  r8="src/quitFlush.ts src/main.ts src/shell/dom.ts src/canvas/view.ts src/drawing/view.ts src/commands.ts src/settings/store.ts src/noteEditors.ts"
  expect_fail dee154f "$r8" "a toolbar drag released while the window closes adds no card" node scripts/test-close-freeze.mjs drag
  expect_fail dee154f "$r8" "a zoom chord pressed while the window closes changes no setting" node scripts/test-close-freeze.mjs hotkey
  expect_fail dee154f "$r8" "text committed after the window started closing reaches no card" node scripts/test-close-freeze.mjs ime
  expect_fail dee154f src/quitFlush.ts "a close whose freeze fails asks before closing, and keeps the window when told to" npx vitest run src/saveLoss.test.ts
  expect_fail dee154f src/quitFlush.ts "a close that fails after freezing thaws and can be tried again" npx vitest run src/saveLoss.test.ts
  expect_fail dee154f src/quitFlush.ts "a freeze that fails part-way undoes the steps it took" npx vitest run src/saveLoss.test.ts
  expect_fail dee154f src/settings/store.ts "settings and commands take no change while the window closes" npx vitest run src/saveLoss.test.ts
  # Review r9's fixes, against the branch as it was reviewed. The test wires the close as each
  # version's main.ts did (flushOpenSaves and savesPending alone before r9).
  r9="src/links/update.ts src/fileOps.ts src/noteEditors.ts src/quitFlush.ts src/main.ts src/editGate.ts"
  expect_fail 933e08d "$r9" "a rename's accepted link updates finish, and are saved, before the window closes" npx vitest run src/saveLoss.test.ts
  expect_fail 933e08d "$r9" "an accepted link update held while the close shuts its gate still rewrites a loaded note" npx vitest run src/saveLoss.test.ts
  expect_fail 933e08d "src/fileOps.ts src/noteEditors.ts" "a change a closing window refuses is reported, not taken for done" npx vitest run src/saveLoss.test.ts
  # Review r10's fixes, against the branch as it was reviewed.
  expect_fail 2145a37 src/vaultSwitch.ts "a vault switch waits for an accepted link update that is between its writes" npx vitest run src/saveBarrier.test.ts
  expect_fail 2145a37 src/vaultSwitch.ts "a window with an accepted link update still running does not agree to a vault switch" npx vitest run src/saveBarrier.test.ts
  expect_fail 2145a37 src/vaultSwitch.ts "a vault switch that waited out a stuck link update says so and stays" npx vitest run src/saveBarrier.test.ts
  expect_fail 2145a37 src/links/update.ts "an accepted update names the notes it could not change" npx vitest run src/links/update.test.ts
  expect_fail 2145a37 "src/links/update.ts src/main.ts" "the failure notice names the notes and says their links may still be old" npx vitest run src/links/update.test.ts
  # Review r11's fixes, against the branch as it was reviewed.
  # saveSeal.ts is as it was at 3e88c43 again (r12 removed its seal wait), so only update.ts swaps.
  r11="src/links/update.ts"
  expect_fail 3e88c43 "$r11" "a window that agreed to a vault switch cancels a link update answered afterwards, and says so" npx vitest run src/saveBarrier.test.ts
  expect_fail 3e88c43 "$r11" "the window that starts a vault switch cancels a link update answered while it tells the others to reload, and says so" npx vitest run src/saveBarrier.test.ts
  expect_fail 3e88c43 src/vaultSwitch.ts "a window running a link update refuses a vault switch at once, and the refusal names the update" npx vitest run src/saveBarrier.test.ts
  expect_fail 3e88c43 src/vaultSwitch.ts "a window with an accepted link update still running does not agree to a vault switch" npx vitest run src/saveBarrier.test.ts
  expect_fail 3e88c43 src/links/update.ts "the failure notice names the notes and says their links may still be old" npx vitest run src/links/update.test.ts
  # Review r12's fixes, against the branch as it was reviewed (an accepted update waited on the
  # seal there, so the cancel was never reported).
  r12="src/links/update.ts src/saveSeal.ts"
  expect_fail c404987 "$r12" "a window that agreed to a vault switch cancels a link update answered afterwards, and says so" npx vitest run src/saveBarrier.test.ts
  expect_fail c404987 "$r12" "the window that starts a vault switch cancels a link update answered while it tells the others to reload, and says so" npx vitest run src/saveBarrier.test.ts
  expect_fail c404987 "src/links/update.ts src/main.ts src/saveSeal.ts" "the link question refuses Update while a vault switch has the window sealed, and says why" npx vitest run src/saveBarrier.test.ts
  expect_fail c404987 "src/links/update.ts src/main.ts src/saveSeal.ts" "\"Update\" while a vault switch has the window sealed is refused" node scripts/test-link-switch-guard.mjs
  # Review r14's fixes, against the integration merge as it was reviewed: the close's keep swept the
  # stored record of a replay still in flight, and a rename was not tracked work.
  expect_fail 2550d01 "src/vaultWrite.ts src/quitFlush.ts" "a close does not sweep the stored record of a replay still waiting for the backend, and it replays at the next open" npx vitest run src/saveBoundary.test.ts
  expect_fail 2550d01 "src/fileOps.ts src/main.ts" "a rename is tracked work until tabs and bookmarks follow it, so a close cannot finish between them" npx vitest run src/saveBoundary.test.ts
  # Review r15's fixes, against 9fa7be6: a commit swept a replay in flight and a later close did not
  # count it; a restored create met its own file forever; a receiving window's hold and a failed
  # follow-up save were outside the close's tracked work.
  expect_fail 9fa7be6 "src/vaultWrite.ts src/quitFlush.ts" "a replay still in flight keeps its stored record through another job's commit and a second close" npx vitest run src/saveBoundary.test.ts
  expect_fail 9fa7be6 src/vaultWrite.ts "a restored create whose note already holds its text is done, not retried forever" npx vitest run src/saveBoundary.test.ts
  expect_fail 9fa7be6 src/vaultWrite.ts "a restored create whose name now holds other text keeps its own as a conflicted copy, and overwrites nothing" npx vitest run src/saveBoundary.test.ts
  expect_fail 9fa7be6 src/pathBarrier.ts "a window holding a path for another window's rename counts it until DONE moves its tabs and bookmarks" npx vitest run src/saveBoundary.test.ts
  expect_fail 9fa7be6 src/fileOps.ts "a rename whose follow-up save throws still moves tabs and bookmarks, and ends its tracked work" npx vitest run src/saveBoundary.test.ts
  # Review r16's fixes, against 50d7b0f: an older write's acknowledgement dropped a newer payload's
  # record, creates of one path shared a record, a landed rename told peers it was aborted, the
  # collision check ran outside quiet and the source vault, and type and decode slips.
  r16="src/vaultWrite.ts src/handoffStore.ts"
  expect_fail 50d7b0f "$r16" "an older replacement's acknowledgement leaves the newer replacement's record of the same file" npx vitest run src/saveBoundary.test.ts
  expect_fail 50d7b0f "$r16" "a note's older snapshot landing leaves the newer snapshot's record" npx vitest run src/saveBoundary.test.ts
  expect_fail 50d7b0f src/vaultWrite.ts "two creates accepted for one path are two records" npx vitest run src/saveBoundary.test.ts
  expect_fail 50d7b0f src/fileOps.ts "a rename that lands tells the other windows it moved even when its follow-up save throws" npx vitest run src/saveBoundary.test.ts
  expect_fail 50d7b0f src/vaultWrite.ts "a replay's collision check is part of vault quiet, and reads and writes only its own vault" npx vitest run src/saveBoundary.test.ts
  expect_fail 50d7b0f src/vaultSwitch.ts "a window with a replay still waiting for the backend does not agree to a vault switch" npx vitest run src/saveBoundary.test.ts
  expect_fail 50d7b0f src/vaultWrite.ts "a folder create that meets a file of that name stays queued, not reported as a folder" npx vitest run src/saveBoundary.test.ts
  expect_fail 50d7b0f src/vaultWrite.ts "a restored attachment record whose bytes cannot be decoded stays queued and stored" npx vitest run src/saveBoundary.test.ts
  # Review r17's fixes, against 74908f9: a failed older replacement went back over the newer one,
  # a create's number was lost at a restart, a move dropped the old record first, the switch's
  # quiet wait had no deadline, and the committed rename state came late.
  expect_fail 74908f9 src/vaultWrite.ts "a failed older replacement is not put back over the newer one, in storage or in the replay" npx vitest run src/saveBoundary.test.ts
  expect_fail 74908f9 src/vaultWrite.ts "a newer replacement waits until the older one still out has settled" npx vitest run src/saveBoundary.test.ts
  expect_fail 74908f9 src/vaultWrite.ts "two restored creates of one path stay two records when their folder moves" npx vitest run src/saveBoundary.test.ts
  expect_fail 74908f9 src/vaultWrite.ts "a move whose new record storage refuses keeps the old record" npx vitest run src/saveBoundary.test.ts
  expect_fail 74908f9 src/vaultWrite.ts "a move interrupted between its two writes is settled at the next load" npx vitest run src/saveBoundary.test.ts
  expect_fail 74908f9 src/vaultWrite.ts "a legacy note record moves to its own record before the legacy entry goes, and an interrupted move settles" npx vitest run src/saveBoundary.test.ts
  expect_fail 74908f9 src/vaultSwitch.ts "a vault switch gives up waiting for a replay whose backend call never answers, and keeps its record" npx vitest run src/saveBoundary.test.ts
  expect_fail 74908f9 src/fileOps.ts "a rename tells the other windows it moved even when a step right after the backend reply throws" npx vitest run src/saveBoundary.test.ts
  # Review r18's fixes, against 4c24cd6: two attachment drops shared a path and one superseded the
  # other, a direct replacement overtook an older queued one, a move's marker was lost, a move
  # wrote over another payload's record, r17's numbered creates collapsed, and the switch's own
  # drain had no deadline.
  expect_fail 4c24cd6 "src/vaultWrite.ts src/editor/saveAttachments.ts" "two drops of one file name while writes are held keep both attachments" npx vitest run src/saveBoundary.test.ts
  expect_fail 4c24cd6 src/vaultWrite.ts "a newer replacement does not go straight to the backend past an older one still queued" npx vitest run src/saveBoundary.test.ts
  expect_fail 4c24cd6 src/vaultWrite.ts "a move's cleanup marker survives a later commit, its acknowledgement and another move" npx vitest run src/saveBoundary.test.ts
  expect_fail 4c24cd6 src/vaultWrite.ts "a move never writes over another payload's record at its destination, nor takes a source changed since" npx vitest run src/saveBoundary.test.ts
  expect_fail 4c24cd6 src/vaultWrite.ts "numbered creates stored by review r17 stay two records when their folder moves" npx vitest run src/saveBoundary.test.ts
  expect_fail 4c24cd6 src/vaultSwitch.ts "a vault switch gives up waiting for a replay it starts itself, and keeps its record" npx vitest run src/saveBoundary.test.ts
  # Review r19's fixes, against 9f1a476: a refused move rewrote a source another window changed,
  # releasing an older note lost a move's marker, supersession was not durable, a landed
  # attachment lost its reservation, and a refused read threw out of a retarget.
  expect_fail 9f1a476 src/vaultWrite.ts "a move storage refuses at the new key leaves a source another window changed as that window wrote it" npx vitest run src/saveBoundary.test.ts
  expect_fail 9f1a476 src/vaultWrite.ts "a newer note committed in another window keeps the marker of a move whose source is still stored" npx vitest run src/saveBoundary.test.ts
  expect_fail 9f1a476 src/vaultWrite.ts "a superseded replacement whose record storage cannot remove does not replay after the newer one lands" npx vitest run src/saveBoundary.test.ts
  expect_fail 9f1a476 src/vaultWrite.ts "a superseding replacement storage refuses to store keeps the older record and the older caller waiting" npx vitest run src/saveBoundary.test.ts
  expect_fail 9f1a476 "src/vaultWrite.ts src/editor/saveAttachments.ts" "a second drop does not take the name of a file the first drop landed before the list shows it" npx vitest run src/saveBoundary.test.ts
  expect_fail 9f1a476 src/vaultWrite.ts "a legacy note's move whose destination storage cannot read keeps it, and the other jobs still move" npx vitest run src/saveBoundary.test.ts
  # Review r20's fixes, against cc96a31: a replacement landed and reported done while nothing
  # durable kept the older record from replaying, a legacy row had no marker, and releasing an
  # older note relied on a write in the other page's key.
  expect_fail cc96a31 src/vaultWrite.ts "a replacement that lands after storage refused its record is done only once the older record cannot replay" npx vitest run src/saveBoundary.test.ts
  expect_fail cc96a31 src/vaultWrite.ts "a legacy replacement row a newer replacement superseded does not replay after the newer one lands" npx vitest run src/saveBoundary.test.ts
  expect_fail cc96a31 src/vaultWrite.ts "a released older note whose move is unfinished cannot replay even when storage refuses to change its record" npx vitest run src/saveBoundary.test.ts
  # Review r21's fixes, against 81919f7: a later replacement went past an owed one, a refused note
  # marker was reported kept and lost at the second restart, and a failed acknowledgement of a
  # landed replacement was ignored.
  expect_fail 81919f7 src/vaultWrite.ts "a later replacement of the file is not done while the earlier one's retirement is owed" npx vitest run src/saveBoundary.test.ts
  expect_fail 81919f7 src/vaultWrite.ts "a newer note whose marker storage refuses is not kept, and the older record stays out through two restarts" npx vitest run src/saveBoundary.test.ts
  expect_fail 81919f7 src/vaultWrite.ts "a replacement whose own record storage cannot remove after it lands is not done until it is" npx vitest run src/saveBoundary.test.ts
  # Review r22's fixes, against 2daf82b: a replacement already queued when an earlier replay became
  # owed did not take the obligation over, and a legacy row counted as retired unstripped.
  expect_fail 2daf82b src/vaultWrite.ts "a replacement queued while an earlier replay was out takes over that replay's owed retirement" npx vitest run src/saveBoundary.test.ts
  expect_fail 2daf82b src/vaultWrite.ts "a landed legacy replacement row storage cannot strip is owed, and a later replacement waits for it" npx vitest run src/saveBoundary.test.ts
  say "old swap helpers (5d3f0e2): a failed restore stops the run"
  git show 5d3f0e2:rebuild/app/scripts/ra-day/verify.sh | sed -n '/^swapped=()/,/^trap /p' | grep -v '^trap' > "$out/old-swap-lib.sh"
  if bash scripts/ra-day/test-swap-lib.sh "$out/old-swap-lib.sh" > "$out/old" 2>&1; then
    echo "UNEXPECTED PASS"; status=1
  elif grep -q "^FAIL " "$out/old" && grep -q "^ok   the failure names the file" "$out/old"; then
    echo "fails on old code, as it should:"; grep "^FAIL" "$out/old"
  else
    echo "FAILED FOR ANOTHER REASON"; cat "$out/old"; status=1
  fi
  restore
  git diff --stat
fi
exit $status
