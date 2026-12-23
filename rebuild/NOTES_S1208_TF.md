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

