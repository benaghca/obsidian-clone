# S1208 TH findings: a real-app day on cf9a999f — tables, callouts, footnotes, tasks and media

- **App:** the real Tauri debug build in a private headless sway (1600x1000, its own socket under `/tmp/grove-s1208-th-run`), its page served from this worktree. The input was real: keys, clicks, right-clicks, pointer moves.
- **Vault:** `/tmp/grove-s1208-th-vault`, from `scripts/sb-day-vault.mjs` (298 files), plus notes for each area (`Inbox/TH *.md`) and media made with ffmpeg: MP3, WAV, OGG, MP4, WebM, PNG, JPG, SVG.
- **Obsidian 1.15.1** ran offline (no network namespace, scratch home) in the same private sway on a copy of the vault. "Obsidian" below is what it did there.
- **Audio and video** can't play in the real app on this machine: WebKitGTK needs `gst-plugins-good`, which is not installed (S1208 TB, finding 1). Playback was checked in headless Chromium only.

Ranks: crash, data loss, broken daily flow, rough spot. Nothing crashed.

## Fixed: data loss (broken links and tables)

### 1. A rename leaves the links in tables behind
Steps: a table with `[[Sourdough\|bread]]` and `![[icon.svg\|40]]` (Obsidian writes a table's `|` as `\|`). Rename `Sourdough` or `icon.svg`.

Was: every other link was updated; these kept the old name and pointed at nothing, with no message. Now they follow (`links/internal.ts`). Rust's link index already read them correctly.

### 2. One key or command takes a table apart
Steps: click a table cell, then use one of these.

| | Was | Now | Obsidian |
|---|---|---|---|
| Ctrl+L | `- [ ] \| Eggs \| 12 \|`: the table is cut in two | nothing | nothing |
| Ctrl+D in a header cell | the header line is deleted, and the table is gone | the cell is cleared | the cell is cleared |
| Palette: list, heading, quote; insert callout, table, rule, code or math block | marks the row, or puts the block between two rows | not offered in a cell | nothing (Insert callout), greyed out in its menu |
| Palette: Move line up on the first row | the row swaps with the `---` line | the row moves above the header's, as the Row menu does | nothing |

(`appCommands.ts`, `inDrawnTable` in `tables.ts`)

### 3. Paste from a cell's right-click menu breaks the table
Steps: copy two lines, or text with a `|`. Right-click a cell, Paste.

Was: the raw lines and pipes went into the row. Ctrl+V was always right. Now the menu's Cut, Copy, Paste and Select all act on the cell, as the keys do (`shell/menus.ts`, `cellEditor`).

### 4. Ctrl+L and the list commands take a line out of its quote or list
| Line | Ctrl+L was | Now, and Obsidian |
|---|---|---|
| `> - [ ] task` (any callout) | `- [ ] - [ ] task` | `> - [x] task` |
| `1. [ ] task` | `- [ ] [ ] task` | `1. [x] task` |
| `- [/] task` | `- [ ] [/] task` | `- [ ] task` |
| `> text`, Toggle bullet list | `- text` | `> - text` |
| `- text`, Toggle blockquote | `> text` | `> - text` |

(`editor/format.ts`)

## Fixed: broken daily flows

### 5. A folded callout snaps shut
Steps: open a `> [!tip]-` callout by its title. Tick a task in it, or click into it, type, and leave.

Was: it folded at once. Its open state was kept under its exact text. Now it stays as it was left, nested ones too. Obsidian keeps it open after a tick but folds it after an edit. (`callouts.ts`, `blocks.ts`)

### 6. A right-click in a cell drops the selection
Steps: double-click a word in a cell, right-click it, Cut.

Was: the caret jumped to the start of the cell, and Cut and Copy were greyed out. Now the selection stays, and a click elsewhere puts the caret where it was pressed. The Menu key and Shift+F10 keep it too. (`tables.ts`)

### 7. "Insert horizontal rule" turns the line above into a heading
Steps: caret on a line of text, Insert horizontal rule. It wrote `text` / `---`, which is a heading. Insert table wrote a table straight under the text, which Obsidian does not draw as one. A callout took the next line into itself. Now there is a blank line where one is needed, as in Obsidian. (`format.ts`, `insertBlock`)

### 8. A sized picture in a table cell shows as a missing file
`![[icon.svg\|40]]` read "is not created yet", and `[[Note\|alias]]` was faded and did nothing. This is TD's finding 4; its fix is used here word for word, so the two branches merge cleanly. (`syntax.ts`)

### 9. A recording stops when you switch tabs or type on
Steps: play a recording in its tab and go to a note's tab; or play one embedded in a note and type until its line is far out of view.

Was: it stopped, and was back at 0:00 when you returned. Now it plays on and keeps its place. It stops when its tab is closed, when its embed is deleted, or when the note is left. (`shell/pane.ts`, `editor/embeds.ts`)

### 10. No file commands with a picture, player or PDF open
F2, and the palette's Rename, Move, Delete, Make a copy, Reveal and Copy path, did nothing or were missing. Now they act on the open file, and the tab's More options has Rename (SX left this for after SV). (`appCommands.ts`, `menus.ts`)

### 11. Hotkeys are dead after a click on a player's controls
Steps: click play in a recording, then Ctrl+T or Ctrl+W.

Was: nothing happened until you clicked elsewhere. Chromium keeps keys pressed in a player's own buttons from the page. Now the player itself takes the keyboard after play, pause, seek or volume, and hotkeys work. Seen in headless Chromium; the Windows build uses the same engine but was not tried. (`media.ts`, `keepHotkeys`)

## Fixed: rough spots

12. **Custom task states** (`- [/]`, `- [-]`, `- [>]`) were bullets with the brackets as text. Now a ticked box, not struck through, as in Obsidian. A click unticks it. TD's code again, word for word.
13. **"Sort by column"** put 100 between 10 and 9. Now 9, 10, 100, as in Obsidian. The order is by runs of digits, so 1.2 comes before 1.10 and -2 before -10; decimals and negative numbers were not compared with Obsidian.
14. **A click on text in a callout** put the caret at the start of the line, and in a nested callout on the wrong line. Now it lands on the character clicked. (Obsidian selects the whole callout.)
15. **A picture's tab** went on showing the old picture after it changed or was deleted on disk. Now it is read again, or says it is gone.

16. **A long table jumped to its end** (found in review r2). In a table taller than the window, a click in a cell, Tab, Enter, an arrow or an undo scrolled the note to the table's last row: 8208 px in a 300-row table. Now the cell is kept in view. (`tables.ts`, `cellInView`; not in canvas cards, see D)
17. **A recording in a table could not be played** (found in review r2). A press on its controls opened the cell, and in a narrow column the player was 32 px wide, with no play button. Now the controls take the press, also while another cell of the table is open (review r3), and the player is at least 300 px wide. (`tables.ts`, `blocks.css`)

## Logged, not fixed

### A. Data loss (TD's Reading view, TE's list keys): Enter edits a note in Reading view
Steps: Ctrl+E to Reading view, click in a list item or a quote, press Enter. The line is split, and the change is saved. Nothing on screen says so. Plain paragraphs are safe.

Cause: `continueList` in `editor/config.ts` calls CodeMirror's `insertNewlineContinueMarkup`, which does not check `state.readOnly`. Suggested fix: `if (view.state.readOnly) return false;` at its top. TE's branch (3d4b0e61) has the same gap there and in `nextItem`. **Worth fixing first.** Not touched here because the brief gives both areas to open rounds.

### B. Rough spot (TE): Enter after a custom task gives a plain bullet
`- [/] a`, Enter gives `- `. Obsidian gives `- [ ] `. CodeMirror's command only knows `[ ]` and `[x]`.

### C. Rough spot (TF): an embed in a canvas text card is not updated by a rename
A card with `![[diagram-1.png|50]]` keeps the old name. A file card is updated. Not compared with Obsidian.

### D. Rough spot: Tab in a very long table takes about 80 ms
A 300-row, six-column table in the debug build: Tab 76–103 ms, typing in a cell at most 17 ms. The whole table is painted again whenever the active cell changes. A right-click no longer waits for that (reviews r2 and r3). In a canvas card (TF), a table taller than its card still scrolls to the table's end, which leaves room for the `[[` menu under the cell.

### E. Rough spot: typing within half a second of a table command joins its undo step
Add a column and type at once: one Ctrl+Z takes back both. Nothing is lost.

### F. Rough spot: a table stays painted as selected
Steps, in the real app: a note with a table, Ctrl+A, click a table cell, Escape, click text outside the table. The caret is there and the note's selection is right, but the table is still painted as selected. cf9a999f does the same. Found during the review r1 re-check; cause not looked into.

### G. Broken daily flow (TE): the menu's Paste does nothing with text from another program
Steps, in the real app on Linux: copy text in another program, right-click in a note, Paste or Paste as plain text; or press Ctrl+Shift+V.

Nothing is pasted, and nothing says why. Ctrl+V works, and so do all of these with text copied in Grove. WebKitGTK refuses `navigator.clipboard.readText` (NotAllowedError) for another program's text. It needs a read through Tauri. Not touched here because TE has paste; its branch edits `clipboard.ts` but does not fix this.

### H. Rough spot (TE's autocomplete or TF's canvas): two `[[` lists in a canvas card
Steps, in the real app: a text card with a table, open it, click a cell, type `[[`. The list shows twice: once in the card, cut off by its edge, and once beside it. cf9a999f does the same. Cause not looked into.

### I. A test that fails now and then (TE's list keys): Enter with several carets
`config.test.ts`, "Enter with several carets keeps a nonbreaking space at every one of them": 11 of 25 full vitest runs failed it on cf9a999f, 2 of 25 on this branch, which does not change `config.ts`. One caret's quote is not continued. It looks like a parse that has not reached the later caret in its time limit; not looked into, nor whether a person can meet it.

### J. Rough spot: no menu on a callout's text
Steps, in the real app in Live Preview: right-click the title or a line of a drawn callout. Nothing opens, and the caret stays where it was. Its tables, and the callout once its source shows, do have the menu. cf9a999f does the same (checked in Chromium). The drawn callout keeps the event from the note's own handler (`ignoreEvent` in `editor/render.ts`).

## Checked, the same as Obsidian

- `` `a\|b` `` in a cell shows its backslash in Live Preview.
- Tab or the arrows through a table that isn't aligned re-pad it in the file, with nothing typed.

## Checked, fine

- **Tables:** Tab and Enter past the last cell add a row; Escape, the arrows, Ctrl+Z and Ctrl+Shift+Z through typing, new rows and new columns; row and column menus; bold, italic and links in a cell; `[[` completion; Shift+Enter; Ctrl+V of several lines; SX's Backspace under a table.
- **Callouts and quotes:** typed by hand, Enter goes on and Enter twice leaves; nested ones; a table in one.
- **Footnotes:** a click on a reference goes to its definition; definitions of several lines and paragraphs; inline ones; an undefined one stays text; Reading view's list and its ↩ links; Insert footnote, from a cell too.
- **Tasks:** a click on a box leaves the caret where it was, and one Ctrl+Z takes it back.
- **Media:** rename, copy, move and delete from the explorer; sizes (`|100`, `|300`); the picture tab's size.
