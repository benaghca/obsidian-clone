# S1208 SZ findings: a sixteenth real-app day on main 1449167a (after SN)

- **App:** the real Tauri debug build of 1449167a. The brief names the shared target dir `/mnt/build/cargo/grove-s1208-sq`. A debug binary takes its page URL (`devUrl`) at build time, and SY was using that build with :1420. So that dir was reflink-copied to `/mnt/build/cargo/grove-s1208-sz`, and `cargo build --offline` ran there with `TAURI_CONFIG` setting `devUrl` to `http://localhost:1474`. SA, SD, SP and SQ did the same. It needed 9 s and no network, and the shared cache was not touched. The app loads its page from this worktree's Vite server on :1474, so every fix below was checked in the same app.
- **Where it ran:** a private headless sway (`WLR_BACKENDS=headless`, its own socket `/tmp/grove-s1208-sz-run/wayland-1`, `WAYLAND_DISPLAY` set to that path, `DISPLAY` unset). Input was real: a virtual pointer and keyboard with a US xkb keymap (`scripts/ra-day/vinput.py`). grim took screenshots on the same socket. vinput gained `hold MOD` / `release MOD`, so Ctrl can stay down across moves (a Ctrl+hover) and clicks.
- **Vaults:**
  - `/tmp/grove-s1208-sz-vault`: the day vault, made with `scripts/sb-day-vault.mjs` for 2026-12-22 (298 files).
  - `/tmp/grove-s1208-sz-pristine`: a copy for the end-of-day diff.
- **Obsidian:** the installed Obsidian ran offline (`unshare -U -n`), with a scratch home and config in `/tmp/grove-s1208-sz-obs`, on its own vault copy `/tmp/grove-s1208-sz-obsvault`. It ran in the same private sway (workspace 2), driven by the same input.
- **Screenshots:** `/tmp/grove-s1208-sz-shots`. `d*.png` are Grove; `o*.png` are Obsidian.

Ranked most serious first. Nothing crashed and no data was lost. Four broken daily flows and rough spots are fixed (1-4). The rest are logged with steps.

## Fixed in this round

### 1. Broken daily flow: Shift+Tab is "Unidentified" in the Linux app, so Ctrl+Shift+Tab and every Shift+Tab focus ring did nothing

Steps:
1. Open three notes in tabs.
2. Press Ctrl+Tab: the next tab, which works.
3. Press Ctrl+Shift+Tab: nothing.

A capture-phase key recorder in the app showed why. Ctrl+Tab arrives as `key "Tab", code "Tab"`. Ctrl+Shift+Tab arrives as `key "Unidentified", code "Tab", ctrl, shift`. With a US layout, xkb turns Shift+Tab into the keysym `ISO_Left_Tab`, and WebKitGTK has no DOM key name for it.

