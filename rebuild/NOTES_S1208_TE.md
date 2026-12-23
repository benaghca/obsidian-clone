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
  - `clipboard_files` returns the local files that were on the clipboard when the paste key was pressed ("Review r2 fixes").
  - `read_outside_file` returns one file's bytes, at most 20 MB.
  - The page can read only what was pasted or dropped on its own window, each file once ("Review r1 fixes").
- **`src-tauri/src/lockdown.rs`:** a window's drop event lets its page read the dropped files, and tells it so; a paste key asks the clipboard for its file list.
- **`src/editor/outsideFiles.ts` (new):** turns those into the `File` objects a browser would have given, and handles the drop event. The drop position comes from the page's own `dragover`, so it is right at any scale or zoom.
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

## Before and after

- **Real app:** Ctrl+N during startup took a window from 14 saved tabs to 1 before. After, all tabs were kept through a reload and a cold start, and the new note went to the Inbox. The other fixes were also tried in the app before and after; see the findings.
- **`scripts/test-s1208-te.mjs` (new, in `npm test`):** 40 checks pass. On b0678776 it fails, including "the saved tabs come back", which leaves only `Untitled.md`.
- **Unit tests:** the new ones (commands, config, counts, recentVaults) fail on b0678776 and pass here. `heldRange` and `outside.rs` are new modules, so their tests have no old code to run on.

## Tests (before review r1)

- `tsc` clean, vitest 2354 passed in 151 files, `cargo test --lib` 396 passed with 4 ignored, `audit-offline` clean.
- **Full suite:** all 150 commands of `npm test` and `posttest`, each run on its own so that one failure does not hide the rest. Five failed:
  - test-r27a, test-r27g, test-canvas-notes and test-math fail the same way on b0678776, with the same single failure in each (status bar, pills, the `@codemirror/state` specifier, KaTeX fonts). `npm test` as one command therefore still stops at test-r27a.
  - test-s1208-si failed because of this round. After clearing the path in the startup prompt, Enter opened a remembered vault instead of starting with none. Fixed: an emptied path lists no vaults.
- **After that fix:** tsc, all of vitest, test-s1208-si, -sp, -te, test-paste, test-r27a and audit-offline were run again; only test-r27a failed, as above. The rest of the suite was not run again. This last fix was checked in the browser only; the real app followed in "Review r1 fixes".

### Existing tests changed
- `vault.firstLaunch.test.ts`: the first launch suggests an empty path, not the developer's folder.
- `test-s1208-si.mjs`: the startup prompt's Browse starts beside the path it came up with. The old check, no start folder on a first launch, is kept with the empty path a first launch now has.

## Size (before review r1)

Against b0678776, under `rebuild/app`: source +644/-71 (net +573), tests and mock +409/-6, generated permissions +22.

## Known gaps

