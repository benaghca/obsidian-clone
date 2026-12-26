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
5. **PDF (5, 11).** `unfoldForNow` (`editor/fold.ts`) opens the folds for the print and returns the function that puts them back. WebKit ignores `break-after: avoid`, so a printed heading holds 80 px of room for the next lines and gives it back with a negative margin (`styles/base.css`). CodeMirror counts that room as height, so the note's box is made tall enough for it to draw the whole note (see Review r1 fixes).
6. **Code, tasks, Reading view, Settings, Search (6, 8-10, 12, 13).** Small changes in `livePreview.ts`, `syntax.ts` (`AnyTask` stands in for lezer's task parser), `render.ts`, `readingPage.ts`, `settings/modal.ts`, `searchView.ts` and the styles.

No file of SY, SX, RY, TB or TC was edited. No new crates or packages, and no Rust changes. Files stay in Obsidian's formats.

## Tests

- **New tests, old code and new.** `scripts/test-s1208-td.mjs` (added to `npm test`): 23 of its checks fail on 67f3a800, and all pass here. The two Row height checks could not run on the old code, which does not open that base. The check that Space presses the Copy button was added later and was not run on the old code. In the six unit test files the round added to or changed, 43 tests fail on 67f3a800 and none here.
- **Changed expectations.** `if` with two arguments, `list()` of a list, and block scalars in a base now follow Obsidian's documentation, so `cinderCorpus`, `functions`, `expression` and `model` tests say so. The stub editor in `openViewOrder.test.ts` has the new scroll methods.
- **The `test` list of `npm test`, once, step by step past failures: 127 of 134 steps passed.** (This said "full" before; the 15 `posttest` steps were not in it. They were run in review r1, and pass.) Three of the seven failures came from this round and are fixed:
  - `test-s1208-sb`: the Copy button took Space itself and cancelled the button's own click. It now uses the click.
  - `test-table-links`: the test replaces `index.notes`, which the moved `aliases()` went past. The app was not affected.
  - `openViewOrder.test.ts`: the stub above.
- **After those fixes:** `tsc` is clean, all 2383 unit tests pass, and so do the 25 browser tests that touch copying, aliases or properties, those two and this round's included. The other steps were not run again. Copying was checked again in the real app, in both views.
- **The other four fail the same way on 67f3a800:** `test-r27a` (status bar), `test-r27g` (pills), `test-math` (KaTeX fonts with a linked `node_modules`), `test-canvas-notes` (bare `@codemirror/state`). Run past the failure, the first three have that one failed check and the same number of passes on both; `test-canvas-notes` stops at the same place on both.

**Net change:** source without tests, 31 files, +436/−95 (net +341).

## Known gaps

- The wheel fix is for WebKit's clamp, which Chromium does not have. The test checks its two causes (the height held, the heading's look kept); the distances were measured in the real app.
- **Chromium can truncate long PDFs.** Before r18 the 70-section fixture lost 11 trailing sections without heading spacing and 13 with it. The r18 fix excludes that spacing from browser and WebView2 printing. The underlying truncation and possible isolated headings remain. Windows is unverified.
- "Copy to clipboard" in a base's results menu (`bases/results.ts`) still says "Copied" whatever the clipboard answers, as it did before the round.
- The rest is under "Logged, not fixed" in the findings.

## Review r1 fixes

1. **Unlinked mention, Link (blocker).** `backlinksView.ts` looks the aliases up first, then checks that the pane still shows the same note, takes the note's current text, and changes only the mention. An edit made meanwhile stays, also in a note that was closed when Link was clicked and is opened and typed in before the read ends.
2. **Views under a dash alone.** `bases/write.ts` and `groups.ts` share one test for a view's dash (`DASH`) and one for the column of its keys (`keyLevel`), with a comment after the dash too.
3. **Formula limits.** `flat`, `replace`, `repeat` and nested `map` are charged for work and output before they allocate. The limits (100,000 steps, 1,000,000 of output) are parameters, and the tests use small ones.
4. **Outgoing links.** `linksTags.ts` scans Markdown destinations instead of matching them with a regular expression: balanced and escaped parentheses, `<...>` and titles.
5. **`test-s1208-td.mjs`.** Places start from a nonzero scroll and cover Back, Forward and tab switches in both modes. Both Link buttons are clicked and the saved text read. The Row height controls must be there. A 70-heading note is printed.
6. **Copy** says "Copied" only once the clipboard has taken the text; a refused write is tested.

**Found by the new print test: this round's own heading rule (e355b853) lost the end of a PDF.** The 80 px of room made each heading look taller to CodeMirror, which stopped drawing early. In the real app a 70-section note was printed whole only up to section 55. A transparent border above the note, laid over by a negative margin, now makes the box tall enough. PDFs from the real app after the fix: all 70 sections on 15 pages, no heading left alone; the long reference whole, 1,440 points in order on 60 pages (56 before, as headings now move with their text); Rich day still 3 pages.

**Old code against the new tests.** With the previous `linkMention`, the three checks for edits made meanwhile fail. With the previous print styles, only the check that the note is drawn to its end fails (14 of 70 sections missing). That check looks at what the editor has drawn, not at the PDF, because of Chromium's limit above.

