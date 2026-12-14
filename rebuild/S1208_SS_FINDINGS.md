# S1208 SS findings: ninth real-app day

- **App:** the real Tauri debug build of bce0f076, built with `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-ss cargo build --offline`. It loads its page from the round's Vite server, so the fixes below were checked in the same app without a rebuild.
- **Where it ran:** a private headless sway (`WLR_BACKENDS=headless`, its own socket `/tmp/grove-s1208-ss-run/wayland-1`, `WAYLAND_DISPLAY` set to that path, `DISPLAY` unset). Input was real: a virtual pointer and keyboard (`scripts/ra-day/vinput.py`, driven by `scripts/ss-day/in.sh`), with screenshots by grim.
- **Vault:** `/tmp/grove-s1208-ss-vault`, made with `scripts/sb-day-vault.mjs` for 2026-12-13 (298 files). It holds a board with file cards (`Notes/Week board.canvas`), a base, people, daily notes, templates and images. A pristine copy is in `/tmp/grove-s1208-ss-pristine`.
- **Obsidian:** the installed Obsidian 1.15.1 ran with no network at all.
  - It ran in its own user and network namespace (`unshare -U -n`, loopback only), so its update check failed with `ERR_INTERNET_DISCONNECTED`.
  - Its config, home, data and cache were under `/tmp/grove-s1208-ss-obs`, and its window was in the same private sway, driven by the same real input.
  - Its vault was a fresh copy of the pristine vault, `/tmp/grove-s1208-ss-obsvault`.
  - `~/.config/obsidian` kept its modification time (2026-12-07 18:11:41).
  - Afterwards it was stopped by its own process group.
- **Screenshots:** `/tmp/grove-s1208-ss-shots`. `d*.png` are Grove; `o*.png` are Obsidian.

The day was weighted on what earlier days covered least and on what the SK merge changed:
- boards after renames, moves and restarts, file cards, and saving from two windows;
- then everyday editing, links, embeds, tables, bases, search, tabs and splits, and keyboard-only use.

Ranked most serious first. Nothing crashed and no data was lost.

## Fixed in this round

### 1. Broken daily flow: after an undo took a table away, Ctrl+Shift+Z did nothing

Steps (d13, then a fresh note):
1. In a note, run "Insert table" from the palette and type `A`, Tab, `B`.
2. Press Ctrl+Z three times. The table is gone, which is right.
3. Press Ctrl+Shift+Z: nothing happens, however many times it is pressed.

Focus had fallen to the page. The cell being edited was destroyed with the table, and nothing took the keyboard back. Hotkeys that go through the palette still worked, but undo, redo and the arrows reach only a focused editor. Typing a letter happened to land in the note, and that cleared the redo history.

The same happened on the third Ctrl+Shift+Z of a redo run, when the redo moved the caret out of the cell being edited.

Obsidian (o12–o14): after the same steps, Ctrl+Shift+Z brings the table and its text back.

**Fix (`editor/tables.ts`):** the cell editor is now closed in one place, `dropCell`. If the cell had the keyboard, and once it is gone nothing else has focus, the note's editor takes the keyboard back. This covers the widget being destroyed (the undo) and the cell being left (the redo).

### 2. Broken daily flow (SR item 11): Ctrl+O right after "New canvas" lost the typed name to the new board

Steps (d02, d26):
1. In an empty tab, click "New canvas".
2. Press Ctrl+O at once and type `Ada`.

The quick switcher opened. About 10 ms later the new board was drawn and took the keyboard, so `Ada` went to the board. The switcher stayed on screen, empty and without focus.

Obsidian (o02): the switcher keeps `Ada` and lists Ada Park.

**Fix (`shell/pane.ts`):** a board or drawing that is drawn while a modal is open no longer takes the keyboard. It takes it once the modal has gone, if its pane is still the active one and nothing else has focus by then. In the real app (d27), the switcher kept `Ada` and listed Ada Park. Escape then gave the board the keyboard, and picking a note opened it.

This is only the focus line where a board or drawing is drawn. SQ's title handling in `pane.ts` is untouched.

### 3. Rough spot: a board's file card kept a deleted note's text, even on a board opened afterwards

Steps (d21–d24):
1. With `Notes/Week board.canvas` open, drag `Habit loops` from the explorer onto the board (a file card).
2. Delete `Habit loops` from the explorer.

The card still drew the note's full text. Closing the board and opening it again drew the same text, from the embed cache. Double-clicking the card did nothing, and nothing was written, so no file was recreated.

