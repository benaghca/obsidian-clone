# S1208 RW findings: a third day in the real app, on main fafea20

A day lived in the real Tauri app, the way the owner keeps his vault, on merged main fafea20 (PP, RV, PQ, PL, FW, BV, RP and RA). The weight is on what RA and RD covered least: properties editing, drawing, presenting a canvas, the calendar and dated daily notes, review templates, file rename/move/delete and recovery, export, a second window and a vault switch. Ranked worst first: crashes, data loss, broken daily flows, then rough spots. **No crashes.** The worst finds: restoring from File recovery failed every time, and after Escape in a table at the end of a note, keys edited the table out of sight.

## How it was run

- **App:** the real Tauri debug build (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-rw`, `devUrl` set to this worktree's Vite on port 1440 with `TAURI_CONFIG`), on WebKitGTK.
- **Display:** only a private headless sway: `WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1`, its own `XDG_RUNTIME_DIR=/tmp/grove-s1208-rw-run` and socket. The app, `grim`, `wl-copy` and the input driver only ever saw `WAYLAND_DISPLAY=/tmp/grove-s1208-rw-run/wayland-1`, `GDK_BACKEND=wayland`, `DISPLAY` unset, with private config/data/cache dirs under `/tmp/grove-s1208-rw-home`. `scripts/rw-day/session.sh` starts and stops it; `scripts/rw-day/in.sh` drives it.
- **Input:** RA's virtual pointer and US-keymap keyboard (`scripts/ra-day/vinput.py`), with a new `mark` command so each batch is known to be delivered before a screenshot. Its socket guard now accepts any `/tmp/grove-s1208-<round>-` socket.
- **Vault:** `/tmp/grove-s1208-rw-vault` from `scripts/rw-day/vault.mjs`: RA's day vault (≈300 notes), with:
  - daily notes in `Daily/YYYY/MM/YYYY-MM-DD` (`.obsidian/daily-notes.json` format `YYYY/MM/YYYY-MM-DD`);
  - Weekly Review and Monthly Review templates and six past weekly reviews;
  - an Excalidraw drawing `Notes/Shed plan.excalidraw`;
  - a three-slide canvas `Notes/Talk slides.canvas` (groups joined by arrows).

  A second vault `/tmp/grove-s1208-rw-vault2` was used for the vault switch.

## Findings

| # | Rank | Finding | State |
|---|------|---------|-------|
| 1 | Broken flow (recovery) | File recovery's **Restore** and **Clear history** always fail: "vault write queue is closed" | **Fixed** |
| 2 | Data loss risk | Escape in a table that ends the note leaves the caret inside the table's hidden text; typing and Backspace edit pipes and cells unseen | **Fixed** |
| 3 | Broken flow (typing dropped) | A new list property (`tags`, `aliases`, or a list name): the values typed right after naming it go nowhere | **Fixed** |
| 4 | Broken flow | The tag suggestion list stays on screen for good after adding tags, over every tab, canvas and presentation | **Fixed** |
| 5 | Broken flow | After Export to PDF (Print or Cancel) the app stays in the light print theme and the note stays in Reading view; the palette stays painted behind the dialog | **Fixed** |
| 6 | Broken flow (drawing) | In the app, every drawing text is drawn one line above its box, so a click on the words misses it | **Fixed** |
| 7 | Rough spot | A date property typed as digits ("11032026") saves the wrong date | Logged |
| 8 | Rough spot | Export to PDF defaults to "Print to LPR"; Print to File writes `output.pdf` in the app's working folder | Logged |
| 9 | Rough spot | Bases view menu: ↑↓ and Enter do not pick a view | Logged |
| 10 | Rough spot | Typing `[[` in a table cell shows no link menu | Logged |
| 11 | Overlap (RU) | Presenting a canvas: a file card shows the note's name twice | Logged for RU |

### 1. File recovery Restore and Clear history always fail (fixed)

**Steps:**
1. Open a note, type a line, then select all and type `oops`. File recovery keeps a snapshot of the note before the edit.
2. Settings → File recovery → Snapshots → View. Pick the snapshot and click **Restore**.

**Result:** the notice "Couldn't restore the snapshot. vault write queue is closed". The note stays `oops`. **Clear history** fails the same way ("Couldn't clear history. vault write queue is closed"), and the snapshots stay. This happens in a fresh session, with no vault switch first. Browsing and diffing snapshots works, so the failure only shows when someone needs it.

**Cause:** the backend commands `preserve_snapshot` (which keeps the current text before a restore) and `clear_file_recovery` take a `WriteTicket`. Since the S5 write-queue work (8bfa018, df046a5), a ticket is reserved only at IPC ingress, and only for the commands in `WriteQueue::is_write_command` that `write_dispatch::run` handles. These two were in neither list, so `take_ingress` handed them an empty ticket, and `submit` answered "vault write queue is closed". The browser tests use the mock backend, so they never saw it.

**Fix:** both commands are write commands now (`queue.rs`) and are dispatched like the others (`write_dispatch.rs`). They are queued behind earlier saves, like every other vault write.

**Test:** `every_ticket_command_goes_through_the_write_ingress` (in `src-tauri/src/lib.rs`). Every command in the handler that takes a `WriteTicket` must be in `is_write_command` and have an arm in `write_dispatch::run`. On fafea20 it fails with "clear_file_recovery takes a WriteTicket but is not a write command".

**Checked in the real app** on a debug build with the fix: Restore gives "Restored the snapshot." and the note is back on disk; Clear history gives "Cleared file recovery history." and the snapshot list is empty.

### 2. Escape in a table that ends the note edits the table out of sight (fixed)

**Steps:**
1. Make a Monthly Review from its template; it ends with the Habits table, with no line after it.
2. Click a cell (say `12`) and press Escape.
3. Type a sentence, or press Backspace a few times.

**Result:** the cell editor closes and no caret is drawn. The caret is at the end of the table's last line, inside the text the table is drawn from. Typed text goes into the table's source. Each Backspace deletes the row's closing `|` and then the cell's text, out of sight. Arrow ↓ or → out of the last cell does the same. During the day, a few Escape and Backspace presses near this table removed `]]` and a blank line from `- [[Q1 planning]]` above it, before I noticed. That is most likely this path, though I could not replay that exact sequence.

**Cause:** `leave(1)` in `editor/tables.ts` put the caret one past the table's end, clamped to the note's length. When the table ends the note, the clamp is the end of the table itself.

**Fix:** leaving forward from a table that ends the note puts the caret on the line after a blank line. It adds only what the note's end lacks: `\n\n` after a bare table, one `\n` after a single final line break, and nothing when a blank line is already there. That includes more blank lines, and blank lines holding spaces (reviews r1 and r2). With only one newline, typed text would still be a row of the table: GFM continues a table on the line right under it.

**Test:** `scripts/test-rw-day.mjs` (part K), for a table followed by nothing, by one to four newlines, and by blank lines holding spaces: click the last cell, Escape, type `after`. The note must be the table, a blank line, then `after`. Five Backspaces must take back only the typing.

**Checked in the real app:** in the Monthly Review, click `12`, Escape, type "Done for the month.": a paragraph under the table, and the table is unchanged.

### 3. A new list property drops the values typed after its name (fixed)

**Steps:**
1. In a note's Properties, click **Add property**.
2. Type `tags`, press Enter.
3. Type `review`, Enter, `weekly`, Enter.

**Result:** the `tags` row is added but stays empty, and the typed tags are gone. With a text name (`status`) the same keys work: the value field takes `draft`. Enter on a focused list row did nothing either.

**Cause:** a list, tags or aliases value is typed in the row's "new item" field (`data-part="add"`), not a `data-part="value"` field. After the name is set, the block asked to focus `value`, found none, and focused the row itself, which takes no text. Enter on the row looked only for `value` too.

**Fix:** `editor/properties.ts` focuses the row's value field, or a list's new-item field when it has no value field. That covers a new property, a renamed one and Enter on the row.

**Test:** `scripts/test-rw-day.mjs` (real keys in headless Chromium): `tags` and `aliases` typed after their names land in the note, Enter on the tags row puts the caret in its field, and a text property still works.

**Checked in the real app:** a new `aliases` property, then `Weekly` and Enter: the alias is in the note.

### 4. The tag suggestion list stays on screen for good (fixed)

**Steps:**
1. In a note's `tags` property, click the value field.
2. Type `review`, Enter, `weekly`, Enter.
3. Click another tab.

**Result:** the list of the vault's tags stays where it was, over the other note. Clicks, Escape, tab switches, a canvas, a presentation, a drawing and a base all leave it there. It went away only with a restart.

**Cause:** `shell/suggest.ts` closed its popover only on its field's `blur`. Adding a tag redraws the row, which removes the focused field. WebKit, like Chromium, sends no `blur` for a removed element, so that field's popover was never closed.

**Fix:** only one suggestion popover is open at a time. It also closes when anything else takes the focus or the pointer goes down outside it and its field.

**Test:** `scripts/test-rw-day.mjs`: after adding two tags (and an alias) and clicking the note, no suggestion list is left.

**Checked in the real app:** after adding two tags and switching tab, no list is left.

### 5. Export to PDF leaves the app in the print theme and Reading view (fixed)

**Steps:**
1. Dark theme. A note in Live Preview.
2. Ctrl+P, `export to pdf`, Enter.
3. In the print dialog, Print to File, or Cancel.

**Result:**
- While the dialog is open, the command palette that ran the command stays painted behind it.
- After the dialog closes, the whole app stays in the light theme used for printing, and the note stays in Reading view. The Reading view is saved with the workspace, so it survives a reload.

**Cause:** in WebKitGTK, `window.print()` blocks until the dialog closes (timed in the app: called at 3202 ms, returned at 5811 ms when Cancel was clicked). It sends neither `beforeprint` nor `afterprint`. `exportPdf` in `appCommands.ts` put the page back only on `afterprint`, so the page was never put back. Calling `print()` at once also meant no frame was painted after the palette closed.

**Fix:** `print()` runs two animation frames later, and the page is put back in a `finally` once it returns. The `afterprint` listener is gone. One export runs at a time (review r1): a second one before the first prints is ignored, so it can't take the print theme as the state to return to.

**Test:** `scripts/test-rw-day.mjs` (part F). It stubs `print()` the way WebKitGTK behaves: it returns when the dialog closes and sends no events. Then:
- Export to PDF is run with real keys;
- the note must be printed in Reading view;
- at least one frame must be painted between the palette closing and `print()`;
- the mode, the theme and the print classes must be back afterwards.

**Checked in the real app:**
- During the dialog, no palette is shown, and the note is in Reading view behind it.
- Cancel brings back the dark theme and Live Preview.
- Print to File also brings both back. The PDF holds the note in Reading view and the light theme, without the properties.

### 6. Drawing text is drawn one line above its box (fixed)

**Steps:** open a drawing with text (`Notes/Shed plan.excalidraw`), or add text with the text tool, and press Escape.

**Result:** in the app, the words sit about one line above the text's box. The selection outline of new text appears under the words. Clicking on the words of an existing text misses it: it selects nothing, or the shape behind it.

**Cause:** `drawing/render.ts` set `dominant-baseline="text-before-edge"` on the `<text>` and put each line in a `<tspan>`. WebKit follows SVG 1.1, where `dominant-baseline` is not inherited, so each line sat on its alphabetic baseline at the box's top. Chromium inherits it, so headless tests and snapshots looked right.

**Fix:** each line's `<tspan>` carries the baseline itself. The drawing snapshots were updated for the added attribute.

**Test:** `src/drawing/render.test.ts`, "sets the top-edge baseline on every line's tspan, not only on the text (WebKit does not inherit it)".

**Checked in the real app:** "Shed floor" and "Door here" now sit inside their boxes, and a click on the words selects the text.

### 7. A date typed as digits saves the wrong date (logged)

**Steps:**
1. In a `date` property, click the field. WebKitGTK's calendar pops up and takes the keys, so press Escape.
2. Type `11032026`, then click away.

**Result:** `2026-12-02` is saved, with no warning. WebKitGTK's date field does not move from month to day to year after two digits, as Chromium (and so Obsidian) does. The digits roll inside the month part and end on a clamped `12`. Typed with slashes (`11/03/2026`), the date is right.

**Suggestion:** advance the part after two digits in Grove's own keydown handler, or use a text field that parses the date.

### 8. Export to PDF writes `output.pdf` in the working folder (logged)

**Result:** the native print dialog opens with "Print to LPR" selected. "Print to File" names the file `output.pdf` in the process's current folder: the app folder under `npm run tauri dev`, or wherever an installed app was started. Obsidian offers `<note name>.pdf` in a save dialog.

**Suggestion:** set the print settings natively (the printer and `output-uri`) through WebKitGTK's print operation on the Rust side.

### 9. The Bases view menu has no keys (logged)

**Steps:** in a base, click the view name ("All projects ▾"), press ↓ and Enter.

**Result:** nothing moves or opens. Only a click picks "By status".

**Cause:** `bases/menus.ts` `views()` draws each view as a custom content item (icon, name, configure button), which the menu's arrow keys skip. The search field has the focus. Check Obsidian's behaviour before changing it.

### 10. No link menu in a table cell (logged)

**Steps:** in the Monthly Review's table, click a cell and type `[[`.

**Result:** the brackets are closed (`[[]]`) but no link menu opens, so a link in a cell must be typed in full. Check what Obsidian does before changing it.

### 11. Overlap with RU: a file card's name twice when presenting

Presenting `Talk slides.canvas`, the third slide's file card (`Q1 planning`) shows the label "Q1 planning" and then the note's H1 "Q1 planning". This is RD's #4, which RU owns.

## Measured in the real app (debug build, harness included)

| What | Result |
|---|---|
| Command palette (Ctrl+P), 3 runs | 68, 71, 72 ms to the first changed frame. One key through this harness is ~60 ms (RA's calibration), so the palette is up within a frame |
| File context menu (right-click in the explorer), 3 runs | 111–113 ms. A click through the driver adds ~60 ms of its own timing (move, press, release) |
| `[[` link menu (two keys), 3 runs | 118–122 ms, one changed frame |
| Add property → name list | Row and list are drawn 2 ms after the click handler, and painted the next frame (5 ms), from on-screen timestamps added for the run and removed. The 290 ms seen from outside is the click driver's timing |

## What worked (checked in the real app)

- **Daily note:** from the palette, made in `Daily/2026/12/2026-12-09.md`. The template filled the date, the long date, the time and the tags.
- **Calendar:** month back and forward, and a day click opens that day's note in its dated folder. The ribbon's calendar button opens today's note (tooltip "Open today's daily note").
- **Typing a day's plan:**
  - the `[[` menu shows the folder on its own line (RP);
  - `[[Grove launch#Plan]]` reads "Grove launch > Plan" (RP);
  - tasks continue on Enter.
- **New notes:** Ctrl+N makes a note in Inbox with its title focused.
- **Templates:** Insert template for the Weekly Review fills `week: 2026-W50` and `# Week 50 review`, and the caret ends after the template. The Monthly Review's table renders and takes typing; Tab selects the next cell's text, as in Obsidian.
- **Files:** "Move current file to another folder" put the review in `Reviews/Weekly`. Rename from the explorer's context menu works. Delete, with the vault's `promptDelete: false`, goes to `.trash/Inbox` without asking.
- **Properties:** add a text property; add tags by clicking the field; a date typed with slashes. All are written as Obsidian YAML.
- **Attachments:** a pasted image (`wl-copy` in the private session) went to `Attachments/Pasted image 20261209214415.png` and was embedded.
- **Canvas:** the canvas opens. Presenting walks the three group slides in arrow order with → and leaves with Escape.
- **Drawing:** a rectangle and a text drawn with the tools were saved to the `.excalidraw` file, keeping the existing elements.
- **Base:** the table and board views show owner links (BV, FW).
- **Search:** `tag:#followup Ben` returns results as you type.
- **Panes and windows:** Split right works. "Open in new window" opens a second window; typing there saves, and closing it leaves the main window as it was.
- **Quit and reopen:** a line typed just before closing the window was on disk. The layout, tabs and caret came back.
- **Outside change while typing (RA):** another program replaced the note by rename mid-sentence, and both its line and the typing were kept.
- **Vault switch:** "Open another vault" by path, and back through the vault menu. The layout came back.
- **Export to PDF:** through Print to File, the PDF holds the note as Reading view shows it (and, after fix 5, the app comes back as it was).
