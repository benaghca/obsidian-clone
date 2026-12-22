# S1208 SW findings: a real-app day on e81c8592

I spent the day in the real Tauri app, a debug build of e81c8592. It ran inside a private headless sway (1600x1000, its own Wayland socket), against a test vault in /tmp/grove-s1208-sw-vault made by `scripts/sb-day-vault.mjs` (298 files). All input went through real keys, pointer moves, clicks, right-clicks and drags.

Obsidian ran offline (no network namespace, its own HOME under /tmp/grove-s1208-sw-obs) against a copy of the vault, so each difference below could be checked side by side.

Screenshots: Grove d01–d39 and Obsidian o01–o17, in /tmp/grove-s1208-sw-shots (not committed).

**Ranks:** crash, data loss, broken daily flow, rough spot. Nothing crashed and nothing lost data.

## Fixed

### 1. Broken daily flow: Ctrl+B, a word, Ctrl+B types a stray `****`

**Steps:**
1. In any note, press Ctrl+B.
2. Type `urgent`.
3. Press Ctrl+B again.
4. Type ` items`.

**Was:** `**urgent** items****`. The second Ctrl+B saw an empty selection, so it inserted a new empty pair at the caret, which sat just before the closing `**`. The same happened with Ctrl+I (`*soft* word**`) and with every key that uses `toggleWrap`: strikethrough, inline code, Ctrl+M for math and Ctrl+/ for comments.

**Obsidian (o08):** the second press steps the caret past the closing marker, giving `**urgent** items` and `*soft* word`.

**Now:** the same as Obsidian. When the caret sits on a closing marker that the Markdown parser matched to an opener before it, the key moves the caret past the marker and inserts nothing (`editor/format.ts`).

The first version counted markers on the line, an odd count meaning "inside a span". Review r1 showed that a list bullet (`* task `), a star inside inline code, an escaped `\*`, a lone `*` in `2 * 3` and nested emphasis (`**bold *soft|***`) all upset the count. The check now asks the parse tree: the caret must sit on the last child mark of a node that began before the caret and ends right after the marker. Bullets, literal stars and openers are therefore never stepped over, and in nested emphasis each key steps past its own closer only.

Obsidian's own oddity, where Ctrl+B Ctrl+B on nothing gives `**x****`, is not copied. An empty Ctrl+B Ctrl+B still removes the empty pair, as before.

**Tests:**
- `format.test.ts`: "the same format key at the end of a span it opened steps past its closing marker", covering all six markers. Since review r1 it runs with the note's Markdown parser and covers `* task ` Ctrl+I soft Ctrl+I, `* task |*later*` (an opener is not stepped over), stars in code, escaped and lone stars, and nested bold and italic in both directions.
- `scripts/test-s1208-sw.mjs` part 1: real Ctrl+B and Ctrl+I key events, and Ctrl+I in a `* task` list item.

**Real app:** Ctrl+B urgent Ctrl+B ` items`, then Enter, then Ctrl+I soft Ctrl+I ` word`. The file on disk reads `**urgent** items` / `*soft* word`.

### 2. Rough spot (broken in a split): a base in a narrow pane cuts off its toolbar

**Steps:**
1. Open `Notes/Projects.base`.
2. Split right.
3. Drag the divider so the base's pane is about 250px wide (d15).

**Was:** the toolbar does not wrap and does not shrink. The view name and count took about 270px. Sort was half hidden, and Group, Filter, Properties, Search and New lay past the pane's edge (x 619–936 with the pane ending at 600). None of them could be reached by pointer.

**Obsidian (o10, o11):** in a narrow pane the actions drop their labels and show icons, and every control stays in reach.

**Now (`styles/bases.css`, `shell/dom.ts`):**
- Below 620px of pane width (a container query on `.bases-view`), the actions show icons only. This is the same compact look a base embed already used.
- The view name and the result count shorten with an ellipsis.
- An opened search box takes a row of its own under the controls, so the controls keep their room. Review r1 found that with a sort active (its count badge showing) the 64px box still pushed New past the edge at 250px. Now the toolbar wraps: below 620px the action buttons sit in the toolbar's own flex row (`display: contents`), the view name and count shrink first, and the search box breaks onto a full-width second row.
- An icon with no visible label shows its name as a tooltip on hover, with the app's usual delay and no fade. At normal widths the labels show as before, and no tooltip covers them.
- Menus still open on the first frame.

**Tests:** `scripts/test-s1208-sw.mjs` part 2. It drags the real divider to 250px and checks that:
- every control is inside the pane;
- hovering Filter shows "Filter";
- a click on Sort opens its menu;
- with a sort active (badge showing), every control from View to New is inside the pane and is the element under its own centre (so a half-covered button no longer passes);
- searching narrows the rows; the box is at least 100px wide on its own row and every control is still inside and clickable; Properties opens its menu while search is open;
- the same holds when the divider is dragged to its 200px minimum;
- at 760px, labels show and hovering a label shows no tooltip.

**Real app:**
- d24–d31: all nine controls fit in a 256px pane.
- d29: hovering Properties shows "Properties".
- d27: Properties opens its menu.
- d31: Search, then typing "Garden", gives one row, with New still in reach.

