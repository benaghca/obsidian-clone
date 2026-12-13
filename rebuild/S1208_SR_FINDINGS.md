# S1208 SR findings: eighth real-app day

The day ran on merged main b07b4f32 in the real Tauri app: a debug binary of this worktree that loads its Vite server on :1470.

- **Where it ran:** a private headless sway (`WLR_BACKENDS=headless`, its own socket under /tmp/grove-s1208-sr-run). All input was real pointer and keyboard events through a virtual pointer and keyboard on that socket: moves, hovers, clicks, right-clicks, drags, double-clicks and typing.
- **Home folder:** the app ran with `HOME=/tmp/grove-s1208-sr-home`, so the print dialog's `~/<note>.pdf` stayed in scratch.
- **Vault:** `node scripts/sb-day-vault.mjs /tmp/grove-s1208-sr-vault 2026-12-13` (298 files), with a pristine copy for the end-of-day diff.
- **Screenshots:** /tmp/grove-s1208-sr-shots/ (d01–d69, e1–e4, and the re-checks named below).
- **Obsidian (added for review r1):** the installed Obsidian 1.15.1 (`/usr/bin/obsidian`, Electron 43) was run with no network at all.
  - **Setup:** it ran in its own network namespace (`unshare -U -n`, only loopback inside); its update check failed with `ERR_INTERNET_DISCONNECTED`. Its config, home, data and cache were under /tmp/grove-s1208-sr-obs, its window was in the same private sway, and it used the same real input. The vault was a fresh copy of the pristine test vault, `/tmp/grove-s1208-sr-obsvault`.
  - **Your own Obsidian:** nothing under `~/.config/obsidian` changed (checked by modification time).
  - **Screenshots:** o1–o4, op0, op-hover, oq0–oq10, os1–os2, oe1–oe6, oc0–oc2.
  - **Scope:** every "Obsidian" line below is what this run showed, unless it says otherwise.

Ranked: crashes, then data loss, then broken daily flows, then rough spots. **There were no crashes and no data loss.**

## Fixed in this round

### 1. Broken daily flow: End on an embed line sent the caret near the top of the note, and the next keys were typed there

Steps (d04–d09):
1. In a note, type `![[Sourd`, then press Enter to take "Sourdough" from the `[[` menu. The embed is drawn under its source line, and the caret is at the end of `![[Sourdough]]`.
2. Press End, then type.

The caret jumped to the start of the first body line (in the daily note, the start of the `# Sunday, December 13, 2026` heading, out of sight above). The keys went there: `| Task | Owner |` landed above the H1 (d06), and in a scratch note `X` landed before `first line` (d08, d09). Home from the end of that line also left it (see the test below). Nothing was lost, but text goes in far from where the user is looking. End after inserting an embed is a very common move, before pressing Enter to keep writing.

- **Cause:** CodeMirror finds a line's boundary by measuring: the caret's coordinates, then the position at the editor's edge at that height. With the caret on the line, the embed is drawn after the source as part of the same line, so the caret at the line's end measures as the embed, many lines tall. That measurement then maps to a position on another line. The headless test shows it on b07b4f32: End on a last-line embed typed `X` before `intro`, and Home from that line's end went to the note's start, also for an embed in the middle of a note.
- **Fix:** `src/editor/lineBoundary.ts`, a small Live Preview keymap for Home, End, Shift+Home and Shift+End. It changes a range only when both hold:
  - Live Preview draws a note or base embed on the caret's line (read from its own decorations, so a literal `![[…]]` in code does not count; review r2);
  - CodeMirror's own answer lands outside the visible line the caret is on. A folded heading counts as one visible line, so End may still go past its fold.

  That range goes to the line's end, or its start (after its indentation, as CodeMirror's Home does). Every other range gets CodeMirror's own per-range result, with its wrap-point retry, or the app's Markdown Home when that applies. When no range needs the repair, the keys run exactly as before. The first version (0d20dc00) repaired any answer that left the source line, without checking for an embed; review r1 narrowed it.
