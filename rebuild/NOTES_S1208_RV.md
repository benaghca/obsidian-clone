# S1208 RV: reading and editing feel (notes)

Branch `rebuild/s1208-rv` from main 180a5b8 (main has since moved to 0b1bd69; not merged in). Builder: Claude. Not pushed, not merged.

## What changed

1. **Reading view rhythm, as in Obsidian's default theme** (`editor/render.ts` `rhythm`, `styles/editor.css`, `styles/blocks.css`, `styles/theme.css`).
   Blocks sit 16px apart (`--p-spacing`) however many blank lines are between them; a heading has 40px above it (`--heading-spacing`) and 16px below; a block right under another with no blank line still gets its 16px (40 for a heading). Before, Reading view was Live Preview with the editing turned off: every blank line was a full 24px line, so paragraphs were 24px apart, two blank lines were 48px, and headings got only 16px more.
   One function marks the lines (`cm-blank`, `cm-blank-more`, `cm-block-start`, `cm-after-blank`) and is used three ways. Reading view's own lines are spaced with heights and padding, because CodeMirror measures a line's border box, so margins would put clicks, folds and scroll in the wrong place. The geometry test and `test-reading.mjs` check CodeMirror's heights against what is drawn. Callout bodies, embedded notes and hover previews are spaced with margins. The callout-only marker it replaces is deleted (`callouts.ts`).
2. **Same sizes in both views.** H1 in Reading view was 31px, Live Preview's was 25.9px (1.618em), so the line wrapped differently and everything below moved on toggle. The 31px was Obsidian's H1 *line box* (1.618em × 1.2 = 31.06px), not its font size. Both views are now 1.618em. An embedded note's headings got 16px more top margin in Reading view only; embedded notes now have the same rhythm in both views (in Live Preview they used to have no gaps at all: `s1208-rv-shots/embed-live-before-after.png`). The line holding an embed was 48px taller in Reading view: Reading view's text span wrapped the block-level embed, and the browser added an empty line box above and below it. That span no longer gets a box of its own around an embed.
3. **Ctrl+E keeps the text in place** (`noteEditors.ts` `holdTop`). Switching modes passes CodeMirror, in the same transaction, a scroll target for the first block of text starting in the pane, at the same offset. CodeMirror applies it after it measures the new mode's lines and before the frame is drawn. Its own scroll anchoring only holds a focused editor in an outer scroller, and Reading view is not editable, so on main the text moved 6 to 32px going into Reading view and flashed for a frame coming back.
4. **Ctrl+E redraws nothing** (`livePreview.ts`). Reading view wrapped each line's text in an I-beam span that Live Preview did not have, so every toggle rebuilt those lines and redrew every callout, table, embed, image, inline and block formula and footnote mark. A redrawn image is empty until its file loads: a flash on every toggle, with a jump below in the real app (WebKit, files over IPC). The span is now in both views, unstyled in Live Preview. The fold chevron's selector allows for it.
5. **Arrow keys leave a table cell** (`tables.ts`). ArrowUp and ArrowDown into a table stuck in its first cell for good. The cell editor's own key handler sat behind the keymap the clipboard extension brings in first, and the default keymap's arrows count as handled even when the caret cannot move. It now runs first (`Prec.highest`). That also makes Enter in a cell go to the cell below and Escape leave, as its code intended.
6. **Ctrl+E from inside a table cell** (`tables.ts`, `editor.ts`). With item 4, a table is kept across the toggle, so the table has to close its own cell editor. Its update listener was only in Live Preview's extensions, so Reading view showed the cell's raw markdown editor. `test-r21-bugs.mjs` caught this. The listener is now in both views and reacts to the mode change.
7. **Web embeds resize to the line's width** (`webEmbed.ts`, `blocks.css`). Also a fallout of item 4, caught by `test-web-embeds.mjs`. The resize corner measured `dom.parentElement` as the line, and that is now the zero-wide text span, so a drag never wrote `|WxH`. It measures `.cm-line` now. The span gets no box around any block-level embed (PDF, audio, video, web page), as it already had none around a note embed; line heights there are the same as on main (web embed line 567px in both views, before and after).