### 3. Rough spot (SR item 8): with the caret at the start of an embed's line, the line shows only `!` and a drawn link

**Steps:**
1. Put the caret at column 0 of a line holding `![[Sourdough]]`, for example with ArrowUp then Home (d03).

**Was:** the line read `!Sourdough`, with the link drawn, so the source could not be seen or edited where the caret was. The reveal check started at `[[` and left out the `!`.

**Obsidian (o09):** shows the whole source `![[Sourdough]]` while the caret is anywhere from the `!` to the end.

**Now:** an embed's source counts from its `!` (`editor/livePreview.ts`). The embed itself stays drawn below the line, as before.

**Tests:**
- `livePreview.test.ts`: "a caret on an embed's ! shows the embed's whole source…".
- `test-s1208-sw.mjs` part 3: real ArrowUp and Home, then a typed `Q` lands before the `!`.

**Real app:** d34 shows `![[Sourdough]]` in full with the caret at column 0, with the embed drawn under it.

### 4. Rough spot (SU finding 6): a line typed right under a table joins the table as a row

**Steps:**
1. Write a table: `| x | y |`, `|---|---|`, `| 1 | 2 |`.
2. On the very next line, with no blank line, type `3 after` (d22, d23).

**Was:** in both Live Preview and Reading, `3 after` was drawn as a third table row. The Markdown parser (Lezer's GFM table) keeps a table going until a blank line.

**Obsidian (o02–o07):**
- A line with no pipe ends the table and is a paragraph, in both views.
- A row whose leading-pipe style differs from the header's also ends the table. For example, `3 | 4` under a `| x | y |` table is a paragraph, and `| 5 | 6 |` under an `a | b` table is a paragraph in Reading view. In Live Preview, Obsidian made that last line vanish, a quirk not copied.

**Now:** a narrow parser extension (`TableEnd`, an `endLeaf` hook in `editor/syntax.ts`) ends a table leaf on:
- a line with no unescaped `|`;
- a line with no leading pipe under a table whose first line has one (`3 | 4` under `| x | y |`).

**Review r1:** the first version also ended the table the other way round, on a line *with* a leading pipe under a header without one. That split live tables: in `a | b` / `--- | ---` / `1 | 2` / `3 | 4`, emptying cell `1` in the table editor writes ` | 2`, whose trimmed line starts with a pipe, so the table ended there and `3 | 4` fell out as a paragraph. That direction is dropped. `| 5 | 6 |` under an `a | b` table stays a row, as GFM reads it, and differs from Obsidian. The direction that is kept is safe because the table editor only ever adds outer pipes (its formatting writes `| … |` rows and its re-pad never removes a pipe), so no edit in a `| x | y |` table can produce a row without its leading pipe.

**Assessment:** a narrow fix, not a broad parser change, so it was safe to make here.
- Tables are drawn from the parse tree's Table node, so both views follow without touching `editor/tables.ts` (SU's area).
- All other Markdown parsing is untouched, and quoted tables work the same way.
- The synthetic table row `wikilinkComplete.ts` parses matches the rule and is unaffected.
- Canvas text uses the plain Markdown language, so it is unchanged.

**Tests:**
- `syntax.test.ts`: "a table ends where Obsidian ends it…", covering no-pipe lines, a missing leading pipe, a leading pipe under a pipeless header (stays a row, the ` | 2` and `| 2` rows of an emptied cell too), escaped pipes, a pipe inside inline code (a lone `` `c|d` `` line is a row under a pipeless header, as in GFM, and a paragraph under a `| a | b |` header), quoted tables, a table inside a list item, and pipe paragraphs that are not tables.
- `test-s1208-sw.mjs` part 4: both views in the browser. Part 4b: a real click on cell `1` of the `a | b` table, Backspace, typing 9, Backspace, a click below the table to leave the cell (so the widget is drawn again from the parse), and Ctrl+Z back to the original note. The table keeps both body rows at every step. Run with the first version's `syntax.ts`, the click below the table drops `3 | 4` from the table.

**Real app:** `Inbox/Table under.md` (d37 Live Preview, d38 Reading) shows a 2-row table, then `3 after` and `next para` as paragraphs.

### 5. Rough spot: a bracketed word, or a callout's `[!note]` being edited, is drawn as a link

**Steps:**
1. Type `[draft] text and [x] here` (d32, d33). Or click into a callout's title so its source shows (d14).

**Was:** `draft`, `x` and `!note` were teal and looked like links, with their brackets dimmed as link marks, in both views. The parser reads any `[word]` as a possible shortcut reference link, whether or not the note defines it.

**Obsidian (o13):** a bracketed word with no `[word]: url` definition in the note is plain text, and a callout's `[!note]` is not link-styled.

**Now:** a bare `[label]` is drawn as a link only when the note defines `[label]:` (`editor/livePreview.ts`). Full references `[text][label]` and inline links are unchanged.

