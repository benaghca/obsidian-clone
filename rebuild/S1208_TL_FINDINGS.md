# S1208 TL — canvas and drawing links follow a rename

A working day in the real Tauri app built from this branch, inside a private headless sway (`ROUND=tl`, its own Wayland socket, 1600×1000). Real keys, clicks, right-clicks, one drag and hover. Vault: `/tmp/grove-s1208-tl-vault`. The day was weighted on canvas text cards, drawing text, rename, move and links. TK finding 7 is the gap this round closes: a rename already updated notes and canvas file cards, and left wikilinks in text cards and drawings pointing at the old name.

Ranked: crash, data loss, broken daily flow, rough spot. "Fixed" means fixed on this branch. Obsidian was not run beside Grove. What an earlier round says Obsidian does is quoted from that round.

## Crash

None. The log has Enchant spell-check warnings (aspell, hspell, nuspell and voikko are not installed) and one GTK title-bar warning. The window stayed up through the day, a quit and a start. Sway and the app were stopped at the end.

## Data loss

None observed during the original app day. Unsaved typing in a text card survived the rename, and undo of that typing kept the new link. A declined update left the note's wikilink as it was. Quit and start restored the typed line.

### A saved card and undo history in a pop-out — fixed in r8

Save a drawing nudge and a text card edit in a pop-out. Leave the card editor open. Accept Old → New in the main window, then deliver the pop-out's watcher events. On `d42bd877` the main window reported three changed links and no failures, but the pop-out created a conflicted copy with `[[Old]]`, closed the editor and lost both undo histories.

In headless Chromium the editor now stays open with the renamed link. No copy appears. Ctrl+Z on the canvas removes the typing and Ctrl+Z on the drawing reverses the nudge. Both files retain `[[New]]`. A watcher arriving before the write reply also preserves a compatible pending edit. When another writer changed the board independently, Grove kept the divergent edit in a copy and reported the path.

### A board created during confirmation — fixed in r8

With the rename question open, duplicate a linked board or create a blank board and start typing `[[Old]]` in another window. Previously the original file list excluded the new path. Accepting now updates a saved board, including the first board in a vault. Grove reports a link that remains private to the other window or survives in a new conflicted copy. The window tests cover both formats, including typing while the file index or another peer is responding.

### A save or conflicted copy in another window — fixed in r7

Rename Old to New while a plain canvas or drawing is open in a pop-out. Let another file trigger the question. Add `[[Old]]` in the pop-out, save and accept. On `984dc19a` only the other file changed and there was no warning. Both saved files now contain `[[New]]`. Declining leaves both alone. The same check covers a save during the first read or the last write.

If the peer still has the link only in an unsaved edit, or another edit restores it after that board's turn, Grove preserves the edit and reports the path. A new conflicted copy containing the link also triggers the warning, including a copy created by the backend during a checked save. Grove leaves its bytes intact and excludes it from the applied count. The regression uses independent window state with a shared mock backend.

### Restoring the old card text with one paste — fixed in r6

Keep the text card editor open while its link changes from Kept to Again. Select all, paste the exact pre-rename text and leave the editor. On `cd538420` the paste disappeared on redraw because the card still compared edits with its old text. The comparison now follows the external rewrite. The paste saves, and the rename still adds no typing history step.

### Links missed between the file list and the last write — fixed in r6

- Put the only board link in an unsaved edit. Let the save finish after Grove reads that board but before another read in the batch returns. Previously, accepting the update for another file left the old link on disk without warning. The board now appears in the question and follows the rename. A save overtaking the later versioned read also forces a retry.
- Deliver an outside change after the file list is captured but before the rename finishes. The watcher can move the pending link into a new conflict copy. Grove now warns about the copy even if it is still waiting to appear in the file list. Its original bytes remain intact and it adds nothing to the applied count.
- Type the first link in a live drawing text box, during the question, or while another file is being updated. The accepted rename now reaches that link. If someone puts the old name back after their board has already been updated, Grove keeps that edit and reports the path.

### Closing a split before its save — fixed in r5

Save an edit in split A. Edit B, switch tabs before the debounce fires, accept a rename and drag in A. On `15cad080` A could miss B's saved edit and write stale canvas content over it. In a drawing this could send the drag to a separate copy. Both now adopt the saved snapshot even after B detaches. The next drag keeps both edits and the renamed link in the original file.

### A pending link survives only in a copy — reported in r5

Add a link to Old locally. Change another card externally before the watcher responds, then accept Old → New. The conflict copy can hold the only link. Grove used to count an update even though that copy still linked to Old. It now counts only applied changes and warns the user to check the affected file and its conflicted copies. The independent copy keeps the original edit. This also covers a watcher delivering the change while the question is open.

### A failed split stayed inert after a successful read — fixed in r5

