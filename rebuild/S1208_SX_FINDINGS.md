# S1208 SX findings: a real-app day on 942d6cbe

I spent the day in the real Tauri app, a debug build whose front end is 942d6cbe. The Rust side has not changed since e81c8592, so SW's build was reused. The app ran inside a private headless sway (1600x1000, its own Wayland socket) against a test vault in /tmp/grove-s1208-sx-vault, made by `scripts/sb-day-vault.mjs` (298 files). I added one note, `Inbox/SX desk.md`, which holds a heading, a paragraph with a wikilink, a Markdown link and inline code, a bullet list with bold, italic and a nested item, an ordered list, a table with a paragraph straight under it, a callout with a bracketed word, a reference-link definition and an embedded image. All input went through real keys, pointer moves, clicks, right-clicks and drags.

Obsidian 1.15.1 ran offline (no network namespace, its own HOME under /tmp/grove-s1208-sx-obs) against a copy of the vault, so each difference below could be checked side by side.

Screenshots: Grove x01–x26 and y01–y11, Obsidian o01–o17, in /tmp/grove-s1208-sx-shots (not committed). The day ran in two sessions; the second covered bases in a narrow split with a sorted base and its search open, vault search, tabs, properties, keyboard-only use and reference links, and re-checked the fixes.

**Ranks:** crash, data loss, broken daily flow, rough spot. Nothing crashed. Nothing on disk was lost, but finding 1 hides typed text from view, which reads as loss.

## Fixed

### 1. Broken daily flow (text appears lost): Backspace under a table joins the paragraph into a hidden cell

**Steps:**
1. Write a table, then a paragraph on the very next line, with no blank line between them (`| milk | 1 |` / `After the table, a paragraph…`).
2. Put the caret at the start of the paragraph and press Backspace.
3. Type something.

**Was:** Backspace deleted the line break, so the paragraph became part of the table's last row: `| milk | 1   |After the table, a paragraph…`. The paragraph's text is now a third cell in a two-column table. The drawn table shows only two columns, so the paragraph vanished from view. The caret was left on what looks like an empty line under the table, and typed text landed on a new line that appeared further down (x05, x06). The words are still in the file, but they can only be seen in Source mode.

**Obsidian (o04):** Backspace there does not join the line into the table. The paragraph stays where it is, and the table is selected.

**Now:** Backspace at the start of a non-empty line right under a drawn table moves the caret to the end of the table's last cell, as ArrowUp already does. Nothing is deleted, so the next Backspace or a typed character edits that cell (`editor/blocks.ts`, `backspaceUnderTable`). Nothing changes in these cases:
- a blank line under the table, which Backspace still deletes;
- a table whose source is open for editing as text;
- a selection, or several carets;
- any line not straight under a table.

The guard lives in `blocks.ts`, next to the arrow-key entry, and not in SU's `tables.ts`.

**Tests:** `scripts/test-s1208-sx.mjs` part 1 uses a real click, Home, Backspace and typing. It checks that the note is unchanged, the caret is at the end of `| milk | 1   |`'s last cell, typing goes into that cell, and Backspace on a blank line under a table still deletes the line. On 942d6cbe it fails with `| milk | 1   |After the table, a paragraph.` in the file.

**Real app (x21):** I clicked into the paragraph and pressed Home, Backspace, then typed `9`. On disk the row reads `| milk | 19  |`, and the paragraph is still its own line under the table.

### 2. Broken daily flow: format keys wrap edge spaces and span lines

**Steps (a):**
1. Select ` [[Sourdough]]`, space included, as Shift+Left or a mouse drag past a word does.
2. Press Ctrl+B.

**Was:** `a** [[Sourdough]]** link`. A `**` followed by a space opens nothing, so the result was not bold at all, and two stray pairs of stars showed. A trailing space did the same with Ctrl+I.

**Obsidian:** the spaces stay outside the markers: `a **[[Sourdough]]** link`, and with Ctrl+I, `a *[[Sourdough]]* link`.

**Steps (b):**
1. Select two list items, from the start of the first to the end of the second.
2. Press Ctrl+B.

**Was:** `- **first item with **bold** and *soft*` / `- second item with a [[Typography]] link**`. One pair spanned two list items, which no Markdown reads as emphasis, and the first item's own bold turned the stars into a mess.

**Obsidian (o10):** each line's text is wrapped on its own, past the list marker, and the bold already inside is taken off: `- **first item with bold and *soft***` / `- **second item with a [[Typography]] link**`.

