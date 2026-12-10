# S1208 RZ notes: the `[[` link menu inside a table cell

Builder: Claude. Branch `rebuild/s1208-rz` from local main `c6fd9f4`. Every build and test ran through `gheavy`, one at a time. RW's third real-app day, finding 10: in the Monthly Review's table, typing `[[` in a cell closes the brackets (`[[]]`) but opens no link menu.

## Why it did not open
Not on purpose. A table cell is edited in a nested CodeMirror editor (`tables.ts`). It had no `autocompletion` extension and no `editorHost` facet, so the note's `[[` sources (`wikilinkComplete.ts`) did not exist there. (In headless Chromium the *note's* completion does notice the forwarded keystroke and builds a menu, but it has no focus and stays parked at `top: -10000px`; in the real app (WebKitGTK) no menu was built at all.)

## What Obsidian does (public sources)
- Help, Advanced formatting syntax (https://help.obsidian.md/syntax, source `Advanced formatting syntax.md` in obsidianmd/obsidian-help): links belong in table cells (the "Internal links" row of its own table example), and "If you want to use aliases, or to resize an image in your table, you need to add a `\` before the vertical bar": `[[Basic formatting syntax\|Markdown syntax]]`.
- Obsidian forum, "Aliases autocomplete in tables doesn't apply escaping character before |" (topic 82314, May to July 2024): `[[` autocomplete is used in table cells. The reporter first found the alias pipe was inserted unescaped; on 6 July 2024 he retested: in Live Preview typing `|` in a cell link is written as `\|` in the source. An older request (topic 9258, 2020) describes the same menu inserting a table-incompatible `[[Note|alias]]`.
So Obsidian opens the menu in a cell and writes the pipe as `\|`. Worth matching, and Grove's cell already escapes pipes on every change, so no new rule is needed for the alias.

## Before and after in the real app
The real Tauri debug build (the binary RW built, with its baked-in dev URL patched from port 1440 to 1461 in a private copy under `/tmp/grove-s1208-rz-scratch/bin`, so it loads this worktree's Vite) in a private headless sway (`WLR_BACKENDS=headless`, own `XDG_RUNTIME_DIR` and socket under `/tmp/grove-s1208-rz-run`, `GDK_BACKEND=wayland`, `DISPLAY` unset; never Chris's display). Vault: `/tmp/grove-s1208-rz-vault` (a Monthly Review with a 3-column table, and four notes). Real pointer clicks and key events through a virtual pointer and keyboard (`vinput.py`). Sway, the app and Vite are stopped.
- **Before** (`c6fd9f4`): click the empty Notes cell, type `[[`: the cell shows `[[]]` and no menu (screenshots in `/tmp/grove-s1208-rz-shots`: `before-typed.png`, `before-control.png`, `after-open3.png`, `final-alias-sel.png`; not committed). The same typing in the line below the table opens the menu with five notes and the footer.
- **After**: the same keys open the menu at the caret, below the cell, with the same list and footer. `Escape` closes the menu and the cell keeps its caret and its `[[]]` (typing `Hir` then reopens it). `Down` moves the highlight; `Enter` or `Tab` picks: `| Budget | Ada | [[Budget Plan]]|`. Picking the alias `Bud` wrote `| Hiring | Ivo | [[Budget Plan\|Bud]]|` in the file, and the table kept its three columns. A second `Escape` leaves the cell as before.

## What changed
- `tables.ts` (+11/-1): the nested cell editor gets `cellLinkSuggest(view)`; its key handler, when the cell's `[[` menu is open, takes `Escape` (closes the menu), the arrows (move the selection), and `Enter` or `Tab` with a row selected (pick), before the cell's own meaning of those keys (leave the cell, cell above or below, next cell). It calls the completion commands itself, rather than leaving them to the menu's keymap, because the menu ignores keys for 75 ms after it changes and the cell's own handling would then move the caret or leave the cell.
- `wikilinkComplete.ts` (+32/-6): `cellLinkSuggest(note)` gives the cell the same menu (note, alias, heading and block sources, footer, layout) with a minimal host: only the link functions, with `formatLink`, `linkDocument` and `insertBlockId` taken from the *note's* editor, nothing else of the note's host (no attachment saving, menus or embeds). The menu's tooltip is put in the note's editor (`tooltips({ parent: note.dom })`) because inside the cell it was clipped by the table's scroll box and made it scroll; it carries a class `cm-cell-suggest` so the note's and the cell's layout code each place only their own tooltip. The `[[#^` block list of the note's own blocks is not offered from a cell (the id could not be added from there).
- `test-table-links.mjs` (new, 114 lines): added to `npm test`.
- `test-embed-typing.mjs` (+5): two cell flows typed `![[…` and relied on the first `Escape` or a `Tab` leaving or moving on from the cell; they now press `Escape` again, or close the menu before `Tab` (`Tab` picks from an open menu, as in the note).
No `|` handling was added: the cell's own change filter (`cellTransaction`) already turns an unescaped pipe in a cell into `\|`.

## Tests
`scripts/test-table-links.mjs` (headless Chromium, mock vault, real clicks and key events, Live Preview): typing `[[` in a Budget cell opens the menu listing the notes (5 ms to 25 ms after the second bracket, no lazy load), placed under the cell and on screen, with the footer, one menu not two; `Escape` closes it and the cell keeps the caret and its `[[]]`; typing `Hir` reopens it; an arrow key acts on the menu; `Enter` writes `[[Hiring Plan]]` as the cell's third column (row still three cells); a click on another cell and `[[Ada` + `Tab` picks `Ada Park` and stays in the cell; `[[Bu` + `Down` + `Enter` picks the alias and writes `[[Budget Plan\|Bud]]` with the row still three cells; the note's own `[[` menu still opens. On `c6fd9f4`'s `src/` it fails at the first check (`the menu opens in a table cell`; the cell-scoped menu never exists).

Other checks: `tsc --noEmit` clean; `vitest run` 140 files, 2192 tests pass; `npm run audit:offline` passes on the final commit. Full chain, command by command (`npm test` + `posttest`, 122 commands): 115 pass; the failures are `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math` (the same four that fail on main), `test-web-embeds` ("with the caret on its line it stays drawn": fails identically with `c6fd9f4`'s `src/`), and `test-embed-typing`, `test-drawing`: `test-drawing` passed on rerun alone, and `test-embed-typing` is the one fixed above (it failed because of the Escape change, passes now).

## Net line change
Production: `tables.ts` +11/-1, `wikilinkComplete.ts` +32/-6: net about +36. Tests: `test-table-links.mjs` +114, `test-embed-typing.mjs` +5, `package.json` one script line.

## Known gaps
- The `[[#^` block list for the note's own blocks does not open from a cell; headings, other notes' blocks, notes and aliases do.
- The menu ignores keys for 75 ms after it changes (CodeMirror's setting, as in the note). In a cell those keys are swallowed rather than acted on by the cell, so a very fast `Enter` right after typing does nothing instead of moving to the cell below.
- Only the Notes column of a body row was tried in the real app; the same nested editor serves every cell, header cells included, but header cells were not tried by hand.
- The `|` for a display alias typed by hand is escaped by the cell as before; no change to that.
- The real app was a copy of RW's debug binary with its dev URL patched, not a fresh build of this branch's Rust (this round changes only the front end, which the binary loads from Vite).
