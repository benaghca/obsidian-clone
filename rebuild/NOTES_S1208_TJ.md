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

## Merging

- **TH** changes `paste` and `copySelection` in `editor/clipboard.ts`: keep its three `same()` checks, and this branch's `catch`.
- **TG** changes `settings/store.ts` and **RY** and **TI** change `main.ts`; the changes here are separate blocks.

## Left for later

See the end of the findings. The largest: Paste in a property's menu (TI's file) still reads the clipboard through the page.