Nothing changed in file formats, graph, canvas or settings import.

## Spacing table (Grove before → after, Obsidian default theme)

Light theme, 1280px window, 16px text, from `scripts/measure-reading.mjs` on `scripts/reading-specimen.mjs` (raw numbers: `s1208-rv-shots/{before,after}-measure.json`; dark measures the same). Gaps are from the bottom of one block to where the next block's text starts. The Obsidian column is its default theme's variables as I know them (`--p-spacing` 1rem, `--heading-spacing` 2.5 × p-spacing, `--h1-size` 1.618em … `--h5-size` 1.076em, line height 1.5, `--list-spacing` 0.075em, `--file-line-width` 700px). No Obsidian install or CSS was used, so treat it as the reference, not a measurement.

| Element | Grove LP | Grove RV before | Grove RV after | Obsidian RV |
|---|---|---|---|---|
| Body text, line height | 16px / 24px | 16 / 24 | 16 / 24 | 16 / 24 |
| Readable line length | 700px | 700 | 700 | 700 |
| Inline title | 25.9px, box 31px | same | same | 1.618em |
| H1 size | 25.9px | **31px** | 25.9px | 1.618em = 25.9px |
| H2–H6 size | 23.4 / 21.1 / 19 / 17.2 / 16px | same | same | 1.462 / 1.318 / 1.188 / 1.076 / 1em |
| Paragraph → paragraph | 24px (blank line) | 24 | **16** | 16 |
| Two blank lines between paragraphs | 48px | 48 | **16** | 16 (markdown collapses them) |
| Text → heading (after a blank line) | 40px (24 + 16 padding) | 40 | 40 | 40 |
| Text → heading (no blank line) | 16px | 16 | **40** | 40 |
| Heading → text (blank line) | 24px | 24 | **16** | 16 |
| Heading → text (no blank line) | 0 | 0 | **16** | 16 |
| List item row | 26.4px (1.2px padding each side) | 26.4 | 26.4 | 1.5 line + 0.075em × 2 |
| List → list, list → text | 24px | 24 | 16 | 16 |
| Task list rows | 26.4px | 26.4 | 26.4 | as lists |
| Blockquote | 2px bar, 1em padding, 24px lines | same | same, 16px around | same |
| Callout | 12 / 12 / 12 / 24px padding, body blocks 16 apart | same | same, 16px around | same padding |
| Code block | 0.875em mono, 21px lines, 5.6px top/bottom | same | same, 16px around | 0.875em, line 1.5 |
| Table | 4×8px cells, 16px strip | same | same, 16px around | similar |
| Horizontal rule | 1px rule in a 24px line, 24 + 24 around | same | 24px line, 16 + 16 around | 2rem margin |
| Embedded note | 576px, no gaps inside | 656px (headings +16 margin) | **800px in both views**, Reading rhythm inside | Reading rhythm inside |
| Embed's line in RV | n/a | +48px empty line boxes | 0 | 0 |
| Image | natural size | same | same | same |
| Math block | 61px, centered | same | same, 16px around | centered display math |
| Footnotes | definition lines | list at the end, 1.5em above | same | list at the end after a rule |
| Properties | 179px block above the body | same | same | same position |

Toggle shift on main (block at the top of the pane, `test-reading.mjs` before the fix): Live Preview → Reading moved it +6 to +32px and left it there. Reading → Live Preview drew one frame 7 to 32px off, then CodeMirror pulled it back when focused. After: 0 to 1px in every case, every frame.

## Screenshots

`rebuild/s1208-rv-shots/`: `{before,after}-{live,reading}-{light,dark}.png` (whole specimen note, 940px wide crops of a 1280×3400 window), and `embed-live-before-after.png`.

## Tests (all real key and mouse input in headless Chromium against Vite and the mock vault)

