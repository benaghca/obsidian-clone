# S1208 TU notes: backlinks, tags, graph and navigation in a large vault

Branch `rebuild/s1208-tu`, from local main `434a098a`. The ranked findings, with steps, are in `S1208_TU_FINDINGS.md`.

## What changed

| What | Files | Details |
|---|---|---|
| Backlinks draws only what changed | `src/shell/sideView.ts` (`groupList`), `src/shell/backlinksView.ts` | Each note's group is kept with a key of everything it draws. An unchanged group is left in place, a changed one is replaced, and a long list is drawn about 60 rows a frame. The toolbar's buttons draw the rest first, so Collapse results takes in every group. |
| Unlinked mentions on a hub | `src/shell/backlinksView.ts` | The search is asked for 500 lines, then 2,000, 8,000 and so on, until there are 500 mentions or no more lines. A list cut at 500 is counted as `500+`. |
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
| Switch to and from the hub | 164 to 188 ms, plus 58 to 72 ms | 51 to 96 ms |
| The same, Linked mentions folded | 183 ms | none |
| Open Unlinked mentions on the hub | listed nothing | none, lists 500 |
| Type with Unlinked mentions open | not measured (listed nothing) | none in one run, one of 67 ms in the other |

## Tests
