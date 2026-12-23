# S1208 SY notes

The round: a working day in the real Tauri app built from local main ab4fb385. Findings, ranked, with steps and Obsidian comparisons, are in `rebuild/S1208_SY_FINDINGS.md`.

## How the day was run

- **App:** the real app in a private headless sway, using a one-off harness copied from su-day (`scripts/sy-day/`, removed from the branch in review r1).
  - Input is real: uinput keys, pointer moves, clicks, right-clicks and drags.
  - `ask.sh` reads app state through a dev-only probe page that the Vite config adds.
  - New probe reads: `graph`, `graphStats` and `vaultLinks`.
- **Build:** `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sq cargo build --offline` from the round's base (ab4fb385 plus the brief), through gheavy.
- **Vaults**
  - Grove: /tmp/grove-s1208-sy-day, from `scripts/sb-day-vault.mjs`.
  - Obsidian: offline (`unshare -rn`), with a scratch HOME, on a copy at /tmp/grove-s1208-sy-obsvault.
  - The modification time of ~/.config/obsidian was unchanged (2026-12-07 18:11:41).
- **Covered:**
  - **Tables:** typing them by hand, rows under them, pipe-less tables, paste/undo/redo/escapes in cells, arrows in and out, tables in callouts, after embeds and under headings, and the "Edit this block" button.
  - **Canvas:** cards, edges, the background menu.
  - **Graph:** what it draws and the ribbon button.
  - **Other views and tools:** Reading view ⇄ Live Preview, callouts (folding), bookmarks, palette, quick switcher, outline, backlinks, search, tabs and splits, properties, hover preview, right-click menus, keyboard-only tab keys.

## What was fixed

Most serious first.

### 1. The graph had no links after the app started (src/vault.ts)

**Cause**
- `Vault.open()` starts the link index read without waiting for it.
- main.ts then adopts the vault with `setBackendRoot()`.
- The root-change handler bumped `linksRequest`, so that reply was dropped, and nothing read the index again until the first save.

**Fix**
- The vault notes which read is in flight (`linksReading`).
- A root change that drops it reads again, in a microtask, when the new root is this vault's own path.
- A vault switch still leaves the read to the switch's own `open()`, because the root then isn't this vault's path yet.
- `abandon()` bumps `linksRequest` first, so a page going away never reads again.

### 2. A table typed by hand, and a row typed under a table (src/editor/tables.ts: `tableSource`, `inTable`)

**Cause**
- The key that made the table valid drew it and moved the caret into a cell, so the rest of the typed row went into that cell, escaped.

**Fix**
- When a typed key (`input.type`, not a cell edit) makes a table around a caret that wasn't in a table before, or joins the caret's line to one, the table shows its source. It stays that way while the caret is in it.
- The table keys (Enter, Tab, Shift-Tab, Shift-Enter) now act only on drawn tables. While a table shows its source, Enter after a row starts the next line as written. In a callout, quote or list only Enter and Shift-Enter do: Tab and Shift-Tab still move between its cells (review r1 on).
- This also applies to a table opened with "Edit this block" (checked in the real app, d52).
- Keys in a drawn cell are unchanged: the cell editor handles its own Tab and Enter.

### 3. Emptying the first cell of a table without outer pipes (SW item 8; src/editor/tables.ts, the cell editor's forward path)

**Fix**
- When a cell edit empties the first cell of a row with no leading pipe, the same transaction adds a leading `|` to each table line that lacks one.
- The caret and the cell's bounds move by the number of pipes added at or before the cell.
- The re-pad on leaving then writes the padded table.

### 4. A click in a cell of a table in a callout (src/editor/tables.ts mousedown)

**Fix**
- The fragment case mapped every click to the callout's first line. It now maps the cell's offset through the callout's painting with `sourceSpan()` from render.ts, which already did this for embeds in callouts.
- `cellPos` is split into `cellOffset` plus the table's start.
- An embed's table still falls back to the embed.

## How each fix was checked in the real app