Fail the first read in a new split, then let the watcher read the same bytes as the working sibling. The new split now loads and clears its error without waiting for a change to the file.

### Save races identified in review — fixed in r4

- Fail a canvas read with a loaded sibling. The failed view stays inert and shows the error. A successful watcher read can rebuild it.
- Redirect a file card from Old to Other on disk, then rename Old to New before watcher delivery. Every changed card must reach the disk target in every split and pending snapshot for a merge to proceed. Otherwise Grove keeps unsaved work in a copy and reloads the outside board.
- Accept a rename with an unsaved edit and an outside version still linking to Old. The versioned rewrite targets the surviving file. A blocked or failed update is reported.
- Nudge one drawing split and type in another before an external edit. Each divergent scene gets its own conflict copy. The outside file stays in place.

### 1. A canvas text card and a drawing's text keep the old wikilink — fixed

TK finding 7, and TH finding C for an embed in a text card. **Steps:** `TL/Alpha.md` is linked from `Welcome.md`, from `TL/Beta.md` (a live link, a link inside a lazy-continuation fence, and a link after it), from a canvas text card with the same shape, from a canvas file card, and from a drawing text element (`text` and `originalText`). A group label, an edge label and a rectangle's text also say `[[Alpha]]`. Rename Alpha to Renamed and accept the dialog.

Was, on fe275965: the note links and the file card followed. The text card and the drawing stayed `[[Alpha]]`.

**After:** the dialog said "Update 7 links in 4 files to point at the new name?" Accepting it wrote:

- `Welcome.md`: `See [[Renamed]].` (shortest path, not `[[TL/Renamed]]`).
- `TL/Beta.md`: `See [[Renamed]].` and `out [[Renamed]]`. The fence after the lazy line still says `[[Alpha]]`.
- The canvas text card: `see [[Renamed]]` and `out [[Renamed]]`. The same fence still says `[[Alpha]]`. The file card's `file` is `TL/Renamed.md`.
- The drawing text element: `text` is `[[Renamed]]` and `originalText` is `see [[Renamed]]`. Both showed in the open split.
- Left alone: the group label `[[Alpha]]`, the edge label `[[Alpha]]`, and the rectangle's `text` `[[Alpha]]`.

`Board.canvas` stayed indent-2 JSON. `Sketch.excalidraw` stayed one line. Only the link text and the file-card path changed. (`links/surface.ts`, `links/update.ts`, `links/internal.ts`)

### 2. A lazy line under a list item drops the fence that follows — fixed

TK's review NIT, also wrong on a73fe935. **Steps:** a list item, a lazy continuation, then a fence indented under the item:

```
- item
lazy
    ```
    [[Alpha]]
    ```
```

Was: the fence reader closed the list on the lazy line, so the fence was read as ordinary text and the link inside it was rewritten.

**After:** that link stays, in `TL/Beta.md` and in the canvas text card. A link after the fence (`out [[Renamed]]`) still follows. The same shape is in `links/internal.test.ts`, checked against the editor's Markdown parser. (`links/internal.ts`, `fenceReader`)

## Broken daily flow

### A drawing selection slips into a renamed link — fixed in r7

In a live drawing text box, select the word after two links to Typed, then rename Typed to TypedLonger. The old offsets put the selection inside the second link. The selection now stays on the word and keeps its direction. The headless TL script types a replacement, leaves the box and checks both links and the replacement on disk.

### 3. Undo of typing in a text card after the rename — checked

**Steps:** double-click the text card, type a prefix, accept the rename, click empty canvas, Ctrl+Z.

The card had been ` DayHello` (the caret was at the start of the line). After Ctrl+Z the disk text starts `Hello` and still has `see [[Renamed]]`, the fenced `[[Alpha]]` and `out [[Renamed]]`. The drawing's history of the link is patched the same way in `drawing/history.test.ts`: undo of a later move keeps `[[New]]`.

### 4. Declining the update leaves the wikilink — checked

**Steps:** rename `TL/Keep.md` to Kept. The dialog said "Update 1 link in 1 file to point at the new name?" Click Don't update.

`TL/Kept.md` still says `[[Keep]]`. The canvas links from finding 1 were unchanged. File cards are retargeted on their own path, before the answer; this rename had no file card. The headless browser script covers the case that does: declining leaves `[[Keep]]` in the note and still writes the file card to `TL/Kept.md`.

### 5. A drag in the file tree — checked

**Steps:** drag `TL/Beta.md` onto `TL/Inbox`.

The file is `TL/Inbox/Beta.md`. The body is intact, including the fence `[[Alpha]]` and `out [[Renamed]]`. Nothing linked to Beta, so there was no dialog. Inbox was collapsed after the drop; opening it showed Beta and Note.

### 6. An open card editor takes the new link — checked in headless Chromium

A right-click in the file tree is a pointerdown outside the card, so the editor closes before the rename dialog. The browser script turns on `alwaysUpdateLinks` and calls `renameFile` while the card editor is still open.

