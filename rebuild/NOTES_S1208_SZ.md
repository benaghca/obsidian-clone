# S1208 SZ: Shift+Tab in the Linux app, New folder's name, block ids, explorer previews, and a sixteenth real-app day

Branch `rebuild/s1208-sz` from local main 1449167a. The day's findings, with steps and the Obsidian comparison, are in
`rebuild/S1208_SZ_FINDINGS.md`. Setup: the same file, top (app build, private sway, vaults, Obsidian).

## What changed

1. **Shift+Tab has a name in the Linux app** (findings 1). WebKitGTK reports Shift+Tab as `key "Unidentified"`,
   `code "Tab"` (xkb's `ISO_Left_Tab` keysym). CodeMirror falls back to the key code; Grove's own handlers don't.
   - Broken by it: the hotkey matcher (Ctrl+Shift+Tab), the confirm dialog's focus ring, the prompt with a side
     control, the menu, the quick switcher, a kanban card's move, and table cells.
   - The fix: `shell/keys.ts` redefines `KeyboardEvent.prototype.key` once, at load, so that "Unidentified" with
     code Tab reads as "Tab". `commands.ts` imports `keys.ts`, so this runs before any handler is installed.
   - No handler changed. The alternative was teaching each of the eight places separately, and the next one would
     miss it again.
2. **New folder keeps its name field** (findings 2). The explorer's `render()` (`shell/sidebar.ts`) rebuilds the
   whole tree on every "files" change. The watcher's report of the new folder came about 300 ms after the rename
   started, and the redraw replaced the field.
   - Now `startRename` notes the row being renamed. `render()` puts a redraw off while that row is still in the
     tree and still in the vault, and draws once when the field closes.
   - The field-closing hook is a new optional `onClose` argument of `editInPlace` (`shell/dom.ts`). Its two other
     callers are unchanged.
3. **Block ids are hidden in Reading view and previews** (findings 3). In `decorate` (`editor/livePreview.ts`), in
   Reading view only, a trailing ` ^id` (letters, digits, `-`) at the end of a Paragraph or a Task is hidden.
   - Hover previews draw in Reading view, so they hide it too.
   - Live Preview and the file are unchanged.
4. **Explorer notes preview on Ctrl+hover** (findings 4). A note's explorer row carries `data-preview-path`, the
   attribute search and backlink rows already use for `hoverPreview.ts`. Folders and non-note files don't.

Harness: `scripts/ra-day/vinput.py` gained `hold MOD` / `release MOD`, so Ctrl can stay down across moves and
clicks. That is how the Ctrl+hover and Ctrl+click checks ran.

## Regression tests

`scripts/test-s1208-sz.mjs` (added to `npm test`) uses headless Chromium with real CDP input:
- **1.** Ctrl+Shift+Tab and Shift+Tab sent as WebKitGTK sends them (`key "Unidentified"`, `code "Tab"`):
  - previous tab, twice;
  - the Delete dialog's Shift+Tab ring (Delete → checkbox → Cancel → checkbox), never outside the dialog;
  - Escape still cancels.
- **2.** New folder, then a "files" change, as the watcher sends one:
  - the field is still there and focused;
  - the typed name names the folder;
  - a later change is still drawn.
- **3.** Block ids:
  - Reading view hides a paragraph's and a task's id, and keeps a `^` inside a line;
  - Live Preview shows the id, and the file is unchanged;
  - a block link's hover preview has no id.
- **4.** Explorer row:
  - a plain hover opens nothing;
  - Ctrl+hover shows the note, and Escape closes it.

Counter-checks, through gheavy:
- **On 1449167a's code** (the four source files put back, `CHECK_SOFT=1` so the run goes on past a failure):
  10 checks fail, covering all four fixes:
  - Ctrl+Shift+Tab, twice;
  - the dialog ring stuck on Delete: `yes,yes,yes,yes`;
  - New folder's field, name and closed field;
  - both Reading view ids and the preview's id;
  - the explorer Ctrl+hover.
- **On the fixed tree:** all 22 pass.

## Full suite (final tree, through gheavy)

- `tsc --noEmit` is clean.
- Each of the 131 commands of `npm test` was run one by one. 127 pass, including `vitest run` (150 files,
  2320 tests) and `test-s1208-sz`.
- The 4 that fail are the known failures on main:
  - test-r27a: "status bar is a right-hand cluster";
  - test-r27g: "pills are 13px…";
  - test-canvas-notes: a bare `@codemirror/state` specifier;
  - test-math: "KaTeX fonts are loaded from the app itself".
- The screenshots the suite rewrote (round23–round32b) were restored with `git checkout`.

## Real-app checks (private sway, real input; screenshots in /tmp/grove-s1208-sz-shots)

- **Ctrl+Shift+Tab.**
  - With three tabs, it went to the previous tab, wrapped from the first to the last, and Ctrl+Tab went forward.
  - Before the fix, the key recorder showed `["Unidentified","Tab",ctrl,shift]` and nothing happened.
- **Delete dialog** (`promptDelete` turned on in the test vault for the check, then back off). I right-clicked
  `Untitled 1`, chose Delete, then pressed Shift+Tab four times.
  - Fixed: focus went checkbox, Cancel, Delete, checkbox (d41). Escape cancelled and the folder stayed.
  - With `keys.ts` put back to 1449167a's: focus went Cancel, checkbox, then the dialog's close button (d42).
- **Table** (SY's area, nothing of theirs changed): Shift+Tab went from "daily, small" to "Practice", then to
  "the core of [[Compost]]" (d43).
- **New folder.** I clicked New folder, typed `Projects 2027` and pressed Enter. The folder was named
  `Projects 2027`, with the watcher's report already in. On 1449167a, the same steps left `Untitled` and
  `Untitled 1`.
- **Block id.** Bayes rule in Reading view shows "What is the simplest example?" with no `^b83dae` (d37), and
  Bayes rule.md still has the id.
- **Explorer Ctrl+hover.**
  - Ctrl+hover on People/Ada Park shows its preview beside the dock (d40).
  - A plain hover opens nothing.
  - Getting there found the harness quirk in findings 10. The hover code was traced with a temporary log, which
    was taken out.

## Left as found (steps in the findings)

- 5: a heading or block link's preview shows the whole note, scrolled (a deliberate earlier design).
- 6: Reading view's footnote ↩ is on its own line.
- 7: the `[[` menu shows no "Display text" row after `|` and nothing after an unmatched `#`.
- 8: Shift+End stops before `#|]]`.
- 9: moving across table cells pads the table's source (SY's).
- 10: the harness's one-jump pointer under Ctrl.

## Overlaps

- **SY:** the Shift+Tab name reaches `editor/tables.ts`, so Shift+Tab in a table now goes to the previous cell in
  the app. That file was not touched. The padding in findings 9 is theirs.
- **Not touched:** SX, SV, RY (`main.ts` included) and SF.

## Net line change

- App source: +47 / -3 (net +44) in 4 files:
  - `shell/keys.ts` +21
  - `shell/sidebar.ts` +13 / -1
  - `editor/livePreview.ts` +9
  - `shell/dom.ts` +4 / -2
- Test: `scripts/test-s1208-sz.mjs`, 113 new lines, plus one entry in `package.json`.
- Harness: `vinput.py` +5.

## Review r1 fixes

Review: `REVIEW_SZ_r1.md` on 998d1f99 (2 should-fix, 4 nits). All are done.

1. **A refused rename no longer freezes the explorer** (`shell/sidebar.ts`, `shell/dom.ts`).
   - A redraw waits only while the name field has the keyboard, and runs when it loses it.
   - A refused name left open moves into its redrawn row with its draft and error, so other changes show at once.
   - New folder and Rename first settle the open field: its name is committed, or cancelled if it is refused.
     `editInPlace` returns that call. `onClose` now runs once even if Escape lands while a commit is in flight.
2. **A preview shows and opens the file whose row it is** (`shell/hoverPreview.ts`).
   - A side panel's path (explorer, search, backlinks) is no longer parsed as a link. The file's path and the
     anchor travel separately to the preview, to its open button and to the links inside it.
   - A Base's links are escaped link text, not paths, so `bases/linkText.ts` marks them `data-preview-link`. That is
     one attribute; RY's files (`cells.ts` and the rest) are untouched.
   - `hoverPreview.test.ts` had pinned the joined string `Note.md#Head`; it now checks the path and the anchor.
3. **Nits.**
   - The test adds a file while a name is being typed, presses Escape, and finds the new row with no other change.
   - `vinput.py`: a tap no longer releases a modifier that `hold` has down.
   - Block ids: also hidden on `#` headings, list items, and on their own line under a block (`editor/render.ts`
     leaves that line out of the spacing). The exact scope, with what is not covered, is in findings 3.
   - Drag, click-to-dismiss and footnote editing: steps, outcomes and what was not tried are in the findings,
     under "Checked and fine".

**Tests.** `test-s1208-sz.mjs` has 47 checks and all pass. With 998d1f99's sources put back, 10 of them fail:
the frozen list, the next New folder and Rename, the heading and own-line ids, and `Project#2.md`'s preview and open
button. That run then stops at the `[[#Part]]` link, which the wrong file's preview does not have, so the last few
checks were not reached on the old code.

**Real app** (private sway, real input):
- New folder, `Daily`, click in the note: refused with "There's already a file with the same name". A file written to
  the vault from outside then appeared in the list with the draft still open (d50). New folder again took the keyboard,
  and `After refusal` named it.
- Ctrl+hover on `Hash/Project.md` and `Hash/Project#2.md` showed each one's own text (d51); the open button opened
  `Hash/Project#2.md`, and no other note was made.
- `# Ids ^head-1` and an own-line `^fence1` under a code block are hidden, with an ordinary gap (d53).
- `hold shift`, `type Ab`, `release shift`, `type c` typed `ABc`.
- Rename from the row menu was checked in the browser test only.

**Through gheavy:**

- tsc: exit 0.
- vitest: 2319 of 2320 passed. The one failure was a timing check,
  `unlinked.test.ts` "is quick on a long note"; rerun alone it passed (4 of 4).
- test-s1208-sz: exit 0, 47 checks.
- Neighbours, run before the last unit-test-only edit: test-s1208-sn,
  test-nested-hover, test-round19-fixes, test-r27f, test-r27n, test-r27o,
  test-bases-card-links and test-reading exit 0. test-round18 has one failure,
  the Reading embedded H1 size, which already fails on main and is not in
  `npm test`.
- The full `npm test` was not rerun for r1; it last ran on 998d1f99.

**Net app source since 998d1f99:** 8 files, 78 lines added, 39 removed
(unit test included).

## Review r2 fixes

Review: `REVIEW_SZ_r2.md` on 42e5295d (1 should-fix, 1 nit). Both are done.

1. **The first click or drag after a waiting redraw is kept** (`shell/sidebar.ts`, `shell/treeDrag.ts`).
   - A press on a row (left or middle button) holds redraws until its click has been handled. The waiting redraw
     then runs.
   - Once the press becomes a drag, the waiting redraw runs at once and the drag goes on over the new rows, so the
     folder just named is a drop target. Later changes during a drag are drawn too; before, any change cancelled it.
     The drag ends only if something dragged is no longer in the vault.
   - The press itself can commit a rename. If that moves the pressed file (a file inside the folder being renamed),
     the click or drag follows it to its new path.
2. **Block id scan** (`editor/livePreview.ts`, `blockIdStart`): the id is matched first, then the spaces before it are
   trimmed in one pass. The old pattern took 22 s on a line with 200,000 spaces.

**Tests.** `test-s1208-sz.mjs` has 64 checks (17 new, section 2d), with real pointer input. With 42e5295d's
`sidebar.ts` and `treeDrag.ts` put back, 8 fail: click on a file, middle click, click on a folder, click inside the
renamed folder, drag start, a change during a drag, its drop target and the drop. `livePreview.test.ts` has 2 new
tests for `blockIdStart`; the old pattern was timed separately, not run in that test.

**Real app** (private sway, real input, the watcher reporting the new folder):
- New folder, wait 2 s, one click on `Ids`: it opened. With a name typed, one click on `People` closed it and the
  name was kept.
- New folder, `Zoo` typed, drag `Ids`: a file written from outside appeared and the drag went on. Naming the folder
  sorted it below `Zed`, so `Zed` was then under the pointer; the ghost said so and the file went there.
- Rename `Zed` to `Zeal`, then one click on `Ids` inside it: `Zeal/Ids.md` opened.

**Through gheavy** (final tree): tsc exit 0; vitest 2322 of 2322; test-s1208-sz 64, test-explorer-drag 65,
test-s1208-sn 61 and test-canvas-drops 65 checks, all exit 0. The full `npm test` was not rerun for r2; it last ran
on 998d1f99.

**Net app source since 42e5295d:** 3 files, 78 lines added, 18 removed (unit test not included).

## Integration with main 90adb415

Review r3 (`REVIEW_SZ_r3.md` on 2bccc4f1): PASS, 1 nit. Main brought SF (vault and history safety), SV (rename and
base link menus) and TA (Canvas `[[` menu).

- **Conflict:** only `package.json`'s `test` line. It is main's list with `test-s1208-sz.mjs` added at the end: 130
  scripts, every one from both sides, each once. No other file changed on both sides, so SZ's sources are as reviewed
  except for the nit.
- **r3 nit** (`shell/sidebar.ts`): the rename's blur listener has a name and is taken off when the edit ends, so
  renames ended with Escape no longer pile listeners up on a row. It stays through refused blurs in one edit.
- **Tests:** `test-s1208-sz.mjs` has 3 new checks (67 in all): a waiting change is drawn at each of two refused blurs
  in one edit, and three renames ended with Escape leave no blur listener. The last one fails with the removal taken
  out.

**Through gheavy, on the merged tree:** tsc exit 0; vitest 2340 of 2340; test-s1208-sz 67, test-explorer-drag 65,
test-s1208-sn 61, test-s1208-sv 30 and test-s1208-ta 50 checks, all exit 0; `audit:offline` (with its production
build) passed. Not run on the merged tree: the full `npm test`, the Rust tests (SZ has no Rust change) and the real
app.
