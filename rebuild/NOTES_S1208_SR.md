# S1208 SR notes

Round SR: an eighth working day in the real app, built from merged main b07b4f32, plus fixes for what it found. The ranked findings, steps and Obsidian comparisons are in `S1208_SR_FINDINGS.md`. This file covers the changes, how each fix was checked, the tests and the known gaps.

## What changed

| File | Change |
| --- | --- |
| `src/editor/lineBoundary.ts` (new, 207 lines after review r5) | A Live Preview keymap at high precedence. It handles Home, End and ArrowUp/ArrowDown, each with its Shift form. Each key keeps CodeMirror's own move unless that move goes wrong around a drawn embed (fixes 1 and 4). |
| `src/editor/blocks.ts` (+12 −4, review r2) | The check for an arrow stepping into a drawn table, math block or callout is exported as `blockAhead`; `enter` behaves as before. |
| `src/editor/livePreview.ts` (+25, reviews r2 and r5) | `noteEmbedDrawnOn`: whether Live Preview draws a note or base embed in a range, read from its own decorations. `noteEmbedsReplacing`: the spans whose source such a drawing replaces. |
| `src/editor/editor.ts` (+2 −1) | Adds `lineBoundaryKeys` to the Live Preview extensions, next to `tableKeys`. |
| `src/shell/hoverPreview.ts` (+15 −2) | Two changes. The preview-cancelling keydown listener moved from the document to the window, still in the capture phase (fix 2). A pointer move after a scroll, at the same spot, with the same buttons and no Ctrl, starts no preview (fix 3). |
| `src/shell/hoverPreview.test.ts` (+16 −6) | The unit tests' mock window now receives events: it is an `EventTarget`, and a keydown reaches it before the mock document, as in a page. Before, it only counted listeners, so the moved listener never heard Escape there (two tests failed in the first full run). |
| `scripts/test-s1208-sr.mjs` (new, 415 lines after review r5) | The regression test, added to `npm test` after test-s1208-sp. |
| `package.json` (1 line) | Adds the test to `npm test`. |

**Net line change:** +272 −10 in `rebuild/app` at 0d20dc00, net +262; app source +98 −3. After review r1: +398 −10 against b07b4f32, net +388; app source +140 −3. After review r5: +693 −14 against b07b4f32, net +679; app source (without unit tests) +261 −7; the rest is tests. Docs are not counted. There are no new packages, no Rust changes and no format changes: notes, canvases and bases are written exactly as before.

### Fix 1: Home and End around a drawn embed (broken daily flow)

As changed in review r1 (see "Review r1 fixes" below), `lineBoundary(forward, extend)` works per range:

1. It computes CodeMirror's own answer for the range (`nativeBoundary`, the same steps as `moveByLineBoundary` in @codemirror/commands, including its wrap-point retry).
2. It replaces that answer only when the caret's line holds an embed and the answer lands outside `view.lineBlockAt(head)`. End then goes to `line.to`, and Home to the first non-space character, or to `line.from` when the caret is already there.
3. If no range was replaced, the key returns false, so the app's Markdown Home or CodeMirror's command runs unchanged. Home also steps aside whenever Markdown Home applies.

### Fix 4: ArrowUp and ArrowDown over an embed's line (rough spot)

`lineStep(forward, extend)` changes the move only when all of these hold (the final rule, after review r5):

- Live Preview draws a note or base embed on the adjacent line (`noteEmbedDrawnOn`, read from its decorations)
- that line is not folded
- `view.moveVertically` would either land past that line, or land inside the embed's drawing: within the span its drawing replaces, but not at an edge of that span where visible text on the line begins or ends