| Fix | Real-app check | Screenshots |
| --- | --- | --- |
| 1 | Restarted the app. `vaultLinks` showed 285 notes and 1239 links (it had been empty), and the graph probe showed 295 nodes and 1193 links. | d35 |
| 2 | Typed the table with real keys in a new note (Ctrl+N), then the row on the blank line under a table. | d36–d41 |
| 3 | Clicked cell "1", then End and Backspace (`\| \| 2`, caret in the cell). Typed 9 (`\| 9\| 2`), Backspace, clicked below (padded, 2 under b). Same for the header cell "a" with Z. | d42–d44 |
| 4 | Clicked cell "2" of the table in a callout and typed Q, giving `> \| 1 \| Q2 \|`. | d45 |

## Regression tests

Each one fails on ab4fb385 and passes after the fix. The old-code runs used the new test files in an export of ab4fb385 at /tmp/grove-s1208-sy-old.

- `src/vault.events.test.ts`: "reads the link index again when the startup read was dropped by adopting the vault as the root" (fix 1).
- `src/editor/tables.test.ts`: "a table that typing creates or extends around the caret stays source while the caret is in it" (fix 2, state level).
- `scripts/test-s1208-sy.mjs` (added to `npm test`), with real key events in a browser:
  - A: a table typed key by key goes in as typed, shows source, and draws once left.
  - B: a row typed under a table, then Enter.
  - A drawn cell's Enter still goes to the cell below.
  - SW 8: a body cell, typing on, undo, and the header cell.
  - C: a callout cell click, then typing.

Results, all through gheavy, one heavy job at a time:

**On ab4fb385** (the new tests, run in /tmp/grove-s1208-sy-old)
- vitest: the 2 new tests fail; the other 42 pass.
- test-s1208-sy, one case per run (A, B, SW 8, C): each fails at its first check.
  - A: `| Task | Owner-- \| |`
  - B: `| 3 \| 4 \|`
  - SW 8: ` | 2`
  - C: the caret is at 9, the callout's first line.

**On rebuild/s1208-sy**
- tsc: exit 0.
- vitest: 34 files, 350 tests passed.
- test-s1208-sy: all 23 checks pass.
- Full `npm test`, every one of its 130 commands run on its own (it is an `&&` chain):
  - 125 passed.
  - test-r27a, test-r27g, test-canvas-notes and test-math fail on main as before, and failed again when rerun alone. They fail on the status bar, the pills, the `@codemirror/state` specifier and the KaTeX fonts.
  - test-s1208-sw failed. Its text checks pinned a pipe-less row after the first cell was emptied and retyped (`9 | 2`), and ` | 2` after leaving.
- An earlier whole-suite run stopped at test-canvas-cards ("Six on-screen link cards load a frame", a 1 s timing check). It passed in the per-command run.

**test-s1208-sw, updated** (two checks; no other changes)
- The retyped row may carry the leading pipe.
- After leaving, the check now asserts what SW item 8 asked for: cells `["", "2"]`, with 2 under "b" and the row padded with its leading pipe. Before, it accepted 2 in either column.
- Rerun alone: all 28 checks pass.

The screenshots the suite rewrote were restored (`git checkout -- rebuild/round*-shots`).

## Left, with steps

The details are in the findings file.

- **D. Tab at the end of a callout's title line puts a tab before `>`.** Obsidian breaks the callout too. Indenting lives beside SX's format keys.
- **E. The graph ribbon opens a new tab when the active tab shows a note.** Obsidian replaces the note in the current tab instead; both end up with two graph tabs.
- **F. In a narrow split, the "tags" property label sits below its pills.** Cosmetic.
- **G. A table right after a paragraph line is drawn (GFM).** Obsidian shows it as source.

Nothing found overlapped an open round's files (SX, SV, RY, SF, SN, S2).

## Before and after

