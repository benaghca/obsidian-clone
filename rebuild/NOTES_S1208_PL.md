# S1208 PL: polish two logged rough spots

Branch `rebuild/s1208-pl` from local main 1a9b644. Brief: `briefs/PL.md`. Source: the RA day pass (`S1208_RA_FINDINGS.md`), items 10 and 12.

## What changed
- **Note switch settles on its first frame** (`src/shell/pane.ts`, `src/styles/noteView.css`, `motion.css`, `theme.css`). Every switch to a note (quick switcher, back/forward, clicking a file) eased the note's column in from 0.6 opacity to 1 over 100 ms (`--anim-duration-fast`, ease-out; it was added in a1f9845 as "calm"). The note was readable on its first frame but only settled about 100 ms later. The fade is gone: the new note is drawn at full opacity on the frame it first appears, the same as a cut between two pages. Nothing else in the switch changed, so no flash or pop was added; in the test the new note is on screen, at full opacity, in the first frame after the key. Removed with it: the two `grove-note-in-*` keyframes, the `mod-note-in-*` rules, the `--anim-note-opacity-from` token (and its reduced-motion override), and the pane's `fade()` hook on the `"pane"` change.
- **Canvas edge labels sit above cards** (`src/styles/canvas.css`). A label was `z-index: 1`, under cards (`z-index: 2`). On a short edge the label is wider than the gap between its cards, so the cards covered both ends of it: RA's "follow up" between cards 40 px apart showed only "low". Labels are now `z-index: 3`, whatever is selected (see Review r2), so the whole label is drawn and takes its own hover, click, double-click and right-click wherever it overlaps a card. Where it covers the topmost card's connection point or resize handle, a drag that starts on the label works that control (see Review r3). To keep what was above labels above them:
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
- A label is drawn over any card under it, not only the cards it connects, whatever is selected. A card being edited is above labels.
- Where a label covers a card's control, a drag that starts there works the control, and a click, double-click or right-click is the label's. The control is the topmost card's connection point (as drawn), or its resize handle when the card is selected.
- A dot's outer half, in the gap beside the card, stays the label's: the topmost element there without the label is the board, not the card. On 1a9b644 that half was reachable once the card was hovered. Here a drag starts from the half inside the card.
- While the pointer is on a covered dot, a hole the dot's size in the label shows the dot. The rest of the label stays drawn. Any press, wheel, key or leaving the canvas clears the hole, and the next move over the label shows it again.
- A press on a label over a dot selects the label's edge at once, as any label press does. A drag from there then makes the new edge, which becomes the selection.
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
- Far selected, a real right-click on the label's spot over Ada Park, then Remove: Ada Park and its edges go, Far stays. Undo restores the exact file. (Round 2 replaced this check: that spot is now the label's; see Review r2.)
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

## Review r2 (FAIL at 71cc042) and fixes
Review: `grove-s1208-pl-review/REVIEW_PL_r2.md`, `FIX_r2.md`. The instant first-frame note switch is unchanged.

- **Blocker: selecting any card brought back the label clipping.** r1's fix put every label under the cards while any card was selected (`has-selected-cards`). Fix (`editing.ts`, `canvas.css`): that class and its rule are gone, so labels stay above cards whatever is selected. Card controls under a label are reached by passing the pointer through instead:
  - A `pointermove` handler on the canvas runs only when the pointer is on a label, or a label is already passing.
  - It checks whether the pointer is inside a card and within 10 px of the middle of one of its sides (a 20 px connection point), or on a resize handle of a selected card.
  - If so, the labels under the pointer get `is-passing` (`pointer-events: none`), so the dot or handle beneath takes the hover, press and drag. The card gets `is-pointed`, which shows its dots as hover does.
  - Over a dot, the label also gets `has-hole`, a CSS mask with a 20 px hole at the dot's centre, so the dot is seen. The rest of the label stays drawn.
  - Moving off the control, or leaving the canvas, puts the label back.
  - The state is read from the page, not kept in the editor, and teardown clears it. A commit redraws the canvas with a new editor but the same label elements, so a label could otherwise stay passing.
  - Only the part inside the card passes. In the gap of a short edge the label keeps the pointer: `test-r26-bugs` and `test-r26-fixes` double-click a one-letter label between cards 10 px apart. A first version that also passed the gap made those double-clicks land on the board and create a card. Both caught it.
  - A press on a reconnect handle finds the label under it by geometry (`labelsAt`). `elementsFromPoint` skips a passing label, and the handle sits at the same spot as the card's dot, so double-clicking the handle still edits the label.
