# S1208 TK — a day on merged main (findings)

A working day in the real Tauri app built from a73fe935, then again with this branch's fixes, inside a private headless sway (`ROUND=tk`, its own Wayland socket, 1600×1000). Real keys, clicks, right-clicks, drags and hover. Vault: `/tmp/grove-s1208-tk-vault`. The rounds RY, TD, TG, TH, TI and TJ are all on this main, so the day was weighted on where they meet: a bookmarked note open in a pop-out while a base, backlinks and search show it; a daily note from a template, then find/replace, Reading view and Export to PDF; the same note in two windows while another program writes it; the quick switcher and a rename across a note, a canvas and a drawing; a drag in the file tree; a restart.

Ranked: crash, data loss, broken daily flow, rough spot. "Fixed" means fixed on this branch. Obsidian was not run beside Grove this time. What an earlier round says Obsidian does is quoted from that round.

## Crash

None. The log has Enchant spell-check warnings (aspell, hspell, nuspell and voikko are not installed) and one GTK title-bar warning. The window stayed up through the day and through a quit and a start.

## Data loss

### 1. A bookmark titled with spaces shares an untitled bookmark's drop — fixed

TJ's `dropPathKey` in `settings/store.ts` deleted a title when `trim()` was empty. `recordedTitle` keeps a title of spaces: only a missing title and `""` are absent. Two bookmarks of one file, one untitled and one titled `"   "`, then have one drop floor. Dropping the second cancels the record of dropping the first, so both are still in the list. A later read of the file can bring the untitled one back.

There is no place in the window that saves a title of spaces, so this was not walked in the app. The rename below did keep both bookmarks of the note (one titled "Alpha", one with no title) when the file moved to `Notes/Renamed.md`.

**Fix:** a title is dropped from the floor only when it is missing or exactly `""`.

### 2. Enter in Reading view splits a list or a quote and saves it — fixed

TH finding A. **Steps:** Ctrl+E on the daily note, click a list item, press Enter.

Was: `continueList` called CodeMirror's newline command, which ignores `readOnly`, and the split was saved. Nothing on screen said the note had changed. Plain paragraphs were already safe.

**After:** Enter leaves the list, the quote and the tasks. Diff against a copy taken before the key was empty. (`editor/config.ts`)

### 3. A rename rewrites a wikilink inside a fenced block in a quote — fixed

TI logged this for TH. **Steps:** `Notes/Beta.md` held ordinary links, a link in a quote, a link in a list, and this block:

```
> ```
> [[Alpha]]
> ```
```

Rename `Notes/Alpha.md` to `Notes/Renamed.md` and accept "Update 4 links in 2 files".

Was: the fenced line was rewritten with the others. Obsidian leaves fenced code alone (TI).

**After:** the body, the quote, the list item and `Templates/Daily.md` say `[[Renamed]]`. The fenced line still says `[[Alpha]]`. Search for "Alpha" still hits that line, because the characters are still there. (`links/internal.ts`, `fenceReader` restored for quotes. A quote inside a list item is still read as text, as TI left it.)

## Broken daily flow

### 4. F2 after a click on a folder renames the open note — fixed

TI, left for TG. **Steps:** a note is open, click the Notes folder in the file list, press F2.

Was: the inline title of the open note was selected. The folder kept its name.

**After:** the folder's name is selected. Escape cancels it. Click in the note, then F2, and the inline title is selected, as before. A click on a file still opens it and leaves the keyboard in the note. (`shell/sidebar.ts`, `appCommands.ts`)

### 5. Paste in a property's menu ignores another program's text — fixed

TJ left this. TH finding G was the note's own menu, which TJ fixed; the property menu still used `navigator.clipboard.readText` only. **Steps:** `wl-copy` of

```
priority: high
owner: tk
```

on the private socket. Right-click the status row of the daily note, Paste.

Was: WebKitGTK refuses the page's read (`NotAllowedError`) and the menu returned. The note was unchanged, and nothing said why.

**After:** the frontmatter gains `priority: high` and `owner: tk` and keeps `status`, `tags` and the body. The base's row for the daily note kept `drafting`. A missed click on Remove did delete `status` once; Ctrl+Z put it back, and the base followed both times. (`editor/properties.ts`, the same `readClipboardText` a note uses. The paste is properties YAML, not a paste into the note.)

