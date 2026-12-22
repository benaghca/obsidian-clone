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
- **Typing with a selection the drawn table hides** (only the table selected, or several cursors in it) is lost or lands above the table in the real app (findings item 11, found in review r1; 1a1a3872 behaved the same).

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

## Review r1 fixes

The independent review of efd49b95 (`/mnt/build/grove-s1208-su-review/REVIEW_SU_r1.md`) failed the round on five should-fix findings and a nit. All six are fixed, and each has a check in `test-s1208-su.mjs` that fails on efd49b95's code and passes now. Each was also re-checked in the real app in the private sway.

1. **"Insert template" right after Ctrl+End wrote after the closing pipe** (`|x|y|ABC`, an extra field the drawing hides).
   - New `cellInsertion` in `tables.ts` finds the cell holding the selection. A caret after a row's closing pipe counts as in the row's last cell, which is the cell the drawing shows.
   - The template's body replaces that cell's whole text. The caret goes after the inserted text.
   - Now: `|x|yABC|`. One Ctrl+Z restores the note, and Ctrl+Shift+Z puts the template back (Chromium and the real app).
2. **Template escaping missed the text around the insertion.**
   - The cell's whole new text (the text before the caret, the body, the text after) is escaped as one piece. A backslash before the caret and an escaped pipe after it are taken into account. A text ending in an odd backslash gets a space before the closing pipe, so the pipe stays a delimiter.
   - `a\` + `X` + `\|b` now gives `a\X\|b`, and the drawn row keeps two cells, `a\X|b` and `y`.
   - A body ending in `C:\dir\` at the end of a cell gives `|x|yC:\dir\ |`, keeping two cells.
   - `asCellText` is gone. `mergeTemplate` now calls its `bodyAs` only for a non-empty body, so a properties-only template leaves the cell alone.
3. **A selection ending after a closing pipe, or several cursors, opened the last cell.**
   - The last-cell fallback in `sync` applies only to an empty selection. A cell opens only when there is a single range.
   - Now the whole table selected forward (Source mode, Ctrl+A, back to Live Preview) stays the note's selection. No cell opens, and Backspace deletes the whole table.
   - Two cursors stay two cursors, and no cell opens.
   - While checking this I found that typed text with such a selection is lost or lands above the table in WebKit. 1a1a3872 behaved the same; logged as findings item 11.
4. **Ctrl+End/Ctrl+Home stopped at the wrong table.**
   - The keys now check whether the table being left is itself the note's end (only blank lines after it) or start (offset 0). They no longer check whether some table sits at the destination.
   - Fixing this exposed an older bug. A cell's `dismissedAt` (the place it was left, kept closed) was set by a press outside the cell to the caret *before* the press moved it, and never cleared afterwards. The note opens with its caret at 0, which opens the first table's cell. Clicking any other cell then left that table "dismissed" at 0 for good. Ctrl+Home, even plainly from a paragraph, then showed no caret, and the key went to the line under the table.
   - `dismissedAt` is now forgotten as soon as the caret is anywhere else. Escape and ArrowUp out of a table that starts the note still leave the caret at 0 with the cell closed (checked in the real app).
   - Now Ctrl+End from the first of two tables types at the note's end (`|z|wQ|`), and Ctrl+Home from the second types at its start (`|Ha|b|`). Both re-pad the table left, and undo gives back the note exactly.
   - Obsidian, on the same note (o13, o14), types `Qc` into the last table's header and `Hx` into the first table's first body row (findings item 12).
5. **Source mode turned a template that replaces a table into one escaped line.**
   - Cell conversion now applies only in Live Preview, with one range, inside a single cell of a drawn table whose source isn't being edited.
   - A selection across cells or rows, Source mode and a table shown as source insert the template as written.
   - Now selecting a table in Source mode and inserting a table template replaces it as written.
6. **(Nit) A right-click in the margin below a table that ends the note added `\n\n`.**
   - The pane's margin press now acts on the primary button only (`pane.ts`, one line plus the comment, in the margin handler only; ST's and SQ's parts of `pane.ts` are untouched).
   - Before the fix, a real right-click in the left margin under `|x|y|` saved `|x|y|\n\n`. Now the note is unchanged.
   - A right-click on the space below the table opens the editor's menu and leaves the note unchanged. A left click in the same margin still starts the line below.
   - The check's first version right-clicked the editor's own content, which never had this bug, and passed on efd49b95. It now aims at the margin and checks what the press hits.

**Tests (one gated job; earlier jobs, one at a time, found the problems above):**
- With efd49b95's `tables.ts`, `appCommands.ts`, `templateMerge.ts` and `pane.ts` swapped in, `test-s1208-su` fails 13 checks and passes 43. Every review r1 check fails. The second right-click check fails only because the first press had already added the lines. The sources were restored and compared.
- New code: tsc exit 0, `test-s1208-su` 56 PASS, `test-s1208-ss` 100 PASS.
- The full `npm test` list, run part by part (126 parts), afterwards: only the known failures on main failed (test-r27a, test-r27g, test-canvas-notes, test-math). vitest passed 150 files and 2309 tests. test-geometry missed its frame-time limit once (one frame of 21.7 ms) in a run I stopped early; it passed in this one.
- Tracked screenshots were restored after the job.

**Real-app checks** (Grove's binary unchanged, served the round's sources; screenshots d21–d25):
- Ctrl+End then the template, with undo and redo: exact on disk.
- The two escaping templates: exact on disk, and cells read as above.
- The whole table, and two cursors, from Source mode.
- Ctrl+End/Ctrl+Home across two tables.
- ArrowUp out of a table at offset 0.
- A template replacing a table in Source mode.
- Right and left clicks in the margin.

While tracing item 4, a scratch copy of the sources with a temporary log (`/tmp/grove-s1208-su-dbg`) was served to the app on the session's port, so nothing under `rebuild/app` changed while a gated test ran.

**Lines since efd49b95:** app sources +62 / −15: `tables.ts` +50 / −8, `appCommands.ts` +7 / −5, `templateMerge.ts` +2 / −1, `pane.ts` +3 / −1. `test-s1208-su.mjs` +144.

## Review r2 fixes

The review of 1a66885e (`/mnt/build/grove-s1208-su-review/REVIEW_SU_r2.md`) found two should-fix cases. Both are fixed in `tables.ts` only. The new checks in `test-s1208-su.mjs` fail on 1a66885e's `tables.ts`, and each case was re-checked in the real app and in Obsidian.

1. **A template still broke a table whose drawn cell has another source position.**
   - In a table with no body rows, Ctrl+End leaves the note's caret on the delimiter row. The cell editor shows it at the end of the header's last cell, but the template was written after the delimiter (`|---|---|ABC`).
   - In a short last row (`|x|` under two columns), the drawing shows an empty second cell. The template fell back to raw lines after the row.
   - The fix: for a caret, `cellInsertion` now maps the position the way the cell editor does. A caret on the delimiter row goes to the header, and the column is clamped to the header's count. A caret at a cell the row lacks writes that cell (` text |`) in the same edit.
   - Now: `|a|bABC|\n|---|---|`, and `|x| Line one<br>Line \| two<br> |` (two drawn cells). One Ctrl+Z restores each note exactly, and Ctrl+Shift+Z puts the template back.
   - In the real app, typing afterwards goes into the new cell. Two Ctrl+Z steps take back the typing and the template.
   - Obsidian (o16, o17) types into the header's first cell instead, as in findings item 8, and writes the missing cell when it re-pads. Both apps keep the table whole.
2. **Live Preview converted templates in tables it doesn't draw as cells.**
   - A table in a quote (or a callout or a list) is not a top-level block, so Grove shows its source and opens no cell editor. `tableAt` still found it.
   - `tableAt` now also reports whether its table is top-level (`top`). `cellInsertion` and the click-below rule (`belowTable`) act only on top-level tables.
   - In the note `|c|d|…|z|w|\n\n> |a|b|\n> |---|---|\n> |x|y|`, a click below the quote puts the caret at the end and adds no lines. A template there goes in as written. The top-level table beside it still takes a template into its cell, with `<br>` and `\|`.
   - A table shown by its "Edit this block" button (reached by a real hover, then a click) takes a template as written.
   - Obsidian (o18, o19) also shows a quoted table as source in Live Preview, and does exactly the same: no lines added, the template as written.

**Tests** (gated jobs, one at a time). The new checks are in the "Review r2" block of `test-s1208-su.mjs`: palette, Ctrl+End, real clicks and hover, exact Markdown, drawn cells, undo and redo.
- With 1a66885e's `tables.ts` swapped in, 10 checks fail and 65 pass.
  - The header-only and short-row checks fail (`|---|---|ABC`, and raw lines after `|x|`).
  - So do the click below the quote (`\n\n` added) and its knock-on checks.
  - So does the template at a caret moved after the quoted row by keyboard, in a fresh note: `> |x|yLine one<br>Line \| two<br>|`.
  - The source restored and compared.
- New code: tsc exit 0, `test-s1208-su` 75 PASS, `test-s1208-ss` 100 PASS.
- The full `npm test` list was run part by part (126 parts) on this code before the last check was added; that change was to the test file only. Only the known failures on main failed (test-r27a, test-r27g, test-canvas-notes, test-math). vitest passed 150 files and 2309 tests.
- Tracked screenshots were restored after each job.

**Lines since 1a66885e:** `tables.ts` +42 / −18; `test-s1208-su.mjs` +91.

**Real-app checks** (private sway, screenshots d26–d30): the header-only and short-row templates, with undo and redo; the quoted table's click-below and template; the top-level table beside it; and the source button.

## Review r3 fixes

The review of 48c9fab8 (`/mnt/build/grove-s1208-su-review/REVIEW_SU_r3.md`) found one should-fix and a nit. Both are fixed.

1. **After a redo had written a short row's missing cell, the next key escaped that cell's closing pipe.**
   - Steps: a short row `|x|`, Ctrl+End, "Insert template" (Cell lines), Ctrl+Z, Ctrl+Shift+Z, then type `K`.
   - On 48c9fab8, after the redo the open cell held ` Line one<br>Line \| two<br> |` with its padding and closing pipe. `K` then saved `… two<br> \|K`, so the row lost its last delimiter.
   - Reproduced as the review predicted, in Chromium (the gated job) and in the real app with real keys (the old `tables.ts` served from the scratch copy).
   - Cause: the widget kept the open cell's range by mapping it through every change that fell inside it. The empty cell's range was zero-width at the end of `|x|`, so the redo's whole insertion "fell inside". The range was mapped to cover the padding and the pipe.
   - Fix (`tables.ts`, the widget's update hook): only the cell's own edits (those it marks `cellEdit`) map the range. Any other change, such as undo, redo, a template or a change on disk, drops it, so the cell is found again in the redrawn table. The table is redrawn on such a change anyway, since its widget's text changed.
   - Now, in Chromium and in the real app: after the redo the open cell holds `Line one<br>Line \| two<br>`, and `K` gives `… two<br>K |`. The first Ctrl+Z takes back `K` and the second takes back the template, both exact on disk.
   - Typing in a cell, then Ctrl+Z, Ctrl+Shift+Z and more typing still keeps the cell open with the right text and caret (real app: `yabcZ`, re-padded on Escape). SS's 100 checks, which cover undo and redo in cells, pass.
2. **(Nit) The test waited out its readiness timeout on a table with no body rows.**
   - The open helper now waits for a header cell (`th`), which every drawn table has.
   - It also asserts readiness for each note it opens.

**Tests:**
- With 48c9fab8's `tables.ts` swapped in, the two new redo checks fail and 102 pass. The source was restored and compared.
- New code: tsc exit 0, `test-s1208-su` 104 PASS (including the readiness checks), `test-s1208-ss` 100 PASS.
- The full `npm test` list, run part by part (126 parts), afterwards: the four known failures on main failed (test-r27a, test-r27g, test-canvas-notes, test-math). vitest passed 150 files and 2309 tests.
- test-geometry also failed once, on its frame-time limit (one frame of 21.7 ms against Ctrl+O in Reading view). It is the same failure as in review r1, and both times my real-app session was running beside part 8. Run alone afterwards through the gate, it passed twice (exit 0, exit 0).
- Tracked screenshots were restored after each job.

**Real-app checks** (private sway, real keys, screenshot d31): the old code's escaped pipe, the fix, undo through both steps, and in-cell typing, undo and redo, as above.

**Lines since 48c9fab8:** `tables.ts` +4; `test-s1208-su.mjs` +11 / −1.

## Review r4 fixes

The review of 0c76be79 (`/mnt/build/grove-s1208-su-review/REVIEW_SU_r4.md`) predicted, statically, that r3's fix broke undo of ordinary typing in a cell. Both of its cases reproduced in the real app with real keys before any change (private sway, 0c76be79's code).

- **Case A.** Steps: in `|New|y|`, click the first cell, press End, type a space, pause 1.2 s (a separate undo step), type `York`, press Ctrl+Z, type `Jersey`.
  - After the undo the open cell held `New`, with the caret at 3. The note had `|New |y|`.
  - The row saved `| NewJersey | y   |`.
- **Case B.** Steps: in `|C:|keep|`, click the first cell, press End, type `\`, pause, type `dir`, press Ctrl+Z.
  - The note had `|C:\|keep|`, and the open cell held `C:\|keep`.
  - Ctrl+A and `X` then saved `|X|`. The neighbouring value and a column were gone, which is worse than the review predicted.
  - In the input driver, `key backslash` sends nothing. The backslash was typed as text (`type \`). A first try with `key backslash` therefore typed only `dir`, and one Ctrl+Z restored `|C:|keep|`.

**Cause:** r3 dropped the open cell's range on every change the cell didn't make itself, undo and redo of its own typing included. Found again in the drawing, the cell loses a trailing space (trimmed as padding), and after a trailing backslash it runs on past the pipe that backslash escapes.

**Fix** (`tables.ts`, the widget's update hook): a change inside the open cell maps its bounds again, whoever made it. The cell is found again only when the mapped text can't be one cell's text, because it holds a line break or an unescaped pipe. That is exactly r3's redo, which writes ` Line one<br>Line \| two<br> |` into an empty cell's zero-width range.

**Now** (real app with real keys, and Chromium):
- Case A: the open cell holds `New ` (caret at 4), and the row saves `| New Jersey | y   |`.
- Case B: the open cell holds `C:\`, and Ctrl+A then `X` saves `| X   | keep |`.
- r3's redo (real app): the cell holds `Line one<br>Line \| two<br>`, `K` gives `… two<br>K |`, and two Ctrl+Z steps restore `|x|`.

**Tests:**
- `test-s1208-su.mjs` has a new "Review r4" block with both cases, typed with real key events, a pause and Ctrl+Z. It checks the note, focus, the open cell's text, the continued typing and the re-padded result. The r3 redo checks stay.
- With 0c76be79's `tables.ts` swapped in, all four new checks fail (`NewJersey`, and `C:\|keep` then `|X|`) and 106 pass. The source was restored and compared.
- New code: tsc exit 0, `test-s1208-su` 110 PASS, `test-s1208-ss` 100 PASS.
- The full `npm test` list, run part by part (126 parts): the four known failures on main failed (test-r27a, test-r27g, test-canvas-notes, test-math), plus two parts that pass on their own:
  - vitest: two speed limits, a 5,000-element drawing parse (25.9 ms against 25) and a 10,000-row bases sort (52 ms against 50).
  - test-math-typing: "the first command, \frac, is picked", checked as soon as the list appears. It passed in r3's run.
- Neither part touches tables. Run alone afterwards through the gate:
  - test-math-typing passed twice.
  - vitest's first run failed one other test, `config.test.ts` "Enter with several carets keeps a nonbreaking space" (a quote, no table). Its second run passed all 2309 tests in 150 files.
  - I count these as timing flakes. The changed code runs only for a drawn table with an open cell.
- Tracked screenshots were restored after each job.

**Lines since 0c76be79:** `tables.ts` +9 / −5; `test-s1208-su.mjs` +22.

**Not compared with Obsidian:** both expected results are plain text editing in a cell, and I kept the private session off while the gated suite ran, since a session running beside the suite is the likely cause of the test-geometry timing failures.

## Review r5 fixes

The review of 7ecf378b (`/mnt/build/grove-s1208-su-review/REVIEW_SU_r5.md`) predicted, statically, that "Insert template" from the palette lost the cell bounds r4 keeps for typing. Both of its variants reproduced in the real app with real keys and the keyboard palette before any change (private sway, 7ecf378b's code).

- **Case B variant.** Steps: in `|C:|keep|`, click the first cell, press End, type `\`, pause, type `dir`, press Ctrl+Z and Ctrl+A (the cell showed `C:\`). Then Ctrl+P, "Insert template", Xonly. The note saved `|X\|keep|`: `keep` was pulled into the first cell and the second was left empty.
- **Case A variant.** Steps: in `|New|y|`, type a space, pause, type `York`, press Ctrl+Z (the cell showed `New ` with the caret at 4). Then insert a template whose body is `Jersey`. The note saved `|NewJersey |y|`.

**Cause:** the command sees only the note's selection, and `cellInsertion` parsed the cell again from the row. Parsed again, `New ` loses its trailing space, and after `C:\` the cell runs on past the escaped pipe. The insertion then escaped that pipe for good.

**Fix** (`tables.ts`):
- Each time the cell editor syncs, the widget records the cell's bounds together with the note's document object. A document object is never modified (each edit makes a new one), so the record holds only while the note is unchanged.
- `cellInsertion` uses those bounds when the selection lies inside them and the cell has text. Before, the palette took the keyboard and closed the cell, so its bounds were gone.
- Otherwise it parses the row as before. That path still covers an empty cell, a short row's missing cell (r2, r3), the header after Ctrl+End, and cells never opened.
- Escaping is unchanged: the cell's whole new text is escaped as one piece, so a real escaped pipe inside a cell (`a\|b`, r1) stays escaped.
- The shared tail of `cellInsertion` moved into a small `insertion` helper used by both paths.
- The first test run of this fix failed one check: `C:\` selected straight after typing the backslash, with no undo, still gave `X\|keep`. After typing, `sync` returns early when the cell editor already matches the note, so the bounds stayed recorded for the note text before the backslash. That early return now records the bounds too. I stopped that run during its full list (my own job, by process group) and reran everything after the change.

**Now** (real app with real keys and the palette, and Chromium):
- Case B: `|X|keep|`. In Chromium this holds both after the undo and when `C:\` is selected straight after typing the backslash, with no history.
- Case A: `|New Jersey|y|`, with the cell still open and the caret after `Jersey`.
- One Ctrl+Z restores `|C:\|keep|` and `|New |y|` respectively.

**Tests:**
- `test-s1208-su.mjs` has a new "Review r5" block covering both variants. They use real clicks and key events, a pause, Ctrl+Z, Ctrl+A and the palette, and check the exact row and one undo. The r4 direct-typing checks and the r3 redo checks stay.
- With 7ecf378b's `tables.ts` swapped in, the three new palette checks fail (`|X\|keep|` twice, `|NewJersey |y|`) and 116 pass. The source was restored and compared.
- New code: tsc exit 0, `test-s1208-su` 119 PASS, `test-s1208-ss` 100 PASS.
- The full `npm test` list, run part by part (126 parts): only the known failures on main failed (test-r27a, test-r27g, test-canvas-notes, test-math). vitest passed 150 files and 2309 tests.
- Tracked screenshots were restored after each job.

**Real-app checks** (private sway, real keys and the keyboard palette, screenshots d34, d35): both variants before and after the fix, with one undo each, and the no-history variant after the early-return change.

**Lines since 7ecf378b:** `tables.ts` +29 / −10; `test-s1208-su.mjs` +26.

## Review r6 fixes

The review of 86e4be15 (`/mnt/build/grove-s1208-su-review/REVIEW_SU_r6.md`) predicted, statically, that undoing a template that also adds properties loses the cell's bounds. It reproduced in the real app with real keys and the keyboard palette before any change (private sway, 86e4be15's code).

- **Steps:** a note `para` above `|C:|keep|`, with no properties. Click the first cell, press End, type `\`, press Ctrl+A. Then Ctrl+P, "Insert template", "Cell meeting".
- **The template worked:** the note gained `type: meeting` and the row became `|## R6 path<br>- [ ] |keep|`.
- **One Ctrl+Z restored the note exactly** (`|C:\|keep|`), but the open cell held `C:\|keep` with the caret at 3.
- **Ctrl+A and `X` then saved `|X|`:** the neighbouring value and a column were gone.