Any other move CodeMirror makes stands, including a move to the next visual row of a wrapped paragraph beside the embed, and onto visible text on the embed's line. The caret then goes to the adjacent line and lands at the position on the shown source nearest CodeMirror's horizontal goal in pixels, keeping that goal (reviews r3 and r4). Since review r1, a plain arrow on a selection collapses it to its edge (CodeMirror's `rangeEnd`), Shift extends from the anchor as `selectByLine` does, and every range the rule does not change gets CodeMirror's own result. This mirrors `blocks.ts`'s `enter()` for tables, math and callouts, which only covers `blocksField` widgets, not embeds.

### Fix 2: an app shortcut over a link (rough spot)

Ctrl on a still pointer starts a preview, and the next non-modifier keydown is meant to close it. App shortcuts are taken by `commands.handleKeydown` on the window in its capture phase, and it stops their propagation, so the old document-level listener never saw them. The listener is now on the window in its capture phase. `stopPropagation` there does not stop other listeners on the same target.

### Fix 3: paging in Reading view (SP item 8, rough spot)

A capture-phase `scroll` listener sets `scrolled`. A `pointermove` is skipped when all of these hold:

- something scrolled since the last move
- it is at the same client position, with the same buttons
- no Ctrl (or Cmd) is held

That is the move WebKitGTK sends after a scroll for whatever is now under the pointer. A first try skipped every same-spot move. That broke test-canvas-hover and test-canvas-edge-hover, which send repeated same-spot moves with Ctrl held, so the rule was narrowed to the scroll case.

## Before and after

Real app, a private headless sway, real input:

| Flow | b07b4f32 (before) | Fixed (after) |
| --- | --- | --- |
| Insert `![[Sourdough]]`, End, type | Text went to the start of the note's first body line, above the H1 (d06, d08, d09) | Text at the end of the embed's line (r5: `![[Sourdough]]Z`) |
| From `first line`, ArrowDown, type `Q` | `Q` in the line after the embed (`after linQe`) | The caret stops on the embed's line with its source shown (r5). The next ArrowDown goes on: Home, `Q` gave `Qafter line` |
| Pointer resting on a link, Ctrl+O / Ctrl+H | A page preview opened behind the quick switcher / replace bar (d57, d61, d62) | No preview (r6, r7) |
| `Long reference` in Reading view, still pointer, 6× PageDown | Previews on 3 of 6 pages (d30–d33) | No preview on any of 6 (pd1–pd6); a real move onto a link still previews it (r9) |

Headless, `scripts/test-s1208-sr.mjs`: 12 of 12 checks pass on the fixed tree. On b07b4f32's `editor.ts` and `hoverPreview.ts`, 6 fail:

- Home from the end of a mid-note embed line (went to `Y|intro…`)
- End on a last-line embed (typed `X|intro…`)
- Home on a last-line embed
- ArrowDown onto the embed line (went to `af|ter`, source not shown)
- the paging preview (1 popover)
- Ctrl+O on a resting link (1 popover)

The other 6 pass on both trees, because they are guards that the fixes keep ordinary behaviour:

- Shift+End twice
- End on a plain line
- End on a mid-note embed line. In headless Chromium it already worked; the real app (WebKitGTK) failed it.
- a real move previews
- Ctrl alone previews

## Tests

All runs went through `gheavy`, one at a time.

- **`tsc --noEmit`:** passes.
- **`scripts/test-s1208-sr.mjs`:** passes 12/12. On b07b4f32's sources it fails 6, as listed above. The script swapped those files in and put them back.
- **Nearby tests, on the fixed tree:** all pass.
  - test-embed-typing (227 checks)
  - test-editing-feel (16)
  - test-nested-hover (34)
  - test-canvas-hover (34)
  - test-canvas-edge-hover (47)
  - test-property-links (55)
- **Full suite:** every `pretest`/`test`/`posttest` command, run one at a time and going on past failures, as in SP (136 commands).
  - **First run:** 131 passed. It had five failures: test-r27a, test-r27g, test-canvas-notes and test-math (the four known on main), plus `vitest run`. Two `hoverPreview.test.ts` unit tests failed there because the mock window never delivered keys (see the table above).
  - **After the harness change:** `tsc --noEmit` passes, and `vitest run` passes all 2253 tests in 148 files. That is the only command whose code changed since the first run.
  - test-bases-card-links passed in the first run.

## How the real-app checks were done

- **Build and session:** the debug binary at `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sr` (no Rust changes since 3f02350f, so the build took 9 s) loads this worktree's Vite on :1470. `scripts/rw-day/session.sh` runs it inside a private headless sway with its own socket, and `in.sh` sends input to it.
- **Before and after:** the day ran on b07b4f32. After the fixes, the app was restarted so Vite served the changed sources, and each flow was repeated (r1–r11, pd1–pd6 in /tmp/grove-s1208-sr-shots).
- **Vault cleanup:** the scratch note `Inbox/Embed caret test.md` was deleted with "Delete current file" and went to `.trash`. A diff against the pristine vault copy shows only the day's own edits.
- **Shutdown:** the session (sway, vinput, Vite, app) was stopped with `session.sh down`.

## Known gaps

- **Ctrl alone over a still pointer** was not re-checked in the real app. The input helper (`vinput.py`) cannot press a modifier on its own, and any Ctrl combo also sends a key, which closes the preview by design. The headless test covers it, and it passes on both trees.
- **Fix 3 relies on the engine's scroll event coming before its synthetic move.** That holds in WebKitGTK here (pd1–pd6) and in Chromium (the test). If a scroll came after its move, that one preview could still open.
- **Fix 4 acts only where Live Preview draws a note or base embed** on the adjacent line (`noteEmbedDrawnOn`, since review r2), and only when CodeMirror's move would skip that whole line or land inside the embed's drawing (since review r5). Images and media are left alone. A move onto visible text, such as "text before" an embed on the same line, stands.
- **Fix 4 lands in two steps** (since review r3). The embed's source is not laid out until the caret is on its line, so the caret goes there first, then lands at the goal measured on the shown source. Both are selection-only transactions, and only the first enters the selection history.
- **Obsidian:** run offline for review r1 (see below). The lazy-list item and the canvas delete command were not compared there.
- **Logged, not fixed** (steps are in the findings):
  - SP item 7 (table padding after Escape or a click)
  - SP item 6 (base column widths)
  - SP item 5 (`[[` menu with `|` or `#`; SN's area)
  - the `!` shown alone at an embed line's start
  - a dropped link joining an embed's line

## Review r1 fixes

Review r1 (Codex, on 0d20dc00) asked for three should-fixes and noted one nit. All three are done; the nit needed nothing beyond the real-app PageDown evidence, which is in the findings (pd1–pd6).

### 1. Arrows keep CodeMirror's handling for every range the embed rule leaves alone

`lineStep` now follows @codemirror/commands per range:

- **Plain arrow:** a nonempty selection collapses to its edge in the arrow's direction (`rangeEnd`) and never enters the embed rule.
- **Empty caret:** it moves by `view.moveVertically`, falling back to `moveToLineBoundary` at the document's edge. It is changed only when the move would jump over an unfolded embed line, and then lands on that line keeping CodeMirror's goal column.
- **Shift:** the selection is turned to face the move (as `extendSel` does), the head moves by `moveVertically` or the embed stop, and the anchor and goal column are kept.
- **Several cursors:** only ranges that hit the rule change. The key falls through to CodeMirror when none do.

### 2. Home and End only step in for a drawn embed

`lineBoundary` now changes a range only when its line holds an embed and CodeMirror's answer leaves the visible line block (`view.lineBlockAt(head)`). A fold-joined line therefore keeps End past its placeholder. Other ranges get `nativeBoundary`, a copy of `moveByLineBoundary` including its wrap-point retry and indentation step. Home steps aside entirely when the app's Markdown Home applies, using a dry run of `markdownHome` with no dispatch.

### 3. Obsidian comparisons, and the real-app Home check on the embed line

- **How Obsidian was run:** the installed Obsidian 1.15.1 ran in its own network namespace (`unshare -U -n --map-user=$(id -u) --map-group=$(id -g)`, loopback only), so it had no network. Its update check failed with `ERR_INTERNET_DISCONNECTED`.
  - Its config, home, data and cache were under /tmp/grove-s1208-sr-obs, and its window was in the same private sway.
  - Its vault was a fresh copy of the pristine test vault (/tmp/grove-s1208-sr-obsvault).
  - Nothing under `~/.config/obsidian` changed (checked by modification time).
  - Afterwards it was stopped by its own process group.
- **What it showed** (details in `S1208_SR_FINDINGS.md`):
  - **SP item 6:** Obsidian fits base columns to their cells, so the narrow default is a real difference (logged).
  - **SP item 7:** Obsidian keeps a table aligned however a cell is left, so this is a real difference too (logged).
  - **SP item 8:** Obsidian also previews links that scroll under a still pointer (5 of 10 PageDowns). Fix 3 deliberately does better.
  - **SP item 9:** Obsidian's search sort is natural, as Grove's is.
  - **Fixes 1, 2 and 4:** Obsidian behaves as fixed Grove now does: Home and End from an embed line's end, Ctrl+O on a resting link, and ArrowDown onto an embed line at the same column.
- **Real-app Home check on the embed line:** done in Grove, on this tree, in the private sway with real keys, before the gated job swapped any file.
  - Ctrl+Home, End, ArrowDown, ArrowRight ×4, Home, `Y` gave `Y![[Sourdough]]` (h6, h7).
  - Backspace, End, `Z` gave `![[Sourdough]]Z` (h8). Both match Obsidian.
- **Found on the way, logged** (findings items 11 and 12):
  - Ctrl+O pressed within about 300 ms of "New canvas" loses its typing to the new canvas (SK's area).
  - "Delete current file" is not offered for a canvas.

### Tests after review r1

All runs went through gheavy, one at a time.

- **`tsc --noEmit`:** passes.
- **`scripts/test-s1208-sr.mjs`:** passes 18 of 18. The six new checks:
  1. a plain ArrowDown on a selection collapses it to its edge
  2. Shift+ArrowDown extends onto the embed line and then past it
  3. a mixed multi-cursor ArrowDown: a caret above an embed, a selection and a plain caret on ordinary lines; the other ranges must equal the same press without the embed caret
  4. End on a folded heading goes to the end of its visible line
  5. End with an embed caret and a caret at a wrapped line's wrap point; the wrapped one must equal End pressed alone
  6. Markdown Home on a list item holding an embed
- **With 0d20dc00's `lineBoundary.ts` swapped in:** 5 checks fail (collapse, mixed cursors, fold, wrapped line, Markdown Home). Shift+ArrowDown already worked there.
- **With b07b4f32's `editor.ts` and `hoverPreview.ts`:** 9 fail. The script put every swapped file back.
- **Nearby tests:** test-embed-typing (227 checks) and test-editing-feel (16) pass.
- **Not re-run:** the full suite. Only `lineBoundary.ts` and the SR test changed since the last full run, and `vitest` has no tests for this file.

## Review r2 fixes

Review r2 (`FIX_SR_r2.md`, Codex on e07d67f1) found no blocker, two should-fix items and two nits. All are fixed.

### Changes

- **The landing column is the visual column** (should-fix 1).
  - Before: ArrowDown into an embed line landed at `range.head - line.from`. From a wrapped paragraph's last row this counted the earlier rows, so it clamped to the end of `![[Other]]`. Shift+ArrowDown extended too far the same way.
  - Now `embedStep` counts the column from the start of the caret's own visual row (`moveToLineBoundary` with the caret's wrap affinity), with `countColumn` and `findColumn`, so a tab counts as its width.
  - A caret line with right-to-left or mixed-direction text (`bidiSpans`) has no such column, so it is left to CodeMirror.
- **Block entry runs first** (should-fix 2).
  - `blocks.ts`'s check is now an exported `blockAhead(state, head, dir)`, and `enter` uses it unchanged.
  - When any range's arrow would step into a drawn table, math block or callout, `lineStep` returns false before measuring. `blocks.ts` and CodeMirror then handle the key exactly as before SR.
- **The repair follows the editor's rendering, not the text** (should-fix 2).
  - The `EMBED` regex is gone.
  - A new `noteEmbedDrawnOn(view, from, to)` in `livePreview.ts` reads Live Preview's own decorations for a `NoteEmbedWidget` or `BaseWidget`.
  - Home, End and the arrows act only where one is drawn. An image in a table row, or a literal `![[…]]` in code, no longer counts.
- **Cheap checks first** (nit).
  - Home/End: when no range's line has a drawn embed, the key returns false before Markdown Home or any measuring.
  - Arrows: when no range is next to a drawn embed's line, the key returns false before measuring.
- **Line count:** `lineBoundary.ts` is 153 lines; `blocks.ts` and `livePreview.ts` gained 16 and 15 diff lines.

### Tests after review r2

All runs went through gheavy, one at a time.

- **`tsc --noEmit`:** passes.
- **`scripts/test-s1208-sr.mjs`:** passes 20 of 20.
  - Range comparisons now include wrap affinity (assoc) and bidi level (nit). The wrap-point check compares the whole range.
  - New: ArrowDown from two characters into a wrapped paragraph's last row lands two characters into the embed's source (shown), and Shift+ArrowDown extends to the same place.
  - New: with the main caret above a drawn table and another above an embed, ArrowDown gives exactly what it gives with the table caret alone.
- **With e07d67f1's `lineBoundary.ts` swapped in:** the two new checks fail. The wrapped row landed at 280 (the line's end) instead of 272, and the table caret skipped to the line after the table.
- **With b07b4f32's `editor.ts` and `hoverPreview.ts`:** 10 fail.
- **The full split suite:** 138 commands, 4 failed. They are the four known on main: test-r27a, test-r27g, test-canvas-notes and test-math (the same KaTeX-font assertion as at 0d20dc00). Every other command passed, including vitest, test-embed-typing, test-reading-blocks, test-editing-feel, test-table-links and test-s1208-sr. test-bases-card-links passed on the first run.
- The script put every swapped file back, and the screenshots the suite rewrites were restored.

### Real-app check after review r2

Done in the private sway, on this tree, with real keys, in `/tmp/grove-s1208-sr-vault/Inbox/Wrap check.md`.

- ArrowDown from two characters into the wrapped paragraph's last row, then `Q`: `![Q[Sourdough]]` (w3).
- From that line, End then `Z` gave `![[Sourdough]]Z`, and Home then `Y` gave `Y![[Sourdough]]` (t4).
- ArrowDown from column 3 of `above table`, then `Z`: the `Z` went into cell `a` (t1).
- From the end of `above table`, the caret lands on the blank line below the table, both with SR and at b07b4f32. This is a pre-existing `blocks.ts` clamp, logged as findings item 13.
- Every typed letter was undone; the note is unchanged.

## Review r3 fixes

Review r3 (`FIX_SR_r3.md`, Codex on 6fbd9c59) found no blocker, two should-fix items and one nit. All are fixed.

### Changes

- **The arrow lands at CodeMirror's horizontal goal, in pixels** (should-fix 1).
  - Before: the landing counted characters and tab stops from the caret's row start. After a short line, that lost the goal CodeMirror keeps. From nine characters into a long line, past a one-character line, it landed one character into `![[Other]]`. In Grove's proportional body font, a row of wide or narrow letters also landed at a different horizontal place.
  - Now `embedStep` takes the goal CodeMirror's own vertical move uses (`goalColumn`, in pixels from the content's left edge), and `landAt` picks the position on the embed line's shown source nearest that goal. It uses the first visual row for ArrowDown and the last for ArrowUp, and keeps the goal for the next arrow.
  - The source is not laid out until the caret is on its line, and what it shows depends on where the caret is (a wikilink's brackets show only while the caret touches the link, which starts after the `!`). So the caret goes onto the line first, then lands. The landing is measured again until it stays put, at most three times. Measurement reads the drawn text with `coordsAtPos`, which measures the source just shown as it now stands.
  - The provisional step enters the selection history as an ordinary arrow; the landing steps are `addToHistory: false`. One key is one step back.
  - The right-to-left fallback from r2 is gone: a pixel goal needs no column count.
- **Stand aside only where `blocks.ts` acts** (should-fix 2).
  - `lineStep` now returns false for a block only when `blocks.ts`'s `enter` would take the key: a plain arrow, an empty main caret, and `blockAhead` for it.
  - Shift+arrows, a nonempty main selection, and a secondary caret above a block no longer suppress the embed repair. The range above the table moves as CodeMirror moves it, as before SR.
- **Notes** (nit): "Known gaps" no longer says fix 4 recognises embeds by text, and the change table at the top gives the final line counts.
- **Line count:** `lineBoundary.ts` is 190 lines.

### Tests after review r3

All runs went through gheavy, one at a time.

- **`tsc --noEmit`:** passes.
- **`scripts/test-s1208-sr.mjs`:** passes 23 of 23.
  - The landing checks now measure pixels. The caret must be at the position on its row nearest the starting caret's left edge, measured in the page independently of the keymap. This replaces the fixed offsets: from `in|tro` the caret now lands at `![[|Other]]`, 1 px from the goal.
  - New: ArrowDown twice from nine characters into a long line, past a one-character line, lands on the embed's source below the first caret (1 px off), not one character in. Typing lands there, and Shift+ArrowDown twice extends to it.
  - New: ArrowDown from four `W`s lands past the embed's fourth character, below them (1 px off).
  - New: with a range above a drawn table that `blocks.ts` does not enter (Shift+ArrowDown; a secondary caret; a nonempty main selection), the caret above the embed still stops on its line. The table's range matches CodeMirror's move for it alone.
  - The r2 table fixture (an empty main caret above the table) still gives exactly the table caret's own entry.
- **With 6fbd9c59's `lineBoundary.ts` swapped in:** 5 checks fail: the three new ones, and the two landing checks now measured in pixels.
- **With b07b4f32's `editor.ts` and `hoverPreview.ts`:** 13 fail. The script put every swapped file back.
- **The full split suite:** 138 commands, 5 failed.
  - Four are the four known on main: test-r27a, test-r27g, test-canvas-notes and test-math (the same KaTeX-font assertion).
  - The fifth was vitest. One timing test, `src/shell/unlinked.test.ts` "is quick on a long note", took 303 ms against its 300 ms limit; SR does not touch that file. vitest rerun alone through gheavy: 2253 of 2253 pass.
  - Every other command passed, including test-embed-typing, test-reading-blocks, test-editing-feel and test-table-links.

### Real-app check after review r3

Done in the private sway, on this tree, with real keys, in `/tmp/grove-s1208-sr-vault/Inbox/Goal check.md`: a long line, `x`, `![[Sourdough]]`, then another line.

- Caret after `a long pl` (g2), ArrowDown twice, `Q`: `![[SourdoQugh]]`, below the starting caret (g3).
- The same start, Shift+ArrowDown twice (g4), `W`: `a long plWugh]]`. The selection ended at the same place.
- Both were undone; the note is unchanged.

## Review r4 fixes

Review r4 (`FIX_SR_r4.md`, Codex on 6ea24698) found no blocker, one should-fix item and two nits. All are fixed.

### Changes

- **Both sides of each position are measured** (should-fix 1).
  - Before: `landAt` measured each offset on side 1 only. At a wrap point that side is the start of the next row, so the end of the first row (the same offset on side −1) was never a candidate. With the goal at the right edge, the caret landed one character early, before the row's last space. The other visual edge at a change of text direction was missed the same way.
  - Now each offset is measured on both sides. Side 1 is tried first, so where both are drawn alike the caret keeps the usual affinity. The caret keeps the side that won as its `assoc`, so it is drawn, and the next key resolves it, on the row that was measured. The settle loop compares the side as well as the offset.
  - Found while adding the check: with the goal at the right edge, CodeMirror's own move from the line above does not jump past a drawn embed. It lands at the end of the drawing (`next.to`), which `embedStep` took as a valid answer, so the repair never ran. The caret then sat at the end of the source's last row. Now, while no range touches the embed's line (so it is drawn in the line's place), any answer is repaired. A position inside the drawing says nothing about where the source will be. When the line already shows its source, only a jump past it is repaired, as before.
