# S1208 TC: a day in the real app (findings)

The real Tauri app in a private headless sway (`ROUND=tc`, its own socket), real keys, hover, clicks, right-clicks and
drags. Vault `/tmp/grove-s1208-tc-vault` (`sb-day-vault.mjs … 2026-12-22`, plus notes made during the day), 1600x1000.
Each fix was seen failing in the app first, then re-checked there. "Obsidian" is stated only where a rule was already
recorded by an earlier round; it was not run in this one.

## Crash
### 0. A sound file in a note kills the page (TB's finding 1) — fixed with TB's guard
Opening a note with `![[voice.wav]]` killed the page (SIGABRT in `coredumpctl`; the window stays, frozen), on a machine
without `gst-plugins-good`. Fix 3 below made `![](<voice.wav>)` reach the same player (review r1), so TB's guard is taken over here.

## Data loss
### 1. A property still being typed is lost when a key changes the note — fixed
Two tabs. Click a value (`status`), type, press Ctrl+Tab. The text was gone from the note and from disk, with no word said.
Ctrl+W, and the File properties sidebar, took the same path. The pane swapped the note under the focused field, and WebKit
tells nobody when a focused field is removed. **Fix:** the pane writes the field to its own note before it lets go of it.

### 2. Leaving a property field takes the keyboard back — fixed
Type in a value, then Ctrl+O or Ctrl+P. The dialog opened but its keys went to the property's row; Escape did not close it.
From a number field, the letters meant for the switcher blanked `rating` on disk. With the palette left open, a click meant
for the note hit a command and later keys replaced another note's text (undone with Ctrl+Z). Tab and a click on the
next field bounced back to the old row, and a click in the note's text scrolled it about 76px.
**Fix:** a value written on leaving no longer takes the focus back.

## Broken daily flow
### 3. A Markdown link in angle brackets opens an empty new note — fixed
`[text](<Compost.md>)`, as other Markdown editors write names with spaces. A click made and opened `<Compost.md>.md`, empty,
in the new-note folder: it looks like the note was wiped. A picture `![](<diagram.png>)` was not drawn.

### 4. A rename leaves some Markdown links broken — fixed
"Automatically update internal links" missed `[x](<My note.md>)`, a name with parentheses (`Report%20(1).md`) and a link with a
title (`[t](Note.md "tip")`). The index already counted them as links, so nothing warned. They now follow, each in its own form.

### 5. Adding "Status" beside `status` turns the Properties block into YAML — fixed
Names that differ only in case make a frontmatter Grove will not edit. Add, rename, paste, "Add alias" and rename-everywhere
now treat them as one name: adding goes to the property there is.

### 6. Find shows nothing for a match in a drawn block or a hidden link target — fixed
Matches in a table, Properties, a callout or `[[target|alias]]` were counted (`7 / 13`) but not marked anywhere, so Replace
changed text unseen, and in a long table the match could be off screen.

### 7. Undo close tab opens an empty board — fixed
Close a board, rename or delete its file, Ctrl+Shift+T: an empty, editable board under the old name, still empty once the file
was back. A card added to it became a conflicted copy (nothing lost). Bases, drawings, images and media were the same, as were
Back to a deleted one and a restored layout holding one.

### 8. File recovery opens on another note — fixed
With more than 40 notes in the history (one rename of a much-linked note is enough), the dialog opened on the first note by
path, with Restore ready to press, and nothing said the open note had snapshots further down. It opens on the open note.

## Rough spots, all fixed
9. **"Link with tab..." was lost on restart.** The two panes came back unlinked.
10. **The find panel's `.*` toggle:** after a click on it Enter did nothing, and Ctrl+H replaced the pattern with the matched text.
11. **Ctrl+Z after a property edit did nothing** on the property's row, on a checkbox, or after an item's ×.
12. **Editing a list turned its numbers into text:** removing one item of `[1, 2.5]` wrote `- "1"`.
13. **The right sidebar's icons ran under the window buttons:** at the default width, minimize lay over Calendar.
14. **Search said "0 results" over a list** for `file:` and `path:` (now "6 files"), and "No matches found." for `/[/` (now
    "This regular expression is not valid.").

15. **An active find option looked off** once the pointer had left it (fixed, found in review r1).
16. **Find redrew a whole table twice for each step** (about half a second in a table of 10,000 cells, on main too). Fixed, found in
    review r1.

## Logged, not fixed
- **RY overlap:** RY's `leaveDate` is fix 1 for date fields. `commitPropertyDraft` covers every field, so at the merge
  `leaveDate`'s two calls in `noteEditors.ts` can go. The date and number code is left as on main.
- **RY's area:** `bases/cells.ts` `setCell` finds a property by exact case, so a base column `status` on a note with `Status` may
  add a second one (from reading the code; not tried).
- **`src-tauri/src/edit.rs`** (`set_property`: Kanban moves) quotes a list's numbers as 12 did (from reading; not tried).
- **SE's area:** the `config.test.ts` test "Enter with several carets keeps a nonbreaking space" fails now and then on a busy machine, on main
  too: `readForMarkup` stops after 5 ms of real time (`COPY_MS`), and Enter then leaves out the new `> ` or `- `. The test could hold the
  clock still, as SE's other copy tests do.

## Checked and fine
- **Find and replace:** case, next and previous, replace one, replace all with `$1` groups, each taken back by one Ctrl+Z.
- **Search:** `path:` with a phrase, `-term`, a regular expression, `file: OR file:`, `[status:doing]`, `tag:` with a nested tag
  (counts match grep), `task-todo:`, `line:( )`, an accented path.
- **Tabs and restart:** tabs, a split, Live Preview beside Reading view, modes, the active tab and the caret came back.
- **Files:** a folder with an accented name dragged into another; whole-note, heading and block embeds, a wikilink with a
  path and a property link followed it. Make a copy. Delete right after typing: the trashed file has the words.
- **Outside edits:** an open note takes an outside edit in place, and one landing while keys are typed merges with them, with no
  conflicted copy. An open board stays while its file is away.
- **Properties:** Ctrl+E keeps a half-typed value.
- **File recovery (SF's Rust, this worktree's build):** the snapshots of a note edited through the day, the comparison, Restore
  back to the first text byte for byte, and one Ctrl+Z to undo the restore.

## Not covered
Playing audio and video (this machine cannot; it now says so); drags of tabs between panes (earlier rounds); a mouse paste into the find panel,
which the input driver cannot do (`test-s1208-sb.mjs` covers it).