**Cause:** the undo also removes the properties, which sit before the cell. A change outside the open cell makes the cell editor find the cell again in the drawing (r4). The drawing can't tell that the pipe after `C:\` is the cell's end, so the cell ran on past it.

**Fix** (`tables.ts`):
- Each cell editor remembers its bounds in the last 100 note texts it was in, kept by note text.
- When it has to find the cell again, and the note's text equals one of those (same length, then `Text.eq`) with the cell starting at the same place, it uses the bounds it had there.
- An undo or redo always returns to a text the cell was in, so this restores the logical range from before the template, as the review asks.
- Otherwise the drawing decides, as before. The r3 missing-cell redo still gets its re-found bounds: the text after the template was seen with the correct, re-found range.
- The same records feed the r5 bounds for "Insert template".

**Now** (real app with real keys and the palette, and Chromium):
- After the undo the open cell holds `C:\` (caret at 3), and Ctrl+A then `X` saves `| X   | keep |`.
- The review's other variant, Xonly inserted over the path still selected after the undo, saves `|X|keep|`.

**Tests:**
- `test-s1208-su.mjs` has a new "Review r6" block: both variants, with real clicks and key events, the palette and Ctrl+Z.
- It checks the note after the template, then the note, focus and open cell after the undo, then the next replacement's exact row, and one more undo for the template variant.
- The r5 palette checks, the r4 direct-typing checks and the r3 redo checks stay.
- With 86e4be15's `tables.ts` swapped in, the four new after-undo checks fail (open cell `C:\|keep`; then `|X|` and `|X\|keep|`) and 124 pass. The source was restored and compared.
- New code: tsc exit 0, `test-s1208-su` 128 PASS, `test-s1208-ss` 100 PASS.
- The full `npm test` list, run part by part (126 parts): only the known failures on main failed (test-r27a, test-r27g, test-canvas-notes, test-math). vitest passed 150 files and 2309 tests.
- Tracked screenshots were restored after each job.

**Real-app checks** (private sway, real keys and the keyboard palette, screenshots d36, d37): the bug on 86e4be15, then both variants on the fix.

**Lines since 86e4be15:** `tables.ts` +20 / −3; `test-s1208-su.mjs` +26.

## Review r7 fixes

The review of ac79b63f (`/mnt/build/grove-s1208-su-review/REVIEW_SU_r7.md`) found two should-fix problems, both from one cause. A backslash typed at the end of a cell escaped the closing pipe in the Markdown itself: `|C:\|keep|` is one cell, `C:\|keep`, to GFM. The cell editor knew better only while its own bounds lasted. The r6 history of note texts covered one path but ran out, and the drawing, Tab, the re-pad and the Markdown still saw one cell.

**Reproduced first** on ac79b63f, unchanged. Every case started from `para` above `|C:|keep|`, after a click in `C:`, End and a typed `\`.
- **Chromium (scratch script, key events and the palette):**
  - **A. Grouped typing:** Ctrl+A, "Cell meeting" from the palette, a pause, 110 letters typed one key at a time (one undo step). Then Ctrl+Z until the template's text came back, then one more. The open cell held `C:\|keep`, and Ctrl+A then X saved `|X|`.
  - **B. A typed leading space:** Home, Space, End, `\`, Ctrl+A, Cell meeting, Ctrl+Z. The open cell held `C:\|keep`, and Ctrl+A then X saved `| X|`.
  - **C. Tab:** the r6 steps (Ctrl+A, Cell meeting, Ctrl+Z), then the cells and Tab. The drawing showed `C:\` and an empty second cell. Tab saved `| C:\|keep |     |` and opened the empty cell.
  - **D (my own extra case). Escape straight after the backslash:** the note kept `|C:\|keep|`, and the drawing read one cell `C:|keep` and an empty one.
  - **E. The review's reverse case:** an outside change (a dispatch without the cell's annotation) and its reversal back to the typed text, with the note's caret put in `keep`. The cell editor opened as `C:\` (the r6 history's bounds), not on `keep`.
- **The real app** (private headless sway, wtype keys, the Ctrl+P palette):
  - A saved `|X|`.
  - B saved `| X|`.
  - C drew `C:\` and an empty cell, and Tab saved `| C:\|keep |     |`.
  - I didn't rerun D and E in the app. They are the same state as in Chromium.

**Fix** (`tables.ts`): the Markdown stays unambiguous while editing, so drawing, editing, Tab, the re-pad and the file all read the same cells.
- **The guard space.** When typing (or Backspace, or a paste) leaves a cell ending in an odd run of backslashes right before its closing pipe, the same change writes one space between them: `|C:\ |keep|`.
  - GFM reads that as `C:\` and `keep`. The cell editor still shows `C:\`.
  - The space goes again, in the same change, when the cell stops ending so, provided the row is unpadded there (a pipe right before the cell). A padded row keeps its padding.
  - "Insert template" over such a cell replaces the space too, and writes it again only if the new text still ends in a backslash. So the r5 and r6 results stay `|X|keep|` and `|## …<br>- [ ] |keep|`.
