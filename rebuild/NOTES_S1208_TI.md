# S1208 TI notes

A day in the real app on ab4e78d8, weighted on the quick switcher, renames and links, changes made outside Grove, properties, and find and replace. The findings, ranked, with steps and Obsidian comparisons, are in `rebuild/S1208_TI_FINDINGS.md`.

## How the day was run

- **App:** in a private headless sway, with real keys, clicks and drags, driven by a copy of the `su-day` harness in `/tmp/grove-s1208-ti-tools` (not on the branch).
- **Binary for the first pass:** not built from this branch (the r1 re-check below used one that was). It was a copy of TE's debug binary, from before TE's merge, with the dev port changed so that it showed this worktree's frontend. No Rust changed in this round.
- **Obsidian:** 1.15.1, offline, on a copy of the vault.

## What changed

### Renames and links
- **`src/links/internal.ts`:** `rewriteLinks` takes an optional `keep`: the files before and after the move. A link that no move takes is rewritten when it would now open another file, or none. `WIKILINK` is TH's line, for `\|` in tables. `MDLINK` starts at `](`, so a link's text may hold brackets. `fenceReader` finds fences in lists and quotes.
- **`src/links/update.ts`:** `moveReach` adds the notes to read: those that link to a file whose name is taken, and moved notes that link to something that stays. `misread` also refuses a note name no link can hold (`# [ ] |`).
- **`src/fileOps.ts`:** a rename uses both, and shows a notice for such a name.

### Changes outside Grove
- **`src/vault.ts`, `src/main.ts`:** the watcher's changes are passed on once the file list shows them.
- **`src/fileOps.ts`, `followOutside`:** a rename takes the open tab, unsaved text, history and bookmarks along. A deleted note stays open, with a notice.

### Properties
- **`src/editor/properties.ts`, `frontmatter.ts`, `properties.css`:** reorder by dragging the icon or with Alt+Up and Alt+Down; edit a list item in place; only tags end on a comma; numbers are written in plain form.

### Quick switcher, move, find
- **`src/shell/switcherItems.ts`, `quickSwitcher.ts`:** words in any order, and notes that are only linked to.
- **`src/shell/movePrompt.ts`:** the note has the focus after a move.
- **`src/editor/editor.ts`:** plain find and replace is literal. After a replace, undo and redo in the panel are the note's until a field is typed in.

## Before and after

| | ab4e78d8 | this branch |
|---|---|---|
| Rename a note to `Deep work`, a name that is taken | 14 notes' links open the wrong note | written as `[[Notes/Deep work]]` |
| Rename to "Issue #12" and back | every link broken for good | vault identical to the start |
| Rename an open note outside, then type | a second note under the old name | the text goes to the renamed file |
| Find `\theta` | 0 / 0 | found |
| `1e5` in a number property | read-only unknown value | `100000` |

All of these are from the real app.

## Tests

These are the results for bf718846, before review r1. Its section below has the current ones.

- `tsc` clean; vitest 2420 passed in 155 files. `scripts/test-s1208-ti.mjs` (new, last in `npm test`): 38 checks pass.
- **On ab4e78d8:** 13 of the new unit tests failed. The browser script passed 15 checks, failed 19 and then stopped. An earlier version of these notes said it stopped at an item menu without "Edit item". That was wrong: that script never opened the menu. It stopped at the click on the `count` field, which is gone once `1e5` has made the value read-only.
- **Full suite:** all 155 steps of `npm test`, `posttest` and `audit:offline`, each run on its own so that one failure does not hide the rest. 150 passed and five failed:
  - test-r27a, test-r27g, test-canvas-notes and test-math fail on ab4e78d8 too, with the same error in each (status bar, pills, the `@codemirror/state` specifier, KaTeX fonts). `npm test` as one command therefore still stops at test-r27a.
  - test-s1208-se stopped once while its test vault was loading. Run again alone, it passed.

### Existing tests changed
- **`update.test.ts`, folder, subfolder, note and image moves:** it compared each note with what the old per-pair code wrote. Now a link may differ from that, but only if the old code left it opening another file or none, it pointed at a file that did not move, and it opens that file now. The recorded hashes are unchanged.
- **`fileOps.test.ts`, link sources before a rename:** its workspace has a link index. Without one, every moved note is read, which adds to the list the test compares.

## Size (bf718846, before r1)

- App code: 12 files, +462 −63 (net +399).
- Tests: 8 files, +391 −9 (net +382). One line in `package.json`.

## Known gaps

- **A save can still make the old file again after a rename outside.** The watcher reports a rename 100 to 400 ms after it happens. A save in that time finds no file and writes one, and the tab stays on it. Seen in the real app by renaming a note every 150 ms while typing in it: no text was lost, but there were two files. A fix belongs in the save itself (`vaultWrite.ts` or Rust), outside this round.
- **Saves wait at most 10 s for the file list after a rename outside.** After that the note is saved under its old name, so that a list that never comes cannot stop saving.
- Two open notes that swap names outside Grove keep their tabs on their paths.
- With relative links on, a link typed anew (not repaired by a move) can still be written so that a note in the vault folder wins (`formatLink`, as before this round).
- After a selection of several lines fills the find field, editing that field makes its `\n` two plain characters.
- After a rename outside Grove, links to the note are not updated. Obsidian does not do it either.
- Until the link index is read, a folder move reads every note in the folder, not only those that link out.
- A quote inside a list item is not followed when looking for fenced code.
- Links in an indented code block without a fence are still rewritten; earlier tests ask for this.