See "Logged, not fixed" in the findings. The largest is that file drops and pastes on a canvas still do nothing (TB's area).

## Review r1 fixes

### 1. Text typed at the start of a held selection was erased
`heldRange.ts`: a held selection now moves past text typed at its start. That text was never selected, so the embed no longer replaces it. A held caret still stays before what is typed at it. The delayed-paste test has the exact sequence.

### 2. The explorer's menu made files during startup
`CommandRegistry.whenUp()` holds an action like a command. New note, folder, canvas, base and drawing in the menus of a folder and of the blank explorer go through it, and so does "Make a copy". The chosen folder is kept: the blank explorer means the vault's folder, whatever the folder for new notes is. The delayed-list test now also right-clicks the blank explorer and picks New note.

### 3 and 4. What the page may read from outside the vault
`outside.rs` was rewritten around grants.
- **Per operation:** each paste or drop is a grant with an id. An overlapping one leaves it alone.
- **Once:** a file leaves its grant when it is read, whether or not the read works. An empty grant is gone.
- **Bounded:** 16 grants a window. One that nothing was read from for 5 minutes lapses. Another window's grant is refused, and a closed window's are dropped.
- **A paste needs a paste key:** GTK sees the key press in the window before the page does, and script cannot make one. Each press is good for one paste, within 2 seconds. Without it `clipboard_files` returns nothing. (What the press hands over changed in r2, below.)
- **A drop is the window system's word.** The backend makes the grant and sends it to that window (`outside-drop`).

There is no confirmation dialog. One was built for the context menu's Paste, and removed: in the real app WebKitGTK refuses that command, so it never got as far as asking (see the findings).

Rust tests cover overlapping batches, another window, the bounds, refusal without a paste key, and refusal after a file is read.

### 5. Names a link cannot hold
`attachmentName` replaces `#`, `^`, `|`, `[`, `]`, and a `%` that would read as an escape, with a space, before the unique name is chosen. "Plan #2.png" is saved as "Plan 2.png". Tests resolve each embed to its saved file, as a wikilink and as a Markdown link. Attachments added to a canvas share this function.

### 6. Starting with the last vault missing, in the real app
Private headless sway, debug build, last vault's folder renamed, other vaults known:

| Step | Result |
| --- | --- |
| Start | The missing path, why it did not open, and the other vaults |
| Clear with the button, Enter | No vault listed or opened. Footer "Open a vault" |
| Clear with the keyboard, Enter | The same |
| New note, after each | "No vault is open, so there is nowhere to put a new file." |
| Browse, Cancel | Back at the prompt, unchanged |
| Browse, choose a folder | Its path is in the prompt, and Enter opens it |
| A different recent vault that is also missing | The prompt again, with that path and why |
| A different recent vault | It opens, with its own tabs |

`test-s1208-te.mjs` now checks the same start in the browser, on a stand-in for Tauri's bridge, including the footer and the notice.

The new-note abort in a window without a vault also no longer counts as an unhandled error (`NO_VAULT` in `fileOps.ts`).

**Also in the real app:**
- Ctrl+V and Shift+Insert paste "Plan #2.png" and a PDF copied in a file manager. The image shows.
- A drop embeds where the pointer is. A film over 20 MB is named in a notice.
- Startup right after a right-click was tested in the browser only.
- The app once stayed open for 10 seconds after a close request, just after the dev server had reloaded its page over a source edit. Eight later closes, four of them within 4 seconds of a start or straight after a menu paste, all worked. Not explained.

### 7. Vault names (optional)
Two vaults whose short labels would still be the same show their full folder.

### Tests

- `tsc` clean, vitest 2357 passed in 151 files, `test-s1208-te` 66 checks and `test-s1208-si` 72 checks pass, on the final code.
- `cargo test --lib`: 441 passed, 8 ignored, on the final Rust code. (The 396 above left out 45 tests by a filter.)
- `test-s1208-sp` (85) and `test-paste` (94) passed just before the last change, the `NO_VAULT` lines in `fileOps.ts` and `main.ts`.
- The rest of `npm test` was not run again after the review.

Size against b0678776, under `rebuild/app`: source +924/-89 (Rust unit tests included), page tests and mock +566/-7, generated permissions +22.

## Review r2 fixes

### 1. A paste key could hand over a later copy
The clipboard was read when the page asked, up to 2 seconds after the key. Now the key press itself asks the clipboard's owner for the file list (`watch_paste_keys` in `lockdown.rs`), and `clipboard_files` returns only that answer. A later copy cannot change it.
- A key pressed with no file list on the clipboard (plain text) hands over nothing, whatever is copied next.
- The page waits up to 10 seconds for an owner that is slow to answer.
- `clipboard.rs` no longer reads file lists with `wl-paste` or `xclip`; that code is gone.

### 2. A file replaced before it was read, and a file listed twice
- **Identity:** a grant records each file's size, modified time and, on Linux and macOS, device, inode and change time. It is compared before the file is opened, and again on the open file after reading. A file that differs is refused, and the notice says "it changed after it was pasted or dropped".
- **Limits:** the record is taken when the files are handed over. For a paste that is when the page asks, just after the key, so a file replaced in between is taken as it is by then. (Windows compared only size and modified time here; see "Review r3 fixes".)
- **Duplicates:** a path listed twice in one paste or drop is granted, and embedded, once. Two pastes of the same file are still two grants.
- Grove looks at dropped files off the GTK thread. Tauri still looks at them on it, so a slow drive does stall the window ("Review r3 fixes").

### 3. Big imports
`writeAttachments` reads one file at a time and writes a batch before it would pass 64 MB. If writes are held (a vault switch, a rename), no more is read until they land. Order, the single embed and its single undo are unchanged. A file that cannot be read is named in a notice, and the others still go in.

### 4. New folder with no vault (optional)
It shows the same notice as New note.

### New tests
- **Rust:** a text paste followed by a file copy; a late answer after another copy; a file swapped for one of the same size and date; a file rewritten; a file that was not there yet; a path listed twice, and the same file in two grants.
- **`saveBoundary.test.ts`:** ten 15 MB files stay within the budget, in order, with one refresh; held writes stop the reading; an unreadable file does not cost the others.
- **`test-s1208-te.mjs`:** five 18 MB files (90 MB) pasted in order with one undo; New folder's notice.

### In the real app
Private headless sway, debug build:

| Step | Result |
| --- | --- |
| Ctrl+V, Shift+Insert, and a drop of a PNG and a PDF | Both embedded, in order, at the caret or pointer |
| Ctrl+V of text | The text, once |
| Ctrl+V of text, files copied at once, the page asks | Nothing handed over |
| Files copied, no key, the page asks | Nothing handed over |
| Ctrl+V of A, A, B with the page's paste held back, text copied, the page asks | A and B, once each |
| Then A read twice, and B replaced and read | A's bytes, refused, refused as changed |

### Tests
- `tsc` clean, vitest 2360 passed in 151 files. One earlier run failed only the drawing parser's speed check (25.5 ms against 25); it passed in the next full run and alone.
- `cargo test --lib`: 442 passed, 8 ignored.
- `test-s1208-te` 71 checks, `test-s1208-si` 72, `test-s1208-sp` 85, `test-paste` 94, all passing. `audit-offline` clean.
- The rest of `npm test` was not run again.

Size against b0678776, under `rebuild/app`: source +1055/-105 (Rust unit tests included), page tests and mock +640/-8, generated permissions +22.

## Review r3 fixes

### 1. A replaced file on Windows
A grant on Windows now also records the file's volume and file id, and its `ChangeTime` (and when it was made, until r4), read from the open file with the existing `win.rs` functions. It is compared on the file that was opened to be read, before anything is read, on every system.
- A drive that gives no usable file id is refused: "its drive does not say which file it is".
- After reading, Windows compares size and modified time only. Reading an online-only file downloads it, which may move its `ChangeTime`.
- The replacement test has no platform condition any more. It also checks that the replacement has the same size and date.

### 2. A slow drop could go into another note
- **At the drop:** the backend numbers the drop and sends `outside-drop` with the number, the paths and the pointer. The page finds the note and holds the place then. A link dragged from a browser goes in then too.
- **When the files have been looked at:** `outside-drop-ready` carries the same number, and only then can they be read and saved.
- If the note was left meanwhile, the files are saved, nothing goes into the other note, and a notice names them. Back on the note, they go in where they were dropped.
- `writeAttachments` fixes its vault before it waits for the files, so a vault switch during a slow drop or paste does not redirect them.

### New tests
- **Rust:** a drop is named before it can be read, and two drops looked at in reverse order each keep their own files.
- **`test-s1208-te.mjs` section 9:** the events go through the page's real listeners, on the stand-in for Tauri's bridge. A drop, then another note opened before the files are ready; the same but back on the first note; two drops in one note ready in reverse order, with typing meanwhile; two drops on two notes in reverse order.

### On Windows
There is no Windows machine here. The seven `outside.rs` tests were built for `x86_64-pc-windows-gnu` (linked with zig, scratch wrappers outside the repo) and run under Wine without a display: 7 passed, the replacement test among them. `cargo check --lib --tests` for `x86_64-pc-windows-msvc` has no errors. Real NTFS, FAT and OneDrive files were not tried.

### In the real app
Private headless sway, with a scratch preload that makes each lookup on one folder take 4 seconds off the main thread:

| Step | Result |
| --- | --- |
| Slow drop on line 2, then text typed on line 1 | Typing works at once; the embed goes on line 2 |
| Slow drop, then a new note | The new note keeps only its text; the notice names the file |
| Slow drop, then a quick drop from another window | The quick one lands first, the slow one later, both in |
| Quick drop, Ctrl+V of a file | As before |

**Not fixed:** Tauri itself calls `is_file()` on every dropped path on the main thread, before an app can stop it. With the lookups slowed there too, the window took no input until they were done. Nothing went to the wrong place. Logged in the findings.

### Tests
All on the final code:
- `tsc` clean, vitest 2360 passed in 151 files. An earlier run failed only the drawing parser's speed check (26.4 ms against 25), as in r2.
- `cargo test`: 443 passed, 8 ignored.
- `test-s1208-te` 91 checks, `test-s1208-si` 72, `test-s1208-sp` 85, `test-paste` 94, all passing. `audit:offline`, with a fresh build, clean.
- The rest of `npm test` was not run again.

Size against b0678776, under `rebuild/app`: source +1140/-105 (Rust unit tests included), page tests and mock +709/-8, generated permissions +22.

## Review r4 fixes

### 1. A reused file id on Windows
On FAT a file id is a place in a folder. A new file can take it over once the old one is deleted, with the same size and times, and FAT has no `ChangeTime` to tell the two apart.
- **NTFS and ReFS:** as before. The volume, the id and `ChangeTime` are compared on the file opened to be read. When a file was made is no longer recorded; it settled nothing.
- **Any other drive:** the file is kept open from the drop until it is read, and read through that. If another file has taken its path, what is read is still the file that was dropped, never the new one. A file written in place is refused as changed when its size or modified time says so; FAT gives nothing else to go by.
- **Bounded:** at most 4096 files are held open at once; past that a file is refused with a reason. Each is closed once read, when its window closes, or 5 minutes after its drop was last read from. That needs no later drop, so a USB drive can be ejected again.
- A drive that gives no file id at all is still refused.

What counts as NTFS or ReFS is the existing `win::version_mark`. Linux and macOS are unchanged. Pasted files are only offered on Linux, so only drops can hold a file open.

### 2. A window closed while its drop is looked at
A drop is now registered with its window before the worker starts, and so is a paste before it waits for the clipboard. Closing the window forgets the number, and the worker's result is then dropped with any file it held open. A new window with the same name does not get it either.

### New tests (`outside.rs`)
- `a_file_whose_id_is_taken_over_is_not_read_in_its_place`: on a stand-in for a drive whose ids do not last, a file is deleted and another made at its path with its size and date.
- `files_held_open_are_bounded_and_let_go`: the limit, a closed window, and one that lapses by itself.
- `a_window_closed_while_its_drop_is_looked_at_gets_nothing`: `name`, `forget`, `allow`; the same with a new window of that name; and a paste whose window closes before the clipboard answers.

### Tests
All on the final code:
- `tsc` clean, vitest 2360 passed in 151 files.
- `cargo test`: 446 passed, 8 ignored.
- `test-s1208-te` 91 checks, `test-s1208-si` 72, `test-s1208-sp` 85, `test-paste` 94, all passing. `audit:offline` clean.
- **Windows:** `cargo check --lib --tests` for `x86_64-pc-windows-msvc` has no errors. The ten `outside.rs` tests that apply there, built for `x86_64-pc-windows-gnu`, pass under Wine.
- **Not run:** a real FAT, NTFS or OneDrive drive on Windows, the real app again after this change, and the rest of `npm test`.

Size against b0678776, under `rebuild/app`: source +1344/-105 (Rust unit tests included), page tests and mock +709/-8, generated permissions +22.

## Merge of main cf9a999f (TB, TC, SX) and review r5 nits

- **`package.json`:** main's test list, with `test-s1208-te.mjs` at the end.
- **`shell/menus.ts`:** main's items for pictures, audio, video and PDFs, and TE's wait until the app is up. "Make a copy" of a media file waits too.
- `clipboard.ts`, `editorHost.ts`, `fileOps.ts`, `mock/backend.ts`, `saveBoundary.test.ts` and `vault.ts` merged by themselves. Both sides' changes were read and do not touch each other. Main adds no other place that creates files from a menu.
- **Nit 1:** the replacement test in `outside.rs` now says it opens files again by path, so on Windows it does not depend on the temporary folder's drive.
- **Nit 2:** the closed-window paste test fails with a message if the paste ends first, instead of waiting forever.
- The r4 section above no longer says every write in place is noticed on FAT.

On the merged code, through `gheavy`:
- `tsc` clean, vitest 2407 passed in 154 files, `cargo test` 447 passed, 8 ignored.
- `test-s1208-te` 91 checks, `-si` 72, `-sp` 85, `-sx` 39, `-tb` 92, `-tc` 63, `test-paste` 94, all passing. `audit:offline` clean.
- The Windows type check has no errors, and the ten `outside.rs` tests pass under Wine.
- Not run: the rest of `npm test`, and the real app.
