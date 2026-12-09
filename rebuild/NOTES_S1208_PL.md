# S1208 PL: polish two logged rough spots

Branch `rebuild/s1208-pl` from local main 1a9b644. Brief: `briefs/PL.md`. Source: the RA day pass (`S1208_RA_FINDINGS.md`), items 10 and 12.

## What changed
- **Note switch settles on its first frame** (`src/shell/pane.ts`, `src/styles/noteView.css`, `motion.css`, `theme.css`). Every switch to a note (quick switcher, back/forward, clicking a file) eased the note's column in from 0.6 opacity to 1 over 100 ms (`--anim-duration-fast`, ease-out; it was added in a1f9845 as "calm"). The note was readable on its first frame but only settled about 100 ms later. The fade is gone: the new note is drawn at full opacity on the frame it first appears, the same as a cut between two pages. Nothing else in the switch changed, so no flash or pop was added; in the test the new note is on screen, at full opacity, in the first frame after the key. Removed with it: the two `grove-note-in-*` keyframes, the `mod-note-in-*` rules, the `--anim-note-opacity-from` token (and its reduced-motion override), and the pane's `fade()` hook on the `"pane"` change.
- **Canvas edge labels sit above cards** (`src/styles/canvas.css`). A label was `z-index: 1`, under cards (`z-index: 2`). On a short edge the label is wider than the gap between its cards, so the cards covered both ends of it: RA's "follow up" between cards 40 px apart showed only "low". Labels are now `z-index: 3`, so the whole label is drawn and takes its own hover, click and double-click wherever it overlaps a card. To keep what was above labels above them:
  - reconnect handles of a selected edge go from 3 to 4, so on a very short edge they still sit over the label (the r26 rule that a press on a handle over a label still edits the label on double-click is unchanged);
  - a card being edited is `z-index: 4`, so a label never covers text being typed;
  - the edge/card selection toolbar goes from 4 to 5, so it stays above the handles.
  The label stays centred on the curve, as before. The `.canvas` file is untouched: only drawing order changed.

## Tests
- `scripts/test-s1208-pl.mjs` (new, in `npm test`; headless Chromium against the Vite dev server and mock vault; real CDP key and mouse events):
  - Note switch: four switches through the quick switcher (Ctrl+O, the name typed key by key, Enter) and one Back (Ctrl+Alt+Left). From the keydown, each animation frame records whether the target note's title and text are on screen and the opacity they are drawn at (their own times every ancestor's). Each switch must be at opacity 1 on the first frame it appears. Then a click into the note and typed text must be saved in that note.
  - Edge labels: RA's fixture (two cards 40 px apart, label "follow up"), a 20 px vertical edge labelled "then the next step" inside a group, and a long edge in open space. Nine points across every label (inset corners, edge midpoints, centre) must hit the label. On the part of "follow up" that lies over the Ada Park card: hover hovers the label and not the card, click selects the edge and opens its toolbar, double-click opens the label editor, typed " soon" is saved, and the saved file equals the original with only that label changed (JSON Canvas, same keys and order). Double-clicking the other card edits it and puts it over the label while editing; Escape puts the label back on top; a card away from labels still selects on click.
  - On 1a9b644's app code (same script, `PL_SURVEY=1` so it lists every failure): 17 checks fail. All five switches fail with opacities 0.6, 0.76, 0.89, 0.95, 0.98, 1. Both overlapping labels have 6 of 9 points covered, and every hover, click, edit and save check on the covered part fails. On this branch all pass.
- `scripts/test-r26-fixes.mjs`: its "A card covering a label keeps pointer priority over that label" check encoded the old drawing order (a third card dropped over a short edge's label hid it and took the double-click). It now checks the new order: the label over that card is visible, a double-click on it edits the label and not the card, and the card still edits from its own uncovered part. Every other check in the file is unchanged and passes.
- Also run alone through the gate and passing: `test-canvas-edge-controls` (75), `test-r26-bugs`, `test-r24-bugs`, `test-canvas-edge-hover` (47), `test-canvas-hit-area`.
- Full suite, through the gate:
  - `tsc --noEmit` clean; vitest 134 files, 2,057 tests pass.
  - The `npm test` chain stopped at `test-canvas-edge-titles.mjs`, "a double-click before title mode settles edits the card" (load average about 15). That check must double-click and read within the 120 ms settle (see `NOTES_R2_CZ-claude.md`). It failed twice on this branch under that load and passed once on 1a9b644's code. Once load fell to about 5, I ran it four times, alternating this branch and 1a9b644's app code. All four passed 45 of 45, so it is a load flake and not this change.
  - I then ran the remaining 81 scripts of `test` and `posttest` in order, under one gate hold: 77 pass. `test-r27a` ("status bar is a right-hand cluster") and `test-r27g` ("pills are 13px …") fail; both already fail on main in this environment (see `NOTES_S1208_SM.md`). `test-canvas-notes` (a page-side import of `/node_modules/@codemirror/view/dist/index.js` cannot resolve its bare `@codemirror/state` import) and `test-math` ("KaTeX fonts are loaded from the app itself") also fail. Rerun alone, both fail the same way on 1a9b644's app code. This worktree's `node_modules` is a symlink to the OB worktree's, so these are environment failures, not this change.
  - Tracked screenshots the runs rewrote were restored (`git checkout -- rebuild/round*-shots`).

## Measurements
Headless Chromium, mock vault, the switches in `test-s1208-pl.mjs` (keydown of Enter or Ctrl+Alt+Left to the animation frame; five switches per run).

| | first frame with the new note | settled (full opacity) |
|---|---|---|
| Before (1a9b644) | 2–3 ms | 90–102 ms (opacity 0.6 → 0.76 → 0.89 → 0.95 → 0.98 → 1) |
| After | 2–3 ms | 2–3 ms (1 on every frame) |

The headless first frame is the next frame after the key. RA measured 49–84 ms to first paint and 143–166 ms to settled in the real app (WebKitGTK, release build). The fade was the whole gap between the two numbers there too, so the real-app settled time should now be the first-paint time. I did not rerun the real app this round: both changes are CSS and DOM order, and the headless checks read the drawn opacity and hit-testing directly.

| Canvas label | points of 9 hit by the label | hover / click / double-click on the part over the card |
|---|---|---|
| "follow up", 40 px gap, before | 3 | the card gets them; the label does not hover, select or edit |
| "follow up", after | 9 | label / edge selected / label editor |
| "then the next step", 20 px gap, before → after | 3 → 9 | |
| "later", long edge, before → after | 9 → 9 | |

## Known gaps
- A label is now drawn over any card under it, not only the cards it connects. Where a label overlaps a card's connection point, the label takes the pointer, so a new edge from that point has to start from an uncovered part of the dot, another side, or after moving the cards apart. A card being edited is above labels.
- Below 45% zoom (title mode) labels are still hidden, as before.
- No real-app (Tauri) rerun this round (see Measurements). The brief allows headless for these visual checks.
- Obsidian's own drawing order for labels over cards was not observed here; the order follows the brief (labels readable over the cards they label).

## Net line change (1a9b644..HEAD, not counting this notes file)
App code: `pane.ts` +1/−17, `canvas.css` +8/−4, `motion.css` −14, `noteView.css` −7, `theme.css` −2 (net −35). Tests: `test-s1208-pl.mjs` +156, `test-r26-fixes.mjs` +5/−2, `package.json` +1/−1. Total 171 insertions, 47 deletions.
