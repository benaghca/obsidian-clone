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
