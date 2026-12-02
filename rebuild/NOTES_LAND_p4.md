# Land: p4 (graph simulation on a worker)

Branch rebuild/land-p4 (from rebuild/r2-p4-grok, head c114dee), merged with main 770e63d. Merge-base was 38510e1; main had moved 49 commits, including P2b (link-index deltas: sliced graph rebuilds, prepare/install layout, link-change guards, ticks in steps on the page).

## Conflicts and how they were resolved
- package.json: ordered union of both test chains. Keeps test-graph-worker.mjs (after test-feel) and main's test-link-refresh-guards, test-canvas-zoom-glide, test-bases-fit, test-r2-s1-reload.
- src/graph/data.ts: main's file. p4's change there was only a faster dedupe key; main's numeric `edgeKey` replaces it.
- src/graph/probe.ts: union. p4's `noteSim` and `ids` in the probe, and main's build timings and test holds.
- src/graph/sim.ts: main's `prepareGraph` / `installGraph` / `advance` / `place` / `showing`, with p4's readable generator state (`rng`) instead of the `lcg` closure. Layout math unchanged.
- src/graph/view.ts: main's sliced rebuild (`buildSteps`, `prepare`, `install`), link-change checks (`linksMatter`, `heldTouch`), and dev build holds. p4's worker frame loop, pin/move drag, offscreen painting and hit testing on the presented frame. The page no longer ticks, so `Simulation.advance`, `place` and `showing` are no longer used by the view, and a new graph goes in at once. Main's dev-only `__graphHold` still parks it for a later frame, so main's guard tests keep working.
  - `scheduleRebuild` now also clears `modelWait` when it cancels a rebuild. Without that, a rebuild cancelled while the graph was hidden would leave `modelWait` set, and showing the graph again would never rebuild it.
- src/graph/simClient.ts (not a conflict, needed by the merge): `prepareGraph` wraps main's sliced prepare and keeps the ids. `installGraph` first copies the worker's latest positions into the page's simulation, so nodes the update keeps (named by index, read at install) stay where they are on screen. Then it installs and posts the graph to the worker. `setGraph` is prepare plus install.

## Tests added
- simPort.test.ts: "a graph prepared in steps keeps the worker's latest positions for the nodes it keeps". It fails if the position copy in `installGraph` is removed (checked).

## Checks
- tsc --noEmit: pass.
- vitest src/graph: 6 files, 55 tests pass.
- cargo test --offline (tauri.conf.json changed: worker-src 'self'): 249 passed, 0 failed, 7 ignored.
- Graph browser scripts alone: test-link-refresh-guards, test-graph-worker, test-feel, test-search-commands pass.
- Graph feel (5,000 notes, warm): 241 frames, p50 16.7, p95 16.7–16.8, max 16.8 ms, 0 over 20 ms, 0 long tasks. Main reported p95 33.4, max 33.4, 62/182 over 20 ms. The check is now enforced (the GROVE_FEEL_STRICT_GRAPH escape is gone).
- Full npm test: vitest 122 files / 1867 tests pass. The chain stopped twice:
  - test-canvas.mjs "Canvas opens outside the saving editor" (a 200 ms wait after a click). It passed on a rerun alone; timing noise.
  - test-canvas-lazy.mjs "title/content settles have no task over 50ms". It failed 3 of 3 times on this branch (83 ms in the branch's own run, then 77 and 70 ms here at load 1–2). With main's src checked out in this worktree, the same script passed with no long task (`CZ3_TASKS []`); src was restored afterwards. The branch only changes src/graph, so the graph code it adds causes this, not machine load. Not fixed here (it came with the branch, not the merge).
  - Every script after test-canvas-lazy, plus posttest, was then run as the rest of the chain: pass.
- npm run audit:offline: the build passes. The audit fails only on main's two PDF-iframe findings (src/editor/embeds.ts, src/shell/pane.ts), nothing more.
- Generated screenshots rewritten by the runs were restored.
