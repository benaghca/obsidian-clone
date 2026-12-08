# S1208 SM: smooth and instant

Branch `rebuild/s1208-sm` from main 180a5b8. Brief: `S1208_SM_TASK.md`.

## What changed
- **Canvas edge batches go on the page in one frame** (`src/canvas/edges.ts`). A title-mode rebuild (opening a big board, and every settle after a pan or zoom in title mode) used to append its ~966 batch paths over ~31 frames. In the real app, WebKitGTK repaints every batch already on the board in each of those frames, so the 3,000-card board stuttered for about six seconds after opening (130–340 ms frames, cost growing as batches piled up). New batches are now built in a detached SVG `<g>` and moved onto the page, together with removing the old batches and the individual (content-mode) edges, in one frame. The old edges stay on screen until then, so there is no blank gap. A cancelled rebuild's staged batches are dropped; they were never shown. Batches added outside a rebuild (dragging a connected card) still go straight to the page.
- **Dev hitch meter for the real app** (`src/shell/hitchMeter.ts`, dev builds only). `VITE_GROVE_HITCH_MS=<gap>` at dev-server start turns it on without localStorage and adds per-second frame summaries (frames, frames over 20 ms, max gap, last input) for seconds that had input. Vite prints the page's `console.warn` in its terminal, so a run of the real app can be read there.
- **Survey and real-app scripts** (not in `npm test`): `scripts/bench-s1208.mjs` (headless survey: note switch cold/warm, quick switcher, search, 5,000-line math+footnote note, graph, canvas, base); `scripts/real-app-feel.sh` and `scripts/real-app-vault.mjs` (real Grove in a private headless sway, keyboard via `wtype`, frame log from the hitch meter).

## Tests
- `test-canvas-lazy.mjs`: two new checks, "Opening puts every title edge batch on the page in one frame" and "A title-mode settle swaps its edge batches in one frame". A MutationObserver counts the animation frames in which batch paths enter the page. With main's `edges.ts` the open check fails (31 frames); with this branch it is 1. The rest of the script passes unchanged on both.
- Full `npm test`: see "Checks" below.

## Measurements

### Headless Chromium (mock vault, `bench-s1208.mjs`, `test-feel.mjs`, `test-canvas-lazy.mjs`)
Frame gaps from a rAF loop, long tasks over 50 ms, Event Timing over 16 ms. Only canvas code changed, so the non-canvas rows are the same code before and after (one run each).

| Measurement | 5,000 notes | 20,000 notes |
|---|---|---|
| Note switch, cold (8 notes not opened before) | 33–34 ms to the second frame, 0 long tasks | same |
| Note switch, warm | 33 ms, 0 long tasks | same |
| Quick switcher, `river st` at 110 ms/key | event max 16 ms, 0 frames over 20 ms | same |
| Search pane, as you type | event max 16–24 ms, 0 long tasks | 1–6 long tasks of 53–69 ms per query: the mock's search runs on the page (Rust does it in the app) |
| 5,000-line note with math and footnotes: open | 37–40 ms | 56 ms (one 33 ms frame) |
| Same note: typing in the middle, 40 ms/key, with Enter | event max 24 ms, 0 long tasks, 0 frames over 20 ms | 0 long tasks, 0 frames over 20 ms (event timing unusable, see gaps) |
| Same note: wheel scroll, 100 px steps | 1/90 frames over 20 ms, no frame over 50 ms | — |
| Graph open (Ctrl+G, 4 s settle) | 240 frames, p95 16.7, max 16.8, 0 long tasks | one 50 ms frame, one 52 ms long task, keydown 72 ms |
| Graph pan / wheel zoom / node drag | 0 frames over 20 ms | 0 frames over 20 ms |
| Folder expand (feel) | max 16.8 | 6,674 rows: one 33.3 ms frame, event 48 ms |
| Canvas 3,000 cards / 4,000 edges: open | before: max 33.3 (1 frame over 20) | after: max 16.8, 0 over 20 (the board is the same at either vault size) |
| Canvas: title batch frames on open (CZ3) | before 31, after 1 | — |
| Canvas: ctrl+wheel zoom-in from fit to 100% | one 68–80 ms long task per zoom-in, before and after (see gaps) | same |
| Canvas: pan, wheel scroll | 0 frames over 20 ms | — |
| Base, table of every note: open | ~70 ms | one 72 ms long task |
| CZ3 settle tasks (`test-canvas-lazy`) | `CZ3_TASKS []` on 5 of 5 main runs and on the branch | — |

