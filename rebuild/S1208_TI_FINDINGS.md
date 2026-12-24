# S1208 TI findings: the quick switcher, renames and links, outside changes, properties, find and replace

A day in the real Tauri app on merged main ab4e78d8, in a private headless sway, with real keys, clicks, right-clicks and drags. Vault: `/tmp/grove-s1208-ti-vault` (299 notes). Obsidian 1.15.1, offline, did the same steps on a copy of the vault.

The app was round TE's debug binary (from before its merge) with its dev server port changed, showing this worktree's frontend: ab4e78d8's for the "before" results, this branch's for the "after" ones. No Rust changed in this round. The fixes from review r1 were checked in a binary built from this branch (see the notes).

No crash, and no text lost from a file. Findings 1 to 6 silently made links open the wrong file or no file, wrote to the wrong place, or wrote something other than what was typed.

## Data integrity

### 1. Renaming a note to a name another note has takes over that note's links (fixed)
**Steps:** rename `Inbox/Idea 13 - Deep work` to `Deep work`. `Notes/Deep work` already exists.

**Before:** nothing was written. `[[Deep work]]` in 14 notes outside `Notes/` now opened the Inbox note.

**Obsidian:** "Updated 89 links in 18 files", to `[[Notes/Deep work]]`.

**After:** links that would now open the renamed note are written as `[[Notes/Deep work]]`. Links that still open the right note are left alone, such as those in `Notes/`, where the note in the same folder wins. Attachments work the same way. A folder rename that only changes which of two equal notes comes first is covered too (review r1), and so are links not saved yet in open notes (review r2).

### 2. Moving a note breaks its own relative links (fixed)
**Steps:** move `Work/Orion plan` to `Work/Q4`. It has `[relative](../Notes/Compost.md)` and `![pic](../Attachments/diagram-0.png)`.

**Before:** both links were dead. **After, and Obsidian:** `Compost.md` and `diagram-0.png`. Links that still work are not touched. Where the short link would open a note of the same name in the vault folder, `./` is written (review r1).

### 3. A Markdown link with brackets in its text does not follow a rename (fixed)
Such as `[![pic](a.png)](Note.md)`. The same happens to a table's `[[Note\|alias]]`, which is TH's: see "Logged, not fixed".

### 4. A rename rewrites code in lists (fixed)
A fence indented in a list item was not seen as code, so `[[Orion plan]]` inside it was changed. Obsidian leaves it alone. **After:** so does Grove, and an unclosed fence ends with its list item. Code in quotes is TH's: see "Logged, not fixed".

### 5. Renaming a note to "Issue #12" breaks every link to it for good (fixed)
**Before:** no warning. All links became `[[Issue #12]]`, which opens a note "Issue". Renaming the note back did not repair them.

**Obsidian:** warns while the name is typed, then breaks 88 links the same way.

**After:** a notice says links will not work with such a name, the links stay on the old name, and the notes that have them are listed. Renaming back left the test vault identical to the start.

### 6. Find and Replace read `\n`, `\t` and `\\` as escapes (fixed)
**Before:** `\theta` and `C:\new` were never found (0 / 0). Replacing "Greek" with `\nabla` wrote a line break and "abla".

**After:** plain search and replace use the text as typed. The regular expression option keeps its escapes. The same holds when Find is opened on several selected lines (review r1).

## Broken daily flow

### 7. A note renamed outside Grove is written again under its old name (fixed)
**Steps:** with `Color theory` open, `mv` it to `Colour theory.md`, then type.

**Before:** the tab stayed on the old name, and the next key made a second `Color theory.md`. **Obsidian:** the tab goes back to another note.

**After:** the tab, unsaved text, undo, recent files and bookmarks follow the file. Also tested with a rename in the middle of typing, a move to another folder, a renamed parent folder, and several renames in a row (review r1). A save within about 0.4 s of the rename, before Grove hears of it, can still make the old file again; see the notes. An editor's safe save (`mv Note.md Note.md~`, then a new `Note.md`) is not taken for a rename.