- **Scroll only to the final landing** (nit). The provisional step and any retry no longer request scrolling; only the settled landing does.
- **Comments** (nit). The comments and notes no longer say the height map waits for the next frame: `coordsAtPos` measures the source just shown as it now stands.
- **Notes** (nit). The size paragraph at the top now gives the totals after review r4.
- **Line count:** `lineBoundary.ts` is 202 lines.

### Tests after review r4

All runs went through gheavy, one at a time.

- **`tsc --noEmit`:** passes.
- **`scripts/test-s1208-sr.mjs`:** passes 24 of 24.
  - The landing helper measures every offset on both sides. It finds the entry row from the destination line itself (its first visual row), not from the caret. It reports whether the caret, drawn with its own affinity, is on that row (`onRow`), and whether any position on that row is nearer the goal (`nearest`). Every landing check uses both.
  - New: an embed with a 30-word alias that wraps to three rows, and a caret with its goal at the editor's right edge. ArrowDown lands at offset 101, the wrap offset after `alias11 `, on side −1, drawn at the end of the first row. Typing goes in there, and Shift+ArrowDown extends to it.
- **With 6ea24698's `lineBoundary.ts` swapped in:** the new check fails. The caret lands at the line's end (246, the last row), because the move into the drawing was not repaired.
- **With only the landing search put back to one side** (this tree otherwise): the new check fails, and only that one. The caret lands at 100, before the space, on side 1, as the review described.
- **With b07b4f32's `editor.ts` and `hoverPreview.ts`:** 13 fail.
- The script put every swapped file back.
- **The full split suite:** 138 commands, 4 failed. They are the four known on main: test-r27a, test-r27g, test-canvas-notes and test-math. vitest passed this time, along with every editor test (test-embed-typing, test-reading-blocks, test-editing-feel, test-table-links).

