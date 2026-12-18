# S1208 SU notes: table editing left over after SS, then an eleventh real-app day

Branch `rebuild/s1208-su`, from local main 1a1a3872 (SS merged). Findings, ranked and with steps: `S1208_SU_FINDINGS.md`.

## What changed

**`editor/tables.ts`**

- **Click below a table that ends the note** (`belowTable`, a transaction filter in `tableKeys`). A pointer selection landing at the note's end inside a table's last row, or on the empty line right under it, inserts line breaks instead: the caret starts a line under the table, after a blank line. That is one undo step (`input.table`). Obsidian adds one line break; Grove needs a blank line because its parser follows GFM, where a line right under a table is one of its rows.
- **A caret after a row's closing pipe** (a reopened note, Ctrl+End from above, a redo) opens that row's last cell (`cellAt` in `sync`). Before, it opened no cell, and typed keys were lost.
- **A caret move in a cell** reaches the note as a plain `select`, never `select.pointer`. A pointer selection let the note write the page's selection after its drawn table, outside the focused cell, and WebKitGTK then dropped typed keys. It was traced in the real app with the probe's new `sellog` op.
- **Ctrl+End and Ctrl+Home in a cell** leave the table (`leave`, re-padded as any way out) for the note's end or start, as in Obsidian. Under a table that ends the note, Ctrl+End stops on the line Escape makes.
- **`asCellText`:** text put into a cell from outside it, with pipes escaped and line breaks as `<br>`. This is the rule `cellTransaction` applies to typing and pastes.

**`appCommands.ts`**

- "Insert template" with the caret in a table cell passes the body through `asCellText`. The table stays whole, and the properties still merge. `templateMerge.ts`'s `mergeTemplate` gained an optional `bodyAs` for this.
- `typingElsewhere` treats a focus element no longer in the page as not typing. The palette checks a command's availability while you type, when the cell editor that had focus has already closed. Chromium reports a detached contenteditable as editable, so it hid "Insert template" there. WebKitGTK does not, so the real app was unaffected; the test needs it.

**`editor/render.ts`:** `editAt` with coordinates (a click in the margins or below the text) dispatches `select.pointer`, which `belowTable` acts on. `blocks.test.ts` was updated to match.

**`editor/livePreview.ts`:** a backslash escape (`\|`, `\*`) shows only its character until the caret touches it, as emphasis marks do and as in Obsidian. This covers Live Preview, Reading view and drawn table cells, where a typed pipe is stored as `\|`.

**`scripts/test-s1208-ss.mjs`:** section 7 presses Escape before its "Ctrl+A, Backspace" setup. The redo before it now leaves the caret in the table's last cell, where Ctrl+A selects the cell's text, as in Obsidian.

