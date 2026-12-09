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
7. **Web embeds resize to the line's width** (`webEmbed.ts`, `blocks.css`). Also a fallout of item 4, caught by `test-web-embeds.mjs`. The resize corner measured `dom.parentElement` as the line, and that is now the zero-wide text span, so a drag never wrote `|WxH`. It measures `.cm-line` now. The span gets no box around any block-level embed (PDF, audio, video, web page), as it already had none around a note embed; line heights there are the same as on main (web embed line 567px in both views, before and after). *Review r1 found this wrong:* those lines still had the 48px of empty line boxes, and Bases and drawing embeds were missed. See "Review round 1" below.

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
- **WebKitGTK (the real app)**: before review r1 it was not run. It ran in review r1, see below.
- Properties in Reading view still show "Add property", as before.

## Review round 1 (VERDICT: FAIL at 5a90d13): fixes

Commits:
- `c2a8ad7`: the fixes and tests;
- `cfdd063`: the harness's `CHECK_SOFT=1`, to list every check that fails on old code;
- `3f73726`: the fold arrow, found by the full suite;
- `390f79a`: older tests brought up to date (see below);
- then this notes commit.

### Blockers

1. **Empty line boxes around Bases and drawing embeds, and still around PDF, audio, video and web embeds** (`blocks.css`). My item 7 claim was wrong: on 5a90d13 each of those lines was 48px taller than its embed in both views. One selector list now covers every block embed (`.markdown-embed, .file-embed, .pdf-embed`, audio and video `.media-embed`, `.web-embed, .bases-embed, .drawing-embed`). It is used for the hidden widget buffers, for the text span with no box (`display: contents`), and for a new rule: a line holding a block embed is `display: flow-root`. Without it the drawing embed's margins collapsed through the line, and CodeMirror (which measures border boxes) was 16px off.
2. **Touching blocks lost Reading view's 16px gap** (`render.ts`, `livePreview.ts`, `editor.css`). The `cm-block-start` padding never reached a fence or quote (excluded by the CSS), nor a callout or display formula (their block widget replaces the marked line), nor text drawn by the fragment renderer (it dropped the line's classes for a widget). Now:
   - Reading view's gap above a block that touches the one before is a **spacer block widget** (`.cm-rhythm-gap`, 16px; 24px before a heading, which keeps its own 16px padding). The spacers come from a state field (`readingGaps`), because CodeMirror refuses block widgets from a view plugin. CodeMirror measures them like any block, so clicks, scrolling and the height map stay right. This works the same in front of a paragraph, fence, quote, callout, table or formula, in both orders.
   - The fragment renderer (callout bodies, embedded notes, hover previews) moves `cm-block-start` / `cm-after-blank` from a replaced line onto the widget drawn in its place, so a formula or callout inside a callout body gets its margin.
   - The footnote list's space above was a margin on a block widget, so CodeMirror's height for it was off. It is now padding, and the rule is a `::before`.

### Should-fix

- **Indented ATX headings** (1–3 spaces): the rhythm looked up the block at the line's first character, which is whitespace. It now looks after the indent, so `  ## Heading` gets 40px above, both under a blank line and right under a paragraph, and 16px below.
- **Ctrl+E anchor** (`noteEditors.ts` `holdTop`), from the new toggle cases:
  - A line inside a block drawn as one widget (formula, table, quote, comment, `base`/`query` fence) anchors at the block's first line.
  - A cut-off block that still fills most of the pane, or that holds the caret, is the anchor (it is what the reader is on). Otherwise the first block starting in the pane is.
  - An embed's line has no box at its start (`coordsAtPos(from, 1)` lands 48px above it), so the anchor falls back to the line's end and scrolls to the same position and side it measured. On 5a90d13 a cut-off note embed jumped 48px going to Reading view and 72px back.
- **Web embeds reloaded on Ctrl+E** (`webEmbed.ts`). The widget carried the view mode, so the toggle rebuilt it and reloaded the page. It no longer does. Reading view hides the edit button with CSS, and the same frame serves both views (`webEmbed.test.ts` now expects the two widgets to be equal).
- `callouts.ts`: no blank line at the end of the file.
- **Fold arrow** (`fold.ts`), found by `test-geometry.mjs` in the full suite. CodeMirror gives a line with a block widget before it (the new gap) as one block of parts, so the hover chevron saw no text line and hid. This happened over a heading right under a paragraph in Reading view. It now takes the part under the pointer. `test-geometry`'s "fold arrow across HeadingOne" checks fail without it.

### Tests (each fails on 5a90d13's `src`, run with `CHECK_SOFT=1`)

- **`scripts/test-reading-blocks.mjs`** (new, in `npm test` after `test-reading.mjs`): 46 checks. On 5a90d13, **22 fail**:
  - Touching blocks in Reading view, both orders, with and without a blank line: paragraph↔fence, paragraph↔quote, paragraph↔callout, paragraph↔formula (fails: 0 for 16).
  - The same inside a callout's body (the fragment renderer).
  - Indented headings: under a blank line (32 for 40), right under a paragraph (16 for 40), and the paragraph under one (0 for 16).
  - CodeMirror's height map against the drawn lines, with spacers and widgets.
  - Every block embed (note, base, drawing, PDF, audio, video, web page) in both views: its line is no taller than the embed, and the line is the same height in both views. Fails: drawing, PDF, audio, video and web, +48px each.
  - Ctrl+E both ways, with a MutationObserver and a count on each of 30 frames: no embed node is removed, added or missing. Fails: the web embed was replaced.
