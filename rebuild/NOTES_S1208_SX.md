# S1208 SX notes

The round brief is `rebuild/S1208_SX_TASK.md`. The findings, ranked, with steps and Obsidian comparisons, are in `rebuild/S1208_SX_FINDINGS.md`. The base is 942d6cbe, local main with SW merged.

## Setup

- **App:** the real Tauri debug build from SW (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sq`). No `src-tauri` file has changed between e81c8592 and 942d6cbe, so it was not rebuilt. Its devUrl points at a Vite server on port 1448 serving this worktree, so the front-end fixes ran in the same build.
- **Display:** a private headless sway (1600x1000, its own Wayland socket under /tmp/grove-s1208-sx-run). The app, the input driver and grim ran only with `WAYLAND_DISPLAY` set explicitly to that socket, `GDK_BACKEND=wayland` and `DISPLAY` unset. Input was real: keys, pointer moves, clicks, right-clicks and drags.
- **Grove vault:** /tmp/grove-s1208-sx-vault, from `node scripts/sb-day-vault.mjs … 2026-12-21` (298 files), plus `Inbox/SX desk.md`. /tmp/grove-s1208-sx-pristine is a copy for the end-of-day diff.
- **Obsidian 1.15.1:** run offline (`unshare -U -n`), with its HOME and config under /tmp/grove-s1208-sx-obs, against a copy of the vault in /tmp/grove-s1208-sx-obsvault.
- **Screenshots:** Grove x01–x26 and y01–y11, Obsidian o01–o17, in /tmp/grove-s1208-sx-shots (scratch, not committed).

## Fixes

| # | What | Where | Lines (code, then comments) |
|---|------|-------|-------|
| 1 | Backspace at the start of a line right under a drawn table puts the caret at the end of the last cell instead of joining the line into the last row, where its text went into an undrawn cell | `editor/blocks.ts` (`backspaceUnderTable`, a `Prec.high` Backspace key beside the arrow keys) | +22 −1 |
| 2 | A format key wraps each selected line's text, past its quote, list, task or heading markup and without its edge spaces; the same markers inside come off; properties, code, tables and math blocks are left alone | `editor/format.ts` (`toggleWrap`, `wrapParts`, `marksWithin`, `inBlock`) | +61 −8 |
| 3 | A picture opened in a tab keeps its own size | `styles/blocks.css` (`.image-container { align-items: flex-start }`) | +2 |
| 4 | A picture's explorer menu: Open in new tab, Open to the right, Open in new window, Make a copy; audio, video and PDF: the open items and Make a copy. A media tab's ⋮: the file items | `shell/menus.ts` (`file`, `mediaViewItems`, `isMediaTab`) | +31 −3 |
| 4 | Make a copy of a non-note file copies its bytes under `name 1.ext` and opens it | `fileOps.ts` (`copyNote` → `copyBytes`) | +26 −2 |

Net source change: +142 −14 lines in 5 files. Comments are about a third of that; without them it is about +113. Tests add +175 −1 lines: 41 in `format.test.ts`, 133 in the new `scripts/test-s1208-sx.mjs`, and one `package.json` entry.

### Before and after

1. **Backspace under a table.**
   - Before: `| milk | 1   |After the table, a paragraph…`. The paragraph disappeared from view, and typing went to a new line further down.
   - After: the note is unchanged, the caret is after `1` in the last cell, and typing `9` makes `| milk | 19  |`.
2. **Format keys.**
   - ` [[Sourdough]]` + Ctrl+B. Before: `a** [[Sourdough]]** link` (not bold). After: `a **[[Sourdough]]** link`.
   - Two list items + Ctrl+B. Before: `- **first … **bold** …` / `… link**`. After: `- **first item with bold and *soft***` / `- **second item with a [[Typography]] link**`, as Obsidian writes it.
   - Ctrl+A + Ctrl+B over code, a table and math. Before (942d6cbe): one pair around the whole note. After: each paragraph and the rule are wrapped, and the blocks are untouched, as in Obsidian.
3. **Picture tab.** Before: a 240x160 PNG was drawn about 240x890. After: 240x160.
4. **Picture menus.**
   - Before: explorer: Move, Bookmark, Copy path, Delete; tab ⋮: Split right/down.
   - After: as in the table above. Make a copy of `diagram-0.png` writes `diagram-0 1.png`, which `cmp` reports identical, and opens it.

## Regression tests

| Test | Fails on 942d6cbe | Passes now |
|------|-------------------|-----------|
| `format.test.ts`: "a format key wraps each selected line's text, spaces and block markup outside, the same markers inside taken off" | yes. Its block-skip case also fails on 1c9dad12, the first version of fix 2 | yes |
| `scripts/test-s1208-sx.mjs` (30 checks, real key, click and right-click events in headless Chromium): Backspace under a table; Shift+arrow selections with Ctrl+B on and off; a picture's drawn size; the ⋮ and explorer items; Make a copy's bytes, name and opened tab; Open to the right | yes: 14 checks fail, then the run stops at the missing Reveal item | yes, 30 of 30 |

The browser test draws its own 240x160 PNG with an `OffscreenCanvas` and writes it through `writeFileBytes`, so it needs no fixture file. It is registered in `npm test` after `test-s1208-sw`.

## Real-app re-checks

These were done in the debug build in the private sway, after the fixes:

1. **Backspace under a table (x21):** click into the paragraph, Home, Backspace, type `9`. On disk: `| milk | 19  |`, with the paragraph on its own line.
2. **Format keys (x22, y10):**
   - Right ×37, Shift+Left ×14, Ctrl+B gave `a **[[Sourdough]]** link`, and Ctrl+B again removed it.
   - Home, Shift+Down, Shift+End, Ctrl+B gave Obsidian's two list lines, and Ctrl+B again removed both.
   - Ctrl+A, Ctrl+B across fenced code, a table, math and a rule wrapped only the paragraphs and the rule; Ctrl+B again gave the note back byte for byte.
3. **Picture tab (x24):** 240x160 (`.image-container img` measured).
4. **Picture menus (x23–x26):**
   - The explorer right-click menu was open within 60 ms with the new items.
   - Make a copy wrote `Attachments/diagram-0 1.png`, identical to the original, opened it and listed it.
   - The ⋮ menu lists the file items.
   - Open to the right opened `diagram-1.png` in a new pane.

## Results

- **Full suite before the block-skip change** (`npm test`'s 129 commands, run one by one through gheavy, continuing past failures): 125 passed. Vitest passed 2315 of 2315 tests in 150 files, and test-s1208-sx passed 30 of 30 checks. The four failures are the known ones: test-r27a ("status bar is a right-hand cluster"), test-r27g ("pills are 13px normal text…"), test-canvas-notes (`@codemirror/state` module specifier) and test-math ("KaTeX fonts are loaded from the app itself").
- **After the block-skip change** (`format.ts`, plus the new test cases): tsc exits 0. Vitest passes all 2315 tests, the new cases sitting in the same `format.test.ts` test. test-s1208-sx passes 30 of 30 checks, and test-s1208-sw 26 of 26, its part 1 being the format keys. These are the checks `format.ts` can reach; the rest of the suite was not rerun for this change.

## Left open, with steps

These are in the findings, numbered as there.

5. **The explorer shows `diagram-0.png PNG`** where Obsidian shows `diagram-0 PNG`. Not safe this round: the inline rename edits that label, and SV's open branch is rewriting that rename. It is a small change once SV merges.
6. **Rename for a picture** is left out of the new menus. On 942d6cbe it gives a `.md` name (SV finding 1, fixed on SV's branch).
7. **A cell past a table's columns is not drawn** (SU's area).
8. and 11. **A reference link and its definition** draw their source (`[the docs][ref]`, `[ref]: url`), where Obsidian shows `the docs` and a dimmed `ref`.
9. **Footnote numbering in `Notes/Typography.md`** (SN's area).
10. **No note suggestions after `[[` in a property value.** The `[[` completion is SN's `wikilinkComplete.ts`.
12. **A tab whose picture was deleted while Grove was closed** comes back blank, with no message.

## Merge notes

- **SV:** SV's branch edits the explorer's `file()` menu in `shell/menus.ts` (isBase, opening bases, and Rename for every file), the same lines this round changes. The conflict is textual. Keep both: SV's Rename and base items, and this round's `isImage`/`isMedia` open items and Make a copy. SV's `fileOps.ts` import line also gains `isNoteFile`, as this round's does, so take either.
- **SU:** this round adds a Backspace key in `editor/blocks.ts`, not in `tables.ts`. It does nothing while a table's source is open (`tableSource`), so SU's table editing keeps its own keys.
- **RY:** `vaultWrite.ts` was not changed. `copyBytes` only calls `submitBytes`, `queuedBytes` and `reservedPaths`.

## Cleanup

- Sway, Vite (port 1448), the app and Obsidian were stopped; no process of theirs is left and the port is closed.
- The Grove vault matches /tmp/grove-s1208-sx-pristine again. Restored or removed:
  - `Inbox/SX desk.md`;
  - `Notes/Tax prep.md` (status from the board drag);
  - `Notes/Week board.canvas` (a typed card);
  - `Notes/Projects.base` (the due sort);
  - a meeting note's `status` and `owner`;
  - `Attachments/diagram-0 1.png`;
  - three scratch format notes, also from the Obsidian copy.

  Every one of those edits had been written in Obsidian's format: Markdown, YAML front matter, JSON Canvas, Bases YAML, and PNG bytes.
- Screenshots the suite rewrote under `rebuild/round*-shots` were restored before committing.

## Review r1 fixes

The review (REVIEW_SX_r1.md) failed the round on three should-fix items in the format keys, plus two nits. All are fixed here. Each new test fails on e66b70cc's `format.ts` and passes now.

### 1. A format counts as on only where the parser matched both its marks as one span

- **Cause.** Whether a selected part was "already formatted" was read from its text: a marker at both ends, inside or just outside. Three things passed that check wrongly:
  - Ctrl+I on "- **bold**" saw the `*` of `**` at both ends and took one star off each side, giving "- *bold*".
  - "**one** and **two**" looked bold from end to end, so Ctrl+B joined the wrong marks and gave "- one** and **two".
  - Over "- **bold**" and "- plain", the first line looked italic, so only the second line was wrapped.
- **Change.** `spanMarks` (format.ts) asks the parse tree instead. A part is on only when a node starts at the part's start, or one marker length before it, and ends at its end, or one marker length after. That node's first and last children must be two distinct `*Mark` nodes whose text is exactly the marker. `marksWithin` now uses the same tree.
- **Selection edges in the app.** The real-app re-check found one more case. In Live Preview, a span's marks are hidden until the caret reaches the span, so Home, Shift+End on "- **bold**" selects "- **bold", stopping before the hidden closing `**`. The first Ctrl+I then wrapped "**bold" (it looked right on disk), and the second press saw a part that cut the span and wrapped again, giving "- ****bold****".

  New `spanEdges` widens a part over the marks at its edge when the span they belong to starts (or ends) inside the part. Shift+Home after hidden opening marks is handled the same way.

  Obsidian 1.15.1 with the same keys gives "- ***bold***" and then "- **bold**", and for Ctrl+B "- **one and two**" and then "- one and two". Grove now does the same.
- **Tests.** `format.test.ts` "review r1 (1)" covers:
  - on and off for "- **bold**" and for the two-line list;
  - Ctrl+B over "**one** and **two**", both ways;
  - the Shift+End and Shift+Home selections from the app;
  - nested emphasis around links: `**[[Link]]**` italicized, `[[Link]] and *soft*` bolded, `**[[Link]]**` with `*`, and `*[[Link]] **bold***` toggled off.

  On e66b70cc it fails with `'- «*bold*»'` where `'- *«**bold**»*'` is expected. With `spanEdges` bypassed it fails on the app case (`'- *«**bold»***'`).
- **An older test changed language.** The interior-caret test ("bold, italic and comment at an interior caret") used plain GFM, which has no `%%` comment syntax. With span-based detection, a `%%` pair in that language is never a span, so the test turned "a %%wo|rd%% b" into "a %%%%wo|rd%%%% b". It now runs in `markdownSyntax`, the language the note editor actually uses (the only caller of `toggleWrap` is the editor commands on `ws.view`). Its expectations are unchanged.

### 2. A selection of only protected blocks is left byte for byte

- **Cause.** When no line's text could be wrapped (`wrapParts` returned nothing), the whole selection was wrapped as it was. So Ctrl+A, Ctrl+B in a note of only properties and a code block gave "**---…```**".
- **Change.** With no parts, a selection is wrapped only if `interior` holds:
  - it lies on one line;
  - it starts at or after that line's text (past indentation, quote, list or task markup and heading marks);
  - it is not in the properties;
  - it overlaps no structural node (`CodeMark`, `CodeInfo`, `MathMark`, `TableDelimiter`).

  Otherwise nothing changes. A word inside a table cell, a math line or indented code is still wrapped, as before.
- **Tests.** "review r1 (2)":
  - five protected-only notes (properties, a fence, a table, math, and all of them together), each under `**`, `*`, `` ` `` and `%%`, all left unchanged;
  - single selections of a fence line, its info string, a table's pipes, `$$`, a list marker, a heading mark and a property line, all left unchanged;
  - interior selections in a cell, in math and in indented code, still wrapped.

  On e66b70cc it fails with "**---\ntags:…" for the properties-and-code note.

### 3. A parse that stops short of the selection changes nothing

- **Cause.** `ensureSyntaxTree(state, to, 50) ?? syntaxTree(state)` fell back to whatever tree existed. Lines past the parsed part then looked like paragraphs, and a code block there would have been wrapped.
- **Change.** `toggleWrap` asks `ensureSyntaxTree(state, to, 200)` once and passes that tree to `wrapParts`, `spanMarks`, `marksWithin` and `interior`. If the parse doesn't reach `to` (null, or `tree.length < to`), the key does nothing.
- **Tests.** "review r1 (3)": `wrapParts` with a tree parsed from only the first 5 characters returns null. A full tree returns only the two paragraph parts around a fenced block. On e66b70cc `wrapParts` took no tree, so the test fails.

### Nits

- **The split check** (`test-s1208-sx.mjs`) now reads the panes from the DOM, ordered by position:
  - **Open in new tab:** the same panes, and the copy's pane gains a "pic" tab, which is active.
  - **Open to the right:** a new pane to the right of the copy's pane holds only "pic" and has the focus, and the copy's pane keeps "pic 1".

  A same-pane open fails both checks.
- **Menu latency:** a capture `contextmenu` listener and a MutationObserver installed in the page time the menu's appearance from the right-click. It must appear within 50 ms (0.8 ms in the run), with `animation-name: none` and a 0 s transition. Before, the check only waited for the menu to exist.
- **Overlap logs.** `S1208_SX_FINDINGS.md` has a new section, "Open-round overlaps, carried forward", with each item's owner and steps:
  - SR 13, ArrowDown into a drawn table (SU; S1208_SR_FINDINGS.md item 13);
  - SW 8, an empty first cell without outer pipes (SU; S1208_SW_FINDINGS.md item 8);
  - SR 7 / SS 14, typing `|` or `#` in open wikilink completion (SN; S1208_SP_FINDINGS.md item 5).

  None was touched.

### Results

All runs went through `gheavy`.
- tsc: 0 errors.
- format.test: 26 of 26. The three review tests fail on e66b70cc's `format.ts` (it was swapped in and restored).
- Before `spanEdges`: full vitest 2318 of 2318, test-s1208-sx 31 of 31 (with the new nit checks), test-s1208-sw 26 of 26.
- After `spanEdges`: tsc 0 errors, test-s1208-sx 31 of 31, test-s1208-sw 26 of 26. The full vitest passed 2317 of 2318. The one failure was the timing check `shell/unlinked.test.ts` "is quick on a long note" (336 ms against a 300 ms limit, in code this round doesn't touch). Rerun alone, that file passed 4 of 4.
- The screenshots under `rebuild/round*-shots` that the suite rewrote were restored.

### Real-app re-check

Private headless sway, real keys through vinput, files read from disk after the autosave.
- Home, Shift+End on "- **bold**", Ctrl+I: "- ***bold***". Ctrl+I again: "- **bold**". Before `spanEdges` the second press gave "- ****bold****"; that is how the edge case was found.
- Two items with Shift+Down, Shift+End, Ctrl+I: "- ***bold***" and "- *plain*". Again: back to the original.
- Ctrl+B over "- **one** and **two**": "- **one and two**". Again: "- one and two". The same as Obsidian 1.15.1, run offline with the same keys.
- Ctrl+A (all 41 bytes) in a note of only properties and a code block, then Ctrl+B and Ctrl+I: the file is byte for byte unchanged.
- Table-only note:
  - With the whole note selected, Ctrl+B and Ctrl+I left the table bytes unchanged.
  - Leaving the table with Ctrl+End adds a line under a table that ends the note. That is tables.ts's deliberate leave (SU's area), and one Ctrl+Z restored the file exactly.
  - When the note opens, the caret is in the first cell, where Ctrl+A selects only that cell's text. Ctrl+B there bolds the cell text, the interior case meant to be wrapped.
- Right-click on a picture in the explorer: the menu showed on the first frame after the press (12 ms, no hitches), with its eight items.

**The app binary.** The shared debug binary in `/mnt/build/cargo/grove-s1208-sq` was rebuilt at 01:41 by another round, with the stock devUrl `localhost:1420`. On restart it loaded round SY's Vite on 1420, not this worktree. It was not rebuilt over. The re-check instead ran SV's existing debug build (`/mnt/build/cargo/grove-s1208-sv`, devUrl 1490, used read-only), with this worktree's Vite on 1490. `git diff rebuild/s1208-sx rebuild/s1208-sv -- rebuild/app/src-tauri` is empty, so the Rust side is the same. A page served on 1490 was confirmed through the web process's connections.

### Size

Against e66b70cc:
- `format.ts`: +91 −24;
- `format.test.ts`: +67 −3;
- `test-s1208-sx.mjs`: +36 −4;
- the findings: +8.

Net source for the whole round against 942d6cbe: +212 −17 in 5 non-test files (`format.ts` +131 −11).

### Merge note

SX touches SV's `fileOps.ts` only for imports and copying. When SV merges:
- keep SV's base open/copy and Rename for every file;
- keep SX's media open/copy and the picture's Open in new window;
- keep the shared `isNoteFile` import once.

`format.ts` is SX's alone.

### Cleanup

- The scratch notes were removed from both vaults. The Grove vault matches /tmp/grove-s1208-sx-pristine again (`diff -rq` is empty).
- The app, Obsidian, Vite (1490), vinput and sway were stopped, and ports 1448 and 1490 are closed.
- Round SY's own app and Vite were left alone.

## Review r2 fixes

The second review (REVIEW_SX_r2.md) found two places where the format keys no longer toggled off, plus a nit. All three are fixed. Each new test fails on fd902a86's `format.ts` and passes now.

### 1. The key again takes a format off through the spans nested inside it

- **Cause.** `spanMarks` looked for the span starting at the part, or one marker before it. With only the link of `***[[Link]]***` selected, the italic starts three characters before the selection, outside the bold around the link, so it wasn't found. A second Ctrl+I gave `****[[Link]]****`. The caret-in-a-word case ("**wo|rd**", Ctrl+I twice) failed the same way.
- **Change.** `spanMarks` now walks up from the innermost node around the part:
  - A node that is exactly the part and isn't a span of this marker (a link, a span of other marks) is passed.
  - A span with another marker (`markPair`: first and last children are marks of the same text) is passed only if the part is exactly its content, with or without its marks. The part then becomes that whole span.
  - The first span of this marker reached that way is the one whose marks come off.
  - Any other node ends the search, so marks of two different spans are still never a pair ("**one** and **two**" as before).

  `spanEdges` now shares `markPair`.
- **Tests.** "review r2 (1)", each with the second press:
  - `**«[[Link]]»**` with Ctrl+I, and `*«[[Link]]»*` with Ctrl+B;
  - the caret in `**wo|rd**`;
  - the link inside strikethrough, both ways.

  On fd902a86 it fails with `'****«[[Link]]»****'`, the review's case.

### 2. In code, math or white space the key again takes off the markers it put there

- **Cause.** r1 required the marks to be parsed. Nothing in fenced or indented code or block math is parsed as emphasis, and the stars of `a** **b` are no emphasis either. So the second press on these edits wrapped again (`let ****a**** = 1;`).
- **Change.** Only for an interior part, where no line's text was wrapped (the `interior` case), `plainMarks` reads the markers by their text. They must be runs of the marker character, the same length on each side, either just around the part or just inside its ends (with none outside). The parser must have taken none of them as a mark. A lone `*` must be an odd run, so `**a**` is not italic, while `***a***` loses one star for Ctrl+I and two for Ctrl+B.

  Prose text never reaches this path: a selection with any line text still goes through the parse alone. The protected-only and structural selections from r1 are still refused by `interior`, before any marker check.
- **Tests.** "review r2 (2)":
  - two presses for `**`, `*`, `` ` `` and `%%` in fenced code, indented code, block math and the whitespace selection `a« »b`;
  - in code, Ctrl+B then Ctrl+I, each taken off again by its own key;
  - two non-pairs: a space selected between `**a**` and `**b**` (their parsed marks stay, and the space is wrapped), and an unequal `**a*` in code.

  On fd902a86 it fails with `'```\nlet ****«a»**** = 1;\n```'`.

### Nit: one tree for the command

`lineMarkup(state, line, tree = syntaxTree(state))` now takes a tree. `textStart`, which `wrapParts` and `interior` call, passes the ensured tree, so the selection path reads only that parse. Other callers (Home, `lineBoundary.ts`) keep the default.

### Results

All runs went through `gheavy`:
- tsc: 0 errors.
- format.test: 28 of 28. On fd902a86's `format.ts` (swapped in and restored), both r2 tests fail as above and the rest pass.
- Full vitest: 2320 of 2320.
- test-s1208-sx: 31 of 31. test-s1208-sw: 26 of 26.
- Screenshots under `rebuild/round*-shots` were restored.

### Real-app re-check

Private headless sway, real keys through vinput, the file read from disk after each autosave.
- `Start **[[Typography]]** end`: the caret moved to the link with Right and the link selected with Shift+Right ([8, 22]).
  - Ctrl+I: `***[[Typography]]***`, with the selection still on the link.
  - Ctrl+I again: `**[[Typography]]**`, at [8, 22].
- `let a = 1;` in a fenced js block, `a` selected with Shift+Right:
  - Ctrl+B: `let **a** = 1;`
  - Ctrl+I: `let ***a*** = 1;`
  - Ctrl+I: `let **a** = 1;`
  - Ctrl+B: `let a = 1;`, with the selection back on `a`.
- `word *bold* x`, caret inside `bold`: Ctrl+B gives `word ***bold*** x`, and Ctrl+B again gives `word *bold* x`, with the caret back at 60.

Port 1490 was in use by another round's Vite this time. The app was round ST's existing debug build (`/mnt/build/cargo/grove-s1208-st`, devUrl 1480), used read-only with this worktree's Vite on 1480. It was built Dec 13 18:14, after the last `src-tauri` change (Dec 13 04:12), and `git diff rebuild/s1208-sx rebuild/s1208-st -- rebuild/app/src-tauri` is empty. The page was confirmed loading from 1480.

### Size

Against fd902a86: `format.ts` +67 −21, `format.test.ts` +37. Net source for the whole round against 942d6cbe: +260 −19 in 5 non-test files.

### Cleanup

The scratch note was removed, and the vault matches /tmp/grove-s1208-sx-pristine (`diff -rq` is empty). The app, Vite (1480), vinput and sway were stopped and the port is closed. Other rounds' servers were left alone.

## Review r3 fixes

REVIEW_SX_r3.md found two more places where the second press did not take the format off. Both are fixed.

### 1. A star of the note's own beside the word, in code and math

- **Cause.** Ctrl+B on the `rate` of `x*rate` in code gives `x***rate**`. The star runs are unequal, so the text alone does not tell which stars the key wrote, and the second press wrapped again.
- **Change.** `wrappedField` (format.ts, installed in editor.ts through `wrappedMarks`) remembers the marker pairs the format keys write, mapped through later changes. `writtenMarks` looks there first, so exactly those characters come off.
  - A pair is forgotten when a marker is touched, or when its text is edited other than by a format key.
  - Undo and redo restore what was known. The last 100 pairs are kept.
- **Limit.** The memory belongs to the open editor state. After a note is closed and opened again, an unequal run in code is ambiguous once more, and the key wraps. Equal runs are still read from the text.

### 2. Inline code and inline math

- **Cause.** These are part of an ordinary line, so the search by text (`plainMarks`) was never tried.
- **Change.** `inLiteral` allows it for a part between the delimiters of `InlineCode` or `InlineMath`. The delimiters are parsed marks, so they are never taken. Ordinary prose still needs a parsed pair or a remembered one.

### Tests and results

All through `gheavy`:
- "review r3 (1)": fenced code, indented code and block math, with selection and caret; bold and italic together; the unequal run of r2 with its second press; undo and redo; edited text.
- "review r3 (2)": single and double backticks, `$` and `\(`, with selection and caret, for `**`, `*` and `%%`; also with nothing remembered; prose guards.
- Both fail on 9f303d5d's `format.ts` (swapped in with an empty `wrappedMarks` export so the file loads, then restored).
- tsc 0 errors, format.test 30 of 30, full vitest 2322 of 2322, test-s1208-sx 31 of 31, test-s1208-sw 26 of 26.

### Real-app re-check

Private headless sway, real keys, the file read from disk after each autosave. ST's debug build was used read-only, with this worktree's Vite on 1480.
- `let n = x*rate;` in a js fence, `rate` selected: Ctrl+B `x***rate**`, again `x*rate`, again `x***rate**`, Ctrl+Z, Ctrl+Y, Ctrl+B `x*rate`.
- `` `rate` `` and `$rate$`: two presses with the word selected and with the caret in it. Each gave the original back.
- The file ended byte-equal to where it started. The scratch note was removed, the vault matches pristine, and the app, Vite and sway were stopped.

## Review r4 fixes

REVIEW_SX_r4.md found three problems. All are fixed.

### 1. Multiplication and power signs around a factor, in code and math

- **Cause.** Reading equal runs from the text (`plainMarks`) took the two `*` of `x*rate*y` for italic markers, so the first Ctrl+I deleted both.
- **Change.** Runs with an operand against their outer side (`besideOperand`: a letter, digit, bracket or closing quote before, or a letter, digit, opening bracket or backslash after) are not read from the text. They come off only if a format key is remembered to have written them (`wrappedField`, r3). Standalone pairs (`*rate*`, `"**a**"`) still come off from the text alone.
- **Limit.** As in r3, the memory belongs to the open editor. Markers a key wrote between operands are not recognised after the note is closed and opened again: the key wraps, and never deletes.

### 2. A span over a soft line break

- **Cause.** `toggleWrap` split the selection by line before looking for a span, so `**first\nsecond**` was wrapped again line by line.
- **Change.** One parsed span covering the whole selection is looked for first, and comes off whole. Separate spans and separate list items still go line by line. When a larger selection is wrapped, `marksWithin` also removes the marks of a span that crosses the break, so they do not nest.
- Pressing again writes one pair per line, as for any selection of several lines.

### 3. Backspace under a table

- **Cause.** `backspaceUnderTable` took any `\|` at the row's end for an escaped pipe. After an even number of backslashes that pipe closes the row, so the caret went past the last cell.
- **Change.** It uses the table's own `splitRow` offsets, limited to the header's column count, so a row with extra cells puts the caret in the last cell drawn. `tables.ts` is only imported from, not changed.

### Tests and results

All through `gheavy`:
- format.test "review r4 (1)": five inline and block literal contexts, with selection and caret, asserting the text after each of three presses; standalone pairs; quoted strings.
- format.test "review r4 (2)": soft break in a paragraph, a quote and a list item; inner and marker-inclusive selections; nested; a larger selection; separate spans and items.
- test-s1208-sx: four tables (one, two and three backslashes, and an extra cell), each with Backspace then typing, checking the visible cell and the paragraph (8 new checks).
- With 61833877's `format.ts` and `blocks.ts` swapped in, both new unit tests fail. The browser test stops at the two-backslash table; it exits at its first failure, so the extra-cell case was not reached on the old code. The files were then restored.
- tsc 0 errors, full vitest 2324 of 2324, test-s1208-sx 39 of 39, test-s1208-sw 26 of 26.

### Real-app re-check

Private headless sway, real mouse and keys, the file read from disk after each autosave. ST's debug build was used read-only, with this worktree's Vite on 1480.
- `x*rate*y` in a js fence, in inline code and in inline math, the word double-clicked: Ctrl+I `x**rate**y`, again `x*rate*y`, again `x**rate**y`.
- `**first line` / `second line**` selected with Shift+Down and Shift+End: Ctrl+B takes the pair off; again gives one pair on each line.
- Backspace under a row ending `path\\|`, then 5: `path\\5|`. Under a row ending `path\|`: `path\|5`. The paragraph below did not change.
- The scratch note was removed, the vault matches pristine, and the app, Vite and sway were stopped.

## Review r5 fixes

REVIEW_SX_r5.md found two remaining edge cases of the r4 items. Both are fixed, in `format.ts` only.

### 1. Operators with spaces around them, in code and math

- **Cause.** r4 looked only at the character touching each run, so the spaces of `x * rate * y` and `x *rate* y` hid the operands, and the key deleted both signs.
- **Change.** `betweenOperands` (replaces `besideOperand`) also looks at the nearest text past white space and line breaks, inside the same code or math (`literalAt`: between its fences, backticks or dollars).
  - A value on both sides means the signs may be operators, and they stay unless the key is remembered to have written them.
  - With white space just inside the signs (`x * rate *`), a value on one side is enough, as emphasis is not written so.
  - Text that is not clearly an operator, a separator, a bracket or a string's own quote counts as a value, so in doubt nothing is deleted.
- **Kept.** Standalone and quoted pairs, and a pair with a value on one side only (`let **a** = 1`, required by the r2 tests), still come off from the text.
- **Limit.** `word **bold** word` in code looks the same as `x **rate** y`. After the note is closed and opened again, the key wraps such a pair instead of taking it off.

### 2. A larger selection that stops at a hidden mark of a span over a soft break

- **Cause.** `spanEdges` took a line's part out over a hidden mark only if the span's other end was on that same line. The closing stars of `x **first\nsecond**` stayed outside the selection, so the span's marks were kept and more were added.
- **Change.** `spanEdges` is given the whole selection, and counts a span that begins or ends anywhere in it. A span that goes on past the selection is still left alone.
- **Also found.** With an italic nested in the bold (`x ***first\nsecond***`), the second press wrapped the first line again: the parser pairs one star of a written `**` with the italic's, so the line's edge fell inside the written marker. `writtenMarks` now accepts an edge anywhere within a marker it remembers.

### Tests and results

All through `gheavy`:
- format.test "review r5 (1)": inline code, inline math, a fence, a quoted fence, indented code and block math. Selections with the signs, spaced and tight, the word alone, and the caret in it. `*`, `**` and `***` signs. The text is asserted after three presses. Also standalone, quoted and one-sided pairs, and values on the neighbouring lines.
- format.test "review r5 (2)": hidden closer and hidden opener, in a paragraph, a quote and a list item, over two and three lines, and with a nested italic, two presses each; a span that goes on past the selection.
- Both fail on b1466abe's `format.ts` (swapped in, then restored).
- tsc 0 errors, format.test 34 of 34, full vitest 2326 of 2326, test-s1208-sx 39 of 39, test-s1208-sw 26 of 26.

### Real-app re-check

Private headless sway, real mouse and keys, the file read from disk after each autosave. ST's debug build was used read-only, with this worktree's Vite on 1480.
- `let n = x * rate * y;` in a js fence, `* rate *` selected with Shift+Right: Ctrl+I `x ** rate ** y`, again `x * rate * y`.
- `x *rato* y` in inline code, the word double-clicked: Ctrl+I `x **rato** y`, again `x *rato* y`.
- `x **first` / `second**` selected up to the closing stars: Ctrl+B `**x first**` / `**second**`, again no stars. In this build Shift+End took the stars in, so Shift+Left twice moved the end back before them.
- `**third` / `fourth** y` selected from after the opening stars: Ctrl+B `**third**` / `**fourth y**`, again no stars.
- The scratch note was removed, the vault matches pristine, and the app, Vite and sway were stopped.

## Review r6 fixes

REVIEW_SX_r6.md found one remaining case of the operator problem. It is fixed, in `format.ts` only.

### A comment beside an operand

- **Cause.** `betweenOperands` read the `/` of `/* units */` as "no value here". So `x *rate* /* units */ y` had a value on one side only, and both signs came off.
- **Change.** A comment boundary (`/*`, `*/`, `//`) counts as a value, as the operand may be past it. So do `#`, `%`, `--` and `<!--`, which start comments in other languages. On the left this holds for the whole line before the signs, so a comment ending in punctuation (`x // units:` and then `*rate* y`) is covered.
- **A comment's own stars.** Ctrl+I on the word of `/*rate*/` deleted the comment's stars. A slash touching either run now keeps them.
- **Same cause, found while fixing.** Other text was wrongly read as "no value": `x?`, `p^`, `pi<double>`, `<number>y`, `::y`, a prime (`f'`), an apostrophe inside another string, and math's `x\,`. These now count as values. Quotes are read in order along the line (`openQuote`) instead of being counted.
- **Kept.** Standalone and quoted pairs, and pairs with a value on one side only, still come off from the text.
- **Limit.** As in r5: a pair that could be operators is taken off only while the editor remembers writing it. After the note is closed and opened again, the key wraps it, also beside a comment.

### Tests and results

All through `gheavy`:
- format.test "review r6": inline code, a js fence, indented code and block math, with `*` and `**`. A comment on the right, the left and both sides, and the other cases above. The word, the caret in it, and both selections with the signs. The text is asserted after three presses. Also comments' own stars, comments on neighbouring lines, and standalone, quoted and one-sided controls.
- It fails on 0e3baba4's `format.ts` (swapped in, then restored).
- tsc 0 errors, format.test 35 of 35, full vitest 2327 of 2327, test-s1208-sx 39 of 39, test-s1208-sw 26 of 26.

### Real-app re-check

Private headless sway, real mouse and keys, the file read from disk after each autosave. ST's debug build was used read-only, with this worktree's Vite on 1480. The word was double-clicked, then the key pressed twice.
- In a js fence: `x *rate* /* units */ y` and `x /* units */ *ratu* y` with Ctrl+I, `x **ratp** /* units */ y` with Ctrl+B.
- In inline code: `x *rato* /* units */ y` with Ctrl+I.
- Each first press added a pair and each second press took it off. The file ended byte-equal to where it started.
- The scratch note was removed, the vault matches pristine, and the app, Vite and sway were stopped.

## Review r7 fixes

REVIEW_SX_r7.md found two more ways to delete characters of the note's own in code. Both are fixed, in `format.ts` only.

### 1. A comment on the left, a regex on the right

- **Cause.** A comment counted as a value, but a value was still needed on the other side, and the `/` of `/foo/` was read as "no value".
- **Change.** A comment right beside the runs (`*/` or `-->` before, `/*`, `//` or `<!--` after) is now enough on its own.
- **Same cause.** `x *rate* /foo/` lost its signs without any comment. The list of characters that cannot be next to a value is cut to those that cannot be in any language I know of: `/`, `<`, `^` and `||` are off the right side, and `/`, `~`, `?`, `^`, `||` and a plain `>` are off the left.
- **Limit.** `let **a** / 2`, `let **a** < 2` and `let **a** /* note */` are now ambiguous too. As in r5 and r6, the key takes such a pair off while the editor remembers writing it, and wraps it after the note is closed and opened again.

### 2. White space between a comment's stars

- **Cause.** `plainMarks` skipped the operand check when only white space was selected, so the space of `/* */` took the comment's stars.
- **Change.** In code and math the check now runs on white space too (`literalAt` is null outside them). Prose keeps the r2 behaviour: `a**« »**b` still toggles.
- **Same cause.** The space of `x* *y` in code lost both stars; they stay now. With the caret in the empty comment `/****/`, Ctrl+B took the four stars for an empty pair; now a pair goes in, and the next press takes it out. An empty pair touching a slash in code is therefore not removed by the key.

### Tests and results

All through `gheavy`:
- format.test "review r7": inline code, a js fence, indented code and block math, with `*` and `**`. A regex after the signs, with and without a comment; a comment with an assignment after the signs. The word, the caret in it, and both selections with the signs. White space in `/* */` and `/** **/` and between operators. The text is asserted after three presses. Also the empty comment, and white space alone and in prose as controls.
- It fails on a418ce0f's `format.ts` (swapped in, then restored).
- tsc 0 errors, format.test 36 of 36, full vitest 2328 of 2328, test-s1208-sx 39 of 39, test-s1208-sw 26 of 26.

### Real-app re-check

Private headless sway, real mouse and keys, the file read from disk after each autosave. ST's debug build was used read-only, with this worktree's Vite on 1480. Two presses each.
- In a js fence, the word double-clicked: `x /* units */ *rate* /foo/.test(s)` with Ctrl+I, `x /* units */ **ratp** /foo/.test(s)` with Ctrl+B. In inline code: `x /* units */ *rato* /foo/` with Ctrl+I.
- In the fence, the space selected by a click and Shift+Right: `/* */` with Ctrl+I, `/** **/` with Ctrl+B.
- Each first press added a pair and each second press took it off. The file ended byte-equal to where it started.
- The scratch note was removed, the vault matches pristine, and the app, Vite and sway were stopped.

## Review r8 fixes

REVIEW_SX_r8.md found two problems. Both are fixed, in `format.ts` only.

### 1. A negation after the signs

- **Cause.** `betweenOperands` read a `!` followed by another `!` or by white space as "no value", so `x *rate* !!enabled` lost both signs.
- **Change.** On the right, `!` counts as a value unless it starts `!=`.
- **Same cause, found while fixing.** `.pi` (a name after a dot) and `&&y` after the signs now count as values too. In `t = *p* y`, `f(*p* 2)` and `a + *p* b` the first star may be a pointer's, so a value after the signs is enough when an expression goes on before them (`pointer`).
- **Limit.** As in r5 to r7, a pair in such a place (`= **a** word`, `**a** && b` after a value) comes off while the editor remembers writing it. After the note is closed and opened again, the key wraps it.

### 2. An empty pair beside a slash

- **Cause.** The r7 guard for `/****/` took a pair the key had just written beside a slash for a comment's stars. Empty pairs were not remembered, so the second press added another pair.
- **Change.** An empty pair is remembered like any other (`wrote`), and `writtenMarks` is asked first. The guard for a comment's own stars stays for pairs that are not remembered, and only for star markers.
- An empty italic pair (`*|*`) is now taken out by the second press as well. Before, its two stars read as one bold marker and the key added more.
- **Limit.** Once something is typed in the pair, it is no longer remembered (r3).

### Tests and results

All through `gheavy`:
- format.test "review r8 (1)": inline code, a js fence, indented code and block math, with `*` and `**`. `!!enabled`, `! enabled`, `!enabled`, `.pi`, `&&y` and the pointer cases. The word, the caret in it, and both selections with the signs. The text is asserted after three presses. Controls: `!=`, and pairs with a value on one side only.
- format.test "review r8 (2)": inline code, a js fence and prose, with `**`, `*`, `%%` and `~~`. The caret after a slash, before one, between the two of `//`, and away from any; undo and redo; bold and italic together in either order. Unremembered: `/****/` keeps its stars, and `~~` comes out.
- Both fail on 5641b7e2's `format.ts` (swapped in, then restored).
- tsc 0 errors, format.test 38 of 38, full vitest 2330 of 2330, test-s1208-sx 39 of 39, test-s1208-sw 26 of 26.

### Real-app re-check

Private headless sway, real mouse and keys, the file read from disk after each autosave. ST's debug build was used read-only, with this worktree's Vite on 1480. Two presses each.
- In a js fence, the word double-clicked: `x *rate* !!enabled` with Ctrl+I, `x **ratp** !!enabled` with Ctrl+B. In inline code: `x *rato* !!enabled` with Ctrl+I.
- In the fence, the caret placed by a click: after the slash of `x / y`, and between the slashes of `// note`, with Ctrl+B.
- Each first press added a pair and each second press took it off. The file ended byte-equal to where it started.
- The scratch note was removed, the vault matches pristine, and the app, Vite and sway were stopped.

## Review r9 fixes

REVIEW_SX_r9.md found one remaining case of the operator problem. It is fixed, in `format.ts` only.

### A pointer's star before a signed factor

- **Cause.** The pointer check of r8 listed the characters a factor may start with, and left out signs. So `t = *rate* -1;` and `t = *rate* -scale;` lost both stars.
- **Change.** The check is turned round: whatever counts as a value after the signs protects them, unless it is a binary operator with a space after it (`= *a* + b`, `/ 2`, `&& b`, `< b`). A minus protects them with or without a space, as C allows `* - scale`.
- **Same cause.** `+1`, `--i`, `++i`, `.5` and `::scale` had the same hole, and are covered.
- **Limits.** `t = *p* + y` (a unary plus with a space after it) is still read as a pair. A signed factor after a pair (`= **a** - 1`) is ambiguous, as in r5 to r8: the key takes the pair off while the editor remembers writing it, and wraps it after the note is closed and opened again.

### Tests and results

All through `gheavy`:
- format.test "review r9": inline code, a C fence, indented code and block math, with `*` and `**`. Fourteen factors, signed and not, after `t =`, after a comma and after `a +`. The word, the caret in it, and both selections with the signs. The text is asserted after three presses. Controls: pairs with a value on one side only, and pairs before a binary operator.
- It fails on 3ee1da58's `format.ts` (swapped in, then restored).
- tsc 0 errors, format.test 39 of 39, full vitest 2331 of 2331, test-s1208-sx 39 of 39, test-s1208-sw 26 of 26.

### Real-app re-check

Private headless sway, real mouse and keys, the file read from disk after each autosave. ST's debug build was used read-only, with this worktree's Vite on 1480. The word was double-clicked, then the key pressed twice.
- In a C fence: `t = *rate* -1;` and `t = *ratu* -scale;` with Ctrl+I, `t = **ratp** -scale;` with Ctrl+B. In inline code: `t = *rato* -1` with Ctrl+I.
- Each first press added a pair and each second press took it off. The file ended byte-equal to where it started.
- The scratch note was removed, the vault matches pristine, and the app, Vite and sway were stopped.

## Review r10 fixes: in code and math, only remembered markers come off

This replaces the operator-guessing of r4 to r9, and the "Limit" paragraphs of those sections. Chris chose the rule after r9; REVIEW_SX_r10.md had found two more expressions the guessing got wrong (`t = *rate* ++ i;` and `t = *rate* + scale;`).

### The rule

- In inline code, fenced and indented code, and inline and block math, a format key takes off **only the markers it is remembered to have written** in the open editor (`wrappedField`). Anything else there is the note's own text, and the key adds a pair around the selection. Pressing it again takes that pair off, so the text is exactly as before.
- In prose nothing changes: parsed pairs come off, and so do pairs around selected white space.
- Parsed delimiters are not code's own text. Toggle code on the whole content of an inline code span, or toggle inline math on that of inline math, still takes the backticks or dollars off. Bold around a code span still comes off.
- **Cost.** After a note is closed and opened again, or once text between the markers is edited, a pair in code or math is no longer remembered. The key then adds another pair, even to a plain `**word**`.

### Code

- `betweenOperands`, `literalAt`, `openQuote`, `plainMarks` and `inLiteral` are gone from `format.ts`. `spaceMarks` keeps the part of `plainMarks` that prose needs, for white space only. `inCode` tells code and math from prose; where the note is not parsed yet it says code, so nothing is deleted.
- **Highlight.** "Toggle highlight" paired any two `==` on a line, so with the caret between them in `a == b; c == d` it deleted both comparisons. It now follows the same rule: its own `==` are remembered, others in code and math are ignored. An `==` inside inline code no longer pairs with a highlight beside it in prose.
- **Not changed.** "Clear formatting" still strips markers from whatever is selected, in code too. It is an explicit removal and not a toggle, but it can take operators in selected code.

### Tests and results

All through `gheavy`:
- The guessing tests of r4 (1), r5 (1), r6, r7, r8 (1) and r9 are replaced by "review r10 (1)". It runs a selection of their expressions, the two of r10 and plain pairs, in six kinds of code and math, with `*`, `**`, `~~` and `%%`. Five selections each: the word, the caret in it, the signs with it, spaces inside, and only white space. Three presses, and undo and redo.
- "review r10 (2)": highlights in code, math and prose, plain and coloured. "review r10 (3)": prose, list, quote, table cell, and markers around code and math.
- r2 (2), r3 (2) and r8 (2) now expect unremembered markers in code to stay.
- On d575e4a1's `format.ts` (swapped in, then restored) r8 (2), r10 (1) and r10 (2) fail. r10 (3) passes on both, as prose did not change.
- tsc 0 errors, format.test 36 of 36, full vitest 2328 of 2328 (fewer tests than r9, as six became three), test-s1208-sx 39 of 39, test-s1208-sw 26 of 26.

### Real-app re-check

Private headless sway, real mouse and keys, the file read from disk after each autosave. ST's debug build was used read-only, with this worktree's Vite on 1480. The note was freshly opened, the word double-clicked, then the key pressed twice.
- In a C fence: `t = *rate* ++ i;` and `t = *ratu* + scale;` with Ctrl+I, `t = **ratp** word;` with Ctrl+B. In inline code: a plain `*rato*` with Ctrl+I. Each first press added a pair and each second press took it off.
- In prose: `*ratz*` with Ctrl+I came off, and the second press put it back.
- The file ended byte-equal to where it started. Highlight was checked in unit tests only.
- The scratch note was removed, the vault matches pristine, and the app, Vite and sway were stopped.

## Review r11 fixes

REVIEW_SX_r11.md found the star-operator problem resolved, one case left in highlight, and a weak assertion. Both are fixed.

### 1. A colour emoji of the text's own, highlighted in code or math

- **Cause.** A remembered highlight kept its `==` pair but not whether the command had given it a colour. The colour was read from the text, so `"🔴stop"` highlighted plain and then again became `"stop"`, and recolouring replaced the note's own 🔴.
- **Change.** The remembered entry has the `color` the command inserted (null for a plain one). Only that emoji is taken off or replaced. Recolouring a remembered highlight writes a new entry with the new colour. Undo and redo bring back the entry with its colour.
- A highlight that is not remembered is only recognised in prose, where the emoji is read from the text as before. A remembered one in prose is now exact too.

### 2. The highlight history test (nit)

- The redo result was dropped. The test now checks the whole document after redo, and presses again to check the exact removal. It also covers undo and redo of a recolour.

### Tests and results

All through `gheavy`:
- format.test "review r10 (2)", in its six kinds of code and math, has two more lines that start with a colour emoji (🔴 and 🔵). Every line: plain three times; red, blue, blue; removal after redo, plain and red; removal after undoing and after redoing a recolour.
- It fails on 29503363's `format.ts` (swapped in, then restored).
- tsc 0 errors, format.test 36 of 36, test-s1208-sx 39 of 39, test-s1208-sw 26 of 26.
- Full vitest: the first run had 2 failures of 2328, then two full runs passed 2328 of 2328, and the two files passed alone three times.
  - `shell/unlinked.test.ts` "is quick on a long note": 312 ms against a limit of 300, the known timing flake.
  - `editor/config.test.ts` "Enter with several carets keeps a nonbreaking space at every one of them": not seen failing in this round before. In its case with a 2000-line note, one caret got no quote mark. It tests Enter, not the format keys, and a parse time limit under load is the likely cause, but that is not proven.

### Real-app re-check

Private headless sway, real mouse and keys, the file read from disk after each autosave. ST's debug build was used read-only, with this worktree's Vite on 1480. The commands were run from the command palette.
- `status = "🔴stop";` in a js fence, `🔴stop` selected: Toggle highlight gave `"==🔴stop=="`, again `"🔴stop"`.
- Then plain, Toggle blue highlight `"==🔵🔴stop=="`, Ctrl+Z `"==🔴stop=="`, Ctrl+Y `"==🔵🔴stop=="`, and Toggle blue highlight again `"🔴stop"`.
- The file ended byte-equal to where it started. The scratch note was removed, the vault matches pristine, and the app, Vite and sway were stopped.

## Review r12 fix

REVIEW_SX_r12.md found the code right and one assertion missing: a plain highlight recoloured, then removed. The case was handled but not tested. No source change.

- format.test "review r10 (2)" now also runs plain, blue, blue on every line in its six kinds of code and math: `==…==`, `==🔵…==`, then exactly the start.
- Checked with a mutation: with `format.ts` changed so that a first colour given to a remembered plain highlight replaces the text's own emoji, the new line fails (1 of 36). `format.ts` was then restored and matches 132109e6.
- All through `gheavy`: tsc 0 errors, full vitest 2328 of 2328, test-s1208-sx 39 of 39, test-s1208-sw 26 of 26.
- The real app was not run again, since only a test changed.

## Merge of main 36f4cb21

Review r13 passed at 3d884741. Local main (SU, SN, SV, TA, SF, SZ, SY, TB, TC) was merged into this branch.

- **package.json**: main's test list with `test-s1208-sx.mjs` after `test-s1208-sw.mjs`. Checked by script: every test file from both sides is there.
- **editor.ts, fileOps.ts**: only imports conflicted; both sides' are kept.
- **menus.ts**: the explorer's file menu has SV's base items and SX's picture, audio, video and PDF items. A base, a drawing, audio, video and a PDF open without "Open in new window".
- **blocks.ts** merged by itself: SX's Backspace under a table beside TC's find focus.
- **test-s1208-sv.mjs**: one check changed. It expected an image's menu to have no "Make a copy", which SX adds. It now expects Open in new tab, Open in new window, Make a copy, Rename and Delete.
- **Checks on the merged tree**, all through `gheavy`: tsc 0 errors, full vitest 2390 of 2390, audit:offline passed, and the browser tests SX 39, SW 27, TC 63, SV 30, SY 557, SU 200 and SN 61, all passing. SV's first run had 29 of 30 (the check above); it was rerun after the change. The real app was not run again.