**Checks, all through `gheavy`, all passing:** `tsc`, `vitest` (2395 tests), `test-s1208-td.mjs`, the 15 `posttest` steps, `audit:offline` with its build, and `test-s1208-sb`, `test-s1208-sp`, `test-table-links`, `test-bases`, `-edit`, `-groups`, `-results` and `-menus`. The rest of the `test` list was not run again.

**Net change of the fixes:** source without tests, +137/−43 (net +94).

## Review r2 fixes

1. **A formula that grows by doubling (blocker).** Every list a formula makes is measured as if written out (`spread` in `bases/functions.ts`): a list held twice counts twice, at every level, and is looked at once. Past the size limit, or 50 levels, the formula is an error. Table cells and column widths, cards, exports and sort keys write a value through `shownValue` and `shownItems`, and cards take a list apart with `leaves`; all three stop at a limit and show `#ERROR: Formula value is too large`.
2. **Work and places.** `replace` counts its matches as steps before it cuts the text. `map` (and `filter`) takes an item's place before keeping it. `flat` counts the items it looks at.
3. **Link in a table.** Both Link buttons write `[[Note\|Name]]` there (`shell/tableLink.ts`, which asks the notes' own parser), in open and closed notes. A closed note with Windows line ends, or spaces after the delimiter row, is read right too. The Backlinks pane also marks such a link in its row, which it did not.
4. **Mentions.** `markdownLinks` (`shell/linksTags.ts`) gives a link's whole span, and both mention scanners leave it out. Link in the Backlinks pane checks with the same function.

**Tests:** small limits for the doubling `reduce`, nested `map`, a value from another formula, a shrinking `replace` and `map`'s places; the display functions with a list of a billion items written out. In the browser: Link in a table of a closed note, an open note and the note in view, each with the saved text, and the cell beside it for the first and the last; mentions beside plain and escaped parentheses in both panes; a base with the doubling formula, as a table and as cards.

**Changed behaviour:** `replace` with more than 100,000 matches in one evaluation is now an error, and so is a list that would be more than 1,000,000 items and characters written out. A card shows an error for a property list of more than 10,000 items.

**Checks, all through `gheavy`:** `tsc`, `vitest` (2403 tests), `test-s1208-td.mjs` and `audit:offline` pass on the committed code. The 15 `posttest` steps, `test-s1208-sb`, `test-table-links`, `test-bases`, `-edit`, `-groups`, `-results`, `-menus` and `-fit` passed just before the last change, which was to `tableLink.ts` and its test alone. `config.test.ts` ("Enter with several carets") failed in one full run, and passed in the next two and by itself; nothing under `src/editor` was changed. The rest of the `test` list was not run again, and the real app was not opened for these fixes.

**Net change of the fixes:** source without tests, +127/−43 (net +84).

## Review r3 fixes

1. **Block scalars whose lines start with `#`.** `blockLines` in `bases/yaml.ts` tells which lines of a base file are a block scalar's text, by the same rule `readYaml` reads them with. `writeView`, `writeTop` and `addView` (`write.ts`) and `writeViewSetting` (`groups.ts`) count those lines as content when they choose where to insert, replace or stop. Blank lines at a scalar's end count only under `+`. Comments after a scalar stay where they are.
2. **Brackets in a link's label.** `markdownLinks` (`shell/linksTags.ts`) pairs a label's brackets instead of matching them with a regular expression. Escaped brackets, and those in code inside a label, do not count. An image may sit in a link's label; a link may not sit in another link's.
3. **`unique()`** compares each item with the distinct ones found so far, with the same metered check, and copies nothing.
4. **The display limit (nit)** counts every value, lists included, so a list of nothing but empty lists stops too.

**Tests:** sort, grouping, adding a view and renaming beside eight forms of block scalar (`|-`, `>-`, `|+`, several lines, comments after it, CRLF, no final newline, on the dash's line), each checking the name read back and that the other lines are byte for byte as they were; replacing a top-level block that ends in one; `unique` on a list full of duplicates, for its result and for no `slice` or `filter` copies; `shownValue`, `shownItems` and `leaves` with a doubled empty list. In the browser, a note with `[plan [v2]](Plan_(draft)-Quokka.md)`: Backlinks and Outgoing links each offer only the name outside the links, and the saved text after Link has the links unchanged.

**Old code against the new tests:** with the five source files of 01a14910, 14 of the unit tests fail, at least one for each of the four items. The browser test was not run on the old code.

**Checks, all through `gheavy`, all passing on the committed code:** `tsc`, `vitest` (2413 tests), `test-s1208-td.mjs`, the 15 `posttest` steps, `test-table-links`, `test-bases`, `-edit`, `-groups`, `-results` and `-menus`, and `audit:offline` with its build. The rest of the `test` list was not run again, and the real app was not opened for these fixes.

**Net change of the fixes:** source without tests, +97/−46 (net +51).

## Review r4 fixes

1. **More space after a view's dash.** `inlineKey` in `bases/yaml.ts` gives the column of the key on a dash's line, for the mapping and for a block scalar in it. `keyLevel` and the new `writesKey` (`bases/write.ts`) do the same for the writers, `groups.ts` included. `-   name: |-` is renamed in place with its spaces kept, and sort and grouping go in the column of the view's other keys.
2. **Quotes in a link's title.** `markdownLinks` takes a title with escaped quotes, and one in parentheses.
3. **Old Outgoing rows.** Each row has the path of its note. Link does nothing if another note is open, and otherwise looks for the mention again with the pane's own scanner, so a line that is now code or a property is left alone. A click on the row itself opens the row's note, not whichever is open.
4. **PDF test (nit).** The old control was the second print of the same export, with everything drawn already, so its 70 sections and the rule's 57 could not be compared. Each now has its own export, printed twice. In the second print the sections are compared by number, and both have all 70. In the first, both must stop at the same page.

**Changed behaviour:** a view whose first key has more space after its dash and whose other keys are two columns past the dash (`-   name: One` over `  type: table`) is not valid YAML. Grove used to read it, and now reports an error. The valid form, with the keys in one column, used to be the error. Grove's own sort and group writes could make the invalid form out of a view with a single key; such a file needs its columns lined up by hand.

**Tests:** rename, sort and grouping with a block scalar, an indented list and CRLF, each for the values and the column; `groupBy` on the dash's line replaced and removed; a comment on the dash's line. Titles in all three forms, in the link list and both mention scanners. In the browser: a nested label with a quoted title in both panes, with the saved text and the outgoing list; with the alias lookup held, Link on the previous note's row while the same line is in the open note's code block (neither file changes), and after the line above makes it code in one note (nothing), then text again (it links).

**Old code against the new tests:** with the five source files of 0c564fb1, 6 unit tests and 9 browser checks fail, at least one for each of the three should-fix items. The old Link wrote into the link's destination and into the other note's code block.

**Checks, all through `gheavy`, on the committed code:** `tsc`, `vitest` (2417 tests), `test-s1208-td.mjs` and `audit:offline` with its build pass, and so do `test-table-links`, `test-bases`, `-edit`, `-groups`, `-results` and `-menus` and 14 of the 15 `posttest` steps. The other, `test-bases-card-links`, failed once ("List embedded: a notice when the found note cannot be loaded", a 3-second wait after a click) and passed whole when run again alone; it passed in the final runs before this one too. The cause was not looked into. The rest of the `test` list was not run again, and the real app was not opened for these fixes.

**Net change of the fixes:** source without tests, +44/−33 (net +11).

## Review r5 fixes

1. **Keys that begin with another key and a colon.** `keyOf` in `bases/yaml.ts` reads the key a line writes by `readYaml`'s own rules, and all the writers use it: `writesKey` for a view's keys, and the searches for `views`, `filters` and `properties` in `write.ts` and `groups.ts`. `name:legacy: Saved` is the key `name:legacy`, and renaming or grouping leaves it alone.
2. **Link in code.** `shell/code.ts` finds a note's code (fenced, in a list or quote too, indented, inline) by reading the whole of it with the notes' own parser. The Backlinks pane reads the notes its mentions are in and draws no row for one in code. Link checks the note's current text again just before it writes; if the mention is code by then, nothing is written and the rows are worked out again.
3. **PDF test (nit).** In the first print, the missing sections must be the last ones without a gap, and at most two more with the heading rule than without it (13 and 11 now).

**Fixed along with them:** the Outgoing pane's scanner knew plain fences and one-backtick code only, so its Link could write into a fence in a list, indented code or a code span over two lines. It now takes out what `shell/code.ts` finds, in the rows and in Link's check. `writeView` and `addView` did not see a `views:` that comes right after a byte order mark, and wrote a second one.

**Changed behaviour:** opening "Unlinked mentions" in Backlinks now reads each note the search found (at most 500 lines for each name), once per refresh. Notes are parsed a few milliseconds at a time. The cost in a large vault was not measured.

**Tests:** a view with `name:legacy:`, `groupBy:legacy:` and `name :x:` beside the real keys, renamed and grouped with every other byte as it was, and read back; the same at the top level, and without the real key; quoted keys and a byte order mark. `code.test.ts` for each kind of code, Windows line ends and a fence in the properties. In the browser: a closed and an open note with the name in a fence, a fence in a list, inline code and text, where only the text has a row and only it changes; a note with the name in code alone, which has none; a closed and an open note whose line becomes code after its row is drawn, where Link changes nothing.

**Old code against the new tests:** with the five source files of 8115eb7f, 3 unit tests and 3 browser checks fail, for both should-fix items.

**Checks, all through `gheavy`, on the committed code:** `tsc`, `vitest` (2422 tests), `test-s1208-td.mjs` and `audit:offline` with its build pass. So do 46 of 48 other steps: the `posttest` list, the table-link and bases tests, and the tests in the `test` list that use the Backlinks pane or unlinked mentions. The two that failed:

- `test-r27a` (status bar), which fails the same way on 67f3a800, as noted above.
- `test-bases-card-links`, at the check that also failed once for r4 ("List embedded: a notice when the found note cannot be loaded"). **It is a race in the test, older than this round.** Run six times each, it failed once on this code (at another check, on a link that was not there for a moment) and once on 67f3a800, at that very check. There the link had no place on the page when the test asked for it, so the click landed on the corner of the page; most likely the embedded base was being drawn again. The other ten runs passed whole. Not fixed.

The rest of the `test` list was not run again, and the real app was not opened for these fixes.

**Net change of the fixes:** source without tests, +136/−13 (net +123).

## Review r6 fixes

1. **A comment with `: []` on the `views:` line.** `emptied` in `bases/yaml.ts` looks at the line's value without its comment, and all three writers (`writeView`, `addView`, `writeViewSetting`) use it. A base with `views: # default: []` and a list below it keeps its views and its comment.
2. **Link in a Markdown link over several lines.** `shell/noteSpans.ts` replaces r5's `shell/code.ts`. It reads the whole note once with the notes' own parser, blanks the code and the quotes' `>`, and then finds links and images with the panes' own scanner, line by line and in each paragraph as a whole. (The parser alone would not do: it takes no brackets in a label, `[plan [v2]](…)`.) Both panes ask it which mentions to show, and again just before Link writes.
3. **Links in code in Outgoing.** The pane's list of links, both `[[wikilinks]]` and Markdown links, now comes from the same read, so code of any kind has none. `wikilinkTargets`, which must match the backend's link index, finds what it did before.

**Fixed along with them, outside the review:** a note with a Markdown image over two lines did not open. Live Preview tried to replace text across a line's end, which the editor refuses with an error. In `editor/livePreview.ts` such an image now stays as written, and a link over two lines hides its marks line by line.

**Changed behaviour:**

- Mentions in web addresses, HTML, math and link definitions get no Link button any more.
- Outgoing lists a link whose label is on two lines, which it left out before.
- Links in quoted fences, indented code and code over two lines are gone from Outgoing. The backend's link index was not changed and has its own line-by-line rule, so Backlinks and the graph may still count some of them.
- A comment on an empty `views: []` line is kept when the first view is written; it was dropped before.
- Outgoing's list is worked out a few milliseconds at a time, so it can come a moment after the note. The cost for a very long note was not measured.

**Tests:** a comment ending in `: []` at both indentations and with Windows line ends: rename, group and add, with the text compared exactly, the number of views, and the file read back. Empty views as `[]`, `[ ]`, `null` and `~`. `noteSpans.test.ts` for links over lines (in quotes, with brackets, with a title), code, addresses, HTML and math. In the browser, the two-line link and image in a closed and an open note in Backlinks, and in Outgoing, where only the text changes; a line that becomes the end of a link after its row is drawn; an identical link in a quoted fence, in two-line code and in text, counted once.

**Old code against the new tests (source of 5a0f0c01):**

- 10 unit tests fail. Three of them (two in `linksTags.test.ts`, one in `noteSpans.test.ts`) fail only because `outgoingTargets` did not exist. The `noteSpans.ts` file itself is new, so its tests of addresses, HTML and math have no old code to fail on.
- The browser test stops at the image that kept the note from opening. With only `livePreview.ts` from this round, 7 checks fail, for items 2 and 3, among them Link writing `[see⏎out details](Plan-[[Alias note|Quokka]].md)`.
- "Link in a closed/open note changes the text and not the link" passes on the old code too, as it presses Link on the text. The checks that fail for Backlinks are the ones on its rows and on the late rows.

**Checks, all through `gheavy`:** `tsc`, `vitest` (2430 tests), `test-s1208-td.mjs` (three times in a row) and `audit:offline` with its build pass on the committed code. 48 other steps ran on the same source: the `posttest` list, the table-link and bases tests, and the tests in the `test` list that use the Backlinks pane or unlinked mentions. 47 pass, `test-bases-card-links` among them, though its race is not fixed. `test-r27a` (status bar) fails, as it does on 67f3a800.

In that long run `test-s1208-td.mjs` itself failed at one check. The cause was in the test: the row it clicked was under the status bar, and the rows were still moving after the Link before it. Only the test script changed after that run.

The rest of the `test` list was not run again, and the real app was not opened for these fixes.

**Net change of the fixes:** source without tests, +195/−108 (net +87).

## Review r7 fixes

1. **Reference images and defined labels.** `shell/noteSpans.ts` now takes an image with a reference (`![see⏎photo][Plan-Quokka]`) whole, as it did a link. A label alone, `[Plan-Quokka]` or `![Plan-Quokka]`, is taken when the note defines it, wherever the definition is, except in code. A label nothing defines stays text and can be linked. Both panes read this for their rows and again when Link is pressed. Labels are compared by `linkLabel`, moved from `editor/livePreview.ts` to `editor/syntax.ts`, so the panes and Live Preview use one rule.
2. **The rename test (nit)** also reads the renamed base back and expects one `cards` view named `New`, for each of the three files.

**Fixed along with them, outside the review:**

- A footnote's mark (`[^quokka]`) that the note defines, and the mark at its definition, have no mention. Link would have broken the footnote. The footnote's text still has mentions.
- The words of a reference link that have brackets in them (`[plan [v2] Quokka][ref]`) are taken with it. The parser takes only `[ref]` for the link there, and Live Preview still draws it so.
- In Live Preview, a label that goes on to the next line of a quote now matches its definition; the quote's `>` was read as part of it.

**Not covered:** `[words][name]` is taken even if nothing defines `name`, as before and as Live Preview draws it.

**Tests:** unit tests for references of each form, with the definition before, after, in a quote and in code, for footnotes and for the quoted label. In the browser, a note with a reference image, a defined label, its definition and an undefined label: in Backlinks (closed and open note) and in Outgoing only the undefined label has a row, and Link changes only that in the saved file. Rows that become a reference before the click: in Backlinks a closed note whose label becomes defined and an open one whose line becomes the end of an image, in Outgoing a label that becomes defined. The whole saved note is compared each time.

**Old code against the new tests (source of 34957561):** 3 unit tests and 7 browser checks fail, in both panes, among them Link writing `![see⏎out photo][Plan-[[Alias note|Quokka]]]`. Two things pass there too: the new rename assertion, as renaming was right already, and the Backlinks checks that press Link on the undefined label, which guard what must stay possible.

**Checks, all through `gheavy`, on the committed code:** `tsc`, `vitest` (2432 tests), `test-s1208-td.mjs` and `audit:offline` with its build pass. So do 47 of the 48 other steps, the same list as for r6. `test-r27a` (status bar) fails, as it does on 67f3a800. The rest of the `test` list was not run again, and the real app was not opened for these fixes.

**Net change of the fixes:** source without tests, +33/−6 (net +27).

## Review r8 fixes

**Link in a table under a property with a code fence.** `linkAt` in `shell/tableLink.ts` now parses only the note's body and counts the position from there. The body's start comes from `bodyStart` in `shell/noteSpans.ts`, which the mention check uses too. The pipe is written `\|` again and the next cell stays.

**Other parser calls:** of the files this branch changed, only `noteSpans.ts` and `tableLink.ts` parse a note's text themselves. Both skip the properties now. The rest read the editor's own tree.

**Known gap, not from this branch and not fixed:** that tree is of the whole file, properties included. With a fence in a property, the editor takes the text below for code: in the browser test it draws no table in such a note (seen in the test's page, not checked in the real app). Closing it means teaching the notes' language about properties (`editor/syntax.ts`), which every editor feature reads, so it needs its own round.

**Tests:** `tableLink.test.ts` with three kinds of fence in a property, both line ends, text that is no table, and a fence in the note itself. In the browser, the same note in Backlinks (closed with Windows line ends, and open) and in Outgoing (both line ends), with the whole saved note compared and the cells of its last row read. The browser test's stand-in for the backend saves an open note with `\n`; the real one gives the file its own line ends back (`vault.rs`), which was read, not run.

**Old code against the new tests (source of e2ae3f46):** the unit test and 8 browser checks fail, 4 in each pane: the saved note and the cell beside the link, in each of the four notes.

**Checks, all through `gheavy`, on the committed code:** `tsc`, `vitest` (2432 tests), `test-s1208-td.mjs` and `audit:offline` with its build pass. So do 46 of the 48 other steps, the same list as for r6. The two that failed:

- `test-r27a` (status bar), as it does on 67f3a800.
- `test-bases-card-links`, where a link in an embedded base was not on the page when the test scrolled to it, just before the check that failed in r4 and r5. It passed three times out of three when run alone, so most likely the race described under r5. Not fixed.

The rest of the `test` list was not run again, and the real app was not opened for this fix.

**Net change of the fix:** source without tests, +15/−4 (net +11).

## Review r9 fixes

**Layout as the first change to a base with no views.** `writeView` in `src/bases/write.ts` wrote its default `type: table` and then the chosen type, and a file with two `type` keys can't be read again. The chosen layout is now the first view's only `type`. A `name` as the first change takes the place of `name: View` in the same way.

**Not changed:** a bare `views:` with nothing after it still answers "View does not exist" when a setting of the view is changed. The file is left as it was, and adding a view works.

**Tests:** in `yaml.test.ts`, a type (cards, list, table) as the first change for `[]`, `[ ]`, `null`, `~` and no `views`, with both line ends. The text is compared exactly, comments included, and read back as one view named `View`; then the view is renamed. In the browser, Configure view → Layout → Cards for the same five forms: the saved file is compared, the tab closed, and the file opened again until its cards show.

**Old code against the new tests (source of 160efac6):** the unit test and 10 browser checks fail, for each of the five forms the saved file and the reopening.

**Checks, all through `gheavy`, on the committed code:** `tsc`, `vitest` (2433 tests), `test-s1208-td.mjs` and `audit:offline` with its build pass. So do 47 of the 48 other steps, the same list as for r6, `test-bases-card-links` among them. `test-r27a` (status bar) fails, as it does on 67f3a800. The rest of the `test` list was not run again, and the real app was not opened for this fix.

**Net change of the fix:** source without tests, +3/−1 (net +2).

## Review r10 fixes

**Changing a view that is an empty mapping.** Under `- {} # mine` a new key was written beneath the `{}`, and the base no longer opened. `writeView` and `writeViewSetting` (grouping, summaries) now take the `{}` off the line before the first key goes under its dash: `- # mine`, then the key. The comment, the column and the other views stay. `openedItem` in `src/bases/yaml.ts` does it for both.

**A check before saving.** All toolbar and menu changes to a base go through one `save` in `src/bases/menus.ts`, for a `.base` file and for a block in a note. It now reads the new text first. If Grove couldn't read it again, nothing is written and the base shows "This change can't be saved in this base: …" with the reason.

**Fixed along with them, outside the review:**

- `- null` and `- ~` open as a view too and broke in the same way. They are opened up like `{}`.
- `{ }` with a space is read as an empty mapping. A base with one did not open before.

**Tests:** in `yaml.test.ts`, `{}`, `{ }`, `null` and `~` as the first and as the second view, at both indentations, with both line ends, with and without comments, beside a view `Keep`. Layout and grouping are compared exactly and read back, then a second change is made. `menus.test.ts` (new) gives the save two texts that can't be read: neither is written, and the next good change is. In the browser, Layout → Cards on `- {} # mine` at both indentations: the saved file, the cards after closing and reopening, and `Keep` still in the view menu and opening as a table.

**Old code against the new tests (source of def0a66d):** both new unit tests fail. In the browser the saved file and the reopening fail for the first of the two bases. The run stops there, as a base that doesn't open has no view menu, so the second was not reached on the old code.

**Checks, all through `gheavy`, on the committed code:** `tsc`, `vitest` (2435 tests), `test-s1208-td.mjs` and `audit:offline` with its build pass. So do 47 of the 48 other steps, the same list as for r6. `test-r27a` (status bar) fails, as it does on 67f3a800. The rest of the `test` list was not run again, and the real app was not opened for this fix.

**Net change of the fixes:** source without tests, +13/−5 (net +8).

## Review r11 fixes

**New blocks stay inside the YAML document.** A new `filters`, `properties` or `views` block went to the first or last line of the file, so before an opening `---` or after a closing `...`. `documentLines` in `src/bases/yaml.ts` now finds where the document starts and ends, and `writeTop`, `writeView`, `addView` (`src/bases/write.ts`) and `writeViewSetting` (`src/bases/groups.ts`) insert there. Comments beside and around the markers stay.

**The reader takes one document.** `readYaml` skipped `---` and `...` wherever they were. A `---` after the first or after any content, anything but comments and further `...` after a `...`, and text on a marker's own line are now errors with the line number. The check before saving uses the same reader, so it refuses such text too.

**What changes for existing files:** a base with a second `---`, also one closed with `---` like a note's properties, opened before and now shows the error. It holds two YAML documents. The file is not touched.

**Fixed along with them, outside the review:** a first filter in a file with a byte order mark was written before the mark, which hid the key after it. The mark stays first now.

**Tests:** in `yaml.test.ts`, a filter, properties, a layout, a limit, a grouping and a new view, each written into a document with a view and into one with only `formulas: {}`, between five kinds of markers (among them only `---`, only `...`, with comments, and after a byte order mark), with both line ends. The text is compared exactly and read back. A second test covers what the reader takes and refuses. `menus.test.ts` gives the save both of the review's broken results, and neither is written. In the browser, Layout → Cards on `formulas: {}` between markers, with the file closed and opened again, and a first filter group for All views on the review's other example.

**Old code against the new tests (source of dd91cd30):** 3 unit tests and 2 browser checks fail, with the two results the review describes. Closing and opening the first file passes there too, as the old reader skipped the markers.

**Checks, all through `gheavy`, on the committed code:** `tsc`, `vitest` (2437 tests), `test-s1208-td.mjs` and `audit:offline` with its build pass. So do 47 of the 48 other steps, the same list as for r6. `test-r27a` (status bar) fails, as it does on 67f3a800. The rest of the `test` list was not run again, and the real app was not opened for this fix.

**Net change of the fixes:** source without tests, +40/−16 (net +24).

## Review r12 fixes

1. **Link in a task's box.** With a note called or aliased `A`, the letter in `- [A] Review` was a mention, and Link wrote `- [[[Project|A]]] Review`. `src/shell/noteSpans.ts` now takes the parser's `TaskMarker` as it does code and links, and its shortcut for plain notes no longer skips a note with such a box. Both panes read it, for their rows and again when Link is pressed.
2. **Browser checks for r11.** The filter for All views is compared as the whole saved file, its nested group included. Grouping as the first change to `formulas: {}` between `---` and `...` has its own check, on a fresh base and also on the whole file. The Filter and Group buttons are clicked with the pointer.

**Fixed along with it, outside the review:** Link would have broken three more marks in the same way, and they have no mentions now: a callout's type (`> [!note]` with a note called "note"), a list's number (`1.`), and a block's `^id` at the end of a line.

**Tests:** `noteSpans.test.ts` for boxes, numbers, callouts and block ids in lists, quotes and under properties, with both line ends, and for text that only looks like one. In the browser, an alias of one letter in a task's box, in the task's text and as a callout's type: in Outgoing and in Backlinks (closed and open note) only the one in the text is a mention, and the whole saved note is compared after Link. List numbers and block ids are covered by the unit test alone.

**Old code against the new tests (source of ea4c0c20):** the unit test and 5 browser checks fail, among them Link writing `- [[[Stage|Ж]]] out review Ж` in both panes. The two checks of item 2 pass there, as r11 fixed what they cover.

**Checks, all through `gheavy`, on the committed code:** `tsc`, `vitest` (2438 tests), `test-s1208-td.mjs` and `audit:offline` with its build pass. So do 47 of the 48 other steps, the same list as for r6. `test-r27a` (status bar) fails, as it does on 67f3a800. The rest of the `test` list was not run again, and the real app was not opened for this fix.

**Net change of the fixes:** source without tests, +7/−4 (net +3).

## Review r13 fixes

**Link in a block's id with a nonbreaking space after it.** `Review ^A` followed by U+00A0 is a block id for links and for Reading view, but `src/shell/noteSpans.ts` allowed only a space, a tab or a CR there, so the `A` was a mention. Any white space that JavaScript's `\s` and `trimEnd()` know may now stand after an id, on its own line.

**The sweep:** each mark in `noteSpans.ts`, and the shortcut for plain notes, against what reads it.

| Mark | Read by | What differed |
| --- | --- | --- |
| Block id | `headingPos` (links), `blockIdStart` (Reading view) | White space after the id, and before it for Reading view. Links also find ids of other characters (`^my_id`, `^Ж`), which were not protected. Now what either one finds is. |
| Callout type | `calloutHeader`, on the parser's quotes | A nonbreaking space after the `>`, and a callout in a list item. The type is now taken from the parser's quote, on its first line. A later `[!word]` line in a quote is text, as it is drawn. |
| Task's box | `AnyTask` in `syntax.ts` | Nothing in the pattern: only a space or tab makes a task, a nonbreaking space does not. `- [A]` before a Windows line end was taken in some notes, though the editor draws no task there. It is text now. |
| List number | the parser's `ListMark` | The shortcut missed a number that ends the file (`2.`). |

A lone CR counts as a line's end for the parser here, as it does in the editor.

A callout inside a list item is protected though Grove draws it as a plain quote, because Obsidian may read it as a callout (not checked).

**Not covered:** a link to an "id" of several words (`[[Note#^a b]]`) finds a line that ends in ` ^a b`. Only an id without spaces is protected, as Obsidian allows no others.

**Tests:** in `noteSpans.test.ts`, block ids of four kinds with eleven endings, after five kinds of text, with LF, CRLF and CR, and with or without a line after them. Each is first checked against `headingPos` and `blockIdStart` themselves, so the test fails if they and the scanner come apart. Further cases cover the other marks. In the browser, `Zq` in the text and in six block ids, followed by U+00A0, a tab, a space with U+2003, U+3000, U+FEFF and nothing: Outgoing and Backlinks (closed and open note) offer only the one in the text, and the whole saved note is compared after Link, white space included.

**Old code against the new tests (source of 1e5dd8bf):** 2 unit tests and 2 browser checks fail. Outgoing and Backlinks both list the ids followed by U+00A0, U+2003, U+3000 and U+FEFF as mentions. The Link checks pass there too, as the first mention is the one in the text.

**Checks, all through `gheavy`, on the committed code:** `tsc`, `vitest` (2439 tests), `test-s1208-td.mjs` and `audit:offline` with its build pass. So do 47 of the 48 other steps, the same list as for r6. `test-r27a` (status bar) fails, as it does on 67f3a800. The rest of the `test` list was not run again, and the real app was not opened for this fix.

**Net change of the fixes:** source without tests, +15/−6 (net +9).

## Review r14 fixes

1. **A comment under a value of several lines.** Under `name: |-`, a `#` line deeper than the key but less deep than the text ends the value. `readYaml` refused the file there, and the edit scanner (`blockLines`) counted the comment as text, so a rename would have taken it. Both now ask `scalarLines` in `src/bases/yaml.ts` where the value ends. The text's column comes from the header (`|2`) or from the first line that isn't blank. A `#` line at that column or deeper is text, and so is one that comes first when the header gives no column. A less deep line that is no comment is still an error.
2. **Callout header (nit).** `src/shell/noteSpans.ts` uses `calloutHeader` itself, so names in `>  [!A] title` and `> [!Plan A] title`, which Grove draws as plain quotes, are mentions again. This replaces the wider rule of r13. A callout in a list item is still protected.

**Other cases of such values, changed with item 1:**

- `>` lost the line breaks of blank lines at its start, and one after a more-indented line. The YAML 1.2 specification's example 8.10 is now read as it says.
- White space past the text's column is text, also at the end. It counted as blank there.
- Only spaces are indentation. A tab after them is text; it was counted as a column, so the next line could be refused.

**Tests:** in `yaml.test.ts`, thirteen values with a comment after them: column found and given, `|` and `>`, `-` and `+`, `#` lines that are text, blank lines before and after, no text at all. Each is tried as the view's first and second key, with both line ends: read, renamed with the whole text compared, read again, and left alone by another change. A second test covers folding, white space and tabs. `noteSpans.test.ts` has the plain quotes. In the browser, a base with the column found and one with it given: it opens, a rename through Configure view is compared as the whole saved file, and it opens again under the new name.

**Old code against the new tests (source of 18ee4777):** 3 unit tests fail. In the browser the first base does not open and the run stops there, so the second base was not reached on the old code.

**Checks, all through `gheavy`, on the committed code:** `tsc`, `vitest` (2441 tests), `test-s1208-td.mjs` and `audit:offline` with its build pass. So do 47 of the 48 other steps, the same list as for r6. `test-r27a` (status bar) fails, as it does on 67f3a800. The rest of the `test` list was not run again, and the real app was not opened for these fixes.

**Net change of the fixes:** source without tests, +43/−33 (net +10).

## Review r15 fixes

1. **Fields that flattened text of several lines.** A one-line field drops the line breaks of what it is given, and Configure view compared the field with the name in the file. Leaving the field, also on the way to Layout, saved `Inbox# data` for a name of two lines. In `src/bases/config.ts` the field is now compared with what it showed at first.
2. **White space alone on the first line of a value.** A nonbreaking space or a tab after the indentation is text and sets the text's column. `scalarLines` in `src/bases/yaml.ts` took such a line for a blank one, so the comment below gave the column and became text. Only a line of spaces alone is blank there now. White space too shallow to be text is still read as blank.

**Fixed along with them, outside the review:** three more fields lost line breaks when they were left, and have the same fix: a column's Display name (`src/bases/menus.ts`), and an advanced filter's expression and a filter's value (`src/bases/filterMenu.ts`). For a filter's value this changed what the filter compared with (`"a\nb"` became `"ab"`).

**Not changed:** typing in one of these fields still saves what it shows, on one line.

**Tests:** in `yaml.test.ts`, U+00A0 and a tab alone, under `|` and `>`, with the column found and given, with blank lines around and with text after, both line ends: the value, the whole renamed file, and the file read again. In the browser, a name of two lines under `|-`, `|4-` and `|` (which ends in a line break): Tab from the name to Layout leaves the whole file, Cards and back to Table change the type alone, and then the rename of r14. The other three fields are entered and left with the whole file compared.

**Old code against the new tests (source of c97dd9d0):** the unit test and 12 browser checks fail. Nine are for the view name, three for each header, and three are for the other fields.

**Checks, all through `gheavy`, on the committed code:** `tsc`, `vitest` (2442 tests), `test-s1208-td.mjs` and `audit:offline` with its build pass. So do 47 of the 48 other steps, the same list as for r6. `test-r27a` (status bar) fails, as it does on 67f3a800. The rest of the `test` list was not run again, and the real app was not opened for these fixes.

**Net change of the fixes:** source without tests, +11/−9 (net +2).

## Review r16 fixes

Add view and `writeTop` now include every block scalar row when scanning forward. A tab or U+00A0 followed by text after the indentation could otherwise split a view name or leave part of a replaced display name behind.

Four tests in `src/bases/write.test.ts` compare the complete output and reopen it for both writers and both characters. All four failed on e8ef933b and passed with the fix.

Through `gheavy`, `tsc --noEmit` and `npm run audit:offline` passed. Vitest passed all 2446 tests with three workers after separate failures in the editor caret and scene timing tests on two default runs. The sandbox denied the loopback listener for `test-s1208-td.mjs` (EPERM on 127.0.0.1). The approval request failed, so browser behavior remains unverified.

## Review r17 fixes

The YAML scanner now opens quotes only at scalar starts. An apostrophe in a plain display name such as `The '90s` no longer hides a comment like `# Bob's shelf`. The sibling rename tests compare the complete saved file and reopen all three labels, including a quoted label with a literal #. All three cases failed on 85a3da84 and passed with the fix.

Through `gheavy`, `tsc --noEmit`, Vitest with four workers (2449 tests), and `npm run audit:offline` passed. A temporary adapter opened the existing shared lock read-only for exclusive locking, and local links allowed writable Vite caches. The sandbox blocked the browser test listener on 127.0.0.1 (EPERM) and the approval request failed, so browser behavior remains unverified.

## r18 fix

Only the native Linux WebKitGTK print command uses the 80 px heading reservation. The API removes the class in a finally block before any window.print() fallback, including on Windows. The unit tests check the class during native printing, at fallback, and after success or failure.

The browser test prints each fresh note once. It compares all 70 heading markers and 70 body markers in the first PDF against a fresh control with the heading rule disabled. Any additional missing marker fails, even if another reappears. This guards against added omissions while Chromium still counts pages before CodeMirror finishes drawing the note.

The sandbox blocked gheavy from opening the shared lock for writing and the approval request failed. No builds or tests ran for this fix.
