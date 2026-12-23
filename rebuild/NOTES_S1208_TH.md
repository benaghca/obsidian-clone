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
| 13 | Sort by column orders runs of digits by value (`Intl.Collator`, `numeric: true`): whole numbers sort right; 1.2 comes before 1.10, and -2 before -10 | `editor/tables.ts` |
| 15 | A picture's tab follows changes and deletion on disk | `shell/pane.ts` |

Net source change, review r1 included: +462 −173 in 15 files (+289), comments included; about 33 of the added lines are TD's hunks. Tests add +502 −2: 451 in the new `scripts/test-s1208-th.mjs`, 50 in two unit-test files, one `package.json` entry.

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
| `scripts/test-s1208-th.mjs` (real key, click and right-click events in headless Chromium) | 41 checks fail, 7 pass, then the run stops (the 48 checks before review r1) | 69 of 69 pass |

It is registered in `npm test` after `test-s1208-sx`. The old-code runs used a copy of cf9a999f under /tmp.

## Real-app re-checks

- **In this branch's own build:** renames through a table; Ctrl+L, Ctrl+D, right-click Cut and Paste, and sort in a table; Insert horizontal rule; Ctrl+L on custom and numbered tasks; an opened callout after a tick; a click in a nested callout.
- **In SX's binary with this branch's page:** the commands not offered in a cell; Move line; the Menu key; sized pictures in cells; F2, Rename and Make a copy on a picture; a picture's tab after its file changed and was deleted.
- **Not possible in the real app: 9 and 11.** WebKitGTK has no `gst-plugins-good` here, so nothing plays. Both were checked in headless Chromium only: 9 also with real MP3, WAV, OGG, MP4 and WebM files.

## Results

These are the results before review r1; its own are below. The full `npm test` chain and `tsc` were run once at the end, on 28f37692, one part at a time through gheavy and going on past failures: 139 parts, 135 passed. Vitest passed 2393 of 2393 tests in 153 files. The four failures are the ones already known on main:

- test-r27a ("status bar is a right-hand cluster")
- test-r27g ("pills are 13px normal text…")
- test-canvas-notes (`@codemirror/state` module specifier)
- test-math ("KaTeX fonts are loaded from the app itself")

Only this file was added after that run. The tracked screenshots it rewrote were restored.

## Known gaps

- **A. Enter in Reading view splits a list item or quote and saves it.** This is data loss, and is on main now. The code is TD's and TE's; the findings have the steps and a suggested one-line fix.
- **B–F:** Enter after a custom task gives a plain bullet (TE); a canvas text card's embed is not updated by a rename (TF); Tab in a 300-row table takes 76–103 ms in the debug build; typing right after a table command shares its undo step; a table can stay painted as selected (on main too).
- **Playback in the real app is untested** (above), and so is 11 on Windows.

## Review r1 fixes

1. **Late menu paste.** The cell editor's dispatch does nothing once its cell was left (`tables.ts`). Before, a paste whose clipboard answered late wrote into the cell clicked meanwhile, or threw when the table had been left. The late text is dropped, not put in the old cell.
2. **The same recording embedded twice.** A player is now apart from its embed's drawing (`Player` and `Slot` in `embeds.ts`). After each redraw, every playing one is put where its own embed is, by the mapped place in the note. CodeMirror can also give one embed's DOM to an equal one within a single update. A check only where a player is taken back would miss that, so the place is checked after every redraw. Only playing players are tracked: a paused one can still lose its place on scrolling away, as before TH.
3. **Nested callout folds.** They are kept by their place in the outermost callout's text and mapped through each edit (`keepFolds` in `blocks.ts`, `place` in `callouts.ts`). A deleted callout takes its fold with it.
4. **Hover and drag.** The browser test now presses, moves with the button held and releases over a cell's text, then does a right-click Cut and an undo. It reads the opacity of the table's "Edit this block" before and during hover, and clicks it.
5. **Numeric sorting.** The claim is narrowed in the table above and in the findings.

**Tests.** `test-s1208-th.mjs` has 21 new checks. On 8a933df3, 6 of them fail: the late paste (3), the nested folds (2), and the second embed taking the first's player (1). The checks for hover, drag, a straight jump to the second embed and deleting each embed also pass there, so they are coverage, not proof of a fix. On the fixed code:

- `tsc` is clean, and all 69 checks pass.
- Vitest passes 2393 of 2393.
- 26 related browser suites pass: tables, callouts, embeds, media, paste, reading, PDF, tabs, canvas cards and the day runs.
- The full chain was not run again.

**Real app** (this branch's build, private sway):

- A drag over `oat ` in a cell selected it. A right-click kept it, Cut removed it, and one Ctrl+Z brought it back.
- Paste as plain text from a cell's menu went into that cell.
- "Edit this block" was hidden until the pointer was on the table, and a click showed the source.
- With one of two nested callouts opened, text typed above them and undone left one open and the other folded.
- Not re-checked there: the late paste, since the clipboard can't be delayed by hand, and playback. WebKitGTK still has no `gst-plugins-good` here, so 9 and 11 remain checked in Chromium only.

## Merging

- `syntax.ts` and `livePreview.ts` carry the same hunks as `rebuild/s1208-td`, so they should merge without conflict.
- `shell/menus.ts`, `appCommands.ts`, `shell/pane.ts` and `editor/embeds.ts` are the likely places to meet other open rounds.