- **The cell's bounds never include the guard space.**
  - Typing in the cell sets the bounds from what the cell editor holds, so a space deliberately typed after a backslash (`Use \ to`) stays in the cell.
  - An undo or redo that changes the cell up to its closing pipe maps the bounds. Then a single space between an odd trailing backslash and the pipe is the pipe's. Before this, a redo of `\` left the caret after that space, and `d` wrote `C:\ d`.
- **The r6 history of note texts (`seenIn`) is gone.**
  - Nothing needs to remember bounds: the Markdown says where the cell ends, so A and B no longer depend on history depth.
  - The reverse case E can't happen: no remembered bounds are ever applied to an outside change.
  - When a cell is found again after an undo or redo, the selection that put back keeps the cell's spaces that the drawing trims, up to its pipes. This covers a typed leading space (B), and a trailing space before a template that also added properties. It is the only part of the r6 behaviour that history provided.

**Now**, in the real app with the same keys and the palette:
- **A:** after the undos the note is `|C:\ |keep|`, the cell `C:\`, and the drawing `C:\` and `keep`. Ctrl+A then X then Escape saves `| X   | keep |`.
- **B:** the cell is ` C:\`, and the replacement saves `| X   | keep |`.
- **C:** the drawing reads `C:\` and `keep`. Tab saves `| C:\ | keep |` and opens `keep`.
- **D:** Escape saves `| C:\ | keep |`.
- **Redo:** a redo of `\` opens `C:\` with the caret after the backslash, and `d` gives `|C:\d|keep|`. Backspace gives back `|C:\ |keep|`.
- **`Use \ to`:** typed, undone and redone, it keeps its space.

**Tests:**
- `test-s1208-su.mjs` has a "Review r7" block covering all of these with clicks, key events, the palette, Ctrl+Z and Ctrl+Shift+Z:
  - each check covers the saved Markdown, the open cell's text and, where the review asked, the drawn cells;
  - the 110 letters are typed one key at a time.
- The r6, r5, r4 and r3 checks stay. Where they wrote out the note during editing, they now expect `|C:\ |keep|` for `|C:\|keep|`. The text after leaving the cell is unchanged.
- **Old-code proof:** with ac79b63f's `tables.ts` swapped in, 18 SU checks fail and 133 pass. The failures are every r7 case (grouped typing `|X|`, leading space `| X|`, Tab `| C:\|keep |     |`, Escape, redo, Backspace, the outside change) and the older checks' new guard space. The source was restored and compared.
- **New code:** tsc exit 0, `test-s1208-su` 151 PASS, `test-s1208-ss` 100 PASS.
- **Full `npm test` list, run part by part (126 parts):** only the known failures on main failed (test-r27a, test-r27g, test-canvas-notes, test-math).
  - `vitest run` exited 127 in that loop: run from `bash -c` without npm, it isn't on the PATH.
  - Run again with `npx vitest run` through gheavy, it passed 150 files and 2309 tests.
- Tracked screenshots were restored after each job.
- **Lines since ac79b63f:** `tables.ts` +53 / −24; `test-s1208-su.mjs` +67 / −3.

## Review r8 fixes

The review of 155ab26a (`/mnt/build/grove-s1208-su-review/REVIEW_SU_r8.md`) found two should-fix problems around the space r7 keeps between a trailing backslash and the closing pipe.

**Reproduced first** on 155ab26a, unchanged:

1. **An outside change that takes the space away.**
   - **Chromium**, with outside changes as the review describes (dispatches without the cell's annotation):
     - Fixture: the file's own short row `|C:\|keep|`, with its one cell open (`C:\|keep`).
     - Step 1: a space inserted before the escaped pipe, the caret left on the path. The cell became `C:\`, which is right for `|C:\ |keep|`.
     - Step 2: the space removed again with the caret put in `keep`. The cell stayed `C:\` (caret 3), and the drawing still read `C:\` and `keep`.
     - Result: X saved `|C:\X|keep|`. The same final step from a typed `\` gave the same result.
   - **Real app** (private sway): there, the outside change was the file rewritten on disk. A disk change can't put the caret in `keep`, so the observable step was Ctrl+A then X with real keys.
     - The file's own `|C:\|keep|` was open in its cell (`C:\|keep`).
     - The file was written with the space and then without it. The cell stayed `C:\`, and the drawing stayed two cells.
     - Ctrl+A then X saved `|X|keep|`. The file's single cell should have become `|X|`.
2. **Undoing a word after a typed `\ `.** In `|C:|keep|`: `\`, Space, a pause, `to`, Ctrl+Z, then `from`. The cell after the undo was `C:\` (the space dropped), and `from` saved `|C:\from|keep|`. This happened in Chromium, and in the real app with wtype keys.

**Fix** (`tables.ts`, the mapping of the open cell's bounds through a change):
1. **The cell must still be a whole cell of its row.**
   - After a change, its mapped bounds must still end at an unescaped pipe or the line's end (spaces aside), and start after one or the line's start.
   - A change that escapes the closing pipe, even one wholly in the space after the cell, therefore drops the bounds. The cell is then found again in the redrawn row, the one cell `C:\|keep`, with the caret where the change put it.
2. **The space is the pipe's only when the undo or redo wrote it.**
   - Either it was written together with the backslash (a redo of `\`), or it was written in place of a letter with the caret put back before it (an undo of `d` typed after `\`).
   - A space the change left alone (an undo of `to` after a typed `\ `) stays in the cell. So does one written with the caret after it (a redo of a typed space).

**Now** (Chromium and the real app):
- **1, outside change:** the cell reopens as `C:\|keep` with the caret in `keep` (6), and the drawing reads one cell. X gives `|C:\|keXep|`. In the real app's disk variant, Ctrl+A then X saves `|X|`.
- **2, undo of a word:** after undoing `to` the cell is `C:\ ` with the caret after the space, and `from` gives `|C:\ from|keep|`.
- **r7's redo of the bare backslash:** still gives `C:\`, and `d` writes `|C:\d|keep|`.
- **Other undo and redo cases (real app):**
  - An undo of `d` gives `C:\`.
  - An undo of a typed space after the backslash gives `C:\`.
  - Its redo gives `C:\ `, and `x` writes `|C:\ x|keep|`.

**Tests:**
- `test-s1208-su.mjs` has a "Review r8" block, with key events and the outside dispatches the review describes:
  - **Case 1:** both fixtures (the file's own escaped pipe, and a typed backslash). It checks the full open source `C:\|keep`, the caret, the drawn row and the next keystroke's Markdown.
  - **Case 2:** it checks the open cell, the caret and `from`.
  - **Other undo and redo cases:** an undo of `d` then `e`, and an undo and a redo of a typed space then `x`.
- All the earlier SU checks stay.
- **Old-code proof:** with 155ab26a's `tables.ts` swapped in, 10 SU checks fail and 160 pass. The failures cover both case-1 fixtures (cell `C:\`, caret 3, two cells drawn, `|C:\X|keep|`), case 2 (`C:\`, `|C:\from|keep|`) and the redo of a typed space. The source was restored and compared.
- **New code:** tsc exit 0, `test-s1208-su` 170 PASS, `test-s1208-ss` 100 PASS.
- **Full `npm test` list, run part by part** (126 parts, with `node_modules/.bin` on the PATH this time): vitest passed 150 files and 2309 tests. Only the known failures on main failed: test-r27a, test-r27g, test-canvas-notes, test-math.
- Tracked screenshots were restored.
- **Lines since 155ab26a:** `test-s1208-su.mjs` +47 / −0; `tables.ts` +25 / −3.

## Review r9 fixes

The review of 238fbd59 (`/mnt/build/grove-s1208-su-review/REVIEW_SU_r9.md`) found one should-fix problem. An undo or redo that writes the backslash and a deliberate space in one change still dropped the space.

**Reproduced first** on 238fbd59, unchanged. Every case started in `|C:|keep|`, after a click in `C:` and End.
- **Chromium** (key events; the paste is a paste event on the cell, as the cell's own clipboard handling receives it):
  - **R2, undo of a whole-cell replacement:** `\`, Space, a pause, Ctrl+A, X, a pause, Ctrl+Z. The note's selection came back over all of `C:\ ` (23–27), but the cell was `C:\` with 0–3 selected. End then `from` saved `|C:\from|keep|`.
  - **R3, redo of a paste:** `\ ` pasted in one go, then Ctrl+Z and Ctrl+Shift+Z. The cell was `C:\` (caret 3), and `from` saved `|C:\from|keep|`.
- **The real app** (private headless sway, wtype keys, and for R3 `wl-copy` on the private socket then a real Ctrl+V):
  - R2 saved `|C:\from|keep|`.
  - R3 saved `|C:\from|keep|`.

**Why the caret can't decide.**
- CodeMirror's history gives a redo the selection from before the change, mapped to the end of what the redo writes.
- So every redo of `\ ` leaves the caret after the space: the redo of a typed bare `\` (whose space is the pipe's), and the redo of a pasted `\ ` (whose space is the user's).
- I measured note position 27 for both: R1 for the typed backslash, R4 for a pasted bare one, and R3.
- r8's rule ("written together with the backslash") had to guess, and guessed wrong for R2 and R3.

**Fix: guard spaces are kept on record with the history, as the r7 review first suggested.**
- **The record:** a small state field in Live Preview holds the positions of guard spaces. A position leaves the record when its space is deleted.
- **What writes to it:** every change that writes or takes away a guard carries an effect saying so: typing, Backspace or paste in a cell, and "Insert template" over a cell (`appCommands.ts` passes the effect with the template's change).
- **Undo and redo:** an `invertedEffects` entry stores the inverse in the history, so they put the record back with the text.
  - A redo of `\` writes its space back on record.
  - An undo of `d` typed after `\` writes the guard back on record.
  - An undo of a whole-cell replacement, a redo of a pasted `\ `, and an undo of a word after `\ ` write a space that was never a guard.
- **The rule:** the open cell leaves a space out only when it is a guard on record, wherever the history puts the caret. r8's caret rule is gone.

**Now**, in Chromium and the real app, with the same keys:
- **R2:** after the undo the cell is `C:\ ` with all four characters selected (0–4), and End then `from` gives `|C:\ from|keep|`.
- **R3:** after the undo and redo the cell is `C:\ ` (caret 4), and `from` gives `|C:\ from|keep|`.
- **Still as before:**
  - the redo of a typed bare backslash, and of a pasted one, give `C:\` (caret 3), and `from` gives `|C:\from|keep|`;
  - the r8 cases (outside change: `C:\|keep`, then `|C:\|keXep|`; undo of `to` then `from`: `|C:\ from|keep|`) are unchanged.
- **A template ending in a backslash ("Win path", `C:\dir\`), real app:** `|C:\dir\ |keep|` with `C:\dir\` open. After an undo and a redo the cell is still `C:\dir\`.
  - The redo restores a selection over the template's text, so the next letter replaces it. 238fbd59 does exactly the same: that is the history's usual behaviour for a redone replacement, not this change.

**Tests:**
- `test-s1208-su.mjs` has a "Review r9" block:
  - R2 and R3, each checking the inner selection and the exact Markdown after continued typing;
  - the pasted bare backslash's undo and redo;
  - the template's undo and redo.
- The r8 checks (the bare-backslash redo, the undo of `d`, the undo and redo of a typed space) and all earlier SU checks stay.

**Results** (each through gheavy, one at a time):
- **The old code fails the new checks:** I swapped 238fbd59's `tables.ts` and `appCommands.ts` back in and ran SU. It exited 1 with 180 passing and four failing, all in the r9 block:
  - R2 after the undo gave `C:\` (0–3), then `|C:\from|keep|`;
  - R3 after the undo and redo gave `C:\` (3), then `|C:\from|keep|`.
- The new sources were then restored, and `cmp` confirmed they matched.
- **New code:**
  - tsc: exit 0.
  - `test-s1208-su.mjs`: exit 0, 184 passed.
  - `test-s1208-ss.mjs`: exit 0, 100 passed.
- **Full npm test list, part by part (126 parts):**
  - Failed: the known four (test-r27a, test-r27g, test-canvas-notes, test-math), plus vitest.
  - vitest reported 149 of 150 files and 2308 of 2309 tests passing. The one failure was `src/bases/edge.test.ts` "sorts 10,000 rows inside the 50ms ceiling", which took 51.2 ms: the known speed flake.
  - Rerun alone, that file passed 7 of 7.
- Screenshots were restored with `git checkout -- rebuild/round*-shots`.
- **Lines against 238fbd59:**
  - `tables.ts`: +41 −15
  - `appCommands.ts`: +7 −3
  - `test-s1208-su.mjs`: +44

## Review r10 fixes

The review of 47dcd258 (`/mnt/build/grove-s1208-su-review/REVIEW_SU_r10.md`) found one should-fix problem: a backslash and a Space typed together were undone in one step, and the redo then dropped the space.

**Reproduction on 47dcd258, with real keys** (`/tmp/grove-s1208-su-r10/repro.mjs`, `repro-old.log`):
- **Chromium** (key events through the DevTools protocol, no wait between the two keys): in the first cell of `|C:|keep|`, End, `\` and Space, wait 800 ms.
  - The cell is `C:\ ` with the caret at 4.
  - One undo gives `|C:|keep|` with `C:` open.
  - One redo gives `|C:\ |keep|`, but the open cell is `C:\` with the caret at 3.
  - `from` then gives `|C:\from|keep|`.
- **Real app** (private headless sway, the input driver typing 30 ms apart): the same steps give the same results.
  - After the redo the cell is `C:\` (3), and `from` gives `|C:\from|keep|`.
  - Escape saved `| C:\from | keep |`.
- **Related cases on the same code, which came out correct:**
  - `\ from` typed together, undone and redone, then x: `|C:\ fromx|keep|`.
  - `\d` typed together, undone and redone, then x: `|C:\dx|keep|`.
  - `\`, a pause, then Space and Backspace typed together, undone and redone, then x: `|C:\x|keep|`.

**Why.**
- CodeMirror joins two adjacent typing changes into one history event.
- It maps the second change's inverse effects through the first change's undo, then appends the first change's own inverse effects.
- r9 made those inverses by flipping each effect, with positions taken from different documents:
  - the backslash's "guard on" became a "guard off" at 3;
  - the Space's "guard off" became a "guard on" at 3, mapped to 2.
- One undo carried both. The redo flipped them again. The record ignored the "off", so the guard went back on at 3, where the user's space now is. The open cell then left that space out, and the next letter took its place.

**Fix** (`tables.ts`):
- **The inverse is worked out from the record itself.** The `invertedEffects` entry compares the record before and after each change:
  - a guard the change deleted or took off goes back on with the undo, at its position before the change;
  - a guard the change wrote, on text the undo keeps, goes off. A guard whose space the undo deletes needs nothing.
  - An event that joins several changes therefore carries only what the group did.
- **A marker whose space is deleted is dropped.** When the history maps a stored effect through a change that deletes its space (the joined "\" and Space), the effect is dropped instead of moving to the next character.
- **"Off" now takes a guard off the record.** It used to be ignored.
- **Simpler forward path.** The forward path and "Insert template" now write only "on" effects. A guard their change deletes leaves the record with its space, so the `unguarded` field of `cellInsertion` is gone. `appCommands.ts` passes only the new guard.

**Now**, with the same keys, Chromium and the real app agree:
- **The review's case:** one undo gives `|C:|keep|`. One redo gives `C:\ ` with the caret at 4, and `from` gives `|C:\ from|keep|`. In the real app, Escape saved `| C:\ from | keep |`.
- **Still as before:**
  - **Bare backslash** (`\` typed alone, undone and redone): `C:\` (3), then `|C:\from|keep|`.
  - **Following letters undone:** undoing that `from` gives `C:\` (3) with the guard back. Undoing a `d` typed after it does the same.
  - **The r9 cases:** a whole cell replaced and undone gives `C:\ ` (0–4), then End and `from` give `|C:\ from|keep|`. A pasted `\ ` undone and redone gives `C:\ ` (4), then `|C:\ from|keep|`.
  - **The "Win path" template:** `|C:\dir\ |keep|`. Undone and redone, it is the same, with `C:\dir\` open.
- **New grouped cases, as they should be:**
  - `\d` typed together, undone and redone, then x: `|C:\dx|keep|`.
  - `ab\` typed together, undone and redone: `C:ab\` (5), then `|C:ab\from|keep|`.

**Tests:** `test-s1208-su.mjs` has a "Review r10" block covering four cases. All earlier SU checks stay.
- `\` and Space typed with no wait between them:
  - it gives `C:\ ` (4);
  - one undo gives `|C:|keep|`;
  - one redo gives `C:\ ` (4);
  - `from` gives the exact row `|C:\ from|keep|`.
- `\d` typed together, undone and redone, then x.
- `ab\` typed together, undone and redone: the caret and the exact row after `from`.
- A `\`, then Space and Backspace typed together, undone and redone, then x.

**Results** (each through gheavy, one at a time):
- **The old code fails the new checks.** With 47dcd258's `tables.ts` and `appCommands.ts` swapped back in, SU exits 1: 195 pass and 4 fail, all in the r10 block.
  - The review's case: after the redo the cell is `C:\` (3), and `from` gives `|C:\from|keep|`.
  - The grouped `ab\` fails too, the other way round. The redo's flipped "guard on" carried the backslash's own position, not the space's, because a stored inverse is read in the document before the change. So the redo left the guard as a cell space: `C:ab\ ` (6), then `|C:ab\ from|keep|`.
    - A single redo of a bare `\` happened to land right, which is why r9's checks passed.
    - Deriving the inverse from the record fixes both.
  - The new sources were then restored, and `cmp` confirmed they matched.
- **The Chromium repro on the new code** (`/tmp/grove-s1208-su-r10/repro-new.log`):
  - R5 after the redo: `C:\ ` (4), then `|C:\ from|keep|`.
  - The other cases (`\ from`, `\d`, a `\` then Space and Backspace, and a bare `\`) come out as before.
- **New code:**
  - tsc: exit 0.
  - `test-s1208-su.mjs`: exit 0, 199 passed.
  - `test-s1208-ss.mjs`: exit 0, 100 passed.
- **Full npm test list, part by part (126 parts):**
  - Failed: only the known four (test-r27a, test-r27g, test-canvas-notes, test-math).
  - vitest: 150 of 150 files, 2309 of 2309 tests.
- Screenshots were restored with `git checkout -- rebuild/round*-shots`.
- **Lines against 47dcd258:**
  - `test-s1208-su.mjs`: +38 −0
  - `appCommands.ts`: +3 −3
  - `tables.ts`: +40 −12

## Integration with main 942d6cbe

The review of 0a8a4253 (`/mnt/build/grove-s1208-su-review/REVIEW_SU_r11.md`) passed with one nit. Main had moved 30 commits ahead of the round base (1a1a3872..942d6cbe: ST, SQ, SW), so it is merged in here before main takes SU.

**Merge** (in `/mnt/build/grove-s1208-su`, on `rebuild/s1208-su`):
- `git merge --no-ff --no-commit 942d6cbe`
  - One conflict: `rebuild/app/package.json`.
  - `livePreview.ts` and `pane.ts` merged on their own.
- **package.json:** main's line taken whole, with ` && node scripts/test-s1208-su.mjs` added once, after `test-s1208-ss.mjs`, where SU had it.
  - Checked with `diff` against main's file with that one entry removed: identical.
  - `test-s1208-su.mjs` appears once in the list. `test-s1208-sq`, `test-s1208-sw`, `test-s1208-st` and `posttest` are all there.
- **Commit:** merge `ff52d3f1`, parents 0a8a4253 and 942d6cbe.

**The overlapping files**, each compared with `git diff 942d6cbe -- <file>` against SU's own `git diff 1a1a3872 0a8a4253 -- <file>`. The two diffs are the same line for line, so the merged files differ from main only by SU's lines:
- **`livePreview.ts`:**
  - SU's `Escape` case in `decorate`: a `\|` shows only its character until the caret touches it.
  - Main's SW `[label]` definitions (`definedLabels`) and the embed-caret change are in other places in the file.
- **`pane.ts`:**
  - SU's `if (e.button !== 0) return;` on the scroller's mousedown.
  - Main's ST/SQ title and split changes are elsewhere.
- **`tables.ts`, `appCommands.ts`, `render.ts`, `templateMerge.ts`:** untouched by main.
- **SW's cell emptying** lives in `syntax.ts` (`TableEnd`): a table ends on a line with no leading pipe under a header with one; a row that starts with one stays.
  - SU never takes a pipe away. Its guard adds or removes only the one space before a closing pipe, and removes it only in an unpadded row (`|` right before the cell).
  - SU's `delimited()` and `splitRow` read pipes at the row's ends as optional, as SW's rows have them.

**SU's guard with SW's cell emptying, with keys on the merged tree:**
- **Chromium** (`/tmp/grove-s1208-su-r10/merged.mjs`, `merged.log`, through gheavy):
  - **A table with no outer pipes** (`a | b` / `--- | ---` / `1 | 2`):
    - `\` at the end of the `1` cell: `1\ | 2`. No guard is needed, because a space already follows.
    - Then x: `1\x | 2`.
    - Two undos give `1 | 2`; two redos give `1\x | 2`. Three rows are drawn throughout.
  - **SW's emptied first cell, then typing in it:**
    - Backspace on `1` leaves ` | 2`, drawn as an empty cell and 2.
    - `\` then x give `\x | 2`.
    - Undo and redo work both ways, the table stays whole, and Escape leaves it as it is.
  - **A cell holding only a guarded backslash:**
    - `|\ |keep|`, then Backspace, gives `||keep|`, still a row with an empty cell. y then gives `|y|keep|`.
    - The undos give `||keep|`, then `|\ |keep|`.
  - **SW's own case** (emptying `1`, then 9): `9 | 2`.
  - Escape after an undo or redo does not re-pad. That is SS's existing rule: undo and redo count as changes from elsewhere. `tables.ts` is the same as on SU.
- **Real app** (private headless sway, `session.sh up`/`app`/`down`; no Rust changes on main, so the debug binary is current):
  - **The r10 case:** `\` and Space typed together, one undo, one redo: `C:\ ` (4). `from` gives `|C:\ from|keep|`, and Escape saved `| C:\ from | keep |`.
  - **The pipe-less table:**
    - A click on `1`, End and Backspace: ` | 2`, drawn `['', '2', '3', '4']`, with the empty cell open.
    - `\` gives `\ | 2`; x gives `\x | 2`.
    - A click below re-pads it to `| \x  | 2   |`, still three rows (screenshot `/tmp/grove-s1208-su-shots/merged-emptied.png`).

**Optional nit from r11** (`test-s1208-su.mjs`, the Space and Backspace test): after the single undo, the test now checks that the open cell is `C:\` with the selection at [3, 3]. Had the undo taken only the Backspace, the cell would be `C:\ ` (4).

**Merged-tree verification:**
- **Tree:** HEAD ff52d3f1 with the nit uncommitted. Everything ran through `~/workspaces/remote/bc-share/grove-1208/gheavy /tmp/grove-s1208-su-logs/int.sh`, one job, from `rebuild/app`.
- **Results:**
  - `npx tsc --noEmit`: exit 0.
  - `npx vitest run`: exit 1. 149 of 150 files and 2313 of 2314 tests passed.
    - The one failure was `src/drawing/scene.test.ts` "parses a 5,000-element drawing in under 25 ms", which took 25.4 ms: a speed flake.
    - Rerun alone (`npx vitest run src/drawing/scene.test.ts`, gated): 37 of 37.
    - The vitest part of the full list below passed 150 of 150 files and 2314 of 2314 tests.
  - `node scripts/test-s1208-su.mjs`: exit 0, 200 passed.
  - `node scripts/test-s1208-sw.mjs`: exit 0, 26 passed.
  - `node scripts/test-s1208-ss.mjs`: exit 0, 100 passed.
  - `npm run audit:offline`: exit 0, "Offline audit passed: 279 source files, dist/, CSP, capabilities and dependencies checked."
- **Full npm test list:** package.json's `test` then `posttest`, part by part (144 parts).
  - Failures: the known four (test-r27a, test-r27g, test-canvas-notes, test-math), plus test-math-typing ("Tab accepts the picked command while the list is open"), a known flake.
  - `node scripts/test-math-typing.mjs` rerun alone, gated: exit 0.
- Screenshots the suites rewrote were restored with `git checkout -- rebuild/round*-shots`, and `git status` shows only this note and the nit.
