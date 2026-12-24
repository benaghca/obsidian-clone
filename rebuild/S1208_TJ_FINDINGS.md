# S1208 TJ — a day in the real app (findings)

A working day in the real Tauri app on 2fbca199, inside a private headless sway (`ROUND=tj`, its own Wayland socket), with
real keys, clicks, right-clicks, drags and hover. Vault: `/tmp/grove-s1208-tj-vault`, about 300 files. "Another program" is
`wl-copy` or a small GTK program on the same private display.

Ranked: crash, data loss, broken daily flow, rough spot. "Fixed" means fixed on this branch. What Obsidian does is from its
documentation and earlier rounds' notes; it was not run beside Grove this time.

## Crash

None.

## Data loss

### 1. A note edited in two windows: one window's words went out of the note — fixed

**Steps:** open a note in a window of its own, type " two" at its end, click into the same note in the main window and go on
typing there. The note then has the main window's words only. The other window's went into "Garden shed (conflicted copy
2026-12-24 0253)", with a notice.

**Cause:** typing is saved about a second later, so the second window went on from a text without the last words, on the same line.

**Fix (`main.ts`):** a window saves what is waiting as soon as it loses the keyboard. The other window has it before the first
key there. Boards, drawings and settings are saved with it, and other programs see it sooner too.

### 2. A settings change in one window didn't reach the other, and could be undone there — fixed

**Steps:** with a note's own window open, change a setting in one window: line numbers, a bookmark, a hotkey. The other keeps the
old state until a restart. By the code, where a setting is in one of Grove's own files (`.grove`), the next change in that
window writes its older values of all the others over the file; that part was read, not tried. The test vault keeps its settings
in `.obsidian`, where changes are merged key by key.

**Fix (`settings/store.ts`):** a change is told to the other windows and applies there at once. Only the window it was made in
writes it.

## Broken daily flow

### 3. In a note's own window, Search and "Create new folder" typed into the note — fixed

**Steps:** in a note's own window press Ctrl+Shift+F and type. The words go into the note. "Files: Create new folder" makes an
"Untitled" folder, and its name goes into the note too. Outline, Backlinks, Bookmarks and the other sidebar commands did
nothing that could be seen.

**Fix (`main.ts`, `base.css`):** such a window has both sidebars, closed until a command opens one, with a button to close it.
Search, a new folder and a rename take the keyboard as in the main window. Obsidian's pop-outs have none and use the main
window's; here it works in the window being used, and also under a compositor that doesn't let one window raise another.

### 4. Paste in the menu, "Paste as plain text" and Ctrl+Shift+V did nothing with another program's text — fixed

TH's finding G, and TE's before. The same in the menus of a board and of a drawing. Files copied in a file manager did nothing
from the menu either. Nothing said why.

**Cause:** WebKitGTK refuses both `execCommand("paste")` and `navigator.clipboard.readText` for what another program copied.

**Fix (`clipboard.rs`, `outside.rs`, `editor/clipboard.ts`):** when the page's own read is refused, the backend reads the
clipboard's text and HTML through GTK. Rich text becomes Markdown, copied files are embedded and pictures attached, as with
Ctrl+V. The backend answers only just after a key or a mouse button was pressed in that window, once for each press, so a
script can't read the clipboard by itself. If the answer is late and the note was edited meanwhile, nothing is pasted.

### 5. A note's own windows weren't part of the session — fixed

**Steps:** close the main window with a note's own window open. That window stays, with no way back to the rest, and Grove goes on
running. Or quit and start again: the note's windows are gone. Or close the last tab of such a window: it stays, on "New tab".

**Fix (`noteWindows.ts`, `workspace.ts`, `main.ts`):** as in Obsidian, the main window takes them with it, after each has saved. If
one stays to ask about text it can't save, the main window stays too. The next start brings them back with their tabs. Closing the
last tab closes the window, and one closed that way doesn't come back. Switching the vault closes them, and they are there
again when their vault is opened.

### 6. Files from a file manager did nothing on a board or a drawing — fixed

Logged by TE. **Fix (`canvas/cards.ts`, `drawing/editor.ts`, `editor/outsideFiles.ts`):** copied or dropped files become cards,
where they are dropped, saved as attachments. A web link dropped on a board is a web page card. A drawing takes the first
picture and nothing else.

## Rough spots

### 7. `[[` in a table cell of a canvas card showed two lists — fixed

TH's finding H. The card's own editor opened a list for the cell's typing too (in a note it did as well, out of sight), and the
cell's own was cut off by the card. **Fix (`editor/wikilinkComplete.ts`):** the cell's list only, drawn over the board.

### 8. A restored search that failed looked empty — fixed

Nothing was shown, and opening the sidebar again didn't read it. **Fix (`shell/searchView.ts`):** it says so, has "Try again", and
is read again when the view is next shown.

### 9. "Copy search results" — fixed

All files were read in one request, a note saved while the menu was open left the item grey for good, and a file with more
lines than one read gives was cut without a word. **Fix:** 200 files at a time, the list as it was when the menu opened, and a
line that says where a file was cut (at a million lines).

### 10. A drawing's toolbar lay over the zoom buttons in half a window — fixed

With two windows side by side, "+" could not be reached. **Fix (`drawing.css`):** the toolbar moves left to stay clear of them.

## Left to other rounds, or as they are

- **Properties (TI):** "Paste" in a property's menu (`editor/properties.ts`) reads `navigator.clipboard.readText` too, so it
  does nothing with another program's text. `api.readClipboardText` is there for it.
- **Only notes open in a window of their own.** In Obsidian a canvas can too.
- **A note in two windows** follows the other after a save, about a second after a pause in typing, not key by key.
- **Rich text on a board** is pasted as its plain text.
- **An open settings window** doesn't show a change made meanwhile in another window until it is opened again.
- **A file dropped in the middle of a fast drag** lands a few steps behind the pointer, as WebKitGTK tells the page of a drag now
  and then only. With the pointer at rest it is exact.
- **Clipboard access from Windows and macOS** goes through the webview, as before.

## Checked and fine

- **Two windows:** a rename in one is followed in the other; a note's own window keeps its history, palette and quick switcher.
- **Ctrl+V:** text, rich text, a picture and copied files, in a note; text, a picture and an address on a board.
- **Drawing:** shapes, a bound arrow, copy, paste, undo, select all. **Graph:** wheel zoom and dragging a node.
- **Search:** the arrow keys and Enter from the field open the match and select it.
