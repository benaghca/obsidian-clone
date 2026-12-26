# S1208 TG: a day in the real app (findings)

The real Tauri app in a private headless sway (`ROUND=tg`, its own socket), real keys, hover, clicks, right-clicks and drags.
Vault `/tmp/grove-s1208-tg-vault` (`sb-day-vault.mjs … 2026-12-23`, plus notes with PDFs, formulas, code and folds, and a
`bookmarks.json` with groups, titles, headings and searches), 1600x1000. Each finding was seen in the app first, then re-checked
there after its fix; where that was not possible it says so. "Obsidian" is what the installed Obsidian did on a copy of the vault,
offline in the same private session.

## Crash
None.

## Data loss
### 1. A daily note format with the day of the year gives two days one note — fixed
`YYYY-DDDD` wrote 23 January and 23 February both as `2026-2323`, so opening the second day opened, and typed into, the first
day's note. `DDDD` was read as `DD` twice. Other date tokens Moment has were left as letters: `E`, `L`, `LL`, `LT`, `X`, `SSS`,
`Z`, `Mo`, `Qo`, `k` and more, in daily note names, `{{date:…}}`, `{{time:…}}` and Bases. All now read as in Moment (English), except
eras and time zone names. Checked by unit tests and a template in the app.

## Broken daily flow
### 2. A code fence typed under a line of text is never closed — fixed
`Example:`, Enter, ```` ```js ````: a stray backtick stayed behind the caret, Enter did not add the closing fence, and the rest of
the note became code. The same in a list item. CodeMirror's pairing knows a fence only where it also starts its paragraph.

### 3. Enter in code indented with spaces indents with a tab — fixed
After `    return x`, Enter wrote a tab. Python refuses the mix. The new line now repeats spaces with spaces.

### 4. With the keyboard in a PDF, no hotkey works — fixed on Linux
One click in a PDF, in its tab or embedded in a note, and Ctrl+O, Ctrl+P, Ctrl+W and Ctrl+Tab did nothing until a click elsewhere: a
page hears nothing typed in a frame. Ctrl+F did not open the viewer's find bar either; the letters typed for it turned pages.
**Fix:** a small script in WebKit's viewer hands presses that are not the viewer's own to the app, and opens find.

### 5. Most of Obsidian's bookmarks did not show — fixed
Grove listed files and folders, flat and by file name. Groups, titles, headings, searches, graphs and web pages were missing, and
nothing could be put in order, grouped or renamed. Its right-click menu was the file's, with "Delete" for the note itself.
**Fix:** the view is a tree of all of them, with drag to order and group, Rename, New group, Remove, and commands for the heading
under the cursor and the current search. All of it is written to `bookmarks.json` in Obsidian's form.

### 6. Renaming a note breaks a bookmark to one of its headings — fixed
Unless the note itself was bookmarked too, the heading's entry kept the old path, in Obsidian's file as well.

### 7. A PDF link or embed always opens page 1 — fixed
`[[Manual.pdf#page=7]]` and `![[Manual.pdf#page=5]]` ignored the page, and an embed ignored `&height=300`.

### 8. A daily note whose template is missing is made blank — fixed
With the template renamed or deleted, every new day was an empty note, with nothing said; it then stood as that day's note. Now none
is made and a notice names the template, as in Obsidian.

### 9. Folds are lost on restart — fixed
They are kept per vault on this machine, as Obsidian keeps them. A note changed elsewhere meanwhile opens unfolded.

## Rough spots, all fixed
10. **"Fold all" folded the outermost heading only.** Opening the title's section showed everything. Headings and lists inside are
    folded too now, as in Obsidian.
11. **A `$$` formula under a list item was never drawn**, in Live Preview or Reading view. Obsidian draws it.
12. **The "…" of a fold was a white box in the dark theme.** CodeMirror's own style won over Grove's.
13. **A Kanban move turned a list's numbers into text** (`[1, 2]` moved to the column `1, 3` became `["1", "3"]`), in
    `edit.rs` `set_property` and its TypeScript twin alike: TC's finding 12 for closed and open notes.
14. **The calendar marked yesterday as today** once the app was left open past midnight. Checked with a moved clock in the browser
    test and, in r1, in the app.
15. **Sorted by modified time, the explorer did not follow a save** until something else redrew it.
16. **The explorer's auto-reveal was off again** after each restart.

## Logged, not fixed
- **"Create new note from template" fills `{{title}}` with "Untitled".** The name is asked for only after the note is made. Filling
  it in on the first rename would be better; Grove's own behavior, not a bug against Obsidian.
- **Web page embeds (YouTube and the like) hold the keyboard as PDFs did.** The script is kept out of other sites' pages on purpose.
- **Windows:** WebView2's PDF viewer takes the page from the link, but finding 4 is not fixed there.
- **`.obsidian` settings changed by Obsidian while Grove is open** are read at the next start, not at once.
- **A formula in a list** that starts on the bullet's own line, or stands in a quote, is still text.
- **TF's area:** a PDF card on a board ignores `#page=`; search has no button to bookmark a search (there is a command).
- **TD's area:** the outline has no "Bookmark this heading" (there is a command).

## Checked and fine
- **Daily notes:** from the palette and the calendar, past, today and future; folders in the format made with the note; the template's
  `{{date}}`, `{{time}}`, `{{title}}`; the day's dot at once.
- **Templates:** insert into a note with properties (merged), new note from a template.
- **PDFs:** pages, zoom, find from its button, the page kept across a tab switch.
- **Math:** inline, block, broken formulas in red with the reason, prices left as text, typing a block under a list item.
- **Code:** labels, copying from the label (a list's indent left out), colours, nested fences, `~~~`.
- **Explorer:** folders open and sorted as left after a restart; dragging a folder with its bookmarks following; a copy; deleting a
  note, and a folder with a note just typed in, whose last words were in the trash.
