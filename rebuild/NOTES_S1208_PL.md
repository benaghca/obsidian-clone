# S1208 PL: polish two logged rough spots

Branch `rebuild/s1208-pl` from local main 1a9b644. Brief: `briefs/PL.md`. Source: the RA day pass (`S1208_RA_FINDINGS.md`), items 10 and 12.

## What changed
- **Note switch settles on its first frame** (`src/shell/pane.ts`, `src/styles/noteView.css`, `motion.css`, `theme.css`). Every switch to a note (quick switcher, back/forward, clicking a file) eased the note's column in from 0.6 opacity to 1 over 100 ms (`--anim-duration-fast`, ease-out; it was added in a1f9845 as "calm"). The note was readable on its first frame but only settled about 100 ms later. The fade is gone: the new note is drawn at full opacity on the frame it first appears, the same as a cut between two pages. Nothing else in the switch changed, so no flash or pop was added; in the test the new note is on screen, at full opacity, in the first frame after the key. Removed with it: the two `grove-note-in-*` keyframes, the `mod-note-in-*` rules, the `--anim-note-opacity-from` token (and its reduced-motion override), and the pane's `fade()` hook on the `"pane"` change.
- **Canvas edge labels sit above cards** (`src/styles/canvas.css`). A label was `z-index: 1`, under cards (`z-index: 2`). On a short edge the label is wider than the gap between its cards, so the cards covered both ends of it: RA's "follow up" between cards 40 px apart showed only "low". Labels are now `z-index: 3` (while no card is selected; see Review r1), so the whole label is drawn and takes its own hover, click and double-click wherever it overlaps a card. To keep what was above labels above them:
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
- A label is drawn over any card under it, not only the cards it connects, but only while no card is selected (see Review r1). While a card is selected, labels are under the cards again, as on 1a9b644. A card being edited is above labels.
- A connection point under a label does not show on hover alone: select the card first (one click on any uncovered part of it), then drag from the dot.
- Below 45% zoom (title mode) labels are still hidden, as before.
- No real-app (Tauri) rerun this round (see Measurements). The brief allows headless for these visual checks.
- Obsidian's own drawing order for labels over cards was not observed here; the order follows the brief (labels readable over the cards they label).

## Review r1 (FAIL at 0f5eaa3) and fixes
Review: `grove-s1208-pl-review/REVIEW_PL_r1.md`, `FIX_r1.md`. The instant first-frame note switch is unchanged.

- **Blocker 1: a short-edge label covered the connection points** (and resize handles) of the cards under it, so drag-to-connect from that side was impossible even with the card selected. Fix (`editing.ts` `selection()`, `canvas.css`): the canvas world gets `has-selected-cards` while any card is selected, and labels (except one being edited) drop to `z-index: 1`, under the cards, as before this round. So a selected card's dots and resizers are always on top, and with nothing selected the label is whole and on top. Reconnect handles (z 4) were already above labels. But a press on a handle looked up the label "beneath" the press with `elementsFromPoint` for every press (old `editing.ts:127`), found it, and `:135` then dropped the reconnect. Now the label beneath is looked up only to remember it for double-click editing, and a press on a handle always reconnects.
- **Blocker 2: right-click kept an unrelated selection.** The menu built from `selected`/`selectedEdges` as they were. With Far selected, a right-click on the label's spot over Ada Park offered Delete for Far. Fix (`editing.ts` contextmenu): an unselected card, or an unselected edge (its line, label or handle), becomes the selection before the menu opens. This also fixes the older case of right-clicking an unselected edge line.
- **Should-fix:** the toolbar check now asserts the toolbar is visible on the first frame after the click (it was a 150 ms wait). Reconnection is now exercised along with edge creation.
- **Nit:** the comment that said cards cover labels is rewritten (`editing.ts` pointerdown, `canvas.css` label rule).

New checks in `scripts/test-s1208-pl.mjs` (real CDP mouse events):
- Edge toolbar and card menu on screen on frame 1.
- After a card is edited and released, with nothing selected, the label is on top again.
- Far selected, a real right-click on the label's spot over Ada Park, then Delete: Ada Park and its edges go, Far stays. Undo restores the exact file.
- Edge "later" selected, a real right-click on the "follow up" label, then Delete: only `e2` goes. Undo restores it.
- Tight layout: Alpha and Beta 20 px apart, label "follow up later" covering both facing dots.
  - With nothing selected the label is whole.
  - Select Alpha: its right dot is the topmost element.
  - A real pointer drag (press, 12 moves, release) from it to Gamma saves `{fromNode: a, fromSide: right, toNode: c}`.
  - Select the edge by its label: the `to` handle is topmost over the label.
  - Drag it to Delta: the saved edge goes to `d`.
  - Undo, then double-click the handle: the label editor opens and no card is added.

On 0f5eaa3's `editing.ts` and `canvas.css` (same script, `PL_SURVEY=1`), 7 checks fail:
- both right-click deletes and their undos (the menu acted on Far and on "later");
- "right connection point is on top of the label";
- the drag-to-connect (no edge saved);
- the reconnect (edge still to `b`).

The frame-1 toolbar and menu checks pass there too: the toolbar was already immediate, and only the test's wait changed. On b9c69ff all pass.

Run through the gate after the fix:
- `tsc --noEmit` clean.
- Alone, each passing: `test-r26-fixes`, `test-canvas-edge-controls`, `test-canvas-edge-menu`, `test-canvas-board-menu`, `test-canvas-edges`, `test-canvas-edge-hover`, `test-canvas-hit-area`, `test-canvas-editing`, `test-r26-bugs`, `test-r24-bugs`.
- Full `npm test`: vitest 134 files, 2,057 tests pass. The chain stopped at `test-r22-bugs` ("Document is not focused" from a clipboard write; load average about 20). Alone, it passed 26 of 26.
- I then ran the remaining 88 scripts of `test` and `posttest` in order, under one gate hold, and 81 passed.
  - `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math` fail as before, as environment failures (see Tests above).
  - `test-bases-kanban` ("P1 warm open" long tasks 127/151 ms), `test-bases-kanban-move` (paint/reconcile timing) and `test-bases-list` ("10k warm open" long task 117 ms) failed on timing at load average about 18. Rerun alone, all three pass. This round does not touch Bases.
- Tracked screenshots the runs rewrote were restored.

## Net line change (1a9b644..HEAD, not counting this notes file)
App code:
- `pane.ts` +1/−17
- `editing.ts` +15/−3
- `canvas.css` +11/−4
- `motion.css` −14
- `noteView.css` −7
- `theme.css` −2

That is net −20 lines of app code.

Tests:
- `test-s1208-pl.mjs` +270
- `test-r26-fixes.mjs` +5/−2
- `package.json` +1/−1

Total 303 insertions, 50 deletions.
