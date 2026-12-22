# S1208 SY: a working day in the real app

**Build and setup**
- Built from local main ab4fb385 (`cargo build --offline`, dev profile, so it loads the page from Vite).
- Run in a private headless sway (a one-off harness, since removed from the branch). Input was real: wtype/uinput keys, pointer moves, clicks, right-clicks and drags.

**Vaults**
- Grove: /tmp/grove-s1208-sy-day, 298 files from `scripts/sb-day-vault.mjs`, dated 2026-12-22.
- Obsidian: offline, with a scratch profile, on a copy at /tmp/grove-s1208-sy-obsvault.

**Screenshots:** /tmp/grove-s1208-sy-shots (d* Grove, o* Obsidian).

Ranked: crash, then data loss, then broken daily flow, then rough spot. Nothing crashed, and no note was lost. The worst problems were in the daily flow: two of them put typed text in the wrong place in the note.

## Fixed

### 1. Broken daily flow: the graph has no links after the app starts (fixed)

**Steps**
1. Start the app on a vault whose notes link to each other.
2. Open the graph view (ribbon, Ctrl+G or the palette).

**Before**
- The graph is a lattice of nodes with no links at all (d23, d24); Animate doesn't help.
- The probe showed the graph model with 294 nodes and 0 links, and `ws.vault.links` was empty.
- The backend's link index answered with links for 285 notes.
- Bases links and unresolved-link styling read the same empty index.
- It all came right after the first save, which reads the index again.

**Cause**
- `Vault.open()` starts the link read without waiting for it.
- main.ts then adopts the vault with `setBackendRoot()`.
- That root change bumped the read's request number, so the reply was dropped, and nothing read the index again.
- It happened on every start here (3 of 3, logged).

**After:** 1193 links drawn at startup (d35).

**Obsidian:** the graph shows its links at once (o21).

### 2. Broken daily flow: a table typed by hand goes into its own header (A; fixed)

**Steps**
1. In Live Preview, on an empty line, type `| a | b |` and press Enter.
2. Type `| --- | --- |`, Enter, `| 1 | 2 |`.

**Before**
- The first dash of the last delimiter cell makes the table valid. The table draws, and the caret jumps into header cell "b".
- Every later key goes into that cell, escaped.
- The note holds `| a | b-- \| |` / `| --- | -`. The daily note got `| Task | Owner-- \| |`.

**Obsidian:** also broken. The caret jumps into the first header cell, giving `| --- \|a | b   |` (o06, o07).

**After**
- The table shows its source while the caret is in it, and the keys go in as typed.
- Enter after a row starts the next line.
- The table draws when the caret leaves (d36–d38).

### 3. Broken daily flow: a row typed under a table is escaped into a cell (B; fixed)

**Steps**
1. Click the blank line between a drawn table and the next paragraph.
2. Type `| 3 | 4 |`.

**Before**
- The first `|` makes the line a row. The caret jumps into a cell, and the rest is escaped: `| 3 \| 4 \|`.

**Obsidian:** the same, giving `|  3 \| 4 \| |     |`.

**After**
- The row goes in as typed, and the table draws with it once the caret leaves (d40, d41).

### 4. Broken daily flow: emptying the first cell of a table without outer pipes moves the row left (SW item 8; fixed)

**Steps**
1. Start from `a | b` / `--- | ---` / `1 | 2` / `3 | 4`.
2. Click cell 1, then End, then Backspace, then click below the table.

**Before**
- The note keeps ` | 2`, which is one cell "2" because an outer pipe is optional.
- The table draws 2 under "a".
- Emptying the header's first cell could end the table, because a delimiter row without a leading pipe under a header with one ends it.

**Obsidian**
- An emptied body cell: Obsidian rewrites the whole table padded, with outer pipes (`|     | 2   |`; o02, o03).
- An emptied header cell: the table breaks into text (`     | b`).

**After**
- The same change gives the table's lines their leading pipe, and the caret stays in the emptied cell.
- Leaving it pads the table: `|     | 2   |`, with 2 under "b" (d42, d43).
- The header case keeps the table (d44).

### 5. Rough spot: a click in a cell of a table in a callout goes to the callout's title (C; fixed)

