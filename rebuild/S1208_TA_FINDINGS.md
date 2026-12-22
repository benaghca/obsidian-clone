# S1208 TA — a day in the real app (findings)

A working day in the real Tauri app on 78f0527b, inside a private headless sway (`ROUND=ta`, its own Wayland
socket), with real keys, clicks, right-clicks, drags and wheel (`scripts/rw-day/in.sh`). Vault:
`/tmp/grove-s1208-ta-vault` (`node scripts/sb-day-vault.mjs … 2026-12-22`: 298 files, 286 notes, a base, a
canvas, attachments, daily notes, templates; `alwaysUpdateLinks: true`). Window 1600×1000, two note panes (the
left one about 270px), right sidebar open.

Ranked: crash, data loss, broken daily flow, rough spot. No crash was found.

## Data loss

### 1. An explorer rename is dropped when the tree is redrawn, and the keys that follow go elsewhere (logged: SZ is fixing it)

**Steps:** right-click a file in the explorer (diagram-3.png) → Rename…; while the field is open, a file is
added anywhere in the vault (here `printf … > Inbox/outside.md` from a shell; in a day it is a sync, a second
window, a new daily note, the watcher catching up). The explorer draws its whole tree again (`render()` in
`shell/sidebar.ts`, on every structural "files" change), the field goes with its row, the file keeps its old name,
and what was typed is lost. An external *edit* (appending to a note) does not do it; an add, delete or rename does.

The first time this happened in the day, the next keys went into the open note: Ctrl+A then "shed plan.png" +
Enter replaced the whole of `Notes/Git internals.md` on disk with `hed plan.png` (13 bytes). Three Ctrl+Z in
that note brought it back byte for byte (checked with diff against the pristine copy). A second run of the same
steps dropped the field and the keys went nowhere (Ctrl+A selected the window's text); where focus lands depends
on what held it before the rename.

**Obsidian:** adds the new file's row in place; a rename in progress elsewhere in the tree is not cancelled (not
re-checked in Obsidian this round).

**Not fixed here.** SZ's worktree has an uncommitted fix for the same cause (its own finding: a new folder's rename
dropped by the watcher's report): `render()` is put off while a row's name is being typed, and runs when the field
closes (`editInPlace` gains an `onClose`). Both fixes touch the same lines of `sidebar.ts` and `dom.ts`, so TA
left this to SZ (brief: log overlaps, do not fix). For SZ's check, TA's real-app steps above (an external *add*,
not only the new folder itself) and these cases are worth covering: half a name typed, a file added elsewhere, the
rest typed, Enter renames to the whole name; Escape after the redraw keeps the name; the file itself removed while
its name is typed renames nothing and no key reaches the open note.

## Broken daily flow

### 2. `[[` in a Canvas text card shows almost nothing (SN finding 5) — fixed

**Steps:** a new canvas, double-click the board for a text card (default 250×60), type `Sprint idea: [[Grove la`.
Only a sliver of the menu showed under the card's bottom edge and the card grew a sideways scrollbar; at a smaller
zoom the menu shrank with the board. Enter still picked "Grove launch" (RZ's rule: the first row's top shows).

**Obsidian:** the suggestions are drawn over the board, whole, at the interface's size.