- **Should-fix: hover alone could not expose a covered dot.** With the pass-through above, the pointer on the covered dot reaches it with nothing selected, and a drag from there creates the edge. No click on the card is needed first.
- **Should-fix: frame-one menu checks.** `watch` now records each of ten frames after the event, and frame 1 must count. To count, the element must be laid out, `display` not `none` and `visibility: visible`, with an effective opacity (own times every ancestor's) above 0 and equal to its value at frame 10, so no fade is still running. The toolbar icons rest at opacity 0.85 (hover brings them to 1), so "equal to settled" is the test, not "1". A probe of the same watcher with injected styles returns:
  - frame 1 for the real toolbar;
  - −1 with `visibility: hidden` on the toolbar;
  - −1 with `opacity: 0`;
  - 9 with a 120 ms fade-in.
- **Nit:** the r1 section now says Remove for the card action.

New and changed checks in `scripts/test-s1208-pl.mjs` (real CDP mouse events):
- **Far selected (an unrelated card):**
  - all three labels have 9 of 9 points visible;
  - a click on the part of "follow up" over Ada Park selects that edge and deselects Far;
  - a double-click there opens the label editor, and Escape leaves the file unchanged.
- **Ada Park selected (the labelled card):** all three labels are fully visible.
- **Right-click with Far selected:**
  - on the label over Ada Park: the edge menu (Zoom to selection, Delete) opens on frame 1, and Delete removes `e2` only;
  - on Ada Park away from the label: Remove removes Ada Park, not Far;
  - each is followed by Undo, which restores the exact file.
  - This replaces r1's check, which right-clicked the label's spot and expected the card.
- **Tight layout, nothing selected:**
  - Hovering Alpha's right dot under the label (4 px inside the card) makes the dot the element there. It is `:hover`, its ring is drawn (`::after` opacity 1), and the label has the hole.
  - A real drag from there to Gamma saves `a/right → c`.
  - Off the dot (with the new edge unselected), the label is whole again.
- **Tight layout, Alpha selected:**
  - the label is fully visible;
  - its right resize handle is reached at a point the label covers, away from the dot;
  - dragging it 40 px left saves width 160, and Undo restores the file.
- The reconnect and handle double-click checks are unchanged, except that the label is clicked away from the dots.

On 71cc042's `editing.ts` and `canvas.css` (same script, `PL_SURVEY=1`), 15 checks fail:
- labels covered with Far selected (6 of 9 points) and with Ada Park selected;
- the click and double-click on the label with Far selected;
- the label right-click;
- hover-to-drag from the covered dot (nothing saved);
- "With Alpha selected, the label is still fully visible";
- some cascades from these.

The resize check passes there too, because 71cc042 lowers labels while a card is selected. On 89c9823 all 64 checks pass.

Run through the gate after the fix:
- `tsc --noEmit` clean.
- Alone, each passing: `test-s1208-pl` (64), `test-r26-fixes`, `test-r26-bugs`, `test-canvas-edge-controls`, `test-canvas-edge-menu`, `test-canvas-board-menu`, `test-canvas-edges`, `test-canvas-edge-hover`, `test-canvas-hit-area`, `test-canvas-editing`, `test-r24-bugs`, `test-canvas-edge-titles`.
- Full `npm test` (through the gate, at load average about 13):
  - The pre-vitest scripts pass.
  - vitest: 2,056 of 2,057 pass. The one failure was `src/bases/edge.test.ts` "sorts 10,000 rows inside the 50ms ceiling" (51 ms). Rerun alone, it passed 7 of 7. It is a Bases timing check, which this round does not touch.
  - I then ran the 100 commands after vitest (`test` and `posttest`) in order, under one gate hold, at load average about 2. 96 pass, including `test-s1208-pl`.
  - The four that fail are the known environment failures (see Tests): `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math`.
- Tracked screenshots the runs rewrote were restored.

## Review r3 (FAIL at f1879b0) and fixes
Review: `grove-s1208-pl-review/REVIEW_PL_r3.md`, `FIX_r3.md`. The instant first-frame note switch is unchanged.

Round 2 let a label stop hit-testing (`is-passing`, `pointer-events: none`) where it covered a control. The review found that this ignored paint order, outlived gestures, and used assumed dot geometry. Round 3 drops it. A label now always takes the pointer, and only a drag that starts on it is routed to the control beneath (`editing.ts`, `controlAt` and `pointerdown`).

- **Blocker 1: a covered control could turn the label into another card's target.**
  - `controlAt(x, y)` takes `document.elementsFromPoint` at the press, skips the label's own elements, and takes the first element left. That is what the pointer would hit without the labels, in paint order. The control must belong to that element's card: a resize handle (present only on a selected card) or one of its connection points measured as drawn.
  - A card drawn over another card's dot is that element, so the lower dot is never used. Since the label never stops taking the pointer, a click, double-click or right-click there is always the label's:
    - a click selects its edge;
    - a double-click edits it;
    - a right-click opens the edge menu.
  - Over a resize handle, a press with no drag ends as a click on the label: it selects the edge, and the card is not resized. A drag of 3 px or more resizes.
  - Over a dot, the press selects the label's edge, as a label press does. A drag then makes a new edge from the dot (the label's own edge is not reconnected).