**Now:** the same as Obsidian (`editor/format.ts`, `toggleWrap`, with `wrapParts` and `marksWithin`).
- A selection is cut into the text of each line it covers. The cut starts past the line's quote, list, task or heading markup and leaves out spaces at either end.
- Each part is wrapped, and the same markers already inside it come off (`**` inside a bold wrap; italics stay).
- When every part is already wrapped, whether the markers lie just inside or just around it, the key takes them off.
- Lines of the properties, a fenced or indented code block, a table or a `$$` math block are left as they are. Ctrl+A then Ctrl+B in Obsidian (o11, o12) skips the front matter, fenced code, a table it reads as a table, and math. Obsidian does put `**` into indented code; Grove leaves code alone there as well. Comment lines and a `---` rule are wrapped, as Obsidian wraps them.
- A selection of only spaces, or one lying wholly inside such a block, is wrapped as before.
- An empty selection, a word under the caret, and SW's step past a closing marker are unchanged.

**Tests:**
- `format.test.ts`: "a format key wraps each selected line's text, spaces and block markup outside, the same markers inside taken off". It covers leading and trailing spaces, toggling off, two list items both ways, quotes, tasks, headings, a blank line between paragraphs, a selection starting mid-line, a whitespace-only selection, and a whole note with front matter, fenced code, a table, math and indented code. The block lines were added after the second session showed the first version of this fix wrapping ```` ``` ```` and a table's rows, which broke both blocks; that case fails on the first version (1c9dad12). On 942d6cbe it fails.
- `scripts/test-s1208-sx.mjs` part 2 uses real Shift+Left and Shift+Down/End selections with real Ctrl+B, on, then off.

**Real app (x22):**
- Thirty-seven Right presses, fourteen Shift+Left and Ctrl+B gave `Plain paragraph with a **[[Sourdough]]** link` on disk, and Ctrl+B again took it off.
- Home, Shift+Down, Shift+End and Ctrl+B over the two items gave Obsidian's two lines exactly, and Ctrl+B again took both off.
- (y10) Ctrl+A, Ctrl+B in a note with a paragraph, fenced code, a table, a math block, a rule and a paragraph wrapped the two paragraphs and the rule only, matching Obsidian's o11/o12; Ctrl+B again gave the note back byte for byte.

Taking the inner bold off is not undone when the outer bold comes off. Obsidian does the same.

### 3. Rough spot: a picture opened in a tab is stretched to the pane's height

**Steps:** click `Attachments/diagram-0.png` (240x160) in the file explorer.

**Was (x08, x20):** the picture was drawn about 240x890, squeezed tall, filling the pane's height. `.image-container` is a flex row, and its default `align-items: stretch` stretched the `<img>`.

**Obsidian (o08):** the picture at its own size, at the top of the pane.

**Now:** `align-items: flex-start` on `.image-container` (`styles/blocks.css`). The picture is drawn at its own size, centred across the pane and at its top. Pictures larger than the pane are still scaled down by their `max-width`.

**Tests:** `scripts/test-s1208-sx.mjs` part 3 writes a real 240x160 PNG into the mock vault, opens it and measures the drawn `<img>`. On 942d6cbe it measures 892x890.

**Real app (x24, x26):** both diagram tabs show 240x160.

### 4. Rough spot (SV's "Logged, not fixed"): a picture's menus lack Open, Open to the right and Make a copy

**Steps:**
1. Right-click `diagram-0.png` in the file explorer.
2. Open the picture, then click its tab's More options (⋮).

**Was:**
- The explorer menu (x07) had only Move file to…, Bookmark, Copy path and Delete.
- The tab's ⋮ (x09) had only Split right and Split down.
- The command palette's "Make a copy of the current file" is not offered for a picture. Had it been, the text-based `copyNote` would have given the copy a `.md` name, and the picture's bytes would have gone through a text read. As it is, no path wrote a broken copy; the item just wasn't there.

**Obsidian:**
- Explorer (o07): Open in new tab, Open to the right, Open in new window, Make a copy, Move file to…, Bookmark…, Copy path, Open in default app, Show in system explorer, Rename…, Delete.
- Make a copy writes `diagram-0 1.png`, byte for byte the same, opens it and selects its title.
- The image view's ⋮ (o09) has Open in new window, Rename, Move, Bookmark, Copy path, Open linked view, the system items, Reveal file in navigation and Delete file.

**Now:**
- `shell/menus.ts`, explorer: a picture gets Open in new tab, Open to the right, Open in new window and Make a copy. Audio, video and PDF get the open items and Make a copy; there is no Open in new window for them, as the embed menus already have none.
- `shell/menus.ts`, the tab's ⋮ for a picture, audio, video or PDF: splits, Open in new window (pictures), Move file to…, Bookmark, Copy path, Reveal file in navigation and Delete file.
- `fileOps.ts`, `copyNote` → `copyBytes` for a file that is neither a note nor a canvas, base or drawing:
  - It reads the bytes with `readFileBytes` and picks the next free numbered name with `freeName`, so `diagram-0 1.png` keeps its extension.
  - Names already queued (`reservedPaths`) count as taken.
  - It writes through `submitBytes`, the attachment path, which hands the write off if the vault changes. It then refreshes the file list and opens the copy.
  - Like `readFileBytes`, it stops at 20 MB and throws a notice rather than writing anything partial.

Left out, with the reasons:
- **Rename** for a picture. On 942d6cbe the explorer's rename of a picture produces a `.md` name; that is SV's finding 1, fixed on SV's open branch in the rename code this round must not touch. A Rename item here would point at that bug.
- **Open in default app / Show in system explorer.** These are not in Grove's note menus either.
- **Open linked view.** Grove has no linked view for a picture.

**Tests:** `scripts/test-s1208-sx.mjs` part 4, with a real click on ⋮, a real right-click in the explorer and real menu clicks:
- The ⋮ items are listed, and Reveal file in navigation shows the row.
- The explorer items are listed.
- Make a copy writes `SX/pic 1.png` with identical bytes and no `.md` file, then opens it.
- Open to the right opens the picture in a new pane.

On 942d6cbe the ⋮ has only the splits, and the run stops at Reveal.

**Real app (x23–x26):**
- The explorer right-click menu was open within 60 ms with the new items.
- Make a copy wrote `Attachments/diagram-0 1.png`; `cmp` reports it identical to `diagram-0.png`. It opened at 240x160 and was listed in the explorer.
- ⋮ lists the file items.
- Open to the right opened `diagram-1.png` in a second pane.

## Logged, not fixed

### 5. Rough spot (SV's "Logged, not fixed"): the explorer shows "diagram-0.png PNG" where Obsidian shows "diagram-0 PNG"

**Assessment: not safe this round.**
- `paths.ts`'s `explorerName` keeps a non-note file's extension on purpose, and `paths.test.ts` pins it (`photo.png` → `photo.png`).
- The explorer's inline rename edits that same label. If the label dropped `.png`, the rename's text would no longer be the file name. Today's main rename of a picture already gives it a `.md` name (SV finding 1). SV's open branch rewrites that rename to keep the extension, and its code reads the label as it is now.
- Changing the label before SV merges would change what the rename starts from, underneath SV's fix, and SV's tests would be run against a label they were not written for.

After SV merges, the change is small: drop the extension in `explorerName` for files that show a type tag, and have the rename add the extension back. It would need SV's rename tests rerun.

### 6. Rough spot, SV's area: Rename for a picture in the explorer and the ⋮ menu

Obsidian offers Rename for a picture in both menus. Grove's embed menu has it, and on 942d6cbe it writes a `.md` name (SV finding 1). See finding 4 for why it was left out of the new menus. Add it once SV's fix merges.

### 7. Rough spot, SU's area: a cell past a table's columns is not drawn

In finding 1, the joined paragraph became a third cell in a two-column table, and Grove drew nothing for it. Any row with more cells than the header behaves the same way, so its text can only be seen in Source mode. I did not check what Obsidian draws for such a row. How a table draws and edits its cells is SU's area (table editing), so this is logged only. Finding 1's fix removes the everyday way of getting there.

### 8. Rough spot: a reference-link definition draws as its source

`[ref]: https://example.com/ref` shows as `[ref]: https://…` in Live Preview. Obsidian dims it to `ref` and the URL. Nothing is wrong with the file; the drawing differs.

