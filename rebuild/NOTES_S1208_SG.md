# S1208 SG: canvas zoom to fit in a split leaves room for the controls

Brief: `rebuild/S1208_SG_TASK.md`. Branch `rebuild/s1208-sg` from local main dbcbdbf.

## The problem

This is SB finding 7. Open `Notes/Week board.canvas` in the right half of a split: the image card at the board's top right sits under the zoom and undo buttons.

The cause is in `fit()` (`canvas/navigation.ts`):
- It frames the bounds with 5% room on each side of the pane, the same as Obsidian.
- The controls column takes the pane's right 40px (8px inset, 32px buttons), from y 8 to about 340.
- 5% of a pane narrower than about 880px is less than 40px. A card at the top right of the bounds then lands under the column.

## Obsidian

There is no network, so I used the observation round 23 saved from Obsidian 1.14.4: `round23-shots/obsidian-partb-fit.png` and `obsidian-observations.txt`.
- Obsidian's zoom to fit uses the same full-pane 5% framing.
- In that 936px pane, the fitted group ends at x 1237 and the controls start at 1239. It clears them by 2px only because of the pane's width.
- So Obsidian does not reserve room for the controls. A narrower Obsidian pane would cover the corner the same way.

Grove keeps Obsidian's framing wherever it already clears the column. It moves the board only when the column would cover it, as the brief asks. No Obsidian code or assets were used.

## Change

