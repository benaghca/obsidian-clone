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
| 7 | SR 5: a cell left by Escape or a click stayed padded wider in the source | rough spot | `editor/tables.ts`: `realign` on leaving a cell that was edited, through `padChanges` (padding only; an undo step of its own since review r2) |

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
   - Escape after `Ops` gave `| Ops        |       |`, aligned with the other rows. Ctrl+Z ×3 then Ctrl+Shift+Z ×3 kept the text right at every step (re-padding was then kept out of history; see Review r2 fixes).
   - Typing in an empty cell and clicking below the table re-padded the whole table to the new width. Ctrl+Z removed the typing.
   - After narrowing fix 7 to edited visits (see the full-suite notes), the real app was checked again on a hand-written table (`|---|---|`, d34):
     - Clicking a cell and pressing Escape, then clicking a cell and clicking away, left the file byte for byte as written, with the same mtime.
     - Typing `0` and pressing Escape re-padded the table.
     - Ctrl+Z took the `0` away, with the caret back in its cell; Ctrl+Shift+Z brought it back.

## Regression tests

- **`scripts/test-s1208-ss.mjs`** (in `npm test`, after test-s1208-sk): sections 1–7 above, driven by CDP key and mouse input in the scratch vault. It includes a timed 3000-row base open.
- **`src/tabs.test.ts`:** a deleted board, base, drawing, image or PDF leaves its tab empty; a local graph keeps its kind; a tab whose file still exists is untouched.
- **`src/editor/tables.test.ts`:** `padChanges` changes only spaces and dashes. Undo and redo still step through the typing (r1; since r2 the re-pad is its own undo step, below). It returns null when the shape would change.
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

## Review r1 fixes

Review r1 (`REVIEW_SS_r1.md`, FAIL) found three should-fix problems, all in fix 7 and fix 1 in `editor/tables.ts`, and two nits. All are fixed. No other source file changed.

### 1. Re-padding could replace a cell's text and lose the typing's undo

`padChanges` cut rows at every `|`, escaped or not, and diffed each piece by common start and end. From a compact cell (`|xZ|` → `| xZ  |`), neither end matched, so the whole `xZ` was replaced. Existing undo history was mapped through that replacement.

The bug is confirmed, and it was worse than losing an undo. In the browser test on 4158c9ae's `tables.ts`, Ctrl+Z after Escape from a compact cell left a run of spaces and cell text (`a    b    ---  ---  xZ   y`) in the note. The same happened for an unevenly padded cell (`|  x|`), left by Escape or by a click.

**Fix:** `padChanges` now cuts each row with the table's own parser (`splitRow`: an escaped pipe, also one inside an inline code span, stays in its cell; corrected in r2, where an earlier version of this note said code spans in general).
- Every cell must read the same before and after. The one exception is the delimiter row's dashes, which may change length but keep the same alignment colons.
- Only the gaps between cells change. A gap holds spaces and the one pipe between two cells; the row's outer pipes may be added.
- Anything else returns null, and nothing is re-padded.
- A cell's text is therefore never inside a change, and the typing's undo and redo keep their place.

### 2. An undone edit still re-padded the table when it was left

The `edited` flag stayed set after the edit was undone (and across a move to another cell).

**Fix:** the flag is gone. The widget keeps the table's text from when the caret entered it (`visit`), taken when the cell editor is first made. On leaving (Escape, an arrow out, or a click elsewhere), the table is re-padded only if its text differs from that.
- An edit undone before leaving leaves the table byte for byte as written.
- Moving to another cell of the same table keeps the visit, so an edit made in one cell and still in place is padded when the table is left, whichever cell it is left from.
- The visit ends when the caret leaves the table any other way (an undo or redo taking it out), without re-padding.

### 3. Focus recovery could take focus back to the pane being left