| | Before | After |
| --- | --- | --- |
| Graph at startup | No links | 1193 links |
| Typed `\| a \| b \|` ⏎ `\| --- \| --- \|` ⏎ `\| Ship \| Ada \|` | `\| a \| b-- \\| \|` | As typed |
| Typed `\| 3 \| 4 \|` under a table | `\| 3 \\| 4 \\|` | As typed |
| `1 \| 2` with its first cell emptied | ` \| 2` (2 moves left) | `\|     \| 2   \|` |
| Click in a callout table's cell | Caret on the `> [!note]` line | Caret at the cell's text |

## Net line change

Measured against ab4fb385.

| Area | Files | Change | Net |
| --- | --- | --- | --- |
| App code | src/vault.ts, src/editor/tables.ts | +51 / −9 | **+42** |
| Unit tests | | +47 | |
| Browser test | test-s1208-sy.mjs, plus its line in package.json | +119 / −1 | |
| Real-app harness | scripts/sy-day | removed in review r1 | 0 |

The findings and these notes are not counted.

## Known gaps

- **Enter while a table shows its source.** Enter after a row while the table shows its source (typed, or "Edit this block") now starts a plain line. Before, it added a padded row, as in a drawn cell. In a top-level table, Tab there is plain indenting too.
- **Typing in a row inside a callout.** If typing makes a table inside a callout, that table also counts as typed source until the caret leaves. Enter then skips table navigation and starts a plain quoted line, while Tab and Shift+Tab from inside one of its cells still move between cells (`inTable` passes them to `moveInSource`). Before, the keys formatted the quoted table oddly.
- **Hover preview with Ctrl.** The input driver can't hold Ctrl while moving the pointer, so the hover preview in Live Preview wasn't tried. Reading view's hover preview works.
- **The click position inside a callout table cell.** The caret goes to the start of the cell's text, not to the clicked character. That is how a click in a drawn cell first lands, before the cell editor takes over.

## Review r1 fixes

