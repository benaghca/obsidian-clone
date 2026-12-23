# S1208 TF notes: a real-app day on search, tabs and layout, and Canvas, Drawing and Graph leftovers

Branch `rebuild/s1208-tf`, from main 9b959057 (TB merged). The findings, ranked and compared with Obsidian, are in
`S1208_TF_FINDINGS.md`.

## How the day was run

- The debug app with its frontend served by Vite from this worktree on port 1498, in a private headless sway
  (`ROUND=tf`, socket under `/tmp/grove-s1208-tf-run`). The app, the input driver, `grim` and Obsidian used only that
  socket. Screenshots: `/tmp/grove-s1208-tf-shots`; tools: `/tmp/grove-s1208-tf-tools`.
- The gate was busy, so the day began on a copy of TD's debug binary (its `src-tauri` is identical to 9b959057's) with its
  dev address changed to my port. From the Rust change on it was this worktree's own build,
  `/mnt/build/cargo/grove-s1208-tf/debug/grove`.
- Vaults `/tmp/grove-s1208-tf-vault` and `/tmp/grove-s1208-tf-big` (5,000 notes). Obsidian on
  `/tmp/grove-s1208-tf-obsvault`, profile `/tmp/grove-s1208-tf-obs`, with no network.

## Changes

| Finding | Files | What |
|---|---|---|
| 1 active pane | `shell/pane.ts` | Closing, unpinning or unlinking a tab in another pane doesn't make that pane active; any other press on its tabs or header takes the keyboard along |
| 2, 3, 4, 9 search | `shell/searchView.ts`, `searchRead.ts`, `sideView.ts` | "Show N more" per note; live results, read only while shown; the new list is made off the page and swapped in, at the same place; one row redrawn for its context; clicks and menu; arrow keys go on from the marked row and through "Show N more" |
| 5 left sidebar | `shell/sidebar.ts`, `prefs.ts`, `main.ts` | Its open state, view and query are in the vault's saved layout; the search options with the sort order. Nothing is saved before the layout has been restored |
| 6 comparisons | `shell/searchQuery.ts`, `src-tauri/src/index/search.rs`, `fixtures/parity/search.json` | `compared` in both, and eight shared cases |
| 7 graph | `graph/data.ts`, `boards.ts` (new), `source.ts`, `view.ts` | Canvases and bases count as notes; the boards' links are read beside the build and build again when they changed. Their right-click menu has no "Merge" |
| 8 tab strip | `shell/tabStrip.ts` | The active tab is brought into view; the wheel scrolls |
| 10 places | `savedLayout.ts`, `canvas/viewports.ts`, `drawing/view.ts` | `camera` on a saved canvas or drawing tab |
| 11, 12 canvas | `canvas/editing.ts`, `view.ts`, `cards.ts`, `clip.ts`, `document.ts`, `controls.ts` | Copies by dragging, through the paste's own code; "Convert to file..." |
| 13, 14 drawing | `drawing/view.ts`, `order.ts` (new), `history.ts`, `editor.ts` | The fit leaves room for the panel and the toolbar; stacking order as one undo step |

- No new packages or crates. One Rust change (`index/search.rs`), no new command.
- Files stay in Obsidian's formats: JSON Canvas and ordinary Excalidraw records. The sidebar's state and the places are in
  the webview's storage, with the rest of Grove's saved layout.
- Stayed out of the files listed for SX, RY, TC, TD and TE. `fileOps.ts` and `menus.ts` are only called.

## Merging with the open rounds

- **TC** changes `savedLayout.ts` (`loadTab` split in two), `tabs.ts`, `workspace.ts`, `searchQuery.ts` (`regexNotice`),
  `searchView.ts` (the count label) and `sidebar.ts`. This branch adds the `camera` lines at the end of `saveTab` and
  `loadTab` and leaves the count label's lines as they were.
- **TD** changes the line that adds up the total in `searchView.ts`; this branch doesn't touch it.
- **TE** changes the start of `main.ts` and one line of `sidebar.ts`; this branch changes `restoreLayout` and
  `rememberLayout` there.


## Regression tests

`scripts/test-s1208-tf.mjs` (new, in `npm test` after `test-s1208-tb.mjs`) drives headless Chromium with real mouse and key
events. The rest are cases in existing unit files and the shared search fixture.

| Test | On 9b959057 | Here |
|---|---|---|
| `test-s1208-tf.mjs` | 7 checks pass, 36 fail (several parts stop at their first missing feature) | 65 pass |
| `fixtures/parity/search.json`, comparisons (TypeScript) | 7 of the 8 new cases fail | all pass, in Rust too |
| `canvas/document.test.ts`, text card to file | 1 fails | passes |
| `tabs.test.ts`, places of canvases and drawings | 2 fail | pass |
| `graph/graph.test.ts`, `drawing/history.test.ts` | don't load: they need the new modules | pass |

The 7 checks that pass on 9b959057 are guards for what already worked.

## Existing tests changed

The full run stopped in four older scripts because of this round. One was partly a fault of mine:

- `test-drawing-tools.mjs`: the new fit moves the camera, so the empty spot it clicked lay outside the window; it clicks
  nearer now. The same script then showed that "Reset zoom" after a fit left the camera on a fraction of a pixel, which
  9b959057 didn't. **Fixed in `drawing/view.ts`**: the fit moves the drawing by whole units.
- `test-canvas-editing.mjs`: Alt held before the press now copies (finding 12), so the snapping check presses Alt during the
  drag. This is a change in behaviour, and the one for Chris to decide.
- `test-canvas-board-menu.mjs`: a text card's menu has "Convert to file...".
- `test-r27q.mjs`: it measured the clear button of an empty search field, which 9b959057 showed until something was typed. The
  button is hidden there now; the script checks that and measures it with a query.

## Full suite

All 151 commands of `npm test` and `posttest`, each run by itself so that one failure doesn't hide the rest: 141 passed. The
other ten:

- The four scripts above. All pass now, to their ends.
- `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`: known on main. Each stops at the same check on 9b959057.
- `vitest` (one Enter test in `editor/config.test.ts`) and `test-math-typing`: passed when run again alone, on code this
  branch doesn't touch.

The suite was not run again in full after the change to `drawing/view.ts`. After it: `tsc` clean; `test-s1208-tf`,
`test-s1208-tb`, all four drawing scripts, the two canvas scripts, `test-r27q` and `test-math-typing` pass; `vitest` 2379 of
2380, the one being the 300 ms limit in `unlinked.test.ts` (309 ms on a loaded machine; it passes alone).
`cargo test --lib index::` 90 passed, 4 ignored.

## Checked in the real app, and not

- With real hover, click and typing: every finding in the list, including a restart for the layout, and the fit and
  "Reset zoom" again after the last change.
- Only in headless Chromium: the middle click on a result, the wheel on a crowded tab strip, "Copy search results".
- 5,000 notes with 131,948 results open: typing took 8 ms at the median and 17 ms at most, no frame over 50 ms.

## Size

App code: 887 lines added, 141 removed, in 32 files (unit tests among them).

## Left for later

- Search and replace across the vault isn't here; Obsidian has none.
- What belongs to TC and TD is at the end of the findings, not changed here.
- The day's app, Vite, sway and Obsidian are stopped. The test vaults and logs are still under `/tmp/grove-s1208-tf-*`.
