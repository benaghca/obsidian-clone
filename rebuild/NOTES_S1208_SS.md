# S1208 SS notes: ninth real-app day

Branch `rebuild/s1208-ss`, from main bce0f076 (plus the brief commit c423a0d3). Findings, with steps and Obsidian comparisons, are in `S1208_SS_FINDINGS.md`.

## What was done

1. **Real-app day.** The Tauri debug build of bce0f076 ran in a private headless sway on a fresh test vault (`/tmp/grove-s1208-ss-vault`), with real pointer and keyboard input and grim screenshots.
   - The day covered boards after renames, moves and a restart, file cards, saving from two windows, everyday editing, links, embeds, tables, a base, search, tabs and splits, and keyboard-only use.
2. **Obsidian 1.15.1**, offline in its own user and network namespace and in the same private sway, was compared on SR items 9, 11 and 12, the deleted-file card, and undoing a table away. For SR items 5 and 6, SR's own Obsidian comparison is cited.
3. **Seven fixes**, each with a regression test that fails on bce0f076's sources and passes now. Each fix was re-checked in the real app (screenshots d26–d32).

## Fixes

| # | Finding | Kind | Change |
|---|---|---|---|
| 1 | Undo that takes a table away (or a redo that leaves the cell) left focus on the page; Ctrl+Shift+Z did nothing | broken daily flow | `editor/tables.ts`: `dropCell` hands the keyboard back to the note when the cell had it and nothing else took it |
| 2 | SR 11: Ctrl+O right after "New canvas" lost its typing to the new board | broken daily flow | `shell/pane.ts`: `focusDrawn`; a board or drawing drawn under a modal takes the keyboard after the modal closes, if nothing else has it |
| 3 | A deleted note's file card kept its text, even on a board opened later | rough spot | `editorHost.ts`: on each file list, cached text of notes no longer listed is dropped; a watched note that leaves or comes back is reloaded |
| 4 | SR 12: Delete, Move, Reveal and Copy path not offered on a board. Also a deleted board's tab kept its icon with no name | rough spot | `appCommands.ts`: these five use `file()`. `tabs.ts`: `tabForgets` empties a file view's tab |
| 5 | SR 9: a file dropped on a drawn image embed was glued onto its line | rough spot | `shell/treeDrag.ts`: `overDrawnBlock`; no caret and no drop over a drawn embed or block widget (as Obsidian) |
| 6 | SR 6: base columns header-sized, cutting names and links | rough spot | `bases/view.ts`: automatic width measures the first 40 rows' text, capped at 320 px |
| 7 | SR 5: a cell left by Escape or a click stayed padded wider in the source | rough spot | `editor/tables.ts`: `realign` on leaving a cell that was edited, through `padChanges` (padding only, kept out of undo history) |

## Real-app checks of the fixes (same app, sources served by the round's Vite)

1. **Fix 1:** Insert table, `A`, Tab, `B`. Three Ctrl+Z left the note focused (it was `body` before). Four Ctrl+Shift+Z brought back every step, and focus stayed in the note. A key typed afterwards went into the first cell.
2. **Fix 2:**
   - A focus log showed the switcher input keeping focus through the board's mount. Before the fix, `div.view-content.canvas-view` took focus 11 ms after the switcher opened.
   - The switcher listed Ada Park (d27). Escape gave the board the keyboard, and Ctrl+O then opened a note normally.
3. **Fix 3:** deleting `Habit loops` from the explorer with the board open turned its card into `File not found: Notes/Habit loops.md` straight away (d28). Copying the file back on disk brought the card's text back.
4. **Fix 4:**
   - On `Templates/Week board.canvas`, the palette offered all six file commands.
   - "Move current file to another folder" → `Notes` moved the board, and the tab followed with the keyboard on the board.
   - "Delete current file" on a scratch board moved it to `.trash/Inbox/`, and the tab read "New tab" with no icon (d31).