`canvas/navigation.ts` `fit()`, +57 −6 (and `view.ts` passes the cards to it, +3 −3):
- It computes Obsidian's fit first.
- If a card, or a group's label, in that framing would be under the controls column, it fits the bounds into the room left of the column instead, centred there and 8px clear. Each card's fitted rectangle is tested (review r1; the first version tested the bounds' rectangle), and so is each group label's (review r2).
- If a label still reaches past that room (a label can run past its group's right edge), the board moves further left until the label is 8px clear (review r2).
- The board never moves past the pane's left edge. If even the minimum zoom (1/16) leaves the board wider than the room, it moves left until its left edge meets the pane's. That clears the column when it can and covers less of the board when it can't. Nothing is cut off (reviews r1 and r2).
- It never moves a card or label from the strip right of the column (between the column and the pane's edge) under the column (review r3).
- Each candidate framing is scored by the area the column covers. A candidate is taken only if it covers nothing that Obsidian's framing left clear, and covers less in total than Obsidian's framing. Otherwise Obsidian's framing stays (review r3).
- The candidates are the centred-in-the-room shift and every shift where a nearby card's or label's edge meets one of the column's edges, up to the pane's left-edge cap. The covered area only changes slope at those shifts, so the least-covering shift is among them (review r4).
- The column's edges are read unrounded, in the pane's own coordinates, so a fractional pane width (a split at 200.25px) is measured as drawn (review r4).
- Only an item whose rectangle actually intersects the column (both horizontal edges and both vertical edges) moves the board. An item already clear on the right does not (review r3).
- The same fit serves:
  - opening a board, and the first fit after a resize with no saved view;
  - the Zoom to fit button and Shift+1;
  - Zoom to selection (Shift+2).
- The fit stays instant: one draw with no glide. The wheel and pinch glide are untouched.
- It reads the controls column's offset only when a fit runs, never per frame.
- While presenting, the controls are hidden (`offsetWidth` 0), so presenting keeps its own fit.
- No file format change: a fit writes nothing (`cmp` shows the real-app vault's `Week board.canvas` unchanged).

## Before / after

**Headless:** `scripts/test-s1208-sg.mjs`, 1280×900. SB's board geometry, split with Ctrl+P "Split right", right half. The figures are from runs of that test on dbcbdbf and on this branch.

| Right half | dbcbdbf | SG |
| --- | --- | --- |
| Opening, 468px pane | image card 21px under the column | clear, 27px gap |
| Zoom to fit button (real click) | image under the column | clear, same framing as opening |
| Shift+1 | image under the column | clear, same as the button |
| Divider dragged, 292px pane, Zoom to fit | image under the column | clear |

Review r1 cases (the same test, on 5e2eb4c and on r1):

| Right half | 5e2eb4c | r1 |
| --- | --- | --- |
| `Corner.canvas`: cards at the top left and bottom right; only the empty top-right corner of the bounds reaches under the column | board shrunk and moved left for nothing | Obsidian's framing, unchanged, on opening, the button and Shift+1 |
| `Floor.canvas`: one 2800×9000 card, 200px pane (the minimum), clamped at 1/16 | card moved 21.6px left: cut off on the left and still under the column | Obsidian's framing: inside the pane (r2 changes this, below) |

Review r2 cases (the same test, on e6c51ae and on r2):

| Right half | e6c51ae | r2 |
| --- | --- | --- |
| `Label.canvas`: a 50px group 16px below the column, its label "Weekly review" running past the group's right edge into the column; no card level with the column | label 60.9px under the column | label 8px clear, on opening, the button and Shift+1 |
| `Reach.canvas` (the reviewer's case): a 2370×200 card at the top, a 400×200 card at 2400,8800, 200px pane | top card 5px under the column (Obsidian's framing at 6.5%) | at 1/16, the board's left edge at the pane's: top card 9.9px clear, both cards inside |
| `Floor.canvas` | Obsidian's framing at 6.5%: card right at 1270.9, the column starts at 1240 | at 1/16, left edge at the pane's: card right at 1255, still under the column (it can't clear) but less, and inside |

**Real app:** the RW debug binary with this worktree's Vite, in a private headless sway at 1600×1000, on a copy of SB's vault in `/tmp/grove-s1208-sg-vault`. The shots are in `rebuild/s1208-sg-shots/`.
- **Before (dbcbdbf):**
  - `before-split-open.png`: the right half's image card is at x 1435–1571, under the column at x 1558–1590.
  - `before-zoom-to-fit.png`: Zoom to fit in the left half puts its image at x 807–943, under that half's column (931–963).
- **After (SG):**
  - `after-split-open.png`: the right half's image card ends at x 1523, 35px clear of the column.
  - `after-zoom-to-fit.png`: Zoom to fit in the left half; the image card ends at x 895, 36px clear.
  - `after-shift1.png`: the right half panned away and then Shift+1 gives the same framing as on opening. The cards show as titles because the narrow fit before it had switched title mode on, and the existing 45–55% hysteresis keeps it on at this zoom.
  - `after-narrow-split.png`: the divider was dragged so the right half is 350px, then Zoom to fit. The fitted board sits below the column (the image card's top is at y 447, the column ends at 420). Nothing is covered, so Obsidian's framing is kept.

The session was stopped afterwards: sway, the app and Vite are down, and :1440 is free.

## Tests

- `test-s1208-sg.mjs` (added to `npm test` after `test-s1208-sd`), 32 checks after review r1, real input only:
  - palette split, a wheel pan, a click on Zoom to fit, real Shift+1, and a dragged divider;
  - no card under the controls and every card inside the pane on opening, on the button, on Shift+1 and in the narrow split;
  - the fit is instant (the transform is unchanged 300 ms later);
  - the board still uses the room (a gap of 8–60px to the column);
  - the corner and floor boards of review r1, and the label and reach boards of review r2 (below).
- **On dbcbdbf** (`CHECK_SOFT=1`), 4 checks fail: opening, the button, Shift+1 and the narrow split each leave the image card under the controls.
- **On this branch:** all pass. `test-canvas-navigation` still passes, including "Opening fit uses observed 10% extent padding and actual bounds". Its wide pane clears the column, so Obsidian's framing is unchanged there.
- tsc is clean.
- Full `npm test` (through `gheavy`): 124 of 128 commands passed; vitest 141 files, 2204 tests. The 4 failures are `test-r27a`, `test-r27g`, `test-canvas-notes` (`@codemirror/state` module specifier) and `test-math`. Each also fails, with the same assertion, on a dbcbdbf export run alone.

## Net lines

Against dbcbdbf, after review r1:
- Product: `navigation.ts` +57 −6, `view.ts` +3 −3.
- Test: +331, and package.json +1 −1.
- Shots: six PNGs, 520 KB.

## Known gaps

- A board narrower than the pane, framed by its height, is refit only if its bounds actually reach under the column.
- The left half of a split keeps the view it had before the split, as Grove did before on resize (there is no refit once a view exists). Zoom to fit, or Shift+1, applies the new framing.
- Shift+1 acts on the focused board. A wheel over the other half does not move the focus there; that is unchanged.
- At the minimum zoom, in a pane too narrow for the board even at 1/16, a card can stay under the column. The board is then against the pane's left edge, or as far left as the strip right of the column allows, without being cut off.
- The guarantee is summed per-item coverage: a framing is taken only if the sum, over cards and labels, of each one's area under the column drops, and nothing clear becomes covered. Two overlapping items count twice. So a lower sum can mean more distinct board area behind the column (the reviewer's example: 55 to 45px² summed, 35 to 45px² distinct), and one already-covered item can end up more covered to clear another.
- Card edges are projected from the canvas file's numbers, while the column's edges come from CSS layout. The browser lays cards out on a 1/64px grid in board units before the zoom, so a rendered edge can differ from the modeled one by under 1/64px times the zoom. That is at most 0.016 CSS px for Zoom to fit (zoom ≤ 1) and 0.031 px for Zoom to selection (≤ 2); the reviewer's 1/128-unit case at 1/16 is 0.0005 px. A card modeled as just touching the column can be that far under it, far below a device pixel. Overlaps under 1e-6px count as none.
- A label's width is rounded up to the next 1/64px, so a label that exactly touches the column can count as under it and move the board. The difference is under 0.016px.
- Cost: only items the column can reach (level with it, within the cap's reach) are scored, at up to 5 shifts each plus three; duplicate shifts are dropped, and scoring stops at the first shift that covers nothing (the normal case, the first one tried). When nothing can clear, it is n distinct shifts × n items for n such items. That is a strip the cap plus 34px wide and the column's height, at the fitted zoom; the existing fixtures have at most three.
- The shifts are scored at the room's fit zoom only (from no shift up to the cap). The Obsidian zoom is kept only as the unshifted framing.
- The fit sizes the board by its cards' bounds; a label that runs past them moves the board left but doesn't shrink it. A label wider than the room itself can't clear the column; the board stops at the pane's left edge.
- The label's width is measured with canvas `measureText` in the board's font, on the text as `white-space: nowrap` renders it, rounded up to the 1/64px layout unit, because a culled card's label is not laid out. A label with a different font (a theme's snippet) can be off by its difference.

## Review r1 fixes (FIX_SG_r1.md)

**BLOCKER: the zoom floor defeated the reserved room** (`navigation.ts` `fit()`).
- 5e2eb4c always shifted the board by half the reserved strip once it fit the room. When the clamp to 1/16 kept the board wider than the room, the shift pushed it off the left of the pane and it was still under the column. The review's example: 200px pane, one 2800-unit card, x 12.5–187.5 became −11.5–163.5.
- Now the room is reserved only when the board, at the room's fit, is no wider than the room (`w * fitIn(room) <= room`). Then it both clears the column and stays inside the pane.
- Otherwise there is no placement that does both: the board at 1/16 is wider than the room, so it cannot sit left of the column. The old full-pane framing is kept, which stays inside the pane and is never worse than before SG.
- Regression: `Floor.canvas` (a 2800×9000 card) in the right half, divider dragged to the 200px minimum. A real click on Zoom to fit and a real Shift+1, each after a wheel pan: the card must be inside the pane and at Obsidian's position. On 5e2eb4c, 4 checks fail: the card is outside on the left (left 1067.5 against 1089.1 expected; the pane starts at 1080). On r1 they pass.

**SHOULD-FIX: test the cards, not the bounds.**
- `fit()` now gets the cards (`loaded(bounds, nodes)` from `view.ts`, and the selection for Zoom to selection). It reserves the strip only if a card's fitted rectangle overlaps the column's rectangle.
- Regression: `Corner.canvas`, with a card at 0,0 and one at 600,1000 (both 400×200), in the 468px right half. The test first checks that the bounds do reach under the column in Obsidian's framing. Then opening, Zoom to fit and Shift+1 must keep Obsidian's framing. On 5e2eb4c, 2 checks fail (opening and the button refit the board). On r1 they pass.
- This removes the first known gap of the first version.

**NIT: the clearance and the unchanged framing.**
- The 468px split now checks that the image card is at least 8px clear of the column (27px measured), and not more than 60px (the board still uses the room).
- The test also checks that Obsidian's framing would have put it under the column, so the move was needed.
- The corner and floor cases check that the framing is exactly Obsidian's (the cards' left and top within 1px of the full-pane fit) where no card meets the column, or where the floor makes clearing impossible.

**Integration note, not resolved:** `package.json` conflicts with main e9cb453 on the `npm test` line. This branch appends `test-s1208-sg` after `test-s1208-sd`. The merge needs both sides' commands kept.

**Results after r1:**
- tsc is clean.
- `test-s1208-sg`: 32 of 32 pass.
- `test-canvas-navigation` passes.
- The same test on a 5e2eb4c export fails 6 checks: corner 2, floor 4.
- Full `npm test` (through `gheavy`): 124 of 128 commands passed; vitest 141 files, 2204 tests. The same 4 failures as before (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`), each also failing on dbcbdbf.

## Review r2 fixes (FIX_SG_r2.md)

**BLOCKER: the zoom floor left avoidable overlap** (`navigation.ts` `fit()`).
- r1 kept Obsidian's framing whenever the board at the room's fit was wider than the room. In the reviewer's case, a left shift inside the pane would have cleared the column, but r1 left the top card under it.
- Now, once a card or label is under the column, the board takes the room's fit (1/16 at the floor). It shifts left to centre in the room, or further for a label, but never past the point where its left edge meets the pane's. One formula covers every case:
  `shift = min(max(0, (width − w·scale)/2), max((width − room)/2, reach − room))`.
  - When the board fits the room, that is the r1/5e2eb4c reserved fit, unchanged.
  - At the floor, it is the largest shift that keeps every card inside the pane.
  - It is never worse than the old framing: the board is never cut off, the zoom is never larger, and it moves only away from the column.
- Regressions, 200px split, real click on Zoom to fit and real Shift+1, each after a wheel pan:
  - `Reach.canvas` (the reviewer's case): no card under the column, both inside, top card ≥ 8px clear at 1/16 (9.9px). On e6c51ae, 4 checks fail (top card 5px under).
  - `Floor.canvas`: a 175px card cannot clear a 152px room. Its left edge is now at the pane's, inside, and it reaches 15.9px less far under the column than Obsidian's framing. On e6c51ae, 4 checks fail (it kept Obsidian's framing).

**SHOULD-FIX: group labels count.**
- `fit()` now also tests each group label's rectangle against the column, as `canvas.css` places it:
  - at the group card's left edge, 3px above it (`bottom: calc(100% + 4px)` against the padding box, inside the card's 1px border);
  - 30.5 board units tall (22.5px text, 4px padding top and bottom);
  - its text width plus 16px;
  - scaled up from its corner to about 14px on screen when zoomed out (the same band step as the label's `--canvas-inverse-scale`).
- The text is measured with `measureText` in the board's font, rounded up, because a culled card's label is not laid out.
- Edges, arrows and edge labels keep their framing, as asked.
- Regression, real input: `Label.canvas`, written once the 468px right pane is measured. A 50px group's top is 16px below the column's bottom, so the group is clear but its label "Weekly review" overlaps the column and runs past the group's right edge. Preconditions: 100% zoom in both framings, the label under the column in Obsidian's framing, no card under it.
  - Opening, Zoom to fit and Shift+1 each leave the label ≥ 8px clear (8.1px), with every card inside and none under.
  - On e6c51ae, 3 checks fail: the label is 60.9px under.

**NIT: unchanged framing compares the zoom.**
- `isPlain` now also requires the world's scale to equal Obsidian's fit scale (within 0.1%).
- The corner Shift+1 assertion checks `isPlain` and no card under on its own, not only that it matches the opening transform.

**Integration note, not resolved:** `package.json` still conflicts with main e9cb453 on the `npm test` line (keep both sides' commands).

**Results after r2:**
- tsc is clean.
- `test-s1208-sg`: 55 of 55 pass.
- The same test on an e6c51ae export fails 11 checks: label 3, floor 4, reach 4.
- Full `npm test` (through `gheavy`): 123 of 128 commands passed; vitest 141 files, 2204 tests. `test-canvas-navigation` passes. The same 4 failures as before (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`), each also failing on dbcbdbf, plus `test-bases-card-links` ("List embedded: a notice when the found note cannot be loaded"), the timing race noted in SC. Rerun alone, it passed.

## Review r3 fixes (FIX_SG_r3.md)

**BLOCKER: the largest left shift could newly cover a card** (`navigation.ts` `fit()`).
- In r2, the shift was chosen from right edges alone. In the reviewer's case, a 5px shift clears `near`, but it moves `strip` from the strip right of the column (x 193–195, the column ends at 192) under the column.
- Now `fit()` builds every card's and group label's rectangle at a zoom, in one order at every zoom. It measures how much of each rectangle the column covers, intersecting both horizontal edges and both vertical edges.
- Once something is under the column in Obsidian's framing, it tries two shifts at the room's fit:
  - `most`: centred in the room, or further left for a label, capped at the pane's left edge (the r2 shift). Only items whose left edge is left of the column's right edge count for the reach.
  - `safe`: `most`, capped where the nearest item level with the column in the strip right of it would reach the column.
- A candidate is taken only if no item it covers was clear in Obsidian's framing, and the total area it covers is less than Obsidian's. Otherwise Obsidian's framing stays. So the fit never covers anything new, never cuts the board off on the left (the cap), and is never worse than the old framing.
- The reviewer's case: `most` (5px) would cover `strip` and is rejected. `safe` (1px) keeps `strip` clear and covers 4px of `near` instead of 5px, so it is taken. `near` cannot clear without covering `strip`.
- Regression `Side.canvas` (the reviewer's three cards), in the 200px split, with a real click on Zoom to fit and a real Shift+1, each after a wheel pan:
  - preconditions in Obsidian's framing: 1/16, only `near` under the column, `strip` level with the column and right of it;
  - after each fit: `strip` is not under the column and still right of it, only `near` can be under, every card is inside, and `near` reaches less far under than in Obsidian's framing (right 1244 against 1245);
  - on 66baebc, 4 checks fail (`strip` under the column).

**SHOULD-FIX: the first test intersects both horizontal edges.**
- The trigger is the covered area in Obsidian's framing, so an item clear on the right of the column (or on its left) no longer moves the board.
- The reach for the room's fit counts only items not already right of the column.
- Regression `Strip.canvas` (the reviewer's board without `near`): Zoom to fit and Shift+1 keep Obsidian's framing (`isPlain`, zoom included), with nothing under the column. On 66baebc, 2 checks fail (the board moved and `strip` went under the column).

**NIT:** the test's header now describes r1, r2 and r3 as they are. At the floor the board moves left until its left edge meets the pane's (Floor), and nothing in the strip moves under the column (Side, Strip).

**Integration note, not resolved:** `package.json` still conflicts with main e9cb453 on the `npm test` line (keep both sides' commands).

**Results after r3:**
- tsc is clean.
- `test-s1208-sg`: 65 of 65 pass.
- `test-canvas-navigation` passes.
- The same test on a 66baebc export fails 6 checks: Side 4, Strip 2.
- Full `npm test` (through `gheavy`): 124 of 128 commands passed; vitest 141 files, 2204 tests. `test-canvas-navigation` passes. The same 4 failures as before (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`), each also failing on dbcbdbf. The scratch runner was rebuilt after a reboot cleared /tmp, and its first pass ran vitest without npm's `node_modules/.bin` on the PATH ("vitest: command not found"). vitest was then run alone (`npx vitest run`) and passed.

## Review r4 fixes (FIX_SG_r4.md)

**BLOCKER: rounded column edges** (`navigation.ts` `fit()`).
- `fit()` read the column from `offsetLeft`/`offsetTop`, which round. A split's pane can be 200.25px wide (the ResizeObserver gives the unrounded width), so the column there is at x 158.25–192.25 while the code used 158–192.
- It now reads `controls.getBoundingClientRect()` against `el.getBoundingClientRect()` (less the pane's border). These are the pane's own coordinates, unrounded, the same frame as the fitted transform.
- An edge that only touches the column covers nothing: overlaps under 1e-6px are ignored, so a shift that puts an edge exactly on the column's edge isn't counted as a cover by floating-point error.
- Regression: in the test, the right pane is dragged to its 200px minimum, then 0.25px back (CDP mouse events take fractional x). That gives a 200.25px pane with the column at x 158.25–192.25 in it. The test checks both widths are fractional.
  - Side again, real Zoom to fit click and real Shift+1: `strip` stays right of the real column (its left edge lands exactly on the column's right edge), and `near` is less under than in Obsidian's framing.
  - On 8144795, 2 checks fail: `strip` lands 0.25px under the column (left 1271.75 against 1272).
- Note on the reviewer's geometry: the column is 34px wide (32px buttons plus their 1px borders), at x 158–192 in a 200px pane, not 160–192. The fixtures that depend on it are placed from the measured column.

**SHOULD-FIX 1: the least-covering shift between the candidates.**
- The covered area is piecewise linear in the shift. It changes slope only where a card's or label's edge meets one of the column's edges.
- Scored shifts:
  - the centred-in-the-room shift first (so the normal case is unchanged);
  - for each nearby item, the shifts that put its right edge on the room's edge, or on either of the column's edges, and its left edge on either of the column's edges;
  - the pane's left-edge cap.
- Only "nearby" items are scored: level with the column, right of its left edge, and within the cap's reach of its right edge. That is a handful in practice: a strip the cap plus 34px wide and the column's height. So the fit stays one pass with no search loop.
- A shift is taken only if it covers less in total than Obsidian's framing and covers nothing that framing left clear, as in r3.
- Regression `Mid.canvas` (the reviewer's case, `a` placed from the measured column so it is 2px under, `b` 1px under), 200px pane, real Zoom to fit and Shift+1:
  - Obsidian's framing covers 28px²;
  - the full 5px shift would cover 32px² (`b` fully under);
  - the fit takes the 2px shift: `a` is clear, every card is inside, and the cover is 24px²;
  - on 8144795, 2 checks fail (it kept 28px²).

**SHOULD-FIX 2: label text as rendered.**
- The label is measured on its text as `white-space: nowrap` renders it: runs of spaces, tabs and newlines collapse to one space, and white space at both ends is dropped.
- The width is rounded up to the 1/64px layout unit instead of a whole pixel, so a tight boundary isn't overstated by up to 1px.
- Regression `Padded.canvas`, in the 468px pane:
  - setup: the label `"   Weekly   review   "`, with its group placed (from the rendered width of "Weekly review" on the label board) so that at 100% the rendered label ends 2px left of the column, level with it;
  - precondition: it renders exactly as wide as "Weekly review", 2.00px clear;
  - opening, Zoom to fit and Shift+1 keep Obsidian's framing, with the label 2.00px clear;
  - on 8144795, 4 checks fail (the precondition and the three framings): the raw string's spaces registered an overlap and moved the board, and the label ended 55px clear.

**Integration note, not resolved:** `package.json` still conflicts with main e9cb453 on the `npm test` line (keep both sides' commands).

**Results after r4:**
- tsc is clean.
- `test-s1208-sg`: 83 of 83 pass.
- `test-canvas-navigation` passes.
- The same test on an 8144795 export fails 8 checks: Padded 4, Mid 2, fractional Side 2. That run also failed the padded board's setup check, through a test bug fixed afterwards; it reads the same on both trees.
- Full `npm test` (through `gheavy`, vitest with npm's PATH): 124 of 128 commands passed; vitest 141 files, 2204 tests. `test-s1208-sg` (83 checks) and `test-canvas-navigation` pass. The same 4 failures as before (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`), each also failing on dbcbdbf.

## Review r5 fixes (FIX_SG_r5.md)

Kept small, as asked: the visible items are fixed, and the sub-pixel ones are measured and written down under Known gaps.

**BLOCKER: card edges from the file, column edges from layout.** Documented, no code.
- Chromium lays each card's `left`/`width` out on a 1/64px grid in board units, before the zoom transform. So a rendered card edge is within 1/64px × zoom of the modeled one.
- The fit zooms to at most 1 (Zoom to fit) or 2 (Zoom to selection). The worst case is therefore 0.016 or 0.031 CSS px, and the reviewer's case is 0.0005px. That is far below a device pixel, even at 2× DPR (0.5 CSS px).
- No visible case exists. Making the check conservative would move boards whose cards only touch the column, a visible change made for an invisible one.
- The 1e-6px cutoff is of the same order and also stays.

**SHOULD-FIX 1: no-break spaces.**
- The label text is now collapsed as nowrap does (runs of space, tab, newline, form feed and return become one space), and only that collapsed space is dropped at each end (`/^ | $/`). JavaScript's `.trim()`, which also removed NBSPs that CSS renders, is gone.
- Regression `Nbsp.canvas` (468px pane, real input), the padded board's geometry with the label `"Weekly review"` plus three trailing NBSPs:
  - the rendered label is 195.48px wide against 177.94px without them, so in Obsidian's framing it alone would run under the column;
  - opening, Zoom to fit and Shift+1 move the board until the label is 9.5px clear;
  - on f8011d9, 3 checks fail (the label is 15.5px under the column).
- The 1/64px round-up is noted as a gap (under 0.016px; it can count an exact contact as an overlap).

**SHOULD-FIX 2: no shift at the fitted zoom.** `0` is now a scored candidate with the cap and the edge contacts, so when the room's zoom alone covers less, it can be kept unshifted.

**SHOULD-FIX 3: cost.**
- Candidate shifts are deduplicated (a `Set`; the centred shift stays first).
- Scoring stops at the first shift that covers nothing. That is the normal case, and since the first shift tried is the centred one, it ends after one pass.
- The quadratic case (n distinct shifts × n items) only arises when nothing can clear, among the items the column can reach. The bound is in Known gaps; no sweep was added.

**SHOULD-FIX 4: summed coverage.** No rework. The guarantee is stated in Known gaps as summed per-item coverage, with the reviewer's example (summed 55 to 45px², distinct 35 to 45px²).

**Integration note, not resolved:** `package.json` still conflicts with main e9cb453 on the `npm test` line (keep both sides' commands).

**Results after r5:**
- tsc is clean.
- `test-s1208-sg`: 91 of 91 pass.
- `test-canvas-navigation` passes.
- The same test on an f8011d9 export fails 3 checks (Nbsp).
- Full `npm test` (through `gheavy`): 124 of 128 commands passed; vitest 141 files, 2204 tests. `test-s1208-sg` (91 checks) and `test-canvas-navigation` pass. The same 4 failures as before (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`), each also failing on dbcbdbf.