- **Obsidian:** with the caret at the end of `![[Sourdough]]` (ArrowDown onto the line, ArrowRight ×4), Home then `Y` gave `Y![[Sourdough]]`, and End then `Z` gave `![[Sourdough]]Z` (oe6). From inside the link text (column 10), Obsidian's Home and End did not move the caret at all.
- **Re-checked in the real app** (fixed code):
  - r5: ArrowDown onto `![[Sourdough]]`, End, `Z` gave `![[Sourdough]]Z`. ArrowDown again, Home, `Q` gave `Qafter line`.
  - Review r1, the same steps as in Obsidian on the embed line itself: Ctrl+Home, End, ArrowDown, ArrowRight ×4, Home, `Y` gave `Y![[Sourdough]]` (h6, h7). Backspace, End, `Z` gave `![[Sourdough]]Z` (h8). Both match Obsidian.

### 2. Rough spot: an app shortcut pressed with the pointer resting on a link or embed opened its page preview

Steps (d56, d57, d61, d62):
1. Leave the pointer resting on a link or a drawn embed in Live Preview.
2. Press Ctrl+O (or Ctrl+H, Ctrl+P, any app shortcut).

The quick switcher opened, and a page preview of the link or embed opened behind it and stayed. Ctrl+F did not do it.

- **Cause:** Ctrl on a still pointer starts a preview by design (Ctrl+hover). The next non-modifier key cancels it. App shortcuts, though, are taken and stopped on the window in its capture phase (`commands.handleKeydown`), so the listener on the document that cancels never saw the O or H. Ctrl+F reaches the editor's own keymap, so it was seen.
- **Fix:** `src/shell/hoverPreview.ts` listens for that key on the window, in its capture phase. Stopping propagation there does not stop other listeners on the same window. Ctrl alone on a still pointer still previews.
- **Obsidian:** pointer resting on "Git internals" in `Compost` (Live Preview), Ctrl+O: only the quick switcher opened, with no preview behind it (oc1, oc2). Fixed Grove does the same.
- **Re-checked in the real app** (fixed code): with the pointer resting on `Ada Park` in the daily note (Live Preview), Ctrl+O opened only the quick switcher (r6), and Ctrl+H only the replace bar (r7). The input helper cannot press Ctrl on its own (any Ctrl combo also sends a key, which cancels the preview by design), so "Ctrl alone still previews" is covered by the headless test only.

### 3. Rough spot (SP item 8): paging in Reading view opened page previews of links that scrolled under a still pointer

Steps (d30–d33):
1. Open `Notes/Long reference.md` in Reading view.
2. Rest the pointer over the note and press PageDown a few times.

Three of six pages opened a page preview over the text. Each time a link had scrolled under the still pointer.

- **Cause:** after a scroll, the engine (WebKitGTK here) sends a pointer move at the same spot for whatever now lies under the pointer, and that move starts a preview.
- **Fix:** `src/shell/hoverPreview.ts` skips that move. A move at the same spot, with the same buttons, no Ctrl held, and a scroll since the last move, starts nothing. A real move onto the link previews it as before, and so does Ctrl on a still pointer. The narrower rule keeps the canvas's Ctrl+hover patterns, which send repeated same-spot moves with Ctrl held, as they were.
- **Obsidian does this too.** Its Reading view previews on a plain hover, with no Ctrl (op-hover).
  - With the pointer resting at (900, 548) in `Long reference`, ten PageDowns opened a preview on 5 of them (oq1, oq2, oq5, oq7, oq8: Compost, Negotiation, Color theory, Bayes rule, Sleep hygiene). Each time, a link had scrolled under the pointer.
  - So this fix deliberately differs from Obsidian. The brief asks Grove to "feel better than Obsidian" with "calm reading" (`_common.md`), and a preview popping up while paging works against that. A real move onto a link still previews in both apps.
- **Re-checked in the real app** (fixed code): `Long reference` in Reading view, the pointer resting at (560, 520), six PageDowns: no preview on any page (pd1–pd6). A real move onto "Fourier series" then opened its preview (r9).

