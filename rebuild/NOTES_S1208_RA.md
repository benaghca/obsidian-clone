# S1208 RA notes: a day in the real app (proof + top fixes)

Branch `rebuild/s1208-ra` from main 180a5b8. The ranked findings and every measurement are in `rebuild/S1208_RA_FINDINGS.md`.

## What was done

1. **The real app, headless and private.**
   - Main's release binary ran in its own headless sway (`/tmp/grove-s1208-ra-sway.conf`), with its own runtime, config, data and cache dirs and its own D-Bus session.
   - Nothing touched the user's session. Every command that talks to the compositor got `WAYLAND_DISPLAY` set to an absolute socket path under `/tmp/grove-s1208-ra-run`.
   - `wtype` could not drive it: its per-call keymap gives wrong `event.code` values and drops the first key. So the round adds `scripts/ra-day/vinput.py`, a virtual pointer and keyboard (US xkb keymap) written against the Wayland wire protocol with the stdlib only. It also adds `scripts/ra-day/measure.py`, which times actions by screen pixels.
2. **A daily-driver test vault** (`scripts/ra-day-vault.mjs`, ~300 notes shaped like Chris's vault) and the 5,000-note synthetic vault.
3. **The day:**
   - open the vault, and open today's daily note from the template;
   - write a page with real typing: text, lists, tasks, link autocomplete, inline and block math, a pasted image;
   - the quick switcher, search, backlinks, and renaming a note that 45 files link to;
   - tabs and a split, the canvas (a new card) and the base;
   - close and reopen;
   - an outside edit to a clean note and to one being typed in;
   - the same speed checks on the 5k vault.
4. **The fixes,** in order of harm. Each has a regression test that fails on main's code (checked by `scripts/ra-day/verify.sh old`).

## What changed

| Fix | Files | Test |
|---|---|---|
| A Sync or outside write that lands while you type is merged into the unsaved text, not overwritten. The editor remembers each note's last on-disk text and merges an outside change against it, line by line. Reworked in review (below): editor saves only replace that text, and same-line edits on both sides are a conflict kept as a copy. | `src/noteEditors.ts`, `src/editor/merge3.ts`, backend save | `src/reloadPlace.test.ts`, `src/saveMerge.test.ts`, `src/editor/merge3.test.ts`; `scripts/test-ra-day.mjs` part 2 |
| A canvas, base or drawing drawn in a pane that is not active no longer takes focus, which used to make that pane the active one after a restart. | `src/shell/pane.ts` | `scripts/test-ra-day.mjs` part 1 (canvas and base) |
| Closing the window remembers the workspace first (carets, scroll, panes); a Tauri close gives no `beforeunload`, so a caret moved since the last tab change was lost. | `src/quitFlush.ts`, `src/main.ts` | `src/saveLoss.test.ts` |
| Typing `$$` on the line above the closing `$$` that Enter wrote steps onto it instead of leaving a stray `$$` (narrowed in review to that tracked closer). | `src/editor/mathPair.ts` | `src/editor/mathPair.test.ts`; `scripts/test-ra-day.mjs` part 3 |
| Hotkeys fall back to the physical key only when the layout gives no Latin letter or digit, so AZERTY's Ctrl+Z no longer closes the tab. The hotkey recorder uses the same rule (review). | `src/commands.ts` | `src/commands.test.ts` |

`scripts/test-ra-day.mjs` is added to `npm test`.

## Review r1 (REVIEW_RA_r1.md, verdict FAIL at 9a9099a): what changed

### Blocker 1: an outside save that reached disk before Grove's own save was overwritten

The watcher waits for 100 ms of quiet and the save delay is 300 ms, so another editor's save landing ~250 ms after the last key was written over by Grove's ordinary, unconditional save. The reload then read Grove's own bytes. A slow reload could also overlap a new autosave. The notes had understated this as "a write already in flight".

- **Backend (`vault.rs` `write_note_based`, `lib.rs`, `write_dispatch.rs`):** `write_note` takes an optional `base`, the text the editor last read or wrote. With it, the note is replaced only while it still holds that text, compared in editor form (BOM and CRLF ignored; the file keeps its own). The new bytes are published with `RENAME_EXCHANGE` and the displaced file is checked again, so another writer's replace that lands between the check and the publish is put back, not lost. Otherwise nothing is written and the error `note-changed-since-read` carries the text on disk. A file system without `RENAME_EXCHANGE` (EINVAL, ENOSYS, EOPNOTSUPP) fell back to the plain replace after the check, so saves never stopped working there. Review r2 replaced that fallback, the rollback and the missing-note path (below), because each could still replace a version it had not compared.
- **Editor (`noteEditors.ts`):** every ordinary save sends `base`. A refused save merges the text it got back into the editor and writes again (up to 4 times, then the usual retry backoff). Merges are serialized per note, so a reload and a refused save cannot both act on one outside version. A reload whose read overlapped one of this page's own saves reads again instead of merging a stale read (which would have taken the merge back).
- **Mock vault (`mock/backend.ts`):** applies the same base check, so the browser tests exercise it.

### Blocker 2: concurrent edits could produce a third value, or apply a change twice

- **`editor/merge3.ts`:** the merge works in whole-line hunks against the base:
  - only the outside side changed a hunk: it is applied, mapped past the typing;
  - both sides made the same change: it is applied once (a task ticked on both sides is `[x]`, never `[xx]`);
  - both sides changed the same lines differently: a conflict. The editor keeps its own lines and nothing of that hunk is applied, so no line is a mix ("Meet at 91") and front matter is always one side's value.
- **Conflicts:** before the outside version is taken as the disk text (and so before any save can replace it), the whole outside version is written as `<note> (conflicted copy YYYY-MM-DD HHmm).md` next to the note, through the normal create path, so the file list shows it, and a notice names it. If that copy cannot be written, the disk text is not updated, so the next save is refused again and the merge runs again. Non-conflicting hunks from the outside are still merged.
- **Undo and redo:** the merge stays out of undo, as reloads did. A test checks that undo and redo across a dirty merge act on the typing only, and that the bytes on disk afterwards include the synced line.

### Should-fix

- **Math:** the `$$` step-over no longer reads the lines around the caret. It steps only onto the closing `$$` that Enter in `$$|$$` wrote. That closer is tracked through the typing of the body (`blockCloser` state field) and dropped once that line changes or the caret goes past it. On the blank line between two finished blocks, `$` starts a formula again. Tests cover adjacent blocks, a block written with Enter followed by a second block, and a hand-typed closer. A closer typed by hand before this round is no longer stepped onto; there `$` behaves as on main.
- **Hotkeys:** `pressKey` names a press for both the recorder (`hotkeyFromEvent`) and the dispatcher:
  - a Latin letter or digit is the layout's own key;
  - a character produced with Shift or Alt is named by its physical key;
  - another layout key (`з`, `ü`) keeps its name, with the physical key as the dispatcher's fallback.

  The test records nine presses (AZERTY with and without Shift, US Shift+/, Russian with and without Shift, German ü, macOS Alt+P, Ctrl+Shift+1), binds each recorded hotkey and replays the same press. It also checks that AZERTY Ctrl+Shift+Z never runs a Ctrl+Shift+W binding.
- **Browser test (`scripts/test-ra-day.mjs`):**
  - The sync part no longer calls `reload` after the mock write. The outside save lands between two keys with no watcher event at all; the test checks the file and the editor, then delivers the late watcher event and checks that nothing changes.
  - A same-line conflict must keep the typed line whole, put the phone's version in a copy, show the copy in the file list, and show a notice.
  - New part 4 uses real pointer events:
    - a heading's fold arrow, which only shows on hover: hidden elsewhere, shown on hover, click folds, click unfolds;
    - a right-click file menu, open as soon as the right-click is handled (no wait), and closed with Escape;
    - a canvas card dragged 120 px, which follows the pointer and is saved in the `.canvas` file.
- **`scripts/ra-day/verify.sh`:**
  - `set -o pipefail`; the Vitest exit status is kept rather than `tail`'s.
  - Each old-code run must fail on its named test with an `AssertionError`. Any other failure (a load or startup error) is reported as "FAILED FOR ANOTHER REASON" and fails the script.
  - The review's fixes are checked against 9a9099a, the round's own fixes against main.
  - The math test now builds its state from the existing `mathPairs` export, so the old `mathPair.ts` loads and fails on the assertion.

### Also found while fixing

- `write_dispatch.rs` unpacks `write_note`'s arguments by name, so `base` had to be added there too. Without it the backend would have ignored the base; the compiler caught the call.
- The older tests that checked an editor save's exact `writeNote(path, text)` arguments now check the path and text only: 44 assertions across 5 files. The base is asserted in `saveMerge.test.ts` and `reloadPlace.test.ts`.
- Two tests from the first pass asserted that a one-line note changed on both sides contains both texts. They now assert the conflict: the typing is kept whole and the disk text is kept as a copy (`saveLoss.test.ts`, `readOrdering.test.ts`).

### Checked in the real app (debug build of this branch, private headless sway)

- **Burst of typing, then another program atomically replaces the note** 150, 250 and 280 ms after the last key, adding a line under another heading: the synced line and the typing were both on disk each time, and there was no conflict copy.
- **The same at 150 and 250 ms with main's release build** (focus put in the note first): the synced line was lost both times.
- **Typing at the end of a line while another program changes that same line:** the typed line stayed whole on disk; the other version was in `Compost (conflicted copy 2026-12-08 1246).md`, which appeared in the file list, with the notice on screen.

## Review r2 (REVIEW_RA_r2.md, verdict FAIL at 4907269): what changed

Every item has a regression test that fails on 4907269's code (`scripts/ra-day/verify.sh old`, the "Review r2" checks).

### Blocker 1: a rollback could unlink a newer outside save

*Superseded in r3: the rollback and its use of file recovery were removed (see r3, blocker 2).*

- **Production code:** `vault.rs` `roll_back`.
- **What it does now:** the rollback exchanges the other writer's file back in, then checks what came out:
  - Grove's own bytes are dropped.
  - Any other file is a newer outside save that replaced Grove's bytes after the publish. It goes back on the path in turn, and the older outside version it superseded is kept in file recovery (`history::preserve`, through a closure `lib.rs` passes in).
  - It gives up after six rounds, or when an exchange fails. Before reporting, it keeps the other version that is still at the temp name in file recovery, because the next vault open sweeps temps.
  - The editor gets the newest version to merge.
- **Test:** `an_editor_save_rollback_keeps_a_newer_outside_save_that_replaced_its_bytes` uses `before_rename` to land B after the check and `after_publish` to land C over Grove's bytes before the rollback. The note ends as C, B is in file recovery, and no temp is left. On the old function the note ended as B ("left: Some(\"B\")").

### Blocker 2: note text could be read as a restore conflict

- **Production code:**
  - `vaultWrite.ts` `changedSinceRead`, and `isDiskConflict` in both `vaultWrite.ts` and `fileRecovery/restore.ts`. Both now read only the start of the reply (`startsWith`), never the note text after it.
  - `restore.ts` `couldNotPreserve` reads only the first line.
  - `noteEditors.ts` `write` classifies the ordinary refusal first.
- **Test:** `saveMerge.test.ts` "an outside version that contains the reply words is still merged". The other writer's text contains both reply words, and the merged text must reach disk. On 4907269 (`noteEditors.ts` and `vaultWrite.ts`) the typing never reached disk.

### Blocker 3: the fallbacks replaced the note unseen

*Extended in r3: the last no-replace fallback is an exclusive create, and an interrupted move aside is recovered on the next open.*

- **Production code:** `vault.rs` `create_for_save` and `replace_moving_aside`. In `fsutil.rs`: `move_noreplace`, `aside_path`, `exchange_refused`, and the test hook `refuse_exchange`.
- **A missing note** (when read, or gone at the exchange) is created with `publish_noreplace`: only while nothing is there. A file created meanwhile is left alone and its text returned for merging.
- **Without `RENAME_EXCHANGE`** (EINVAL, ENOSYS, EOPNOTSUPP):
  - the note is renamed aside to a hidden `.grove-aside` name that `sweep_temps` never removes, and the moved file is checked;
  - if it is the base, the new bytes are published only while the path is free, and a file created meanwhile wins and is returned;
  - if it is not the base, it is moved back only while the path is free; if a third version got there, the moved one goes to file recovery.
- **Tests:**
  - `an_editor_save_creates_a_missing_note_only_while_it_is_still_missing`: the old function overwrote the note a sync client created ("left: None").
  - `without_rename_exchange_an_editor_save_still_replaces_only_its_base`: it also checks that the BOM and CRLF are kept. The old fallback overwrote "theirs".

### Blocker 4: queued saves and link rewrites wrote unconditionally

- **Production code:**
  - `vaultWrite.ts`: a queued note record keeps `base`, through `noteRecord`, `takeNote` (a new page reading the stored queue), `preserveAccepted` and the dirty capture.
  - `noteEditors.ts` `snapshot()` gives each dirty note's base.
  - The replay uses the new `writeOverBase`: write over the base; if refused, merge with `merge3` in editor form, keep a conflicted copy where lines conflict, and write again over what it found.
  - `fileOps.ts` `updateNoteText(ws, path, next, base)`: a note that is not open is written over `base`, and a refusal goes through `writeOverBase`. The base comes from `links/update.ts` (the text the rewrite was computed from) and `shell/backlinksView.ts` (the text read for "Link mention").
  - The copy for these writers comes from `setConflictCopier`, which `main.ts` sets to the workspace's `keepConflictCopy`, so it shows in the explorer, plus a notice.
- **Tests (`src/replayBase.test.ts`, new):**
  - a queued save merged after an outside edit;
  - a conflicting replay that keeps the queued lines and makes a copy;
  - the base surviving the switch's page reload (from the editor's snapshot, through localStorage, to a new module instance);
  - a link update on a closed note, merged and then conflicted.
- **Other test changes:** `links/update.test.ts` asserts the base passed along. Its other seven assertions take any string for it.

### Should-fix

- **Copy names:**
  - `fileOps.ts` `keepConflictCopy` skips a name the backend refuses ("already exists") and tries the next free one, up to 50.
  - The fallback copier in `vaultWrite.ts` (no page) does the same.
- **Hotkey precedence:**
  - `commands.ts` `handleKeydown` tries the key as typed first again, as main did, then the recorder's name, then the physical key.
  - With Ctrl+Shift+? and Ctrl+Shift+/ both bound, the ? binding wins; with only the / binding, the press still runs it.
  - AZERTY's Ctrl+Z still never runs a Ctrl+W binding.
  - Test: `commands.test.ts` "with both Ctrl+Shift+? and Ctrl+Shift+/ bound".
- **`verify.sh`:**
  - Every swapped file is restored by an EXIT/INT/TERM trap.
  - A swap that cannot read the old file, or leaves the file unchanged, stops that check as a failure.
  - Vitest runs only the named test (`-t`). Every failed test it reports must be that one, and an `AssertionError` must be present.
  - A browser check must fail with an `AssertionError` whose message names the check.
  - The Rust checks put 4907269's `write_note_based` into today's `vault.rs` and run each new test by its exact name, which must be the one failure.

### Checked in the real app (debug build of this branch, private headless sway)

Real key presses through `vinput.py` at 40 ms a key, into Notes/Compost.md in the test vault. "Outside save" means another program wrote a file and renamed it over the note, as Sync does.

| Case | Result |
|---|---|
| Outside save 250 ms after the last key | The synced line and the typing were both on disk. |
| Outside save 150 ms after the last key, with the text "note-changed-on-disk note-changed-since-read" | Both were on disk. Later typing saved too, so nothing was left without a pending save. |
| The same line changed on both sides | The typed line was kept. One "Compost (conflicted copy 2026-12-08 1440).md" held the outside line, showed in the explorer at once, and the notice named it. |

The app, the input daemon and sway were stopped afterwards.

### Nit

`S1208_RA_FINDINGS.md` finding 1 now describes the current mechanism (line merge, base on every computed write, the exchange, create and no-exchange paths) and what it does not cover. The old character-merge text is gone. Known gaps below are updated to match.

## Review r3 (REVIEW_RA_r3.md, verdict FAIL at aced35b): what changed

The review asked for simpler, fail-safe save paths rather than another rollback layer, so r2's rollback is gone instead of being extended. Every item has a regression test that fails on aced35b's code (`scripts/ra-day/verify.sh old`, the "Review r3" checks).

### Blocker 1: the last no-replace fallback could replace a file that appeared meanwhile

*Superseded in r4: the exclusive create below was removed; with neither primitive the publish is refused.*

- **Production code:** `fsutil.rs` `publish_without_noreplace` and the new `create_exclusive`.
- **What it does now:** with neither `RENAME_NOREPLACE` nor hard links, the bytes are written into a file created with `O_EXCL`, synced, and checked to still be the file at the path. Nothing is renamed onto the path any more. This one function is behind every no-replace publish: creating a missing note in an editor save, `create_note` (which conflict copies use), the move-aside path, and `move_noreplace`.
- **Test:** `fsutil::tests::the_last_no_replace_fallback_never_replaces_a_file_that_appears_meanwhile`. With both primitives refused, a "last-resort" step hook creates the destination just before the last step, for a publish and for a move. On aced35b's function, with the hook at the same point (just before its rename), the file was replaced.

### Blocker 2: the rollback kept only one displaced version, and a failed preserve left one in a swept temp

- **Production code:** `vault.rs` `write_note_based`; in `fsutil.rs`, `publish_exchange_aside` and `keep_as_copy`; in `lib.rs`, `WriteOutcome::Kept`. r2's `roll_back` and its file-recovery closure are removed.
- **What it does now:**
  - The new bytes are staged at an `.grove-aside` name. After the exchange, that name holds exactly the file that was on the note's path. Aside names are ignored like temps, but the sweep never removes them.
  - If that file is the base, it is removed. If not, another writer replaced the note in the instant between the check and the exchange. Its file is then moved, bytes untouched, to "<note> (conflicted copy <date time>).md" with no-replace semantics and numbered names if taken. The save stays.
  - Nothing is swapped back, so outside saves that land later are on the path, and Grove takes nothing more off it. There is only ever one displaced version, and it never depends on file recovery or its size limit.
  - The reply is `note-saved-other-kept\n<copy>`. The editor counts it as saved, refreshes the file list and shows a notice naming the copy. A replay and a link update count it as done.