### 9. Footnote numbering (SN's area)

`Notes/Typography.md` shows a `[^8]:` definition next to the reference `^1`. Footnotes are SN's area: logged only.

### 10. Rough spot: no note suggestions after `[[` in a property value

**Steps:** in a note's properties, press Ctrl+; (the key field opens and suggests `owner` for `ow`; Enter moves to the value), then type `[[Kai`.

**Grove (y09):** the value field suggests only the values the key already has in the vault. `[[Kai Lund]]` can be typed in full, and is then written as `owner: "[[Kai Lund]]"` and drawn as a link, as Obsidian writes it.

**Obsidian (o13):** after `[[` the value field suggests notes (`Kai Lund`, `People/`), with the `#`, `^` and `|` hints.

Not fixed: the link can be typed, so the flow is slower but not broken. The suggestion would reuse the editor's `[[` completion, which lives in `wikilinkComplete.ts`, SN's file this round.

### 11. Rough spot: a reference link draws its label and brackets

`See [the docs][ref] and [ref]` draws `[the docs]` as a link with `[ref]` after it as plain text. Obsidian (o17) draws `the docs` and hides `[ref]`. Both draw `[missing][nope]` as a link though `nope` has no definition. Finding 8's definition line is the same area. Drawing only; the file is unchanged.