The editor stayed open. Its shown text starts `ZZHello`, shows `see Later` and `out Later` (the widget hides the brackets) and still shows the fenced `[[Old]]`. On disk the card is `ZZHello`, `see [[Later]]`, the fence, `out [[Later]]`, and the file card is `TL/Later.md`.

### 7. Save during a link update — checked

The writer keeps a proposed echo separate from the last confirmed disk version. Overlapping reads are repeated and pending saves wait for the link write. The headless script checks recovery from a failed read and two drawing conflict copies. The seeded oracle varies watcher order and injects edits during writes.

## Rough spots

None new that broke a daily flow. These were already true, or they are limits of this splice, and the day did not lose text because of them.

- **Indented code** (four spaces, no fence) is still rewritten. TI left this. Not in this vault.
- **HTML blocks** can still have a link rewritten. The fence reader does not treat them as blocks. Not in this vault.
- **A drawing `text` that wraps `[[` across lines** can miss that field while `originalText` updates. Each field is rewritten on its own. Not in this vault.
- **Both `text` and `originalText` count.** One visual link stored twice was two of the seven. A rectangle is not a text element, so its `text` is left alone, and a text element with no `originalText` does not gain one.
- **There is no undo of the rename in the file explorer** (ROUND20). Undo here is the canvas step stack and the drawing's history, plus renaming the note back, which runs the same update.
- **Mixed line endings.** The backend normalizes line breaks for a versioned read and restores one style on write. A mix of LF and CRLF may change outside the link spans. Uniform CRLF is covered by the headless script and oracle.
- **Opening another file in the drawing's pane closes the drawing.** A split keeps it. The day used "Open to the right". The browser script opens the canvas with `{ where: 'right' }` for the same reason.

## Carried over from TA–TK

**Fixed here**

| Logged by | What | Where it stands |
|---|---|---|
| TK 7, TH C | a canvas text card and a drawing's text keep the old wikilink | finding 1 |
| TK review NIT | a lazy line under a list item drops the following fence | finding 2 |

**Still open.** None of these crashed or lost text in this day. The list is the one TK left, minus finding 7.

- **TI:** links in an indented code block are still rewritten. HTML blocks are the same kind of hole.
- **TI:** the Rust backlink index counts links in fenced code inside lists and quotes. The markdown rewriter now keeps the lazy-continuation fence. The parser was not changed. Welcome's backlinks stayed 0, because nothing links to Welcome.
- **TH J, F, D, E:** a right-click on a drawn callout, a table that stays painted as selected, Tab in a long table, a table command joining the next undo step. Not repeated.
- **TD:** Bases formula helpers and the two view controls that do nothing. No base was opened today.
- **TD:** Collapse all, a tag shown without its property line, and the quick switcher query `Lab/Books`. Ctrl+O was used for Welcome only.
- **TJ:** a note in two windows follows on save or on a window change, not key by key. Not repeated.
- **TJ:** only a note opens in a window of its own.
- **TJ:** a drop in the middle of a fast drag lands behind the pointer. This drag stopped on Inbox and the file moved.
- **TG:** "Create new note from template" fills `{{title}}` with "Untitled". Not used.
- **TG:** a web-page embed holds the keyboard. Not opened.
- **TB / TH:** `gst-plugins-good` is not installed, so the real app cannot play audio or video. Nothing was installed.
- **TE:** CSS snippets are not applied, by decision.
- **TI:** Ctrl+Z inside a find field under WebKitGTK. Not tried. Ctrl+Z of the canvas card worked.
- **TI:** a rename made outside Grove does not update links. Obsidian does not either (TI). Not tried.

## Checked, and the file was intact

- **Rename, accept.** Dialog "Update 7 links in 4 files". Notes, the text card, the file card and the drawing followed. Fences, the group label, the edge label and the rectangle stayed. Formatting of both JSON files stayed.
- **Undo.** Ctrl+Z removed the typed prefix and kept `[[Renamed]]` and the fence.
- **Rename, decline.** Dialog "Update 1 link in 1 file". `[[Keep]]` stayed in `TL/Kept.md`.
- **Drag.** Beta moved to `TL/Inbox/Beta.md` with its links and fence intact.
- **Menus and the switcher.** The file menu opened on the click (Open in new tab, Open to the right, Open in new window, Make a copy, Move file to..., Bookmark, Merge entire file with..., Copy path, Rename..., Delete). The drawing menu adds Export as SVG, Export as PNG and Copy as PNG. Ctrl+O opened at once; typing Welcome and Enter opened the note.
- **Typing and restart.** "Still here." was saved. The status went from 7 words / 45 characters to 9 words / 57 characters. Quit and start restored Welcome beside Sketch, with `[[Renamed]]` and the new line. Word count after the start was 9 / 57.