## Merging with the other rounds

- **TH** has the same `WIKILINK` line. **TD** exports `bareTarget` from the same file.
- **TG** changes imports and Enter in `editor.ts`, and adds `typedItems` in `frontmatter.ts`.
- **RY** changes `properties.ts` (date fields, `render`, `dispatch`), as this round does. That merge needs the most care.

## Review r1 fixes

Review: `REVIEW_TI_r1.md` (FAIL on bf718846).

### What changed
1. **Equal-depth collisions (blocker).** `moveFiles` gives the files after a move in the vault's own order (`pathCmp`), and the old-to-new mapping is kept apart from it. The comparison test in `update.test.ts` uses that order too.
2. **Repairs that open the wrong note (blocker).** `settle` in `internal.ts` checks every link a move writes with the final resolver. It takes the first spelling that opens the right file: the usual one, then the full path, or `./` and `../`. This covers wikilinks, Markdown links and links with a heading.
3. **A discarded file list.** `vault.ts` keeps the watcher's batches until a list that shows them is in. `holdOutside` (`fileOps.ts`, wired in `main.ts`) holds saves to the old name until then.
4. **Chained renames.** The renames of a batch are put together before anything is looked up, also for a note renamed in a renamed folder. A safe save is still not taken for a rename.
5. **Reordering and YAML.** A property does not move past one it shares an anchor with, and a notice says why. A `|+` text keeps its blank lines.
6. **Replacing a selection of several lines** puts the text in as typed.
7. **Evidence:** the tests and the re-check below, and the corrected baseline above.
8. **One map per move** instead of one per note.

### Tests
- `tsc` clean; vitest 2432 passed in 156 files; `test-s1208-ti.mjs` 71 checks pass; `audit:offline` passes.
- **On bf718846, the same tests:** 12 unit tests fail, at least one for each of items 1 to 6. The browser script passes 59 checks and fails 12, all on items 1 to 6.
- **Checks that pass there too,** because they cover what already worked: hover in the quick switcher and on the "Edit item" row, right-click "Edit item" on a linked item, Escape during a drag, undo and redo of a move, an outside save merged with unsaved typing, and a safe save. They guard against regressions and prove no fix. Item 8 has no test of its own.
- **On ab4e78d8, the same tests:** 25 unit tests fail. The browser script passes 27 checks, fails 31 and stops at the `count` field (line 281), so the later checks, "Edit item" among them, did not run there.
- **Existing browser scripts near these changes:** 35 steps of `npm test` that touch renames, outside changes, properties or find were run again, each on its own. All pass.
- **Not run again:** 117 of the 155 steps of the full suite (all but those 35, vitest, `test-s1208-ti.mjs` and the audit). No Obsidian comparison was made for r1.

### Re-check in the real app
A debug binary built from this branch (`cargo build --offline`; the Rust is that of bf718846) with this branch's r1 frontend, in the private sway, with real clicks, hover and typing, on a small vault made for it. ab4e78d8 and bf718846 were not run in the real app again.

| Step | Result |
|---|---|
| Rename folder `Z` to `A`, with `M/Plan` and `Z/Plan` and `[[Plan]]` in Home | `[[M/Plan]]` and `[p](M/Plan.md#Top)`; clicking the second opens `M/Plan` |
| Move `Sub/Deep/Trip` to `Sub`, with `[[../Topic]]` and a `Topic` in the vault folder | `[[./Topic]]`, `./Topic.md#A` and `[[./Topic#A\|named]]`; all three open `Sub/Topic`, and Ctrl+hover on the first shows its text |
| `mv` an open note twice in a row while typing | tab, typing, later typing and undo on the last name; no other file |
| `mv` the folder, then the note in it, while typing | tab and typing on the new path; no other file |
| Six renames 150 ms apart, nothing unsaved | followed to the last name |
| The same while typing | **a second file under an old name** (see Known gaps) |
| Safe save by another program (`mv` to `~`, write again) | tab stays, the new text is taken |
| Drag a property above its anchor | refused, with the notice; the file is unchanged |
| Drag the anchor below it | the file is unchanged; the notice was not looked at |
| Drag another property to the top, then Ctrl+Z | moved, and the file back as it was |
| Right-click a linked item, hover and click "Edit item", type | the row lights up; the item is replaced in place |
| Select two lines, Ctrl+H, type `\nabla`, Replace all, Ctrl+Z | both places read `\nabla`; one undo restores the file |

A slow or discarded file list could not be caused by hand. Only the unit and browser tests cover it.