**Fix:** the card's editor draws its tooltips on the page, over the board (`tooltips({ parent })` in
`editTextCard`, `canvas/cards.ts`), outside the card's clip and the board's transform, so the menu is whole and at
full size, and as wide as the pane allows whatever the board's zoom (review r1). It follows the card when the board pans or zooms or the card is dragged (`repositionTooltips` on a style
change of the card or the board), the wheel over it scrolls its list and not the board, a click on an option picks it
and keeps the card in editing, and Escape still closes the menu first and the card second. A table in a card keeps
its cell menus where they were (RZ's cell rules are unchanged). Test: `scripts/test-s1208-ta.mjs` parts 1 and 3.

## Rough spots

### 3. Long rows in a narrow `[[` menu were cut off (SN finding 7) — fixed

**Steps:** in a pane of about 270px, type `[[2026-11-11 Grove`. "2026-11-11 Grove launch sync 90" ended at the
menu's edge with no ellipsis, so "… sync 40" and "… sync 90" looked the same.

**Obsidian:** wraps such a row onto a second line (SN's comparison).

**Fix (CSS, `styles/editor.css`):** an option's name may wrap inside its row; a heading or alias row, which keeps a
one-line height, ends the name in an ellipsis. The label is a flex/grid item, so the row's own `text-overflow` never
reached it. Test: `scripts/test-s1208-ta.mjs` part 2.

### 4. A narrow pane scrolls sideways while its `[[` menu is open (logged: SZ's area)

**Steps:** as in 3; while the menu is open the pane shows a horizontal scrollbar, which goes when the menu closes.

**Cause:** `.workspace-leaf` has `container-type: inline-size`, which brings layout containment, so the leaf is the
containing block of the menu's `position: fixed`; CodeMirror sees the offset parent and switches the tooltip to
`position: absolute` inside `.cm-editor`, which is inside the pane's scroller (`.view-content`). The menu is then
placed so that its right edge may reach `pane.right - 2` (`menuShift(…, pane.right, …)` in
`editor/wikilinkComplete.ts`), which is past the scroller's stable scrollbar gutter: the scroller overflows by a
few pixels. A likely one-line fix: bound the menu by the editor scroller's client right instead of the pane's
right. Not done here: `wikilinkComplete.ts` is SZ's (wikilink completion).

**Obsidian:** no sideways scrollbar (its suggestion popover lives outside the pane).

### 5. The left sidebar's collapsed state is not kept across a restart (logged: RY's `main.ts`)

**Steps:** collapse both sidebars, wait 3 s, close the window, start the app again: the right sidebar is still
collapsed, the left one is open again. The layout saves `rightOpen` only (`main.ts`, the layout record and its
restore); the left dock always starts open.

**Obsidian:** `workspace.json` keeps `left.collapsed` and `right.collapsed`; both come back.

Not fixed here: `main.ts` is RY's.

### 6. A Canvas text card cuts a wrapped line at its bottom edge (left as is)

A default 60px card holding `Sprint idea: [[Grove launch]] next` wraps "next" onto a second line, cut through the
middle by the card's edge until the card is selected (then it scrolls). The card keeps its size as typed text
grows, as in Obsidian; a card that grew to its text would be a change of format behaviour (sizes are saved in the
`.canvas`), so it is only noted.

### 7. A selected edge's toolbar sits over a card's text (left as is)

Select the edge between two cards stacked one above the other: its toolbar (delete, colour, …) is drawn at the
edge's middle and here overlaps the upper card's text. Low; not changed.

## Not reproduced

- **SN finding 6** (a pane under ~300px wraps wider than the pane): at about 270px the note's text wraps to the
  pane and there is no sideways scroll. Fixed on main by SQ.

## Checked and fine

- **Canvas:** new canvas, text cards by double-click, typing with real keys, edge drag from a card's bottom handle to
  another card (`fromSide: bottom`, `toSide: top` saved), undo/redo of the edge, Ctrl+A then drag moves every card
  and undo puts them back, handles show only near the edges, the board-menu "Create group" (an empty group at the
  point, as designed; the selection menu offers "Create group" around a selection). Close and reopen: the cards,
  their text and the edge came back as saved; the file is JSON Canvas.
- **Narrow splits and layout:** two panes, one about 270px; dragging the divider resizes both; tabs; both sidebars
  collapse and expand at once; quit and reopen restores panes, tabs, widths and the right sidebar (see 5 for the left).
- **Post-SV flows:** an image renamed from the explorer ("diagram-0.png" → "shed plan.png") updated its three embeds; a drawing
  renamed with F2 ("Shed sketch") updated its embed and its aliased link, and moved to Attachments updated a link by
  path (`[[Inbox/Shed sketch.excalidraw]]` → `[[Shed sketch.excalidraw]]`); a base renamed with F2 (Projects → Work
  board) updated its embed and a link by path, stayed open with its 10 rows, and moved back to Notes updated a link by
  path (these four in review r1, in the real app, read back from disk); a person renamed from a base's link menu
  (Eli Novak → Eli Novakova) updated all 45 linking notes and the base's cell; the base link menus (row name with
  Delete file, property link without) match SV; a note dragged onto a folder moves on disk; search "internals" gives
  171 results, a click on a match opens the daily note at the match.
- **Graph view:** opens with every note; wheel zoom (labels fade out when zoomed out), pan, hover a node (its links
  light up, its path shows), click a node opens the note in the graph's tab. Filters/Groups/Display/Forces panel opens.
  Filters (review r1, in the real app): the search `path:People` leaves exactly the 12 People notes; Tags adds their two
  tag nodes; clearing the search brings every note back; "Existing files only" removes the unresolved nodes; the
  choices are saved in `.obsidian/graph.json` (`search`, `showTags`, `hideUnresolved`). Unverified: the Attachments and
  Orphans toggles, and the settings inside Groups, Display and Forces.
  It opens at the saved zoom (1 by default, as Obsidian's `graph.json`), which for 286 notes is dense.
- **Drawing editor:** a new drawing from the ribbon, a rectangle and a text label, the style panel opens at once;
  saved as `.excalidraw` in Inbox.
- **Outline, Backlinks, Tags, Bookmarks:** outline of the open note; 45 linked mentions for Eli Novak; the tag tree
  with nested `#project/grove` and counts; Bookmark from the file menu writes `.obsidian/bookmarks.json` and the
  bookmark follows a rename.
- **Templates and Daily notes:** today's note from the calendar made `Daily/2026-12-22.md` from `Templates/Daily`
  (date, tags, sections); "Templates: Insert template" → Person put its properties at the top of a note that had none
  and its body at the caret, with `{{title}}` filled.
- **Callouts, Properties, Settings:** `> [!tip] Remember` typed key by key renders as a callout and is saved as typed;
  a property value edited in the Properties block is written to the front matter; Settings search finds "Readable line
  length" and the toggle writes `.obsidian/app.json` at once.
- **Menus:** every menu and popover in the day opened at once, with no animation.