**Fix (`dropCell`):** the note's editor takes the keyboard back only if all of these hold:
- the cell really had the keyboard. `owned` is kept by a document `focusin` listener, so it is still right when the cell's DOM leaves the page while focused (an undo taking the table away), and false for a cell that never had focus;
- nothing else has focus by the microtask;
- the editor is still on the page;
- its pane, if it is in one, is still the active pane (`mod-active`).

A press on another pane's tab header activates that pane on pointerdown, so the old note no longer takes it back. The deferred work in the click-outside handler now first checks that the widget is still on the page and still has its cell editor (before `posAtDOM` in `realign`), and `realign` checks this as well.

### Nits

- **test-bases-fit:** the three opening-width checks now require the 320 px cap (315–321 px), not just "at most the cap". Their first rows hold text longer than that, and the previous runs measured 320 px.
- **Hover-only control,** checked in the real app (r1-03, r1-04, r1-05):
  - The table's `</>` edit button is not shown with the pointer away. Hovering the table shows it, and `.cm-table-widget:hover > .embed-actions` matches.
  - Moving the pointer onto it (`.embed-actions:hover`) and clicking opened the table's source, with the caret at its start, and left the file unchanged.

### Regression tests

- **`src/editor/tables.test.ts`:** 4 new tests, which fail on 4158c9ae (4 failed, 15 passed) and pass now.
  - Compact cells, and cells padded unevenly on either side: no change touches the typed cell's text, and undo then redo take away and give back the typing.
  - Escaped pipes, a right-aligned column, and a table without outer pipes.
  - A change to a cell's text or a column's alignment is refused.
- **`scripts/test-s1208-ss.mjs`,** all with real keys and presses:
  - Compact and unevenly padded cells, each left by Escape and by a click below: the table is padded, Ctrl+Z takes the typed `Z` away, and Ctrl+Shift+Z gives it back.
  - Typing, then Ctrl+Z in the cell, then a click below (directly, or after clicking another cell): the source is byte for byte as written.
  - Two panes, a cell focused in one, then a press held on the other pane's tab header: the other pane stays active and the table's note does not take the keyboard. On release it is still active, and the cell has been left.
  - On 4158c9ae's `tables.ts`, the four undo checks and the two undo-then-click-away checks fail. So does the held-press check, where the old note took its pane back: `{"focus":"table","active":"table"}`. That is 7 failed; with the fix, all 63 checks pass.

### Test runs (gated, one at a time, on the final `tables.ts`)

- tsc: exit 0.
- vitest: 150 files, 2308 tests passed.
- test-bases-fit, test-rw-day, test-embed-typing, test-editing-feel, test-table-links, test-friction and test-r27b: all exit 0.
- test-s1208-ss: 63 checks, none failed.
  - Its first run in this round did not load: a new `header` name clashed with one declared earlier, and my rename then also rewrote the class name `.workspace-tab-header`.
  - Both are fixed, and I ran `node --check` on the file by hand before the rerun.

### Lines in r1

- `editor/tables.ts`: +66 / −27.
- Tests: tables.test.ts +50 / −1, test-s1208-ss.mjs +85, test-bases-fit.mjs ±3.
- Round total for app sources: +186 / −19 (net +167) in the same 7 files.
- Tracked screenshots were restored after each job.

### Real-app checks (private headless sway, final code)

- **Compact table `|a|b|` (r1-01):** typing `Z` after `x` and pressing Escape padded the table on disk to `| xZ  | y   |`. Ctrl+Z gave `| x  | y   |`, and Ctrl+Shift+Z gave back `| xZ  | y   |`.
- **Hand-written table:** typing `3` in `12` and pressing Ctrl+Z kept the cell. A click on the paragraph below, directly or after clicking the `Running` cell, left the file byte for byte as written (`cmp`).
- **Split, held press (r1-02):** with a cell focused in the left pane, a press held on the right pane's tab header made the right pane active. The left note did not take the keyboard back (focus on the page, as on bce0f076 when a tab header is pressed), and the cell was left.
- **Harness note:** in one attempt the release was never sent, because `in.sh` read a chained `up` as a screenshot geometry. The tab drag the press had started then stayed open, and the page's hover tracking stopped at the root until the app was restarted. A real pointer always releases, so this is not counted as a finding. On a fresh app, the clean sequence was checked again:
  - while held, the right pane was active, the focus was on the page and the cell was closed;
  - on release, the click activated the right tab, and its note got the keyboard as a tab click does;
  - no drag ghost was left, and hover reached the table's cells again;
  - a key typed then went into that note (then undone), and the left table's file stayed unchanged.