Obsidian (o05–o07): while the board stays open, it also keeps drawing the deleted note. Opened again, the card says `"Notes/Grove launch.md" could not be found.`

**Fix (`editorHost.ts`):** when a file list arrives, the embed host drops its cached text for notes that are no longer in the list. A watched note that leaves the list, or comes back, is read again and its watchers are told.

In the real app (d28), the card read `File not found: Notes/Habit loops.md` straight away. When the file was put back on disk, the card showed the note again.

### 4. Rough spot (SR item 12): no "Delete current file" (or Move, Reveal, Copy path) on a board

Steps (d11):
1. Open a board.
2. Ctrl+P, `current file`.

Only "Make a copy of the current file" was offered.

Obsidian (o03) offers Delete, Move, Reveal and both Copy path commands on a canvas, plus a few more.

**Fix (`appCommands.ts`):** these five commands now use the active file, which includes a board or a drawing (as "Rename file" and "Make a copy" already did). In the real app, the palette's Move put the board back in `Notes/`, and the tab followed. Delete moved a scratch board to `.trash/`.

**Found while checking:** a deleted board's tab showed the empty "New tab" page, but its header kept the board icon and had no title (d29). A deleted note's tab reads "New tab" (d30).
- **Fix (`tabs.ts`, `tabForgets`):** a tab whose file view (a board, base, drawing, image, audio, video or PDF) loses its file goes empty, as a note's tab does.
- A graph or backlinks pane keeps its kind.
- In the real app, the header now reads "New tab" with no icon (d31).

### 5. Rough spot (SR item 9): a file dropped on a drawn embed was glued onto the embed's line

Steps (d15):
1. Open `Notes/Grove launch.md`.
2. Drag `Habit loops` from the explorer and drop it on the drawn `![[diagram-0.png]]`, on either half.

The line became `[[Habit loops]]![[diagram-0.png]]`. The pointer was over the image, and the nearest position was the start of the embed's line.

Obsidian (o10, o11): a drop on either half of the drawn image inserts nothing. A drop on a line of text inserts the link there (`3. Review[[Habit loops]]`).

**Fix (`shell/treeDrag.ts`):** while a file is dragged over an embed drawn in the note, or over a block drawn in place of its source (a table, a callout), the caret does not follow and the drop inserts nothing. The file is not moved either, as in Obsidian.

In the real app, drops on both halves of the image and on a drawn table changed nothing, and a drop on a line of text still inserted the link. SR's lineBoundary.ts and blocks.ts are untouched.

### 6. Rough spot (SR item 6): base columns started header-sized and cut names and links short

Steps (d14): open `Notes/Projects.base`. The file name and owner columns showed `Conferen…`, `Ivo Bra…` and so on, with the table's free width all in the last column.

Obsidian: SR found that Obsidian fits base columns to their cells.

**Fix (`bases/view.ts`):** the automatic width of a text column also measures the first screenful of rows (40), up to 320 px. Header, date and pill rules are unchanged. A double-click on a column edge still fits every row, with no cap.

In the real app (d32), every name and owner shows in full. Opening and painting a 3000-row base took 29 ms in the regression test's headless Chromium.

### 7. Rough spot (SR item 5): a cell left by Escape or a click stayed padded wider in the source

Steps (d13):
1. In a table, Tab into a new row and type `Ops`.
2. Press Escape.

The source row stayed `| Ops           |       |`, wider than the rest. Tab and Enter re-pad the table; Escape and a click away did not.

Obsidian: SR found that Obsidian keeps a table aligned however a cell is left.

**Fix (`editor/tables.ts`):** leaving a cell by Escape, an arrow or a click elsewhere re-pads the table.
- Only padding changes: `padChanges` compares each cell between pipes and changes the middle that differs, so typed text is never rewritten. If the table's shape would change, it does nothing.
- The re-pad is an undo step of its own, as Tab's re-pad already was. Ctrl+Z first takes back the leaving (the source as typed, the caret back in the cell), then the typing. Undo and redo give back each exact source, also past the edit that made the table (review r2). An undo or redo never causes a re-pad, nor does a change from disk or another window: only typing in the cells does (review r3). At the end of the note, the re-pad and the line breaks added under the table are one undo step.
- Only a visit that changed the table re-pads it. A hand-written table such as `|---|---|`, clicked into and left as it was, keeps its source, so opening and reading a note never rewrites it.

