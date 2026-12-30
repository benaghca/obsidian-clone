# S1208 TU notes: backlinks, tags, graph and navigation in a large vault

Branch `rebuild/s1208-tu`, from local main `434a098a`. The ranked findings, with steps, are in `S1208_TU_FINDINGS.md`.

## What changed

| What | Files | Details |
|---|---|---|
| Backlinks draws only what changed | `src/shell/sideView.ts` (`groupList`), `src/shell/backlinksView.ts` | Each note's group is kept with a key of everything it draws. An unchanged group is left in place, a changed one is replaced, and a long list is drawn about 120 rows a frame. Collapse results draws the rest first, so it takes in every group. The other buttons do not wait for it. |
| Unlinked mentions on a hub | `src/shell/backlinksView.ts` | The search is asked for 500 lines, then 2,000, 8,000 and so on, until there are more than 500 mentions or no more lines. Only mentions in a note's text that pass the filter count, not those in code, maths or links. A list cut at 500 is counted as `500+`. |
| Clicks, menu and preview on side panel rows | `src/shell/sideView.ts` (`bindRowMouse`), `backlinksView.ts`, `outgoingView.ts`, `bookmarksView.ts`; `menus` passed in from `main.ts`, `pane.ts`, `rightSidebar.ts` | Ctrl+click and middle click open a new tab, a right-click gives the file's menu, Ctrl+hover previews outgoing links and bookmarked files. |
| Enter with nonbreaking spaces | `src/editor/config.ts` | The 5 ms time limit is gone. The limit of 8 copies stays. A parse CodeMirror cut short may finish, for up to 100 ms. |
| The graph's first view | `src/graph/camera.ts` (`fitAll`), `src/graph/view.ts` | With no saved zoom (or one of exactly 1), the whole graph stays in view until it is panned, zoomed or a node is dragged. |

No Rust changed. No new crates or packages. No file format changed.

## Decisions

- **The Enter test was changed on purpose.** S1208 SE r7 had pinned the opposite: past the time limit, carets read the note as it is. That rule was the bug, since the same keys gave different text on a busy machine. The test now requires the full result with a clock that jumps a second at every reading, and with one 60 ms pause at each of 40 places. It is stricter than before.
- **Note texts are still read again on each refresh.** A cache by modification time was tried and taken out: typing with Unlinked mentions open had no hitch without it, and it could have shown old text.

## Before and after

Real app, 4,608 notes, hub with 1,006 backlinks, same steps. A hitch is a gap of more than 50 ms between frames.

| Step | Before | After |
|---|---|---|
| Open Backlinks on the hub | 121, 73 ms | none |
| Type in the hub, Backlinks open | 195, 150, 58 ms | none |
| Switch to and from the hub | 164 to 188 ms, plus 58 to 72 ms | 51 to 96 ms (51 to 86 ms after fix r2) |
| The same, Linked mentions folded | 183 ms | none |
| Open Unlinked mentions on the hub | listed nothing | none, lists 500 |
| Type with Unlinked mentions open | not measured (listed nothing) | none in one run, one of 67 ms in the other |
| Sort, 60 ms after a switch to the hub | not measured | menu open in the next frame (6 to 16 ms) |
| Collapse results, 80 ms after a switch | not measured | one frame of 71 ms |

## Fix r2 (independent review)

Review: `/mnt/build/grove-s1208-tu-review/REVIEW_TU_r1.md`. Local main `ebed5a65` (TN) was merged first, with both rounds' tests kept.

- **Unlinked mentions behind code (fixed).** The list was cut at 500 before mentions in code were taken out, so 620 notes naming a file only in code hid three real mentions. Mentions are now checked first and counted after.
- **The sort menu drew the whole list (fixed).** Every toolbar click finished the drawing first. Now only Collapse results does.
- **`test-backlinks-burst.mjs` failed in the full run (fixed, test untouched).** It was a fault of this round, not of the test. At 60 rows a frame, the 25 or so notes a sync changes between two refreshes (three rows each) took two frames, so one refresh often redrew the list twice (20 groups, then 7): 8 or 9 redraws in the burst, where the test allows 8. At 120 they fit in one, and the burst takes 5.
- **A saved graph zoom of exactly 1 (not changed).** See Known gaps.

Checked again in the real app with the same vault plus 624 notes: switching, typing, Sort and Collapse right after a switch, the code case (3 listed, no hitch), the hub's `500+`, and Enter in a list, a quote and a table cell. It quit normally.

## Fix r3 (independent review)

Review: `/mnt/build/grove-s1208-tu-review/REVIEW_TU_r2.md`. Local main `a8e5e49f` (TS) was merged first, with all rounds' tests kept.

- **The filter missed unlinked mentions past the first 500 (fixed).** The list was cut before the filter was applied. The filter now comes first, and before any note is read.
- **Two waits in `scripts/test-s1208-tu.mjs` had no end (fixed).** They stop after 5 s, and a check says that the list was still being drawn.
- **The findings said every saved zoom is kept (corrected).** One of exactly 1 is not.
- **Collapse results during drawing (not changed).** See Known gaps.

Checked again in the real app on the hub: the filter "zebra" lists its one unlinked mention from past the first 500, "plain" still shows `500+`, and typing in the filter or the note had no hitch. Copy and paste of a note with a table, list and quote gave the same text back.

## Tests

All through the gate, on commit `574b98f7` (local main `a8e5e49f` merged).

- `npx tsc --noEmit`: passes.
- All 166 commands of `npm test` and `posttest`, run in order and past failures: 164 pass, among them Vitest (178 files, 3,366 tests) and the TN, TS and TU scripts. Two fail, both named in the brief as known on main and with the known messages: `test-canvas-navigation.mjs` ("Shift+1 fits the focused canvas") and `test-ra-day.mjs` ("a canvas opened in the active pane takes the keyboard").
- Because of those two, a plain `npm test` stops at the first of them.
- `npm run audit:offline`: passes. `cargo test` was not run, since no Rust changed.

`scripts/test-s1208-tu.mjs` is new and covers each fix but Enter, which `src/editor/config.test.ts` covers. Each regression was seen to fail on the code before its fix:

| Old code | What fails |
|---|---|
| `434a098a` | 13 checks of the TU script as it was then, and the Enter test (markers missing) |
| `f3b8726d` (before fix r2) | thirty changed notes drawn together, the sort menu, mentions behind code |
| `25e5948a` (before fix r3) | the filter past the first 500 |

`test-backlinks-burst.mjs` failed on `f3b8726d` in some runs and passed in others. It has passed in all 6 runs since fix r2.

## Size

Against local main `a8e5e49f`, without the brief, findings and notes: product code +241 −85 (net +156 lines), tests +288 −23 (net +265). `package.json` has one more test command.

## Known gaps

- Switching to a hub of 1,000 backlinks still has gaps of about 50 to 100 ms.
- Collapse results, pressed in the first fraction of a second after such a switch, draws the rest of the list in one frame (71 ms measured).
- Arrow keys in that first fraction of a second reach only the groups already drawn.
- Unlinked mentions lists at most 500 (`500+`). The filter finds the others.
- A saved graph zoom of exactly 1 opens fitted: `graph.json` has `scale: 1` for a graph never zoomed as well.
- After a turn of the wheel the graph's zoom is saved as before. The graph then opens at that zoom, on the middle of the layout.
- The first opening of the sidebar's local graph takes 120 to 130 ms, as before.
- Middle click was tested in headless Chromium only, since the input driver has no middle button. On bookmarks it was not tested.
- Obsidian was not run beside Grove.