- `scripts/test-reading.mjs` (new, in `npm test`): 37 checks. Reading view gaps (paragraphs 16, heading 40 with and without a blank line, 16 under a heading, lists, two blank lines → one gap); Live Preview keeps 24px blank lines; H1 and the embed (and its line) are the same in both views; CodeMirror's line heights equal the drawn lines in Reading view; Ctrl+E redraws no callout, table, embed, image, formula, footnote mark or code block in either direction; Ctrl+E (real key) keeps the block at the top of the pane within 2px on every drawn frame, both directions, focused and not, for headings H2–H6 and a nested list item; at the very end of the note no frame flashes and the block holds unless the pane is at the note's end. Fails on main: the gap check (24 for 16), every toggle check (+7px going to Reading view), and the redraw check (everything was redrawn).
- `scripts/test-editing-feel.mjs` (new, in `npm test`): arrows into, through and out of a table (main: stuck on the first row, `2 3c 3c 3c…`), typing after arrowing lands in the cell, Enter goes to the cell below without adding a line, and Ctrl+E from inside a cell leaves no cell editor in Reading view (fails before item 6). The caret walks down and back up the whole specimen (headings, lists, tasks, quote, callout, code, table, embed, image, math, footnote) one line or wrapped row at a time: none stuck, no line of text passed, the caret never moves after it is drawn. Typing beside a callout, table, embed, image and math block leaves each one drawn once and unmoved on every frame.
- `src/editor/livePreview.test.ts`: the reading-text span unit test now expects the span in both views (item 4).
- `scripts/test-round18.mjs` (not in `npm test`): its stale 31px H1 assertion now expects Live Preview's size and the new heading padding.
- `scripts/test-web-embeds.mjs` (existing): caught item 7 (the resize wrote nothing) and passes again, 35 checks, as on main.
- Full `npm test`, gated, at the final commit: vitest 2015/2015, and every script up to `test-r27a.mjs` passes (1459 PASS lines). `npm test` stops at `test-r27a.mjs` ("status bar is a right-hand cluster"). So I ran the 55 scripts after it one by one: 54 pass, and `test-r27g.mjs` fails ("pills are 13px normal text…"). Both r27a and r27g fail the same way with main's source in this worktree, alone and unloaded. Main's latest merge (0b1bd69) lists them as main-failing too. Nothing in this round touches the status bar or pills.
- Flakes seen once under load and passing alone: `test-canvas-cards.mjs` ("Six on-screen link cards load a frame").
- `tsc --noEmit`: clean.

`scripts/measure-reading.mjs <out-dir>` makes the table and screenshots again.

## Net line change

App code and CSS (with `package.json`): +152 −65, so +87 net. Tests and the measuring script: +440 −5. Against the branch point (`git diff --shortstat main...HEAD -- rebuild/app`): 17 files, +592 −70. The notes and `s1208-rv-shots/` come on top.

## Known gaps

- **List indentation.** Grove draws nested lists by their source whitespace in both views (two spaces is about 8px, a tab about 18px). Obsidian's Reading view indents each level by `--list-indent` (2.25em) with indent guides. Matching it means a Reading-only horizontal layout for lists. Toggling would still hold the text in place, but I could not check Obsidian's exact list geometry without an install, so I left it.
- **Horizontal rule** is 1px in a 24px line with 16px gaps around it, about 28px of space above and below. Obsidian's is thicker with 2rem margins. Small, not changed.
- **Inline math with a tall formula** makes its line 1px taller (24 → 25) from the third keystroke of `$\fr…`, and it stays 25 after. Not visible, and KaTeX fractions grow Obsidian's lines the same way. Not changed.
- **The bottom of a note.** Live Preview has less below the last paragraphs than Reading view (which adds the footnote list), so Reading → Live Preview with the pane at the very end lets the pane end at the note's end instead of holding the block. No frame flashes.
- **WebKitGTK (the real app)** was not run. I did not get to a Tauri run in a private headless sway this round, so all the checks here are in headless Chromium. Nothing ran against the user's display. Everything used here works in WebKit: `:has()`, `display: contents`, CodeMirror scroll targets. Toggle holding does not rely on CSS scroll anchoring, which WebKit lacks.
- Properties in Reading view still show "Add property", as before.
