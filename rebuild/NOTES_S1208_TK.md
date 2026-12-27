# S1208 TK notes: where the merged rounds meet

Branch `rebuild/s1208-tk`, from local main a73fe935 (RY, TD, TG, TH, TI and TJ are all in that merge). The findings, ranked, are in `S1208_TK_FINDINGS.md`.

## How the day was run

- Debug app from `rebuild/app/src-tauri` (`cargo build --offline`, `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tk`), frontend from this worktree on port 1440. The first cargo invocation from the repo root built the unrelated `cinder` crate; the Grove binary is `.../debug/grove`.
- Private headless sway, `ROUND=tk`, socket under `/tmp/grove-s1208-tk-run`. The app, `scripts/rw-day/in.sh`, `grim` and `wl-copy` used only that socket. `HOME` was `/tmp/grove-s1208-tk-home`, so the print dialog's file stayed in the scratch home. Vault: `/tmp/grove-s1208-tk-vault`. Shots: `/tmp/grove-s1208-tk-shots`. Sway was stopped at the end.
- The vault was written by hand. `scripts/rw-day/vault.mjs` only accepts a `/tmp/grove-s1208-rw-*` path.

## What changed

| Finding | Files | What |
|---|---|---|
| 1 spaces-only bookmark title | `settings/store.ts` | `dropPathKey` deletes `title` only when it is missing or `""` |
| 2 Reading-view Enter | `editor/config.ts` | `continueList` returns false when `readOnly` |
| 3 fence inside a quote | `links/internal.ts` | `fenceReader` tracks quote depth again. A quote inside a list item stays text |
| 4 F2 on a folder | `shell/sidebar.ts`, `appCommands.ts` | a folder click focuses the file list; F2 renames `explorerCursor()` only while that list has the keyboard |
| 5 property Paste | `editor/properties.ts` | if `navigator.clipboard.readText` throws, `api.readClipboardText()` (dynamic import, so `config.ts` does not pull `api` in at load) |
| 6 custom task Enter | `editor/config.ts` | `- [/]` and the other non-space, non-`x` boxes continue as `- [ ] `, in the same transaction |
| 8 sort timing | `bases/edge.test.ts` | median of 7 against an unsorted select, plus the order asserts |

No new crates or packages. Files stay in Obsidian's formats. Menus were left instant; nothing was given an open animation.

## Decisions

- **Bookmark floor.** `recordedTitle` already treats missing and `""` as the same and keeps a title of spaces. The drop floor has to match that, or the two bookmarks of one file retire each other's drops. Placement keys still omit the title, so two bookmarks that share a creation time do not retire each other through that other key.
- **Custom tasks.** The empty box is composed into the transaction CodeMirror built (`amending`), so one undo removes the new item. History does not join a `userEvent: "input"` with the next key, which is why a second dispatch would have been a second undo step. The box test uses `/\s/`, so U+00A0 is not a task state (SE). `[ ]` and `[x]` stay on CodeMirror's path. `press()` in `config.test.ts` treats `[` `]` as selection markers, so those cases call the Enter command directly.
- **Properties paste.** The note's paste event would insert into the focused editor. The property command only wants the text, then merges YAML the way it already did. A failed system read still returns without changing the note.
- **Fences.** The quote-aware reader is the one from 9ad006f9. TH had left quotes as text so a fence in a quote was rewritten. Restoring quote depth puts that fence back in code. List fences, which TI fixed, stay.

## Regression tests

Each product fix has a test that failed on the old behavior and passes here.

- `settings/obsidianStore.test.ts`: drop the untitled bookmark, then the one titled `"   "`. Both leave the list. Reset the file to both items and replay an unrelated move: both come back, and the in-memory list stays empty. With `trim()` restored, the second drop cancels the first and both bookmarks are still in the list.
- `editor/config.test.ts`: Enter in Reading view leaves a list, a quote and a task. Enter after `- [/]`, `- [-]` and `- [>]` inserts `- [ ] `. Enter after `- [\u00a0]` stays a bullet.
- `links/internal.test.ts`: `> ``` / > [[Old]] / > ``` `, and the same fence under a list item inside a quote, are kept; a link outside the fence is rewritten. An unclosed fence does not protect the next line.
- `scripts/test-s1208-tk.mjs` (in `npm test` after `test-s1208-tj.mjs`): real clicks and keys in headless Chromium. F2 on a folder renames the folder; F2 in the note renames `.inline-title`. Property Paste with `readText` refusing and the mock system clipboard set adds `tags` and `status: open` and keeps the body. Ctrl+E then Enter leaves the list and the quote.
- `bases/edge.test.ts`: the 50 ms ceiling is a ratio against the unsorted select. The first and last rows are still asserted. This one is a flake fix, not a product change.

## In the real app, after the fixes

Keys, clicks, right-clicks and one drag, on the private socket:

- F2 on the Notes folder selected the folder name; Escape cancelled; F2 in the note selected the inline title.
- Rename of Alpha, accepted with Enter: both windows, both bookmarks, the base and the canvas file card followed. The fenced `[[Alpha]]` in Beta stayed. The canvas text card and the drawing text stayed too (finding 7).
- Daily note from the template, find/replace of "first task", Reading view then Enter (file unchanged), Export to PDF, property Paste from `wl-copy`, Enter on `- [/] already going`.
- Shared.md in two windows: an outside append showed in both; typing in the pop-out saved onto that line.
- Quick switcher to the canvas and the drawing. File-menu right-click opened at once. Drag of Beta onto Inbox moved the file.
- Quit and start restored the daily note, the drawing tab, the file tree and backlinks.

The spaces-only bookmark title has no control in the window. That case is the unit test only.

## Size

Source and tests against a73fe935, not counting this file or the findings: 12 files, 298 lines added, 26 removed.

## Left for later

See the end of the findings. The largest one the day confirmed: a rename updates a canvas file card and does not update a wikilink in a canvas text card or in a drawing's text.