`test-feel.mjs` (the enforced 5k budgets) passes before and after: graph 240–241 frames, p95 16.7, max 16.8, 0 long tasks. The graph check is already enforced (the `GROVE_FEEL_STRICT_GRAPH` escape went with the graph worker, NOTES_LAND_p4); the brief's p95 33.4 ms is from before that landing. At 20k (`GROVE_FEEL_N=20000`, not in `npm test`) feel fails two budgets by one frame: expand_folder max 33.3 and graph max 33.3 (both budgets are max ≤ 33).

### Real app (WebKitGTK in a private headless sway, 20,000-note `gen-vault.mjs` vault, release Rust)
`real-app-feel.sh` steps, hitch meter at 34 ms. Gaps are rAF-to-rAF. Headless sway has no GPU, so WebKit paints in software. Painting numbers here are worse than on a machine with a GPU, but before and after ran on the same setup.

| Step | Before (main's canvas code) | After |
|---|---|---|
| First quick switcher open | one 198 ms gap | none over 34 ms (max 31) |
| Note switch from the switcher | 36–44 ms gaps (one dropped frame) | max 23 ms |
| Open the 5,000-line math note | 63 ms | 58 ms |
| Typing in it | 34–40 ms gaps, 1 frame/s over 20 ms | max 29 ms |
| Search `meeting river` as you type | 64 ms gap; 6 then 4 frames over 20 ms | 44 ms gap; 8 then 4 frames over 20 ms |
| Graph open | 102, 75, 44 ms | 74, 44, 41 ms |
| **Canvas open (3,000 cards)** | **~5 s of 50–190 ms frames (~35 over 50 ms); instrumented: ~31 frames of 130–340 ms adding batches** | **six 36–84 ms frames (card shells), then one 308 ms frame (the batch swap)** |
| Quick switcher opened over the canvas | 272 ms | 268 ms |
| Base open | 57, 96 ms | 66, 99 ms |

The switcher, switch and typing rows changed with no code change there: run-to-run noise on a shared machine. Only the canvas row reflects this branch.

## Known gaps (not fixed, and why)
- **Canvas zoom-in from fit (headless Chromium):** each ctrl+wheel zoom-in from the fitted 3,000-card board has one 68–80 ms long task. A trace shows the frame's own work is ~7 ms; the rest is `LayerTreeHost::WaitForCommitCompletion`, the main thread waiting on software raster (526 raster tasks, 343 ms in 320 ms). Raster per zoom-in is ~1,520 ms. Hiding the edge SVG cuts it to 385 ms; drawing edges at 2 px halves it. The cause: during the gesture, edges keep the stroke width of the band they were drawn at (24 board px at band −16) until the zoom settles, so the zoom-in rasters very thick strokes. Fixing it means restyling ~1,000 batch paths every gesture frame, against the canvas zoom design (one band at settle). Alternatively the world could stay a layer while at rest, which blurs a zoomed board in WebKitGTK; the CSS comment covers this. Neither was done. `test-canvas-lazy.mjs` does not hit this, because its zooms are single jumps. Deferring canvas work after the settle (50/100 ms) and the dot-grid variants tested (SVG dot, own layer) did not remove it.
- **Canvas in WebKitGTK, software paint:** after the fix, opening still has one ~300 ms frame (the swap paints every batch once) and six 36–84 ms shell-chunk frames. When the canvas was restored at app start, the shell chunks grew 209 → 623 ms. That looks like each inserted chunk repainting the whole fitted board (3,000 cards with shadows). Opening the quick switcher over the board costs ~270 ms in the same way. Not addressed: inserting all shells at once would break the Chromium budget of no task over 50 ms that CZ3 enforces. A real GPU should shrink these, but that could not be measured here.
- **Graph at 20k:** the first build runs to completion on open (so the first frame has nodes): one ~50 ms frame and long task in headless Chromium, 74 ms in WebKit. Closing the graph tab at 20k: one 171 ms gap in WebKit.
- **Paging through the long math note (real app):** PageDown ×40 at ~33 keys/s drops 17–25 frames a second (max 31–43 ms) while KaTeX renders newly shown lines. Typing in the same note stays at 1–3 frames over 20 ms a second.
- **Search at 20k:** 44–64 ms gaps while typing in the real app (every note matches `meeting`, ~1M hits).
- **Pointer input in the real app:** `swaymsg seat … cursor` does not reach clients in a headless seat with no input devices. Graph pan/drag, canvas wheel/drag and base scroll were measured only headless. `real-app-feel.sh` is keyboard-only.
- **Headless wheel-scroll frames:** fast flings (400 px every 30 ms) drop ~20–30/90 frames on the long note, the base table and a trivial static page alike, with no frame over 50 ms of app work (Long Animation Frames: none). That is headless software compositing. At 100 px steps the math note scrolls with 1/90 over 20 ms.
- **Event Timing in the long note at 20k:** the bench reports keydown→paint of ~3 s with smooth frames and no long tasks. The same artifact appeared at 5k when the caret sat under the status bar (the edit did not repaint anything visible). Centering the caret fixed it at 5k but not in the 20k run. Real typing in the real app shows no such delay (max 29–40 ms gaps).
- **Found, not in scope:** every note switch in the real app logs an unhandled rejection, `plugin:window|set_title not allowed by ACL`: `capabilities/default.json` has no `core:window:allow-set-title`, so the OS window title never changes.

## Checks
- `tsc --noEmit`: pass.
- `test-canvas-lazy.mjs`: pass (branch). With main's `edges.ts` it fails on the new open check (31 frames).
- `vitest src/canvas`: 12 files, 63 tests pass. The first full run failed 3 `edges.test.ts` cases: their DOM stub has no `createDocumentFragment`. Staging now uses a detached SVG `<g>` (commit 6324599).
- Full `npm test` (second run, `/tmp/grove-s1208-sm-logs/npmtest2.log`): tsc pass. Every script before vitest passed, including `test-feel.mjs` (graph 241 frames, p95 16.8, max 16.8, 0 long tasks) and `test-graph-worker.mjs`. Vitest: 133 files, 2,015 tests pass. The browser chain passed through `test-canvas-lazy.mjs` (batch frames 1, `CZ3_TASKS []`) and stopped at `test-r27a.mjs` ("status bar is a right-hand cluster"). The other 59 commands, posttest included, were then run one after another: all pass except `test-r27g.mjs` ("pills are 13px normal text, padded 8px 12px…").
- `test-r27a.mjs` and `test-r27g.mjs` fail the same way with main's `edges.ts` and `hitchMeter.ts` swapped in (the only source files this branch changes). Both are existing failures on main in this environment, not regressions here. Both check UI geometry this branch does not touch. Not investigated further.
- `real-app-feel.sh` as committed: ran once end to end (keyboard only). Its canvas row matched the table (six 43–102 ms shell frames, one 304 ms swap frame).
- Tracked screenshots rewritten by the runs were restored (`git checkout -- rebuild/round*-shots`).

## Net line change
Against main 180a5b8, excluding the brief and this file:
- App source: `src/canvas/edges.ts` +19/−7, `src/shell/hitchMeter.ts` +23/−4 (dev only). Net +31.
- Tests: `scripts/test-canvas-lazy.mjs` +7/−2.
- Measurement scripts, not in `npm test`: `scripts/bench-s1208.mjs` (267), `scripts/real-app-feel.sh` (89), `scripts/real-app-vault.mjs` (16).
