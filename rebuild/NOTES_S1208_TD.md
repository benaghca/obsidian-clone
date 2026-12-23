# S1208 TD: scrolling and places, Reading view, link panes, Bases compatibility, PDF export

Branch `rebuild/s1208-td` from local main 67f3a800. The day, with steps and before/after, is in `rebuild/S1208_TD_FINDINGS.md`; the numbers below are its findings.

## What changed

1. **Wheel (1).** `editor/livePreview.ts`:
   - `holdHeight` keeps a note too long to be drawn whole at least as tall as CodeMirror knows it to be, with a `min-height` on the editor. It never shortens before the new lines are measured, and settles in the same frame.
   - `drawnRanges` also decorates the lines of the selection's two ends, which CodeMirror keeps in the page when they are scrolled away.
   - `.view-content` has `overflow-anchor: none`, so only one of them corrects the scroll.
2. **Places (2).** A history entry keeps the exact scroll (`CaretPlace.top`, `workspace.ts`). `NoteEditors.scrollTo` sets it, and once more after the first measure.
3. **Bases (3, 14).** `bases/yaml.ts` reads block scalars, same-indent lists and unpaired quotes; `write.ts` and `groups.ts` know those lists when they edit. The functions are in `functions.ts`, `expression.ts` (`filter`, `map`, `reduce` work their argument out for each item) and `dates.ts`.
4. **Links (4, 7).** The backslash of `\|` is not part of a link's target (`editor/syntax.ts`). `wikilinkTargets(text, true)` adds Markdown links. `propertyIndex.aliases()` is shared by the link completion and both panes; `nameSpans` finds any of a note's names.
5. **PDF (5, 11).** `unfoldForNow` (`editor/fold.ts`) opens the folds for the print and returns the function that puts them back. WebKit ignores `break-after: avoid`, so a printed heading holds 80 px of room for the next lines and gives it back with a negative margin (`styles/base.css`).
6. **Code, tasks, Reading view, Settings, Search (6, 8-10, 12, 13).** Small changes in `livePreview.ts`, `syntax.ts` (`AnyTask` stands in for lezer's task parser), `render.ts`, `readingPage.ts`, `settings/modal.ts`, `searchView.ts` and the styles.

No file of SY, SX, RY, TB or TC was edited. No new crates or packages, and no Rust changes. Files stay in Obsidian's formats.

## Tests

@@TESTS@@

## Known gaps

- The wheel fix is for WebKit's clamp, which Chromium does not have. The test checks its two causes (the height held, the heading's look kept); the distances were measured in the real app.
- That a heading stays with its text in a PDF was checked in PDFs from the real app, not by a test.
- The rest is under "Logged, not fixed" in the findings.
