# S1208 TJ notes: other programs' clipboards, a note's own windows, canvas, drawing and search

Branch `rebuild/s1208-tj`, from main 2fbca199. The findings, ranked, are in `S1208_TJ_FINDINGS.md`.

## How the day was run

- The debug app with its frontend served by Vite from this worktree on port 1498, in a private headless sway (`ROUND=tj`,
  socket under `/tmp/grove-s1208-tj-run`). The app, the input driver, `grim`, `wl-copy`, Chromium and a small GTK program to drag
  files from used only that socket. Tools: `/tmp/grove-s1208-tj-tools`; screenshots: `/tmp/grove-s1208-tj-shots`.
- The baseline was a build of 2fbca199; the fixes were checked with this branch's own build.
- Vaults: `/tmp/grove-s1208-tj-vault`, and `/tmp/grove-s1208-tj-vault2` for the vault switch.

## Changes

| Finding | Files | What |
|---|---|---|
| 1 two windows, one note | `main.ts` | What is waiting is saved as the window loses the keyboard |
| 2 settings | `settings/store.ts` | A `BroadcastChannel` tells the other windows each change; they apply it without writing it |
| 3 sidebars | `main.ts`, `styles/base.css` | A note's own window has both, closed; a button closes them; no vault footer, ribbon or status bar |
| 4 paste | `src-tauri`: `clipboard.rs`, `outside.rs`, `lockdown.rs`, `lib.rs`; `editor/clipboard.ts`, `api.ts` | New command `read_clipboard_text`, only used when the page's own read is refused |
| 5 session | `noteWindows.ts` (new), `workspace.ts`, `main.ts`, `lockdown.rs` | A record for each window, by a name in its address (`&window=`) |
| 6 files | `editor/outsideFiles.ts` (`takeDrops`), `canvas/cards.ts`, `drawing/editor.ts` | Boards and drawings take pasted and dropped files |
| 7 `[[` | `editor/wikilinkComplete.ts`, `canvas/cards.ts` | The note's list is off while a cell is typed in; `menuParent` says where a cell's list goes |
| 8, 9 search | `shell/searchView.ts` | "Try again", `stale` after a failure; `copyText` |
| 10 toolbar | `styles/drawing.css` | |

- No new packages or crates. One new Tauri command, with its permission.
- Files stay in Obsidian's formats. The windows' records are in the webview's storage, beside the saved layout.

## Decisions

- **Clipboard access.** GTK notes each key and mouse button pressed in a window; `read_clipboard_text` answers once for each,
  within two seconds. The page can't make such a press. The file list counts as a paste key's, so the grants of TE's `outside.rs`
  hold for the menu too.
- **A late clipboard** pastes nothing if the text or the selection changed meanwhile. The check is the one TH added on its branch
  (`untouched`), with the same name and words, so the two merge easily.
- **Sidebars in a note's own window** instead of sending the command to the main window: Wayland compositors may refuse to raise
  another window, and the keyboard would then be nowhere.
- **Closing the main window** closes the others first and waits for them. A second close after five seconds goes ahead without one
  that hangs.

## Regression tests

| Test | On 2fbca199 | Here |
|---|---|---|
| `test-s1208-tj.mjs` (new, in `npm test` after `-te`) | 40 checks fail, 21 pass | 65 pass |
| `noteWindows.test.ts`, `shell/searchCopy.test.ts` (new) | the code isn't there | pass |
| `outside.rs`, `clipboard.rs`: two new cases | the code isn't there | pass |

The run on 2fbca199 was made before the last fixes to the test itself: its picture and its stand-in for the desktop app.

Two existing tests changed:

- `test-table-links.mjs`: a card no longer cuts off its table's list, so the part on choices out of view cuts it off itself. It also
  checks that the list is whole.
- `saveLoss.test.ts`: it reads `main.ts` for the call that closes the window, which now has the notes' windows closed first.

## Final checks

Through the gate, on `e2789e2f`: `tsc` clean; `vitest` 2437 of 2437; `npm run audit:offline` passed; `cargo test --offline` 449
passed, 8 ignored (run just before the commit; no Rust changed after it). Of all 156 commands of `npm test`, `posttest` and the
audit, each run by itself, 152 passed.

The other four stop at the same check, after the same number of passes, on 2fbca199: `test-r27a` (14), `test-r27g` (18),
`test-canvas-notes` (3) and `test-math` (5).

In the real app, with this branch's own build and real input:

- Each way to paste (Ctrl+V, Ctrl+Shift+V, Paste, Paste as plain text) with plain text, HTML, a picture and a copied file, and rich
  text copied in Chromium.
- Paste from the menu of a board and of a drawing; copied files on a board; files dragged onto both from another window.
- One note in two windows, typed in one right after the other: no conflicted copy.
- Search, a new folder and the outline in a note's own window; closing its last tab; closing the main window with text just typed in
  the other; a restart; a vault switch and back.
- `[[` in a card's table, "Copy search results", and the drawing's toolbar in half a window.
- **Only in headless Chromium:** a search that fails, "Try again", and web links dropped on a board.

## Size

Source and unit tests against 2fbca199: 714 lines added, 111 removed, in 25 files.

## Merging

- **TH** changes `paste` and `copySelection` in `editor/clipboard.ts`: keep its three `same()` checks, and this branch's `catch`.
- **TG** changes `settings/store.ts` and **RY** and **TI** change `main.ts`; the changes here are separate blocks.

## Left for later

See the end of the findings. The largest: Paste in a property's menu (TI's file) still reads the clipboard through the page.
