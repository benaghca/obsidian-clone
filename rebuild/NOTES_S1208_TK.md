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
| 3 fence inside a quote | `links/internal.ts` | `fenceReader` tracks quote depth again. A nested quote keeps the list item around it (r2). A quote marker is checked against that list before an open fence continues (r3). A tab keeps the columns a list did not use, so a nested fence indented with that tab stays code (r4) |
| 4 F2 on a folder | `shell/sidebar.ts`, `appCommands.ts` | a folder click focuses the file list; F2 renames that row, including when no file is open (r2) |
| 5 property Paste | `editor/properties.ts` | if `navigator.clipboard.readText` throws, `api.readClipboardText()`. A late answer writes only the note that asked, and only while it is writable (r2) |
| 6 custom task Enter | `editor/config.ts` | `- [/]` and the other non-space, non-`x` boxes continue as `- [ ] `, in the same transaction |
| 8 sort timing | `bases/edge.test.ts` | median of 7 against an unsorted select, plus the order asserts |

No new crates or packages. Files stay in Obsidian's formats. Menus were left instant; nothing was given an open animation.

## Decisions

- **Bookmark floor.** `recordedTitle` already treats missing and `""` as the same and keeps a title of spaces. The drop floor has to match that, or the two bookmarks of one file retire each other's drops. Placement keys still omit the title, so two bookmarks that share a creation time do not retire each other through that other key.
- **Custom tasks.** The empty box is composed into the transaction CodeMirror built (`amending`), so one undo removes the new item. History does not join a `userEvent: "input"` with the next key, which is why a second dispatch would have been a second undo step. The box test uses `/\s/`, so U+00A0 is not a task state (SE). `[ ]` and `[x]` stay on CodeMirror's path. `press()` in `config.test.ts` treats `[` `]` as selection markers, so those cases call the Enter command directly.
- **Properties paste.** The note's paste event would insert into the focused editor. The property command only wants the text, then merges YAML the way it already did. A failed system read still returns without changing the note. The editor view is reused for the next note, so the paste remembers the note and its read-only state before either clipboard read and writes only if that same note is still on screen and still writable (r2). Otherwise it drops the text.
- **F2.** The command runs when the file list has the keyboard on a row, or a file is open. An empty tab no longer swallows F2 on a folder (r2).
- **Fences.** The quote-aware reader is the one from 9ad006f9. TH had left quotes as text so a fence in a quote was rewritten. Restoring quote depth puts that fence back in code. List fences, which TI fixed, stay. A quotation nested in a list item no longer clears that item: a fence after the quotation, still indented with the item, stays code (r2). A quote marker that is not indented into the item ends the item, so a fence of four spaces after that quote is indented code and its link follows. A fence continues only while every quote and list item open when it started still continues. Those containers are read outside in, so the marker is checked against the list around it before the fence is allowed to go on: a marker that has stepped out of the item ends the item and the fence, and the line is read again, so it can open a fence of its own (r3). A new quote, list or fence is at most three columns from the container's edge. A quote already open continues when `>` is the first non-space, however far in, which is how the editor's Markdown parser keeps the block. A tab after `>` is indent when the quote opens and is the optional space when it continues, and that tab counts as the columns it actually spans. A tab the outer item only partly needs is not used up: the cursor stays on it, and the columns left still satisfy the inner item and the fence (r4). Obsidian's own list indent is a tab, so one tab is enough for an item at column 2 and an item at column 4.

## Regression tests

Each product fix has a test that failed on the old behavior and passes here.

- `settings/obsidianStore.test.ts`: drop the untitled bookmark, then the one titled `"   "`. Both leave the list. Reset the file to both items and replay an unrelated move: both come back, and the in-memory list stays empty. With `trim()` restored, the second drop cancels the first and both bookmarks are still in the list.
- `editor/config.test.ts`: Enter in Reading view leaves a list, a quote and a task. Enter after `- [/]`, `- [-]` and `- [>]` inserts `- [ ] `. Enter after `- [\u00a0]` stays a bullet. That nonbreaking-space case is in the custom-task test, which calls Enter directly because `press()` treats `[` `]` as a selection.
- `links/internal.test.ts`: `> ``` / > [[Old]] / > ``` `, and the same fence under a list item inside a quote, are kept; a link outside the fence is rewritten. An unclosed fence does not protect the next line. A fence in a list item after a nested quote stays, including an ordered item and a quote inside a list inside a quote. A quote at the margin ends the item, and four spaces after it is not a fence. A quoted fence ends when its marker leaves the enclosing list, and that line can open a new fence. A table covers both nestings, ordered and nested lists, closed and unclosed fences, tilde fences, lazy lines, and indented and unindented markers. Each of those rows is repeated with tabs and with a space in front of a tab, and checked against the editor's Markdown parser. A tab that lands on column four keeps `[[Old]]` inside a nested list fence; the same tab plus two spaces is past the three columns a fence may have, so that link follows (r4).
- `scripts/test-s1208-tk.mjs` (in `npm test` after `test-s1208-tj.mjs`): real clicks and keys in headless Chromium. F2 on a folder renames the folder; F2 in the note renames `.inline-title`. With an empty tab active, F2 on a folder renames it on disk. Property Paste with `readText` refusing and the mock system clipboard set adds `tags` and `status: open` and keeps the body. The same read, held until another note is open or until Reading view is on, changes neither note. Ctrl+E, then Enter with the caret in the list and again in the quote, leaves both lines.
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

Source and tests against a73fe935, not counting this file, the findings or the task brief: 13 files, 610 lines added, 43 removed.

## Left for later

See the end of the findings. The largest one the day confirmed: a rename updates a canvas file card and does not update a wikilink in a canvas text card or in a drawing's text.

## Review r2

Three fixes on `b8afc6e5`, checked again in headless Chromium with clicks and keys (`scripts/test-s1208-tk.mjs`):

- Property Paste remembers the note and whether it was writable before the clipboard answers. Switching notes, or turning on Reading view, while `read_clipboard_text` is held drops the paste.
- F2 renames a folder when the active tab is empty. The browser test clicks the folder, types the new name, and checks the folder on disk.
- A list item keeps its content column across a nested quotation, so a fence after that quotation is still code. The rename tests cover the reviewer's example, an ordered list, a quote inside a list inside a quote, a quote that ends before the fence, and a quote at the margin that ends the item.

The custom-task test now asserts Enter after `- [\u00a0]` stays a bullet. The Reading-view check puts the caret in the list and in the quote before Enter.

## Review r3

One fix on `f5ba600c`:

- An open fence checks the list around a quote marker before it continues. When the marker is no longer indented into the item, the item and the fence end, and the link on that line follows. The same line can open a new fence. The rename tests name that case and sweep the nesting variants against the editor's Markdown parser.

## Review r4

One fix on `5315d9fa`:

- A tab is columns. Matching an outer list item stops inside the tab when the item's content column falls short of the tab stop, and the columns left still count for the inner item, for a quote, and for a fence. The reviewer's nested list (`- outer` / `  - ``` ` / a tab / `[[Old]]`) stays code. A tab that leaves the fence four or more columns in does not. The nesting table is repeated with a tab, and with a space before a tab, for every row.
