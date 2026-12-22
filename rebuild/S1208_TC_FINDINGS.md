# S1208 TC: a day in the real app (findings, round unfinished)

Real app in a private headless sway (`ROUND=tc`), real keys and clicks, vault `/tmp/grove-s1208-tc-vault`.
Fixes 1-7 were seen failing first and then re-checked in the app, except where a line says otherwise.
**No regression test, type-check or suite has been run on them yet** (see the notes).

## Data loss
1. **A half-typed property is lost on Ctrl+Tab** (fixed). Two tabs; type in `status`, press Ctrl+Tab: the text is gone from
   the note and disk. `NoteEditors.stash` swapped the state under the focused field and WebKit sends no blur. From
   reading the code, Chromium/WebView2 may write it into the other note (not reproduced). Ctrl+W takes the same path (not tried).
2. **Leaving a property field takes the keyboard back** (fixed). Type in a value, then Ctrl+O or Ctrl+P: the dialog opens
   but its keys go to the property row; Escape does not close it. From a number field, the keys typed for
   the switcher blanked `rating` on disk. Tab and a click on the next field also bounced back.

## Broken daily flow
3. **Adding `Status` beside `status`** turned the whole Properties block into raw YAML (fixed in code: names now compare
   ignoring case in add, rename, paste, aliases and rename-everywhere). Failure seen; **fix not re-checked in the app**.
4. **Undo close tab and moved or deleted boards** (fixed in code). Close a board, rename it on disk, Ctrl+Shift+T: an empty,
   editable board under the old name, still empty when the file returned; adding a card made a conflicted copy (no loss).
   Closed tabs, Back history and restored layouts now follow or drop view files. **Fix not re-checked in the app.**
5. **Find showed nothing for matches in tables, Properties, callouts or hidden link targets** (fixed), so Replace changed
   text unseen.

## Rough spots
6. **"Link with tab..." was lost on restart** (fixed; found by reading the code, fix checked across a restart).
7. **Find panel:** after clicking `.*`, Ctrl+H replaced the pattern with the matched text (fixed).
8. **Ctrl+Z on a property row did nothing** (fixed).
9. Clicking the note's text after editing a property scrolled the note about 76px (seen before fix 2; not re-checked).

## Overlaps, logged only
- RY's `leaveDate` (`properties.ts`, `noteEditors.ts`) is fix 1 for date fields only. `commitPropertyDraft` covers every
  field; the date and number branches are left as on main to ease the merge.
- `bases/cells.ts` `setCell` (RY) finds the property by exact case, so it may add a case-variant duplicate (code reading only).

## Checked and fine
Ctrl+E keeps a property draft; replace one and its undo; regex replace all with `$1` groups; `tag:` + word search; an open
board survives its file leaving and returning; tabs, split, modes and caret after a restart.