## Review r2 fixes

Review r2 (`REVIEW_SS_r2.md`, FAIL) found one should-fix and one nit.

### Should-fix: re-padding outside the history left stray characters once the table's own creation was undone

The r1 re-pad was dispatched with `addToHistory: false`. A change outside the history is mapped through every older history event, and CodeMirror keeps its insertions when an older deletion is undone around them.

Steps:
1. Paste `a | b`, `--- | ---` and `x | y` above a paragraph as one edit.
2. Type `Z` in `x`.
3. Click the paragraph.
4. Undo the typing, then undo the paste.

The paste went, but the outer pipes and spaces the re-pad had inserted stayed in the note. A table with outer pipes would have kept the inserted spaces and dashes the same way. So refusing tables without outer pipes would not have restored the exact source, and I did not take that fallback.

**Fix (`editor/tables.ts`):** the re-pad is now an undo step of its own (`isolateHistory: "full"`), as Tab's and Enter's re-pad already are.
- **Click-away:** the re-pad now runs in the capture-phase mousedown, before the press moves the caret. Its undo step puts the caret back in the cell for both ways out.
- **Ctrl+Z after leaving** first takes back the leaving: the source exactly as typed, with the caret in the cell. The next Ctrl+Z takes back the typing, the next the paste, each exact, and Ctrl+Shift+Z gives each back.
- **Undo and redo never cause a re-pad.** An undo or redo that changes the table resets the visit's starting text (`rebase`). Undoing back into a cell and clicking away leaves the table as the undo left it, and the redo history is kept. Otherwise the re-pad would be a new edit that drops the redo stack.
- **Changed from r1:** Ctrl+Z right after leaving a cell no longer takes the typing first. It takes the padding, with the caret back in the cell, as after Tab.

### Nit

`pipes()` skips escaped pipes and does not track backticks. The comment on `padChanges` and these notes now say what is true: an escaped pipe, also one inside an inline code span, stays in its cell, and an unescaped pipe splits the row, code span or not, as in GFM. The unit tests exercise `` `a \| b` ``.

### Regression tests

- **`scripts/test-s1208-ss.mjs`,** browser, real keys and presses, exact documents throughout:
  - A table without outer pipes, pasted above a paragraph as one paste event, typed in (`Z`) and left by Escape and by a click below. The padded table is exactly `| a   | b   |` / `| --- | --- |` / `| xZ  | y   |`.
  - Ctrl+Z three times gives the typed source, the pasted source, then `para\n`. Ctrl+Shift+Z three times gives each back.
  - The compact and unevenly padded cells: Ctrl+Z gives back the typed source with the caret in the cell, then the original source; two Ctrl+Shift+Z give back the padded table, all exact.
  - Section 7 now checks the same, exactly, through every typing step.
- **`src/editor/tables.test.ts`:**
  - Paste, type and re-pad, then undo and redo back to the exact source, for three tables: without outer pipes, compact, and an escaped pipe in a code span.
  - A contrast test showing that the r1 way (out of history) leaves the note changed after undoing the paste.
  - Every `padChanges` fixture now checks exact source through two undos and two redos.
- **On 91ab2d7a's `tables.ts`** (swapped in by the gated job, then restored and compared with `cmp`): the browser test fails 14 checks.
  - Undoing the paste left `|      ||  ||     |para\n`, the review's stray pipes and spaces.
  - The other failures are the exact-source checks around each cell's leaving.
  - The unit tests pass there too (20/20): they apply `padChanges` with their own dispatch, so they document the rule, and the browser test is the regression proof.