## Rough spots

### 6. Enter after a custom task continues a plain bullet — fixed

TH finding B. **Steps:** caret at the end of `- [/] already going`, Enter.

Was: CodeMirror only knows `[ ]` and `[x]`, so the next line was `- `.

**After:** the next line is `- [ ] `, on disk and as an empty checkbox. One undo takes the new item back. A line whose box is a space, including U+00A0, stays a plain bullet. `[ ]` and `[x]` are unchanged. (`editor/config.ts`)

### 7. A canvas text card and a drawing's text keep the old wikilink — still open

Confirmed this day. Rename `Alpha` to `Renamed` with the note open in the main window and in a pop-out, a base and backlinks showing it.

The canvas file card's `file` became `Notes/Renamed.md` and the card embedded the renamed note. The text card stayed `Card text links [[Alpha]]` and drew a link named Alpha. The drawing's text stayed `See [[Alpha]]`.

Link updates rewrite notes (`links/update.ts`). File cards are retargeted (`fileOps.ts`). Text cards and drawing text are not. TH finding C is the same gap for an embed in a text card. Not taken this round: it wants a JSON walk of `.canvas` and `.excalidraw`, and the day's note rewrite was the part that was wrong.

### 8. A test's 50 ms sort ceiling flakes under load — fixed as a test

`bases/edge.test.ts` timed one sort of 10,000 rows and required it under 50 ms. A busy machine fails that with a correct sort. The test now warms up, takes the median of seven runs, and compares that with the same select unsorted (`sorted < unsorted * 3 + 40`). The order is still asserted: first row `09999` / rank 9999, last rank 0. A quiet run of the file passed. A quadratic sort is still far over the unsorted select.

## Carried over from TA–TJ

**Fixed here**

| Logged by | What | Where it stands |
|---|---|---|
| TJ (known item) | spaces-only bookmark title shares an untitled drop floor | finding 1 |
| TH A | Enter in Reading view edits a list or a quote | finding 2 |
| TI, for TH | a rename rewrites `[[links]]` in fenced code inside a quote | finding 3 |
| TI, for TG | F2 on a folder renames the open note | finding 4 |
| TJ, after TH G | Paste in a property's menu, another program's text | finding 5 |
| TH B | Enter after `- [/]` gives a plain bullet | finding 6 |
| this brief | `bases/edge.test.ts` 50 ms ceiling | finding 8 |

**Already in the code on a73fe935** (read, not re-fixed)

- **TC:** `setCell` finds a property with `propNamed` (exact name, then the same name ignoring case), so a column `status` does not add a second property beside `Status`.
- **TA 5:** the layout record has `leftOpen`, and a start calls `setCollapsed("left", !layout.leftOpen)`. This day left the file tree open, so a collapsed left sidebar was not started again.
- **TA 1:** while a row's name field is focused, `render()` in the file explorer sets `redrawLater` and returns. An external add during a rename was not repeated.
- **TI / TH:** `WIKILINK` already allows an optional backslash before `|`, so `[[Note\|alias]]` in a table is a link to `Note`. Not renamed in this vault.
- **TI 16:** a note deleted outside Grove keeps its tab and shows a notice. That is the choice TI made, so a later start can still save the text. Not exercised today.

**Still open.** Confirmed today, or left as the earlier round logged them. None of these crashed or lost a note's text in this day.