- **Tests (`vault.rs`):**
  - `an_editor_save_keeps_every_version_it_displaces_while_more_saves_race_it`: B before the exchange, C after it, and D at the "rollback" step. On aced35b's code with the step hook, B was lost.
  - `a_displaced_version_is_kept_byte_for_byte_whatever_its_size_or_encoding`:
    - a 3 MiB version: aced35b's file recovery refused it, it stayed at a `.grove-tmp` name, and the restart swept it;
    - a Latin-1 version: aced35b kept it decoded with U+FFFD and unlinked the original.
  - `a_crash_right_after_the_exchange_loses_no_version`: on aced35b the displaced version sat in a temp the restart swept.
  - `an_editor_save_keeps_a_replace_that_lands_after_its_check_as_a_copy`: the copy is listed straight away.
- **Frontend tests:**
  - `saveMerge.test.ts` "a save the backend wrote beside another writer's copy is done": on aced35b it was retried as a failure.
  - `replayBase.test.ts` "a replay the backend wrote beside another writer's copy is acknowledged".

### Blocker 3: a crash after the move aside left the note missing

*Changed in r4: recovery only takes asides this machine made, and tells Grove's placeholder or draft from a version by a seal in the name (see r4, blocker 2).*

- **Production code:**
  - `fsutil.rs` `move_aside`. The aside name is first created with `O_EXCL`, so the rename onto it only ever replaces Grove's own empty placeholder.
  - `fsutil.rs` `recover_asides`, called by `Vault::open` right after the temp sweep and before the index scan. For every aside left by a process that is gone:
    - if the note's path is free, the aside goes back (no-replace);
    - if the note holds the same bytes, or the aside is an empty placeholder, the aside is removed;
    - otherwise it is kept as a conflicted copy.
- **Test:** `a_crash_after_moving_a_note_aside_is_undone_on_the_next_open`. The real save stops at the `AfterAside` crash point, then the vault restarts:
  - without a new note, the note is back with its bytes and listed;
  - with a note a sync client created meanwhile, that note stays and the old one is a copy.

  On aced35b the note stayed missing.

### Should-fix

- **Opaque bytes:**
  - `editor_form` returns `None` for bytes that are not UTF-8. Such a file is never the base and is never decoded: it is moved as it is, to a copy or back to its path.
  - Only valid text goes to the merge. A non-UTF-8 note on the path comes back as an error, not a lossy merge.
- **`verify.sh`:**
  - `backup` stops a check if the copy fails, before anything is changed.
  - `restore` keeps the files it could not put back on its list, fails the run, and the EXIT trap exits 3.
  - The Rust checks now go through `scripts/ra-day/old-rust.py`. It puts back only the fixed function (with today's test hooks at the same points), or for the save it also drops the recovery call, and refuses to run if any anchor is missing or nothing changed.

### Nit

`S1208_RA_FINDINGS.md` finding 1 now states the guarantee as it holds:
- what "only while" means with and without `RENAME_EXCHANGE`;
- that there is no atomic compare-and-swap, so what lands in the instant before a save is kept as a copy rather than prevented;
- the moment the note is away on file systems without exchange;
- the shared-folder case for recovery.

## Review r4 (REVIEW_RA_r4.md, verdict FAIL at 5d3f0e2): what changed

As the review suggested, the risky fallback was removed and an unsupported file system is refused, rather than adding recovery for half-written files. Every item has a regression test that fails on 5d3f0e2's code (`scripts/ra-day/verify.sh old`, the "Review r4" checks).

### Blockers 1 and 3, and the receipt: the exclusive-create fallback is gone

- **Production code:**
  - `fsutil.rs` `publish_without_noreplace`: a hard link, or else a refusal (`Unsupported`). `create_exclusive` is removed.
  - In `vault.rs`, `replace_moving_aside` stages the new bytes first through the new `fsutil::stage_noreplace`, which moves the staged temp no-replace to a second temp name. That proves the folder can publish without replacing before the note is moved. `publish_staged` then publishes it.
- **What it does now:** every publish onto a note's path or a copy's path is an exchange, `RENAME_NOREPLACE` or a hard link. Each puts a finished, synced file there in one step, and each keeps the staged inode.
  - Blocker 1: no file is visible on a path before its bytes are in.
  - Blocker 3: no move copies bytes or deletes a source after a check that an in-place rewrite could pass. A move is a rename, or a hard link and then dropping the old name of that same inode.
  - The receipt: the receipt is the published file's metadata.
  - On a file system with neither primitive, a based save, the creation of a missing note and `create_note` are refused with an error, and nothing is moved or created. The editor keeps the typing unsaved and shows its save-failure notice.
- **Tests:**
  - `vault::tests::without_an_atomic_no_replace_publish_a_save_is_refused_and_the_note_left_whole`. Exchange, `RENAME_NOREPLACE` and hard links are all refused. A step hook stops Grove (a panic) where 5d3f0e2's exclusive create had made the note's path visible before writing to it, then the vault restarts. On 5d3f0e2 the note was empty on its path and its text only in a conflicted copy. Now the save and the missing-note create are refused, and the note is whole.
  - `fsutil::tests::a_move_that_cannot_be_published_atomically_keeps_its_source`. Another writer truncates the destination in place after Grove's bytes are in. On 5d3f0e2 the move succeeded and deleted the only intact source.
  - `fsutil::tests::a_no_replace_publish_receipt_describes_the_file_at_the_path`. On 5d3f0e2, the inode in the receipt was the temp's.
  - Main's `create_falls_back_when_the_filesystem_refuses_noreplace` expected a create with neither primitive to succeed through main's check-then-rename. It now expects the refusal. `create_fallback_never_overwrites_an_existing_file` accepts the refusal as well as "already exists".

### Blocker 2: recovery needs proof that an aside is abandoned

- **Production code:** `fsutil.rs`:
  - `aside_path` names are now `.{note}.{machine}.{seal}.{pid}.{nanos}.grove-aside`. `machine` is `machine_tag()`: 8 hex digits of a hash of `/etc/machine-id`, else the D-Bus machine id, else the host name. `seal` is `seal()`: 48 bits of FNV-1a of the bytes Grove first puts at that name.
  - `move_aside` writes a placeholder unique to the aside, so its seal never matches a note.
  - `recover_asides` leaves any aside whose machine is not this one (`Recovered::Left`). On this machine it still waits until the process is gone. An aside whose bytes match its seal is Grove's own placeholder or unexchanged draft, and is removed. Any other aside is a version set aside: it is put back, removed if equal to the note, or kept as a copy, and a failed move leaves it in place.
  - The rule that removed an empty aside is gone.
- **Test:** `vault::tests::recovery_takes_only_asides_it_can_prove_abandoned_and_tells_its_own_bytes_from_a_version`:
  - another machine's empty placeholder next to a newer synced note: left alone (5d3f0e2 removed it, the reviewer's race);
  - an empty note set aside with a new note on its path: kept as an empty copy (5d3f0e2 removed it);
  - a draft that never went in: removed, with no copy;
  - a placeholder whose note was deleted since: removed, and no note is created.

### Should-fix: `verify.sh` keeps its backups

- The swap helpers moved to `scripts/ra-day/swap-lib.sh`, which `verify.sh` sources.
- `restore` stops the whole run at the first file it cannot put back (exit 3). It drops a copy only after putting it back.
- `backup` refuses while an earlier copy of the same file is still waiting, so a saved original is never overwritten.
- **Test:** `scripts/ra-day/test-swap-lib.sh`. One check's restore cannot write the file (read-only), and a later check swaps the same file again. With 5d3f0e2's helpers the run went on ("WENT ON") and the saved original was replaced by old code.

### Nit

- `S1208_RA_FINDINGS.md` finding 1 now states the guarantees as they hold. It covers:
  - every publish is one step with a finished file;
  - the refusal on file systems with neither primitive;
  - recovery only by the machine that made an aside;
  - writers that rewrite a note in place across a save;
  - a crash loses an unsaved draft;
  - seals are a hash.
- The helper comments in `fsutil.rs` (`publish_noreplace`, `move_noreplace`, `on_step`) and `write_note_based` no longer describe the removed fallbacks.

## Review r5 (REVIEW_RA_r5.md, verdict FAIL at 25c1a0c): what changed

Every item has a regression test that fails on 25c1a0c's code (`scripts/ra-day/verify.sh old`, the "Review r5" checks).

### Blocker: a refused save was discarded by a normal close

- **Production code:**
  - `quitFlush.ts` `bindCloseFlush` takes `confirmUnsaved`, and `flushUntilClean` now says whether the flush finished clean.
  - `main.ts` adds `confirmCloseUnsaved`, which passes that question to the close handler.
  - `noteEditors.ts` adds `unsavedPaths()`.
- **What it does now:** a close still flushes and retries until the 2-second deadline. If a save is still failing or unfinished then, Grove asks with its own dialog: "Close without saving?", naming the unsaved notes, with "Keep open" and a red "Close without saving".
  - Keep open, or the dialog dismissed: the window stays, the typing stays in the editor, and the saves keep retrying on their backoff. The next close tries again and asks again.
  - Only "Close without saving" destroys the window.
  - A close whose saves finish clean does not ask.
  - This covers every refusal: a file system with neither `RENAME_NOREPLACE` nor hard links, a note name too long for an aside name, and any other save error (a full disk, a read-only folder). Before, main destroyed the window after the deadline in all of these.
- **Tests (`saveLoss.test.ts`):**
  - "a save the backend refuses every time is not discarded by a normal close". It uses the real `NoteEditors` and `flushOpenSaves`, with the backend rejecting every write with r4's refusal error. On 25c1a0c the window was destroyed with the typing unsaved. Now it asks, keeps the window and the typed text, asks again on the next close, and closes only on "Close without saving". It also checks that `main.ts` passes its dialog, with "Keep open".
  - "a close whose saves finish clean does not ask".
  - The existing check that `main.ts` passes `rememberWorkspace` now allows the extra argument.

### Should-fix: recovery when ownership cannot be established