**Steps**
1. Start from a callout holding a table (`> [!note] T` / `> text` / `> | a | b |` / `> | --- | --- |` / `> | 1 | 2 |`).
2. Click cell "2" and type.

**Before**
- The caret goes to the start of the `> [!note]` line, so typing goes into the callout's header.

**Obsidian:** worse. The click selects the whole callout source, and typing Q replaces the callout (o11).

**After:** the caret is at the cell's text in the quoted line, and typing gives `> | 1 | Q2 |` (d45).

## Checked against the earlier rounds' items

- **SR item 13 (ArrowDown into a drawn table): already fixed on main by SU fix 1.**
  - ArrowDown from a line above goes into the header cell under the caret's column; ArrowUp from below lands in a cell.
  - Obsidian doesn't draw a table that directly follows a paragraph line (it shows source), so SR 13's setup can't happen there.
- **SW item 8: fixed here** (item 4 above).

## Logged, not fixed

These were not fixed because Obsidian behaves the same or worse, or they are cosmetic.

### D. Tab at the end of a callout's title line breaks the callout

**Steps**
1. Put the caret at the end of `> [!note] Key idea`.
2. Press Tab.

**What happens:** `indentMore` puts `\t` before the `>`, so the line stops being a callout.

**Obsidian:** puts the tab after `> ` (`> \t[!note]`), which also breaks it.

**Why left:** Obsidian is no better, and indenting lives in format.ts next to SX's format keys.

### E. The graph opens in a new tab when the active tab shows a note

**Steps**
1. With a graph tab already open, open a note in another tab.
2. Click the graph ribbon button.

**What happens:** Grove opens a second graph in a new tab.

**Obsidian:** opens the graph in the current tab, replacing the note (o21, o22). Both apps end up with two graph tabs.

**Why left:** a difference only.

### F. In a narrow split, the "tags" property label sits a little below its tag pills

**Steps**
1. Split right.
2. Look at a note's properties in the left pane (d34).

**Why left:** cosmetic.

### G. A table right after a paragraph line is drawn

**What happens:** in Grove, `text` / `| a | b |` / `| --- | --- |` draws a table, as GFM says.

**Obsidian:** shows it as source.

**Why left:** Grove follows GFM. Logged as a difference.

## Checked and fine

- **Command palette:** "daily" opens today's note.
- **Quick switcher:** Ctrl+O, then `sourd`, then Enter.
- **Reading view ⇄ Live Preview:** fine with embeds and callouts.
- **Tables in different places:** after an embed, under a heading and in a callout, they draw right. A heading right after a row ends the table.
- **Outline:** a click jumps to the heading, with focus.
- **Backlinks:** 32 mentions shown; a click opens the note at that line, and Ctrl+Alt+Left goes back.
- **Bookmarks:** "Bookmark current file" writes Obsidian's bookmarks.json, and the pane lists it.
- **Search:** Ctrl+Shift+F finds and highlights the match.
- **Canvas**
  - Double-click adds a card, and Markdown in a card draws.
  - Dragging from a card's edge makes an edge.
  - The file is JSON Canvas.
  - A right-click on the background shows its menu, fully open within 60 ms.
- **Properties:** "Add property" from the keyboard writes `reviewer: Ada Park` into the YAML.
- **Splits:** "Split right" works, and typing goes to the right pane.
- **Tab keys:** Ctrl+W, Ctrl+Shift+T and Ctrl+Tab.
- **File explorer:** a right-click shows the folder menu, fully open within 60 ms, with no animation.
- **Hover preview:** a link in Reading view shows the note's preview.
- **Table cells**
  - Pasting two lines with a pipe gives `line one<br>line \| two`.
  - Ctrl+Z and Ctrl+Shift+Z each take one step.
  - ArrowDown and ArrowUp leave the table and enter it again.

## Harness notes (not app bugs)

- **The old SQ debug binary was unusable.** /mnt/build/cargo/grove-s1208-sq/debug/grove (Dec 18) was a build with its page assets built in, so it never loaded from Vite and the probe never answered. I rebuilt it from ab4fb385 with the same target dir and `--offline`.
- **Vite refused the KaTeX font files.** They sit under the node_modules this worktree links to (another worktree, outside `fs.allow`). Math still draws in a fallback font.
