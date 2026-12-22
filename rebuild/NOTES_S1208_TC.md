# S1208 TC notes: a real-app day on search, tabs, files and properties

Branch `rebuild/s1208-tc` from main 90adb415. Findings, ranked, with steps: `S1208_TC_FINDINGS.md`.

## How the day was run
- `ROUND=tc PORT=1492 bash scripts/rw-day/session.sh up`, then `… app`: private headless sway, real input through `in.sh`.
- The first part of the day ran on a scratch copy of SZ's debug build (Rust as in 78f0527b), while the gate was busy; File
  recovery and the last checks on this worktree's own debug build with SF's Rust (`/mnt/build/cargo/grove-s1208-tc`, dev URL
  :1492). The frontend was always this worktree's.
- `/tmp/grove-s1208-tc-vault`, with a pristine copy beside it for diffs.

## Changes
| Findings | Files | What |
|---|---|---|
| 1, 2, 5, 11 | `editor/properties.ts`, `noteEditors.ts` | `commitPropertyDraft` before a pane lets go of its note. A block notes where the focus goes when a field is left, and takes it back only when its own redraw removed that place |
| 5, 12 | `editor/frontmatter.ts` | `sameName`; `itemWriter` keeps a list's numbers, dates and booleans |
| 3, 4 | `links/internal.ts`, `editor/livePreview.ts`, `embeds.ts`, `linkAt.ts`, `mock/backend.ts` | `markdownDest`; the link pattern reads `<…>`, one level of parentheses and a title, as the Rust index does |
| 6 | `editor/findMarks.ts` (new), `editor.ts`, `blocks.ts`, `livePreview.ts`, `editor.css` | Focus in the note's find panel opens markup around the current match; drawn blocks are marked with the CSS Custom Highlight API, so `tables.ts` (SY) is untouched |
| 7, 9 | `workspace.ts`, `savedLayout.ts`, `tabs.ts`, `vault.ts` | Closed tabs, history and restored layouts follow or drop view files; `link` is saved |
| 8 | `fileRecovery/modal.ts` | Asks for the open note when the first page of notes does not have it |
| 10 | `editor.ts`, `appCommands.ts` | `openFind`; panel clicks leave the keyboard in the field, and the fields are read on every input |
| 13 | `tabs.css` | The icon row ends before the window buttons |
| 14 | `shell/searchQuery.ts`, `searchView.ts` | A file count when only names or paths matched; a notice for a pattern that is not one |

No new packages or crates, no Rust change. Not touched: `tables.ts`, `format.ts`, `vaultWrite.ts`, `handoffStore.ts`, `sidebar.ts`,
Canvas, Drawing and Graph code.

## Known limits
- In a drawn block, the current match is told apart only when the block shows each of its matches as text. Otherwise (a
  property's name in its field, a link's hidden target in a table cell) all its visible matches are marked, none as current.
- Links with parentheses nested two deep are still missed by a rename.
- One `tsc` was run outside gheavy by mistake early in the round; its output was discarded.

## Tests
All through gheavy.
- **`scripts/test-s1208-tc.mjs`** (new, in `npm test`): real CDP keys and clicks on the mock vault. 39 of 39 pass. With 90adb415's
  sources 29 fail, at least one for each of findings 1-11, 13 and 14. Four checks named after a bug pass there too: the next note
  is not written to, Enter's two focus checks, and "Ctrl+H keeps the pattern" (seen failing in the real app, not in Chromium;
  its neighbour, the toggle taking the keyboard, does fail). "Undo close tab does not open a board that is gone" also passes there.
- **Unit tests:** 150 files, 2342 tests pass. New ones for findings 3, 4, 5, 7, 9, 12 and 14.
- **Changed expectations**, each because the behaviour changed on purpose:
  - `links/update.test.ts`: the hashes of the six moves of "Moved". Old and new output were compared line by line: the only
    differences are 36 links written `Moved/Other%20(x)/…`, which the old code left on the old folder. The other nine are unchanged.
  - `pdfGate.test.ts`, `livePreview.test.ts`: `![x](<c d.pdf>)` is a PDF embed now, so it is drawn and held.
  - `test-calendar.mjs`: it required Local graph to start under the window buttons. All eight icons fit at 300px; the
    scrolling checks run at 240px.
  - `saveBoundary.test.ts`: the stub's closed tab has the `back` and `forward` every saved tab has.
- **Full suite:** all 148 commands of `npm test` and `posttest`, each on its own. 142 passed.
  - `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`: fail as on main (known since SK).
  - `test-bases-card-links`: failed once, passed on its rerun (known flaky).
  - `test-s1208-sb`: found a real slip in finding 10's fix (text put in the replace field without a key was not read once a click
    on "Replace all" stopped leaving the field). Fixed; it passes.
  - After that last fix: `tsc`, all unit tests, the TC script and seven neighbouring scripts were run again and pass. The rest of
    the suite was not.
- Rewritten screenshots restored.

## Net change
App source without tests: +363 −73 lines over 21 files; no Rust.