### Real-app check after review r4

Done in the private sway, on this tree, with real keys, in `/tmp/grove-s1208-sr-vault/Inbox/Edge check.md`: a paragraph that wraps once, `![[Sourdough|alias0 … alias29]]`, then another line.

- On the paragraph's second row, End then ArrowDown, then `Q`: `alias5 Qalias6`. That is the wrap offset at the end of the source's first row, not before its space (e2).
- The same start with Shift+ArrowDown: the selection ran to the end of the source's first row, `alias5 ` (e3).
- Both were undone; the note is byte-for-byte unchanged.

## Review r5 fixes

Review r5 (`FIX_SR_r5.md`, Codex on 202fd88a) found no blocker, one should-fix item and one nit. Both are fixed.

### Changes

- **CodeMirror's valid moves beside an embed stand again** (should-fix 1).
  - Before: r4 repaired any move while no range touched the embed's line. That discarded CodeMirror's move from a wrapped paragraph's first row to its second row when an embed sat on the next line. The caret jumped into the embed, and Shift+ArrowDown selected the rest of the paragraph. ArrowUp from the last row of a paragraph below an embed did the same. It also treated the whole line as the drawing, so a move onto "text before" an embed could be rerouted.
  - Now `embedStep` repairs only two cases. The first is the skip past the line (the directional check from before r4). The second is a landing inside the embed's drawing. That means within a span the drawing replaces, from the new `noteEmbedsReplacing` in `livePreview.ts` (Live Preview's own replace decorations for note and base embeds). An edge of that span where visible text on the line begins or ends is a place in that text, and stands. Every other move CodeMirror makes stands.
  - The r4 right-edge case is still repaired: CodeMirror lands at the end of a standalone embed's drawing, which is inside its span.
