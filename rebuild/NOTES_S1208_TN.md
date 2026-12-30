# S1208 TN notes: smoother tables and callouts, plus a real-app day on 2124a550

Branch `rebuild/s1208-tn`, based on local `main` `2124a550`. Ranked findings with steps and outcomes are in `rebuild/S1208_TN_FINDINGS.md`.

## How the real-app day was run

- Built the real Tauri debug binary from this worktree (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tn`, `npx vite build && cd src-tauri && cargo build --offline --features custom-protocol`) so the binary embeds `rebuild/app/dist` directly without colliding with port 1420.
- Ran inside a private headless sway compositor (`ROUND=tn`, 1600x1000, `WLR_BACKENDS=headless`, `WLR_LIBINPUT_NO_DEVICES=1`, `WLR_RENDERER=pixman`), socket under `/tmp/grove-s1208-tn-run`, scratch `HOME`/XDG dirs under `/tmp/grove-s1208-tn-home`, screenshots under `/tmp/grove-s1208-tn-shots`, and test vaults under `/tmp/grove-s1208-tn-vault` and `/tmp/grove-s1208-tn-day`. Never touched the user's real display or any vault outside `/tmp/grove-s1208-tn-*`. Stopped sway and all processes cleanly via `session.sh down`.
- All interactions used real Wayland pointer and keyboard events via `scripts/ra-day/vinput.py` (`move`, `click`, right-click, `dbl`, `drag`, `type`, `key`).

## What changed

| What | File | Summary |
|---|---|---|
| Drawn callout right-click menu (TH-J) | `rebuild/app/src/editor/callouts.ts` | Added `contextmenu` handling on top-level `CalloutWidget`s using shared `posOf` (`textPosAt`, `hostPos`, inline math `[data-math]`, nested `.cm-callout` line fallback). Preserves covering selections, skips caret movement in Reading view, and returns early when `editorHost.contextMenu` is unset (unedited canvas cards). |
| Task checkbox right-click guard | `rebuild/app/src/editor/render.ts` | Ignored non-primary `mousedown` (`if (e.button !== 0) return`) on rendered task checkboxes so right-clicking a checkbox in a callout opens the menu without toggling the task. |
| Incremental per-cell table repaint (TH-D) | `rebuild/app/src/editor/tables.ts` | Replaced full-table `Painted` rebuilds with per-cell `CellPaint` records and widget ownership. Navigation with unchanged table markdown repaints only the cell being left via `\| ${cellText} \|\n\| --- \|`; small text updates (<=16 stale cells) repaint only changed cells; bulk changes (>16 cells) use one batch `decorate`. |
| Clear stale WebKitGTK table selection paint (TH-F) | `rebuild/app/src/editor/tables.ts` | Clear non-collapsed DOM selection overlapping `.cm-table-widget` before `editAt`/`sync`, and swap the single opened `<td>`/`<th>` element when a selection collapsed into the table so WebKitGTK's new `RenderTableCell` starts with `SelectionState::None` while untouched cells keep their DOM intact. |
| Preserve note selection on table right-click | `rebuild/app/src/editor/tables.ts` | When no cell editor is open and the right-click falls inside an existing non-empty note selection (e.g. `Ctrl+A`), keep the selection and skip opening a cell editor so `Cut` and `Copy` stay enabled on the note. |
| Canvas card right-click & tall-table scroll | `rebuild/app/src/editor/tables.ts` | Return early from `TableWidget` `contextmenu` when `editorHost.contextMenu` is unset (letting unedited canvas cards open `.canvas-context-menu`). Enabled `cellInView` inside canvas cards, scrolling only `.canvas-node-content` (scale-adjusted) so the active cell stays visible without shifting `.canvas-view`. |
| Undo isolation for table commands (TH-E) | `rebuild/app/src/editor/tables.ts`, `rebuild/app/src/editor/format.ts` | Added `annotations: isolateHistory.of("full")` to `editTable`, missing-cell insertion, `moveInSource` edits, `belowTable`, and `insertBlock` so typing right after a table command (or `Insert table`) is always its own undo step. |
| Regression tests | `rebuild/app/src/editor/tables.test.ts`, `rebuild/app/scripts/test-s1208-tn.mjs`, `rebuild/app/package.json` | Added undo-isolation unit test in `tables.test.ts`, added 26-check browser regression suite `scripts/test-s1208-tn.mjs`, and wired it into `package.json`. |

No link-renaming, rename/save, or Rust/TS backlink index files were touched (kept clear of TM). No new crates or npm packages. No Obsidian or Excalidraw code or assets.

## Before / after measurements

- **300-row x 6-column table `Tab` latency (headless Chromium, 6 consecutive Tabs):**
  - Before (`2124a550`): **54 ms median** (`[62, 51, 52, 54, 55, 53]` ms JS/DOM sync; ~83–91 ms including 2 rAFs).
  - After (`rebuild/s1208-tn`): **4 ms median** (`[24, 4, 4, 7, 4, 3]` ms JS/DOM sync; ~33 ms including 2 rAFs = 2 frames of rAF wait). **~13.5x faster** on steady-state Tab, and untouched cells retain their exact DOM nodes.
- **Tall table in canvas card (`Board.canvas`, 25 rows in 220–260 px card, click `row0` -> `Tab`):**
  - Before (`2124a550`): `scrollTop: 659`, `inView: false` (jumped to `row24`).
  - After (`rebuild/s1208-tn`): `scrollTop: 0`, `boardScrollTop: 0`, `boardScrollLeft: 0`, `cellText: "val0"`, `inView: true`.
- **WebKitGTK `Ctrl+A` -> click cell -> Escape -> click outside:**
  - Before (`2124a550`): entire `.cm-table-widget` and all cells remained painted green (`04-cell.png`, `05-esc.png`, `06-outside.png`).
  - After (`rebuild/s1208-tn`): zero stale selection highlight on the table or active cell (`19-cell-clean.png`, `20-outside-clean.png`, `day-18-drag-header-clean.png`).

## Tests run (all through `gheavy`, one at a time)

- **Before-fix proof on `2124a550`** (temporarily reverting the 4 edited source files to `2124a550` with the new tests kept):
  - `CHECK_SOFT=1 node scripts/test-s1208-tn.mjs`: **19 checks failed** (20 after tightening the 300-row Tab median threshold to `< 30 ms`, since `2124a550` measured 54 ms).
  - `npx vitest run src/editor/tables.test.ts`: **1 failed** (`isolates table commands from adjacent typing in undo history`), 24 passed.
- **After-fix on `rebuild/s1208-tn`:**
  - `git diff --check`: clean.
  - `npx tsc --noEmit`: clean.
  - Full `npx vitest run`: **178 files, 3345 tests passed**.
  - `node scripts/test-s1208-tn.mjs`: **26/26 passed**.
  - Affected browser suites: `test-s1208-th.mjs`, `test-s1208-sy.mjs`, `test-s1208-su.mjs`, `test-s1208-tj.mjs`, `test-s1208-ta.mjs`: **all passed**.

## Net line change

Code + test changes from `05964233` (excluding findings and notes docs): 7 files changed, +708 / -61 lines (net +647; production code in `src/editor/` is +245 / -60, net +185).

## Known gaps

- Closing an edited canvas text card directly with `Escape` or an outside `pointerdown` while a table cell is open saves the card's text cleanly but skips re-padding the table (documented in `S1208_TN_FINDINGS.md`, "Logged, not fixed", A).
- WebKitGTK selection-paint clearing (TH-F) is verified visually in the real Tauri app; headless Chromium does not exhibit WebKitGTK's stale `RenderTableCell` paint bug directly, so `test-s1208-tn.mjs` asserts the DOM contract that fixes it (active `<td>` swapped, untouched cells kept intact, DOM selection collapsed).

## Fix r2

Addresses both SHOULD-FIX items and all four NITs from `REVIEW_TN_r1.md` (against `f144abbc`).

### What changed in r2

| Item | File(s) | Summary |
|---|---|---|
| SHOULD-FIX 1: Embedded & plain task right-click guard | `rebuild/app/src/editor/render.ts`, `rebuild/app/src/editor/livePreview.ts` | In `render.ts` `widgetDom`, call `e.stopImmediatePropagation()` before `if (e.button !== 0) return;` so non-primary presses on rendered task checkboxes never fall through to `CheckboxWidget`'s own `mousedown` handler (which called `tickLine` on the host note line, e.g. `- [ ] ![[Other]]`), while still letting the separate `contextmenu` event bubble through. In `livePreview.ts` `CheckboxWidget`, guard `mousedown` with `if (e.button !== 0) return;`, allow `contextmenu` through `ignoreEvent`, and prevent native `click`/`change` toggling so WebKitGTK never visually flips a checkbox green on right-click while the Markdown stays `- [ ]`. |
| SHOULD-FIX 2: Table/callout link-resolution cache invalidation | `rebuild/app/src/editor/render.ts`, `rebuild/app/src/editor/blocks.ts`, `rebuild/app/src/editor/tables.ts` | Added `hasFileRef(text)` (`![`, `[[`, `](`) in `render.ts` and used it in `blocks.ts` (`scan` and `filesChanged` handling) so tables and callouts containing wikilinks or inline Markdown links bump `widget.files` on file creation/deletion/rename. In `tables.ts`, `sync` invalidates cached cells when `syncedFiles !== widget.files`; when only `files` changed (`filesOnly`), only cells matching `hasFileRef(cellText)` (plus any cell left) are repainted, preserving untouched plain cells' DOM nodes. |
| NIT 1: Canvas wide-table horizontal scroll + zoom | `rebuild/app/src/editor/tables.ts` | Updated `cellInView` inside `.canvas-node-content` to scroll both horizontally (`.cm-table-widget` and `.canvas-node-content`) and vertically using border-box transform scale (`offsetWidth`/`offsetHeight`) and client bounds, while avoiding yanking oversized/multi-line cells out from under clicks or `[[` completion menus in short cards (`test-table-links.mjs`). |
| NIT 2, 3, 4: Tighter regression coverage | `rebuild/app/src/editor/blocks.test.ts`, `rebuild/app/scripts/test-s1208-tn.mjs` | Added unit test in `blocks.test.ts` for `filesChanged` version bumping on link-bearing tables and callouts; expanded `test-s1208-tn.mjs` to 36 checks covering embedded & plain task right-click/left-click, external link-target create & delete, reference-style Markdown links and outside footnote-context renumbering in single-cell repaint, wide-table horizontal scroll at 1x and zoomed-out (`0.707x`) canvas scale, exact pasted callout line and inner-callout body bounds, and instant menu opening (checked immediately after `mouseReleased` with zero sleep and asserting zero CSS animation/transition duration). |

### Before-fix proof on `f144abbc` (r2 regressions kept, production files at `f144abbc`)

- `npx vitest run src/editor/blocks.test.ts`: **1 failed** (`filesChanged bumps the file version on tables and callouts with wikilinks or markdown links`: `expected 0 to be greater than 0`), 17 passed.
- `CHECK_SOFT=1 node scripts/test-s1208-tn.mjs`: **8 checks failed** on `f144abbc`, confirming every new regression failed before the fix:
  - Right-clicking embedded task checkbox toggled host `- [ ] ![[TN/SubTask]]` -> `- [x] ![[TN/SubTask]]`.
  - Right-clicking plain task checkbox toggled `- [ ] Plain host task` -> `- [x] Plain host task` and opened no menu.
  - Creating `TN/LinkTarget.md` left untouched `[[TN/LinkTarget]]` and `[Target](TN/LinkTarget.md)` unresolved (`true, true`), and `[Target](TN/LinkTarget.md)` stayed unresolved even after navigating another cell; deleting `TN/LinkTarget.md` left `[[TN/LinkTarget]]` falsely resolved (`false`).
  - Tabbing to `w0h` in the wide canvas card left `widgetScrollLeft: 0, inViewX: false` at both `scaleX: 1` and `scaleX: 0.707`.

### Tests run for Fix r2 (all through `gheavy`, one at a time)

- `git diff --check 2124a550`: clean.
- `npx tsc --noEmit`: clean.
- Full `npx vitest run`: **178 files, 3346 tests passed**.
- `node scripts/test-s1208-tn.mjs`: **36/36 passed** (300-row Tab median 5 ms; callout menu opened in 5 ms with `instant: true`).
- Affected browser suites: `test-table-links.mjs`, `test-s1208-th.mjs`, `test-s1208-sy.mjs`, `test-s1208-su.mjs`, `test-s1208-tj.mjs`, `test-s1208-ta.mjs`, `test-links-embeds-edge-browser.mjs`, `test-reading-blocks.mjs`, `test-canvas-editing.mjs`, `test-canvas-cards.mjs`: **all passed**.
- Note on full `npm test`: ran `vitest run` (3346/3346 passed) and all earlier browser scripts through `test-ribbon.mjs`, then stopped on `test-canvas-navigation.mjs` (`Shift+1 fits the focused canvas`, reproducible on its own; this branch touches none of `canvas/navigation.ts`, `pane.ts`, or `workspace.ts`). All modified tracked fixture screenshots (`rebuild/round23-shots/`, `rebuild/round24-shots/`) were restored cleanly.
- Real Tauri app (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tn`, `npx vite build && cargo build --offline --features custom-protocol`) verified inside private headless sway (`/tmp/grove-s1208-tn-r2-vault`, `/tmp/grove-s1208-tn-run`, `/tmp/grove-s1208-tn-shots`) with real Wayland hover, clicks, right-clicks, and typing via `vinput.py`:
  - Right-clicking embedded task checkbox on `- [ ] ![[SubTask]]` lets `contextmenu` bubble without toggling host or embedded task (standalone `NoteEmbedWidget` has no editor context menu of its own), and inside `Embedded Callout` opens the callout menu without toggling either document; right-clicking plain task checkbox opens menu while staying visually unchecked (catching and fixing a WebKitGTK visual `.checked` flip via `click`/`change` guards on `CheckboxWidget`); left-clicking embedded task toggles only `SubTask.md`.
  - Externally creating and deleting `LinkTarget.md` on disk immediately updates `[[LinkTarget]]` and `[Target](LinkTarget.md)` in `TableLinks.md` (`r2-03` -> `r2-04` -> `r2-05`).
  - `Ctrl+A` -> click cell -> `Escape` -> click outside leaves zero stale WebKitGTK selection highlight (`r2-06-webkit-sel-clean.png`).
  - Double-clicking `WideBoard.canvas` wide table card, clicking `w0a`, tabbing 7x to `w0h`, and typing `Z` scrolls `Col8`/`w0h` horizontally into view without shifting the board and saves valid Obsidian JSON Canvas (`r2-10-wide-card-tab.png`).
  - Private sway, `vinput.py`, and Grove exited cleanly on teardown.

### Net line change (including Fix r2)

- Fix r2 delta from `f144abbc` (code + tests): 6 files changed, +435 / -85 lines (production code in `src/editor/`: +50 / -10, net +40).
- Total TN code + test changes from `05964233` (excluding findings and notes docs): 10 files changed, +1067 / -70 lines (production code in `src/editor/`: +283 / -66, net +217).

## Fix r3

Addresses the BLOCKER regression in `test-s1208-ss.mjs:75`, the SHOULD-FIX investigation in `test-table-links.mjs:280`, and both optional test-only NITs from `REVIEW_TN_r2.md` (starting from `9873d587`).

### What changed in r3

| Item | File(s) | Summary |
|---|---|---|
| BLOCKER: Restore table navigation undo while keeping command isolation | `rebuild/app/src/editor/tables.ts` | In `editTable`, apply `annotations: isolateHistory.of("full")` only when `done.table !== found.table` (structural/formatting table commands — row/column add/delete/move/duplicate, align, sort, clear cell, and `Tab`/`Enter` appending a new row). Pure cell-to-cell navigation (`done.table === found.table`, e.g. `Tab` between existing cells) no longer inserts an isolated whitespace-only re-pad undo step ahead of immediate typing, so `Insert table` -> `A` -> `Tab` -> `B` undoes cleanly in 3 steps (`B`, `A`, table) and redoes cleanly in 3 steps (empty table, `A`, `B`), while `Insert table`, `Insert callout`, and all table commands remain isolated from adjacent typing. No assertions in `test-s1208-ss.mjs` were changed. |
| SHOULD-FIX: Prevent `cellInView` oversized-cell horizontal yank (root cause of intermittent `test-table-links.mjs:280`) | `rebuild/app/src/editor/tables.ts` | Investigation showed no typed text was ever lost on `Escape`: in `test-table-links.mjs`, after `Tab` moved into oversized col D (wider than `.cm-table-widget`), TN's faster incremental `Tab` allowed `openInC(3)` to set `scrollLeft` before `Tab`'s deferred rAF `cellInView` ran. Native `cell.scrollIntoView({ inline: "nearest" })` then scrolled `.cm-table-widget` right by 58 px to align oversized col D's left edge (`498` -> `440`), pushing col C (`392..440`) outside `.cm-table-widget` (`wLeft: 440`) so `click(rightEdge(cell(3, 3)))` missed col C and typed `[[` into the already-open cell, leaving row 3 col C empty (`""`). Unified `cellInView` across notes and canvas cards to use the oversized-cell-safe `scrollAxis` helper (on `.cm-table-widget` horizontally and `.view-content` / `.canvas-node-content` vertically, preserving `y === "center"`): off-screen oversized cells still scroll their start into view, while already-visible oversized cells are never yanked off-screen. |
| Regression tests & r2 NITs | `rebuild/app/src/editor/tables.test.ts`, `rebuild/app/scripts/test-s1208-tn.mjs` | Added unit regressions in `tables.test.ts` covering `Insert table` + `A` + `Tab` + `B` (3 undos / 3 redos), `Tab` adding a new row + immediate typing, and `Insert callout` + immediate typing undo/redo. Added deterministic same-frame `Tab` + `cellInView` race and off-screen oversized-cell `Tab` regressions in `test-s1208-tn.mjs`. Removed unused `menuState` helper and asserted embedded-document preservation on the embedded-callout right-click check (`REVIEW_TN_r2.md` NITs). |

### Before-fix proof on `9873d587`

- `node scripts/test-s1208-ss.mjs`: **FAILED** at line 75 (`three Ctrl+Z take the table away ("|  |  |\n| --- | --- |\n|  |  |")`).
- `npx vitest run src/editor/tables.test.ts` (with new regression test): **1 failed** (`expected '| A   |     |\n| --- | --- |\n|     |     |' to be '| A |  |\n| --- | --- |\n|  |  |'`), 24 passed.
- `CHECK_SOFT=1 node scripts/test-s1208-tn.mjs` (with new deterministic race test): **2 checks failed**:
  - `deferred cellInView after Tab into oversized col D does not yank col C off-screen ({"c3Left":392,"c3Right":440,"wLeft":440,"wRight":1172,"inView":false})`
  - `clicking col C after Tab into oversized col D writes and preserves [[]] on Escape ("")`

### Tests run for Fix r3 (all through `gheavy`, one at a time)

- `git diff --check 434a098a`: clean.
- `npx tsc --noEmit`: clean.
- Full `npx vitest run`: **178 files, 3363 tests passed** (including focused undo tests in `tables.test.ts`).
- `node scripts/test-s1208-ss.mjs`: **all passed** (`three Ctrl+Z take the table away ("")`, `Ctrl+Shift+Z brings the table back ("|  |  |\n| --- | --- |\n|  |  |")`, `two more Ctrl+Shift+Z bring the typing back ("| A   | B    |\n| --- | --- |\n|     |     |")`).
- `node scripts/test-s1208-tn.mjs`: **39/39 passed** (including `deferred cellInView`: `c3Left: 450, c3Right: 498, wLeft: 440, inView: true`, `row3ColC === "[[]]"`, and `Tab into off-screen oversized col D`: `dLeft: 440, wLeft: 440, scrollLeft: 2362`).
- `node scripts/test-table-links.mjs`: **5/5 consecutive runs passed** in one batched gated command (10/10 total runs including pre-fix repro batch).
- Affected suites `node scripts/test-s1208-su.mjs` and `node scripts/test-s1208-th.mjs`: **all passed**.
- Real Tauri app (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tn`, `npx vite build && cd src-tauri && cargo build --offline --features custom-protocol`) verified inside private headless sway (`/tmp/grove-s1208-tn-r3-vault`, `/tmp/grove-s1208-tn-run`, `/tmp/grove-s1208-tn-shots`) with real Wayland hover, clicks, right-clicks, and typing via `vinput.py`:
  - `TableUndo.md`: `Insert table` -> `A` -> `Tab` -> `B` (`| A   | B    |\n| --- | --- |\n|     |     |`) -> 3x `Ctrl+Z` (`""`) -> 1x `Ctrl+Shift+Z` (`|  |  |\n| --- | --- |\n|  |  |`) -> 2x `Ctrl+Shift+Z` (`| A   | B    |\n| --- | --- |\n|     |     |`) (`r3-01`–`r3-05`).
  - Right-click cell -> hover `Column` submenu -> click `Add column to the right` -> immediately type `NewCol` -> 1st `Ctrl+Z` undoes `NewCol` while keeping the new column -> 2nd `Ctrl+Z` undoes the new column (`r3-06`, `r3-06b`, `r3-06c`).
  - `CalloutUndo.md`: `Insert callout` -> immediately type `Real body` -> 1st `Ctrl+Z` leaves `> [!NOTE]\n> ` -> 2nd `Ctrl+Z` leaves `""` -> 2x `Ctrl+Shift+Z` restores `> [!NOTE]\n> Real body` (`r3-07`).
  - `WideTable.md`: click row 2 col A, `Tab` 3x into oversized col D -> aligns col D's start and caret cleanly at `.cm-table-widget`'s left edge (`r3-08-wide-tab-colD.png`), typing `OK` + `Escape` saves cleanly in Obsidian Markdown format.
  - Private sway, `vinput.py`, and Grove exited cleanly with zero leftover processes.

### Net line change (including Fix r3)

- Fix r3 delta from `9873d587` (code + tests): 3 files changed, +174 / -43 lines (production code in `src/editor/tables.ts`: +28 / -29, net **-1**).
- Total TN code + test changes from `434a098a` (excluding findings and notes docs): 10 files changed, +1198 / -70 lines (production code in `src/editor/`: +282 / -67, net +215).

### Known gaps (out of scope for TN r3)

- Full-suite baseline failures reproduced identically on `main` `434a098a` (TM): `scripts/test-canvas-navigation.mjs` (`"Shift+1 fits the focused canvas"`) and `scripts/test-ra-day.mjs` (`"a canvas opened in the active pane takes the keyboard"`).
- Intermittent `src/editor/config.test.ts` (`Enter with several carets keeps a nonbreaking space at every one of them`) previously observed on TM; passed on full Vitest rerun here (178/178 files, 3363/3363 tests).
- `scripts/test-tabs.mjs` timed out waiting on the shared `gheavy` queue during r2 verification, then passed on TN retry.
