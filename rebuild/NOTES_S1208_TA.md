# S1208 TA notes: thirteenth real-app day

Branch `rebuild/s1208-ta`, from main 78f0527b (SV merged). The findings, ranked and compared with Obsidian, are in
`S1208_TA_FINDINGS.md`.

## How the day was run

- The debug binary `/mnt/build/cargo/grove-s1208-sv/debug/grove` (main has no Rust change since SV's build:
  `git diff aecca256 78f0527b -- src-tauri` is empty), its frontend served by Vite from this worktree on port 1490,
  so the app ran 78f0527b's code and, later, the fixes as they were made (Vite reloads on save).
- A private headless sway (`scripts/rw-day/session.sh up` with `ROUND=ta`; socket under `/tmp/grove-s1208-ta-run`),
  the app, `wtype`/vinput and `grim` only on that socket. Real keys, clicks, right-clicks, drags and wheel through
  `scripts/rw-day/in.sh`; screenshots in `/tmp/grove-s1208-ta-shots`.
- Vault `/tmp/grove-s1208-ta-vault` from `node scripts/sb-day-vault.mjs /tmp/grove-s1208-ta-vault 2026-12-22`, with a
  pristine copy beside it for diffs.

## What was found and fixed

| # | Kind | State |
|---|---|---|
| 1 | Data loss | An explorer rename dropped by a tree redraw (a file added elsewhere); once its keys replaced the open note's text. **Logged, not fixed:** SZ has an uncommitted fix for the same cause in the same lines (`sidebar.ts` `render()`, `dom.ts` `editInPlace`). |
| 2 | Broken daily flow (SN 5) | `[[` in a Canvas text card showed a sliver of the menu. **Fixed.** |
| 3 | Rough spot (SN 7) | Long rows in a narrow `[[` menu were cut at the menu's edge. **Fixed** (wrap, as Obsidian). |
| 4 | Rough spot | A narrow pane scrolls sideways while its `[[` menu is open. **Logged** (cause and a one-line fix in the findings; `wikilinkComplete.ts` is SZ's). |
| 5 | Rough spot | The left sidebar's collapsed state is not restored on restart. **Logged** (`main.ts` is RY's). |
| 6, 7 | Rough spots | A text card cuts a wrapped line at its edge; a selected edge's toolbar over a card's text. Left as is. |
| SN 6 | — | Not reproduced: fixed on main by SQ. |

## Changes

| File | Lines | What |
|---|---|---|
| `src/canvas/cards.ts` | +13 −3 | **2.** `editTextCard` gives the card's editor `tooltips({ parent })`: a small `.cm-editor.canvas-card-menus` box on the page (`document.body`), outside the card that clips and the board's transform; it is removed when editing ends. It keeps the `.cm-editor` class so the menu's own styles (`.cm-editor .cm-tooltip.cm-link-suggest …`) apply unchanged, and it lies outside `.canvas-view`, so the board's wheel, double-click and pointer handlers leave the menu alone. A `MutationObserver` on the style of the card and its ancestors up to the board calls CodeMirror's `repositionTooltips`, so the menu follows a pan, a zoom or a drag. A press on the menu no longer ends the card's editing (the document `pointerdown` that ends it skips the menu box). |
| `src/styles/canvas.css` | +2 | **2.** The menu box is a zero-size point at the page's top left. (The width rule was added in review r1, below.) |
| `src/styles/editor.css` | +13 | **3.** An option's name in the `[[` menu may wrap inside its row; a heading or alias row (one-line height) ends it in an ellipsis. |
| `scripts/test-s1208-ta.mjs` | +137 (new) | The regression test (below). |
| `scripts/test-table-links.mjs` | +5 −4 | RZ's plain-card Escape checks look for the card's menu where it is now drawn (`.canvas-card-menus`), not inside the card; what they check is unchanged. |
| `package.json` | +1 −1 | The test runs after `test-s1208-sv.mjs` in `npm test`. |

App code: +28 −3, a net +25 lines. No new packages or crates, no Rust change.

