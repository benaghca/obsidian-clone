# S1208 TU: backlinks, tags, graph and navigation in a large vault

A working day in the real Tauri app built from this branch (debug build, main `434a098a`), inside a private headless sway with its own runtime dir, HOME and vault under `/tmp/grove-s1208-tu-*`, at 1600×1000. Real hover, clicks, right-clicks, drags and typing. The vault has 4,608 notes: 4,000 generated ones, 600 daily notes that each link to `Project Atlas` and also name it in plain text, some people, and a reading list. `Project Atlas` has 1,006 backlinks.

Ranked: crash, data loss, broken daily flow, rough spot. "Fixed" means fixed on this branch. Obsidian was not run beside Grove.

A "hitch" is a gap of more than 50 ms between two frames of the page.

## Crash

None. The log has only the known Enchant plugin warnings. Two normal quits and restarts kept the tabs and panes.

## Data loss

None seen.

## Broken daily flow

### 1. Backlinks on a hub note stalls typing and note switching (fixed)

**Steps:** open `Project Atlas`, open Backlinks, type a few words and pause; then switch to `Reading List` and back.

**Was:** each autosave held the page for 150 to 195 ms, though the list had not changed. Each switch to or from the hub took 164 to 188 ms, and 183 ms even with Linked mentions folded. With any other side panel in place of Backlinks, or the sidebar closed, typing had no hitch.

**Cause:** every read of the index rebuilt all 1,006 groups in one go (27 to 42 ms of script, 60 to 92 ms of layout), and a switch did that twice.

**Now:** typing has no hitch. A switch has hitches of 51 to 96 ms, and none with the section folded. Only new or changed notes are drawn, about 120 rows a frame. The sort menu opens at once, even while the rest of the list is still being drawn.

### 2. Unlinked mentions says "none" on a hub that has hundreds (fixed)

**Steps:** in Backlinks on `Project Atlas`, open Unlinked mentions.

**Was:** "No unlinked mentions found.", with 600 daily notes naming it in plain text. The search returns at most 500 lines, one per note first. Those lines were nearly all links to the note already, so they were dropped and nothing was left.

**Now:** the pane asks for more lines until it has 500 mentions or there are no more. It lists 500 and shows `500+`. **Link** on the first one wrote `[[Project Atlas]]` to that daily note, and the row moved to Linked mentions (1,006 to 1,007).

### 3. Backlink rows ignore Ctrl+click, middle click and right-click (fixed)

**Steps:** Ctrl+click a backlink, or a note's name above its backlinks.

**Was:** the note opened over the hub, in the same tab. A middle click and a right-click did nothing. In Outgoing links, a right-click did nothing, nor did a middle click, and Ctrl+hover showed no page preview. Bookmarks showed no preview either.

**Now:** Ctrl+click and middle click open a new tab. Right-click gives the file's menu, as in Search. Ctrl+hover previews outgoing links and bookmarked files.

### 4. Enter in a list or quote depended on how busy the machine was (fixed)

This is the intermittent failure of `src/editor/config.test.ts`, "Enter with several carets keeps a nonbreaking space at every one of them". It was a real product problem, not a test problem.

**Steps:** two carets, each on a list item or quote line with a nonbreaking space; press Enter while the machine is busy.

**Was:** Enter read the note through a corrected copy only while a 5 ms clock allowed. A pause of 6 ms at the wrong moment, forced in a test, made both carets lose their list marker. Text was never lost, but the list did not continue.

**Now:** the limit is a count of copies, not a time. A parse that one pause cut short is allowed to finish, for up to 100 ms.

### 5. Unlinked mentions says "none" when hundreds of others are in code (fixed, from the review)

**Steps:** a note named inside code blocks in 620 notes and in plain text in three; open Unlinked mentions on it.

**Was:** "No unlinked mentions found." The first 500 found were all in code, and the list was cut before they were taken out.

**Now:** the three are listed. Only mentions in a note's text count towards the 500.

The filter had the same fault: on a hub with more than 500 mentions, filtering for a note past the first 500 also said "No unlinked mentions found." It now looks at every mention, and only those that pass it count.

## Rough spot

### 6. The graph of a large vault opened on an empty hole (fixed)

**Steps:** press Ctrl+G in a vault whose graph was never zoomed.

**Was:** the graph opened at zoom 1 on the middle of the layout, which here was a gap: an almost empty view until you zoomed out.

**Now:** it opens showing all 4,609 nodes, and stays fitted until you pan, zoom or drag a node. A saved zoom is still used as it is, except a saved zoom of exactly 1: Obsidian's `graph.json` writes `scale: 1` for a graph that was never zoomed too, so that one opens fitted.

## Checked, no problem found

- Tags: the pane, a click on a tag with 600 results, the back key.
- Hover previews in the editor, the file explorer and backlink rows.
- Bookmarks: click, drag to reorder, rename from the menu.
- Graph: zoom, pan, drag a node, hover, right-click, no hitch. The sidebar's local graph takes 120 to 130 ms the first time and about 35 ms after.
- Quick Switcher between notes: 11 to 14 ms per Enter, no hitch.
- Unlinked mentions in Outgoing links.
