# S1208 TF notes: a real-app day on search, tabs and layout, and Canvas, Drawing and Graph leftovers

Branch `rebuild/s1208-tf`, from main 9b959057 (TB merged), with main cf9a999f (TC and SX) merged in
`ec1dc38c` and main ab4e78d8 (TE) after review r2. The findings, ranked and compared with Obsidian, are in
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

- No new packages or crates. The Rust changes are in `index/search.rs` and `index/query.rs`; no new command.
- Files stay in Obsidian's formats: JSON Canvas and ordinary Excalidraw records. The sidebar's state and the places are in
  the webview's storage, with the rest of Grove's saved layout.
- Stayed out of the files listed for SX, RY, TC, TD and TE. `fileOps.ts` and `menus.ts` are only called.

## Review r1

| Item | Files | What |
|---|---|---|
| 1 quoted comparisons | `shell/searchQuery.ts`, `index/query.rs`, `index/search.rs` | A term that begins with `<` or `>` remembers that it was in quotes, and is then looked for as text. `[status:">2"]` finds `status: ">2"`, `[status:>2]` finds `status: 3` |
| 2 hidden search | `main.ts` | The saved collapse is applied before the sidebar's view, so a closed sidebar's search runs when it is opened |
| 3 "Show N more" | `styles/sideViews.css`, `shell/sideView.ts`, `searchView.ts` | A ring on the marked row, for matches and for files. It stays when results are read again; if the row is gone, the last match or file takes the mark. Enter also scrolls the first new row into view |
| 4 final suite | | Below, on the merged tree |
| Nits, tests | `test-s1208-tf.mjs` | The graph on screen gets the new link after an edit from outside; the chevron is visible on hover |

- **Alt+drag:** decided, it stays as it is. Alt held before the press copies, Ctrl+drag copies, Alt pressed during the drag
  turns snapping off.
- **Not done:** the nit on "Copy search results". It still reads all files in one request, at most a million lines of each,
  and doesn't say so if a file has more.

## Merging

- **Main cf9a999f** conflicted in two files. `package.json` keeps main's test list with `test-s1208-tf.mjs` after
  `test-s1208-tb.mjs`. `searchView.ts` keeps TC's count label ("N files" when nothing in the text matches) with this
  branch's swapped list.
- **TD**, not in that main, changes the line that adds up the total in `searchView.ts`; this branch doesn't touch it.

### Main ab4e78d8 (TE), after review r2 passed

- **`package.json`** was the one conflict: main's test list, which ends with `test-s1208-te.mjs`, with `test-s1208-tf.mjs`
  after `test-s1208-tb.mjs`.
- **`main.ts` and `sidebar.ts`** merged by themselves and were read through. TE put the whole start in a `try` and holds
  commands until it is over; TF's `restoreLayout` runs inside it, so a command asked for early acts on the restored sidebar.
  The layout is saved only once it has been restored, so nothing done during a slow start replaces it. In a window with no
  vault nothing is restored or saved: the sidebar stays open, with TE's "Open a vault" at its foot.
- **New check** in `test-s1208-tf.mjs`: Ctrl+Shift+F pressed while the file list is still loading, with the sidebar saved
  closed. The tabs come back, then the search opens with its query and results.
- Ctrl+Shift+F with the left sidebar closed left the keyboard in the note: fixed below.

## Integration review int1

- **Search from a closed sidebar takes the keyboard.** The field was focused before the dock opened, and nothing in a closed
  dock can take the focus, so what was typed next went into the note. Main has the fault too, but its sidebar is always open
  after a start; this round keeps it closed.
  - `appCommands.ts`, `showLeft`: the dock opens first, then the view is selected.
  - `main.ts`, `searchVault` (a click on a tag, "Search in folder"): the new query is read, the dock opens, then the field is
    focused. In this order the last query isn't read again.
  - `shell/sidebar.ts`: focusing the field doesn't scroll, as the dock is still narrow in that frame.
  - Restoring the layout still leaves the keyboard in the note.
- **Tests:** a real key is typed after Ctrl+Shift+F with the app up, after a tag click, and after Ctrl+Shift+F during a slow
  start; the query changes and the note doesn't. The start's check also waits for a result that can be seen, as the count is
  there before the rows. On `82ae0f9c` the 6 checks of this fail, with the note changed each time, and the other 87 pass.
