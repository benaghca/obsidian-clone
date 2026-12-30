# S1208 TN findings: smoother tables and callouts, plus a real-app day on 2124a550

- **App:** the real Tauri debug build from this branch (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tn`, `cargo build --offline --features custom-protocol`, embedding `rebuild/app/dist`), run inside a private headless sway (1600x1000, socket under `/tmp/grove-s1208-tn-run`, scratch `HOME` under `/tmp/grove-s1208-tn-home`). All input was real Wayland pointer/keyboard events (`scripts/ra-day/vinput.py`: moves, clicks, right-clicks, double-clicks, drags, real typing).
- **Vaults:** `/tmp/grove-s1208-tn-vault` (baseline repro of TH items on `2124a550`) and `/tmp/grove-s1208-tn-day` (working-day notes: `Welcome.md`, `Tables Lab.md`, `Callouts Lab.md`, `Long Table.md` with 300x6 rows, and `Board.canvas` with text cards containing tables/tall tables/callouts plus a file card pointing to `Tables Lab.md`).
- **Ranks:** crash, data loss, broken daily flow, rough spot. Nothing crashed and no data was lost.

## Fixed: broken daily flows

### 1. Clicking or pressing Tab in a tall or wide table inside a canvas card scrolls the active cell out of view
- **Steps:** Open `Board.canvas` with a 25-row tall table or an 8-column wide table in a 320x220–260 px text card. Double-click the card, click `row0` or `w0a`, and press `Tab` (at default 1x zoom and zoomed out to 0.707x).
- **Was (`2124a550` / `f144abbc`):** On `2124a550`, a tall table jumped to `scrollTop: 659` (hiding `row0`/`val0`). On `f144abbc`, vertical scrolling was fixed but tabbing into an off-screen column of a wide table left `.cm-table-widget` at `scrollLeft: 0` with `w0h` clipped off-screen.
- **Now:** `cellInView` scrolls `.cm-table-widget` and `.canvas-node-content` on both horizontal and vertical axes using border-box transform scale and client bounds (without shifting `.canvas-view` or yanking multi-line cells out from under clicks/`[[` menus in short cards). Verified in both the real Tauri app (`r2-10-wide-card-tab.png`) and headless Chromium (`test-s1208-tn.mjs`, `test-table-links.mjs`, `test-s1208-tj.mjs`, `test-s1208-ta.mjs`).

### 2. Right-clicking the title or text of a drawn callout in Live Preview opens no menu (TH item J)
- **Steps:** In Live Preview, right-click a drawn callout's title, icon, body text, `[[wikilink]]`, `$math$`, nested callout, or collapsed `> [!tip]-` title; or right-click a callout link in Reading view.
- **Was (`2124a550`):** Nothing opened on title/body/math/nested/collapsed callouts, and the caret stayed where it was (`DrawnWidget.ignoreEvent` blocked non-link events from CodeMirror's editor handler). Right-clicking a wikilink inside a drawn callout passed through to `view.posAtCoords`, which resolved to the callout's start instead of the link, omitting `"Open in new tab"` and `"Edit link"`.
- **Now:** `CalloutWidget` handles `contextmenu` on top-level callouts (`editor/callouts.ts`), resolving exact character/math/nested-callout positions via `textPosAt` and `hostPos`. Outside Reading view (and when the click is outside an existing selection), it moves the caret to the clicked position and opens the editor menu with full link (`Open in new tab`, `Edit link`, file items) and formula (`Copy as LaTeX`) items. Preserves `Ctrl+A` / range selections for Copy/Cut, leaves collapsed callouts collapsed on escape/exit, and opens Reading view's menu in Reading mode.

### 3. Selecting across a table (`Ctrl+A`) and right-clicking the table drops the selection and disables Cut/Copy
- **Steps:** In `Tables Lab.md`, press `Ctrl+A` (selecting paragraphs and tables), then right-click a table cell to copy the note.
- **Was (`2124a550`):** `TableWidget`'s `contextmenu` handler called `editAt(view, pos)` without checking if `pos` was inside an existing selection, collapsing the selection to a single point and greying out `Cut` and `Copy`.
- **Now:** When no cell editor is open and `pos` lies inside a non-empty note selection, `TableWidget` preserves the selection and opens the menu without opening a cell editor, so `Cut` and `Copy` stay enabled and act on the whole note (`editor/tables.ts`).

### 4. Right-clicking a table on an unedited canvas card opens no menu
- **Steps:** Open `Board.canvas` and right-click a table cell inside an unedited text card.
- **Was (`2124a550`):** `TableWidget`'s `contextmenu` handler called `e.preventDefault(); e.stopPropagation();` even when `editorHost.contextMenu` was `undefined` (as on canvas cards), swallowing the event so the canvas card context menu never opened.
- **Now:** Both `TableWidget` and `CalloutWidget` check `const menu = view.state.facet(editorHost)?.contextMenu; if (!menu) return;` before preventing default or stopping propagation, so right-clicking a table or callout on an unedited canvas card opens `.canvas-context-menu`.

### 5. Right-clicking a task checkbox inside a drawn callout, embedded note, or editor line toggles a task
- **Steps:** Right-click a checkbox inside a drawn callout (`> - [ ] Unchecked task`), inside an embedded note on a host task line (`- [ ] ![[SubTask]]`), or on a plain task line (`- [ ] Plain host task`).
- **Was (`2124a550` / `f144abbc`):** On `2124a550`, `widgetDom` in `editor/render.ts` toggled on any mouse button. On `f144abbc`, returning before `stopImmediatePropagation()` let `CheckboxWidget`'s original `mousedown` handler toggle the host task line `- [ ] ![[SubTask]]`, right-clicking a plain task toggled it with no menu, and WebKitGTK visually checked `<input type="checkbox">` on right-click.
- **Now:** `widgetDom` calls `e.stopImmediatePropagation()` ahead of the primary-button guard (letting `contextmenu` bubble through), and `CheckboxWidget` ignores non-primary `mousedown`, lets `contextmenu` through `ignoreEvent`, and prevents native `click`/`change` flipping so right-clicking never toggles the document or visual state while left-clicking still toggles the intended task (`editor/render.ts`, `editor/livePreview.ts`). Verified in both the real Tauri app (`r2-08-plain-task-clean.png`, `r2-09-callout-embed-menu.png`) and headless Chromium (`test-s1208-tn.mjs`).

### 6. Unchanged table cells retain stale unresolved-link styling when link targets are created or deleted (Fix r2)
- **Steps:** Open a note with a table containing `[[LinkTarget]]` and `[Target](LinkTarget.md)` when `LinkTarget.md` does not exist; create `LinkTarget.md` externally (and edit/navigate another cell), then delete `LinkTarget.md` externally.
- **Was (`f144abbc`):** `blocks.ts` only bumped `widget.files` on `filesChanged` for blocks containing `![`, so `widget.files` stayed `0` on tables and callouts with ordinary wikilinks or Markdown links. Untouched cells stayed faded after target creation and stayed resolved after target deletion.
- **Now:** `blocks.ts` uses `hasFileRef` (`![`, `[[`, `](`) for `version` and `filesChanged` rescans, and `tables.ts` invalidates link-bearing cells whenever `widget.files` changes while keeping untouched plain cells' DOM nodes intact (`editor/render.ts`, `editor/blocks.ts`, `editor/tables.ts`). Verified in both the real Tauri app (`r2-03`–`r2-05`) and headless Chromium (`test-s1208-tn.mjs`, `blocks.test.ts`).

## Fixed: rough spots

### 7. After `Ctrl+A`, clicking a table cell, pressing Escape and clicking outside, the table stays painted as selected (TH item F)
- **Steps (real Tauri app / WebKitGTK):** Open a note with a table, press `Ctrl+A`, click a table cell (`Alpha`), press `Escape`, and click text outside the table.
- **Was (`2124a550`):** In WebKitGTK, the entire `.cm-table-widget` box and all its cells stayed painted with `--text-selection` while editing the cell and remained stuck painted green even after pressing `Escape` and clicking outside. Cause: `td.replaceChildren()` destroyed the selected text nodes inside `.cm-table-widget` before WebKit's paint pass cleared `RenderObject::selectionState()`, leaving stale `SelectionInside` on `.cm-table-widget` and every modified `<td>`.
- **Now:** Untouched cells are never mutated when opening a cell (from incremental per-cell painting), `window.getSelection()?.removeAllRanges()` clears the native selection before `editAt`, and the single opened `<td>`/`<th>` is swapped with a fresh element when a non-collapsed selection touched the table so its new `RenderTableCell` starts with `SelectionState::None` (`editor/tables.ts`). Verified clean in WebKitGTK screenshots (`19-cell-clean.png`, `20-outside-clean.png`, `day-18-drag-header-clean.png`).

### 8. Tab in a very long table is slow because the whole table repaints (TH item D)
- **Steps:** Open a 300-row, 6-column table (`Long Table.md`), click `r0a`, and press `Tab` repeatedly (both plain navigation and after editing a cell).
- **Was (`2124a550`):** Every active-cell change set `dirty = true`, destroying all 1,800 cells' widgets, re-running `decorate(entireTable)`, and repainting all 1,800 `<td>`s (~54 ms median JS/DOM sync in headless Chromium, ~83 ms including 2 rAFs).
- **Now:** `TableWidget` tracks per-cell `CellPaint` records and widgets (`editor/tables.ts`). When table markdown is unchanged, only the cell being left is repainted via a 1-row mini-table (`| ${cellText} |\n| --- |`), preserving every untouched cell's DOM nodes and widgets. When table markdown changes (e.g. re-pad after typing or appending a row), only cells whose trimmed text changed (up to 16) use single-cell repaint; bulk changes (initial mount, sort, column delete) still use a single batch `decorate`. Tab median dropped from **54 ms -> 4 ms** (steady-state 3–7 ms) in headless Chromium, and feels instant in the real Tauri app.

### 9. Typing right after a table command joins that command's undo step (TH item E)
- **Steps:** Right-click a cell -> Column -> Add column to the right (or Row -> Add row below, Tab adding a row, `Ctrl+D` clear cell, or palette `Insert table`/`Insert callout`), immediately type text within 500 ms, then press `Ctrl+Z`.
- **Was (`2124a550` / `9873d587`):** On `2124a550`, one `Ctrl+Z` undid both the typed text and the table command because `editTable` and `insertBlock` dispatched without `isolateHistory`. On `9873d587`, isolating `editTable` unconditionally also isolated pure cell-to-cell `Tab` re-padding, making `Insert table` -> `A` -> `Tab` -> `B` require 4 undos instead of 3 (`test-s1208-ss.mjs:75`).
- **Now:** `editTable` annotates transactions with `isolateHistory.of("full")` only when `done.table !== found.table` (all structural/formatting commands and `Tab`/`Enter` adding a row), while `insertBlock`, `moveInSource` edits, missing-cell insertion, and `belowTable` remain isolated (`editor/tables.ts`, `editor/format.ts`). Table commands and block inserts undo separately from immediate typing, and `Insert table` -> `A` -> `Tab` -> `B` undoes cleanly in 3 steps (`B`, `A`, table) and redoes cleanly in 3 steps (empty table, `A`, `B`).

### 10. Deferred `cellInView` on an oversized wide table cell yanks neighboring cells off-screen (Fix r3)
- **Steps:** In a wide table whose column D is wider than `.cm-table-widget`, press `Tab` from column C into column D, then scroll column C into view before `Tab`'s animation-frame scroll handler runs (or `Tab` into an off-screen oversized cell).
- **Was (`9873d587`):** In normal notes, `cellInView` called `cell.scrollIntoView({ inline: "nearest" })`. When `Tab`'s deferred rAF ran after `openInC(3)` scrolled column C into view (`test-table-links.mjs:280`), Chromium shifted `.cm-table-widget` right by 58 px to align oversized column D's left edge, pushing column C (`392..440`) outside `.cm-table-widget` (`wLeft: 440`) so clicking column C missed and typed `[[` into the already-open cell, leaving row 3 column C empty (`""`).
- **Now:** `cellInView` uses the same oversized-cell-safe `scrollAxis` helper for both notes (`.cm-table-widget` + `.view-content`) and canvas cards (`.cm-table-widget` + `.canvas-node-content`), scrolling off-screen oversized cells to their start without yanking already-visible oversized cells or neighboring columns off-screen (`editor/tables.ts`). Verified in both headless Chromium (`test-s1208-tn.mjs`, 5/5 `test-table-links.mjs`) and the real Tauri app (`r3-08-wide-tab-colD.png`).

## Logged, not fixed

### A. Rough spot: leaving a canvas text card via `Escape` or outside click while a table cell is open skips table re-padding
- **Steps:** Double-click a canvas text card with a table, click a cell, type text that makes the cell wider than its column, and press `Escape` (or click the empty canvas).
- **Observed:** Text is saved cleanly to `.canvas` with no data loss, but the edited row stays unpadded (`| Ad [[a  | 10    |` under `| Name | Score |`) because `canvas/cards.ts` closes and destroys the temporary card editor in capture phase (`keydown` Escape / `pointerdown` outside) before `TableWidget`'s `leave()`/`outside` `realign()` runs. Left untouched to avoid changing canvas card Escape/close timing relied on by canvas tests.

## Checked, fine in the real app

- **Tables:** typing in cells, `Tab`/`Shift+Tab`/`Enter`/`Shift+Enter`, `Ctrl+Z`/`Ctrl+Shift+Z`, row/column menus, short-row missing cells, pipeless tables, escaped pipes (`\|`) and inline code (`` `a\|b` ``), wikilink `[[` completion (single list in canvas cards too), footnotes in cells, file-card table edits syncing live back to the note tab.
- **Callouts:** plain, untitled, collapsible (`+`/`-`), nested, tasks, links, inline math, tables inside callouts, hover `</>` button, Reading view.
