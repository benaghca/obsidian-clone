# S1208 TH notes

The round brief is `rebuild/S1208_TH_TASK.md`. The findings, ranked, with steps and Obsidian comparisons, are in `rebuild/S1208_TH_FINDINGS.md`; the numbers below are theirs. The base is cf9a999f, local main with SX merged.

## Setup

- **App:** the real Tauri debug build. The day and the first re-checks used SX's binary (`/mnt/build/cargo/grove-s1208-sq`) with its page served from this worktree. This branch's own build (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-th`, `cargo build --offline`) was used for the final re-check. That target dir began as a copy of TD's. No `src-tauri` file is changed.
- **Display:** a private headless sway (1600x1000, its own socket under /tmp/grove-s1208-th-run). Input was real keys, clicks, right-clicks and pointer moves.
- **Vault:** /tmp/grove-s1208-th-vault, from `scripts/sb-day-vault.mjs` (298 files), plus `Inbox/TH *.md` and media made with ffmpeg.
- **Obsidian 1.15.1:** offline, scratch home, on a copy of the vault.

## Changes

| # | What | Where |
|---|------|-------|
| 1 | A link whose pipe is written `\|` follows a rename | `links/internal.ts` (`WIKILINK`), `mock/backend.ts` |
| 2 | Line and block commands are not offered in a table cell; Ctrl+D clears it; Move line moves the row | `appCommands.ts`, `editor/tables.ts` (`inDrawnTable`, `clearCell`) |
| 3 | The right-click menu's Cut, Copy, Paste and Select all act on the cell | `shell/menus.ts`, `editor/tables.ts` (`cellEditor`) |
| 4 | Ctrl+L and the list, heading and quote commands keep a line's quote, number and task box | `editor/format.ts` |
| 5, 14 | A callout keeps its open state through edits; a click in it lands on the character clicked | `editor/callouts.ts`, `editor/blocks.ts`, `editor/render.ts` (`textPosAt`) |
| 6 | A right-click or the Menu key in a cell keeps the selection | `editor/tables.ts` |
| 7 | Blank lines around an inserted table, callout or rule where needed | `editor/format.ts` (`insertBlock`) |
| 8, 12 | Sized pictures and aliases in cells; custom task states. TD's hunks, word for word | `editor/syntax.ts`, `editor/livePreview.ts` |
| 9 | A player keeps playing behind another tab and when scrolled out of view | `shell/pane.ts`, `editor/embeds.ts` (`Players`), `styles/blocks.css` |
| 10 | File commands and Rename work on an open picture, player or PDF | `appCommands.ts`, `shell/menus.ts` |
| 11 | Hotkeys work after a click on a player's controls | `media.ts` (`keepHotkeys`) |
| 13 | Sort by column sorts numbers as numbers | `editor/tables.ts` |
| 15 | A picture's tab follows changes and deletion on disk | `shell/pane.ts` |

Net source change: +353 −130 in 15 files (+223), comments included; about 33 of the added lines are TD's hunks. Tests add +372 −2: 321 in the new `scripts/test-s1208-th.mjs`, 50 in two unit-test files, one `package.json` entry.

## Before and after

| Action | cf9a999f | Now |
|---|---|---|
| Rename `Levain`, linked as `[[Levain\|bread]]` in a table | link keeps the old name | `[[Sourdough\|bread]]` |
| Ctrl+L in a cell | `- [ ] \| Eggs \| 12 \|` | the note is unchanged |
| Ctrl+D in a header cell | header line deleted, table gone | the cell is cleared |
| Ctrl+L on `> - [ ] task` | `- [ ] - [ ] task` | `> - [x] task` |
| Ctrl+L on `1. [ ] task` | `- [ ] [ ] task` | `1. [x] task` |
| Sort 9, 10, 100 by column | 10, 100, 9 | 9, 10, 100 |
| Horizontal rule under a line of text | the text becomes a heading | blank line, then the rule |
| Tick a task in an opened `[!tip]-` | the callout folds | it stays open |
| A playing recording, its tab put behind another | stops, back at 0:00 | plays on |
| Ctrl+T after a click on play | nothing | a new tab |

## Regression tests

| Test | cf9a999f | Now |
|------|----------|-----|
| `format.test.ts`, `internal.test.ts` | 5 fail | pass |
| `scripts/test-s1208-th.mjs` (real key, click and right-click events in headless Chromium) | 41 checks fail, 7 pass, then the run stops | 48 of 48 pass |

It is registered in `npm test` after `test-s1208-sx`. The old-code runs used a copy of cf9a999f under /tmp.

## Real-app re-checks

- **In this branch's own build:** renames through a table; Ctrl+L, Ctrl+D, right-click Cut and Paste, and sort in a table; Insert horizontal rule; Ctrl+L on custom and numbered tasks; an opened callout after a tick; a click in a nested callout.
- **In SX's binary with this branch's page:** the commands not offered in a cell; Move line; the Menu key; sized pictures in cells; F2, Rename and Make a copy on a picture; a picture's tab after its file changed and was deleted.
- **Not possible in the real app: 9 and 11.** WebKitGTK has no `gst-plugins-good` here, so nothing plays. Both were checked in headless Chromium only: 9 also with real MP3, WAV, OGG, MP4 and WebM files.

## Results

The full `npm test` chain and `tsc` were run once at the end, on 28f37692, one part at a time through gheavy and going on past failures: 139 parts, 135 passed. Vitest passed 2393 of 2393 tests in 153 files. The four failures are the ones already known on main:

- test-r27a ("status bar is a right-hand cluster")
- test-r27g ("pills are 13px normal text…")
- test-canvas-notes (`@codemirror/state` module specifier)
- test-math ("KaTeX fonts are loaded from the app itself")

Only this file was added after that run. The tracked screenshots it rewrote were restored.

## Known gaps

- **A. Enter in Reading view splits a list item or quote and saves it.** This is data loss, and is on main now. The code is TD's and TE's; the findings have the steps and a suggested one-line fix.
- **B–E:** Enter after a custom task gives a plain bullet (TE); a canvas text card's embed is not updated by a rename (TF); Tab in a 300-row table takes 76–103 ms in the debug build; typing right after a table command shares its undo step.
- **Playback in the real app is untested** (above), and so is 11 on Windows.

## Merging

- `syntax.ts` and `livePreview.ts` carry the same hunks as `rebuild/s1208-td`, so they should merge without conflict.
- `shell/menus.ts`, `appCommands.ts`, `shell/pane.ts` and `editor/embeds.ts` are the likely places to meet other open rounds.