### 4. Rough spot: ArrowDown from the line above a drawn embed jumped over the embed's line

Steps (e1–e4, and the real-app check before the fix):
1. In `Inbox/Embed caret test.md` (`first line`, `![[Sourdough]]`, `after line`), put the caret at the end of `first line`.
2. Press ArrowDown, then type `Q`.

The caret skipped the embed's line and went to `after line`: `Q` landed in `after linQe`. The embed's source could be reached only from below or with ArrowLeft/ArrowRight. ArrowUp from below did stop on the embed line.

- **Cause:** CodeMirror moves vertically by measuring too. The drawn embed replaces the whole line, so there is no text on that line to land on, and the move goes on to the next line below it.
- **Fix:** in the same keymap (`src/editor/lineBoundary.ts`), ArrowDown and ArrowUp (and their Shift forms) stop on the next line when all of these hold:
  - CodeMirror's own move from a caret (or from an extending selection's head) would jump over that whole line, or land inside the embed's drawing (within the span the drawing replaces, not at an edge where visible text begins; review r5). Any other move it makes stands, such as to the next row of a wrapped paragraph or onto text beside the embed;
  - Live Preview draws a note or base embed on that line (since review r2, read from its decorations, not matched in the text: images and media stay drawn under the caret and are left to CodeMirror);
  - it is not folded.

  The caret lands where CodeMirror's own arrow aims: its horizontal goal in pixels, which a short line passed on the way does not lose, at the nearest position on the embed's shown source (or the line's end). It keeps that goal for the next arrow, and the source shows (review r3). This is what `src/editor/blocks.ts` already does for tables, math blocks and callouts.
  - A plain arrow on a selection collapses it to its edge, as CodeMirror does, and every other range moves as CodeMirror moves it (review r1).
  - When `blocks.ts` will step into a table, math block or callout with this key (a plain arrow from an empty main caret), the arrow is left entirely to it, as before SR (review r2). Where it does not act, the embed repair still applies (review r3).
- **Obsidian:** ArrowDown from the end of `first line` stopped on the embed's line at the same column, with the source shown and the embed drawn below. `Q` then gave `![[SourdouQgh]]` (oe5), the same column Grove now lands on (r5).
- **Re-checked in the real app:** see fix 1 (r5): ArrowDown from `first line` stopped on the embed line with `![[Sourdough]]` shown.

## SP's logged items 6–9, compared with Obsidian

- **6. Base table columns start narrow (confirmed, real difference, logged).**
  - **Grove:** in `Projects.base`, file name and owner are cut off ("Conferen…", "Ivo Bra…") with most of the width free (d18, d65). The automatic width is sized to the header on purpose (`src/bases/view.ts`: "Cell text is measured on fit, not here, so opening a base stays header-sized"), so a base with thousands of rows opens fast. A double-click on a column's edge fits it.
  - **Obsidian:** the same base with no saved widths opens with columns fitted to their cells: "Onboarding guide", "Conference talk" and all but one owner show in full (o2). Its widths look capped: "Gus Moreno" shows as "Gus More…".
  - **Decision:** logged, not fixed. Steps and a suggested approach are below.
- **7. A cell typed into is padded wider in the source (confirmed, real difference, logged).**
  - **Grove:** only Tab and Enter re-pad the table; leaving a cell by Escape or a click does not (d14, d54).
  - **Obsidian:** keeps the whole table aligned however a cell is left (o3, o4, then the file read after each step):
    - Enter in the last cell, `Extra`, Tab, `more text`: the originally unpadded `| Term | Meaning |` table was rewritten with every column padded.
    - `Ops` typed into an empty cell, then a click outside: the row stayed aligned (`| Ops       | Extra |`).
    - A cell typed longer than its column, then Escape: every row and the separator were widened.
  - **Decision:** logged, not fixed. Steps are below.
- **8. Paging in Reading view pops a page preview (confirmed, fixed, deliberately better than Obsidian).**
  - **Obsidian:** does the same (5 previews in 10 PageDowns, oq0–oq10).
  - **Grove:** fix 3 above. A real move still previews.
- **9. Search sort "File name (A to Z)" not natural (not reproduced; same as Obsidian).**
  - **Grove on b07b4f32:** `path:Inbox sourdough` lists Idea 2, Idea 4, Idea 22, Idea 24 (d17). A plain text sort would give 2, 22, 24, 4. `searchResults` ranks names with `compareNames`, an `Intl.Collator` with `numeric: true`.
  - **Obsidian:** "File name (A to Z)" is its default, and lists the same query as Idea 2, 4, 22, 24 (os1). `path:Inbox file:Idea` lists Idea 1, 2, … 9, 10, 11, … 31 (os2).

## Not fixed: steps for another builder

5. **A table cell typed into and left by Escape or a click stays padded wider in the source** (SP item 7; cosmetic, source only).
   Steps (d14, d54):
   1. In a note with a table, click an empty cell (or use Tab to add a row) and type `Ops`.
   2. Press Escape, or click outside the table.

   The row reads `| Ops            | Book room B |`: the typed text went in at the cell's left edge, in front of its padding, and nothing re-pads the row. The drawn table is right. The next Tab or Enter in that table re-pads every row (checked: `| Ops         | Book room B |`).

   Obsidian keeps the table aligned when a cell is left by a click or Escape too (see item 7 above), so Grove should re-pad on leaving a cell. The cell editor is in `src/editor/tables.ts` (`TableWidget`, its `leave` and `sync`). A re-pad on leave adds an edit of its own to the undo history, in a part with many review rounds behind it. It is left for a round that can test undo around it.
6. **Base table columns start header-sized and cut cell text** (SP item 6; rough spot).
   Steps:
   1. Open `Notes/Projects.base` (table view, "All projects").

   File names and owners are cut ("Conferen…", "Ivo Bra…") with free width to the right (d18). A double-click on a column's right edge fits it. The automatic width deliberately leaves cell text unmeasured so a large base opens fast (`src/bases/view.ts`, the comment above `automatic = …`, and `src/bases/columns.ts` `columnWidth`). Obsidian fits columns to their cells, apparently with a cap (item 6 above). A cheap way to get close would be to measure only the first screenful of rows, with a maximum width.

7. **Typing `|` or `#` while the `[[` menu is open keeps the partial text** (SP item 5; overlaps the open SN round, so not touched). Steps as in `S1208_SP_FINDINGS.md` item 5: type `[[Bayes`, then `|odds]]`, and the result is the unresolved `[[Bayes|odds]]`.
8. **With the caret at the start of an embed's line, the line shows only `!` and a drawn link** (minor). Steps: put the caret at column 0 of `![[Sourdough]]` (ArrowUp from the line below). The line reads `!` followed by a drawn "Sourdough" link, not the full source. Typing there works as expected (it goes in front of the `!`). Cosmetic; the source shows in full once the caret is inside the brackets.
9. **A file dropped from the explorer onto a drawn embed goes in on the embed's own line** (minor). Steps: drag a note from the file explorer and drop it over a drawn `![[Sourdough]]` in Live Preview. Its link was put on the embed's line, right after `![[Sourdough]]`, not on a line of its own. The exact text was not kept, and this was not re-run after the fixes or compared with Obsidian. It is likely the same kind of measuring as fixes 1 and 4 (the drawn embed is tall and belongs to one source line), but in the drop code, so it was left alone.
10. **Text typed after a lazy list continuation indents the next line** (not a bug). Markdown treats a line after a list item without a blank line as part of the item. Obsidian's handling was not re-run here.
11. **Ctrl+O pressed within about 300 ms of clicking "New canvas" loses its typing** (minor; canvas view, the open SK round's area, so not touched).
    Steps (found during the review r1 re-check; h1–h4, c1–c4):
    1. Ctrl+T for an empty tab, then click "New canvas".
    2. At once press Ctrl+O and type.

    The switcher opens, but the new canvas takes focus right after, so the typing and Escape go nowhere. Nothing is written; the canvas stays `{}`. With a 300 ms pause, or a 1 s pause, it works. The canvas view's focus on mount (`src/canvas/view.ts`) should not take focus from an open modal.
12. **"Delete current file" is not offered while a canvas is active** (minor).
    Steps: open a canvas, then the command palette, and type "Delete current file". The palette reports "No commands found" (c8). The command (`app:delete-file` in `src/appCommands.ts`) deletes `note()`, so it is limited to notes. Obsidian's version also deletes canvases (not re-run here). The file explorer's menu still deletes them.
13. **ArrowDown into a drawn table from past the header row's length lands below the table** (minor; found while checking review r2; the same at b07b4f32).
    Steps: a note with `above table`, a three-row table `| a | b |`, a blank line and `end line`. Put the caret at the end of `above table` (column 11), press ArrowDown and type `Z`. The `Z` lands on the blank line below the table, shown as a new table row. From column 3 it lands in cell `a`, as expected. `enter` in `src/editor/blocks.ts` clamps the column to the header row's source end (`| a | b |` is 9 characters), which is outside every cell. It should clamp to the last cell's content instead.

## Checked and fine

- **Daily note:** the ribbon's hover tooltip and click create today's note from `Templates/Daily` (d02, d03).
- **Editing:**
  - tasks; `[[` completion for notes and `[[Note#` headings
  - Ctrl+B, list continuation, and Enter on an empty bullet to end the list
  - Ctrl+L to toggle a checkbox (Obsidian's default)
  - find (Ctrl+F) and replace (Ctrl+H)
- **Tables:**
  - "Insert table"; Tab and Enter between cells, adding rows (Enter keeps the column, as Obsidian does in o4)
  - clicking a drawn cell to edit it
  - Tab re-pads the whole table
- **Embeds:** `![[Sourdough]]` is drawn with its math and footnote. Ctrl+End then Enter after it starts a new line.
- **Properties:** "Add file property" from the command palette, the name with its suggestion, and the value by keyboard. It is written as YAML front matter (d49, d50).
- **Search:** results are quick, and the sort is natural (see item 9).
- **Bases:**
  - switching to the board view; dragging a card to "doing" wrote `status: doing` (d21)
  - editing a table cell wrote `status: doing` (d66, d67)
- **Canvas:** a double-click on the board added a text card, saved in Obsidian's JSON Canvas format (d23).
- **Tabs and panes:**
  - Ctrl+O with Ctrl+Enter for a new tab; Ctrl+Tab, Ctrl+W, Ctrl+Shift+T (d24–d27)
  - "Open to the right" from the file menu (d36)
  - a click in the file explorer opens the note in the active pane, as in Obsidian
- **Sidebars:** backlink counts match the vault (88 links from 17 files, checked with grep), the outline jumps to a heading (d52, d53), and the graph view opens at once (d64).
- **Export to PDF:** `Notes/Habit loops.md` printed to a 1-page PDF titled "Habit loops - grove-s1208-sr-vault - Grove" with the whole note (d39, d40).
- **Quick switcher recents after a restart:** after a quit and relaunch, Ctrl+O lists the day's notes, most recent first (d41).
- **Manage vaults after a refusal:** "Create new vault..." on the open vault's own path asks again with the path and "Could not create vault: already exists" (d44).
- **Menus:** every menu used (file explorer context menu, vault menu, base view menu, command palette, quick switcher) opened at once, with no animation.
- **Real app, end of the day:** `Inbox/Embed caret test.md` was deleted with "Delete current file" and went to `.trash/Inbox/`. The vault diff against the pristine copy shows only the day's own edits: the daily note, `Habit loops.md` (one added line), `status: doing` in `Garden shed.md` and `Conference talk.md`, and the new canvas card (valid JSON, 7 nodes, 2 edges).
- **Review r1 re-check leftovers:** the real-app checks for review r1 left `Inbox/Home check.md` and four empty `Inbox/Untitled*.canvas` files in the scratch vault (see item 12 for why they were not deleted through the palette).