- **Production code:** `fsutil.rs` `recover_asides`, and the new `claim_path`.
  - Before judging an aside, recovery moves it no-replace to a name of its own process, keeping the machine tag and seal, and reads only the file that move took.
  - A writer wrongly taken for dead (a cloned machine id, another pid namespace) that moves its note into its aside meanwhile puts it at the old name. Recovery never removes that name. (Review r6 found one exception: without `RENAME_NOREPLACE`, the claim's hard-link fallback unlinked the old name by name. The r6 section covers the fix.)
  - The only files recovery deletes are ones it holds under its own name: a placeholder or draft whose seal matches, or a version equal to the note.
- **Documentation:** the findings list the supported shared setups:
  - supported: distinct machine ids, each Grove seeing its own processes;
  - not supported for automatic recovery: cloned machine ids, containers that share a machine id but not a process list, and tag collisions. There, a live save's note can be put back or kept as a copy mid-save, but not deleted.
- **Test:** `vault::tests::recovery_never_removes_a_note_that_a_writer_it_takes_for_dead_moves_in_meanwhile`. A step hook right after recovery reads the aside moves the "other Grove's" note into it. With 25c1a0c's recovery (the same hook at the same point), the note was deleted.

### Should-fix: asides from earlier builds

- **Production code:**
  - `recover_asides` reports any `.grove-aside` file it cannot parse as `Recovered::Unrecognised`, and leaves it.
  - `Vault::open` logs where it is and how to recover it by hand.
  - The findings give the same steps.
- **Test:** `vault::tests::an_aside_from_an_earlier_build_is_left_and_reported`. 25c1a0c returned nothing for it.

### Should-fix: in-place writers

The findings now say plainly that writers which rewrite a note in place across a save are not safe, and that the guard is for rename-based savers. Keeping the displaced file as a recoverable version is left as a follow-up, as the reviewer suggested. No code changed for this.

### Checked in the real app (debug build of this branch, private headless sway, real keys and clicks)

- A note with a 200-byte name ("Long name xxx….md") was made in the test vault on tmpfs, where names stop at 255 bytes. It fits main's temp names but not an aside name, so every save of it is refused.
- Opened by a click in the explorer, typed " Typed before closing." with real keys. The save failed with "Couldn't save … File name too long. Grove will keep trying." The file on disk was unchanged.
- Closed through the compositor, the same close-requested path as the window X and Alt+F4. After the deadline the dialog "Close without saving?" named the note, with "Keep open" and "Close without saving".
- Clicked "Keep open": the window stayed and the typed text was still in the editor.
- Closed again: it asked again. Clicked "Close without saving": the window closed.
- On the next start, the workspace reopened that note without the discarded text, as chosen. Typing into it and closing asked again.
- The long-named note was then removed. In "Inbox/Idea 4 - Compost.md", typed " R5 clean close." and closed: no dialog, the window was gone 110 ms after the close request, and the text was on disk.
- No temp or aside file was left. The app, the input daemon and sway were stopped.

### Nit: durability scope

The findings now tie "one step with a finished file" to what another program, or Grove after a stopped process, finds on the path. That is not a power-loss guarantee: the exchange and the no-replace publish do not all sync the folder afterwards. No code changed for this.

## Review r6 (REVIEW_RA_r6.md, verdict FAIL at f04e450): what changed

Every item has a regression test that fails on f04e450's code (`scripts/ra-day/verify.sh old`, the "Review r6" checks).

### Blocker: a key typed during the close drain was discarded

- **Production code:**
  - `quitFlush.ts` `bindCloseFlush` takes `stillPending`.
  - `main.ts` passes `() => savesPending(ws.editors)`, the same check a vault switch uses: notes, canvases, drawings, settings and the handoff.
- **What it does now:** after the drain finishes clean, and right before the window is destroyed, the close asks whether anything is still waiting.
  - If so, it flushes again, up to three more drains.
  - If something is still waiting after that, or a drain fails, the user gets the "Close without saving?" dialog.
  - The check and the `destroy()` call run with no await between them, so no key can land between the check and the *request*. The native window goes away later, and the page took input until then; review r7 found that gap, fixed in the r7 section.
- **Test (`saveLoss.test.ts`):** "a key typed while another save holds the close is saved before the window closes".
  - The close starts with a canvas save held, so the note flush finishes clean. Then a key is typed and the canvas save is released 50 ms later, inside the note's 300 ms save delay.
  - On f04e450 the window was destroyed and the key never written. Now the key is written before `destroy()`, without a dialog.
  - The test also checks that `main.ts` passes `savesPending(ws.editors)`.

### Should-fix: a failed `destroy()` latched the close

- **Production code:** in `quitFlush.ts`, a rejected `destroy()` clears the close latch, so a later close request starts over.
- **Test:** "a close whose window could not be destroyed can be tried again". On f04e450 the second request reused the rejected promise and `destroy()` ran once.

### Should-fix: the claim's hard-link fallback

- **Production code:** `fsutil.rs` gains `claim_move`, used by `recover_asides` to claim an aside.
  - It uses `RENAME_NOREPLACE` where it works.
  - Where that is refused, it does a plain rename onto the fresh claim name once nothing is there. Only this process makes names with its pid.
  - It never uses a hard link followed by an unlink of the old name by name.
- **Test:** `vault::tests::recovery_without_rename_noreplace_claims_an_aside_in_one_step`. `RENAME_NOREPLACE` is refused, and a "linked" step between a link and its unlink moves the other Grove's note into the aside name. On f04e450's recovery, which claimed with `move_noreplace`, the unlink removed the note.
- **Findings:** the claim is now described as one rename. Restoring a claimed aside or keeping it as a copy may still use a hard link, but only from the claim name, which no other process writes.

### Nit

The `QUIT_FLUSH_MS` comment now says the 2 seconds are for the automatic drain. After that, the window may stay open for the user's decision.

### Checked in the real app (debug build of this branch, private headless sway, real keys and a real drag)

- The test vault had "Inbox/Idea 4 - Compost.md" and the "Week board" canvas side by side.
  - Dragged a canvas card, clicked into the note and typed " R6 typed then closed." at 40 ms a key. Then closed through the compositor about 200 ms after the last key, inside the note's save delay.
  - There was no dialog and the window was gone 29 ms later. The typed text and the moved card were both on disk.
- Reopened the app and typed a long line at 40 ms a key, closing 0.8 s into it, while keys were still arriving.
  - There was no dialog and the window was gone 28 ms later. The note on disk ended with "Keys still comi", everything typed up to the close.
- No `.grove-tmp` or `.grove-aside` file was left behind. The app, the input daemon and sway were stopped afterwards, including a leftover input daemon from an earlier round.
- The exact race, where a key lands after the note flush and before a held canvas write finishes, is milliseconds wide and could not be triggered by hand. The new Vitest test covers it.

## Review r7 (REVIEW_RA_r7.md, verdict FAIL at e5f61aa): what changed

Every item has a regression test that fails on e5f61aa's code (`scripts/ra-day/verify.sh old`, the "Review r7" checks).

### Blocker: input between the destroy request and the native destruction

- **The gap:** `destroy()` only sends a request. The native window goes away later, and the page took keys until then. An edit made in that gap came after the last check for unsaved text, and its save never ran.
- **Production code:**
  - `noteEditors.ts`: `freeze()` returns a thaw function. While any freeze is open:
    - no edit is applied, through an editor on screen (its transaction is dropped, and CodeMirror puts back what the browser changed) or through `change`;
    - text from disk (`userEvent: "external"`) is still taken.
  - `quitFlush.ts`:
    - `bindCloseFlush` takes `freeze`. It freezes after the first drain and before the last pending check, and stays frozen through `destroy()` and after it.
    - It thaws before the "Close without saving?" dialog. If the user discards, it freezes again before destroying. It also thaws when `destroy()` fails.
    - New `blockInput(target)`: capture-phase listeners that cancel `keydown`, `keypress`, `beforeinput`, `paste`, `cut`, `drop`, `pointerdown`, `mousedown` and `contextmenu` before any handler sees them. Canvases, drawings and settings fields take input outside the note editors, so they are covered too.
  - `main.ts`: `freezeForClose()` freezes `ws.editors` and blocks input on `window`, and is passed to `bindCloseFlush`.
- **Tests (`saveLoss.test.ts`):**
  - "editing stays frozen while the window waits for its native destruction":
    - It holds the `destroy()` request open, then makes an edit through `change` and through an editor's dispatch.
    - Neither is applied and nothing is unsaved, while text from disk is still taken.
    - Then the destroy fails: editing comes back and the next edit is unsaved as usual.
    - It also checks that `main.ts` passes `freezeForClose`, which freezes the editors and blocks `window`'s input.
    - On e5f61aa the edit made after the request was applied and left unsaved.
  - "a close blocks the page's own input until it is thawed": blocked events reach no handler and have their default prevented; after the thaw they pass. On e5f61aa there is no `blockInput`.

### Should-fix: the drain's deadline

- **Production code:** `quitFlush.ts`: the deadline is set once, at the close request. Every pass of the drain shares it, so the automatic drain is at most `QUIT_FLUSH_MS` (2 s) in all. The comment says so.
- **Test:** "every pass of the close drain shares one deadline". Each flush takes 1.5 s and a second pass is needed. At 2 s the dialog is asked and the window is not destroyed. On e5f61aa the second pass got a fresh 2 s and the window was destroyed at 3 s.

### Should-fix: the claim's lookup

- **Production code:** `fsutil.rs` `claim_move`, in the fallback without `RENAME_NOREPLACE`, renames only when the lookup of the claim name says "not found". Any other error (EIO, EACCES) stops the claim, and the aside is left. The lookup is `claim_lookup`, which tests can make fail.
- **Test:** `vault::tests::a_claim_whose_target_cannot_be_looked_up_leaves_the_aside`. `RENAME_NOREPLACE` is refused and the lookup fails with EIO: the result is `Left` and the aside is untouched. On e5f61aa's `claim_move`, run with the same hook by `old-rust.py claim-lookup`, the failed lookup counted as "nothing there", the aside was claimed and then removed.

### Nit

The r6 section and the findings now say the r6 check ran just before the destroy *request*, not before the window was gone. The findings describe the r7 freeze.

### Checked in the real app (debug build of this branch, private headless sway, real keys and clicks)

- **Ordinary close:** typed " R7 close." in "Inbox/Idea 4 - Compost.md" at 40 ms a key, then closed through the compositor 0.6 s later, inside the save delay.
  - There was no dialog, and the window was gone 138 ms after the close request.
  - The text was on disk.
- **The dialog thaws editing:** a note with a 200-byte name on tmpfs, whose every save is refused, as in r5.
  - Typed " Before close." and closed. "Close without saving?" came up and took the click on "Keep open", so input was not blocked for the dialog.
  - Then clicked into the note and typed " Typed after Keep open.". It appeared in the editor, so the freeze had thawed.
  - Closed again: the dialog came back. "Close without saving" closed the window, and the file kept its old text, as chosen.
- **Not reproduced by hand:** the gap between the destroy request and the native destruction lasts only milliseconds, so typing in it could not be done by hand. The new Vitest test covers it by holding the request open.
- **Clean-up:** the long-named note was removed, and no `.grove-tmp` or `.grove-aside` file was left. The app, the input daemon and sway were stopped.

## Review r8 (REVIEW_RA_r8.md, verdict FAIL at dee154f): what changed

Every item has a regression test that fails on dee154f's code (`scripts/ra-day/verify.sh old`, the "Review r8" checks).

### The edit gate (both blockers, and the IME should-fix)

r7's freeze covered the note editors and a late-added input blocker. It missed three things:
- A drag already in progress finished on its own window `pointerup` listener.
- The command registry's capture listener ran before the blocker.
- An IME commit reached a canvas card or a settings field.

r8 replaces that freeze with one edit gate:

- **Production code:**
  - `editGate.ts` (new). It holds:
    - the gate (`freezeEdits`, `editsFrozen`);
    - the drag registry (`trackGesture`, `cancelGestures`);
    - `installInputGuard`. This is a permanent capture listener that does nothing while the gate is open. While it is shut, it stops `keydown`, `keyup`, `keypress`, `beforeinput`, `input`, the composition events, clipboard, drag-and-drop, pointer down, move and up, mouse and click events, wheel and touch, before any other handler. Wheel and touch stay passive, so scrolling never waits for script.
    - `freezeInSteps`, which undoes the steps already taken when a later one throws.
  - `inputGuard.ts` (new) installs the guard on `window`. It is `main.ts`'s first import, so the guard is the first listener there, ahead of the command registry and every view.
  - `quitFlush.ts` `freezeForClose()`, in order:
    1. Blurs the focused field. This ends an IME composition there and commits it while edits are still taken, so the last check sees it and the drain saves it.
    2. Shuts the gate.
    3. Cancels every drag in progress, as a pointercancel would.
    - `main.ts` passes it to `bindCloseFlush`. r7's `blockInput` is gone.
  - Where edits become pending saves, edits are refused while the gate is shut:
    - **Note editors:** `NoteEditors.freeze` is now the gate.
    - **Canvases:** `changed` redraws what was accepted instead of taking the edit.
    - **Drawings:** `changed` remounts the last accepted text.
    - **Settings:** `set`, `setHotkeys` and `setPropertyType` refuse.
    - **Commands:** `run` and `handleKeydown` do nothing.
    - These catch an edit from work already running (an async completion) as well as from input.
  - `shell/dom.ts` `dragPointer` registers each drag's cancel in the gate's drag registry.
- **Tests:**
  - **Browser:** `scripts/test-close-freeze.mjs` (new, in `npm test`). It uses headless Chromium with real CDP pointer, key and IME events. Each section can run alone.
    - `drag`, the review's case: the canvas toolbar's "Drag to add card" button is pressed and dragged halfway, the close freezes, then the drag goes on and is released over the board.
      - Now: no card, nothing pending, nothing on disk.
      - On dee154f: the card was added.
      - After a thaw, the same drag adds its card.
    - `hotkey`: Ctrl+= (zoom in, which writes `appearance.json`) is pressed while frozen.
      - Now: no setting changes and nothing is unsaved.
      - On dee154f: the command registry's listener ran before the blocker and the zoom changed.
      - After a thaw, the chord works again.
    - `ime`: a composition ("あい") is open in a canvas card's editor when the close freezes, and is then committed as "う".
      - Now: "あい" is committed and saved by the freeze's blur, and "う" reaches no card.
      - On dee154f: the card got "Cardう" after the freeze.
    - For the old-code runs the test rebuilds dee154f's freeze from its parts (`ws.editors.freeze()` and `blockInput(window)`). `verify.sh` takes every file the freeze touched back to dee154f.
  - **`saveLoss.test.ts`:**
    - "settings and commands take no change while the window closes": on dee154f `settings.set` took the change.
    - r7's "a close blocks the page's own input until it is thawed" now tests the guard. It is added before a later capture listener on the same target, and it must stop `keyup`, `input`, `compositionend`, `pointerup`, `pointermove` and `click` too.

### Should-fix: failures fail closed

- **Production code:** `quitFlush.ts` `bindCloseFlush`:
  - **The freeze throws:** it has already undone its own steps (`freezeInSteps`). The close treats the work as not known to be saved: it asks "Close without saving?". Without a dialog it keeps the window.
  - **Anything else throws after the freeze** (a pending check, a flush, the dialog setup, `destroy()`): one catch around the whole attempt thaws and clears the latch, and the error goes on.
- **Tests (`saveLoss.test.ts`):**
  - "a close whose freeze fails asks before closing, and keeps the window when told to": on dee154f the window was destroyed with nothing frozen.
  - "a close that fails after freezing thaws and can be tried again": the last pending check throws. On dee154f the thaw never ran and the close stayed latched.
  - "a freeze that fails part-way undoes the steps it took": the third step throws, and the first two are undone in reverse with the gate open again. On dee154f there is no `freezeInSteps`.

### Nit

`NoteEditors`: the "notes whose text has not reached disk yet" comment is back on `unsavedPaths`.

### An existing browser check, made to wait for the tooltip

`test-links-embeds-edge-browser.mjs` "alias completion names the note" failed on this branch twice in a row, and passed twice on dee154f.

- **Bisect:** the cause is the guard's `input` listener, a no-op while the gate is open. With it on `window`, the link-suggest list is in the DOM a frame earlier, still parked at `top: -10000px`, before CodeMirror's measure places it and adds the footer.
- **Frame by frame:** the footer is there from the next frame on, with or without the listener, so nothing changes for the user.
- **The fault:** the check read the footer as soon as the label appeared.
- **The fix:** it now waits until the tooltip is placed, then asserts the footer as before. It passed twice in a row.

### Checked in the real app (debug build of this branch, private headless sway, real keys, clicks and a drag)

- **Gate open, everything as before:**
  - A right-click in "Inbox/Idea 4 - Compost.md" had the menu up 80 ms later.
  - Typing " R8 typed." landed and was saved.
  - Hovering the Sourdough link showed its hover state.
  - Ctrl+= zoomed in and wrote `zoomLevel: 0.5` to `.grove/appearance.json`, and Ctrl+0 put it back. So the guard ahead of the command registry passes hotkeys through.
- **The review's drag case:** on the "Week board" canvas, pressed the toolbar's "Drag to add card" button and dragged 250 px. Closed through the compositor mid-drag, then dragged on and released.
  - The window was gone 28 ms after the release, without a dialog.
  - The canvas file was byte-for-byte unchanged, with no card added.
- **The dialog thaws the gate:** a note with a 200-byte name, whose every save is refused, as in r5 and r7.
  - Typed and closed: "Close without saving?" came up and took the click on "Keep open".
  - After that, typing in the note worked and Ctrl+= zoomed again (then Ctrl+0).
  - Closed again: the dialog came back, and "Close without saving" closed the window with the file's old text.
- **Not reproduced by hand:** the gap between the destroy request and the window going is milliseconds wide. `test-close-freeze.mjs` covers it by freezing first and sending the input afterwards.
- **Clean-up:** the long-named note was removed, and no `.grove-tmp` or `.grove-aside` file was left. The app, the input daemon and sway were stopped.

## Review r9 (REVIEW_RA_r9.md, verdict FAIL at 933e08d): what changed

Every code fix has a regression test that fails on 933e08d's code (`scripts/ra-day/verify.sh old`, the "Review r9" checks).

### Blocker: a rename's accepted link updates during a close

- **The gap:** after a rename, `updateLinks` reads and rewrites the linking notes in the background, one at a time.
  - A close did not wait for it: the window could go with some notes rewritten and others not.
  - When it reached a loaded note after the close had shut its gate, the edit was refused. `updateNoteText` returned normally and the job counted the link as rewritten.
- **Production code:**
  - `editGate.ts`: tracked work. `trackWork(label)` returns the call that ends it, alongside `workPending`, `pendingWork` and `workSettled`. Edits with the user event `TRACKED_EDIT` ("tracked") pass the gate.
  - `links/update.ts`: the update is tracked from the moment it is accepted. That is at once when links are always updated, or when `ask` says yes. It ends in `finally`, however the job ends, and the job writes loaded notes with the user event "tracked.links".
  - `quitFlush.ts` `flushForClose`: waits for tracked work, then flushes every save, including what that work wrote. It is false while tracked work still runs.
  - `main.ts`:
    - The close uses `flushForClose`, and its pending check is `savesPending(ws.editors) || workPending()`. So the work is drained before the freeze, and counted at the last check.
    - "Close without saving?" names the update still running ("Grove is still updating the links to “…”"), for when the deadline passes first.
  - `noteEditors.ts`: `change` returns false when the gate refused the edit, and `updateNoteText` (`fileOps.ts`) then throws. Its caller logs it and does not count it: the link job's `write` returns 0 for that note.
- **Tests (`saveLoss.test.ts`):** each holds an accepted rename's write to an unloaded source, `Disk.md`, with a loaded source, `Loaded.md`, next in line.
  - "a rename's accepted link updates finish, and are saved, before the window closes" uses the close as `main.ts` wires it.
    - Now: the window waits while the write is held. Once released, both notes are rewritten, and `Loaded.md` is saved before `destroy()`, with no dialog.
    - On 933e08d: the window was destroyed while the write was held.
  - "an accepted link update held while the close shuts its gate still rewrites a loaded note" covers the review's order: the gate shuts while the write is held, then the job reaches `Loaded.md`.
    - Now: the note is rewritten and left unsaved for the close's next pass.
    - On 933e08d: it stayed "see [[Old]]" and the job still reported 2.
  - "a change a closing window refuses is reported, not taken for done": with the gate shut, `updateNoteText` on a loaded note rejects and the note is unchanged. On 933e08d it resolved.
- **The existing link-update tests** expect the new user event as `updateNoteText`'s last argument.

### Should-fix: the alias check reads the visible tooltip

`test-links-embeds-edge-browser.mjs` now finds the link-suggest tooltip that holds the "Zzledge secret" row. It counts the suggestion only once that tooltip exists and is placed, and reads the row's detail and the footer from that same tooltip. Before, an optional chain let the wait pass with no tooltip at all.

This is a change to a test, so there is no old-code check for it. It passes on this branch.

### Should-fix: the asynchronous boundary, in words

- **`editGate.ts`'s header:**
  - The guard stops the listed input events, and the guarded APIs refuse edits.
  - Work that was already running resumes without an input event.
  - Accepted multi-step work the page must finish is tracked.
  - Work handed to the backend finishes there on its own.
- **The findings and Known gaps** say the same. Known gaps also says a vault switch does not yet wait for tracked link updates.

### Nit

`shell/dom.ts`: the drag helper's comment now gives the close's order: the gate shuts, then drags are cancelled.

### Checked in the real app (debug build of this branch, private headless sway, real keys and clicks)

- **Setup:** "Inbox/Idea 4 - Compost.md" was open in one tab, a loaded linking note. "People/Dana Holt.md", linked from 46 notes, was in another.
- **The rename:** clicked the title and typed "Dana Holt-Reyes", then Enter. "Update links?" asked to "Update 46 links in 46 files".
- **Accepted, then closed:** clicked "Update" and closed through the compositor 150 ms later.
  - The window was gone 53 ms after the close request.
  - On disk, 0 notes kept `[[Dana Holt]]` and all 46 had `[[Dana Holt-Reyes]]`, Compost included.
  - No `.grove-tmp` or `.grove-aside` file was left.
  - **Not proven:** these 46 small writes may already have finished before the close request. The held-write unit tests are what prove the wait.
- **A first try showed the other side.** The close request was sent right behind the click on "Update", and the input daemon delivered the close first.
  - The close's gate then stopped the click, so the update was never accepted and no link changed. The rename itself was done, as on any close with the question open.
  - That note's name was put back on disk before the second try.
- **Clean-up:** the app, the input daemon and sway were stopped.

## Review r10 (REVIEW_RA_r10.md, verdict FAIL at 2145a37): what changed

Every code fix has a regression test that fails on 2145a37's code (`scripts/ra-day/verify.sh old`, the "Review r10" checks). The close-deadline test is added coverage of r9's code and passes on both.

### Blocker: a vault switch during a rename's accepted link updates

- **The gap:** between two of the update's writes (one note written, the next being read again because it changed on disk) nothing was unsaved and nothing was being written. The switch barrier checked only pending saves, so it opened the new vault and reloaded, and the rest of the update was lost: some notes had the new link, others the old.
- **Production code:**
  - `vaultSwitch.ts`: the barrier reuses r9's work tracker. Before it flushes, a window waits for its own tracked work, up to 10 seconds (`settleWork`), so the update's last writes are flushed with everything else. `stillDirty` counts `workPending()`, so a window with tracked work still running refuses at every check: the first one, after the peers agree, after the seal, and after the new vault opens. A peer window runs the same `flushLocal` and `stillDirty` for its barrier and confirm answers, so it does not agree while its own update runs. The refusal names the work ("Could not open vault while Grove is still updating the links to “…”").
  - `shell/vaultSwitcher.ts`: a refused switch is now shown as a notice as well as logged; before, it only went to the console.
- **Tests (`saveBarrier.test.ts`):**
  - "a vault switch waits for an accepted link update that is between its writes": the update has written `A.md` and is re-reading `B.md` (held). The switch does not open until the read is released; then the order is write A, write B, open, reload, and `B.md` has the new link. On 2145a37 the vault opened while B was held.
  - "a window with an accepted link update still running does not agree to a vault switch": a peer window with tracked work does not answer at once, answers no after 10 seconds, answers no to the confirm, and yes once the work ends. On 2145a37 it answered yes at once.
  - "a vault switch that waited out a stuck link update says so and stays": after 10 seconds, no open, no reload, and the warning names the update. On 2145a37 the vault opened.

### Should-fix: link-update failures are shown

- `links/update.ts`: once the update is accepted, every linking note it could not read (at first or when re-reading) or write (the backend refused, or the close's gate refused) is passed to a new `failed` callback. `linkFailureLines` words the notice: "Grove could not update the links to “New” in 2 notes: B.md, C.md." and "Their links still point at “Old”." (up to five names, then "and N more").
- `main.ts`: the rename handler shows that notice for 12 seconds. A job that throws also shows a notice now.
- Tests (`links/update.test.ts`): "an accepted update names the notes it could not change" (one backend refusal, one unreadable note; on 2145a37 the callback was never called) and "the failure notice names the notes and the old target" (the wording and `main.ts`'s wiring; on 2145a37 there was no `linkFailureLines`).

### Should-fix: a tracked job that outlasts the close deadline

`saveLoss.test.ts` "a link update that outlasts the close's deadline reaches the dialog, and a later close saves it": the update's write is held past a 100 ms close budget. The dialog is asked within the budget, the user keeps the window, the gate is open again and the update still runs. Released, the update rewrites the loaded note; a second close asks nothing, saves that note, and then destroys the window.

To make that check meaningful, `editGate.ts` has `resetEditGateForTests`, called after each `saveLoss.test.ts` test: a test whose window was destroyed left the gate shut, as the app does, and later tests inherited it.

### Nit

`quitFlush.ts`: the comment after the freeze says the user cannot edit from there, that disk reloads and tracked work still apply edits, and that each pass checks again with tracked work counted.

### Checked in the real app (debug build of this branch, private headless sway, real keys and clicks)

- **The switch during an update.** 500 extra notes linking to "Dana Holt-Reyes" were added to the test vault (548 linking notes in all) so the update would run for a long time.
  - Renamed the note to "Dana Holt" through its title, clicked "Update", then opened the vault menu at the bottom left and clicked the other test vault, `grove-s1208-ra-5k`, while 107 notes still had the old link.
  - The menu closed at once. About 10 seconds later the notice "Could not open vault while Grove is still updating the links to “Dana Holt”." appeared (captured once a second). The window stayed on the vault and did not reload.
  - The update went on: all 548 notes ended with `[[Dana Holt]]`, none with the old link, and no `.grove-tmp` or `.grove-aside` file was left.
  - **Not shown:** the other outcome, where the update ends within the 10 seconds and the switch then goes ahead, was not caught in the app. Two quicker tries never reached the menu (below). The unit test covers it.
- **A smaller update, then a switch.** With 48 linking notes, the update finished 0.32 s after "Update", before the switch click arrived. The switch opened the other vault, and all 48 notes in the old vault had the new link. This does not show the wait.
- **A note the update cannot write.** A linking note was put in a folder without write permission.
  - The rename's update rewrote the other 47 notes. That note's write was not refused outright: it went to the save queue, and the existing notice said "Couldn't save “Old meeting”: Permission denied. Grove will keep trying."
  - Once the folder was writable again, the retry wrote the new link within about 10 seconds.
  - The new link-update notice is for notes the update could not read, or whose write was refused (the unit tests). This case did not need it.
- **Observed, not fixed this round:**
  - **Input during a large link update.** During the 548-note update, the vault menu did not open within 0.5 s of a click, in two tries; the clicks went to the explorer. With the app idle, it opened at once. The update itself took about a minute; the renamed note's own linked-mentions panel was open and redrawing as notes changed. I did not measure main for comparison. The brief asks for instant menus, so this is worth its own look.
  - **One note missing from the index.** On the first try, the note in the read-only folder had been created while the app was closed and was not offered to the update (46 notes, not 47). After a restart it was indexed (48 with another new note) and the update reached it. I did not find the cause.
- **Clean-up:** the extra folders and the second vault were removed. The test vault is back to "People/Dana Holt.md" with 46 linking notes. The app, the input daemon and sway were stopped.

## Review r11 (REVIEW_RA_r11.md, verdict FAIL at 3e88c43): what changed

Every code fix has a regression test that fails on 3e88c43's code (`scripts/ra-day/verify.sh old`, the "Review r11" checks).

### Blocker: a link update accepted after a window agreed to a vault switch

*Superseded in review r12: the wait on the seal described here dropped an accepted update without a word when the reload came. `sealLifted` is gone; see "Review r12".*

- **The gap:**
  - The "Update links?" question is not tracked work until it is answered.
  - A window could agree to a switch (barrier and confirm) with the question open, and answer yes before the reload arrived.
  - The update then started rewriting, and the reload stopped it between two notes. The notes it had reached were rewritten, and the rest of its plan was lost.
  - The starting window had the same gap while it sent the reload to the others.
- **Production code:**
  - `saveSeal.ts`: `sealLifted()` resolves at once when no switch has sealed the window, and otherwise when `unsealWrites` runs.
  - `links/update.ts`: once accepted (and tracked), the update awaits `sealLifted()` before its first write.
    - A switch that has not made its last check yet sees the tracked work and backs out. That lifts the seal, and the update runs in full.
    - A switch past its last check reloads the page first, so none of the update ran: every link is as it was, as if the question had been declined.
    - A window is sealed from its acknowledgement (another window) or from just before the new vault opens (the starting window) until it reloads or the switch backs out, so both windows are covered.
- **Tests (`saveBarrier.test.ts`):** both use one setup. The question is open; `A.md` is loaded; `B.md` is not and is held on its second read; answering yes marks `B.md` changed on disk.
  - "a window that agreed to a vault switch does not start a link update accepted afterwards":
    - A window acknowledges the barrier and the confirm (both yes), then the question is answered yes, then the reload arrives.
    - Now, nothing is rewritten at the reload. When the seal is lifted instead, both notes are.
    - On 3e88c43, `A.md` was rewritten and `B.md` was not.
  - "the window that starts a vault switch does not start a link update accepted while it tells the others to reload": the question is answered yes while the starting window's reload broadcast is being delivered. Nothing is rewritten at its reload; on 3e88c43, `A.md` was.

### Should-fix: the wait budgets, and the refusal's reason

- **Before:**
  - A window asked to switch waited up to 10 seconds for its own link update before it answered. The starting window gave it 2 seconds, so a refusal came as "a window is still saving", without the reason.
- **Now (`vaultSwitch.ts`):**
  - Only the starting window waits, up to 10 seconds, for its own update.
  - A window asked to switch while its update runs refuses at once and puts the update's name in its answer (`work`), for the barrier and the confirm. The starting window's notice repeats it: "Could not switch vaults while another window is still updating the links to “…”", or "Could not open vault while another window is still updating …" when a confirm was refused. The file's header comment describes the two budgets.
- **Tests:**
  - "a window running a link update refuses a vault switch at once, and the refusal names the update": a window answers no with its update's name. On 3e88c43 the notice said only "while a window is still saving".
  - r10's "a window with an accepted link update still running does not agree to a vault switch" now expects the refusal at once, where it expected silence for 10 seconds. On 3e88c43 it got no answer at first.

### Should-fix: the failure notice's certainty

The second line now says "Their links may still point at “Old”." A note that could not be read may have been moved or rewritten since the list was made. The test is renamed "the failure notice names the notes and says their links may still be old". On 3e88c43 it read "still point".

### Nit: the close-deadline test

"a link update that outlasts the close's deadline …" now runs on fake timers from the close onward. The dialog is not asked at 99 ms and is asked at 100 ms, the configured budget.

### Should-fix: the vault menu during a large link update, measured

- **Setup:**
  - Debug build of this branch (1dd9f28) in the private headless sway, with real clicks through the input daemon.
  - 500 extra notes linking to "Dana Holt" were added to the test vault: 546 linking notes in all.
  - The load average from other projects' builds was 2–9 during the runs; every condition below ran under the same load.
- **How it was measured:** `/tmp/grove-s1208-ra-run/menulat.py` (scratch, not committed).
  - It clicks the vault name at the bottom left, and polls a region that lies inside the open menu (grim, about 15 ms a frame) until it matches a reference frame of the open menu. Then it presses Escape and waits for the menu to close.
  - The time covers the input daemon, the compositor and the polling. The menu always appeared whole in one frame: first change and whole menu were the same.
  - Progress is the number of notes on disk that already have the new link.
- **Results:**

| Condition | Menu shown after the click |
|---|---|
| Idle, linked-mentions pane open | 94–114 ms (median 112, n=10) |
| Idle, right sidebar closed | 79–97 ms (median 80, n=6) |
| Update running, pane open, 77–236 of 546 done | 112–224 ms (median 178, n=16) |
| Update running, pane open, 290–519 of 546 done | 240–465 ms (median 368, n=12) |
| Update running, right sidebar closed | 95 ms (the one sample taken while it ran) |

- **What it shows:**
  - With the renamed note's linked-mentions pane open, the update took about 50 seconds. The menu's delay grew with the number of rewritten notes, to 465 ms near the end. Escape's delay grew the same way, from 48 to 305 ms.
  - With the right sidebar closed, the same 546-note update finished in under half a second (142 notes done at the first sample, all at the second), and the menu was as quick as when idle.
  - So the cost is the pane: it redraws the whole growing mentions list each time a note changes. It is not the rewrite loop. That is not fixed in this round; it needs its own change (for example, one redraw per update instead of one per note). Findings item 14 records it.
- **r10's missed clicks were not reproduced.** In r10 the vault menu had not opened 0.35–0.5 s after the click, in two tries. Now a click 50 ms after "Update" opened the menu in 123 ms. The cause of r10's misses is not known: that build lacked r11's change (which does not touch menus), and the load was different.
- **The second observation is kept in the findings as item 15.** A note created while the app was closed was not offered to the update until a restart. This time the 500 notes made while the app was closed were all indexed at start (546 backlinks), so it did not happen again.
- **Not checked in the app:** the blocker's race (an answer between a window's confirm and its reload) has a window of milliseconds. A switch cannot be started while the "Update links?" dialog is open in the same window. The two unit tests cover it.
- **Clean-up:** the note's name and links were put back (46 linking notes), the extra notes removed, and the app, the input daemon and sway stopped.

## Review r12 (REVIEW_RA_r12.md, verdict FAIL at c404987): what changed

Every code fix has a regression test that fails on c404987's code (`scripts/ra-day/verify.sh old`, the "Review r12" checks).

### Blocker: an accepted update dropped without a word when a switch reloaded the page

- **The gap:**
  - In r11, an update accepted after the window's last switch check waited for the seal to lift.
  - When the switch succeeded, the reload ended that wait. The user had clicked "Update", the dialog had closed, and no link was rewritten and nothing said so. The rename had already happened, so those links could be broken.
- **Now: a click is refused, or an accepted update is visibly cancelled, never parked.**
  - **The question refuses "Update" while sealed.** `main.ts` gives the "Update links?" dialog an `accept` check: `linkUpdateBlocked()` (`links/update.ts`).
    - While a switch has the window sealed, clicking "Update" (or pressing Enter) leaves the dialog open, and a notice says "Grove is switching vaults and cannot update links until that is done. The question stays open: choose again once the switch has finished or stopped."
    - Nothing is accepted, so nothing is lost: if the page reloads, the question goes with it. If the switch backs out, the same button works.
    - This applies in every window, the starting one and the others, because each checks its own seal.
  - **A seal that comes between the click and the start cancels the update.** In `updateLinks`, the seal check and `trackWork` run in the same turn, after the answer. When sealed, the update returns before reading again or writing anything, and calls `cancelled`. `main.ts` shows "Grove did not update the links to “New”: a vault switch started first. They still point at “Old”."
  - **No seal wait.** `sealLifted` is removed and `saveSeal.ts` is as it was before r11.
- **Tests:**
  - **Rewritten r11 race tests (`saveBarrier.test.ts`).** A test that answers the question directly stands for a click whose seal check passed just before the seal:
    - "a window that agreed to a vault switch cancels a link update answered afterwards, and says so": a window acknowledges the barrier and the confirm, then the answer is yes. The update is cancelled with the notice, before the reload, and has ended (0); nothing is rewritten. Lifting the seal afterwards starts nothing. On c404987 the update waited and nothing said so.
    - "the window that starts a vault switch cancels a link update answered while it tells the others to reload, and says so": at the starting window's reload, nothing is rewritten and the notice was given once. On c404987 it was never given.
  - **The dialog check:** "the link question refuses Update while a vault switch has the window sealed, and says why" covers `linkUpdateBlocked` (null, then the reason while sealed, then null), the cancel wording, and `main.ts`'s wiring. On c404987 there was no `linkUpdateBlocked`.
  - **Real clicks (new `scripts/test-link-switch-guard.mjs`, in `npm test`):** headless Chromium against the mock vault.
    - A linked note is renamed through its title, then the window is sealed and "Update" is clicked. The dialog stays open, the notice gives the reason, and the linking note is unchanged.
    - Once the seal lifts, the same button closes the dialog and the link is updated.
    - On c404987 the dialog closed at the first click.

### Should-fix: a seal that never lifts

- Nothing waits on a seal any more. A window left sealed after a failed switch (the new vault opened but the old page could not be preserved, or the old root could not be restored) keeps its writes sealed, as before.
- In that state the question keeps refusing "Update" with its reason. "Don't update" or closing the question is the explicit way out, and leaves the links as they are.
- A close is bounded by its own deadline and can offer to discard, as before.

### Should-fix: the vault menu during a large update

Recorded as findings item 14 (r11's measurement): 240–465 ms late in a 546-note update with the renamed note's linked-mentions pane open, against 94–114 ms idle, and 79–97 ms with the sidebar closed. Not changed in this round: the pane's per-note redraw needs its own change.

### Nit: a click and accepted work

The tests and these notes now keep them apart:
- a click refused while sealed is not accepted: the dialog stays open and says why;
- an update accepted and then cancelled before it starts is reported in a notice;
- an update accepted with no seal runs in full, and a switch backs out while it runs.

## Integration with local main 0163ba8

Review r13 passed this branch at f3477a6. Local main 0163ba8 (OB, SM and PP merged) was merged into it with `git merge` (no rebase, nothing pushed, main untouched). Merge base 180a5b8. Four files conflicted; everything else merged on its own. The r13 follow-ups (findings item 14, the cancellation-notice wording) are not started.

- **`rebuild/app/package.json`, the `test` script.** Every command from both sides, each once: main's 95 plus this branch's `test-ra-day.mjs`, `test-close-freeze.mjs` and `test-link-switch-guard.mjs`, 98 in all. Both sides changed the first command: this branch's `node --test scripts/test-browser-discovery.mjs scripts/test-canvas-zoom-trace.mjs` is replaced by main's, which runs those two files plus `scripts/test-audit-frames.mjs`. Keeping both would run the first two files twice.
- **`rebuild/app/src-tauri/src/fsutil.rs`.** Both are kept: this branch's `ASIDE_MARK` and its comment, then main's new comment for Grove's settings folder (`CONFIG_DIR`). This branch's side of that comment was the merge base's old text, which main replaced, so only main's text remains.
- **`rebuild/app/src/quitFlush.ts`.** The result keeps this branch's close and adds main's durable keep as one step of it.
  - **Branch behaviour unchanged:** the `remember` call; one deadline for every pass; the edit gate shut (`freeze`) before the last pending check and kept shut through the destruction; tracked work (accepted link updates) waited for by `flushForClose` and counted by `stillPending`; fail closed when the freeze throws; `confirmUnsaved` before anything is discarded.
  - **Main's keep:** `bindCloseFlush` gains an eighth parameter, `preserve`. It defaults to main's `pageVault() || backendRoot()` → `preserveAccepted(vault)`, now exported as `keepForNextOpen`. After the last pending check, while the close is still not clean, the close first tries `preserve`. If that keeps everything, the window is destroyed without a question and the handoff record writes the changes when the vault next opens, as on main.
  - **When the keep is not tried:** if the freeze failed, or tracked work is still running (`workPending()`), the close asks instead. The record holds text, not the remaining steps of a link update, so a close with one running is asked about and names it, as since r9. A failed freeze means edits are not known to be stopped, so the record could miss later typing.
  - **Order:** the keep happens with the gate shut, after the last check, so nothing typed after it is left out of the record.
  - **When the keep fails or throws:** if `preserve` returns false or throws, `confirmUnsaved` is asked as before. Without `confirmUnsaved` the window stays open with the edits, which is main's "nothing kept, nothing asked" case and this branch's fail-closed rule.
  - **`flushUntilClean`:** keeps this branch's absolute deadline. Main's equivalent change (it returns whether the flush was clean) was already here.
  - Main's `CloseKeep` object parameter is not kept. Main's single caller (`main.ts`) and its one test (`obsidianStore.test.ts`, the `discard` case, now passed as `confirmUnsaved`) are adapted to this branch's positional parameters.
- **`rebuild/app/src/main.ts`.** The call keeps this branch's arguments: `flushForClose`, `QUIT_FLUSH_MS`, `rememberWorkspace`, `confirmCloseUnsaved`, the `savesPending || workPending` check and `freezeForClose`. Main's keep comes in through `bindCloseFlush`'s default `preserve`.
  - Main's own discard dialog ("Close anyway") is dropped: `confirmCloseUnsaved` asks the same question in that place, and it also names notes that could not be saved and link updates still running.
  - The dialog's wording now says Grove could not save the notes "or keep it to save the next time this vault opens", because the dialog appears only when the keep failed too.
- **Tests.** Two of this branch's `saveLoss.test.ts` tests start the close with a backend that refuses every save and expect the question. With main's keep, that close is kept instead, so they now pass a `preserve` that fails (`() => false`) to stay the case they were written for.
  - Three new tests cover the merged rule:
    - a close that cannot save keeps the text for the next open, with the gate shut, and destroys without asking;
    - a close with a link update still running asks even when the keep would succeed, and puts nothing in the record;
    - a close that can neither save nor keep, with no one to ask, leaves the window open and thawed.
  - Main's `obsidianStore.test.ts` close tests pass unchanged apart from the `discard` argument.
- **Checks run (narrow, through gheavy; the full suite is left to the merged-tree verification):**
  - `tsc --noEmit` clean.
  - Vitest:
    - `saveLoss`, `settings/obsidianStore` and `saveBarrier`: 101 of 101.
    - `saveBoundary`, `links/*`, `replayBase` and `commands`, plus `saveBarrier` again: 89 of 89.
  - `cargo check --offline --tests` exit 0. Its 5 dead-code warnings are in code the conflicts did not touch.
  - Not run: `npm test`, `verify.sh` and the real app.
- **Line table.** "Net line change" below is from before this merge (against 180a5b8). Against 0163ba8 after the merge, the branch is +6506/−246 in 56 files.

## Review r14 (REVIEW_RA_r14.md, verdict FAIL at the merge 2550d01): what changed

The r13 follow-ups (findings item 14, the cancellation-notice wording) are still not started.

- **Blocker: the close's keep could delete the only record of a write still in flight.**
  - **Cause:** `flushHandoff` takes each replay (a queued note, setting, create, attachment bytes, copy or deferred job) out of its in-memory queue before it awaits the backend. If one was still waiting at the close deadline, the keep (`preserveAccepted` → `persistOwn`) swept its stored record as stale, since nothing in memory named it. The keep then reported success and the window closed without asking. A later failure of that write left nothing to replay.
  - **Fix:** `vaultWrite.ts` counts the replays a flush has taken out and not yet seen settle (`handoffInFlight()`). `keepForNextOpen`, the close's default keep, reports "not kept" while any is in flight and does not run the commit at all, so nothing is swept. The close then asks (`confirmCloseUnsaved`). Kept open, the write settles: it is acknowledged, or put back in the queue with its record.
  - **Not done, and why:** I did not keep in-flight records past the page's end, the review's other option. A write that lands after the window is gone could never be acknowledged, so the next open would replay it again. A create replayed onto the file it already made fails on every retry.
  - **Not changed:** the vault switch's own `preserveAccepted` call. Its flush waits for its saves first, and the review did not raise that path.
  - **Test** (`saveBoundary.test.ts`, "a close does not sweep the stored record of a replay still waiting for the backend, and it replays at the next open"):
    - setup: a create queued and stored while sealed, a held `createNote`, and a normal close with the default keep;
    - the record survives the close, and the user is asked;
    - the held write is then refused, and the record is still there;
    - a fresh page (`restoreDurableHandoff`) replays it and the record goes.
    - On 2550d01 it fails at "record still stored" (0 records after the close).
- **Should-fix: a bookmark move after the close's last check.** Fixed by making it accepted work.
  - **Fix:** `relocateHeld` (every rename and move) is tracked work (`trackWork`, labelled "the tabs and bookmarks for “New.md”") from just before the backend rename until `followMove` has moved tabs and bookmarks (`Workspace.onMove` → `editBookmarks`).
  - **Effect on a close:** a close in the meantime waits for it (`flushForClose` → `workSettled`) and its following flush writes the bookmark change. Past the deadline, the close counts the rename as unsaved, skips the keep, and asks, naming it.
  - **Order:** the "Update links?" question comes after the tracked part ends; its accepted updates are tracked on their own, as before.
  - **Dialog wording:** the close dialog's work sentence now reads "…closing now can leave links, tabs or bookmarks with the old name", since it can name a move as well as link updates.
  - **Side effect:** a vault switch started during a rename now waits for it (initiating window) or is refused with the move named (peer window), like a running link update.
  - **Tests:** "a rename is tracked work until tabs and bookmarks follow it, so a close cannot finish between them" fails on 2550d01 (no tracked work). "a rename the backend refuses ends its tracked work" guards the `finally`.
- **Should-fix: the default keep, end to end, for a Markdown note.**
  - **Test** (`saveBoundary.test.ts`, "a close with the default keep stores a note it could not save with its base, and the next page writes it over that base"):
    - real storage, a refused save, and a close with the default keep (no mock), with the edit gate and the pending check as `main.ts` wires them;
    - the window goes without asking, and the stored record has the text and `base: "old"`;
    - a fresh page writes it with `writeNote(…, base "old")` and drops the record.
  - It passes on 2550d01 too: it is coverage the review asked for, not a regression test.
- **Nit: the comments overstated the gate.** The comments in `quitFlush.ts` (the keep step and the doc comment) and at `main.ts`'s close binding now say that the gate stops the user's ordinary edits only. Accepted work and replays still in flight are accounted for separately: the keep is not tried while tracked work runs, and refuses while a replay is in flight.
- **Harness.** `scripts/ra-day/verify.sh` old mode adds the two regression tests against 2550d01. `$main` there is now main's tip (0163ba8, the merge base after the merge), so its swaps put back main's own pre-fix files; that is what those checks need. I did not run `verify.sh`.
- **Checks run (narrow, through gheavy; /mnt/build is under its space floor, so no full suite):**
  - `tsc --noEmit` clean.
  - Vitest:
    - the close, save, barrier, settings, links and commands test files: 187 of 187;
    - every test file that renames, moves, or reads tracked work or bookmarks: 12 files, 201 of 201.
  - Old code, by hand: each regression test fails on 2550d01 at its assertion (swapping `vaultWrite.ts`+`quitFlush.ts`, then `fileOps.ts`+`main.ts`).
  - Not run: `npm test`, `verify.sh`, cargo (no Rust change), the real app.
- **Line count.** Against 0163ba8 with these fixes, the branch is +6724/−273 in 56 files.

## Review r15 (REVIEW_RA_r15.md, verdict FAIL at 9fa7be6): what changed

The r13 follow-ups (findings item 14, the cancellation-notice wording) are still not started.

- **Blocker: a replay in flight could still lose its record.** Fixed in both places the review named: the general sweep and the close's final decision.
  - **Sweep (`vaultWrite.ts`):** replays a flush has taken out of the queues are now counted by durable key (`flying`, a key → count map; "" for a deferred job, which has no key). `persistOwn` keeps those keys live, so no commit sweeps them: not another job's, not `preserveAccepted` (close or vault switch). The record goes only when the write is acknowledged (`ackKey` drops it), or comes back with the job when it is put back in its queue.
  - **Close (`quitFlush.ts`):** `bindCloseFlush` counts a replay in flight as pending on its own (`handoffInFlight()`), whatever `stillPending` the caller passes, and `flushForClose` is not clean while one is out. A later close that drains other work clean therefore no longer reports clean: it does not keep (keepForNextOpen refuses while one is in flight, r14), and it asks.
  - **Forced close:** "Close without saving" still destroys the window, but the record is not swept first, so a write that fails afterwards is replayed at the next open.
  - **Test** (`saveBoundary.test.ts`, "a replay still in flight keeps its stored record through another job's commit and a second close"):
    1. A create is stored and its write held. The first close asks and the window is kept open.
    2. Another create is queued and committed, and the first record is still stored.
    3. The second close drains the other job, asks anyway, and the user closes without saving. The first record is still stored.
    4. The held write fails, and the next page replays it.
    - On 9fa7be6 it fails at step 2: no record after the other job's commit.
- **Should-fix: a create that landed unacknowledged was retried forever.** Fixed.
  - **Create replay:** when a replayed create (a structural create, or a copy's create) is refused with "already exists", `createdBefore` reads the note there:
    - the same text (exactly, or after normalizing line breaks and BOM) means that create landed: it is acknowledged;
    - an empty payload has nothing to keep, and is acknowledged too;
    - any other text: the payload is kept as a conflicted copy beside it (`keepConflictCopy`) and the job is acknowledged.
    - The existing file is never written.
    - A folder has no payload: an existing folder name completes the job.
  - **Bytes:** a new file's bytes (`writeFileBytes`) that meet the same bytes already there are acknowledged. Different bytes stay queued, as before. *Follow-up:* they could be kept under a numbered name, as notes are.
  - **Tests:** "a restored create whose note already holds its text is done, not retried forever" and "a restored create whose name now holds other text keeps its own as a conflicted copy, and overwrites nothing". Both fail on 9fa7be6 (the flush reports failure and the job stays).
- **Should-fix: rename races outside the close's tracked work.** Fixed in all three places.
  - **Initiating window (`fileOps.ts`):** it tracks the whole coordinated rename: asking the other windows to hold, the backend rename, this window's tabs and bookmarks, and telling the others it is done (`finishPeers`, bounded by its peer budget). A close there no longer leaves the other windows holding the path. Before, tracking started at the backend call and ended at `followMove`.
  - **Receiving window (`pathBarrier.ts`):** each path it holds for another window's rename or delete is tracked work ("“Old.md”, which another window is moving or deleting") from HOLD until DONE is handled. That includes `ops.moved`/`ops.removed` (its `Workspace.followMove` with the bookmark listeners) and the release. A close there waits for DONE and flushes what it brought, or asks if the deadline passes first. A vault switch started while a window holds such a path waits for it, or is refused with it named.
  - **Failed follow-up save:** after the backend rename succeeds, `followMove` now runs in a `finally` around the follow-up flushes. A save that throws there still moves tabs and bookmarks, then the error is reported as before.
  - **Tests:**
    - "a window holding a path for another window's rename counts it until DONE moves its tabs and bookmarks": a receiver holds and a close starts. The close does not finish before DONE; DONE's move runs while the work is still counted and before the window is destroyed. It fails on 9fa7be6 (no tracked work).
    - "a rename whose follow-up save throws still moves tabs and bookmarks, and ends its tracked work": fails on 9fa7be6 (`followMove` not called).
  - *Recorded, not changed:* if the window that started the rename dies before DONE reaches a receiving window, that window keeps the path held, as before. That is now also tracked work, so its close asks and its vault switches are refused, naming the path, until it is restarted. Before, the hold only kept that path's saves waiting.
- **Nit: the comment overstated the guarantee.** The comment at the keep step in `quitFlush.ts` now says a close is clean, and neither keeps nor asks, only when the last check found no unsaved change, no tracked work and no replay in flight. It also says a replay's record stays until its write is acknowledged, however the window goes.
- **Tests' isolation.** `resetEditGateForTests` now also ends tracked work left running, resolving its waiters. It is called after each test in `saveEpoch`, `saveBoundary`, `saveBarrier` and `fileListPatch`.
  - Why: "a peer that leaves does not keep the rename waiting or lose its hold" leaves a receiving window's hold with no DONE, as a window that has gone would. In one process, that hold's tracked work outlived the test and held up a later test's vault switch for 10 s.
- **Harness.** `scripts/ra-day/verify.sh` old mode adds the five r15 regression tests against 9fa7be6. I ran the same swaps by hand (below); I did not run `verify.sh`.
- **Checks run (narrow, through gheavy; load was high, so no full suite):**
  - `tsc --noEmit` clean.
  - Vitest:
    - `saveBoundary`: 21 of 21;
    - every test file that renames, moves, uses the path barrier, the handoff queue, tracked work, bookmarks or the close, plus `links/*` and `commands`: 22 files, 328 of 328.
  - Old code, by hand: each of the five regression tests fails on 9fa7be6 at its assertion, with only its file(s) swapped back.
  - Not run: `npm test`, `verify.sh`, cargo (no Rust change), the real app.
- **Line count.** Against 0163ba8 with these fixes, the branch is +7028/−282 in 59 files.

## Review r16 (REVIEW_RA_r16.md, verdict FAIL at 50d7b0f): what changed

The r13 follow-ups (findings item 14, the cancellation-notice wording) are still not started.

- **Blocker: an older write's acknowledgement dropped a newer payload's record.** Fixed.
  - **Cause:** a record key names the file operation, not the payload: a note's snapshots, a file's replacements and a config's texts each reuse one key. When an older write landed, its acknowledgement deleted the key unconditionally, even though a newer payload had been stored under it since.
  - **Acknowledgement (`handoffStore.ts` `ackRecord`, `vaultWrite.ts`):** each queued job now remembers the exact record text it owns (`owned`, a WeakMap from job to text). That is the text it stored (`ownItem`, used by `persistOwn` and `retargetHandoff`) or was loaded from (`loadStored`, `takeNote`, `takeProp`). An acknowledgement drops the key only while storage still holds exactly that text. Anything else there is a newer payload's only record and stays. A job with no stored text drops nothing; a legacy single-record key is still edited as before. Exact text, not field comparison: the loader fills in defaults (a missing `content`, `gen`, `ord`), and a field comparison would then never match, leaving another page's record to replay at every open.
  - **Creates:** each accepted create (`queueVaultCreate`) has its own key, with a per-page number (`seq`, kept through `retargetHandoff`). Two creates accepted for one path are two records. The second meets the first's file when replayed and goes through the collision check below.
  - **Tests** ("an older replacement's acknowledgement leaves the newer replacement's record of the same file", "a note's older snapshot landing leaves the newer snapshot's record", "two creates accepted for one path are two records"). Each uses two successive payloads for one path, and each fails on 50d7b0f. The first also has the next page write the newer bytes.
- **Blocker: a landed rename told the other windows it was aborted.** Fixed.
  - **Cause:** after the backend rename, a follow-up save that threw made `relocateHeld` throw. The coordinator then sent DONE `ok: false`, and the other windows released their holds without moving anything.
  - **Fix (`fileOps.ts`):** once the backend rename has landed, `relocateHeld` always returns true. The follow-up saves, `followMove` and the "Update links?" offer each run whatever the others do. Any error is handed to `relocateNow`, which throws it only after `coordinatePaths` has sent DONE `ok: true`. Since r15 skipped the links offer after such an error, it now comes regardless: the file did move.
  - **Test** ("a rename that lands tells the other windows it moved even when its follow-up save throws"): a receiving window on the bus is retargeted (Old.md → New.md) and gets its `moved` call, with no discard. The initiator still reports the error. It fails on 50d7b0f (no retarget).
- **Blocker: the collision check could use the new vault during a switch.** Fixed.
  - **Bound to the source vault:** the check is now made against the vault the create was accepted on.
    - It finds the file with `listFiles` and reads it with `noteVersion(vault, path)`, which the backend refuses for another vault.
    - Every read goes through `readOn(vault, …)`, which requires, before and after the call, that this page is not sealed and the backend still serves that vault. A switch seals every window before the backend moves, so a read that passes both checks was answered by the source vault. The same applies to the attachment-bytes comparison (`readFileBytes`).
    - The conflicted copy is created with `createNote(copy, text, vault)`, which the backend refuses for another vault, by a small numbered-name loop here (`collisionCopy`). It is never sent through the workspace's create, which would queue it.
  - **Counted by the switch:** the whole replay, collision check included, is now in the quiet chain (`fly` wraps it in `track`), so the starting window's `vaultQuiet()` waits for it. This also covers the copy job's create, which was not tracked. The switch's `stillDirty` counts a replay in flight (`handoffInFlight()`), so a peer with one does not agree at BARRIER or CONFIRM, and the starting window rechecks it after its quiet wait.
  - **Tests:**
    - "a replay's collision check is part of vault quiet, and reads and writes only its own vault": quiet waits for the check; a switch during the check leaves the job and its record queued, with no read of the new vault and no copy.
    - "a window with a replay still waiting for the backend does not agree to a vault switch".
    - Both fail on 50d7b0f.
- **Should-fix: a collision could complete with the wrong file type.** Fixed. The collision check takes the real entry from the vault's file list.
  - **Folder create:** completes only with a folder there. A file there keeps the job queued, as before r15.
  - **Note create:** completes only with a regular file there that holds its text, or any regular file when the payload is empty. A folder at that name, or other text, means the payload goes into a conflicted copy.
  - **The entry returned is the real one, not a made-up one.** Test: "a folder create that meets a file of that name stays queued, not reported as a folder", which fails on 50d7b0f.
- **Should-fix: malformed restored bytes fell out of the queue.** Fixed. The base64 decode now runs inside the job's failure path, so an undecodable record stays queued and stored. It is retried and reported as not saved, never swept. Test: "a restored attachment record whose bytes cannot be decoded stays queued and stored", which fails on 50d7b0f (the flush rejected).
- **Should-fix: other stranded peer holds.** *Recorded, not changed.* A receiving window also keeps its hold when:
  - DONE keeps reaching it but its follow-up (`ops.moved`/`ops.removed`) keeps failing; it stays held for the initiator's retries;
  - the initiating window closes after its foreground DONE budget (`PEER_WAIT_MS`) while background retries are still running. Its tracked work ends with `coordinatePaths`, so its close does not wait for them.

  As with an initiator crash (r15), that window's close asks and its vault switches are refused, naming the path, until it is restarted. Tracking the initiator's background retries too would make every close in the initiating window wait on a peer that cannot answer; I left it.
- **Nit:** the durability comment in `quitFlush.ts` now says a replay's record stays until its own payload's write is acknowledged. A key that a newer payload for the same file has since taken over is that payload's record, and the older acknowledgement leaves it.
- **Changed tests.** The two r15 collision tests now answer through `listFiles` and `noteVersion` instead of `readNote`. The conflicted-copy test also checks that the copy is created in `/vault-a`. `saveBoundary.test.ts`'s API mock gains the bytes calls, `listFiles` and `noteVersion`.
- **Harness.** `scripts/ra-day/verify.sh` old mode adds the eight r16 regression tests against 50d7b0f. I ran the same swaps by hand; I did not run `verify.sh`.
- **Checks run (narrow, through gheavy):**
  - `tsc --noEmit` clean.
  - Vitest:
    - `saveBoundary`: 29 of 29;
    - every test file that renames, moves, or uses the path barrier, the handoff queue or store, the vault switch, tracked work, bookmarks or the close, plus `links/*` and `commands`: 22 files, 336 of 336.
  - Old code, by hand: each of the eight regression tests fails on 50d7b0f at its assertion, with only its file(s) swapped back.
  - Not run: `npm test`, `verify.sh`, cargo (no Rust change), the real app.
- **Line count.** Against 0163ba8 with these fixes, the branch is +7383/−315 in 60 files.

## Review r17 (REVIEW_RA_r17.md, verdict FAIL at 74908f9): what changed

The r13 follow-ups (findings item 14, the cancellation-notice wording) are still not started.

- **Blocker: a failed older replacement went back over the newer one.** Fixed with one rule for storage and replay: per record key, the newest accepted payload supersedes the older ones, and the next payload for a key is not sent while an older one is still out.
  - **Accept (`submitBytes`):** a new payload for the same file and operation removes any older one still queued, and that older caller is resolved. The file gets the newer bytes.
  - **Failure:** an older payload that fails while a newer one is queued under its key is not put back. It is resolved as superseded, so it can never be stored over the newer record or sent after it. Notes and settings already put a failed one back only when nothing newer was queued.
  - **Replay order (`flushHandoff`):** a note, setting, create or attachment whose key still has an older payload in flight stays queued until that one settles. The flush then reports not done and retries. So the older can no longer land after the newer.
  - **Tests:**
    - "a failed older replacement is not put back over the newer one, in storage or in the replay": after a later commit only B is stored, and the replay sends only B.
    - "a newer replacement waits until the older one still out has settled": B is not sent while A is out, then both land in order.
    - Both fail on 74908f9.
- **Blocker: a restart lost a create's number.** Fixed. A create's number (`seq`) is now stored in its record body (`structRecord`) and restored by the loader. The key id comes from one place (`createId`), and retargeting uses it. Two creates accepted for one path stay two records through a restart and a move. Test: "two restored creates of one path stay two records when their folder moves", which fails on 74908f9 (one record left).
- **Blocker: a move dropped the old record before writing the new one.** Fixed.
  - **Move order (`moveRecord`):** `retargetHandoff` moves every item record this way: notes, creates, attachments and property edits. The new record is written first, with `movedFrom: { key, raw }` naming the old key and its exact text, and read back. Only then is the old key removed, and only while it still holds that text.
  - **Refused new write:** the job keeps its old key, and its record is rewritten there with the new path. If that is refused too, the old record stays as it was. `ownItem` now records a job's text only when storage took it, so the acknowledgement still matches what is stored.
  - **Interrupted move:** if the page stops between the two writes, the next load runs `settleMoves` before reading anything. A record that names a `movedFrom` key still holding exactly the moved text removes that key, so only the new record replays.
  - **Legacy notes:** a note from a legacy single-record blob gets its own item record first, naming the legacy entry (`movedFrom: { key, note: { vault, path, gen } }`). The entry is stripped from the blob only after that write is confirmed, and `settleMoves` strips it if the page stopped in between. A legacy note that a newer snapshot at the destination supersedes is just stripped, and an item one is acknowledged.
  - **Tests:**
    - "a move whose new record storage refuses keeps the old record", with storage throwing on the destination key;
    - "a move interrupted between its two writes is settled at the next load", with storage throwing on removal;
    - "a legacy note record moves to its own record before the legacy entry goes, and an interrupted move settles".
    - All three fail on 74908f9.
- **Should-fix: the switch could wait forever on a replay.** Fixed. Both quiet waits in `commitVaultSwitch` (before the barrier, and after sealing) are bounded by `QUIET_WAIT_MS` (10 s, as the work wait). Not quiet by then, the switch is refused as for a pending save: unsealed, peers thawed, the usual message. The replay's record stays queued or in flight. Test: "a vault switch gives up waiting for a replay whose backend call never answers, and keeps its record". It fails on 74908f9, where the switch never returned.
- **Should-fix: a throw right after the backend rename could still report an abort.** Fixed in `relocateHeld`: `moved` is set at the backend's reply.
  - **The sync steps:** the editor move, canvas and drawing retargets, the queue retarget and the hold release each run on their own and hand any error to the caller. They still run in that reply's turn.
  - **The async steps:** the follow-up flushes, `followMove` and the links offer run after them, each on its own.
  - **Result:** the other windows always get DONE `ok: true` once the file moved, and the error is reported after.
  - **Test:** "a rename tells the other windows it moved even when a step right after the backend reply throws" (the editor move throws). It fails on 74908f9, where there was no retarget in the other window.
- **Should-fix: stranded peer holds.** Recorded in r15 and r16 and accepted by the review; unchanged.
- **Nit: the durability comment was too broad.** The comment in `quitFlush.ts` now says exactly when a stored record goes:
  - when its own payload's write is acknowledged;
  - when a newer payload for the same file and operation takes over its key (a failed older one is not put back over it).

  It also says a move writes and reads back the new key before the old one goes, and that what storage refuses to hold is kept in memory only. The keep then reports it could not keep it, and the close asks.
- **Tests' isolation.** `resetHandoffForTests` also resets the quiet chain, so a test whose replay never answers does not hold up the next test's switch.
- **Harness.** `scripts/ra-day/verify.sh` old mode adds the eight r17 regression tests against 74908f9. I ran the same swaps by hand; I did not run `verify.sh`.
- **Checks run (narrow, through gheavy; both heavy slots were busy):**
  - `tsc --noEmit` clean.
  - Vitest:
    - `saveBoundary`: 37 of 37;
    - every test file that renames, moves, or uses the path barrier, the handoff queue or store, the vault switch, tracked work, bookmarks or the close, plus `links/*` and `commands`: 22 files, 344 of 344.
  - Old code, by hand: each of the eight regression tests fails on 74908f9 at its assertion, with only its file swapped back.
  - Not run: `npm test`, `verify.sh`, cargo (no Rust change), the real app.
- **Line count.** Against 0163ba8 with these fixes, the branch is +7767/−343 in 60 files.

## Review r18 (REVIEW_RA_r18.md, verdict FAIL at 4c24cd6): what changed

The r13 follow-ups (the large-rewrite vault-menu delay, the cancellation-notice wording) are still not started.

- **Blocker: two attachment drops could share a path, and one was dropped.** Fixed in two places.
  - **Names (`writeAttachments`):** a new attachment's name now skips the paths that queued or unfinished bytes writes have taken (`reservedPaths`), not only the file list. Every file of a drop is submitted before any is awaited, so a second drop meanwhile sees them.
  - **Supersession (`submitBytes`, the replay's failure branch):** only a replacement (`replace`) supersedes an older replacement of the same file. A new file's write (`write`) is never superseded or dropped on failure. Each accepted one gets its own number (`seq`) in its key and body, so it is its own record and its own payload.
  - **A replayed new-file write that finds other bytes at its path** stays queued, as before. Both payloads are kept.
  - **Test:** "two drops of one file name while writes are held keep both attachments". It fails on 4c24cd6, where both drops got `pic.png`.
- **Blocker: a direct replacement could overtake an older queued one.** Fixed: one ordering for the direct and queued paths.
  - **Accept:** a replacement goes straight to the backend only when no older replacement of that file is queued or out. Otherwise it is queued, superseding the queued one, and a flush is started.
  - **Replay:** the flush sends one bytes write per file at a time, and none while a direct or replayed write of that file is still out (`bytesOut`).
  - **Test:** "a newer replacement does not go straight to the backend past an older one still queued". The older one's replay fails once, then the newer is submitted with submissions open. It fails on 4c24cd6, where the older bytes were sent again after the newer.
- **Blocker: a move's cleanup marker could be lost.** Fixed. Unfinished moves now belong to the record key, not to one write (`keyMoves`).
  - **Later commits:** every write at that key names them, a later commit included.
  - **Acknowledgement:** an acknowledgement while a moved-from record is still in storage leaves a tombstone naming it, instead of removing the key (`retireKey`). The commit's sweep does the same.
  - **Further moves:** another move carries the markers to the next key.
  - **At load:** `settleMoves` tries each removal again, and skips any source it still cannot remove. It removes a tombstone once all its sources are gone.
  - **Test:** "a move's cleanup marker survives a later commit, its acknowledgement and another move", with the sources' removal refused throughout. It fails on 4c24cd6, where both copies replayed.
- **Blocker: a move could write over another payload's record, or remove a source changed since.** Fixed in `moveRecord`.
  - **Ownership:** the old record is retired only while it still holds exactly what this job owns (`owned`), not what storage holds now.
  - **Occupied destination:** a destination key holding another payload is left alone, and the move takes the next free key (a `~n` suffix on the id).
  - **The same move made by another window:** if a window that loaded the same record already made the move, this window adopts the record at the destination instead of writing a copy.
  - **Test:** "a move never writes over another payload's record at its destination, nor takes a source changed since". It fails on 4c24cd6, where one of the two replacements was left.
- **Blocker: creates stored by r17 collapsed when moved.** Fixed. A record's number comes from its body, or else from its key (`seqOf`), so r17's numbered keys keep it. New-file bytes writes use the same rule.
  - **Test:** "numbered creates stored by review r17 stay two records when their folder moves". It loads two such records, moves them, and loads them again. It fails on 4c24cd6 (one record left).
- **Should-fix: the switch could wait forever on work it started itself.** Fixed. `inTime` bounds each switch-owned wait by the same 10 s as the quiet waits: the queue drain, the local flush, and the flush on the post-seal refusal path. Not done in time, the switch refuses, and the record stays.
  - **Test:** "a vault switch gives up waiting for a replay it starts itself, and keeps its record". It fails on 4c24cd6, where the switch never returned.
- **Should-fix: the refused-destination test did not check where the replay goes.** Two tests now cover it:
  - "a move whose new record alone storage refuses is kept under the old key with the new path": the restart replays `Moved/Pic.png`.
  - "a move storage refuses entirely is stored where the file went once storage takes writes again": while every write is refused, the record keeps its old path and the keep (`preserveAccepted`) reports failure, so the close asks. The next commit stores the new path, and the restart replays there.

  Both pass on 4c24cd6 as well. They add coverage; the behaviour was already right, and nothing durable is possible while storage refuses every write.
- **Nit: the durability comment.** The comment in `quitFlush.ts` now covers the r18 rules:
  - which payloads supersede others;
  - that a move never writes onto another payload's key and retires only its own record;
  - that the marker is kept through commits, acknowledgements and moves, and the next load skips a source still there;
  - what happens when storage refuses the marker itself.
- **Harness.** `scripts/ra-day/verify.sh` old mode adds the six r18 regression tests against 4c24cd6. I ran the same swaps by hand; I did not run `verify.sh`.
- **Checks run (narrow, through gheavy; both heavy slots were busy):**
  - `tsc --noEmit` clean.
  - Vitest:
    - `saveBoundary`: 45 of 45;
    - the r17 wide set plus `editor/attachments`: 23 files, 356 of 356.
  - Old code, by hand: each of the six regression tests fails on 4c24cd6 at its assertion, with only its files swapped back.
  - Not run: `npm test`, `verify.sh`, cargo (no Rust change), the real app.
- **Line count.** Against 0163ba8 with these fixes, the branch is +8268/−372 in 61 files.

## Review r19 (REVIEW_RA_r19.md, verdict FAIL at 9f1a476): what changed

The r13 follow-ups (the large-rewrite vault-menu delay, the cancellation-notice wording) are still not started.

- **Blocker: a refused move could overwrite a source another window changed.** Fixed in `moveRecord`. When storage refuses the new key, the old key is rewritten in place only while it still holds exactly what this job owns. The same applies when the key does not change. A record another window changed since stays as that window wrote it.
  - **Test:** "a move storage refuses at the new key leaves a source another window changed as that window wrote it". It fails on 9f1a476, where the old key got this window's stale payload.
- **Blocker: another window's note commit could remove the only move marker.** Fixed in `releaseLosers`. When a newer snapshot here releases another page's older record of the same note, that record's unfinished moves are tried first. If a moved-from record is still in storage, a tombstone naming it replaces the released record instead of removing the key. The next load skips the old record, and drops the tombstone once its sources are gone.
  - **Test:** "a newer note committed in another window keeps the marker of a move whose source is still stored". It seeds another page's moved record whose source cannot be removed, then commits a newer snapshot here. It fails on 9f1a476, where the pre-rename note replayed.
- **Blocker: superseding a replacement was not durable.** Fixed. A superseded replacement is now handled like a move's source (`supersede`), both when a newer one is accepted and when an older one fails while a newer one is queued.
  - **Another key:** the newer record names the older one (`keyMoves`). The older record is removed only by the newer record's successful write. If that removal is refused, the marker stays through the newer one's acknowledgement (a tombstone), and the next load skips the older record. If the newer write is refused, the older record stays.
  - **The same key:** the newer job keeps the older record's exact text (`prior`) and retires it when it lands. So a refused newer write that left the older text there does not replay after the newer bytes land.
  - **The older caller:** it is now done when the newer bytes land, not when it is superseded.
  - **The commit's sweep:** it leaves a record alone while a newer one still names it (`waitingSource`).
  - **Legacy blobs:** a superseded legacy row is stripped only once the newer record is stored.
  - **Tests:**
    - "a superseded replacement whose record storage cannot remove does not replay after the newer one lands" (the restart after landing);
    - "a superseding replacement storage refuses to store keeps the older record and the older caller waiting" (another page's record stays and replays at a restart; this page's own older caller waits until the newer lands, and nothing stale is left after).
    - Both fail on 9f1a476.
- **Should-fix: a landed attachment lost its reservation before the list showed it.** Fixed. A new file's write that landed, directly or by replay, stays reserved (`landedNew`) until a file list passed to `reservedPaths` shows it. `writeAttachments` passes the current list.
  - **Test:** "a second drop does not take the name of a file the first drop landed before the list shows it". The first file of a two-file drop lands and the second is still out. It fails on 9f1a476, where the second drop took `pic.png` again.
- **Should-fix: a later attachment rejection could go unhandled.** Fixed. `writeAttachments` gives every submission a handler as it starts. Awaiting it later still reports that file's own failure, with the same warning as before. No test: Vitest reports an unhandled rejection for the whole run, not for one named test.
- **Should-fix: a refused storage read threw out of a legacy note's move.** Fixed. A refused read counts as an occupied destination, so the note keeps its legacy record and the other jobs still move.
  - **Test:** "a legacy note's move whose destination storage cannot read keeps it, and the other jobs still move". It fails on 9f1a476, where the retarget threw.
- **Nit: the durability comment.** The comment in `quitFlush.ts` now matches the behaviour:
  - a superseded record goes only once the newer one is stored;
  - a move removes or rewrites the old record only while it is still the job's own;
  - a marker is kept through commits, acknowledgements, further moves and another window's release;
  - when storage refused the newer record, the older one stays and the close asks.
- **Harness.** `scripts/ra-day/verify.sh` old mode adds the six r19 regression tests against 9f1a476. I ran the same swaps by hand; I did not run `verify.sh`.
- **Checks run (narrow, through `heavy`, one job at a time):**
  - `tsc --noEmit` clean.
  - Vitest:
    - `saveBoundary`: 51 of 51;
    - the r18 wide set: 23 files, 362 of 362.
  - Old code, by hand: each of the six regression tests fails on 9f1a476 at its assertion, with only its files swapped back.
  - Not run: `npm test`, `verify.sh`, cargo (no Rust change), the real app.
- **Line count.** Against 0163ba8 with these fixes, the branch is +8535/−372 in 61 files.

## Review r20 (REVIEW_RA_r20.md, verdict FAIL at cc96a31): what changed

The r13 follow-ups (the large-rewrite vault-menu delay, the cancellation-notice wording) are still not started.

- **Blocker: a replacement could land and report done while nothing durable stopped the older record replaying.** Fixed. After a replacement lands and its own record is acknowledged, `retireSuperseded` checks the records it superseded. It is done only when each is gone, or named by what is stored at its key, so no load replays it. It tries once to get there:
  - it removes an older text left under its own key (`prior`);
  - it removes the other records its key names;
  - failing that, it stores a tombstone naming them.

  If storage refuses all of that, the replacement is **owed** (`owed`).
  - **While owed:** its caller waits, `handoffPending` reports it, the flush returns not done and retries, and `persistOwn` reports failure, so the close asks.
  - **Retries:** every flush and commit tries again (`settleOwed`). The bytes are not sent again.
  - **Test:** "a replacement that lands after storage refused its record is done only once the older record cannot replay". Storage refuses both the newer record and the older one's removal, and the newer bytes land. The caller is not done, the queue is pending and the keep fails. Once storage takes writes, the next flush retires the older record, and a restart replays nothing. It fails on cc96a31, where the flush reported success at once.
- **Blocker: a legacy replacement row could replay.** Fixed. A superseded legacy bytes row now gets a durable marker on the newer record, naming the blob key and the row's content (`Move.bytes`), as legacy notes already did. `settleLegacy` is gone. The row is stripped through the marker once the newer record is stored. If stripping fails, the marker stays through the acknowledgement (a tombstone), and the loader skips the row (`legacyBytesMoved`).
  - **Test:** "a legacy replacement row a newer replacement superseded does not replay after the newer one lands", with the blob's removal refused. It fails on cc96a31, where the restart loaded the older bytes.
- **Should-fix: releasing an older note relied on a write in the other page's key.** Fixed differently from r19.
  - **No write in the other page's key:** when a newer snapshot here releases another page's older record that still names an unfinished move, nothing is written there. The newer note's own record names the older record instead (`keyMoves` on its key).
  - **The older record stays:** a source record that itself names a move whose source is still there is no longer removed (`moveDone` checks nested moves). So the older record keeps its own marker, and goes once its moves are done.
  - **When the newer note lands:** its acknowledgement leaves a tombstone naming the older record. If that is refused too, its own record stays (a newer generation, so the older one never wins at a load).
  - **Test:** "a released older note whose move is unfinished cannot replay even when storage refuses to change its record". It fails on cc96a31, where the restart replayed the older text at the moved path.
- **Should-fix: a synchronous throw in the attachment batch left an unhandled rejection.** Fixed: that branch's rejected promise gets its handler at once too, and its turn in the loop still warns for that file. No test, for the reason given in r19.
- **Nit: the durability comment.** The comment in `quitFlush.ts` now covers:
  - the same-key move fallback (the old key rewritten with the new path when only the new key is refused);
  - every case where a record names another (a move, a superseding replacement, a released older note, a legacy row);
  - the owed state;
  - the cases where only the older record survives and the close asks.
- **Harness.** `scripts/ra-day/verify.sh` old mode adds the three r20 regression tests against cc96a31. I ran the same swaps by hand; I did not run `verify.sh`.
- **Checks run (narrow, through `heavy`, one job at a time):**
  - `tsc --noEmit` clean.
  - Vitest:
    - `saveBoundary`: 54 of 54;
    - the r19 wide set: 23 files, 365 of 365.
  - Old code, by hand: each of the three regression tests fails on cc96a31 at its assertion, with only `vaultWrite.ts` swapped back.
  - Not run: `npm test`, `verify.sh`, cargo (no Rust change), the real app.
- **Line count.** Against 0163ba8 with these fixes, the branch is +8759/−373 in 61 files.

## Review r21 (REVIEW_RA_r21.md, verdict FAIL at 81919f7): what changed

The r13 follow-ups (the large-rewrite vault-menu delay, the cancellation-notice wording) are still not started. Local main is now 8038b29 (RV merged); it is not integrated here, as instructed.

- **Owed work, generalized.** An owed entry (`Owed`) is now a key, the exact payload text that must not stay replayable there (`raw`), any older texts it superseded (`prior`), and, for a replacement, its job. `retireLanded` (replacing `retireSuperseded`) decides when a landed payload is done:
  - its own text and the older texts are gone from its key;
  - the records its key names are gone, or named by what the key now stores: a tombstone, or a later payload, which rightly replays.

  It tries once to get there, writing a tombstone over its own text if need be. Notes now use it as well as replacements (`settleOrOwe`).
- **Blocker: a later export could finish while the earlier one's retirement was owed.** Fixed in `submitBytes`. While a landed replacement of the file is owed, a later one does not take the direct path. It queues and takes the owed one over (`supersede`):
  - **Same key:** it inherits the key's markers and the older texts (`prior`).
  - **Another key:** the older key's markers and texts are carried on as its own.

  The earlier caller's promise is chained to the later one, so neither reports done before nothing can replay. With storage still refusing, the later one lands and is owed in turn. After storage recovers, the next flush settles it.
  - **Test:** "a later replacement of the file is not done while the earlier one's retirement is owed", using r20's fixture, then export C. It fails on 81919f7, where C reported done at once. The test waits a macrotask before checking the caller: on the old code the direct call's promise resolves a few microtasks after vault quiet.
- **Blocker: a refused note marker could be reported kept, and lost at the second restart.** Fixed in three places.
  - **Commit:** `releaseLosers` reports a refused write of the newer note's record naming the older one. `persistOwn` then fails, so `preserveAccepted` returns false and the close asks. The mark stays on the key, so the next commit and the acknowledgement try again.
  - **Acknowledgement:** a landed note goes through `retireLanded`. If the tombstone naming the older record is refused, the note is owed: pending, the keep fails, and every flush and commit tries again.
  - **Recovery:** where the loader finds two records of one note, `takeNote` names the older record (an item record by its exact text, a legacy row by content) on the newer one's key. So the newer one's acknowledgement after a restart retires it, or leaves a tombstone naming it, instead of being acknowledged away while the older one stays loadable.
  - **Test:** "a newer note whose marker storage refuses is not kept, and the older record stays out through two restarts". This page's records may not name another record, so the marker and tombstone writes are refused. The keep fails, and two restarts each replay "newer" and never the older text. Once storage recovers, the tombstone is written, and a restart loads neither record. It fails on 81919f7, where the keep reported success.
- **Should-fix: a failed acknowledgement of a landed replacement was ignored.** Fixed. `retireLanded` treats the job's own text still at its key as replayable. It retries the removal, and the replacement is owed until it goes.
  - **Test:** "a replacement whose own record storage cannot remove after it lands is not done until it is". It fails on 81919f7, where the flush reported success at once.
- **Nit: the durability comment.** The comment in `quitFlush.ts` now covers:
  - the general owed rule, for notes and replacements;
  - a later replacement waiting behind an owed one;
  - that a settled older record may stay in storage, unread;
  - that a refused note marker is not kept;
  - the loader naming the older of two records.
- **Harness.** `scripts/ra-day/verify.sh` old mode adds the three r21 regression tests against 81919f7. I ran the same swaps by hand; I did not run `verify.sh`.
- **Checks run (narrow, through `heavy`, one job at a time):**
  - `tsc --noEmit` clean.
  - Vitest:
    - `saveBoundary`: 57 of 57;
    - the r20 wide set: 23 files, 368 of 368, run before the one test's macrotask wait was added; `saveBoundary` was run again after.
  - Old code, by hand: each of the three regression tests fails on 81919f7 at its assertion, with only `vaultWrite.ts` swapped back.
  - Not run: `npm test`, `verify.sh`, cargo (no Rust change), the real app.
- **Line count.** Against 0163ba8 with these fixes, the branch is +8953/−378 in 61 files.

## Review r22 (REVIEW_RA_r22.md, verdict FAIL at 2daf82b): what changed

The r13 follow-ups are still not started. Local main is not integrated, as before.

- **Blocker: a replacement already queued when an earlier replay became owed could finish with that replay still replayable.** Fixed where a landed replacement becomes owed (the bytes replay's landing). If a newer replacement of the same file is already queued, it takes the obligation over right then (`supersede`), as one submitted afterwards already did:
  - the owed entry goes;
  - the newer record names what the older one left: its exact text, its older texts, its key's markers, or its legacy row;
  - the record is stored again;
  - the older caller is chained to the newer one.

  So the newer one is done only once nothing of the older one can replay: removed, or named by the newer record or its tombstone. Otherwise it is owed in turn.
  - **Test:** "a replacement queued while an earlier replay was out takes over that replay's owed retirement". C is submitted while B, restored from another page, is out. Removal of B's record is refused, B lands, then C lands. A restart with removal still refused loads nothing. Once removal works, B's record goes. It fails on 2daf82b, where the restart replayed B's bytes.
- **Should-fix: a legacy row counted as retired unstripped.** Fixed. An owed entry can carry the legacy row its payload came from (`Owed.row`: a bytes row by content, a note by vault, path and generation). For a legacy key, `retireLanded` is done only once that row is gone (`moveDone` strips it and reads it back). So a failed strip is owed: pending, the keep fails, retried, and a later replacement waits behind it and takes it over.
  - **Test:** "a landed legacy replacement row storage cannot strip is owed, and a later replacement waits for it". It fails on 2daf82b, where the flush reported success at once.
- **Nit: the takeover sentence.** The comment in `quitFlush.ts` now names both cases, a replacement submitted while the earlier one is owed and one already queued when it became owed. It also says a legacy row must be gone too.
- **Harness.** `scripts/ra-day/verify.sh` old mode adds the two r22 regression tests against 2daf82b. I ran the same swaps by hand; I did not run `verify.sh`.
- **Checks run (narrow, through gheavy, one at a time):**
  - `tsc --noEmit` clean.
  - Vitest:
    - `saveBoundary`: 59 of 59;
    - the r21 wide set: 23 files, 370 of 370.
  - Old code, by hand: both regression tests fail on 2daf82b at their assertions, with only `vaultWrite.ts` swapped back.
  - Not run: `npm test`, `verify.sh`, cargo (no Rust change), the real app.
- **Line count.** Against 0163ba8 with these fixes, the branch is +9047/−378 in 61 files.

## Integrate main d460e82

Review r23 of 6f39f61 passed. `git merge main` (d460e82, with the RV and PQ merges) into `rebuild/s1208-ra`; the merge base is 0163ba8. Two files conflicted; everything else merged on its own.

- **`app/package.json`, the `test` script.** Both sides had added commands to the one chained line.
  - **Main added:** `test-property-paste` (PQ), and `test-reading`, `test-reading-blocks` and `test-editing-feel` (RV).
  - **RA added:** `test-ra-day`, `test-close-freeze` and `test-link-switch-guard`.

  The resolution takes main's line in its order and appends RA's three at the end. The script now has 102 commands, each once (checked by splitting on ` && `). `posttest` did not conflict and is unchanged, with 12 commands, each once.
- **`app/src/noteEditors.ts`, the imports.** Both sides added imports at the same place:
  - RA: `merge3` (the three-way merge of a save that met another writer) and `fileName` (its notices);
  - main: `calloutHeader` (RV's reading view folds).

  All three are kept; each is used. Main's other changes in the file merged on their own: the `syntaxTree` import, the scroll hold across a mode switch (`Hold`, `restore`, `holdTop`, `showMode`) and the callout check. They touch the view-mode code only, not RA's save, conflict-copy or close paths.
- **Checks run (through gheavy, one heavy job):**
  - `tsc --noEmit`: clean.
  - Vitest:
    - every test file that imports `noteEditors`, plus main's changed `editor/livePreview` and `editor/webEmbed` tests: 12 files, 265 of 265;
    - RA's targeted set (the r22 wide set): 23 files, 370 of 370.
  - Not run: the full suite, the browser scripts and a release build, as instructed.

## Measurements

Real app, main 180a5b8, headless sway; times include ~30–50 ms of harness. The full table is in the findings file.

- Cold start: 0.6–0.8 s to a settled window (day vault). On the 5k vault, under load 19, the note was drawn by ~1.1–1.4 s.
- Palette and switcher open in 31–47 ms. Note switch: first paint 49–84 ms, settled ~160 ms (a deliberate fade).
- Search: results follow each keystroke. On 5k with 2,691 hits, the list settled ~1.2 s after the last key (load 26).
- A key reaches the screen in the same time (~50–60 ms incl. harness) at the end or the top of a 1,853-line note as in a 5-line one.

Before and after for the fixes (behaviour, not speed):
- Sync during typing: the synced line was lost on disk; now both are kept.
- Restart with [note | canvas]: the keys went nowhere; now they reach the note.
- Close and reopen after moving the caret: it came back at the last tab change; now it comes back where it was.
- `$$`…`$$`: left a stray `$$`; now it closes cleanly.

## Checked in the real app with the fixed build

A debug Tauri build of this branch went into `/mnt/build/cargo/grove-s1208-ra`, through the gate and `--offline`. In the private sway:

- [Compost | Week board] with the note's pane active, then quit and reopen: the note's pane stayed active (Backlinks showed Compost) and a typed key landed in the note.
- Moving the caret, then quit and reopen: the caret came back where it was. Before, the saved `sel` stayed at the body start; now it was 284 (a table cell) and, in a second run, the clicked line.
- Typing at 60 ms a key while an outside atomic replace added a line: both the synced line and the typing were on disk.
- `$$`, Enter, `a^2 + b^2`, Enter, `$$`: one clean block.

## Tests run

All through the gate, one at a time. After each browser run, the tracked screenshots it rewrote were restored (`git checkout -- rebuild/round*-shots`).

After review r12's fixes (this branch at cb508e6):

- **`scripts/ra-day/verify.sh all`:** exit 0.
  - **New:** tsc is clean. Vitest on the 17 touched files: 302 pass. `test-ra-day.mjs`, `test-close-freeze.mjs`, `test-link-switch-guard.mjs` and `test-swap-lib.sh` pass.
  - **Old:** all 65 old-code checks fail on their named test with an assertion or panic, and the tree was restored after each. That is the 61 from earlier rounds (the two r11 race tests under their new names, still against 3e88c43) and 4 against c404987:
    - in both race tests, the cancel was never reported;
    - there was no `linkUpdateBlocked`;
    - in the browser, the dialog closed with no notice.
  - **The first run** (a20b916) exited 1 on two of the harness's own swaps:
    - `saveSeal.ts` is as it was at 3e88c43 again, so the r11 checks swap `links/update.ts` alone;
    - c404987's `links/update.ts` needs c404987's `saveSeal.ts` to load in the browser.
    Fixed in cb508e6, and the second run is the one reported.
- **`cargo test --offline`:** 327 passed, 7 ignored.
- **Debug Tauri build** (`--offline`): built.
- **Full Vitest:** 2070 of 2070 pass.
- **`npm test`** (68 commands, the new browser check among them): `test-r27a` and `test-r27g` fail, as on main; everything else passes.
- **Not checked in the real app:** a seal lasts milliseconds during a real switch, and there is no way to hold one from outside. The browser check uses real clicks in Chromium against the mock vault, with the seal set from the page.
- Screenshots were restored, and the tree was clean apart from these notes and the findings.

After review r11's fixes (this branch at 1dd9f28):

- **`scripts/ra-day/verify.sh all`:** exit 0.
  - **New:** tsc is clean. Vitest on the 17 touched files: 301 pass. `test-ra-day.mjs`, `test-close-freeze.mjs` and `test-swap-lib.sh` pass.
  - **Old:** all 61 old-code checks fail on their named test with an assertion or panic, and the tree was restored after each. That is the 56 from earlier rounds and 5 against 3e88c43:
    - in both race tests, `A.md` was rewritten and `B.md` was not;
    - the refusal said "a window is still saving";
    - the peer gave no answer at first;
    - the notice said "still point".
- **`cargo test --offline`:** 327 passed, 7 ignored.
- **Debug Tauri build** (`--offline`): built. It was used for the measurement.
- **Full Vitest:** 2069 of 2069 pass.
- **`npm test`**, with the gate busy:
  - `test-r27a` and `test-r27g` fail, as on main.
  - `test:geometry` (a 20 ms Ctrl+P frame) and `test-canvas-editing` (300-card drag frames) failed. Run alone, both passed.
- Screenshots were restored, and the tree was clean apart from these notes and the findings.

After review r10's fixes (this branch at 999a7d5):

- **`scripts/ra-day/verify.sh all`:** exit 0.
  - **New:** tsc is clean. Vitest on the 17 touched files: 298 pass. `test-ra-day.mjs`, `test-close-freeze.mjs` and `test-swap-lib.sh` pass.
  - **Old:** all 56 old-code checks fail on their named test with an assertion or panic, and the tree was restored after each. That is the 51 from earlier rounds and 5 against 2145a37:
    - the switch opened the new vault while the update was re-reading `B.md`;
    - the peer window agreed at once (`[true]`, not `[]`);
    - the stuck update did not keep the vault;
    - the failure callback was never called;
    - there was no `linkFailureLines`.
- **`cargo test --offline`:** 327 passed, 7 ignored.
- **Debug Tauri build** (`--offline`): built. It was used for the real-app check.
- **Full Vitest:** 2066 of 2066 pass.
- **`npm test`**, with the gate busy:
  - `test-r27a` and `test-r27g` fail, as on main.
  - `test-drawing-editor` (a task over 50 ms), `test-bases-kanban` (warm open), `test-bases-kanban-move` ("list new note") and `test:geometry` (a context-menu frame of 20 ms) failed. Run alone, each passed.
- Screenshots were restored, and the tree was clean apart from these notes and the findings.

After review r9's fixes (this branch at 6172b92):

- **`scripts/ra-day/verify.sh all`:** exit 0.
  - **New:** tsc is clean. Vitest on the 17 touched files: 292 pass. `test-ra-day.mjs`, `test-close-freeze.mjs` and `test-swap-lib.sh` pass.
  - **Old:** all 51 old-code checks fail on their named test with an assertion or panic, and the tree was restored after each. That is the 48 from earlier rounds and 3 against 933e08d:
    - the window was destroyed while the link update's write was held;
    - `Loaded.md` stayed "see [[Old]]";
    - the refused change resolved as "changed".
- **`cargo test --offline`:** 327 passed, 7 ignored.
- **Debug Tauri build** (`--offline`): built. It was used for the real-app check.
- **Full Vitest:** 2060 of 2060 pass.
- **`npm test`**, with the gate busy:
  - `test-r27a` and `test-r27g` fail, as on main.
  - `test-bases-kanban-move` ("list new note") failed. Run alone twice, it passed both times.
  - `test-links-embeds-edge-browser`, with the tightened alias check, passes.
- Screenshots were restored, and the tree was clean apart from these notes and the findings.

After review r8's fixes (this branch at 41cea65, then 93e0082 for one browser check):

- **`scripts/ra-day/verify.sh all`:** exit 0.
  - **New:** tsc is clean. Vitest on the 17 touched files: 289 pass. `test-ra-day.mjs` passes, and so do `test-close-freeze.mjs` (6 checks) and `test-swap-lib.sh`.
  - **Old:** all 48 old-code checks fail on their named test with an assertion or panic, and the tree was restored after each. That is the 41 from earlier rounds and 7 against dee154f:
    - **The drag:** a card was added.
    - **The zoom chord:** the setting changed.
    - **The IME commit:** the card got "Cardう".
    - **A freeze that throws:** the window was destroyed without asking.
    - **A throw after the freeze:** no thaw.
    - **A part-way freeze:** there is no `freezeInSteps`.
    - **Settings while frozen:** `settings.set` took the change.
- **`cargo test --offline`:** 327 passed, 7 ignored.
- **Debug Tauri build** (`--offline`): built, with main's 4 warnings only. It was used for the real-app check.
- **Full Vitest:** 2057 of 2057 pass.
- **`npm test`**, with both gate slots busy:
  - `test-r27a` and `test-r27g` fail, as on main.
  - `test-links-embeds-edge-browser` failed on this branch. That is the race above: fixed, and it passes alone twice.
  - The others that failed under load all pass alone: `test:geometry` (a 20.5 ms menu frame), `test-bases-embed`, `test-bases-kanban`, `test-bases-kanban-move`, `test-bases-list`, `test-bases-edge` (all perf budgets), and `test-drawing-tools` (a 50 ms task budget, twice).
  - `test-close-freeze`, `test-ra-day`, `test-drawing-editor` and `test-canvas-cards`, run alone, pass.
- Screenshots were restored, and the tree was clean apart from these notes and the findings.

After review r7's fixes (this branch at its last code commit, 20c99e1):

- **`scripts/ra-day/verify.sh all`:** exit 0.
  - **New:** tsc is clean. Vitest on the 17 touched files: 285 pass. `test-ra-day.mjs` and `test-swap-lib.sh` pass.
  - **Old:** all 41 old-code checks fail on their named test with an assertion or panic, and the tree was restored after each. That is the 37 from earlier rounds and 4 against e5f61aa:
    - The freeze: the edit made while `destroy()` was held was applied (`'old typed while the window was going'`, not `'old'`).
    - The deadline: at 2 s the dialog had not been asked, because the second pass had a fresh 2 s.
    - The input block: there is no `blockInput`.
    - The claim lookup: `[Removed(…)]` instead of `[Left(aside)]`.
- **`cargo test --offline`:** 325 passed, 2 failed, 7 ignored, with both gate slots busy.
  - The 2 failures were `link_page_tests::…_stays_quick` timing tests, which this branch does not touch. The same test also failed once under load in an earlier round's log.
  - Rerun alone, twice, all 9 `link_page_tests` pass.
- **Debug Tauri build** (`--offline`, into `/mnt/build/cargo/grove-s1208-ra`): built, with main's 4 warnings only.
- **Full Vitest:** 2053 of 2053 pass.
- **`npm test`:** only `test-r27a` and `test-r27g` fail, both as on main.
- Screenshots were restored, and the tree was clean apart from these notes and the findings.

After review r6's fixes (this branch at its last code commit, a3054dd):

- **`scripts/ra-day/verify.sh all`:** run at 18765df.
  - **New:** tsc is clean. Vitest on the 17 touched files passed 282 tests. `test-ra-day.mjs` and `test-swap-lib.sh` both pass.
  - **Old:** all 37 old-code checks failed on old code, and the tree was restored after each. That is the 34 from earlier rounds and 3 against f04e450:
    - The close typing: `writeNote` was never called with the typed text (`expected [] to deep equally contain [ 'Note.md', … ]`).
    - The claim: "the note is gone", with recovery reporting `Removed` and no file left.
    - The destroy retry: at 18765df it failed by rethrowing the first rejection, not on an assertion, so `verify.sh` counted it as "failed for another reason" and exited 1.
      - a3054dd makes the second request's outcome a value.
      - Rerun alone on f04e450's `quitFlush.ts`, it failed on the assertion: `destroy` was called 1 time, not 2.
      - On today's code all 31 `saveLoss.test.ts` tests pass.
- **`cargo test --offline`:** 326 passed, 7 ignored.
- **Debug Tauri build** (`--offline`, into `/mnt/build/cargo/grove-s1208-ra`): built, with main's 4 warnings only.
- **Full Vitest:** 2049 of 2050 passed.
  - `editor/config.test.ts` ("Enter in a long note just opened…") failed once while both gate slots were busy. Rerun alone, its 6 tests pass.
- **`npm test`:**
  - Under the same load, `test-r27a`, `test-r27g` and `test-bases-kanban` failed.
  - `test-r27a` and `test-r27g` fail on main as well (see Known gaps).
  - Rerun alone, `test-bases-kanban` passes. So do the other timing-sensitive browser checks: browser discovery, canvas zoom trace, feel, graph worker, friction, tabs and link-refresh guards.
- Screenshots were restored, and the tree was clean apart from these notes and the findings.

After review r5's fixes (this branch at its last code commit, c6186e4):

- **`scripts/ra-day/verify.sh all`:** exit 0.
  - New: tsc is clean; Vitest on the 17 touched files: 280 pass; `test-ra-day.mjs` passes; `test-swap-lib.sh` passes its 3 checks.
  - Old: all 34 old-code checks fail on their named test with an assertion or panic, and the tree was restored after each:
    - the 31 from earlier rounds;
    - 3 against 25c1a0c:
      - the close: the confirm was never asked and the window was destroyed;
      - the race: the note was deleted;
      - the old-build aside: `[]` instead of `Unrecognised`.
- **Rust:** `cargo test --offline`: 325 passed, 0 failed, 7 ignored. The 4 dead-code warnings are main's.
- **All unit tests:** 136 files, 2,048 tests pass.
- **Full `npm test`:** it stops at `test-r27a.mjs` "status bar is a right-hand cluster" after 1,459 passing checks, as on main.
  - The 32 commands between Vitest and `test-r27a.mjs`, run one by one: 31 pass, and `test-r27a.mjs` fails the same way.
  - The 66 commands after it: 65 pass. `test-r27g.mjs` fails, and fails the same way with main's versions of the changed frontend files swapped in.
  - Screenshots were restored and the tree was clean.
- **Debug Tauri build:** main's 4 warnings only. The real-app checks are in the r5 section above.

After review r4's fixes (this branch at its last code commit, 29b959b):

- **`scripts/ra-day/verify.sh all`:** exit 0.
  - New: tsc is clean; Vitest on the 17 touched files: 278 pass; `scripts/test-ra-day.mjs` passes all its checks; `scripts/ra-day/test-swap-lib.sh` passes its 3 checks.
  - Old: all 31 old-code checks fail on their named test with an assertion or panic, and the tree was restored after each:
    - the 26 from earlier rounds, still failing, as before;
    - 3 Rust checks with 5d3f0e2's exclusive create put back:
      - the move kept no source: `None` instead of "the only intact version";
      - the receipt named inode 1460685, and the path held 1460686;
      - the save stopped part way.
    - 1 Rust check with 5d3f0e2's recovery: the other machine's aside was removed;
    - 1 check with 5d3f0e2's swap helpers: the run went on with exit 0 after the failed restore, and the saved original was overwritten.
  - After this run, the save test was reordered so that the restart check comes before the missing-note check. On 5d3f0e2's fallback the first run had failed on the missing note being created. The reordered test was run on its own through the gate: it passes on today's code, and on 5d3f0e2's fallback it fails with the note `Some("")` on its path after the restart, instead of "the note\n". That is the reviewer's case.
- **Rust:** `cargo test --offline`: 323 passed, 0 failed, 7 ignored. The 4 dead-code warnings are main's.
- **Debug Tauri build** of the last code: main's 4 warnings only. It was used for the real-app check below.
- **Vitest and `npm test`:** not rerun in full. This round changed no frontend file; the touched-file Vitest set and `test-ra-day.mjs` ran in `verify.sh` above. The full runs after r3 are below.
- **Real app** (debug build of this branch, private headless sway, real keys through `vinput.py`). Three asides in the new name format were left in the test vault, each with a pid that is gone:
  - "Bird calls.md" moved aside by this machine with nothing at its path: back at its path on open, and listed.
  - A draft for "Color theory.md" that never went in, with its seal: removed, with no copy, and the note untouched.
  - An empty placeholder from another machine (tag `0badc0de`) next to "Garden shed.md": left as it was (`Left` in the log). It was removed by hand afterwards.

  Then r2's three typing cases on Compost.md were run again, and all passed: both versions on disk at +250 ms and with the reply words; later typing saved; on the same line, the typed line kept and one copy holding the phone's line. No `.grove-tmp` file and no aside of this machine was left. The app, the input daemon and sway were stopped.

After review r3's fixes (this branch at its last code commit, e84c3b7):

- **`scripts/ra-day/verify.sh new`:** exit 0. tsc is clean; Vitest on the 17 touched files: 278 tests pass; `scripts/test-ra-day.mjs` passes all its checks.
- **`scripts/ra-day/verify.sh old`:** exit 0. All 26 old-code checks fail on their named test with an assertion or panic, and the tree was restored after each.
  - The 18 from earlier rounds. r2's rollback test was rewritten as r3's B/C/D test and is counted there.
  - 6 Rust checks against aced35b, each with the old function put back by `old-rust.py`:
    - B/C/D: `Changed("D")` and B gone;
    - large and Latin-1: the version missing after the restart;
    - crash after the exchange: no copy of the phone's version after the restart;
    - crash after the move aside: the note missing;
    - a replace after the check: `Changed` instead of a kept copy;
    - the last resort: the phone's file replaced.
  - 2 TypeScript checks against aced35b: a kept reply was taken as a failed save, and a replay as not done.
  - The first run of the Rust checks did not build: aced35b's `write_note_based` calls `editor_text`, which today's file no longer has. `old-rust.py` now brings it along, and the rerun passed as above.
- **All unit tests:** 136 files, 2,046 tests pass.
- **Rust:** `cargo test --offline`: 319 passed, 0 failed, 7 ignored. The 4 dead-code warnings are main's.
- **Debug Tauri build** of the last code: built with main's 4 warnings only; used for the real-app checks below.
- **Full `npm test`:** this run stopped earlier than the others. Under the gate's load, `bases/edge.test.ts` "sorts 10,000 rows inside the 50ms ceiling" took 51.45 ms. That file is untouched here, it passed in the full Vitest run above, and it passed again on its own.
  - The 32 commands between Vitest and `test-r27a.mjs` were then run one by one: 31 pass, and `test-r27a.mjs` fails on "status bar is a right-hand cluster", as on main.
  - The 66 commands after it, run one by one: 65 pass. `test-r27g.mjs` fails, and fails the same way with main's versions of the changed frontend files swapped in.
  - Screenshots were restored and the tree was clean after the runs.
- **Real app** (debug build of this branch, private headless sway, real keys through `vinput.py`):
  - Two asides were left in the test vault as a crash would leave them, both with a pid that is gone:
    - "Bird calls.md" moved aside with nothing at its path. On open it was back at its path, listed in the explorer.
    - "Garden shed.md" moved aside with a different note at the path. That note stayed, and the old version became "Garden shed (conflicted copy 2026-12-08 1737).md", listed in the explorer.
  - Typing in Compost.md while another program saved it (r2's three cases, rerun):
    - an outside save 250 ms after the last key: both on disk;
    - a save carrying the reply words: both on disk, and later typing saved;
    - the same line changed on both sides: the typed line kept, one conflicted copy with the phone's line, and the notice named it.
  - No `.grove-tmp` or `.grove-aside` file was left. The app, the input daemon and sway were stopped afterwards.
  - The race that `note-saved-other-kept` reports is microseconds wide and is not reachable by hand. It is covered by the Rust and TypeScript tests above.

After review r2's fixes (this branch at its last commit):

- **`scripts/ra-day/verify.sh new`:** exit 0. tsc is clean; Vitest on the 16 touched files gives 264 tests passing; `scripts/test-ra-day.mjs` passes all its checks. (`links/update.test.ts` was added to its list afterwards and passes in the full run below.)
- **`scripts/ra-day/verify.sh old`:** exit 0. All 19 old-code checks fail on their named test with an assertion, and the tree was restored after each:
  - the 10 from earlier rounds, as before;
  - 6 against 4907269:
    - the reply words: the typing never reached disk;
    - the queued save: "a typed\nb\nc" instead of the merge;
    - the conflicting replay: the phone's line was lost;
    - the page reload: the snapshot had no base;
    - the link update: the phone's line was lost;
    - the hotkeys: `['slash']` instead of `['question']`;
  - 3 Rust tests against 4907269's `write_note_based`. The results were `Some("B")` instead of `Some("C")`, `None` (blind create) instead of `Some("synced\n")`, and `None` (blind replace) instead of `Some("theirs")`.
- **All unit tests:** 136 files, 2,044 tests pass. The run found 8 `links/update.test.ts` assertions that expected the old three-argument `updateNoteText` call; they now expect the base.
- **Rust:** `cargo test --offline` gives 315 passed, 0 failed, 7 ignored. After a last change to the rollback's give-up path, the 57 `vault::` tests were run again and pass. The 4 dead-code warnings are main's (none of those items is in this diff).
- **Debug Tauri build** of the last code, used for the real-app checks in the r2 section above.
- **Full `npm test`:** the same as in r1. It stops at main's `test-r27a.mjs` after 1,459 passing checks. Of the 66 commands after it, run one by one, 65 pass and `test-r27g.mjs` fails, and it fails the same way with main's versions of all 14 changed frontend files swapped in. Screenshots were restored and the tree was clean after the runs.

After review r1's fixes (4907269):

- **`scripts/ra-day/verify.sh all`:** exit 0.
  - tsc is clean.
  - Vitest on the 12 touched files: 224 tests pass.
  - `scripts/test-ra-day.mjs`: 27 checks pass.
  - All ten old-code checks fail on their named test with an `AssertionError`.
    - Against main:
      - `pane.ts`: "was 1";
      - `noteEditors.ts`: four merge cases;
      - `mathPair.ts`: the stray `$$`;
      - `commands.ts`: AZERTY Ctrl+Z;
      - `quitFlush.ts`: no remember before destroy.
    - Against 9a9099a:
      - `noteEditors.ts`: the outside save during the delay, the save in flight, the slow reload, and the conflict copy. Also "Meet at 91" instead of "Meet at 11".
      - `test-ra-day.mjs` with 9a9099a's `noteEditors.ts`: the synced task was lost on disk.
      - `mathPair.ts`: the blank line between two blocks was swallowed.
      - `commands.ts`: AZERTY Ctrl+Shift+Z was recorded as `{key:"w"}` and did not replay.
- **All unit tests:** 135 files, 2,038 tests pass; tsc is clean.
- **Rust:** `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-ra cargo test --offline` gives 312 passed, 0 failed, 7 ignored. That includes `an_editor_save_replaces_only_the_text_it_last_saw` and `an_editor_save_puts_back_a_replace_that_lands_after_its_check`, which uses the `before_rename` hook to land a write between the check and the exchange.
- **Debug Tauri build:** `npx tauri build --debug --no-bundle -- --offline` built clean. It was used for the real-app checks above.
- **Full `npm test`:** run once. It stops at `test-r27a.mjs` "status bar is a right-hand cluster", after the same 1,459 passing checks as in the first pass. That check fails the same way on main 180a5b8 (checked in the first pass with main's sources swapped in). Every command after it in `test` and `posttest` (66 commands) was then run one by one: 65 pass. `test-r27g.mjs` "pills are 13px normal text…" fails, and fails the same way with main's versions of all 11 changed frontend files swapped in. Both failures are pre-existing on main and outside this round.

## Net line change (`git diff main...HEAD`, from the merge base, all of it)

| Area | Change | Files |
|---|---|---|
| **Production code, TypeScript** | +1043 / −118 | `noteEditors.ts` +207/−39, `editGate.ts` +146 (new: the close's edit gate, input guard, drag registry and tracked work), `quitFlush.ts` +135/−13, `vaultWrite.ts` +114/−11, `editor/merge3.ts` +82, `editor/mathPair.ts` +51, `fileOps.ts` +48/−7, `main.ts` +49/−6, `links/update.ts` +69/−4, `vaultSwitch.ts` +61/−18, `commands.ts` +32/−12, `drawing/view.ts` +9, `shell/dom.ts` +6, `shell/vaultSwitcher.ts` +6/−1, `inputGuard.ts` +5 (new), `settings/store.ts` +5, `canvas/view.ts` +4, `shell/pane.ts` +4/−2, `api.ts` +3/−1, `fileRecovery/restore.ts` +3/−2, `workspace.ts` +3/−1, `shell/backlinksView.ts` +1/−1 |
| **Production code, Rust** | +684 / −25 | `fsutil.rs` +443/−16 (aside staging, `move_aside`, `keep_as_copy`, `recover_asides` with machine tags, seals and one-rename claiming (`claim_move`), `stage_noreplace`/`publish_staged`, and test-only hooks), `vault.rs` +205/−1 (`write_note_based` and its create and move-aside paths), `lib.rs` +34/−7, `write_dispatch.rs` +2/−1 |
| Mock vault (browser tests only) | +6 / −1 | `mock/backend.ts` |
| Unit tests, TypeScript | +1430 / −69 | `saveLoss.test.ts` +510/−24, `saveBarrier.test.ts` +270/−1, `saveMerge.test.ts` +210 (new), `replayBase.test.ts` +144 (new), `commands.test.ts` +63, `merge3.test.ts` +61 (new), `reloadPlace.test.ts` +59/−13, `mathPair.test.ts` +37/−3, `readOrdering.test.ts` +11/−5, `links/update.test.ts` +51/−9, `saveFailureNotice.test.ts` +8/−8, `saveBoundary.test.ts` +5/−5, `restoreGuard.test.ts` +1/−1 |
| Unit tests, Rust | +507 / −4 | `vault.rs` +421/−4 (fifteen save and recovery tests and their helpers; main's two create-fallback tests now expect the refusal), `fsutil.rs` +86 (three fallback tests) |
| Browser tests in `npm test` | +395 / −4 | `scripts/test-ra-day.mjs` +200 (new), `scripts/test-close-freeze.mjs` +131 (new), `scripts/test-link-switch-guard.mjs` +52 (new), `scripts/test-links-embeds-edge-browser.mjs` +12/−4 (reads the visible, placed tooltip) |
| `package.json` | +1 / −1 | `test-ra-day.mjs`, `test-close-freeze.mjs` and `test-link-switch-guard.mjs` added to `npm test` |
| **Persistent harness** (not run by `npm test`) | +982 | `scripts/ra-day-vault.mjs` +319 (test vault generator), `scripts/ra-day/vinput.py` +200 (private-sway virtual input), `scripts/ra-day/verify.sh` +213, `scripts/ra-day/old-rust.py` +139 (puts one fix's old Rust back for verify.sh), `scripts/ra-day/measure.py` +41, `scripts/ra-day/swap-lib.sh` +36 and `test-swap-lib.sh` +34 |
| Documents | +1319 | `S1208_RA_TASK.md` +53 (the brief), `S1208_RA_FINDINGS.md` +194, this file +1072 |
| **Total** | +6367 / −222 | 55 files (code and harness +5048 / −222 in 52 of them) |

The earlier rounds' tables used `main..HEAD`; main has moved on since, so this one counts from the merge base.

## Known gaps

- **What the save guard covers, and what it does not:**
  - **Covered.** Every note write Grove computes from an earlier read carries that read as its base and replaces only that text. That includes editor saves, queued saves (also across a page reload) and link updates on closed notes.
  - **Not covered.** A restore save checks the file's identity instead, as before. Canvas and drawing saves, property edits and attachment writes are not guarded.
  - **No atomic compare-and-swap.** The check and the publish are two steps.
    - With `RENAME_EXCHANGE`, a version that lands between them is kept as a conflicted copy, not merged.
    - Without it, the note is away from its path for that moment.
  - **Aside recovery.** It runs when a vault is opened, only for asides this machine made, once the process that made them is gone. On a shared vault, an aside from a machine that crashed stays hidden until that machine opens the vault again. Cloned machine ids and separate pid namespaces are not supported for automatic recovery (see the findings). Asides from builds before r4 are left and logged.
  - **Not a power-loss guarantee.** The publish steps do not all sync the folder afterwards.
  - **In-place writers.** A program that rewrites the note's file in place, holding it open across a save, can lose what it writes after Grove read the aside. Rename-based savers are not affected.
  - **Closing.** From the last pending check until the native window is gone, one edit gate is shut. Note editors, canvases, drawings, settings and commands refuse edits, and the input guard installed first on window stops every input event (r7, r8). The guard stops only the listed input events, and only the guarded APIs refuse edits; work that was already running resumes without an input event. A rename's accepted link updates are tracked: the close waits for them and saves what they wrote (r9), and a vault switch waits for them or is refused (r10). While a switch has the window sealed, "Update links?" refuses Update and says why (r12). During a very large link update with the renamed note's linked-mentions pane open, the pane redraws on each rewritten note: with 546 notes, the update took about 50 s and the vault menu's delay grew to 465 ms (r11's measurement; findings item 14). That is not fixed yet. A link source the index does not know is never offered to the update (findings item 15). Work already handed to the backend (an attachment copy, the rename itself) is not a pending save and is not gated. A close that is forced (the process killed, a crash) gets no dialog and loses typing not yet saved.
  - **Unsupported file systems.** With neither `RENAME_NOREPLACE` nor hard links (some FUSE file systems), based saves and new notes are refused, and closing asks before discarding the unsaved text (r5). Recovery claims an aside in one rename even without `RENAME_NOREPLACE`, never with a link and an unlink (r6). The rest of Grove's writes (ordinary replace, restore) still use a plain rename as on main.
  - **Long note names.** Aside names add about 63 bytes to the note's name. A save of a note whose name is over about 190 bytes (about 63 CJK characters) fails with "file name too long" instead of saving; closing then asks before discarding the typing (r5). Temps already add about 40 bytes.
- **Conflicts are line-sized:** two edits on the same line, or on lines that touch, are a conflict even when they would merge by character. Nothing is lost (the outside version is in the copy), but a busy shared line gives more copies than a character merge would. Grove has no merge view; the user compares the note and its copy by hand.
- **A save that reports an error after the exchange:** if moving the displaced version to a copy fails (a full disk, say), the save reports it, and the version stays at its `.grove-aside` name until the next vault open keeps it as a copy. The tests reach the crash case, not this one.
- **Pre-existing on main:** `test-r27a` and `test-r27g` fail (status-bar and empty-tab pill style checks). Not touched here.
- **Logged for other rounds, not fixed:**
  - OB: `alwaysUpdateLinks` is not read from `.obsidian/app.json`.
  - RV: the folder hint in link autocomplete has no gap; `Note#Heading` links are shown raw.
  - SM: the switch fade; the canvas edge label hidden under a card.
  - Bases: link properties show as raw text.
- **No GPU path:** the headless sway had no DRM device, so WebKit painted without DMA-BUF. Paint numbers on a real session should be the same or better.