### 8. 1e5 in a number property makes it uneditable (fixed)
**Before:** `1e5` was written as is, which Grove shows as a read-only unknown value. **After, and Obsidian:** `100000`. `.5` and `007.50` are written as `0.5` and `7.5`. Every digit typed is kept (review r2). A number with no plain form (`1e300`) is not written, and the field shows the note's own number again.

### 9. "Smith, John" becomes two items (fixed)
A comma ended an item in every list, aliases included. Now only tags end on a comma. Obsidian keeps the comma in a list; its aliases field was not tried.

### 10. Properties cannot be reordered (fixed)
Obsidian moves one when its icon is dragged. **After:** so does Grove, with a line showing where it will go. Escape calls it off, and Alt+Up and Alt+Down on a row do the same. Only that property's lines move; comments and blank lines stay. One undo. A property does not move past one it shares a YAML anchor with, and a notice says so (review r1).

### 11. An item in a list property cannot be edited (fixed)
It had to be removed and typed again, which put it last. **After:** double-click it (as in Obsidian), or right-click and choose "Edit item", which also works for links.

## Rough spots

### 12. The quick switcher leaves out notes that are only linked to (fixed)
Typing "Someday" offered to create "Someday", although notes link to `[[Someday idea]]`. **After, and Obsidian:** "Someday idea" is offered, marked as not created yet.

### 13. The quick switcher wants words in the note's order (fixed)
"budget q4" did not find `Q4/Budget`. Obsidian does not find it either.

### 14. After "Move file to..." the keyboard goes nowhere (fixed)
Typing after a move was dropped. The note has the focus again.

### 15. Ctrl+Z after Replace all does nothing (fixed)
The focus is in the replace field, where undo did nothing. Until a field is typed in, undo and redo in the panel are now the note's.

### 16. A note deleted outside Grove looks untouched (changed)
TE logged this. Obsidian closes the note. Here it stays, because its text may be the only copy left, and a notice now says it was deleted and that typing saves it again.

## Logged, not fixed

- **A table's `[[Note\|alias]]` does not follow a rename (TH's area: tables).** The rename reads the target as `Note\`, finds no note and changes nothing. The index counts the link, so nothing warns. A link that another note takes over is not repaired there either. TH has a one-line fix on its branch (`WIKILINK` in `src/links/internal.ts`). This branch had the same line until review r4.
- **A rename rewrites `[[links]]` in fenced code inside a quote (TH's area: blockquotes).** Steps: put `[[Orion plan]]` in fenced code whose lines all start with `>`, then rename `Orion plan`. The code is changed; Obsidian leaves it alone. This branch had a fix until review r4, in `fenceReader` (`src/links/internal.ts`, commit ce412ca0), which TH can take. TH's branch has none at 4bd0d89d.
- **F2 after clicking a folder in the explorer renames the open note**, not the folder (TG's area).
- **Links in an indented code block (four spaces, no fence) are still rewritten.** Earlier tests ask for this.
- **The backlinks index counts links in fenced code inside lists and quotes** (Rust `index/parse.rs`). They are listed as backlinks (TD's area).
- **Ctrl+Z in a find or replace field does not undo typing** in WebKitGTK.
- **Links are not updated after a rename made outside Grove.** Obsidian does not either.

## Checked and fine

- **Outside changes:** 25 appends in two seconds while typing. All 25 lines and the typing were kept, some of the lines in a conflicted copy, which a notice named. A file replaced while there was unsaved text was merged.
- **Deleted while typing:** the text is saved again.
- **Unwritable file and folder:** a notice names the note and the reason, and the text is saved once it can be.
- **File recovery:** the dialog opens on the open note, and Restore works.
- **Renames:** case only (`Habit loops` to `habit Loops`), `&`, `(`, `%` and `'` in the name, a clash (refused), a folder, and undo and redo of a link update in an open note.
- **Find:** case, whole word, regular expression with `$1`, Replace, Replace all, and one undo step for each.
- **Properties:** text that needs quotes, a name with a colon, checkboxes, and edits in Reading view.