- **On the final code (gated, one at a time):**
  - tsc exit 0, and vitest passes 150 files, 2309 tests.
  - test-s1208-ss: 76 checks, none failed.
  - test-rw-day, test-embed-typing, test-editing-feel, test-table-links, test-friction and test-r27b: all exit 0.
  - Tracked screenshots were restored after the job.

### Real-app check (private headless sway, final code, `Inbox/Paste table.md` holding `para`)

- **Setup:** the three rows were put on the private session's clipboard with `wl-copy`, run with `WAYLAND_DISPLAY` set explicitly to the private socket and `DISPLAY` unset (stopped by its pid afterwards). They were pasted with a real Ctrl+V at the start of the note.
- **Click-away (r2-01):** a real click into `x`, typing `Z`, then a click on the paragraph. The note was `| a   | b   |\n| --- | --- |\n| xZ  | y   |\n\npara\n` in the editor and on disk.
  - Ctrl+Z ×3 gave, exactly: the typed source with the caret in the cell, the pasted source with the caret in the cell, then `para\n`, also on disk.
  - Ctrl+Shift+Z ×3 gave back the pasted, typed and padded sources exactly, also on disk.
- **Escape:** the same sequence, leaving by Escape, gave the same exact six states.
- **Undo, then click away:** after two Ctrl+Z (caret in the cell, the pasted table), a click on the paragraph left it unchanged. Two Ctrl+Shift+Z then gave back the typed and the padded sources.

### Lines in r2

- `editor/tables.ts`: +23 / −9.
- Tests: tables.test.ts +53 / −27, test-s1208-ss.mjs +51 / −14.
- Round total for app sources against bce0f076: +201 / −20 (net +181).

## Review r3 fixes

Review r3 (`REVIEW_SS_r3.md`, FAIL) found two should-fixes and one nit, all in `editor/tables.ts`. The r2 findings were confirmed fixed.

### Should-fix 1: one keyboard exit made two undo steps at the end of the note

Leaving a table that ends the note (Escape, or an arrow out of its last cell) re-padded the table as one isolated history event. It then added the line breaks under the table as a second one. Ctrl+Z first removed only the line breaks and left the table padded.

**Fix:** `leave()` now asks `padding()` for the re-pad's changes without dispatching them. It sends those and the line breaks as one change, with the caret move, as one isolated undo step. One Ctrl+Z gives back the source as typed, with the caret in the cell. The click-away path (`realign()`) is unchanged: it adds no line breaks.

### Should-fix 2: a change from outside the cell could make leaving an untouched cell re-pad, and drop a pending redo

The visit compared the table with its text at entry, and only an undo or redo reset that starting point. A reload from disk or from another window that changed a different cell therefore counted as an edit to re-pad. Since r2 the re-pad is in history, so it also cleared a redo pending elsewhere.

**Fix:** edits typed in a cell are now marked when they reach the note (a `cellEdit` annotation). Any other document change that alters this table becomes the visit's new starting point. That covers undo, redo, a disk reload, another window and Tab's re-pad. Only typing in the cells makes a re-pad due. This one rule replaces r2's undo/redo-only `rebase`.

### Nit: rebasing was document-wide

The new rule only rebases when the table's own text changed since the last sync (`seen`). An undo elsewhere in the note, with the caret left in the table, no longer resets the visit.

**Intended behaviour after a partial undo:**
1. Type in cell A, click cell B of the same table, type there, then undo B's typing.
2. The undo leaves A's typing in place, and that state becomes the visit's starting point.
3. Leaving now does not re-pad. A re-pad would be a new edit, which would drop B's redo.
4. A's typing stays as typed until the next edit in the table, or Tab, re-pads it.

The browser test checks this, and so did the real app.

### Regression tests (`scripts/test-s1208-ss.mjs`, real keys and presses, exact documents)

