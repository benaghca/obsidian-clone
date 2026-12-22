# S1208 TC notes: a real-app day on search, tabs, files and properties

Branch `rebuild/s1208-tc` from main 90adb415. Findings, ranked, with steps: `S1208_TC_FINDINGS.md`.

## How the day was run
- `ROUND=tc PORT=1492 bash scripts/rw-day/session.sh up`, then `… app`: private headless sway, real input through `in.sh`.
- BINARY
- `/tmp/grove-s1208-tc-vault`, with a pristine copy beside it for diffs.

## Changes
| Findings | Files | What |
|---|---|---|
| 1, 2, 5, 10 | `editor/properties.ts`, `noteEditors.ts` | `commitPropertyDraft` before a pane lets go of its note. A block notes where the focus goes when a field is left, and takes it back only when its own redraw removed that place |
| 5, 11 | `editor/frontmatter.ts` | `sameName`; `itemWriter` keeps a list's numbers, dates and booleans |
| 3, 4 | `links/internal.ts`, `editor/livePreview.ts`, `embeds.ts`, `linkAt.ts`, `mock/backend.ts` | `markdownDest`; the link pattern reads `<…>`, one level of parentheses and a title, as the Rust index does |
| 6 | `editor/findMarks.ts` (new), `editor.ts`, `blocks.ts`, `livePreview.ts`, `editor.css` | Focus in the note's find panel opens markup around the current match; drawn blocks are marked with the CSS Custom Highlight API, so `tables.ts` (SY) is untouched |
| 7, 8 | `workspace.ts`, `savedLayout.ts`, `tabs.ts`, `vault.ts` | Closed tabs, history and restored layouts follow or drop view files; `link` is saved |
| 9 | `editor.ts`, `appCommands.ts` | `openFind`; panel clicks leave the keyboard in the field |
| 12 | `tabs.css` | The icon row ends before the window buttons |
| 13 | `shell/searchQuery.ts`, `searchView.ts` | |

No new packages or crates, no Rust change. Not touched: `tables.ts`, `format.ts`, `vaultWrite.ts`, `handoffStore.ts`, `sidebar.ts`,
Canvas, Drawing and Graph code.

## Known limits
- In a drawn block, the current match is told apart only when the block shows each of its matches as text. Otherwise (a
  property's name in its field, a link's hidden target in a table cell) all its visible matches are marked, none as current.
- Links with parentheses nested two deep are still missed by a rename.
- One `tsc` was run outside gheavy by mistake early in the round; its output was discarded.

RESULTS