5. **Fix 5:** drops on both halves of the drawn `![[diagram-0.png]]` and on a drawn table changed nothing, and no file moved. A drop on a line of text inserted `[[Habit loops]]` as before (then undone).
6. **Fix 6:** in `Notes/Projects.base`, the columns were file name 128, Status 74, owner 112 and due 641 px (last column fills). Every name and owner showed in full (d32); before, all were cut (d14).
7. **Fix 7:**
   - Escape after `Ops` gave `| Ops        |       |`, aligned with the other rows. Ctrl+Z ×3 then Ctrl+Shift+Z ×3 kept the text right at every step.
   - Typing in an empty cell and clicking below the table re-padded the whole table to the new width. Ctrl+Z removed the typing.
   - After narrowing fix 7 to edited visits (see the full-suite notes), the real app was checked again on a hand-written table (`|---|---|`, d34):
     - Clicking a cell and pressing Escape, then clicking a cell and clicking away, left the file byte for byte as written, with the same mtime.
     - Typing `0` and pressing Escape re-padded the table.
     - Ctrl+Z took the `0` away, with the caret back in its cell; Ctrl+Shift+Z brought it back.

## Regression tests

- **`scripts/test-s1208-ss.mjs`** (in `npm test`, after test-s1208-sk): sections 1–7 above, driven by CDP key and mouse input in the scratch vault. It includes a timed 3000-row base open.
- **`src/tabs.test.ts`:** a deleted board, base, drawing, image or PDF leaves its tab empty; a local graph keeps its kind; a tab whose file still exists is untouched.
- **`src/editor/tables.test.ts`:** `padChanges` changes only spaces and dashes. Kept out of history, undo and redo still step through the typing. It returns null when the shape would change.
- **On bce0f076's sources** (the seven source files swapped in by a gated job, restored after and checked by `cmp`):
  - vitest: the 4 new tests fail, and the 18 others in those files pass.
  - The browser test: 21 checks fail, covering fixes 1, 2, 3, 4, 6 and 7. The hand-written-table check was added afterwards. It passes on bce0f076, which never re-padded on Escape: it guards fix 7 against rewriting untouched tables rather than proving a regression.
  - The drop check first passed on old code, because a note embed draws its own editor and was never a drop target. It was rewritten to use an image embed, as in the real app, and re-run on the old `treeDrag.ts`; see below.

- **The drop check on bce0f076's `treeDrag.ts`** (swapped in alone, then restored): the drops on the image gave `[[Table]][[Table]]![[pic.png]]`, so the check fails. With the fix, it passes.
- **Re-check of fix 3 after a rework.** Fix 3 first listened to remove/rename/create batches. That worked in the real app, where the disk watcher sends them, but not for a delete made in the app against the mock vault. It now keys on the file list, which covers both. In the real app with the final code:
  - the card turned to "File not found" straight away (d33) and came back when the file did;
  - a board closed and opened again after the delete also says "File not found".

### Other test runs on this tree (gated, one at a time)

- tsc: exit 0.
- vitest: 150 files, 2304 tests passed.
- test-s1208-ss, test-explorer-drag, test-friction, test-table-links, test-s1208-sk, test-bases-columns and test-bases: all exit 0.
- **test-bases-fit:** three checks asserted that a column opens header-sized ("embedded/standalone/hidden-group column starts at the header", `< 120`). Their bases put a very long value in the first rows, so with fix 6 they open at the 320 px cap.
  - They now check `<= 321` ("starts within the opening cap"), with a comment.
  - Every fit check after them is unchanged and passes: 320 → 872 px, and the hidden group is still left out of the fit.
  - The hidden group's text counting at open is the same rule the file already tests for pills ("hidden pill sets the automatic width").

### Full suite (`npm test`, all 124 commands one at a time in one gated job, each failure rerun once alone)