**1. A first cell left with only spaces still moved the row left** (`tables.ts`, the cell editor's forward path)
- The check for an emptied first cell now trims the text, as `splitRow` does.
- The added pipes go ahead of the cell's own change, so a typed space lands after the row's pipe.
- The cell keeps its bounds and caret when the pipes are added, so the space stays part of the open cell. Typing 9 after emptying a cell now gives `|9 | 2`, not `| 9| 2`.
- Browser cases: a space typed over the text, and the last letter deleted before a typed space. Each checks the source, the caret, the columns after leaving, and the exact source after undo.

**2. A click in a cell that a callout table's short row lacks went into the cell before it** (`tables.ts`, `missingCell` and the mousedown handler)
- The row now gets the separators it lacks, at the end of its quoted line, and the caret goes in the new cell: `> | 1 | two` becomes `> | 1 | two | Q |` after typing Q.
- Nothing is written unless the note's text at that place is the drawn row.
- Clicking adds the cell even if nothing is typed. A click in a missing cell of a top-level table does the same.
- Browser cases, each comparing the whole note: one column short, one short with a closing pipe, two short, no outer pipes, an escaped pipe at the row's end, and a nested callout.

**3. The one-off harness `scripts/sy-day/` is gone from the branch.**

**4. Test nits**
- The startup link test returns a different graph for each read, checks that the second read was asked for, and answers the dropped one last.
- The Enter test compares the whole note.

**Checks, through gheavy**
- On c31b17a1, both new browser cases fail: the source is `  | 2`, and Q gives `Qtwo`.
- On this branch: tsc is clean and all of vitest passes (150 files, 2316 tests). test-s1208-sy, test-s1208-sw, test-table-links, test-s1208-su and test-s1208-ss pass.
- test-s1208-sw logs 27 passes, not 28: it logs one per Ctrl+Z, and undo now needs one step fewer.
- The full `npm test` was not run again.

**Real app** (WebKitGTK, real clicks and keys, from a scratch copy in /tmp with this `tables.ts`; the session is stopped)
- Short callout row: clicked the blank third cell and typed Q, giving `> | 1 | two | Q |`; undo restored the note.
- Pipe-less table: replaced "1" with a space, typed 9, deleted it and clicked away. 2 stayed under "b", and undo restored the source exactly.

**Left:** a right-click in a cell of a callout's table still works out its position without the quote prefixes, as before this round. It was found by reading the code and not tried in the app.

App code for the whole round, against ab4fb385: +73 / −9, net +64. This replaces the app code figure in the table above.

## Review r2 fixes

**Tab or Enter after a click in a callout table's cell rewrote the table out of the callout** (`tables.ts`, `menus.ts`)
- `editTable` now refuses any table that is not top level (in a callout, quote or list).
- The right-click menu's table actions used the same rewrite, so they are left out for those tables.
- In such a table's source, Tab and Shift+Tab move between cells and Enter goes to the cell below (`moveInSource`). Existing text is not changed. A plain Tab would go before the `>` and break the callout.
- Tab past the last cell, or Enter in a cell of the last row, adds a row with the same prefix.
- Enter after a row's closing pipe, or in a table typed by hand, is still a plain new line.

**Tests**
- `tables.test.ts`: `editTable` refuses a table in a callout, a quote and a list.
- `test-s1208-sy.mjs`: 11 click, typing and Tab/Shift+Tab/Enter cases, each in a callout and a nested callout, on populated and added cells. Each compares the whole note, then undo. Plus the menu, in a callout and at top level.

**Checks, through gheavy**
- On c0e189da the new unit test and the Tab, Enter, added-cell and menu cases fail.
- On this branch tsc is clean, all of vitest passes (2317 tests), and test-s1208-sw, test-table-links, test-s1208-su, test-s1208-ss, test-r20-bugs and test-embed-typing pass.
- test-s1208-sy passed every keyboard case, then stopped at the menu case's setup: its note began with the callout, so the caret opened in it and the table was not drawn. The test note now starts with a line of text. The top-level menu case now right-clicks the cell itself. Rerun after both test changes: all 147 checks pass.
- The full `npm test` was not run again.

**Real app** (WebKitGTK, real clicks and keys): Tab, Shift+Tab, Enter and undo on a populated and an added cell kept the callout intact. The menu was not tried there.

## Review r3 fixes

Both findings had one cause in `moveInSource` (`tables.ts`): it went by the cells written in a row, not by the drawn columns. It now works from the row and the header's column.

**1. A cell a short row lacks**
- Enter above it, Tab before it and Shift+Tab after it now add it to the row, with the same `missingCell` the click uses, and put the caret in it. Enter used to select the cell beside it, and Tab passed the blank over.

**2. A row longer than the header**
- The extra cells are not drawn. Tab, Shift+Tab and Enter no longer go to them, and their text is kept.
- From inside one, Enter goes to the last drawn column of the row below. A new row has the header's columns, so the caret always lands in it.

**Also fixed:** Enter at the end of a row with no closing pipe put an empty quoted line in the middle of the table. It now goes to the cell below. In the last row it is still a plain new line.

**Tests** (`test-s1208-sy.mjs`, R3; each in a callout and a nested callout)
- Short rows: Enter into the first and the second missing cell, Tab across both, Shift+Tab into one, and Enter at the end of an unclosed row.
- Long rows, at the note's end and above a paragraph: Tab then Enter, Tab past the extra cell, and Enter, Tab and Shift+Tab from inside it.
- Each compares the whole note, the caret after typing, and the note after undo.

**Checks, through gheavy**
- On 8d39484e these fail: Enter into a missing cell (`| 5 | X`), Tab across missing cells (the X lands in the next row), and Tab then Enter in a long row at the note's end (the 3 is replaced) and above a paragraph (the X lands under the table).
- On this branch: tsc is clean and all of vitest passes (2317 tests). test-s1208-sy (317 checks), test-s1208-sw, test-table-links, test-s1208-su and test-s1208-ss pass.
- The full `npm test` was not run again.

**Real app** (WebKitGTK, real clicks and keys)
- Enter into a short row then Tab, and Tab then Enter in a long row at the note's end: only the typed cells changed, and undo restored the note.
- Enter from inside the extra cell went to the last drawn column of a new row.

## Review r4 fixes

**Nested quotes with more than one space between their marks (`>  > | a |`)** (`tables.ts`, `rowPrefix` and `tableAt`)
- The keys guessed where a row's quote prefix ends from its spacing, and read the inner `>` as a cell. Tab then replaced it, Enter took the cell beside a missing one, and a new row lost it.
- `tableAt` now also gives how many quotes the table is in, from the parsed note. `rowPrefix` takes off that many `>` marks, each with the spaces around it. A new row copies the whole prefix.

**Tests** (`test-s1208-sy.mjs`)
- All the R2 and R3 key cases also run with the `>  > ` prefix.
- The review's three-column table, in all three kinds of callout: Enter into the missing last cell, Tab from the header, and Enter twice to add a row. Each checks the whole note, the caret and undo.

**Checks, through gheavy**
- On bdd5801e the three review cases fail with the `>  > ` prefix: `| 4 | X`, `>  X | 1 | 2 | 3 |`, and no new row.
- The four-column "Enter into a missing cell" case passes there with that prefix, because the extra cell shifts both rows alike. It does not prove this fix; the three-column case does.
- On this branch: tsc is clean and all of vitest passes (2317 tests). test-s1208-sy (491 checks), test-s1208-sw, test-table-links, test-s1208-su and test-s1208-ss pass. Only a code comment was reflowed after these runs.
- The full `npm test` was not run again.

**Real app** (WebKitGTK, real clicks and keys): in the review's note, clicked 3 and typed Q, Enter, X, Enter, Y. The blank cell was filled, the new row kept `>  > `, and undo restored the note.

## Review r5 fixes

**Enter on a selection from the callout's title into its table** (`tables.ts`, `moveInSource`)
- The row came from the selection's start and the cell from its end, so Enter selected a body cell outside the selection and typing replaced it.
- Tab, Shift+Tab and Enter now move between cells only from a caret or a selection inside one cell. Any wider selection, across lines or cells, goes to the ordinary editor commands: Enter replaces it and Tab indents its lines.
- That Tab puts the indent before the `>`, as it does for any selected quote lines, so it can break the callout. Undo restores it.

**Tests** (`test-s1208-sy.mjs`, R5)
- Selected forward and backward: the title to the header, the header to a body row, two body rows, and two cells of one row. Each with Enter then X, and with Tab.
- Part of one cell selected, forward and backward: Enter, Tab and Shift+Tab still move.
- Each checks the whole note and undo.

**Checks, through gheavy**
- On d1ab1262 the title-to-header case fails for both keys: Enter then X replaces `keep`, and Tab indents nothing. Each run stops at its first failure, so the later cases were not tried there.
- On this branch: tsc is clean and all of vitest passes (2317 tests). test-s1208-sy (557 checks), test-s1208-sw, test-table-links, test-s1208-su and test-s1208-ss pass.
- The full `npm test` was not run again.

**Real app** (WebKitGTK, real keys): selected from the title line into the header with Shift+Down, then Enter and X. Only the selection was replaced, `keep` was untouched, and undo restored the note.

**Not changed or tested:** a selection that runs into a top-level table from outside it. From reading the code, its Enter and Tab still go to the cell editor.

## Integration with main 67f3a800

Review r6 passed 65ab833b with one doc nit, fixed above: what Enter, Tab and Shift+Tab do in a typed callout table.

**Merge**
- `package.json` was the only conflict. It keeps main's test list, with `test-s1208-sy` added at the end. No test from either side is missing or listed twice.
- `menus.ts` merged by itself and keeps both sides: main's base-file, rename and link menus (SV), and SY's rule that table actions are for top-level tables only.
- Main's footnote drawing (SN) also reads `tableSource`, which SY now sets for typed tables. From reading the code, the two fit together.

**Checks on the merged tree, through gheavy**
- tsc is clean and all of vitest passes (2343 tests).
- test-s1208-sy (557 checks), test-s1208-sw, test-table-links and `audit:offline` pass. So do main's test-s1208-sn and test-s1208-sz.
- The full `npm test` and the real app were not run on the merged tree.
