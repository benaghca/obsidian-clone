# S1208 BV notes: [[links]] in Bases cards, list and Kanban

Builder: Claude Sonnet 5.5. Branch `rebuild/s1208-bv` from local main `1a9b644`. Every build and test ran through `gheavy`, one at a time. Round FW's files (`bases/cells.ts`, `editor/embeds.ts`, `links/internal.ts`, `shell/hoverPreview.ts`, `workspace.ts`) and `styles/bases.css` are untouched.

## Gap confirmed before the change
`scripts/test-bases-card-links.mjs` on the unchanged code (log in `/tmp/grove-s1208-bv-scratch/gap-before.txt`), property `owner: "[[Ivo Brandt]]"`, `team: ["[[Ada Park]]", plain]`, and `owner: "Lead [[Ivo Brandt|Ivo]] with [[Ada Park]]"`:

| View | Before |
|---|---|
| Cards | `owner` shows `[[Ivo Brandt]]`, no link; `team` shows `[[Ada Park]]plain` (a raw pill); the mixed text shows raw `[[...]]` |
| List | same three: `[[Ivo Brandt]]`, `[[Ada Park]], plain`, `Lead [[Ivo Brandt\|Ivo]] with [[Ada Park]]`, no links |
| Kanban | same as Cards |

So a list property's `[[links]]` were raw in these three views too (the FW note said they already were pills; that is the table).

## After
| View | After |
|---|---|
| Cards | `Ivo Brandt` is a link (`a.internal-link`, `data-preview-path="Crew/Ivo Brandt.md"`); the alias shows as the link text; text around links stays; a missing note's link is faded (`is-unresolved`); a list item `[[Ada Park]]` is a link inside its pill beside the plain `plain` pill |
| List | same, inline after the note name, in the `bases-list-prop` span |
| Kanban | same as Cards, inside the card |