- **Blocker 2: pass-through could outlive its control.**
  - With no `pointer-events` change, the only state left is the hover display: `has-hole` and the cursor on the label, `is-pointed` on the card and dot. It lives in the editor (`hovered`).
  - It is cleared on any `pointerdown`, `wheel` and `keydown` on the canvas (capture phase), and on `pointerleave` and teardown. A drag, an Escape-cancelled drag, a release on the empty board, a wheel pan and a zoom shortcut all clear it before the label could be left masked.
  - The next move over the label recomputes it.
- **Should-fix: drawn bounds and paint order.**
  - The dot is measured from its element: the card's dots are shown (`is-pointed`) for the measurement and hidden again if the pointer is not on one. This includes the zoom band's scale and the card's scaled border.
  - At zoom 1.83 the right dot is 21.8 px with its centre 1.8 px inside the card's edge; at 0.65 it is 18.4 px and 0.7 px. Round 2's fixed 10 px square around the outer edge missed the dot's inner rim at 1.83.
  - The hole uses the dot's measured centre and radius.
- **Should-fix: handle double-click edits the wrong label.** A press on a reconnect handle takes the label from `elementsFromPoint` (first element inside a label or a card, so a card drawn above stops it), not the first label in the page.
- **Should-fix: hover cost on a dense board.**
  - The hover path runs only when the pointer is over a label. It does one `elementsFromPoint` and reads one card's rectangle. It measures that card's four dots only within 12 px of a side's middle; a dot is at most about 21.8 px wide.
  - No list of cards or labels is walked. Leaving a label costs one comparison.
  - Measured on 1,252 cards, 40 moves over a label covering a dot, each dispatched at the element under the point and timed around the dispatch (all pointermove listeners):

    | Code | Mean | Median | Max |
    |---|---|---|---|
    | f1879b0 | 1.02 ms | 1.00 ms | 2.10 ms |
    | acf6ba7 | 0.41 ms | 0.20 ms | 3.70 ms |
  - The test requires a median under 4 ms.
- **Nit:** "What changed" now says where a drag on the label works a control instead.

