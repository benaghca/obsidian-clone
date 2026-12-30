# S1208 TU notes: backlinks, tags, graph and navigation in a large vault

Branch `rebuild/s1208-tu`, from local main `434a098a`. The ranked findings, with steps, are in `S1208_TU_FINDINGS.md`.

## What changed

| What | Files | Details |
|---|---|---|
| Backlinks draws only what changed | `src/shell/sideView.ts` (`groupList`), `src/shell/backlinksView.ts` | Each note's group is kept with a key of everything it draws. An unchanged group is left in place, a changed one is replaced, and a long list is drawn about 120 rows a frame. Collapse results draws the rest first, so it takes in every group. The other buttons do not wait for it. |
| Unlinked mentions on a hub | `src/shell/backlinksView.ts` | The search is asked for 500 lines, then 2,000, 8,000 and so on, until there are more than 500 mentions or no more lines. Only mentions in a note's text count, not those in code, maths or links. A list cut at 500 is counted as `500+`. |
| Clicks, menu and preview on side panel rows | `src/shell/sideView.ts` (`bindRowMouse`), `backlinksView.ts`, `outgoingView.ts`, `bookmarksView.ts`; `menus` passed in from `main.ts`, `pane.ts`, `rightSidebar.ts` | Ctrl+click and middle click open a new tab, a right-click gives the file's menu, Ctrl+hover previews outgoing links and bookmarked files. |
| Enter with nonbreaking spaces | `src/editor/config.ts` | The 5 ms time limit is gone. The limit of 8 copies stays. A parse CodeMirror cut short may finish, for up to 100 ms. |
| The graph's first view | `src/graph/camera.ts` (`fitAll`), `src/graph/view.ts` | With no saved zoom, the whole graph stays in view until it is panned, zoomed or a node is dragged. |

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
- **`test-backlinks-burst.mjs` failed in the full run (fixed, test untouched).** It was a fault of this round, not of the test. At 60 rows a frame, the 25 or so notes a sync changes between two refreshes (three rows each) took two frames, so one refresh redrew the list twice. At 120 they fit in one.
- **A saved graph zoom of exactly 1 (not changed).** See Known gaps.

Checked again in the real app with the same vault plus 624 notes: switching, typing, Sort and Collapse right after a switch, the code case (3 listed, no hitch), the hub's `500+`, and Enter in a list, a quote and a table cell. It quit normally.

## Tests
