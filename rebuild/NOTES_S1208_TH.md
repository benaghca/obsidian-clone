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
| 16 | A long table keeps the cell in view instead of jumping to its end (review r2) | `editor/tables.ts` (`cellInView`) |
| 17 | A recording in a table can be played (review r2) | `editor/tables.ts`, `styles/blocks.css` |

Net source change, reviews r1 to r8 included: +691 −200 in 16 files (+491), comments included; about 33 of the added lines are TD's hunks. Tests add +925 −2: 874 in the new `scripts/test-s1208-th.mjs`, 50 in two unit-test files, one `package.json` entry.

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

`format.test.ts` and `internal.test.ts`: 5 tests fail on cf9a999f and pass now.

`scripts/test-s1208-th.mjs` sends real keys, clicks and right-clicks in headless Chromium. It is in `npm test` after `test-s1208-sx`. The last completed browser run was r8 with 167 checks. The nested fixture added four more checks afterward. The 25 of review r4 were run on 52521456, the 21 of review r5 on 535b0431, the 2 of review r6 on 4815a136, the 16 of review r7 on 9e429b45, and the 7 of review r8 on 062b4d44 only (see there). The 96 checks of review r3 were run in full on every earlier commit of this round, each from its own copy under /tmp with `CHECK_SOFT=1`:

| Commit | Pass | Fail | What fails there that the next commit fixed |
|---|---|---|---|
| cf9a999f (main, the baseline) | 18 | 78 | findings 1–15 |
| 8a933df3 (before review r1) | 70 | 26 | the late paste after leaving a cell (3); nested callout folds (2); the second embed of a recording (1) |
| b5f35490 (before r2) | 76 | 20 | the late clipboard in the same cell (4); a long table's menu (1 of 4), its scrolling, an item chosen at once, and undoing the re-pad (2); fencing (4); a recording in a table |
| 4bd0d89d (before r3) | 90 | 6 | the menus with a long table's cell open (3); a player pressed while a cell is open (1), or after typing above it (2) |
| 52521456 (r3) | 96 | 0 | |

