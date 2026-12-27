# S1208 TI notes

A day in the real app on ab4e78d8, weighted on the quick switcher, renames and links, changes made outside Grove, properties, and find and replace. The findings, ranked, with steps and Obsidian comparisons, are in `rebuild/S1208_TI_FINDINGS.md`.

## How the day was run

- **App:** in a private headless sway, with real keys, clicks and drags, driven by a copy of the `su-day` harness in `/tmp/grove-s1208-ti-tools` (not on the branch).
- **Binary for the first pass:** not built from this branch (the r1 re-check below used one that was). It was a copy of TE's debug binary, from before TE's merge, with the dev port changed so that it showed this worktree's frontend. No Rust changed in this round.
- **Obsidian:** 1.15.1, offline, on a copy of the vault.

## What changed

### Renames and links
- **`src/links/internal.ts`:** `rewriteLinks` takes an optional `keep`: the files before and after the move. A link that no move takes is rewritten when it would now open another file, or none. `MDLINK` starts at `](`, so a link's text may hold brackets. `fenceReader` finds fences in lists.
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
- **Saves also wait at most 10 s for a renamed file that no file list shows** (review r2). If nothing says where it went, the note is then saved under its old name, or a notice says it was deleted.
- An unsaved link in a note open in another window is not seen by a rename in this one.
- **A new file under a name that a note just left keeps the tab.** When the rename and the new file come in one batch of changes, that looks like another program's safe save (the note set aside, then written again), so the tab stays on the name. Seen in the real app with the new file made right after the rename, for a note Grove already showed under that name: later typing goes to the new file, unless its text differs from what Grove last read, which is a conflict as usual. Obsidian's behaviour here was not checked.
- A link to a note whose own name has an apostrophe, in single quotes in the properties (`'[[O''Brien]]'`), is not in the backend's index (`index/parse.rs` reads the line as written). A rename of `O'Brien` does not find it, unless the note is open or has another link to it. Same before this round.
- An open board's card to a note that is renamed inside a folder renamed just before can stay on the name in between, when the two come in different batches.
- Two open notes that swap names outside Grove keep their tabs on their paths.
- With relative links on, a link typed anew (not repaired by a move) can still be written so that a note in the vault folder wins (`formatLink`, as before this round).
- After a selection of several lines fills the find field, editing that field makes its `\n` two plain characters.
- After a rename outside Grove, links to the note are not updated. Obsidian does not do it either.
- Until the link index is read, a folder move reads every note in the folder, not only those that link out.
- Links in a table with `\|`, and code in quotes: left to TH since review r4 (see the findings).
- **No link is written in properties that Grove can't follow** (longer than 2,000 lines, not YAML, a name given twice, an indented `---` in them, a `?` key, a block with a digit such as `|2`, a tab before a line's text): such a note is skipped whole when one of its links there needs a change, also for a simple new name, and named in the notice. That includes `related: [[A]], [[B]]` without quotes, and a note that starts with a `---` line and has another further down.
- **A link that is part of a property's name is never rewritten** (review r6): the note is skipped and named.
- A link in properties after an earlier `[[` on its line, in a nested list (`[[["[[Plan]]"`), is not followed.
- A note that leaves its folder and comes back under its old name between two renames of that folder, split over two batches, stays on the old name. Its text is saved there, and no other file is touched.
- A file that replaces a renamed one is only told apart if the watcher's event for it has come by the time the file list is in.
- Links in an indented code block without a fence are still rewritten; earlier tests ask for this.

## Merging with the other rounds

- **TH** changes the `WIKILINK` line, which is as on main here since review r4. **TD** exports `bareTarget` from the same file.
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

## Review r2 fixes

Review: `REVIEW_TI_r2.md` (FAIL on b5a206a1).

### What changed
1. **Unsaved links in notes that do not move (blocker).** `relocateHeld` (`fileOps.ts`) adds every note open in the window to the notes it reads, both for the check before the move and for the update. The backend's index only knows saved text.
2. **A plain link to a note became a link to an image (blocker).** `rewriteLinks` first finds the file the link opened, and only then lets a move of that file rewrite it. A plain link opens a note first, as `Workspace.resolve` does. An embed shows any file, as the editor does (`editorHost.ts`). Written links are checked the same way (`opens`, `misread`).
3. **Renames split over two file lists.** When neither the old nor the new name of a renamed file is in the list, `followChanges` remembers how far it got (`adrift`) and holds saves until a later change places it, at most 10 s. A note deleted right after a rename is reported at once if the watcher says so, else after that time.
4. **Numbers keep every digit.** `numberText` moves the decimal point in the text instead of going through a JavaScript number. An exponent above 20 either way is refused, and the field shows the old value.
5. **Nit:** a comment at `literalSearch` names the CodeMirror version it depends on and the tests to run when that changes.

### Existing tests changed
- **`update.test.ts`, the embed that a note and an image both answer:** for one file order it expected the embed to be written as the path of the note, although it had shown the image. It now expects the image, and a count of 1 instead of 2 for another order.
- **`frontmatter.test.ts`:** `1e-9` is now written as `0.000000001`. It was refused before.

### Tests
- `tsc` clean; vitest 2440 passed in 157 files; `test-s1208-ti.mjs` 71 checks pass; `audit:offline` passes.
- **An earlier run of the same day failed twice:** a folder rename test, whose fake file list had no folders (fixed, together with a small flaw it pointed to), and the 25 ms limit in `drawing/scene.test.ts` (26.2 ms; not touched here, and it passed in the full rerun and alone).
- **On b5a206a1, the same tests:** 8 unit tests fail, at least one for each of the four items. `renameUnsaved.test.ts` (new) goes through `renameFile` with an empty backend result, and checks the saved text and undo. `followOutside.test.ts` has a list read that shows the disk as it is when it ends.
- **Passes there too:** the test for a note back under its old name and renamed again, which guards the new code, and all 71 browser checks. The browser script was not changed for r2 and proves nothing about it.
- **Existing browser scripts near these changes:** the same 35 as for r1, all pass.
- **Not run again:** the other 117 steps of the full suite. No Obsidian comparison was made for r2.

### Re-check in the real app
The binary from the r1 re-check (no Rust changed since) with this branch's r2 frontend, in the private sway, with real clicks, hover and typing, on a new small vault. b5a206a1 was not run there. One later change is not in it: a file renamed again from its old name, which only a unit test covers.

| Step | Result |
|---|---|
| Type `[[Plan]] and [p](Plan.md#Top)` in a note that cannot be saved (read-only), rename folder `Z` to `A`, make it writable | `[[M/Plan]] and [p](M/Plan.md#Top)` in the editor, and on disk once saving worked; Ctrl+Z and Ctrl+Y as expected |
| Rename `Move` to `New` with absolute links; `Img/Source` has `[[photo.png]]`, `[p](photo.png)` and `![[photo.png\|80]]`, next to `Img/photo.png` and `Note/photo.png.md` | both links open the note, and hovering the second shows its text; the embed shows the image |
| Type `9007199254740993e0`, `1e-400`, `1e5` in a number property | `9007199254740993`; refused, with the old value back; `100000` |
| `mv` the open note twice, 12 times over, 0.05 to 0.6 s apart, then type | the tab followed each time; one file, with the typing |

Nothing shows whether any of those renames fell between two file lists. Only the unit tests are sure to cover that.

## Review r3 fixes

Review: `REVIEW_TI_r3.md` (FAIL on 9ad006f9).

### What changed
1. **A link repair could break a note's properties (blocker).** New `src/links/yamlText.ts` tells what each place in the properties is part of: single or double quotes, plain text, a list in brackets, or a block or comment. `rewriteLinks` reads a link there as YAML has it and writes it back the same way: `'[[O''Brien/Plan]]'`, `"[[The \"O\"/Plan]]"`. Where that needs quotes that are not there (`[[Plan]]` without quotes, moved to `Smith, John/`), the note is left as it is and named in the notice. It covers every link a rename writes, not only repairs.
2. **A reused name could get another note's typing (blocker).** `Vault` now passes the changes that have come since the file list was asked for along with each batch. While one of them renames the destination on, `followChanges` does not move the note there. It is kept in `adrift`, with its saves held, and the next batch and its own file list decide.
3. **A deletion counts in its order in the batch,** as renames do. Before, any deletion in the batch did, also one from before the rename.
4. **Nit:** the comment in `updateLinks` now says that the file a link opens decides which move it takes.

### Tests
All through `gheavy`, one job, no reruns.

| Check | Result |
|---|---|
| `tsc` | clean |
| `vitest`, all | 2446 passed in 158 files |
| `test-s1208-ti.mjs` | 71 passed |
| `audit:offline` | passed |
| 35 nearby browser scripts | passed |
| This branch's `update.test.ts` and `followOutside.test.ts`, with the other TI unit tests, on 9ad006f9's source | 4 failed, 92 passed: the four new r3 tests in those files fail |

- On 9ad006f9 the YAML test gets `'[[O'Brien/Plan]]'`. The reused name test stops at its first check: the tab is already on `B.md`. Its later checks (undo, `C` saved, `B` untouched) were not reached there; they pass here.
- The two tests in `yamlText.test.ts` were not run on 9ad006f9, which has no such module.
- `test-s1208-ti.mjs` was not changed for r3 and passes on 9ad006f9 too, so it says nothing about these two bugs.
- Not run: the other steps of the full browser suite, `cargo test` (no Rust changed), and any comparison with Obsidian.

### Re-check in the real app
The binary from the r1 re-check (no Rust changed since) with this branch's r3 frontend, in the private sway, with real clicks and typing, on a new small vault. 9ad006f9 was not run there.

| Step | Result |
|---|---|
| Rename `Z` to `A`, with `O'Brien/Plan`, and `[[Plan]]` in single and double quotes in Home's properties | `'[[O''Brien/Plan]]'`, also in a list item, and `"[[O'Brien/Plan]]"`. The properties are shown, and a click on `related` opens `O'Brien/Plan` |
| Rename `O'Brien` to `D'Arcy` | all four links follow, the doubled apostrophes too |
| `mv` the open note twice and make a new file under the name in between, 0 and 0.05 s between the two renames | the tab is on the last name |
| The same, 0.1 to 0.3 s | **the tab stays on the name in between** (see Known gaps: the safe-save rule) |

The order in the review (the second rename comes while the list is being read) could not be made to happen by hand. Only the unit test covers it.

## Review r4 fixes

Review: `REVIEW_TI_r4.md` (FAIL on ce412ca0).

### What changed
1. **A repair could still break quoted YAML (blocker).** `yamlText.ts` now follows a value right after the colon of a quoted name in brackets (`{"related":'[[Plan]]'}`), brackets by kind, and values that start on a later line. When a line is not YAML, uses something it does not follow (a `?` key), or the properties are longer than 2,000 lines, everything in them is "unsure". There a link is written only if the old and the new one consist of characters that mean the same in quotes, without them and in brackets. Otherwise the note is left as it is and named in the notice. An escape in double quotes that is not read here, and a control character, are refused too.
2. **A pending deletion or replacement could still take a note's typing (blocker).** `followChanges` also waits when a change that has come since the file list was asked for deletes the destination, or renames something onto it, or does so with a folder it is in. The next batch then decides as it would have in one: the tab stays on the old name, and unsaved text is saved there again.
3. **Overlap with TH.** The fixes for `\|` in tables and for fenced code in quotes are taken out, with their tests and their part of the browser script. Both are logged for TH in the findings. The `WIKILINK` line is as on ab4e78d8 again.

### Tests
All through `gheavy`, except the comparison with Ruby.

| Check | Result |
|---|---|
| `tsc` | clean |
| `vitest`, all | 2450 passed in 158 files |
| `test-s1208-ti.mjs` | 71 passed |
| `audit:offline` | passed |
| 35 nearby browser scripts | passed |
| `followOutside.test.ts` once more, after its new test was split into five | 17 passed, `tsc` clean |

- **On ce412ca0's source:** in `update.test.ts` both new tests fail (`'[[O'Brien/Plan]]'` is written). In `yamlText.test.ts` the new test and the extended r3 one fail. In `followOutside.test.ts` all five new cases fail, each in the split delivery, where the tab moves to the replacement. They stop there, so their later checks (undo, saved files, both deliveries alike) only ran here.
- After the split, only that file and `tsc` were run again, not all of `vitest`.
- **First run:** 2 of 112 tests failed, both through mistakes in the tests (a marker that YAML reserves, and a helper that could not read a note without properties).
- `test-s1208-ti.mjs` lost TH's cases and gained none. It passes on ce412ca0 too, so it says nothing about the two blockers.
- **Scratch check, not on the branch:** 42,000 made-up properties went through `rewriteLinks` for seven folder names (`O'Brien`, `Smith, John`, `a: b` and so on), and Ruby's YAML parser read them before and after. 26,147 rewritten ones that were valid before were compared. All stayed valid, and every text was as before apart from the links. In 328 of them a link in a nested list (`[[["[[Plan]]"`) was not followed: `WIKILINK` starts at the first `[[`. Not compared: Markdown links into a folder with `#` in its name, which `misread` refuses later.
- **Not run:** the real app for r4, the other steps of the full browser suite, `cargo test` (no Rust changed), and any comparison with Obsidian.

## Review r5 fixes

Review: `REVIEW_TI_r5.md` (FAIL on 55136392).

### What changed
1. **A folder rename dropped a file rename that was still waiting (blocker).** What waits is now carried through later renames of a folder it is in (`Box/B.md` to `Crate/B.md`). It is only given up when the old name itself, or something in it, is renamed again and the file is nowhere on its way there.
2. **An indented `---` in a block ended the properties (blocker).** YAML ends them only at one that is not indented, Grove at either. `yamlTexts` compares the two. Where they differ nothing is written there, and the note is reported.
3. **Uncertain properties are skipped for every name.** The exception for simple names from r4 is gone. Properties that `readProperties` refuses, and a name given twice deeper down, count as uncertain. A link there with doubled apostrophes is found too, so that its note is reported. The test of `{"related":'[[Plan]]'}` reads the value back with `JSON.parse`, after making its single quotes double.
4. **More orders of changes, not in the review.** A scratch test ran every order of two and three changes to a few files (see below) and found four more faults, now fixed:
   - a note deleted and made again, or replaced, under its own name and then renamed was not followed when all came in one batch;
   - a renamed folder's open notes were not followed when its old name was in use again, nor a note replaced from another name that was in use again;
   - a second file renamed from the old name onto the note's new one got its typing, when split over two batches;
   - so did a file that replaced the note in a renamed folder, when that folder was renamed again.

### Tests
All through `gheavy`, except the comparison with Ruby.

| Check | Result |
|---|---|
| `tsc` | clean |
| `vitest`, all | 2462 passed in 158 files |
| `test-s1208-ti.mjs` | 71 passed |
| `audit:offline` | passed |
| 35 nearby browser scripts | passed |
| `update.test.ts` once more, after its new test was split into cases | 40 passed, `tsc` clean |

- **On 55136392's source** these fail: the note renamed in a folder that is renamed next (both cases, in the split delivery), all six orders in "goes the same way however its changes are split", all six kinds of properties that are skipped, and the `yamlText.test.ts` test of uncertain properties. Each stops at its first failed check, so later checks (undo, saved files) mostly ran only here.
- **Pass there too:** the value read back from `{"related":'[[Plan]]'}`, which checks r4's fix better but is no new fix, and links in the text below skipped properties.
- After the split only that file and `tsc` were run again, not all of `vitest`.
- `test-s1208-ti.mjs` was not changed for r5 and passes on 55136392 too, so it says nothing about these faults.
- **Scratch check of orders, not on the branch:** 1,436 orders of two and three renames, deletions and new files, each in one batch and split over two (2,772 splits), with the final files in every list. Splits that ended otherwise than one batch: 211 at first, 1 now (see Known gaps). Where the note's old name is in use at the end, the tab stays there, in either delivery (the safe-save rule). It does not cover three batches, lists that show a state in between, or two open notes.
- **Scratch check of YAML, not on the branch:** the 42,000 made-up properties of r4 again. 26,147 rewritten ones were compared, and all read right in Ruby's parser. None of the ones that were not valid YAML before was written.
- **Not run:** the other steps of the full browser suite, `cargo test` (no Rust changed), and any comparison with Obsidian.

### Re-check in the real app
The binary from the r1 re-check (no Rust changed since) with this branch's r5 frontend, in the private sway, with real keys and clicks, on a new small vault. 55136392 was not run there.

| Step | Result |
|---|---|
| Type in `Box/A`, `mv Box Crate`, make a new `Box/B.md`, type on | the tab and all typing in `Crate/A.md`; `Box/B.md` untouched |
| Type, `mv` `Crate/A.md` to `Crate/C.md`, make another `Crate/A.md` of the same text, `mv Crate Chest`, type on | the tab and all typing in `Chest/C.md`; `Chest/A.md` untouched |
| Rename folder `Z` to `0`, with `O'Brien/Plan` and `{"related":'[[Plan]]'}` | `'[[O''Brien/Plan]]'` on disk; Ruby's YAML parser reads `[[O'Brien/Plan]]` |
| The same rename, for a note with an indented `---` in a block | the note is unchanged, and the notice names it |

Whether the changes came in one batch or two there is not known. Only the unit tests are sure to cover both.

## Review r6 fixes

Review: `REVIEW_TI_r6.md` (FAIL on d9798de9).

### What changed
1. **Two open notes renamed one over the other lost one's text (blocker).** `followChanges` now follows all open notes together, one change at a time. A rename that puts one open note's file on another's name takes that name's file away, where one from a file that is not open still counts as a program's safe save. With `D` to `A` and `A` to `B`, `D` goes to `B`, and `A` stays on its name with its own text and undo and is saved there again. `swap` also never sends two open notes to one name.
2. **A repair could give a map the same name twice (blocker).** A link in a property's name is not written any more, at the top or deeper. The note is left and reported. This is stricter than needed when the new name is free.
3. **Malformed properties.** `scan` refuses escapes YAML has not or that are cut short, a name that is empty twice, and names it cannot compare (on another line, or with an escape it does not read).
4. **More, not in the review:** two scratch checks (below) led to these.
   - An open note whose file is another's now is remembered as lost while changes that touch its name are still to come. Before, a new file under its name that was renamed next got its typing, when split over two batches.
   - `scan` follows which list or map each line belongs to, and refuses a line at an indent that fits none. It also refuses empty items (`[,]`), bad or doubled tags and anchors, aliases of nothing, tabs before a line's text, two colons in one item, and text that goes on after a comment.

### Tests
All through `gheavy`, except the comparisons with Ruby.

| Check | Result |
|---|---|
| `tsc` | clean |
| `vitest`, all | 2476 passed in 158 files |
| `test-s1208-ti.mjs` | 71 passed |
| `audit:offline` | passed |
| 35 nearby browser scripts | passed |

- After the last three rows one condition in `yamlText.ts` changed (a comment in the middle of an item in brackets), with a test for it. `tsc`, all of `vitest` and the comparisons below were run again after that, the browser scripts and the audit were not.
- **On d9798de9's source** these fail: two open notes renamed one over the other (both load orders: both tabs go to `B.md`), the two other orders with two open notes, the four new kinds of skipped properties (with folder `M`, as in the review), and the two extended tests in `yamlText.test.ts`. Each stops at its first failed check, so the later ones (undo, saved files, the split delivery) mostly ran only here.
- `test-s1208-ti.mjs` was not changed for r6 and passes on d9798de9 too, so it says nothing about these faults.
- **Scratch check of orders, not on the branch:** the 1,436 orders and 2,772 splits of r5, with one note open and again with both open and edited. With two, no text or undo buffer was lost and all typing reached the disk. In both runs one split ends otherwise than one batch (see Known gaps). Three open notes, three batches, and lists that show a state in between were not tried.
- **Scratch check of malformed YAML, not on the branch:** 274,429 different made-up values. `scan` accepts none that Ruby's parser refuses. It refuses 10,255 that Ruby takes, nearly all noise such as `!=`. That says nothing about kinds of YAML the values do not contain.
- **Scratch check of rewrites, not on the branch:** as in r4, 26,147 compared, all read right. No valid one is refused for folder `M`.
- **Not run:** the other steps of the full browser suite, `cargo test` (no Rust changed), and any comparison with Obsidian.

### Re-check in the real app
The binary from the r1 re-check (no Rust changed since) with this branch's r6 frontend, before the one condition above, in the private sway, with real keys and clicks, on a new small vault. d9798de9 was not run there.

| Step | Result |
|---|---|
| Type in two open notes of the same text, `mv` `Delta` over `Alpha`, then `Alpha` to `Beta`, type on in both | tabs on `Alpha` and `Beta`, each file with its own typing, before and after |
| Rename folder `Z` to `0`, with `M/Plan`, a note with `'[[Plan]]'` and `'[[M/Plan]]'` as names, and one with `"bad\q"` | both notes unchanged, and the notice names both |
| The same rename, for an ordinary note | `related: '[[M/Plan]]'` |

Undo was not tried there, and whether the two renames came in one batch is not known.

## Review r7 fixes

Review: `REVIEW_TI_r7.md` (FAIL on 355a5922).

### What changed
1. **A flow key with no colon can still become a duplicate (blocker).** `{ '[[Plan]]', '[[M/Plan]]': second }` gives the first name no colon, so the old scan never recorded it and a repair could write it into the second. `scan` now stops at a comma or `}` when a `{ }` entry has had no colon. The note is left and reported, whether that name is first or last. This is stricter than a case where the new name would be free.
2. **A key supplied by an alias (blocker).** With `related: &k '[[Plan]]'` and `other: {*k : first, '[[M/Plan]]': second}`, rewriting the anchored link changes the other name. A key that is an alias, a list, or a map is not followed. Checked with the alias first and last.
3. **An empty name whose value is omitted (should-fix).** `{"", "": 2}` and `{"": 1, ""}` take the same path, so the note is reported. Two spellings of one plain name do too: `~` and `null`, `true` and `True`, `1` and `1.0`.

### Tests
Light checks only. Full `vitest`, `test-s1208-ti.mjs`, and `audit:offline` are left for the tender.

| Check | Result |
|---|---|
| `git diff --check` | clean |
| `tsc --noEmit` | clean |
| `vitest` on `yamlText.test.ts` and `update.test.ts` | 53 passed |

No Rust changed. Not run here: the rest of `vitest`, the browser scripts, `cargo test`, and the real app.

## Review r8 fixes

Review: `REVIEW_TI_r8.md` (NEEDS-FIX on 5719ff20).

### What changed
1. **Eight-digit `\U` could hide a duplicate name (should-fix).** `ESCAPE` ignored case, so `\U00000041` was read as `\u0000` and `0041` was left behind. `A` and `\U00000041` did not compare, and no backslash remained to refuse the key, so a repair could change `related` and not report `Home.md`. `\U` is now eight digits, the same characters `ESCAPES` allows (not a surrogate, and not past U+10FFFF), read with `fromCodePoint` so a value past U+FFFF stays that character. Eight digits that are not a character are not read, and the key is refused. The other escapes were checked. `\x` and `\u` are only the lengths YAML gives them. `\X` was read only because of that ignore-case, and `ESCAPES` already refused it, so it could not hide a name; it is not read now. `\n` and the other single-character escapes are still not read, so a key that uses one still has a backslash and is refused. A surrogate `\u` is still refused by `ESCAPES` before the names are compared.

### Tests
Light checks only. Full `vitest`, `test-s1208-ti.mjs`, and `audit:offline` are left for the tender.

| Check | Result |
|---|---|
| `git diff --check` | clean |
| `tsc --noEmit` | clean |
| `vitest` on `yamlText.test.ts` and `update.test.ts` | 55 passed |

Both orders of `{"\U00000041": 1, "A": 2}` are no-write and named-skip cases, for folder `M` and for `O'Brien`. No Rust changed. Not run here: the rest of `vitest`, the browser scripts, `cargo test`, and the real app.

## Review r9 fixes

Review: `REVIEW_TI_r9.md` (NEEDS-FIX on cd48b6a8).

### What changed
1. **A string tag on a key could hide a duplicate name (should-fix).** `use` took the tag off and then read the rest as a plain name, so `!!str Null` became null and did not match `"Null"`. `!!str` is now that string: `!!str Null` is "Null", `!!str 01` is "01", `!!str 1.0` is "1.0". An anchor before or after the tag does not change the name. Any other tag on a key is refused. Stripping it misses another spelling: `!!float "1.0"` and `1.0`, `!!int "0x10"` and `16`, `!!bool "True"` and `true`, `!!null "~"` and `~`, `!!binary` and `!!timestamp`, a local tag `!str`, a non-specific `!`, a different case `!!Str`, and a verbatim `!<tag:yaml.org,2002:str>`. A tag with no space before its scalar was already refused, and still is.

### Tests
Light checks only. Full `vitest`, `test-s1208-ti.mjs`, and `audit:offline` are left for the tender.

| Check | Result |
|---|---|
| `git diff --check` | clean |
| `tsc --noEmit` | clean |
| `vitest` on `yamlText.test.ts` and `update.test.ts` | 74 passed |

Both orders of `{!!str Null: 1, "Null": 2}` are no-write and named-skip cases, for folder `M` and for `O'Brien`. The same for `!!str 01` and `"01"`, `!!str 1.0` and `"1.0"`, and for `!!float`, `!!int`, `!!bool`, `!!null`, `!str`, and `!`. `!!str Null` beside `~` is still followed: one is the string "Null" and the other is null. No Rust changed. Not run here: the rest of `vitest`, the browser scripts, `cargo test`, and the real app.

## Review r10 fixes

Review: `REVIEW_TI_r10.md` (NEEDS-FIX on 04bf7ff8).

### What changed
1. **A mixed-case plain key could hide a duplicate of `!!str` (should-fix).** Plain keys were folded with `/true|false|null/i` and with `Number`, so `TrUe` became `true` and did not match `!!str TrUe`, which stays the string `TrUe`. `Number` did the same for forms YAML 1.2 leaves as strings: `0X10`, `0O10`, `0b10`, `0B10`. Only the core schema's spellings are folded now. `null`/`Null`/`NULL`/`~`, `true`/`True`/`TRUE` and `false`/`False`/`FALSE` compare, and so do decimal numbers, `0x` and `0o`, and `.inf`/`.Inf`/`.INF` and `.nan`/`.NaN`/`.NAN`. `TrUe`, `nUll`, `FaLse`, `0X10`, `0b10` and `.iNf` stay as written, so the `!!str` key of the same letters is the same name.

### Tests
Light checks only. Full `vitest`, `test-s1208-ti.mjs`, and `audit:offline` are left for the tender.

| Check | Result |
|---|---|
| `git diff --check` | clean |
| `tsc --noEmit` | clean |
| `vitest` on `yamlText.test.ts` and `update.test.ts` | 89 passed |

Both orders of `{!!str TrUe: 1, TrUe: 2}` are no-write and named-skip cases, for folder `M` and for `O'Brien`. The same for `FaLse`, `nUll`, `0X10`, `0b10`, `0O10` and `.iNf`. `TrUe` beside `true`, and `0X10` beside `16`, are still followed: one is the string and the other is the typed value. No Rust changed. Not run here: the rest of `vitest`, the browser scripts, `cargo test`, and the real app.

## Review r11 fixes

Review: `REVIEW_TI_r11.md` (NEEDS-FIX on 1dfa6890).

### What changed
1. **A no-break space could hide a duplicate name (should-fix).** A key was trimmed with JavaScript `trim()`, and `\s` was used where YAML only separates with a space or a tab. U+00A0 came off the plain key, so `Plan\u00A0` did not match `"Plan\u00A0"`. The name now keeps that character. The same rule is used for the other trims and `\s` checks that find a name, a comment, a tag, or a block: U+00A0 stays in the name, and a tag split by it is refused. The `---` lines still use Grove's `trim`. A Unicode space there makes the two ends disagree, and nothing is written.

### Tests
Light checks only. Full `vitest`, `test-s1208-ti.mjs`, and `audit:offline` are left for the tender.

| Check | Result |
|---|---|
| `git diff --check` | clean |
| `tsc --noEmit` | clean |
| `vitest` on `yamlText.test.ts` and `update.test.ts` | 94 passed |

Both orders of `{Plan\u00A0: 1, "Plan\u00A0": 2}` are no-write and named-skip cases, for folder `M` and for `O'Brien`. The same for the two keys on their own lines. `Plan\u00A0` beside `Plan` is still followed: they are different names. No Rust changed. Not run here: the rest of `vitest`, the browser scripts, `cargo test`, and the real app.

## Review r12 fixes

Review: `REVIEW_TI_r12.md` (NEEDS-FIX on bd828183).

### What changed
1. **A decimal overflow could hide a duplicate name (should-fix).** `Number("1e400")` is infinity, and the old code kept the spelling, so `1e400` and `+1e400` did not compare, nor either with `.inf`. The order of magnitude is read from the spelling. A decimal past the largest finite value is `.inf` or `-.inf`, the same name as `.inf` / `+.inf` / `-.inf`. `-1e400` and `-1e500` are `-.inf`. `.nan` is not infinity. `0e400` is zero, and `1e308` is still finite. A hex or octal value that does not fit is refused, so two spellings of it cannot pass as different names. A string keeps its spelling: `!!str 1e400` and `"1e400"` are not the number `1e400`.

### Tests
Light checks only. Full `vitest`, `test-s1208-ti.mjs`, and `audit:offline` are left for the tender.

| Check | Result |
|---|---|
| `git diff --check` | clean |
| `tsc --noEmit` | clean |
| `vitest` on `yamlText.test.ts` and `update.test.ts` | 109 passed |

Both orders of `{1e400: 1, +1e400: 2}` are no-write and named-skip cases, for folder `M` and for `O'Brien`. The same for the two keys on their own lines, for `-1e400` and `-1e500`, and for an overflow beside `.inf`, `+.inf`, or `-.inf`. `1e400` beside `-1e400`, beside `.nan`, and beside `1e308` is still followed. `!!str 1e400` beside `1e400` is still followed: one is the string. No Rust changed. Not run here: the rest of `vitest`, the browser scripts, `cargo test`, and the real app.