Behaviour (the same in all three):
- Click on the link opens the linked note, looked up from the row's note (`ws.resolve(name, rowPath)`) at the click and opened by the path found (see review round 1 below). Ctrl/Cmd, Ctrl+Alt and middle click choose a tab or the right pane (`whereFromEvent`). A click anywhere else on the card or row still opens the row's own note.
- Links are anchors, so Tab reaches them and Enter follows them. The card/Kanban Enter handlers now ignore a keypress whose target is a link (otherwise Enter on a focused link would open the row's note instead).
- Kanban keeps one tab stop: its links are out of the tab order unless their card is the focused one (`roving()` sets them), so Tab from the focused card goes into its links. Cards already make every card a tab stop, and links follow in order.
- Ctrl+hover shows the usual page preview (the link carries `data-preview-path`, which `hoverPreview.ts` already handles, no change there; see review round 1 for why not `data-href`). A plain hover shows the link pointer and no preview, as in the editor.
- Row heights do not change (List 28px, fixed Kanban/Cards heights; the test compares rows with and without links).
- Files unchanged: the `.base` and the notes' YAML are read back byte for byte after all the clicks.

## What changed
- New `src/bases/linkText.ts` (32 lines): `linkNodes(ws, group, from, text, tabIndex)` turns text into strings and link anchors.
- `cards.ts`: text values and list-pill items use it; Enter/Space on the card ignores a link target.
- `list.ts`: the property span's text uses it.
- `kanban.ts`: text values and pill items use it (links tabindex -1, roving sets 0 on the focused card), the Enter case ignores a link target.
- `bases-cards.css`, `bases-list.css`, `bases-kanban.css`: 3 lines each for link colour, pointer and the faded unresolved style (not `bases.css`).
- `package.json`: `test-bases-card-links.mjs` added to `posttest` after `test-bases-list.mjs`.

## Tests
- `scripts/test-bases-card-links.mjs` (new, 47 checks, all real input: pointer hover, Ctrl+hover, clicks, Tab and Enter): for each of the three views, links drawn (resolved, unresolved, plain, alias, text around, list item), no row height change, pointer cursor on hover, no preview without Ctrl, page preview with Ctrl, preview closes on leave, click opens the linked note and not the row, click on a missing link creates the note and the link then resolves, a click elsewhere opens the row's note, Tab reaches the link and Enter opens the linked note and not the row's; `.base` and notes untouched. Fails on the old code (the first link assertion; before-state above).
- Browser views are read-only, so no typing check applies (FW covers the table cell's edit).
- `npx tsc --noEmit` clean; `vitest run src/bases` 501 pass; `npm run audit:offline` passes on commit 4300e91.
- Full chain (`test` + `posttest`, 107 commands, each run on its own through the gate; `npm test` stops at the first failure and `test-r27a` fails on main): 100 passed on the first pass. Failures, each rerun alone: `test-bases-edge`, `test-nested-hover`, `test-r27k` passed alone (timing under load). `test-r27a`, `test-r27g` fail the same on main (known), and `test-canvas-notes` ("Failed to resolve module specifier @codemirror/state", a bare import in the test page) and `test-math` ("KaTeX fonts are loaded from the app itself") fail identically with main's `src/` swapped in, so they are not from this round.

## Net line change
Production: `linkText.ts` +32, `cards.ts` +4/-2, `kanban.ts` +5/-4, `list.ts` +2/-1, three CSS files +9: about +52/-7. Tests: `test-bases-card-links.mjs` +145. `package.json` one script line.

## Known gaps
- `linkNodes` repeats the link regex and the label/href rules of round FW's table-cell helper (`cells.ts`), because that file was off limits. When FW is merged the table cell can use `linkNodes` (it draws its own edit/read split, so only the parsing and the anchor would move).
- `package.json`: FW also adds scripts to the single-line `test`/`posttest` entries, so merging both will conflict on those lines (keep both script names).
- Markdown links `[text](Note.md)` in a text property are not drawn as links (as in FW's table).
- Only `[[...]]` in the value is parsed; a link inside a formula's string result is drawn too (same text path), a link in a number or date is not applicable.
- Links with a `#heading` open through `ws.open(path, { heading })` after `ws.resolve` has found the note from the row's note (see review round 1); `links/internal.ts` is not touched. No relative-link change was needed.
- The real Tauri app was not run (no private sway session); everything is headless Chromium against Vite and the mock vault.

## Review round 1 (FAIL) fixes

Branch tip for the fixes: `88eabb3` (the notes commit after it changes only this file). Every build and test ran through `gheavy`, one at a time.

### Blocker: a link could open a different note from the one it showed
Cause: the link was resolved from the row's note when drawn, but a click went to `ws.openLink`, which resolves again from the active pane's note and decodes percent escapes.
- Embedded Base in `Projects/Dashboard.md`, row `Ctx/Epsilon.md` with `[[./Contact]]`: drawn unresolved (no `Ctx/Contact.md`), but a click or Enter opened `Projects/Contact.md`.
- `[[Ctx/A%2520B]]` resolves to the file literally named `Ctx/A%20B.md`; activation then decoded it again and could open `Ctx/A B.md`.

Fix (`src/bases/linkText.ts`, no edit to the files FW is changing): `follow()` looks the note up from the row's note at the click and calls `ws.open(path, { where, heading, group })` with the path it found, so nothing is resolved twice. A link to no note is created beside the row's note when it is relative (`./`, `../`), and where `openLink` would put it otherwise (a bare name goes to the new-note folder; `%20` is read as a space). `[[#Heading]]` now means the row's own note, not the active pane's.

Also: a link to a note carries its path in `data-preview-path` (with `%` and `#` escaped so the preview's resolver reads the same file back); a link to no note has none, so the preview cannot show another note in its place.

### Found while testing: `data-href` loses the click inside an embedded Base
My first fix still failed one click case: in a Base embedded in a note, the editor's widget treats mouse events whose target is inside `[data-href]` as its own (`isLinkEvent`, `render.ts`), moves the caret into the ```base block and redraws it as source, so the link was gone before the mouse-up and the click did nothing (log: `mousedown A.internal-link`, then `mouseup DIV.cm-line cm-codeblock`). Enter worked because it has no mouse. The links now use `data-preview-path` (the sidebar's preview attribute, which `hoverPreview.ts` already supports) instead of `data-href`, so the widget ignores the event and the click follows the link. Ctrl+hover preview still works (tested, including the percent file).
Round FW's table cell links use `data-href` and so very likely have the same problem in a table embedded in a note, and hover preview resolves `data-href` from the active note, not the row. Not touched (cells.ts is FW's); the change there would be `data-href` to `data-preview-path` with the same escaping.

### Should-fix: List made one link across two items
`list.ts` parsed the joined string, so items `"[[North"` and `"South]]"` became `[[North, South]]`, a link that could create a note. `propertyNodes()` now draws each item of a list on its own and puts the `, ` between them (cards and Kanban already drew one pill per item).

### Should-fix: Kanban tab order
The old test focused a card directly, which turns on its links through the focus-in handler. New checks use only keys: before any focus, links are tab stops only on the one card that is (links follow their card); Tab from the toolbar reaches a card before any link, walks that card and its 2 links and leaves the board without stopping on other cards' links; Shift+Tab comes back to a card; after ArrowRight, ArrowDown and ArrowLeft only the newly focused card (and its links) is a tab stop.

### Tests (all in `scripts/test-bases-card-links.mjs`)
- New fixtures: `Projects/Dashboard.md` with one embedded Cards, List and Kanban base each over `Ctx/Epsilon.md`; `Projects/Contact.md` (decoy), `Ctx/A%20B.md` (the literal file) and `Ctx/A B.md` (decoy), and the `[[North` / `South]]` list.
- Per embedded view: `[[./Contact]]` drawn unresolved, the percent link resolved to `Ctx/A%2520B.md` (preview path); the split items make no link; Ctrl+hover on the percent link previews the literal file (not the decoy); Enter on `[[./Contact]]` creates and opens `Ctx/Contact.md` and leaves `Projects/Contact.md` untouched; a click on the percent link opens `Ctx/A%20B.md`, not `Ctx/A B.md`.
- Fails on the previous code: the activation checks (Enter on `[[./Contact]]` did not reach `Ctx/Contact.md`: it opened nothing there, run on the old `src/`), and by construction the per-item List check (old code made the cross-item link) and the embedded click (the `data-href` case above). The tab-order checks cover behaviour the old code already had right, which the old test could not show.
- `tsc` clean; `vitest run src/bases` 501 pass; `audit:offline` passes on `88eabb3`.
- Full chain run command by command through the gate on `88eabb3`: 102 pass. Failures: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` (the same as on main, checked earlier with main's `src/` swapped in); `test-drawing-editor` failed once under load, passed on rerun alone, and passes with main's `src/`.

### Net line change for the fixes
`linkText.ts` 32 to 74 lines (+49/-7: `follow()`, the escaping and the preview path), `list.ts` +8/-1, the test script +98/-7 (git diff vs 00ca9d8).

### Still open
- The FW table-cell link follows the same two problems (resolves again from the active pane, `data-href` loses the click in an embedded table). The change needed in `cells.ts`: use the resolved path with `ws.open` and `data-preview-path`, as `linkText.ts` now does; or let the table cell use `linkNodes`.

## Review round 2 (FAIL) fixes

Branch tip for the fixes: `dfd2d9b` (the notes commit after it changes only this file). Every build and test ran through `gheavy`, one at a time.

### Blocker: a missing percent-encoded link was created under the wrong name
`follow()` looked a link up with the vault resolver, which decodes percent escapes once, but created the missing note after replacing only `%20`. `[[./A%2520B]]` with no such file made `Ctx/A%2520B.md`, while every later lookup wanted `Ctx/A%20B.md`, so the link stayed unresolved and the next activation tried to create the file again. Fix (`linkText.ts`, `links/internal.ts` untouched): `decoded()` applies the resolver's rule (`markdownURL`, then `decodeURIComponent` when there is a `%xx`) to the name before it is made into a file name, so lookup and creation agree. `[[A%20B]]` still creates `A B.md`.

Test (every view, embedded Base in `Projects/Dashboard.md`, row `Ctx/Epsilon.md`): Enter on `[[./Z%2520Q]]` creates `Ctx/Z%20Q.md` (and not `Ctx/Z%2520Q.md`), then the link resolves to it (preview path `Ctx/Z%2520Q.md`, no longer faded), a click on it opens it without creating again; a real click on `[[./Y%2520W]]` creates `Ctx/Y%20W.md` and the link resolves afterwards. Run on the previous `src/`: `Enter on [[./Z%2520Q]] creates Ctx/Z%20Q.md (got Ctx/Z%2520Q.md)`.

### Should-fix: nested lists could still make a link across items
`displayValue` joined a nested list before the links were parsed (List), and Cards/Kanban turned each item into a string (`String(["[[North","South]]"])` is `[[North,South]]`). Now `leaves()` (new, `linkText.ts`) flattens a list at every nesting level into its non-empty items, one pill per item in Cards and Kanban, and List walks the nesting with `, ` between items. The test uses a formula, `list(list("[[North", "South]]"), "x")` (the Bases expression language has no list literal, and front matter cannot nest lists), shown as a column in the embedded Cards, List and Kanban views: no link, the raw text stays. Run on the previous `src/`: `Cards embedded: nested list {"text":"North,Southx","links":[["North,South",null,true]]}`. A nested list's items in Cards and Kanban are now separate pills (before they were one pill joined with commas).

### Nit
The two stale mentions of `data-href` and `ws.openLink` in "After" and "Known gaps" now say `data-preview-path` and `ws.open`.

### Checks on `dfd2d9b`
- `tsc --noEmit` clean; `vitest run src/bases` 501 pass; `npm run audit:offline` passes.
- Full chain run command by command through the gate: 103 pass; the only failures are `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math`, the same four that fail on main (checked earlier with main's `src/` swapped in).
- Diff since the last review (`50a09f3`): `linkText.ts` +22/-2, `list.ts` +8/-3, `cards.ts` +2/-5, `kanban.ts` +2/-2, test +34/-4.

## Review round 3 (FAIL) fixes

Branch tip for the fixes: `0b02b65` (the notes commit after it changes only this file). Every build and test ran through `gheavy`, one at a time.

### Blocker: a row-relative target with dot segments could resolve but not be created
The resolver joins any path with a `/` onto the row's folder and normalises it, so `[[Sub%2F..%2FContact]]` (decoded `Sub/../Contact`) finds `Ctx/Contact.md` when it exists. Creation only normalised a path that began with `./` or `../`, so for a missing note it sent `Sub/../Contact.md` to the vault, which refuses dot segments (`normalize_rel`, `src-tauri/src/fsutil.rs`). The click handler dropped the rejected promise, so nothing happened and nothing was said.

Fix, in a new `src/bases/linkPath.ts` (`links/internal.ts` untouched, the decoding and joining moved here from `linkText.ts`):
- `newNotePath(name, from, newNoteFolder)`: any `.`/`..` part joins the target onto the row note's folder and normalises it (the same place the resolver looks), so the link finds the note afterwards; a bare name goes to the new-note folder; other paths stay as written; null when there is no valid path (out of the vault, a nameless `Folder/`).
- `validNewPath(path)`: the backend's rules from `normalize_rel`, checked before any create call: no leading slash, backslash, NUL or colon; no empty, `.` or `..` part; no `.grove`, `.obsidian`, `.git`, `.trash`, `.cinder` folder, no `.grove-tmp`.
- `follow()` (`linkText.ts`): a target with no valid path makes no note and shows `Can't make a note for “…”`; a create the vault refuses is caught and shows `Couldn't create “…”` (the existing `baseNotice`); neither opens anything.
- The mock backend's `create_note` now applies the same `badPath` rules as the native one (it already did for `write_file_bytes`), so the browser test sees what the real vault would do.

### Should-fix: List showed values over its display limits
`propertyText` turned a display failure into `#ERROR!`, but `propertyNodes` then walked the original array again, leaf by leaf with a fresh limit each, so two 60,000-character items (over the 100,000-character joined limit) both showed while `data-value` said `#ERROR!`. `propertyText` now returns `{ text, failed }` and a failed value is shown as the error text with no second walk.

### Tests (fail on `5bcba88`'s `src/`)
- `src/bases/linkPath.test.ts` (new, 4 tests): a literal port of the native rule (`nativeAccepts`) as the oracle. Every made path is accepted by it and is the note the resolver finds for the same link from the same row (`resolveLink`), for `./Contact`, `Sub%2F..%2FContact`, `Sub/../Contact`, `../Crew/Ada`, `./A%2520B`, `./Deep/./Note`, bare names, and so on; dot segments join onto the row's folder; plain targets; and no path for `../../Out`, `a:b`, `a\b`, `.obsidian/app`, `./.git/x`, `Folder/`, `a//b`, `.md` and an empty name.
- `scripts/test-bases-card-links.mjs`, in every embedded view: a real Enter on `[[Sub%2F..%2FQuux]]` creates `Ctx/Quux.md` (no path with `..` exists), and the link resolves afterwards; a real click on `[[../../../Nope]]` and on `[[.obsidian/Nope]]` makes no note, opens nothing and shows the notice; with `api.createNote` made to reject, a click on `[[./Gone]]` shows the "Couldn't create" notice and opens nothing. In the List view, a note with two 60,000-character items shows `#ERROR!` with `data-value` `#ERROR!`.
- On `5bcba88`'s `src/`: `Enter on [[Sub%2F..%2FQuux]] creates Ctx/Quux.md (got Sub/../Quux.md)` (its mock accepted the raw path; the native vault refuses it), and, with that block skipped, `big {"text":"xxxx…` for the List value.

### Checks on `0b02b65`
- `tsc --noEmit` clean; `vitest run src/bases` passes; `npm run audit:offline` passes.
- Full chain command by command: 102 pass. Failures: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` (the same four that fail on main), and `src/shell/unlinked.test.ts` "is quick on a long note" (303 ms against a 300 ms limit under load; passes alone).
- Diff since `5bcba88` (`git diff --numstat`): `linkPath.ts` +56 (new), `linkText.ts` +10/-37 (code moved to `linkPath.ts`), `list.ts` +8/-7, `mock/backend.ts` +2, `linkPath.test.ts` +54 (new), the browser test +42/-3.

## Review round 4 (FAIL) fixes

Branch tip for the fixes: `07faf6f` (the notes commit after it changes only this file). Every build and test ran through `gheavy`, one at a time.

### Blocker: invalid absolute and directory-only targets still made notes
`newNotePath` checked the finished name after the dot-segment join had already dropped empty and `.` parts. So a missing `[[%2F./Contact]]` (decoded `/./Contact`) made and opened `Ctx/Contact.md`, while `[[/Contact]]` was refused, and `[[./Folder/]]` made `Ctx/Folder.md` although `[[Folder/]]` was refused. Fix (`linkPath.ts`): before anything is joined, a decoded target with an empty part (a leading, doubled or trailing slash) or a last part of `.` or `..` is null. Unit cases in `linkPath.test.ts`: `%2F./Contact`, `/./Contact`, `/Contact`, `./Folder/`, `./Folder/.`, `Sub/..`, `./a//b`, `../Folder/`, all null. On the previous `linkPath.ts` the test fails (`expected 'Ctx/Contact.md' to be null`).

### Should-fix: opening could fail silently
`follow()` guarded only the create. Now `ws.open` is in a `try`, and when it returns without a tab showing the note (`open` returns quietly when the note can't be loaded, for example removed after the lookup) a notice `Couldn't open “path”.` shows. Test, in every embedded view: with `ws.editors.load` returning nothing for a found note, a real click shows the notice and the pane stays on the dashboard; with `ws.open` throwing, the same notice. On the previous `linkText.ts` the first check fails (`a notice when the found note cannot be loaded`).

### Should-fix for integration: `package.json` conflict with local main 0163ba8
Not changed on the branch, as asked. At integration, the conflict is on the single-line `posttest` (and `test`) entries: keep every script main added, and keep BV's `node scripts/test-bases-card-links.mjs`, which sits right after `node scripts/test-bases-list.mjs` in `posttest`. BV adds no other script line, and `src/bases/linkPath.test.ts` is picked up by `vitest run` without registration.

### Checks on `07faf6f`
- `tsc --noEmit` clean; `vitest run src/bases` 505 pass; `npm run audit:offline` passes.
- Full chain command by command: 98 passed on the first pass under heavy load; the nine failures were `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` (the same four that fail on main) and `test-geometry`, `test-canvas-cards`, `test-drawing-editor`, `test-bases-group-order`, `test-bases-kanban`, which all passed when rerun alone.
- Diff since `9648ef3` (`git diff --numstat`): `linkPath.ts` +5/-1, `linkText.ts` +7/-1, `linkPath.test.ts` +9, the browser test +17/-2.

## Review round 5 (FAIL) fixes

Branch tip for the fixes: `d761808` (the notes commit after it changes only this file). Every build and test ran through `gheavy`, one at a time.

### Blocker: `[[..md]]` made `Ctx.md`
The empty-part and dot-stem check ran before the `.md` was taken off. `..md` passed it, became the stem `.`, and the dot-segment join turned that into the row's folder, so a missing `[[..md]]` made and opened `Ctx.md`. The resolver never maps that spelling to `Ctx.md` (it looks for the file `..md` or a note named `.`), so every activation made the wrong note again. Fix (`linkPath.ts`): the check now runs after the `.md` is stripped, so a stem of `.` or `..` is refused with the "Can't make a note" notice. A literal file named `..md` is not made (the same refusal as a stem of `.` from a path). Unit cases: `..md`, `...md`, `./..md`, `Sub/..md`, `%2E%2Emd` are all null; on the previous `linkPath.ts` the test fails (`expected 'Ctx.md' to be null`).

### Should-fix: a background tab hid a failed open
The check was "does any tab in this pane show the note". A background tab with the note made a failed open look like a success. Now the outcome of this navigation is judged by the tab that was active: if after `ws.open` the active tab does not show the note, and it is the same tab still showing what it showed before, the open failed and a notice shows. If the tab's content changed to something else, a later navigation replaced this one on purpose and there is no notice. The browser test now opens `Ctx/Vanish.md` in a background tab first, then makes the load fail: the notice must show (every embedded view); the throwing-open case is unchanged. On the previous `linkText.ts` it fails (`a notice when the found note cannot be loaded`).

### For integration (package.json)
Unchanged since round 4: keep main's script additions and BV's `node scripts/test-bases-card-links.mjs` after `node scripts/test-bases-list.mjs` in `posttest`.

### Checks on `d761808`
- `tsc --noEmit` clean; `vitest run src/bases` 505 pass; `npm run audit:offline` passes.
- Full chain command by command, under heavy shared load: 95 passed on the first pass. Failures: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` (the same four that fail on main) and eight timing-sensitive scripts, which passed when rerun alone: `vitest run`, `test-canvas-lazy`, `test-canvas-cards`, `test-bases-embed`, `test-bases-kanban-edge-scale`, `test-bases-edge`; `test-friction` and `test-geometry` failed again once in the rerun batch (frame budget 21.5 ms; friction budgets) and then passed alone both with this branch and with main's `src/`.
- Diff since `31fddf0` (`git diff --numstat`): `linkPath.ts` +4/-3, `linkText.ts` +8/-3, `linkPath.test.ts` +6, the browser test +4.