- **Summaries** (nit): fix 4 in the notes (the rule and "Known gaps") and in the findings now give the final rule.
- **Line count:** `lineBoundary.ts` is 207 lines; `livePreview.ts` gained 10 more.

### Tests after review r5

All runs went through gheavy, one at a time. No commit was made while a job had old sources swapped in.

- **`tsc --noEmit`:** passes.
- **`scripts/test-s1208-sr.mjs`:** passes 25 of 25.
  - New guard check, beside an embed no caret is on. Each case is compared with CodeMirror's own `moveVertically` for the caret, measured in the page before the key:
    - ArrowDown from two characters into a wrapped paragraph's first row goes to its second row (83), and Shift+ArrowDown extends to the same place.
    - ArrowUp from two characters into the last row of a wrapped paragraph below an embed goes to the row above (171).
    - ArrowDown from `int|ro line here` onto `text before ![[Other]]` lands in that text (19).
  - The right-edge, short-line, wide-letter, wrapped-row and table checks still pass.
- **With 202fd88a's `lineBoundary.ts` swapped in:** the guard check fails, and only it. ArrowDown jumped into the embed (274) and ArrowUp into the embed above (4). The "text before" case already landed at 19 there, so that part guards the rule but did not fail before.
- **With b07b4f32's `editor.ts` and `hoverPreview.ts`:** fails as before. The script put every swapped file back.
- **The full split suite:** 138 commands, 4 failed. They are the four known on main: test-r27a, test-r27g, test-canvas-notes and test-math. vitest and every editor test passed.

### Real-app check after review r5

Done in the private sway, on this tree, with real keys.

- In `Inbox/Wrap check.md` (a 40-word paragraph, then `![[Sourdough]]`): from two characters into the paragraph's first row, ArrowDown then `Q` gave `woQrd7`, on the paragraph's second row, not in the embed. Shift+ArrowDown from the second row extended to the third row (f2).
- In `Inbox/Edge check.md` the r4 case still holds: End on the paragraph's second row, ArrowDown, `Q` gave `alias5 Qalias6`.
- Every letter was removed again; both notes are unchanged.