- Menus open at once, with no animation (the card's menu is the same menu, drawn elsewhere).
- Files stay in Obsidian's formats: a card's text is saved in JSON Canvas as typed.
- Stayed out of SZ (hover previews, footnotes, `[[` completion logic: `wikilinkComplete.ts` untouched), SY (tables:
  a table cell's menu in a card is drawn where it was, RZ's cell rules unchanged), SX, RY (`main.ts`, `bases/cells.ts`,
  `vaultWrite.ts`, `vaultRoot.ts`, `quitFlush.ts` untouched), SF.

## Regression tests

`scripts/test-s1208-ta.mjs` drives the mock vault with real CDP double-clicks, clicks, keys and wheel. Every check runs
and is reported; the script fails if any check failed.

| Part | Checks | On the fix | On 78f0527b |
|---|---|---|---|
| 1. Canvas card `[[` menu | a new 250×60 text card, `Sprint idea: [[Grove la` typed key by key; options a person can see (what `elementFromPoint` hits at each option's middle); the menu outside the card, at full size; a wheel pan moves card and menu together; the wheel over the menu scrolls its list, not the board; a click on an option links it and keeps the card editing; Escape closes the menu, then the card; nothing left behind; the `.canvas` saved with the link | 14/14 pass; 6 of 10 options seen | 7 fail: 0 of 10 options seen, menu inside the card, the wheel does not scroll it, no option to click (so no link and the menu stays), the first Escape ends the card instead of the menu, the link not saved |
| 2. Narrow-split `[[` menu | a 760px window, split right (208px pane): `[[2026-11-11 Grove`; every option's name inside its row; the two long names on two lines | 4/4 pass; both names on 2 lines | 2 fail: both names cut at the menu's edge, on 1 line |

On 78f0527b the script ends with "9 check(s) failed" (files swapped in from `git show 78f0527b:…`, then put back).

## Full suite

Every command of `npm test` and `posttest` (147), each run on its own through `gheavy` so that one failure does not stop
the rest:

- 140 passed at once.
- `vitest run` stopped at once on the runner's PATH (exit 127); `npx vitest run` then passed: 150 files, 2338 tests.
- `test-table-links.mjs` failed at "the menu opens in the plain card": its selector looked for the card's menu inside
  the card. With the selector updated (above) it passes in full.
- `test-bases-card-links.mjs` failed once and passed on its rerun (known flaky).
- `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math` failed, as they do on main (known).
- `tsc --noEmit`: no errors. The screenshots the suite rewrote were restored (`git checkout -- rebuild/round*-shots`).

## Re-checked in the real app

- **2.** On the TA vault: double-click the board, type `Idea: [[Grove la` key by key: the whole menu over the board
  (opening upward where there was no room below), at full size. The wheel over it scrolled the list, a click on
  "2026-12-11 Grove launch sync 70" linked it and the card stayed in editing; ` [[Bayes`, Escape closed the menu,
  Escape again ended the card; the `.canvas` on disk held `Idea: [[2026-12-11 Grove launch sync 70]] [[Bayes]]`. At
  a zoomed-out board the menu opened full size under the small card; a wheel pan of the board moved the card and the
  menu together (after the `repositionTooltips` change; before it the menu stayed put, which is why it was added);
  Enter then saved `[[Habit loops]]`.
- **3.** In the ~270px left pane, `[[2026-11-11 Grove`: "2026-11-11 Grove launch sync 100" and "… sync 40" each on two
  lines, told apart; nothing cut at the menu's edge.

## Left for later (with steps in the findings)

- 1 (SZ's fix, in progress): check the cases listed in the findings once it lands.
- 4 (SZ's area): bound the menu by the editor scroller's client right, not the pane's.
- 5 (RY's `main.ts`): save and restore the left dock's collapsed state with the right one's.
- 6, 7: small Canvas layout points, left as is.
- Seen once, not chased: after the app sat idle about 25 minutes in the private sway (waiting for the gate), its
  screenshots showed a stale frame for a minute, and one typed line ("Final check …") reached no file (the double-click
  before it did make a card). A minute later everything responded and the same steps worked. Probably the headless
  session's frame pacing after a long idle, not Grove; if it shows up again, record `grim` against an on-screen clock.

## Review r1 fixes

Review r1 of 1a6c7c44: FAIL with one SHOULD-FIX and one NIT.

**1. The card menu's width still followed the board's zoom.** `wikilinkComplete.ts` works out the menu's room in the
editor's zoomed pixels and writes it on the menu (`--link-menu-room`), which was right while the menu was zoomed with
the card. The detached menu is not zoomed, so in a 208px pane it was 408px wide at 0.5x (past the pane) and 96px at 2x
(names wrapped for nothing).

- `src/canvas/cards.ts`: the menu box carries the pane's real width less the usual 8px margin (`--canvas-menu-room`),
  kept by a `ResizeObserver` on the pane, which also places the menu again when the pane is resized.
- `src/styles/canvas.css`: in that box only, `--link-menu-room` is that width. `!important` is needed to win over the
  value written on the menu itself. `wikilinkComplete.ts` (SZ's) is untouched, and a table cell's menu in a card, which
  is still zoomed with the card, keeps its own scaled room.
- Correction to r1's text: the menu box was described as sitting in the pane (`.workspace-leaf-content`). Note and
  canvas panes have no such element, so it has been on `document.body` all along. That is the better place (the pane is
  its own stacking layer, so a tall menu could be covered by the pane below it), so the code now says it plainly and the
  dead lookup is gone. It is also why the pane's width is measured rather than taken from a container unit (`cqw`),
  which on the page would be the window's.

**Test:** `scripts/test-s1208-ta.mjs` part 3. In a narrow (208px) and a wide Canvas split, the board is zoomed by a real
Ctrl+wheel to 0.5x and 2x with the menu open: both edges inside the pane, the same width as at 1x, at its brackets and
against their line, an option reached by the pointer and clicked, the link saved. All pass on the fix. On 1a6c7c44's
`cards.ts` and `canvas.css` 4 checks fail: at 0.5x the menu runs 200px past the pane and is 408px wide instead of
200px; at 2x it is 96px (narrow split, instead of 200px) and 406px (wide split, instead of 438px).

**Real app:** in a ~270px canvas pane, the board zoomed out and then in with its buttons, `[[2026-11-11 Gr` typed in a new
card: the same width both times, inside the pane; at the large zoom a click on "… sync 40" linked it and the `.canvas`
held the link. The private session's input helper has no Ctrl+wheel, so zooming with the menu already open is
covered by the browser test only.

**2. NIT, unrecorded checks.** Run in the real app and recorded in the findings: renaming and moving a drawing and a
base with their links read back from disk, and the Graph's search, Tags and "Existing files only" filters. What was not
tried is marked unverified there.

**Runs** (through `gheavy`): `tsc --noEmit` 0 errors; `test-s1208-ta` and `test-table-links` pass; vitest 150 files, 2338
tests; and the 36 scripts that touch card editing or the link menu (the two above among them): 35 pass, and
`test-canvas-notes` fails with the same module-specifier error as before (known on main). The rest of `npm test` was not
run again for this fix. App code in this fix: +16 −6. Rewritten screenshots restored.