- **`scripts/test-reading.mjs`** (61 checks; **5 fail** on 5a90d13):
  - The no-redraw check watches nodes on every frame (identity, count and presence). Each toggle measurement must be a number and must see the mode change, with no discarded or null samples.
  - New Ctrl+E cases, all with the real key, both directions:
    - callout, table, note embed, image and formula cut off 30px above the pane (fails: the embed, −48 / +72);
    - the caret in a formula's source (fails: 24px);
    - a table cell being edited after a real click (the table holds, and no cell editor in Reading view);
    - a split pane (the active pane holds; the other keeps its mode and scroll);
    - the end of the note, focused and not.
  - Fails: the footnote list's height in CodeMirror's map.
- **`scripts/test-editing-feel.mjs`** (16 checks): in a table cell after a real click, type, then Ctrl+Z, Ctrl+Y and Escape. Checks the focus, the cell, the caret line and the Markdown each time. This passes on 5a90d13 as well: it is coverage the review asked for, not a fix.
- `scripts/test-web-embeds.mjs`: "Reading view has no Edit this block" now accepts a hidden button.
- **Older tests brought up to date** (`390f79a`, `3f73726`):
  - `test-geometry`, `test-bases-results`, `test-explorer-drag`, `test-bases-embed`, `test-r27k` and `test-canvas-notes` compared a drawn line's top with `lineBlockAt(pos).top`. With a gap widget before a line, that block starts at the gap, 16 or 24px higher. They now compare the line's own text part of the block: the same check, and the same number wherever no widget is before the line.
  - `test-links-embeds-edge-browser` switched to Reading view and, in the same frame, scrolled to a link and clicked it. The switch's hold-in-place scroll, applied at CodeMirror's next frame, then undid the test's scroll. It failed 2 runs in 3, against 0 in 3 on 5a90d13: the old anchor measured an embed line's top 48px off, so it never fired there. The test now waits one frame after the switch. A person cannot press Ctrl+E and scroll in the same frame.

### Whole suite at `390f79a` (gated, one at a time)

- `tsc --noEmit`: clean. vitest: 2015/2015.
- Every command of `npm test` and `posttest`, 106 of them, run one by one (so one failure hides nothing): all pass except
  - `test-r27a.mjs` and `test-r27g.mjs`: fail on main too, as in the first round;
  - `test-canvas-lazy.mjs` ("no main-thread task over 50ms") and `test-bases-edge.mjs` ("10k sort work 71.5ms"): timing under load, both pass alone.
  - `test-links-embeds-edge-browser.mjs` was fixed as above and passes 4 runs in 4. `test-explorer-drag`, `test-bases-embed`, `test-r27k` and `test-canvas-notes` were rerun after their change and pass.
- Tracked screenshots restored after the runs.

### Real app (WebKitGTK)

`scripts/real-app-reading.sh` runs the release build (`cargo build --release --offline`, through the gate) in a private headless sway:
- its own `XDG_RUNTIME_DIR` (mode 700) under `/tmp/grove-s1208-rv-app.*`, `WLR_BACKENDS=headless`, pixman renderer;
- `DISPLAY` unset, `WAYLAND_DISPLAY` set to the private socket, `GDK_BACKEND=wayland`;
- a throwaway vault holding the specimen note; Vite on port 1420.

It uses keyboard only (`wtype`): open the note with Ctrl+O, Ctrl+E at the top, PageDown twice, then Ctrl+E there and Ctrl+E back. `grim` takes the screenshots. Nothing touched the user's session.

`scripts/real-app-reading.py` reads the screenshots row by row:
- **Ctrl+E holds**: the first whole line in the pane (176px) is at +0px in Reading view and +0px back in Live Preview.
- **Reading rhythm**: from Live Preview to Reading view, the text only moves up in steps of 0 or 8px, where a 24px blank line becomes a 16px gap (4 such steps, no other change).

Shots: `s1208-rv-shots/realapp-top-live-reading.png` and `s1208-rv-shots/realapp-toggle-mid.png` (Live Preview, Reading view, Live Preview again, mid-note).

### Line counts, review round 1

- App code and CSS against 5a90d13 (`src`, `package.json`): 10 files, +117 −45.
- Tests: 12 files, +459 −32, of which `test-reading-blocks.mjs` is 246.
- Real-app scripts: 147 lines (`real-app-reading.sh`, `real-app-reading.py`).
- The whole branch against its branch point 180a5b8: app +246 −86, tests +874 −13.

### Known gaps after round 1

- The real-app check is screenshots read row by row, keyboard only: no mouse in the private sway, and no frame-by-frame check. The frame-by-frame checks are in headless Chromium.
- A scroll in the same frame as Ctrl+E is undone by the toggle's hold (CodeMirror applies it at its next frame). Only a script can do that.
- The earlier known gaps (list indentation, horizontal rule, tall inline math, the bottom of the note) are unchanged.
