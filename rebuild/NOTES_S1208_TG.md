# S1208 TG notes: a real-app day on daily notes, bookmarks, PDFs, math, code and folding

Branch `rebuild/s1208-tg` from main 36f4cb21. Findings, ranked, with steps: `S1208_TG_FINDINGS.md`.

## How the day was run
- Private headless sway, real input through `scripts/rw-day/in.sh` (`ROUND=tg`), the page read through SH's probe on this round's own
  Vite server. Vault `/tmp/grove-s1208-tg-vault`, with a pristine copy beside it for diffs.
- The first part ran on a debug build of main 9b959057 (its Rust differs from 36f4cb21 by one test), while the gate was busy, with this
  worktree's frontend. PDF pages and keys, Kanban lists and the last checks ran on this worktree's own debug build
  (`/mnt/build/cargo/grove-s1208-tg`, dev URL :1499).
- Obsidian ran offline (no network namespace) on a copy of the vault in the same private session, to see what it does.

## Changes
| Findings | Files | What |
|---|---|---|
| 1 | `settings/dateFormat.ts` | The rest of Moment's tokens; ready-made formats are written out first; the day of the year names a day |
| 2 | `editor/config.ts` | `fenceTyping`, before CodeMirror's bracket pairing |
| 3 | `editor/editor.ts` | `newlineAsIndented` around CodeMirror's Enter |
| 4, 7 | `lockdown.rs`, `pdfPlace.ts` (new), `workspace.ts`, `pane.ts`, `embeds.ts` | `PDF_FRAME_SCRIPT` in WebKit's viewer; `listenToPdfFrames`; `pdfPlace`; a registered blob may be opened at a `#page` |
| 5, 6 | `settings/bookmarkTree.ts` (new), `bookmarks.ts`, `shell/bookmarksView.ts` (new, out of `sidebar.ts`), `settings/obsidian.ts`, `appCommands.ts` | Four new bookmark edits, replayed on the file as it is when written, as the old three are |
| 8 | `editorHost.ts` | No note without its template |
| 9, 10, 12 | `editor/foldMemory.ts` (new), `noteEditors.ts`, `editor/fold.ts`, `editor.css` | Folds per vault in the webview's storage, as places in the text with its length |
| 11 | `editor/mathSyntax.ts`, `editor/blocks.ts` | A formula block under a list item, up to where the item ends |
| 13 | `edit.rs`, `props.rs`, `propertyEdit.ts`, `frontmatter.ts` | `typed_items` / `typedItems`, checked by the shared fixtures |
| 14-16 | `calendarView.ts`, `sidebar.ts` | Today is looked at every half minute; a saved file's own row moves; auto-reveal is stored |

No new packages or crates. Not touched: `format.ts`, `config.test.ts`, `vaultWrite.ts`, `handoffStore.ts`, `dateTyping.ts`, `bases/cells.ts`.

## Things a reviewer may ask
- **The script in the viewer** is given to every frame by Tauri and returns at once unless the frame is `webkit-pdfjs-viewer:`. It passes on
  only presses with Ctrl, Alt or an F key that the viewer has no use for. The page takes them only from a PDF frame it made, and
  runs them as hotkeys; it answers nothing but the page to open at. The navigation guard still refuses every blob not registered.
- **`pdfFrame.ts` is unchanged.** The offline audit holds it to a fixed list of statements, so all of this is in `pdfPlace.ts`.
- **A PDF embed without a page opens at page 1.** The viewer keeps one place per file, so once pages worked, a plain embed opened
  where the embed below it was. A PDF's own tab still opens where it was left.
- **Folds are not in the vault.** Obsidian keeps them in its own storage too, so there is no file of its to share.
- **A new number in a list** is written as a number only when all the list's items are; otherwise it is text, as before.
- **An unclosed `$$` under a list item** makes the item's lines up to the next blank line plain text until it is closed, as at the top level.

## Tests
All through gheavy.
- **`scripts/test-s1208-tg.mjs`** (new, in `npm test`): real CDP keys, clicks and drags on the mock vault, for findings 2, 3, 5 and 7-12,
  14-16, and the page's half of 4. With 36f4cb21's sources at least one check fails for each of them.
- **Unit tests** for 1, 3, 5, 6, 7, 9, 11, and five new shared fixtures for 13, run by TypeScript and Rust. Each new test of a fix fails on
  36f4cb21, but for the two new modules' own files, which cannot load there. The Rust side was not run on the old code: the
  five fixtures were seen failing there in TypeScript only.
- **Changed expectations**, each because the behaviour changed on purpose:
  - `mathSyntax.test.ts`: "math in a list … is not a block" now is one; in a quote it still is not.
  - `test-settings-import.mjs`: makes the imported template first, as no daily note is made without it.
  - `test-pdf.mjs`: reads the blob's address without the `#page=1` after it.
- **Checks:**
  - `tsc`, `vite build`, `cargo build`: pass. `cargo test`: 435 passed, 8 ignored.
  - `vitest`: 2398 of 2398 on the last run. The two runs before it had one failure each, the same one: `config.test.ts`, "Enter with
    several carets keeps a nonbreaking space…", the clock flake in TC's notes.
  - The full `npm test` list, each command alone: 146 of 152 passed. Two failures were this round's (the frame audit and
    `test-settings-import`) and are fixed. **The whole list was not run again after that.** Run again and passing: the frame and offline
    audits, settings-import, pdf, embed-typing, reading-blocks, s1208-ru, s1208-sa, daily-notes, calendar, s1208-tg.
  - The other four fail at the same check on 36f4cb21's sources: `test-r27a` (status bar cluster), `test-r27g` (pill style),
    `test-math` (KaTeX fonts loaded) and `test-canvas-notes` (`@codemirror/state` does not resolve in the page). With `CHECK_SOFT=1`
    every other check in the first three passes, on both. `test-canvas-notes` stops there, so its later checks were not run.

## Net change
App source without tests, against 36f4cb21: +1085 −131 over 31 files, of which Rust +130 −14 over 3.

## Known limits
See "Logged, not fixed" in the findings. The calendar past midnight was not seen in the real app.
