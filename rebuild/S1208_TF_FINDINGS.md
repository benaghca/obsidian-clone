# S1208 TF — a day in the real app (findings)

A working day in the real Tauri app on 9b959057, inside a private headless sway (`ROUND=tf`, its own Wayland socket),
with real keys, clicks, right-clicks, drags, hover and wheel. Vault: `/tmp/grove-s1208-tf-vault`
(`node scripts/sb-day-vault.mjs … 2026-12-22`, 298 files, plus a folder of boat notes with properties, tags, tasks, a
400-entry log, a canvas and a drawing). Typing with a search open was measured in a vault of 5,000 notes. Obsidian ran
beside it on a copy of the vault, with its own profile and no network, for every comparison below.

Ranked: crash, data loss, broken daily flow, rough spot. "Fixed" means fixed on this branch.

## Crash

None.

## Data loss

### 1. What is typed goes into a pane that is no longer the active one — fixed

**Steps:** split two notes, put the caret in the right one, then close a background tab in the left pane with its × (or a
middle click), and type. The text goes into the right note, as it should, but the left pane is now the active one: the
status bar, the title, Ctrl+W, Ctrl+F, the mode switch and the outline all act on the left note. **Ctrl+W then closes the
wrong note.** Pressing a tab of the other pane and letting go after a short drag did the same.

**Obsidian:** closing a tab in another pane leaves the pane being worked in active.

**Fix (`shell/pane.ts`):** a tab's ×, a middle click on a tab, a pin and an unlink icon no longer make their pane active.
Any other press on a pane's tabs or header takes the keyboard along with the active pane.

Nothing was lost by itself here; it is ranked this high because the next command hits the wrong note.

## Broken daily flow

### 2. Search shows only a note's first five matches — fixed

**Steps:** search a word that is in a log 400 times. "Ship log 400", and five rows. The other 395 can't be reached from the
search. "Copy search results" also copied five per note, without saying so.

**Obsidian:** lists them all.

**Fix (`shell/searchView.ts`):** a "Show 395 more" row under the five, which brings 200 at a time; the arrow keys and Enter
work on it. The copy has every match.

### 3. Search results never change after the search — fixed

**Steps:** search, then edit, add, rename or delete a note, in Grove or in another program. The list and the counts stay as
they were until the query is typed again; a click on a match then selects the wrong text.

**Obsidian:** follows the notes.

**Fix:** the results are read again a moment after a save or a change on disk, and only while the search is on screen (or
when it is next shown). The list keeps its place, its marked row, its folds and what was opened. If nothing in it changed it
is not touched. In the 5,000-note vault, with 131,948 results for "meeting" open, typing in a note took 8 ms per key at
the median and 17 ms at worst, with no frame over 50 ms.

### 4. "Show more context" on a result jumps to the top of the list — fixed

**Steps:** scroll down the results, click a row's context button: the whole list is drawn again from the top and the row is
gone. With "Collapse results" on, it also folded the file just opened.

**Fix:** only that row is drawn again. A file opened under "Collapse results" stays open. New results replace the old ones in
one go instead of an empty list first.

### 5. A restart forgets the search and the left sidebar — fixed

**Steps:** quit with a search open and start again: the file list is shown, the query and its options are gone. A left
sidebar that was closed is open again (the right one was remembered).

**Obsidian:** keeps the view, the query and its options.

**Fix (`main.ts`, `shell/prefs.ts`, `shell/sidebar.ts`):** the left sidebar's state is saved with the right one's. The keyboard
still starts in the note.

### 6. `[priority:>2]` finds nothing — fixed

**Obsidian:** compares numbers and dates (`[due:>2027-01-01]`), without the limit itself.

**Fix:** the same, in `searchQuery.ts` and `index/search.rs`, held together by the parity corpus. `>=` and `<=` work too
(Obsidian finds nothing for them). A word after `>` is still looked for as text; Obsidian compares those as well.
In quotes it is text: `[status:">2"]` finds a note whose status is written `">2"`.

### 7. The graph leaves canvases and bases out — fixed

**Obsidian** (Attachments off): both are drawn like notes, by their whole name, and colour groups apply to them. A canvas is
linked to the files on its cards and to the `[[links]]` in its text cards, missing notes included.

