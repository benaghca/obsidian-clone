# S1208 TE notes

A day in the real Tauri app, built from local main b0678776, weighted on vaults, typing, links and attachments, page previews, hotkeys and the status bar. The findings, ranked, with steps and Obsidian comparisons, are in `rebuild/S1208_TE_FINDINGS.md`.

## How the day was run

- **App:** the debug build in a private headless sway, driven by a one-off copy of the `su-day` harness in `/tmp/grove-s1208-te-tools` (not on the branch).
- **Binary:** the first half of the day used a copy of TD's debug binary, with the dev port in it changed to this worktree's. The Rust sources of the two branches were identical then. The backend fix was checked on this worktree's own build.
- **Files from outside:** `/tmp/grove-s1208-te-tools/fm/fm.c`, a GTK 3 window that copies on click and drags on drag, offering what a file manager offers.
- **Obsidian:** 1.15.1, offline (`unshare -n`), scratch profile, on a copy of the vault.

## What changed

### Startup (`src/commands.ts`, `src/main.ts`)
- `CommandRegistry.hold()` / `start()`: from the first line of startup until the vault, settings and tabs are in place, a hotkey or button is kept, and the last one runs at the end. `start()` is in a `finally`, so a failed startup does not leave the window without commands.

### Files from outside the vault
- **`src-tauri/src/outside.rs` (new):** two commands.
  - `clipboard_files` reads the clipboard's `text/uri-list` with `wl-paste` or `xclip`, as the image paste already did, and returns the local files in it.
  - `read_outside_file` returns one file's bytes, at most 20 MB.
  - The page can read only what was just pasted or dropped on its own window. Each paste or drop replaces that list, and any other path is refused.
- **`src-tauri/src/lockdown.rs`:** a window's drop event adds the dropped files to its list.
- **`src/editor/outsideFiles.ts` (new):** turns those into the `File` objects a browser would have given, and handles Tauri's drop event. The drop position comes from the page's own `dragover`, so it is right at any scale or zoom.
- **`src/editor/clipboard.ts`:** a uri-list paste goes there, a uri-list drag is accepted, and an image that comes with only an HTML `<img>` is saved.
- **`src/editor/heldRange.ts` (new):** the place of a paste follows edits made while its files are read.
- **`src/editor/saveAttachments.ts`:** a file that is not added is named in a notice.

### Vaults
- **`src/vault.ts`:** with no last vault from the backend, the most recent known vault is tried, so the existing "ask again with the reason" flow takes over. The developer's path is gone.
- **`src/shell/folderPrompt.ts`:** the startup prompt lists the known vaults under the path.
- **`src/shell/recentVaults.ts`, `vaultSwitcher.ts`:** remove from list, and where a vault is.
- **`src/fileOps.ts`:** with no vault, making a file says so.

### Typing (`src/editor/config.ts`)
- `fenceTick`: the third backtick of a fence is typed as is.
- `softBreak` (Shift+Enter) and `nextItem` (Enter on such a line). `nextItem` runs CodeMirror's own Enter at the item's first line and puts the result at the caret, so the marker and the numbers below come from the same code as before. It acts only in an item's first paragraph.

### Small
- `src/editor/counts.ts` and `src/main.ts`: the selection's counts, at most once a frame.
- `src/shell/hoverPreview.ts`: the wheel over a preview's title or padding.

@@RESULTS@@

## Known gaps

See "Logged, not fixed" in the findings. The largest is that file drops and pastes on a canvas still do nothing (TB's area).