- **Canvas text and drawing text** (finding 7). A file card does follow the rename.
- **TI:** links in an indented code block (four spaces, no fence) are still rewritten. Not in this vault.
- **TI:** the Rust backlink index (`index/parse.rs`) counts links in fenced code inside lists and quotes. The markdown rewriter now skips the quote fence. Search still lists the leftover `[[Alpha]]` as text. The backlink count of Renamed was 4 (Beta's three live links and the template), which is the links that point at it, so this day did not show the fence as one of Renamed's backlinks. The parser was not changed.
- **TH J:** a right-click on a drawn callout is swallowed (`ignoreEvent` in `editor/render.ts`). Not repeated.
- **TH F:** a table stays painted as selected after the caret has left it. Not repeated.
- **TH D, E:** Tab in a 300-row table, and a table command joining the next undo step. Not repeated.
- **TH H:** two `[[` lists in a canvas table cell. TJ fixed this. Not repeated today.
- **TD:** Bases "Add formula" disabled, "View options" does nothing, and `relative()`, `isType()` and regular expressions in formulas. The base this day sorted, showed the renamed note and the new daily note, and followed a property edit. Those three were not opened.
- **TD:** after Collapse all, editing a heading opens that outline branch again. Not repeated.
- **TD:** a tag found in properties shows the note and no property line under it. Not repeated.
- **TD:** the quick switcher query `Lab/Books` does not open `Lab/Books.base`. Today Ctrl+O opened a note, `Map.canvas` and `Sketch.excalidraw`, and the list included `Board.base`. That path query was not typed.
- **TJ:** a note in two windows follows the other when a save starts or the keyboard changes windows, not key by key. An outside append showed up in both windows. Typing in the pop-out was saved onto that line. No conflicted copy. Key-by-key interleaving was not tried.
- **TJ:** only a note opens in a window of its own. The canvas stayed in a tab.
- **TJ:** a drop in the middle of a fast drag lands behind the pointer. The drag of `Notes/Beta.md` onto Inbox, with the pointer at rest, moved the file to `Inbox/Beta.md`.
- **TJ:** both sidebars in a half-screen note window leave the note a sliver. Sway tiled the pop-out to 800 px. Floating it and moving it on screen showed the Update-links button; the clip before that was the window past the edge of the 1600 px output.
- **TG:** "Create new note from template" fills `{{title}}` with "Untitled", because the name is asked after the note exists. The daily note used the daily-note command and the template's date. That other command was not used.
- **TG:** a web-page embed holds the keyboard. Not opened.
- **TB / TH:** `gst-plugins-good` is not installed, so the real app cannot play audio or video. Nothing was installed.
- **TE:** CSS snippets are not applied, by decision. No snippet was turned on.
- **TI:** Ctrl+Z inside a find field does not undo that field's typing under WebKitGTK. Not tried. Find and replace of the note itself worked: "first task" became "shipped task", and the status bar's "2 words 10 characters" was the selection, which is what `counts.test.ts` records for Obsidian. The file was intact.
- **TI:** a rename made outside Grove does not update links. Obsidian does not either (TI). Not tried.
- **TH I / TC:** the multi-caret Enter test in `config.test.ts` can fail when `readForMarkup` stops at 5 ms. Not touched. The sort ceiling in finding 8 is a different test.

## Checked, and the file was intact

- **Rename across windows.** Alpha open in the main window and a pop-out, bookmarked twice, listed in a base, in backlinks and in search. After the rename both windows, both bookmarks, the base row and the file card showed Renamed. The dialog named 4 links in 2 files.
- **Daily note.** From `Templates/Daily.md`: properties, a callout, `$x^2+y^2=z^2$`, a table, tasks including `- [/]`, and a link. The link became `[[Renamed]]` because the template was one of the two files. Headings show their hash marks only while the caret is on that line.
- **Find and replace, then Reading view.** The replaced line is `- [ ] shipped task`. Reading view, then Enter, left the file as it was.
- **Export to PDF.** The GTK dialog printed to `/tmp/grove-s1208-tk-home/2026-12-27.pdf` (about 1.1 MB). `pdftotext` has the note, with the math flattened to "x2 + y 2 = z 2". The editor came back to live preview.
- **Two windows, one file.** `Notes/Shared.md` open in both. An append from the shell appeared in both. Typing at the end of the pop-out saved on that same line ("Outside wrote this line. Typed in the pop-out."). No conflicted copy.
- **Quick switcher, file menu, drag.** The file menu opened at once (Open in new tab, Open to the right, Make a copy, Move, Bookmark, the drawing exports, Rename, Delete). Dragging Beta onto Inbox moved it. Nothing linked to Beta, so there was no link dialog.
- **Restart.** Quit and start restored the daily note (priority and owner included), Sketch in the right pane, the file tree and the backlinks sidebar.
