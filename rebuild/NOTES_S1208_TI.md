# S1208 TI notes

A day in the real app on ab4e78d8, weighted on the quick switcher, renames and links, changes made outside Grove, properties, and find and replace. The findings, ranked, with steps and Obsidian comparisons, are in `rebuild/S1208_TI_FINDINGS.md`.

## How the day was run

- **App:** in a private headless sway, with real keys, clicks and drags, driven by a copy of the `su-day` harness in `/tmp/grove-s1208-ti-tools` (not on the branch).
- **Binary:** not built from this branch. It was a copy of TE's debug binary, from before TE's merge, with the dev port changed so that it showed this worktree's frontend. No Rust changed in this round, and `cargo` was not run.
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

- `tsc` clean; vitest 2420 passed in 155 files. `scripts/test-s1208-ti.mjs` (new, last in `npm test`): 38 checks pass.
- **On ab4e78d8:** 13 of the new unit tests fail. The browser script fails 19 checks and then stops at the item menu, which has no "Edit item" there, so its later checks did not run on the old code.
- **Full suite:** all 155 steps of `npm test`, `posttest` and `audit:offline`, each run on its own so that one failure does not hide the rest. 150 passed and five failed:
  - test-r27a, test-r27g, test-canvas-notes and test-math fail on ab4e78d8 too, with the same error in each (status bar, pills, the `@codemirror/state` specifier, KaTeX fonts). `npm test` as one command therefore still stops at test-r27a.
  - test-s1208-se stopped once while its test vault was loading. Run again alone, it passed.

### Existing tests changed
- **`update.test.ts`, folder, subfolder, note and image moves:** it compared each note with what the old per-pair code wrote. Now a link may differ from that, but only if the old code left it opening another file or none, it pointed at a file that did not move, and it opens that file now. The recorded hashes are unchanged.
- **`fileOps.test.ts`, link sources before a rename:** its workspace has a link index. Without one, every moved note is read, which adds to the list the test compares.

## Size

- App code: 12 files, +462 −63 (net +399).
- Tests: 8 files, +391 −9 (net +382). One line in `package.json`.

## Known gaps

- After a rename outside Grove, links to the note are not updated. Obsidian does not do it either.
- Until the link index is read, a folder move reads every note in the folder, not only those that link out.
- A quote inside a list item is not followed when looking for fenced code.
- Links in an indented code block without a fence are still rewritten; earlier tests ask for this.

## Merging with the other rounds

- **TH** has the same `WIKILINK` line. **TD** exports `bareTarget` from the same file.
- **TG** changes imports and Enter in `editor.ts`, and adds `typedItems` in `frontmatter.ts`.
- **RY** changes `properties.ts` (date fields, `render`, `dispatch`), as this round does. That merge needs the most care.