CodeMirror falls back to the key code, so Shift+Tab in the editor (outdenting a list item) worked. Every one of Grove's own handlers compares `e.key` with `"Tab"`, though, and all of them missed it:
- the hotkey matcher (`commands.ts`), so Ctrl+Shift+Tab (`workspace:previous-tab`) and any custom Shift+Tab hotkey;
- the focus ring of every confirm dialog (`confirm.ts`): Shift+Tab ran the browser default and reached the dialog's close button and then the app under the dialog (d42);
- the prompt with a side control (`prompt.ts`: the vault folder prompt's Browse button), the menu (`menu.ts`), the quick switcher (`quickSwitcher.ts`), a kanban card's move (`bases/move.ts`);
- table cells (`editor/tables.ts`, SY's area): Shift+Tab did not go to the previous cell.

| | Result |
|---|---|
| Obsidian | Ctrl+Shift+Tab goes to the previous tab; Shift+Tab goes backwards in a dialog. |
| Grove on 1449167a | Ctrl+Shift+Tab does nothing. Shift+Tab in the Delete dialog goes Delete → Cancel → checkbox → close button, and on out (d42). |
| Grove fixed | Ctrl+Shift+Tab goes to the previous tab, and wraps from the first to the last. Shift+Tab in the Delete dialog goes Delete → checkbox → Cancel → Delete (d41), and Escape still cancels. In a table, Shift+Tab goes to the previous cell (d43). |

Fix: `shell/keys.ts` (loaded with `commands.ts`, before any handler runs) gives `KeyboardEvent.prototype.key` a getter that returns `"Tab"` when the engine says `"Unidentified"` and the physical key is Tab. Every handler reads one name. No handler changed, and no file of SY's was touched.

### 2. Broken daily flow: New folder in the file explorer lost the typed name

Steps:
1. Click New folder at the top of the file explorer.
2. Type a name and press Enter.

| | Result |
|---|---|
| Obsidian | The folder takes the typed name. |
| Grove on 1449167a | The name field was there for about 300 ms, then gone, with focus on the page body. The keys went nowhere and the folder stayed `Untitled` (twice on the day: `Untitled`, `Untitled 1`). |
| Grove fixed | The folder is named `Projects 2027` from the typed text, after the watcher's report has come and gone. |

Cause: the new folder is added to the list at once, and the rename starts on its row. The file watcher then reports the folder too. The explorer redraws its whole tree on every "files" change (`render()` in `shell/sidebar.ts`), which replaced the row being edited and its field. The mock-backend browser test (test-r27f) has no watcher, so it never saw this.

Fix: while a row's name is being typed, the explorer puts a redraw off and draws once when the field closes (`editInPlace` in `shell/dom.ts` gained an `onClose`). If the row being renamed is itself gone (deleted from outside), the redraw happens at once.

Review r1: in the first version a refused name left open (a sibling's name, then a click elsewhere) kept the redraws waiting, so new files stayed invisible and the next New folder got no name field. Now only a field that has the keyboard holds a redraw back. A refused one moves, draft and error, into its redrawn row, and New folder or another Rename first commits or cancels it.

### 3. Rough spot: a block id showed in Reading view and in hover previews

Steps:
1. In a note, link to a block (`[[Bayes rule#^simplest` and pick "What is the simplest example?"). Grove writes `^b83dae` at the end of that line, as Obsidian does (`^b510e4`).
2. Open Bayes rule in Reading view, or hover the block link.

| | Result |
|---|---|
| Obsidian | Reading view hides the id (o11). Live Preview shows it, small and dim (o12). The block link's preview shows the block without its id (o10). |
| Grove on 1449167a | Reading view and the preview show "What is the simplest example? ^b83dae". |
| Grove fixed | Reading view and the preview show only the text (d37). Live Preview still shows the id, and the file is unchanged. |

Fix: in Reading view, `livePreview.ts` hides a trailing ` ^id` at the end of a paragraph, a list item, a task or an ATX (`#`) heading, and an id on its own line under a block (a code fence, a quote), whose line then takes no room (d53). A `^` inside a line, or anything inside a code block, is left alone.

Not covered: an id written directly under a table with no blank line between (GFM reads it as a table row), and one inside a table cell or an underlined (Setext) heading. Grove's own completion writes none of these. The heading and own-line forms were not compared with Obsidian.

### 4. Rough spot: no Ctrl+hover preview on a note in the file explorer

Steps: hold Ctrl and hover a note in the file explorer.

| | Result |
|---|---|
| Obsidian | A preview of the note (o16). |
| Grove on 1449167a | Nothing. Search results and backlinks already previewed this way. |
| Grove fixed | The note's preview, beside the dock (d40). A plain hover opens nothing, and Escape closes the preview. |

Fix: explorer rows for notes carry `data-preview-path`, as search and backlink rows do.

Review r1: a side panel's path was read as a link, so `Project#2.md` previewed and opened `Project.md`. Search and backlinks had the same fault on 1449167a. A row's path is now used as it is, for the preview and for what it opens (d51).

## Logged, not fixed

### 5. Rough spot: a heading or block link's preview shows the whole note, scrolled to the target

Steps: Ctrl+hover `[[Bayes rule#Why it matters]]` or `[[Bayes rule#^b83dae]]`.

- **Obsidian:** shows only that section (o15) or that block (o10).
- **Grove:** shows the whole note, scrolled so the target is at the top.

This is a deliberate earlier choice (commit 2df253e2, checked by test-round19-fixes and test-round18). Changing it is a design call, so it is left alone.

### 6. Rough spot: Reading view puts a footnote's ↩ on its own line

Steps: open a note with a footnote in Reading view and look at the footnotes at the end.

- **Obsidian:** puts ↩ at the end of the footnote's text.
- **Grove:** puts it on the line under the text (d37, last line).

### 7. Rough spot (SR item 7 / SS item 14): typing `|` or `#` while the `[[` menu is open

Typed text is kept in both apps, so this is not a bug: `[[Bayes` then `|odds]]` gives `[[Bayes|odds]]` in both.

- **`|` (d04, o02-o04):** Obsidian shows a "Display text / Bayes" row while you type the display text. Grove closes the menu.
- **`#` (d05, o05-o07):** `[[Bayes#` with no matching note shows "No match found" in Obsidian. Grove shows no menu at all.
- **Heading, block and alias completion** worked in Grove on the day: `[[Bayes rule#Why it matters]]`, `[[Bayes rule#^b83dae]]` (written to Bayes rule.md), and `[[Ada Park|A. Park]]` from an `aliases` property added with Add property.

### 8. Rough spot: Shift+End stops before `#|]]` in an unfinished link

Steps:
1. A line ends in `[[Bayes#|]]`, left by finding 7's test.
2. Press Home, then Shift+End.

The selection stops before `#|]]`, so a Backspace leaves `#|]]` behind. On lines with complete links, Shift+End selects to the end (85 to 106, correct).

### 9. Note: plain Tab or Shift+Tab across table cells pads the table's source (SY's area)

Steps:
1. Open `Notes/Compost.md`.
2. Click a cell and press Tab or Shift+Tab.

The table's source is re-aligned with padded columns (`| Term     | Meaning                 |`). The text is unchanged. Plain Tab did this on 1449167a too. Logged for SY, not changed.

### 10. Note for the harness: a lone virtual pointer jump under a held Ctrl reaches the page late

In the private sway, a single `move` while Ctrl is held is delivered to the page only at the next input event, when nothing on the page is repainting (focus on the body, no caret blinking). From the page it looks like a Ctrl+hover that opens nothing. A second small move, or a caret in the editor, delivers it at once. Without Ctrl it is delivered at once.

A real mouse sends a stream of moves, so this is the harness's one-jump pointer, not the preview code. Grove's hover code was traced to confirm it: the preview is set up as soon as the move arrives. Later rounds can use `move` twice for a Ctrl+hover.

## Checked and fine

- **Quick switcher:** `Ctrl+O`, type, `Enter`.
- **Daily notes:** "Daily notes: Open today's daily note" from the palette, with its template.
- **Footnotes:** reference and inline footnotes render as 1 and 2.
- **Hover previews:**
  - Ctrl+hover works on a link, a nested link and a footnote.
  - A plain hover previews in Reading view.
  - Escape closes the preview, and so does a scroll.
- **Footnote click:** clicking a footnote marker jumps to its note.
- **Link context menu:** opens within 60 ms; "Open to the right" works.
- **Tabs:**
  - Ctrl+W closes a tab, and Ctrl+Shift+T reopens it.
  - Ctrl+Tab cycles the tabs.
- **Bookmarks:**
  - The bookmark command writes `.obsidian/bookmarks.json`.
  - Clicking a pane item opens it, and its context menu works.
- **Search:** a search finds its matches, and clicking a match opens it.
- **Closing the window right after typing:** the text was saved. A restart restored the tab and the caret.
- **Canvas:**
  - A new canvas, with a text card holding a link.
  - Ctrl+hover works inside the card.
  - The `.canvas` JSON is valid.
- **Graph view:** opens zoomed in with dense labels, as in Obsidian (o17).
- **Lists:** Shift+Tab outdents a list item.
- **Checked after review r1** (Grove only, not compared with Obsidian):
  - **Drag:** `AAA outside` dragged from the file list onto the folder `Hash` moved the file into it on disk. Dragging tabs, canvas cards and blocks was not tried this round.
  - **Click to dismiss a preview:** with an explorer note's preview open, a click in the editor closed it at once and opened nothing.
  - **Footnote editing:** in Live Preview, a click in `[^1]: First text.`, End, then typing ` Edited.` changed that line on disk, and Ctrl+hover on the marker showed "First text. Edited.". Editing a footnote from inside its popover was not tried.
- **Delete current file:** moves the file to `.trash`; the vault has `promptDelete: false`.
- **Overlaps:** none of SV's, RY's or SF's areas were touched. Table behavior is SY's (item 9).