New and changed checks in `scripts/test-s1208-pl.mjs` (real CDP mouse and key events):
- **Covered dot, nothing selected:** hovering it keeps the label as the element under the pointer. The dot is shown, its ring is drawn, the label has the hole and the crosshair cursor.
- **Drag from that dot:** a real drag to Gamma saves `a/right → c`. Right after the release, before the pointer moves, the label has no hole and nothing is pointed.
- **Cancelled and empty drags:** the same holds right after a drag cancelled by Escape mid-drag and after one released on the empty board (the connect menu is open then). The nine points of the label belong to the label, apart from its own edge's reconnect handles. Neither drag adds an edge.
- **Wheel pan:** hovering the dot, then a real wheel pan with the pointer still, leaves the label whole.
- **Alpha selected, over its covered right resize handle:**
  - the label is the element there, with the `ew-resize` cursor;
  - a drag resizes Alpha to 160, and Undo restores it;
  - a right-click opens the edge menu, whose Delete removes the edge and not Alpha, and Undo restores it;
  - a plain click selects the edge and resizes nothing.
- **Zoom 1.83 and 0.65 (off-band, set by one Ctrl+wheel each):**
  - just inside the drawn dot the label shows it, and just outside it does not;
  - a drag from just inside connects from Alpha's right side.
- **Stacked cards:** Lower's right dot sits under Upper, with the label "over the stack" over both.
  - The hit stack is checked to be label, then Upper, then Lower.
  - Hover shows no dot.
  - A click selects the edge and no card.
  - A right-click's Delete removes only the edge, and Undo restores it.
- **Two labels on one spot** (two edges between the same sides): the handle has both labels beneath it, with "second" on top and "first" first in the page. A double-click on the handle edits "second".
- **Dense board:** the timing above.

On f1879b0's `editing.ts` and `canvas.css` (same script, `PL_SURVEY=1`), 16 checks fail:
- hover display and resize cursor (round 2 passed the pointer through, so these new expectations fail);
- not whole after the drag, after Escape, after an empty release, and after the wheel;
- the resize-strip right-click (menu: Zoom to selection, Edit, Remove), its Undo, and the click;
- inside versus outside the drawn dot at both zooms, and the drag at 1.83;
- stacked cards: hole shown, Upper selected, Remove offered;
- the double-click edits "first".

On acf6ba7 all 88 pass.

Run through the gate after the fix:
- `tsc --noEmit` clean.
- Alone, each passing: `test-s1208-pl` (88), `test-r26-fixes`, `test-r26-bugs`, `test-canvas-edge-controls`, `test-canvas-edge-menu`, `test-canvas-board-menu`, `test-canvas-edges`, `test-canvas-edge-hover`, `test-canvas-hit-area`, `test-canvas-editing`, `test-r24-bugs`, `test-canvas-edge-titles`, `test-canvas-hover`, `test-canvas-groups`.
- One run of `test-s1208-pl` under load average about 25 saw the edge toolbar on frame 2. The next run passed, as did the final one.
- Full `npm test` (through the gate, at load average about 12):
  - The chain stopped at `test-tabs.mjs`, "tab strip (T1)" (drag reorder 787 ms under load). Rerun alone, it passed.
  - I then ran the 102 commands after it (`test` and `posttest`) in order, under one gate hold. 96 pass, including `test-s1208-pl`.
  - Of the six that failed:
    - `vitest run` failed only because the loop ran it outside npm's PATH ("vitest: command not found"). Run as `npx vitest run`: 134 files, 2,057 tests pass.
    - `test-canvas-cards` ("Six on-screen link cards load a frame", a 1 s wait) passed 48 of 48 when rerun alone. It also passed in round 2's chain.
    - The other four are the known environment failures (see Tests): `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math`.
- Tracked screenshots the runs rewrote were restored.

Merge note (from FIX_r3): `rebuild/app/package.json` conflicts with local main 0163ba8 in the `test` chain. Main adds `test-property-links.mjs`, this branch adds `test-s1208-pl.mjs`, and both should stay. Not merged here.

## Net line change (1a9b644..HEAD, not counting this notes file)
App code:
- `pane.ts` +1/−17
- `editing.ts` +79/−12
- `canvas.css` +14/−6
- `motion.css` −14
- `noteView.css` −7
- `theme.css` −2

That is net +36 lines of app code.

Tests:
- `test-s1208-pl.mjs` +499
- `test-r26-fixes.mjs` +5/−2
- `package.json` +1/−1

Total 599 insertions, 61 deletions.