The first version found definitions with a line regex. Review r1 showed it missed `> [ref]: url` in a quote and took `[ref]: url` inside a fenced code block as a definition. The labels now come from the parser's `LinkReference` nodes, walking only the document and its quotes and lists. Labels are normalised as CommonMark does (case folded, runs of white space made one), so `[My  Ref]` matches `[my ref]:`. The set is cached per parse tree, so moving the caret reuses it.

**Tests:**
- `livePreview.test.ts`: "a bracketed word with no definition is text…", which also covers the callout, a defined shortcut, a full reference and an inline link. Since review r1 it also covers definitions in a quote and in a list (links), in fenced and indented code (not links), label normalisation, and the cache (the same set after a caret move, a new one after an edit).
- `test-s1208-sw.mjs` part 5: real typing.

**Real app:**
- After the fix, `[draft] text and [x] here` reads as plain text.
- The callout title `> [!note] Key idea` being edited shows plain `[!note]` (d39). Obsidian dims it slightly; Grove shows it in body colour, a small difference left as is.

## Logged, not fixed

### 6. Rough spot (Grove is safer than Obsidian): dragging a note's explorer row while its title is being edited drops the drag

**Steps:**
1. Open a note and click its inline title.
2. Type a new name, and do not press Enter.
3. Press on that note's row in the explorer and drag it to another folder (d10, d11).

**Grove:** the press focuses the file list, the title loses focus and commits the rename, the list re-renders, and the drag never starts (no ghost, nothing moves). The rename is kept, so nothing is lost. Drag again to move it.

**Obsidian (o14–o17):** the same blur and re-sort happens, but its drag then picks up whichever row is now under the pointer and moves *a different note* into the folder. In o16, "Embed caret" went into Daily.

Grove's behaviour is the safer of the two, so it is left as is.

### 7. Overlaps with open rounds, not touched

- **SR item 13** (ArrowDown into a drawn table) is table editing, SU's area.
- **SR item 7 / SS item 14** (typing `|` or `#` while the `[[` menu is open) is SN's area.
- Both are left for their rounds. Typing under a table (item 4) is fixed in the parser only. SU's table editing code (`editor/tables.ts`, the margin press in `shell/pane.ts`) is untouched.

### 8. Rough spot (SU's area, found in review r1 testing): emptying the first cell of a table without outer pipes moves the row's other text one column left

**Steps:**
1. Write `a | b` / `--- | ---` / `1 | 2` / `3 | 4`, then a paragraph below it.
2. Click cell `1`, press Backspace, then click below the table.

**Grove:** the table editor writes the row as ` | 2`. GFM reads an empty first cell before a pipe as the optional outer pipe, so `splitRow` in `editor/tables.ts` reads the row as one cell, `2`. Once the widget is drawn again, `2` shows under `a` and the `b` column is empty. Clicking the empty cell then edits `2`. The table itself stays whole (item 4). No text is lost, and Ctrl+Z restores the row. Typing into the cell again before leaving it also restores it, since the widget is not redrawn while a cell has focus.

Writing an empty first cell in a pipeless table needs outer pipes (`| | 2 |`) or the whole table formatted. That is the table editor's write, in `editor/tables.ts`, so it is left for SU.

## Checked and fine

- **Typing a bullet's `*` (review r1 check):** with "Auto-pair Markdown syntax" on, `*` at the start of a line auto-pairs to `**`, so typing `* task ` leaves `* task *`. Ctrl+I soft Ctrl+I ` more` then ends `* task *soft* more*`. Obsidian, offline, gives the same three states with the same keys, so this is left as is.
- **Notes and titles:**
  - Ctrl+N, typing the title straight away, Enter into the body, and `[[` completion (d02).
  - Ctrl+N and F2 rename inside a 250px pane (d05, d06).
  - With a title draft in one pane: right-clicking the other pane's tab commits the draft on blur.
  - Rename… from the tab menu, and a rename race between two panes: the last name typed wins and no file is lost (d07–d09).
  - In the inline title: Escape restores the old name, clicking into the note commits the new one, and F2, Ctrl+A, a name and Enter renames (Typography to "Typography v2" and back).
  - Window blur was not re-tested in SW; SQ r13 covered it.
- **Explorer and links:**
  - Plain explorer drag between folders works, and open tabs follow the note.
  - Ctrl+Enter on a link to a missing note creates the note in a new tab. An F2 rename of that note updates the link in the first note.
- **Search and navigation:**
  - Search ("simplest example", 45 results), then Down and Enter, opens the result at its match (d13, d14).
  - Keyboard tabs: Ctrl+O then Ctrl+Enter, Ctrl+Tab, Ctrl+W, Ctrl+Shift+T.
  - Ctrl+Alt+Left and Ctrl+Alt+Right move back and forward between a base and a note opened from its link.
- **Properties:**
  - Ctrl+; adds a property, written as `due: "2026-12-20"` in Obsidian's format (d19).
- **Tabs and splits:**
  - Dragging a tab to another pane, or to a pane's bottom edge to split down (d20, d21).
- **Menus:**
  - The tab, explorer and base menus open on the first frame with no animation.
- **Files:**
  - The end-of-day diff of the vault against its pristine copy shows only the day's own edits (see NOTES).
