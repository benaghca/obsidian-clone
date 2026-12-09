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
| Cards | `Ivo Brandt` is a link (`a.internal-link`, `data-href="Crew/Ivo Brandt.md"`); the alias shows as the link text; text around links stays; a missing note's link is faded (`is-unresolved`); a list item `[[Ada Park]]` is a link inside its pill beside the plain `plain` pill |
| List | same, inline after the note name, in the `bases-list-prop` span |
| Kanban | same as Cards, inside the card |

Behaviour (the same in all three):
- Click on the link opens the linked note, resolved from the row's note (`ws.resolve(name, rowPath)`), through `ws.openLink`, so a missing note is created like a clicked wikilink. Ctrl/Cmd, Ctrl+Alt and middle click choose a tab or the right pane (`whereFromEvent`). A click anywhere else on the card or row still opens the row's own note.
- Links are anchors, so Tab reaches them and Enter follows them. The card/Kanban Enter handlers now ignore a keypress whose target is a link (otherwise Enter on a focused link would open the row's note instead).
- Kanban keeps one tab stop: its links are out of the tab order unless their card is the focused one (`roving()` sets them), so Tab from the focused card goes into its links. Cards already make every card a tab stop, and links follow in order.
- Ctrl+hover shows the usual page preview (the link carries `data-href`, which `hoverPreview.ts` already handles, no change there). A plain hover shows the link pointer and no preview, as in the editor.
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
- `scripts/test-bases-card-links.mjs` (new, 60 checks, all real input: pointer hover, Ctrl+hover, clicks, Tab and Enter): for each of the three views, links drawn (resolved, unresolved, plain, alias, text around, list item), no row height change, pointer cursor on hover, no preview without Ctrl, page preview with Ctrl, preview closes on leave, click opens the linked note and not the row, click on a missing link creates the note and the link then resolves, a click elsewhere opens the row's note, Tab reaches the link and Enter opens the linked note and not the row's; `.base` and notes untouched. Fails on the old code (the first link assertion; before-state above).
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
- Links with a `#heading` open through `ws.openLink` (the same call the table uses); the relative-link behaviour of `links/internal.ts` is not touched, and `ws.resolve` is what decides the target. No relative-link change was needed.
- The real Tauri app was not run (no private sway session); everything is headless Chromium against Vite and the mock vault.