### 12. Rough spot: a tab whose picture was deleted while Grove was closed opens blank

After `diagram-0 1.png` was deleted outside Grove, the next start restored its tab as an empty pane with the old title and no message (y01). Closing it is one Ctrl+W. Not compared with Obsidian, as it needs a deleted file under a saved workspace.

## Open-round overlaps, carried forward (logged, not touched)

The brief names these as belonging to open rounds. They were not re-tested or changed this round (added in review r1).

- **SR item 13 (SU, table editing): ArrowDown into a drawn table from past the header row's length lands below the table.** Steps in `S1208_SR_FINDINGS.md` item 13: caret at the end of `above table` (column 11), ArrowDown, type `Z`. The `Z` lands on the blank line below the table, shown as a new row. `enter` in `editor/blocks.ts` clamps the column to the header row's source end rather than the last cell's content. This round's Backspace guard sits beside that keymap but does not change `enter`.
- **SW item 8 (SU, table editing): emptying the first cell of a table without outer pipes moves the row's other text one column left.** Steps in `S1208_SW_FINDINGS.md` item 8: `a | b` / `--- | ---` / `1 | 2` / `3 | 4`, click cell `1`, Backspace, click below the table. The row is written ` | 2`, which GFM reads as one cell. The write is in `editor/tables.ts`.
- **SR item 7 / SS item 14 (SN, wikilink completion): typing `|` or `#` while the `[[` menu is open keeps the partial text.** Steps in `S1208_SP_FINDINGS.md` item 5, as SR item 7 repeats them: type `[[Bayes`, then `|odds]]`. The result is the unresolved `[[Bayes|odds]]`. The menu is `editor/wikilinkComplete.ts`.

## The same as Obsidian (no change)

- `[ref]` inside a callout is plain text in both.
- Ctrl+B and Ctrl+I on a selected word, or with the caret inside a word, toggle that word both ways.
- Ctrl+B with an empty selection in a space inserts `****` with the caret in the middle.
- Ctrl+K on a selected word gives `[Ending]()` with the caret in the parentheses.
- Following a link out of a base with its search open, then going back (Ctrl+Alt+Left), shows the base without its search (o15, o16; Grove y04).

## Checked, fine

- `![[diag` completion opens at once. Down, Down, Enter picks `diagram-2.png`, and `|120` before the closing brackets draws it 120 px wide.
- The embedded picture's right-click menu opens at once. Its Open in new window opens a second window with the picture.
- Canvas: a double-click on empty board space made a card. The typed text, with bold and a wikilink, was saved as JSON Canvas `text` and the link drawn.
- Bases: the view switcher menu, the By status board, and dragging Tax prep from doing to done writes `status: done` into its front matter.
- Undo and redo step through the edits in order.
- Bases in a split (y02–y04): Sort A → Z on `due` from the header's right-click menu (open at once) wrote `sort: - property: due direction: ASC` to the `.base` file. Its search filtered to the four rows matching `re`. Split right from ⋮, then a drag of the divider to a 250 px pane, gave the icon toolbar with the search box on its own row and a sideways-scrolling table; a row link opened the note in that pane and Ctrl+Alt+Left came back.
- Vault search, keyboard only (y05, y06): Ctrl+Shift+F, a query, Down to a match, Enter opened the note with the match selected. 25 files, as grep finds.
- Properties, keyboard only: a value edited by click and typing was written as `status: done`; Ctrl+; opened a new key field, `ow` suggested `owner`, Enter went to the value.
- Tabs, keyboard only: Ctrl+O to open, Ctrl+T, Ctrl+Tab both ways, Ctrl+W and Ctrl+Shift+T reopening the closed tab.
- Every file the day wrote, Markdown, JSON Canvas and PNG, stayed in Obsidian's format. The vault was restored from its pristine copy afterwards.