- **Not done:** "Copy search results" and its limit, as above.

## Integration review int2

The same fault once more: "Files: Create new folder" started the rename in a file list that was closed, or that had another
view in its place. The folder stayed "Untitled" and the name went into the note.

- `appCommands.ts`, `file-explorer:new-folder`: `showLeft("files")` first, so the sidebar is open and shows Files.
- `shell/sidebar.ts`, `newFolderIn`: selects Files itself. The menu's "New folder" (`main.ts`) opened the sidebar but didn't
  select Files, so it failed from a folder in the Bookmarks view.

**The audit**, of every command and menu action in `appCommands.ts`, `main.ts` and `shell/sidebar.ts`, both sidebars, main
window:

| Puts the keyboard in a sidebar | Before | Now |
|---|---|---|
| Create new folder (command, shortcut, the file list's button) | **into a closed or detached list** | fixed |
| "New folder" in a folder's menu, outside the file list | **into a detached list** | fixed |
| Search in all files; a click on a tag; "Search in folder"; searches from the graph, Tags and Properties | fixed in int1 | the same |
| Rename file (F2) for a file that isn't a note; "Rename..." in a menu; "New folder with selection" | opens, selects, then focuses | the same |
| Show file explorer | opens, selects, then focuses | the same |

- **Don't take the keyboard, by design:** Reveal current file, Collapse and Expand all, Show bookmarks, the two sidebar
  toggles, and every command that shows a view on the right (Backlinks, Outgoing links, Tags, both Properties views, Outline,
  Calendar, Local graph). `rightSidebar.select` never focuses. It still selects before it opens, so that the view shown before
  isn't read for nothing. F2 on a note edits the title in its pane.
- **Only reached from a view that is already shown:** the filter fields of Backlinks, Outline and All properties, and the
  search field's clear button.
- **Passive, and still neutral:** restoring the layout, the sync between the docks and the sidebar's icons, turning a core
  plugin on or off.
- **Tests:** a new part in `test-s1208-tf.mjs`, "the file list from a closed sidebar", with real mouse and keys. After a restart
  with the sidebar closed on Search: "Create new folder" from the palette, "New folder" on a bookmarked folder, "Show file
  explorer", and F2 on a canvas. Each time the list is visible and has the keyboard; for the three with a name, what is typed
  becomes the name and the note's text is the same.
- **Red on old:** the same script on `fa67e25a`: 5 of 102 fail, those of the two new-folder routes. "Create new folder" there
  leaves an "Untitled" and changes the note. "Show file explorer" and F2 pass there; they are guards.
- **Not done:** a pop-out window has no sidebar, so search and "Create new folder" have nothing to focus there, as before this
  round. The limit of "Copy search results", as above.

## Regression tests

`scripts/test-s1208-tf.mjs` (new, in `npm test` after `test-s1208-tb.mjs`) drives headless Chromium with real mouse and key
events. The rest are cases in existing unit files and the shared search fixture.

| Test | On 9b959057 | Here |
|---|---|---|
| `test-s1208-tf.mjs` | 7 checks pass, 36 fail (several parts stop at their first missing feature) | 65 passed at `dcae6f96`, 77 at `ec1dc38c` (review r1, before main ab4e78d8); the count now is under Final checks |
| `fixtures/parity/search.json`, comparisons (TypeScript) | 7 of the 8 new cases fail | all pass, in Rust too |
| `canvas/document.test.ts`, text card to file | 1 fails | passes |
| `tabs.test.ts`, places of canvases and drawings | 2 fail | pass |
| `graph/graph.test.ts`, `drawing/history.test.ts` | don't load: they need the new modules | pass |

The 7 checks that pass on 9b959057 are guards for what already worked.

The checks for review r1, run on the reviewed code (`dcae6f96`): 9 of the script's 77 fail, with 4 of the 5 new search cases
and 1 of the 3 new query cases; items 1 to 3 each have at least one. The checks for the two nits pass there: the behaviour was
right already.

## Existing tests changed

The full run stopped in four older scripts because of this round. One was partly a fault of mine:

- `test-drawing-tools.mjs`: the new fit moves the camera, so the empty spot it clicked lay outside the window; it clicks
  nearer now. The same script then showed that "Reset zoom" after a fit left the camera on a fraction of a pixel, which
  9b959057 didn't. **Fixed in `drawing/view.ts`**: the fit moves the drawing by whole units.
- `test-canvas-editing.mjs`: Alt held before the press now copies (finding 12), so the snapping check presses Alt during the
  drag. This is a change in behaviour, kept in review r1.
- `test-canvas-board-menu.mjs`: a text card's menu has "Convert to file...".
- `test-r27q.mjs`: it measured the clear button of an empty search field, which 9b959057 showed until something was typed. The
  button is hidden there now; the script checks that and measures it with a query.

## Final checks

### Integration review int2

Through the gate, on the final code: `tsc` clean; `vitest` 2430 of 2430; `test-s1208-tf` 102 of 102; `test-s1208-te` 91 of 91;
`npm run audit:offline` passed. Also, for the file list and its menus, `test-r27f` (37), `test-s1208-sz` (67), `-sx` (39) and
`-sk` (162). `test-r27g` stops after 18 checks, as it does on main. No Rust changed, so `cargo test` was not run again.

In the real app, with the binary and the final frontend as for int1: a restart with the sidebar closed on Search, Ctrl+P,
"Create new folder", a name and Enter. The list opened with the name selected, the folder got it, and no note in the vault
changed.

### Integration review int1

Through the gate, on the final code: `tsc` clean; `vitest` 2430 of 2430; `test-s1208-tf` 93 of 93; `test-s1208-te` 91 of 91;
`npm run audit:offline` passed. Also `test-s1208-tc` (63), `test-search-props-edge` (14) and `test-links-embeds-edge-browser`
(49), for tags and search. No Rust changed after the merge, so `cargo test` was not run again.

In the real app: Ctrl+Shift+F on a closed sidebar and two letters typed, then the same with one letter after a restart with it
closed. All went into the search, and no note in the vault changed. The binary was the one built for review r1, without TE's
Rust changes; the frontend was the final one.

### After merging main ab4e78d8

Through the gate, on `82ae0f9c`: `tsc` clean; `vitest` 2430 of 2430; `test-s1208-tf` 81 of 81; `test-s1208-te` 91 of 91;
`npm run audit:offline` passed; `cargo test --offline` 447 passed, 8 ignored. Also `test-s1208-tc` (63), `-tb` (92), `-si`
(72) and `-sp` (85), for the sidebar, tabs and vault switching. The full suite was not run again on this tree.

### Review r1, on main cf9a999f

On `ec1dc38c`, the merged tree with every code change (only these notes and the findings were edited after it, until ab4e78d8 was merged), all through
the gate:

- `tsc` clean; `vitest` 2413 of 2413; `test-s1208-tf` 77 of 77; `npm run audit:offline` passed;
  `cargo test --offline` 435 passed, 8 ignored.
- **All 153 commands of `npm test` and `posttest`**, each run by itself so that one failure doesn't hide the rest: 148 passed.

| Failed | On main cf9a999f |
|---|---|
| `test-r27a` ("status bar is a right-hand cluster") | the same check fails, after the same 14 passes |
| `test-r27g` ("pills are 13px normal text...") | the same, after 18 |
| `test-canvas-notes` (module specifier `@codemirror/state`) | the same, after 3 |
| `test-math` ("KaTeX fonts are loaded from the app itself") | the same, after 5 |
| `test-math-typing` ("the first command, \frac, is picked") | passes (64). Here it passes too, twice, when run alone, so it looks like a timing miss |

## Checked in the real app, and not

- With real hover, click and typing: every finding in the list, including a restart for the layout, and the fit and
  "Reset zoom" again after the last change.
- Again on the merged tree, for review r1: the quoted and the bare search, the ring on "Show 395 more" before and after a
  note changed, and a restart with the sidebar closed, then opened. The paging row for files was checked in Chromium only.
- Only in headless Chromium: the middle click on a result, the wheel on a crowded tab strip, "Copy search results".
- 5,000 notes with 131,948 results open: typing took 8 ms at the median and 17 ms at most, no frame over 50 ms.

## Size

App code against cf9a999f: 949 lines added, 164 removed, in 34 files (unit tests among them).

## Left for later

- Search and replace across the vault isn't here; Obsidian has none.
- What belongs to TC and TD is at the end of the findings, not changed here.
- The day's app, Vite, sway and Obsidian are stopped. The test vaults and logs are still under `/tmp/grove-s1208-tf-*`.