- 15 checks pass on all of them. They are coverage, not proof of a fix: a drag over a cell's text, "Edit this block" on hover, seeking, leaving the note, for example.
- Four checks, a paste after an earlier cell grew or shrank, fail on cf9a999f for another reason (the menu's Paste did not go to the cell at all) and pass on the commits after it. See review r3, 1.

## Real app: what has been checked

The real Tauri debug build in the private headless sway, by the revision last checked. This list replaces the one each review had.

| Revision | Checked |
|---|---|
| Now (r8) | The menu on the strip under a table in an embed in a callout, Paste as plain text there, and one undo |
| r7 | The menu of a table in an embed in a callout, Paste as plain text there, and one undo |
| r6 | The menu of a table embedded at the end of a short note, and Paste as plain text there |
| r5 | Paste as plain text in a callout's table, in a cell its row is too short for, with and without a closing pipe, and one undo |
| r4 | The menu of a cell its row is too short for, with and without a closing pipe: opening it, Paste, one undo, typing, leaving. A held Cut and paste answered after another cell was right-clicked |
| r3 | Menus with a long table's cell open; paste after an earlier cell grew and shrank; late fallback Cut, five cases; scrolling in a long table; the cell of a recording |
| r3, before the last speed-up (`eq` in `render.ts`) | Tables in canvas cards: in a 96 px card the `[[` menu shows under the cell; in a taller one a click and typing keep the cell in view, and Tab goes to the table's end (finding D) |
| r2 | Late Paste as plain text: the same cell, another cell, the text below, and nothing touched. Ctrl+T, Ctrl+W and F2 with a recording's tab clicked |
| r1 | A drag in a cell, right-click Cut, undo; "Edit this block" on hover; folds of nested callouts |
| 28f37692 | Renames through a table; Ctrl+L, Ctrl+D, Cut, Paste and sort in a table; Insert horizontal rule; custom and numbered tasks; an opened callout after a tick; a click in a nested callout |
| SX's binary with this branch's page | Commands not offered in a cell; Move line; the Menu key; sized pictures in cells; F2, Rename and Make a copy on a picture; a picture's tab after its file changed and was deleted |

**Playback can't be tested in the real app on this machine.** WebKitGTK plays through GStreamer, and `gst-plugins-good` is not installed (`wavparse` and `autoaudiosink` are missing). Nothing was installed for this. Grove shows a message in the player's place, in a table cell too, so no player is ever drawn. These are proved in headless Chromium only, with real clicks on the player's own controls:

- play, pause, and seeking by a click on the timeline
- hotkeys after a click on play and on the timeline
- playing on behind another tab, and when scrolled away and back
- stopping when the tab is closed, the embed is deleted or fenced, or the note is left; undoing the fence
- a player in a narrow table column, with a cell of that table open, and after typing above it

A real MP3, WAV, OGG, MP4 and WebM were played in Chromium for 9. What remains open is all of this in WebKitGTK with the plugins, and 11 on Windows.

## Results

These are the results before review r1; each review's own are below. The full `npm test` chain and `tsc` were run once at the end, on 28f37692, one part at a time through gheavy and going on past failures: 139 parts, 135 passed. Vitest passed 2393 of 2393 tests in 153 files. The four failures are the ones already known on main:

- test-r27a ("status bar is a right-hand cluster")
- test-r27g ("pills are 13px normal text…")
- test-canvas-notes (`@codemirror/state` module specifier)
- test-math ("KaTeX fonts are loaded from the app itself")

Only this file was added after that run. The tracked screenshots it rewrote were restored.

## Known gaps

- **A. Enter in Reading view splits a list item or quote and saves it.** This is data loss, and is on main now. The code is TD's and TE's; the findings have the steps and a suggested one-line fix.
- **G. The menu's Paste and Ctrl+Shift+V do nothing with text from another program**, in the real app on Linux (TE). Ctrl+V works. Found in the review r2 re-check; the findings have the cause.
- **B–F:** Enter after a custom task gives a plain bullet (TE); a canvas text card's embed is not updated by a rename (TF); Tab in a 300-row table takes 76–103 ms in the debug build; typing right after a table command shares its undo step; a table can stay painted as selected (on main too).
- **Playback in the real app is untested**, and so is 11 on Windows (see "Real app" above).
- **H. Two `[[` lists at once in a canvas card's table** (TE or TF). On cf9a999f too.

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

## Review r2 fixes

1. **Late clipboard, same cell.** `paste` and `copySelection` keep the text and selection they began with, and do nothing if either has changed when the clipboard answers (`untouched` in `clipboard.ts`). This holds in the note's own text too.
2. **Menu of a cell in a long table.** A right-click on another cell now only moves the note's caret. The table is drawn again once the menu has been painted, or at once if a menu item needs the cell (`opening`, `afterPaint` in `tables.ts`).
3. **Fenced embed.** A playing recording goes on only while the parsed note still has an embed at its place (`Players.there` in `embeds.ts`). Scrolled out of view, it is still one; in a code fence, it is not. Undoing the fence brings back a player that is not playing. Text the parser has not reached yet counts as an embed until it has. So typing an unclosed fence above a playing recording stops it.
4. **Real app:** above.
5. **The typed "7".** Each case asserts the exact note: `| 97   |` in the other cell, `Be7low` under the table.

Two older faults turned up on the way and are fixed, since the new checks ran into them: 16 and 17 in the table above. The first version of 16 also changed canvas cards, and `test-table-links` caught it: in a short card the `[[` menu ended up out of view. Cards now scroll as they did before.

**Tests.** `test-s1208-th.mjs` has 14 new checks, 83 in all. On b5f35490, 11 of the 83 fail: the late paste and the late Cut, the long table's menu (3), staying in view (1), fencing and its undo (4), and the recording in a table (1). The other three pass there too: a recording in a callout, a click on a player's timeline, and leaving the note.

| Long table, 300 rows by 6 columns | b5f35490 | Now |
|---|---|---|
| Changes to the table before the menu's first frame (Chromium) | 6621 | 0 |
| Right-click to menu seen on screen (real app, debug build), no cell of the table open | 85–102 ms | 5–23 ms |

These were counted from the `contextmenu` event. With a cell already open, the press before it drew the table again, which this missed; see review r3, 3.

- `tsc` is clean.
- The full `npm test` chain was run once, before the last edits: 139 parts, 7 failed. Four are the ones known on main (above). `test-table-links` and the table recording were real, and are fixed. `test-reading-blocks` stopped because its browser did not start in time.
- After the last edits (cards left out of 16; the player's width) the TH test passes, and `test-table-links` and `test-reading-blocks` each pass twice. So do Vitest (2393 of 2393) and 13 related suites: canvas, reading, embeds, paste and the SX, SY, TB and TC rounds. The full chain was not run again.

## Review r3 fixes

1. **Right-click after typing in an earlier cell.** Typing in the open cell draws no other cell again, so what is after it has moved by what the table grew or shrank. `painted.home` now says so, and the right-click clamps to the cell's present end. On 4bd0d89d itself the fault did not show: pressing the right button took the keyboard from the open cell, which drew the table again before the menu came. Fix 3 takes that redraw away, so the fault would have appeared. With fix 3 and without this one, the four paste checks fail as the review describes (`ZZmilk` for `miZZlk`).
2. **A recording and its controls.** The same mapping keeps the player in its slot. On 4bd0d89d, typing above it left two players, the playing one hidden. Its controls had a second fault: with a cell open, a press on play or pause closed the cell and drew the table again, taking the player from under the press. The cell now stays open when the keyboard goes to a player in its table.
3. **Menus with a long table's cell open.** Neither the table being left nor the one pressed is drawn again before the menu is on screen: another cell of the same table, a second table, or the text. The re-pad on leaving is still written at the press, on purpose. The menu's items keep places in the note, which a later re-pad would shift, and undoing it has to put the caret back in the cell. That write was slow because comparing two tables wrote both out as JSON, many times per change. The texts are now compared first (`BlockWidget.eq`), which makes it about four times cheaper.
4. **Real app and baselines:** the two sections above. A check that the text changed under the same selection is added for the late paste and the late Cut.
5. **Notes:** the real-app checks are in one table, by revision.

| A 300-row table's cell open and typed in; press to menu seen on screen (real app, debug build, 3 runs) | 4bd0d89d | Now |
|---|---|---|
| Another cell of it | 102–103 ms | 23 ms |
| A second table, the long one re-padded | 232–264 ms | 39–42 ms |
| The text, the long one re-padded | 216–245 ms | 23–39 ms |

In Chromium, 13,233 changes were made to the tables before the menu's first frame, and now none.

**How the late Cut was made in the real app:** the browser's own cut works there, so Grove's fallback is not normally reached. The test probe refused it and held back `writeText`'s answer. With nothing touched, the word is cut. With another word selected, another cell or the text below clicked, or the cell's text changed under the same selection, nothing is cut.

**Tests.** 13 new checks, 96 in all. `tsc` is clean. The full `npm test` chain on the final code, every part run even after a failure: 134 of 139 parts pass, vitest 2393/2393. Four of the five failures are the ones already known on main (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`). The fifth, `test-canvas-cards`, failed once at "Six on-screen link cards load a frame", which allows about one second for six web frames; rerun alone on the same code it passed 3 of 3, so it is recorded as intermittent (it fails on main too: see review r4).

## Review r4 fixes

**1. A Cut or paste answered as another cell is right-clicked.** Review r3 keeps the old cell's editor drawn until the menu is on screen, and it still took changes: the text went into the old cell and the caret back with it. Now it takes none from the right press on (`revoked` in `editor/tables.ts`), in the same table, for a second table or for the text. When it is drawn again does not matter, so the menu is as quick as before.

**2. The menu of a cell its row is too short for.** Such a cell is drawn but is not in the note. In `| one | two` its place was taken for the start of "two", so Paste made `| one | ZZtwo`, and "Delete column" deleted the wrong column. Two cells short, the text went into the first missing cell instead of the one clicked.
- The clicked row and column are now kept with the note text (`lackedCell`), and `tableAt` gives them to the menu, its row and column actions, and the cell's editor.
- Opening the menu changes nothing in the note. The first text pasted or typed writes the missing cells with it (`missingCell`, as a click in a callout's table does), so one Ctrl+Z takes back both, and the caret is still in that cell.
- A left click there is as it was: it writes the cell at once.

**3. The setup of the typing checks (nit).** The four paste checks and the two player checks now compare the whole note after the typing. The player checks also watch every other cell of the table, one unrelated to the player included, and allow no change in them while keys are typed.

**Tests.** 25 new checks, 121 in all. `tsc` is clean.

| Version | Pass | Fail |
|---|---|---|
| 52521456 | 98 | 23 |
| Now | 121 | 0 |

- The late Cut and paste (8 checks, 8 fail on 52521456) are answered from the `contextmenu` event itself, right after the table's handler. The result is read before that event's promises are done, so before any frame, and the old cell is checked to be still open then. The whole note, the caret's row and where typing goes are compared.
- The short rows (17 checks, 15 fail on 52521456): no closing pipe, a closing pipe, two cells short, no outer pipes; opening, Paste, undo, typing; and "Delete column". With a closing pipe and one cell short, opening and undo were already right.
- In the real app the held Cut and paste were answered some 300 ms after the right-click, not before the first frame: that moment is proved in Chromium only.

`npm run audit:offline` passes. The full `npm test` chain: 134 of 139 parts pass, vitest 2393/2393. The failures are the four known on main and `test-canvas-cards` again, at "Six on-screen link cards load a frame". That one is not this branch's: run ten times each, five of them with every core busy, it failed 4 times on main (cf9a999f) and once here.

## Review r5 fixes

**1. The menu in a table that is not the note's own lines.** A callout's table is drawn without the quote's prefixes and the title, and the menu added the table's own offsets to the callout's start. That was so for every cell, not only a missing one: Paste in a cell with text went into the title too.
- **In a callout:** the clicked row is found in its quoted line (`quotedRow` in `editor/tables.ts`, which the left click uses too), and checked to have the same text there. The caret goes to the character pressed, or to the cell.
- **A cell the row is too short for:** the menu's Paste writes the missing cells and the text, its pipes and line breaks escaped, as one change (`aimedPaste`). Title and prefixes are left alone, and one Ctrl+Z takes it back. Only the menu's Paste does so: the callout shows its source by then, and what is typed there, or pasted with Ctrl+V, goes where the caret is seen.
- **In an embedded file:** its table is not text of this note. The caret goes to the embed, as with a left click. Before, Paste went as many characters past the embed, and changed the note's own table under it.
- Left as it was: several lines pasted in a callout's cell that is there go into the source as they are, as with Ctrl+V.

**2. The typing check (nit).** The unrelated cell must also be the same element, still in its place in the table, after the typing.

**Tests.** 21 new checks, 142 in all. `tsc` is clean.

| Version | Pass | Fail |
|---|---|---|
| 535b0431 | 133 | 9 |
| Now | 142 | 0 |

- The nine: Paste in a missing cell (no closing pipe, a closing pipe, lines and pipes pasted, two cells short, a nested callout), in an empty cell and in a cell with text; the caret's place for an embedded table, and Paste there. Each compares the whole note (for the embedded table since review r6).
- The other twelve pass on 535b0431 too: that the right-click alone changes nothing, and that one undo takes the paste back, wherever it went.
- The nit's check passes there as well: it guards against a redraw that is not there.

`npm run audit:offline` passes. The full `npm test` chain: 134 of 139 parts pass, vitest 2393/2393. The five failures are those of review r4: four known on main, and `test-canvas-cards`, which fails now and then on main too.

## Review r6 fixes

**1. A right-click in an embedded table could throw.** Review r5 asked the note for the line at the cell's place before it knew whose text the table was. An embed's table can be longer than the note it is in: with only `Above` and the embed, that was position 52 of 24, a RangeError, and no menu at all.
- Whose text it is now comes first (the `contextmenu` handler in `editor/tables.ts`), and every position is worked out from the answer: the note's own table, a row of a callout, or, for another file's table, the embed's place and nothing else. The line is asked for only in the note's own table.
- **The other lookups in `tables.ts`, read through for the same fault.** None can throw so. They run only with a cell open, which only the note's own table has; or compare a slice, which stops at the note's end; or use a place `sourceSpan` or the syntax tree gave.
- Two uses of the table's own offsets in the same handler were wrong without throwing, and go with this: Reading view gave the menu such a place, and a callout's missing cell was kept as if the note's own table had it.

**2. The embedded paste check (nit)** compares the whole note, `ZZ` right before the embed, and the other file.

**Tests.** 2 new checks, 144 in all. `tsc` is clean.

| Version | Pass | Fail |
|---|---|---|
| 4815a136 | 142 | 2 |
| Now | 144 | 0 |

The two: the menu opens in the short note with no page error and the caret at the embed, and Paste goes right before the embed with the other file as it was. The stricter comparison of the nit passes on 4815a136 too. The Reading view place has no check of its own.

`npm run audit:offline` passes. The full `npm test` chain: 134 of 139 parts pass. Four failures are those known on main; `test-canvas-cards` passed this time. The fifth was vitest, 2391/2393: two speed limits missed by about 2 ms (sorting 10,000 rows, parsing a 5,000-element drawing). So vitest was run 25 times here and 25 times on main:

| | All 2393 pass | Fail in the other runs |
|---|---|---|
| This branch | 20 of 25 | "Enter with several carets" (2), "is quick on a long note" (3) |
| cf9a999f | 10 of 25 | the same two, and other speed limits |

The runs on main came first and may have met a busier machine, so this says only that these failures are not this branch's. The first is finding I.

## Review r7 fixes

**A table in an embed that is in a callout.** Another file's table has its place at the embed, and that place was asked of the editor. The editor drew the callout and knows only that, so it gave the callout's start: Paste made `ZZ> [!note] Keep`, and the callout was one no more.
- `hostPos` in `editor/render.ts` goes outward from the table to the first thing drawn from this note's own text, which its painter has the place of: the embed. Only when nothing around it was painted (an embed straight in the note) is the editor asked, whose answer is the embed then.
- The same holds in a nested callout, for an embed that itself embeds the file with the table, and for a table in a callout of the other file.
- **A left click** in such a table had the same fallback, so what was typed next went before the callout's `>`. It uses `hostPos` too.

**Tests.** 16 new checks, 160 in all: for each of the four, the menu with no page error and the caret at the embed; the whole note after Paste, and the other file; one undo; a left click. `tsc` is clean.

| Version | Pass | Fail |
|---|---|---|
| 9e429b45 | 148 | 12 |
| Now | 160 | 0 |

The four undo checks pass on 9e429b45 too: one undo took the paste back, wherever it went.

`npm run audit:offline` passes. The full `npm test` chain: 135 of 139 parts pass, vitest 2393/2393. The four failures are those known on main.

## Review r8 fixes

**1. A right-click beside the cells.** The table's widget has a strip of 16 px around it. A press there is on no cell, and that was taken for the note's own table, so its place was the editor's: the callout's start again, and Paste broke the callout.
- No cell is now the first cell, as for a left click, unless the table is the note's own. For another file's table that is the embed (`hostPos`); a cell's offsets are used only when its row is found in this note.
- **A callout's own table** had the same fault on its strip. Paste goes into its first cell.
- **"Edit this block"** on a callout's own table put the caret before the callout's `>`, where what was typed next broke it. It is at the table's first line now, after the prefix. (A table in an embed shows no such button.)

**2. The files of the nested cases (nit).** Each case names the files between the note and the drawn table, and each is compared with its own text: `Middle` and `Other table`; `Boxed table`.

**Tests.** 7 new checks, 167 in all. The strip is pressed 8 px under the last row, and the element there is checked to be the widget. `tsc` is clean.

| Version | Pass | Fail |
|---|---|---|
| 062b4d44 | 162 | 5 |
| r8 | 167 | 0 |

The two undo checks pass on 062b4d44 too, and so does the nit's comparison.

`npm run audit:offline` passes. The full `npm test` chain: 134 of 139 parts pass. Four failures are those known on main. The fifth is vitest, 2392/2393: the time limit for sorting 10,000 rows, which main misses now and then too (review r6). Run again on the same code, vitest passed 2393/2393 three times of three.

New finding J, not fixed: a right-click on a drawn callout's text opens no menu, on main neither.

## Review r9 fixes

Both mouse buttons now check that the nearest cell belongs to the widget's table. A click on the padding of an embedded table used to find the enclosing cell and use its row index in the shorter inner table.

The new browser case targets the inner widget 8 px below its last row in a callout table. It checks both buttons for page errors and a collapsed caret at the embed, then checks the menu, the exact host after Paste, the unchanged Other table.md and one undo.

Through `gheavy`, `tsc --noEmit` passed, Vitest passed 2393/2393 and `npm run audit:offline` passed. Both runs of `test-s1208-th.mjs` (23c276d2 source with the new test, then the fix) stopped before assertions with `listen EPERM` on 127.0.0.1. The browser regression remains unverified.

## Integrate main 86d39f8d

Merged TE, TF and RY into TH. Kept main's test list and placed the TH browser script after SX. The pane imports retain both `keepHotkeys` and `isNoteFile`.

The staged diff passed `git diff --cached --check`. In the temporary clone, `gheavy` could not open the shared build lock on the read-only filesystem. TypeScript, Vitest, the offline audit and the browser suite did not start. Loopback was untested.

## int1 fix

Menu Paste in an editable table cell now sends attachments through the registered note view. The note holds its mirrored selection before async clipboard reads and file writes. Moving to another cell leaves the original paste target in place. The cell formats the embeds together, escaping pipes, joining lines with `<br>` and supplying any missing columns in the same undo step. Text still goes through the inner editor.

Added menu cases for URI-list files, a native image, an empty event and a delayed async image released after clicking another cell. They check file bytes, exact Markdown and one undo, plus focus after the delayed response.

`git diff --check` passed. The shared lock at `/run/user/1000/heavy-build.lock` was read-only, so gheavy stopped before TypeScript started. No builds or tests ran.

## int2 fix

Table navigation uses `padChanges` when the old and formatted cells line up. A pending attachment selection follows the padding edits through Tab. For a missing cell, the paste remembers the column and checks the mapped row when the file is ready. If typing created the cell, the embed goes before that text. Otherwise the paste adds the remaining separators.

The TH browser script now delays image delivery through Tab in an unpadded table and through typing in a short row. It checks exact Markdown, the Tab destination's focus, saved bytes and one undo that preserves formatting or typing.

`git diff --check` passed. The sandbox made /run/user/1000/heavy-build.lock read-only, so gheavy stopped before TypeScript started. No builds or tests ran.

## int3 fix

Tab keeps a pending attachment on its text when formatting fills a short row or appends a row. `padChanges` writes those as padding: empty cells on the end of a short row, and an empty row after the last line. The cells already there keep their places, so the embed stays on the held text. Typing in a short row's missing cell and then pressing Tab still resolves that column.

A collapsed caret at the first character of a cell keeps that offset when padding inserts `| ` in front of the text. A table without outer pipes becomes `| ![[image.png]]milk | 100 |`. A space or letter typed at the caret still stays after the embed, and a closing pad or a new row still stays after the caret.

The TH browser script covers a short `|eggs|` row under the selection, Tab adding a row from `100`, typing `q` in a final short row then Tab, and a collapsed caret before `milk` in a table with no outer pipes. Each checks the exact Markdown, where Tab left the focus, and one undo that keeps the intervening edits.

`git diff --check` passed. Through gheavy, `vitest run src/editor/tables.test.ts src/editor/heldRange.test.ts` passed 30 of 30. The browser script was not run.

## int4 fix

A space typed at a collapsed caret before `milk`, in a table without outer pipes, stays inside the cell when Tab inserts the opening pipe. The caret moves past that pipe and stays before the space, so the delayed image lands as `|![[image.png]] milk | 100 |` and `100` stays under `qty`.

The appended-row unit test holds the caret on the typed `q` and checks that cell. A caret left in `two` no longer passes. The browser script types the space before Tab and expects the image in front of that space.

`git diff --check` passed. `vitest run src/editor/heldRange.test.ts` passed 7 of 7. The browser script was not run.

## int5 fix

Two or more spaces typed at a collapsed caret before `milk`, in a table without outer pipes, stay inside the cell when Tab inserts the opening pipe. The padding edit deletes the extra spaces and inserts `|`, and a position at the start of that deletion cannot cross it. The held caret is placed after the inserted padding, so the delayed image lands as `|![[image.png]] milk | 100 |` and `100` stays under `qty`. One space, no space, a closing ` |`, a non-collapsed selection, and typing that is not table padding are unchanged.

The unit test types 2, 3, and 4 spaces, then Tab, and checks the image is in the first cell and `100` in the second. Typing two spaces with no table padding still leaves the caret before them. The browser script types two spaces before Tab and expects the same cell as one space.

`git diff --check` passed. `tsc --noEmit` passed. `vitest run src/editor/heldRange.test.ts` passed 8 of 8. The browser script was not run.