- **115 commands exited 0.** The `posttest` script's 15 commands (the bases suites, test-bases-card-links among them, plus fuzz-property-edit and test-relative-links) ran in their own gated job afterwards, on the final tree: all exited 0 on the first run.
- **Known failures, not chased:** test-r27a, test-r27g, test-canvas-notes and test-math (failed both runs).
- **`vitest run`:** exited 127 in that job only. The job ran each command with plain `bash -c`, outside npm, so `vitest` was not on the path. Run as `npx vitest run` in the jobs before and after it: 150 files, 2304 tests passed.
- **Four failures from this round's changes,** all fixed and passing in the rerun job afterwards:
  - **test-rw-day:** "typing after Escape starts a paragraph under the table". A hand-written table (`|---|---|`), clicked and left by Escape without typing, was re-padded by fix 7. That is a file rewritten by a mere visit, so the fault was in the code, not the test. Fix 7 now re-pads only when the visit changed the table (`edited`, set by the cell's own edits). test-s1208-ss also checks that a hand-written table clicked and left unchanged keeps its source.
  - **test-embed-typing** (3 checks) and **test-editing-feel** (1 check): exact source text after typing in a cell and leaving it by Escape. Every key still lands, in order; the rows are now padded, which is fix 7's intent. The expected strings are now the padded tables (the first one is word for word what the failing run produced). editing-feel compares the row's cells with padding collapsed.
  - **test-r27b:** "several selected files insert one link per line". Its earlier image drop had split "Milestones" into `Mile![[photo.png]]stones`, so `spot()` found no "Milestones". It then aimed at document position 0, the frontmatter drawn as the Properties block, which fix 5 now refuses. The drop now aims at the "Planning" line.
- **Rerun job, on the final tree:** tsc exit 0; vitest 150 files, 2304 tests passed; test-rw-day, test-embed-typing, test-editing-feel, test-r27b, test-bases-fit and test-table-links all exit 0. test-s1208-ss then passed strictly, all 42 checks.
- Tracked screenshots were restored after every job (`git checkout -- rebuild/round*-shots`).

## Measurements

- **Typing in the daily note** (real app, 54 keys): median 8 ms and max 18 ms from key to painted frame, no hitches.
- **Base open, 3000 rows** (headless Chromium, mock vault, from `ws.open` to the count and first cells painted): 29 ms with fix 6, 20 ms on bce0f076. Fix 6 measures at most 40 rows per column, whatever the base's size.
- **Lines:** app sources +147 / −19, net +128, in 7 files:

  | File | + | − |
  |---|---|---|
  | `editor/tables.ts` | 68 | 5 |
  | `shell/pane.ts` | 21 | 2 |
  | `shell/treeDrag.ts` | 15 | 3 |
  | `editorHost.ts` | 14 | 0 |
  | `bases/view.ts` | 14 | 2 |
  | `tabs.ts` | 8 | 1 |
  | `appCommands.ts` | 7 | 6 |

  - Tests: +332 new (test-s1208-ss.mjs 278, tables.test.ts +38, tabs.test.ts +16). Four existing tests were adjusted, +14 / −8 (test-bases-fit, test-editing-feel, test-embed-typing, test-r27b; why is under the test runs). `package.json` adds test-s1208-ss to `npm test`.
  - Real-app harness `scripts/ss-day/`: 319 lines, copied from `scripts/sk-day/` with the round's paths. It adds a `flog` probe question (focus moves and modals, with times).

## Leftovers and known gaps

- **Logged, not fixed** (steps in the findings, items 8–14):
  - focus after closing a split's last tab when a base or board is left (needs a focus path into `shell/pane.ts`, next to SQ's area);
  - Ctrl+Shift+T placing a split's tab;
  - search results by keyboard;
  - uneven padding in intermediate undo states;
  - base tabs and the file commands;
  - one stale nameless tab in a restored layout;
  - SR 7 (SN's area).
- **Fix 5 refuses drops over every block widget**, not only embeds: tables, callouts and the Properties block too. Before the fix, a drop on a table glued the link onto its first row. Obsidian was compared only on an image embed.
- **Fix 6 measures only the first 40 rows**, so a long value further down still opens cut, until a double-click fits the column.
- **Fix 6 counts a hidden group's text** in a column's opening width, as pills already were. A fit (double-click) leaves hidden groups out.
- **Item 9 in Obsidian:** the first fast drag did not start a native drag under the virtual pointer. A slow drag (press, pause, small moves) did, and those runs are the comparison.
