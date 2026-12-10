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

`canvas/navigation.ts` `fit()`, +11 −2:
- It computes Obsidian's fit first.
- If the fitted bounds would reach under the controls column, it fits them into the room left of the column instead, 8px clear. The bounds' right edge is past the column's left edge, and their top is above the column's bottom.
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

- `test-s1208-sg.mjs` (added to `npm test` after `test-s1208-sd`), 18 checks, real input only:
  - palette split, a wheel pan, a click on Zoom to fit, real Shift+1, and a dragged divider;
  - no card under the controls and every card inside the pane on opening, on the button, on Shift+1 and in the narrow split;
  - the fit is instant (the transform is unchanged 300 ms later);
  - the board still uses the room (a gap of 0–60px to the column).
- **On dbcbdbf** (`CHECK_SOFT=1`), 4 checks fail: opening, the button, Shift+1 and the narrow split each leave the image card under the controls.
- **On this branch:** all pass. `test-canvas-navigation` still passes, including "Opening fit uses observed 10% extent padding and actual bounds". Its wide pane clears the column, so Obsidian's framing is unchanged there.
- tsc is clean.
- Full `npm test` (through `gheavy`): 124 of 128 commands passed; vitest 141 files, 2204 tests. The 4 failures are `test-r27a`, `test-r27g`, `test-canvas-notes` (`@codemirror/state` module specifier) and `test-math`. Each also fails, with the same assertion, on a dbcbdbf export run alone.

## Net lines

- Product: `navigation.ts` +11 −2.
- Test: +101, and package.json +1 −1.
- Shots: six PNGs, 520 KB.

## Known gaps

- Only the bounds' rectangle is tested against the column, not each card. Bounds with an empty top-right corner can be refit when no card is actually there. The board shrinks a little in that case and nothing is covered.
- A board narrower than the pane, framed by its height, is refit only if its bounds actually reach under the column.
- The left half of a split keeps the view it had before the split, as Grove did before on resize (there is no refit once a view exists). Zoom to fit, or Shift+1, applies the new framing.
- Shift+1 acts on the focused board. A wheel over the other half does not move the focus there; that is unchanged.