In the real app, Escape and a click away both left the source aligned. Ctrl+Z took `Ops` and then `Ada` away, and Ctrl+Shift+Z brought them back. After review r2 the first Ctrl+Z takes back the padding; see `NOTES_S1208_SS.md`, "Review r2 fixes".

As before this change, intermediate undo states can show uneven padding (for example `| Ada      |`). The text is right at every step; see item 11.

## SK items 5–7, re-checked (no regression)

- **Page Down and Page Up in Reading view:** they page `Notes/Long reference.md` by 882 px each way.
- **Escape in the search pane:** it gives the keyboard back to the note (d16).
- **Backlinks while a base is active:** both "Linked mentions" and "Unlinked mentions" are shown (d18).

## Not fixed: steps for another builder

8. **Closing a split's last tab with a base or board on the other side leaves focus on the page** (rough spot, keyboard-only use).
   - Steps: open `Notes/Projects.base`, run "Split right", and press Ctrl+W.
   - The split closes and the base is active, but focus is on the page body, so the base's own keys do nothing until a click. Hotkeys still work.
   - With a note on the other side, the note gets the keyboard.
   - Cause: `Workspace.closeTabs` refocuses only a note's editor. A board or base is focused only when it is drawn, and closing the other group does not redraw it.
   - Not fixed: it needs a new focus path from the workspace into the pane (`shell/pane.ts`, next to SQ's area). Not compared with Obsidian.
9. **Ctrl+Shift+T after closing a split's last tab reopens it as the first tab of the remaining group** (minor), not in a split or at its old place. Not compared with Obsidian.
10. **Search results by keyboard** (minor, not compared with Obsidian).
    - In the search pane, Down moves between files, not between matches.
    - Enter opens the file at its top rather than at the match: for `"Rust ownership"`, `2026-10-14` opened on line 7, while the match is on line 12.
11. **Undo through table edits passes through unevenly padded states** (cosmetic, source only; already so on bce0f076). For example, `| Ship notes | Ada      |` appears as an intermediate state. The text is right at every step.
12. **A base tab is not the "current file"** for Delete, Move, Reveal and Copy path (minor).
    - `file()` in `appCommands.ts` covers notes, boards and drawings.
    - Adding bases would also change "Rename file" (F2), which focuses a note's inline title for anything but a board or drawing. Left alone.
13. **A board tab left nameless by a delete before fix 4 stays so in a restored layout** until it is closed (cosmetic, one-off).
14. **SR item 7** (`|` or `#` typed in the `[[` menu) belongs to the open SN round: not re-checked or touched.
15. **A table that ends the note (no final newline): after a click below it, typed keys change nothing** (pre-existing, found in review r3's checks; the same with bce0f076's `tables.ts`).
    - Steps: click below such a table. The caret goes to the end of its last line, inside the drawn source, and no cell opens; typing does nothing.
    - Clicking a cell twice and typing then loses the keys as well. In Chromium, and with a paragraph after the table, this works.
    - Details are in `NOTES_S1208_SS.md`, "Review r3 fixes".

## Checked and fine

- **Boards after renames and moves:**
  - Renaming `Notes/Grove launch.md` with the board open updated the file card's path and drawn title. All 32 links in notes were updated too.
  - Moving `People/Ada Park.md` into `Notes/` by drag, with the board closed, rewrote the closed board's card path.
  - Moving the open board itself into `Templates/` and back (by drag, then with the palette's Move): the tab followed. A new card was saved to the new path, and the old path was not recreated.
- **Board after a restart:** a card typed in just before quitting was saved and drawn after relaunch, together with the renamed file card (d07).
- **Two windows:**
  - With the board open in a second window, each window edited a different card. Both edits were saved, and each window showed the other's edit (d08, d09).
  - A rename made in one window moved both windows' cards (d10).
- **File cards:** dropping a note from the explorer onto the board added a file card at the drop point (d21). A drop on the right sidebar did nothing.
- **Everyday editing:**
  - Today's daily note was made from its template.
  - Typing tasks and a `[[Ada P` link picked from the menu painted at a median of 8 ms per key, 18 ms at most, with no hitches.
- **Tabs and focus:** the file explorer's context menu opened at once; menus open with no animation. Split right, Ctrl+Tab, and Ctrl+W within a group kept the keyboard on the newly active tab.
- **Delete:** deleting a note with "Ask before deleting" off sent it to `.trash/`.