**Harness:** `scripts/su-day/` is SS's real-app harness pointed at `/tmp/grove-s1208-su-*`. The probe has two new read-only ops, `cellsel` (focus, page selection and the open cell's editor) and `sellog` (who sets the page's selection, with callers). `su-day/obsidian.sh` runs the installed Obsidian offline (`unshare -rn`) with a scratch home, in the private sway only.

## Not fixed (details and steps in the findings)

- **SS item 11** (undo passes through unevenly padded rows): each re-pad is its own undo step on purpose (SS reviews r2 and r3). Keeping intermediate states aligned would need an edit after every undo, which clears the redo stack. Not small or safe.
- **A line typed right under a table joins it as a row** (GFM parsing). Obsidian draws it as a paragraph. Changing that means changing the table parser for both views.
- **A cell left through the palette or for another pane keeps its row unpadded** (cosmetic).
- **ST findings 5 and 6** (optional) were not done. **SR item 7 / SS item 14** belongs to SN.

## Tests

`scripts/test-s1208-su.mjs` (added to `npm test` after test-s1208-ss) uses real clicks, keys and the palette in headless Chromium, with exact documents. It covers:

1. A click below a table that ends the note, in three shapes (no final newline, a paragraph above, one final newline): the document, the caret, typing under the table, and undo back to the note.
2. Ctrl+End from above into a table that ends the note: the last cell has the keyboard and takes the typing.
3. A click in a cell that undo reopened, and a second click: the page's selection stays in the cell, and typing goes there. Chromium never lost the keys here (WebKitGTK only), so on the old code these checks pass. That fix was proven in the real app, below.
4. "Insert template" from a cell, with a template that has properties and a body and with a body only (lines and a pipe): body in the cell, table whole, one Ctrl+Z back.
5. Ctrl+End and Ctrl+Home in a cell, and Ctrl+End in a table that ends the note.
6. Escapes in a paragraph and in a drawn cell, and the escape the caret touches.

**On 1a1a3872's sources** (`tables.ts`, `render.ts`, `appCommands.ts`, `templateMerge.ts`, `livePreview.ts` swapped in by the gated job, then restored and compared with `cmp`): 17 checks fail, covering every fix except 3.

**On the final code (gated, one at a time):**
- test-s1208-su: 36 checks, none failed.
- tsc exit 0; vitest passes 150 files, 2309 tests.
- Every part of the `npm test` chain was run separately (126 parts). Only the four known failures on main failed: test-r27a, test-r27g, test-canvas-notes and test-math. test-s1208-ss passed with 100 checks, and test-template-merge, test-table-links, test-editing-feel, test-embed-typing, test-friction, test-rw-day and test-r27b all passed.
- Tracked screenshots were restored after each job.

## Real-app checks (private headless sway, real pointer and keys)

Grove ran on `/tmp/grove-s1208-su-vault` and the day vault; screenshots are in `/tmp/grove-s1208-su-shots`.

- **Click below a table that ends the note:**
  - `|a|b|\n|---|---|\n|x|y|` gave `…|x|y|\n\n3`;
  - with `para` above, `para\n\n…|x|y|\n\n3`;
  - with one final newline, `…|x|y|\n\n3`.
  - Editor and disk matched each time (d02).
- **A note reopened with its caret after the closing pipe:** the last cell opened, and `k` went into it (`|x|yk|`).
- **A cell reopened by undo** (type, Escape, Ctrl+Z), then clicked and typed: `|x|y4|`, `|x|y45|` on a second click, and `|x76|…` after two clicks on the other cell. Before the fix, the same steps lost every key, and `sellog` showed the note collapsing the page's selection to `.cm-content@1`.
- **"Insert template" in a cell:** with `Cell lines` the cell became `yLine one<br>Line \| two<br>` (d03). With `Cell meeting`, `type: meeting` merged into new properties and the body went into the cell (d04). One Ctrl+Z restored the note and the file exactly.
- **Ctrl+End in a cell** (`y` → `y2`): the table re-padded, and `Q` landed after `end line`. **Ctrl+Home** gave `Hpara…`. In a table that ends the note: `…| x1  | y   |\n\nQ`, and undo stepped back through the line, the re-pad and the typing.
- **Escapes:** `para with a | b and *stars*` and a cell `Review | merge` (d20).
- **The day** (d10–d20, and the findings' "Checked and fine"). The vault diff against `/tmp/grove-s1208-su-pristine` is exactly today's daily note and `Inbox/Untitled.canvas`.

**Obsidian** (offline, scratch home, same sway, o01–o11) was checked for:
- a click below a table that ends the note;
- the three kinds of template in a cell;
- escaped pipes;
- Ctrl+End in a cell;
- Ctrl+End to a table that ends the note.

## Lines

- App sources against 1a1a3872: +66 / −8 (net +58). By file: `appCommands.ts` +7 / −2; `editor/livePreview.ts` +5 / −0; `editor/render.ts` +2 / −1; `editor/tables.ts` +49 / −3; `editor/templateMerge.ts` +3 / −2.
- Tests: `test-s1208-su.mjs` is new (168 lines), `test-s1208-ss.mjs` +3, and `blocks.test.ts` changed one line.
- Harness: `scripts/su-day/` (a copy of `ss-day/`, plus `obsidian.sh` and two probe ops).