- **Table at the end of the note,** with no final newline and with one, left by Escape and by ArrowRight from its last cell:
  - the left table is exactly `| a   | b   |\n| --- | --- |\n| x   | yZ  |\n\n`;
  - one Ctrl+Z gives back the typed source with the caret in the cell, and the next gives back the original;
  - two Ctrl+Shift+Z give back the left table.
- **Section 7** (the "Insert table" table at the end of the note) now requires exactly one Ctrl+Z to get back to the typed source.
- **Change from disk:**
  - a note with a paragraph and a table; typing `Q` in the paragraph and undoing it leaves a redo pending;
  - clicking cell `x` without typing; `api.writeNote` then `ws.editors.reload()` (the real reload path: outside history, keeping disjoint undo and redo) change cell `y` to `w`;
  - clicking the last paragraph keeps the source exactly as it came from disk, and Ctrl+Shift+Z still gives back `Q`.
- **Partial undo:** the sequence above, with exact documents.
- **On ce876866's `tables.ts`** (swapped in by the gated job, restored and compared with `cmp`): 11 checks fail.
  - The first Ctrl+Z left the padded table at the end of the note, for all four end-of-note cases and section 7.
  - Leaving after the disk change re-padded the table, and the redo was gone.
  - The partial-undo check passes there too, since r2 already rebased on an undo; it records the intended behaviour.
- **On the final code (gated, one at a time):**
  - tsc exit 0, and vitest passes 150 files, 2309 tests.
  - test-s1208-ss: 100 checks, none failed.
  - test-rw-day, test-embed-typing, test-editing-feel, test-table-links, test-friction and test-r27b: all exit 0.
  - Tracked screenshots were restored after the job.

### Real-app checks (private headless sway, final code, real hover, clicks and typing)

- **Should-fix 1:** `Inbox/Eof table.md` held `|a|b|\n|---|---|\n|x|y|`, with no final newline. Hover and click `y`, End, type `Z`:
  - **Escape:** the editor and the disk read `| a   | b   |\n| --- | --- |\n| x   | yZ  |\n\n`. One Ctrl+Z gave `|a|b|\n|---|---|\n|x|yZ|` with the caret in the cell, and the next gave the original. Two Ctrl+Shift+Z gave back the left table, and two Ctrl+Z took it back to the original on disk too.
  - **ArrowRight from the last cell (r3-01):** the same exact states.
- **Should-fix 2 (r3-02):** `Inbox/Outside table.md`:
  1. Typed `Q` at the end of `para one` and undid it; the disk was unchanged.
  2. Clicked cell `x` without typing.
  3. Changed `|x|y|` to `|x|w|` in the file on disk. The open note took it in and the cell stayed open.
  4. Clicked the `end` line. The note and the disk stayed exactly `…|x|w|…`, not re-padded.
  5. Ctrl+Shift+Z gave back `Q`, and that was saved.
- **Partial undo:** typing `Z` in `x`, clicking `y`, typing `W`, then Ctrl+Z gave `|xZ|y|`. A click below left that unchanged, on disk too, and Ctrl+Shift+Z gave back `|xZ|yW|`.

### Found while checking (pre-existing, logged, not fixed)

A table that ends the note, with no final newline, shows two related problems.
- **Steps:**
  1. Click below the table.
  2. The caret goes to the end of the table's last line, inside its drawn source, and no cell opens. Typed keys change nothing.
  3. Click a cell, click it a second time, and type: the keys go nowhere either.
- **Not from this round:** the same steps behave identically with bce0f076's `tables.ts` in the real app. A bisect across 4158c9ae, 91ab2d7a, ce876866 and the final code found no change in this behaviour.
- **Fine elsewhere:** in Chromium, and on a table followed by a paragraph, two clicks on a cell then typing work.
- **Not fixed:** it is the table editor's handling of a caret at the end of a drawn table's source, and the brief asks for a small fix.

### Lines in r3

- `editor/tables.ts`: +40 / −28.
- Tests: test-s1208-ss.mjs +97 / −4.
- Round total for app sources against bce0f076: +217 / −24 (net +193).