**Fix (`graph/data.ts`, `graph/boards.ts`):** the same. The backend's index has no links from canvases, so the graph reads the
boards itself, each once and again when it changes, beside the drawing of the graph.

## Rough spots

### 8. With many tabs the active one can't be seen — fixed

**Steps:** 17 tabs in half a window: the last one, just opened, is past the end of the strip.
**Fix (`shell/tabStrip.ts`):** the active tab is brought into view, and a wheel over the strip scrolls it.

### 9. Search results ignore Ctrl+click, middle click and right-click — fixed

**Fix:** Ctrl+click and a middle click open a new tab, Ctrl+Alt+click a split, a right-click gives the file's menu as in
Obsidian (with Delete on the file, without it on a match). The result opened last is marked, and the arrow keys go on
from it.

### 10. A canvas and a drawing lose their place on a restart — fixed

**Obsidian** keeps a canvas's place and zoom. **Fix (`savedLayout.ts`):** saved with the tab; "Undo close tab" uses it too.

### 11. No "Convert to file…" on a text card — fixed

**Fix:** as Obsidian's: it asks for a name, puts the note where new notes go, and the card shows it in the same place with its
edges. The name offered is the card's heading, where Obsidian offers "Untitled". Undo brings the text card back and
leaves the note.

### 12. A card can't be duplicated by dragging — fixed

**A correction to TB's list, which said Alt+drag:** Obsidian's canvas help on Linux has **Ctrl+drag** for "Clone card", and
**Alt** for "Disable snapping while dragging".

**Fix:** both Ctrl+drag and, as this round's task asks, Alt+drag copy the selection with the edges inside it. Alt still
turns snapping off when it is pressed after the drag has begun. **Decided in review r1: keep both.** Someone used to
holding Alt first in Obsidian gets a copy here.

### 13. The drawing's style panel covers what is selected — fixed

A drawing fitted to the pane lay under the panel at the left and the toolbar at the top. It is now fitted beside them when it
would touch them. A pane under 570px wide keeps the full width.

### 14. A drawing has no "bring to front" — fixed

In the right-click menu and on Excalidraw's keys: Ctrl+] and Ctrl+[ by one, with Shift to the front or the back. A shape's
label goes with it. The record moves in the file's list and drops its `index`, which Excalidraw gives again by place (from
its file format; not tried in Excalidraw itself).

## Checked again

- **A restored graph tab has its links** (TB finding 9): yes, since SY.

## Left to other rounds, or as they are

- **TC has:** `/[/` says nothing about being no valid pattern; "0 results" over a list of files for `file:` and `path:`; a
  closed canvas tab, moved or deleted, that Ctrl+Shift+T brings back empty; links between tabs lost on a restart.
- **TD has:** `tag:#boat` counts 0 when the tag is in the properties. Obsidian also shows the `tags:` line under such a note;
  Grove shows the note alone, and TD does not change that.
- **"Global search and replace"** is in this round's title only. Obsidian has no replace across the vault, and neither has
  Grove; nothing was added.
- **`[status:>a]`:** Obsidian compares text too; Grove looks for ">a".
- **Send backward** passes the next shape down even when the two don't overlap, as the keys do in Excalidraw.
- A press on the empty part of a pane's header takes the keyboard from the note (Obsidian: the same).
- `gst-plugins-good` is still missing on this machine (TB finding 1).

## Checked and fine

- **Search:** words, phrases, `-`, `OR`, `/regex/`, `path:`, `file:`, `tag:`, `line:`, `block:`, `section:`, `content:`,
  `match-case:`, `task-todo:`, `task-done:`, `[property]` and `[property:value]`. The counts I compared with Obsidian
  (403, 11, 7, 3) are the same. A click on a match selects that match.
- **Tabs and panes:** reorder by dragging, a tab dragged to a pane's edge, Ctrl+W, Ctrl+Shift+T for tabs and for a whole
  pane, pinning, split down, dragged dividers.
- **Restart:** nested splits and their sizes, pins, active tabs, the active pane, a scrolled note, a graph tab.
