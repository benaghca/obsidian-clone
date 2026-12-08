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

- **Backend (`vault.rs` `write_note_based`, `lib.rs`, `write_dispatch.rs`):** `write_note` takes an optional `base`, the text the editor last read or wrote. With it, the note is replaced only while it still holds that text, compared in editor form (BOM and CRLF ignored; the file keeps its own). The new bytes are published with `RENAME_EXCHANGE` and the displaced file is checked again, so another writer's replace that lands between the check and the publish is put back, not lost. Otherwise nothing is written and the error `note-changed-since-read` carries the text on disk. A file system without `RENAME_EXCHANGE` (EINVAL, ENOSYS, EOPNOTSUPP) falls back to the plain replace after the check, so saves never stop working there.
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

After the review fixes (HEAD of this branch):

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

## Net line change (`git diff main..HEAD`, all of it)

| Area | Change | Files |
|---|---|---|
| **Production code, TypeScript** | +357 / −37 | `noteEditors.ts` +149/−17, `editor/merge3.ts` +82, `editor/mathPair.ts` +51, `commands.ts` +26/−10, `vaultWrite.ts` +18/−2, `fileOps.ts` +11, `quitFlush.ts` +9/−2, `shell/pane.ts` +4/−2, `api.ts` +3/−1, `main.ts` +2/−2, `workspace.ts` +2/−1 |
| **Production code, Rust** | +72 / −7 | `vault.rs` +54 (`write_note_based`), `lib.rs` +16/−6, `write_dispatch.rs` +2/−1 |
| Mock vault (browser tests only) | +6 / −1 | `mock/backend.ts` |
| Unit tests, TypeScript | +446 / −56 | `saveMerge.test.ts` +175 (new), `merge3.test.ts` +61 (new), `reloadPlace.test.ts` +59/−13, `commands.test.ts` +45, `saveLoss.test.ts` +44/−21, `mathPair.test.ts` +37/−3, `readOrdering.test.ts` +11/−5, `saveFailureNotice.test.ts` +8/−8, `saveBoundary.test.ts` +5/−5, `restoreGuard.test.ts` +1/−1 |
| Unit tests, Rust | +36 | two tests in `vault.rs` |
| Browser test in `npm test` | +200 | `scripts/test-ra-day.mjs` (new) |
| `package.json` | +1 / −1 | `test-ra-day.mjs` added to `npm test` |
| **Persistent harness** (not run by `npm test`) | +616 | `scripts/ra-day-vault.mjs` +319 (test vault generator), `scripts/ra-day/vinput.py` +200 (private-sway virtual input), `scripts/ra-day/verify.sh` +56, `scripts/ra-day/measure.py` +41 |
| Documents | +333 | `S1208_RA_TASK.md` +53 (the brief), `S1208_RA_FINDINGS.md` +116, this file +164 |
| **Total** | +2067 / −102 | 34 files |

## Known gaps

- **Write race (closed in review):** an editor save can no longer replace text it has not seen. Writers other than the editor (link updates on rename, a queued save replayed after a vault switch) still write unconditionally, as before. If one of them changes an open note, the editor's next save is refused and merges it, which is the intended outcome.
- **Conflicts are line-sized:** two edits on the same line, or on lines that touch, are a conflict even when they would merge by character. Nothing is lost (the outside version is in the copy), but a busy shared line gives more copies than a character merge would. Grove has no merge view; the user compares the note and its copy by hand.
- **Outside write while the exchange is put back:** if putting a displaced file back fails, its bytes stay at the temp name next to the note and the save reports a conflict. The tests did not reach this path.
- **Pre-existing on main:** `test-r27a` and `test-r27g` fail (status-bar and empty-tab pill style checks). Not touched here.
- **Logged for other rounds, not fixed:**
  - OB: `alwaysUpdateLinks` is not read from `.obsidian/app.json`.
  - RV: the folder hint in link autocomplete has no gap; `Note#Heading` links are shown raw.
  - SM: the switch fade; the canvas edge label hidden under a card.
  - Bases: link properties show as raw text.
- **No GPU path:** the headless sway had no DRM device, so WebKit painted without DMA-BUF. Paint numbers on a real session should be the same or better.
