# R2 P4: the graph settles off the UI thread

The force simulation used to tick inside the graph view's frame callback, on the same thread that draws the canvas. At 5,000 notes that tick was most of the frame, and enough frames missed a vsync to fail the feel budget. At 20,000 the tick was the whole frame. The simulation now runs in a module worker. When the browser can transfer the canvas, that same worker draws the frame too, so the UI thread does not stroke the links. Nodes, colours, forces, the settled layout, the controls, filters, groups, drag, pan, zoom, hover, and local-graph depth are unchanged. A hidden graph pauses. A closed graph terminates the worker. Level of detail (skipping arrows or labels when zoomed out) was left out: it would change the look.

P2a's name maps were already merged. `index.rs`, `search.rs`, and the link-index refresh path were not edited.

## Design

`graph/sim.ts` is unchanged as a layout. It still cools over about 300 ticks, and the same seeded sequence places nodes, so an existing vault still opens the same way. The generator state is readable (`rng`) so the UI thread and the worker stay on one sequence.

`graph/simPort.ts` is the message protocol. The worker owns one `Simulation`. A `graph` message is a snapshot taken after placement: ids, link endpoints as two transferred `Int32Array`s, positions, velocities, forces, alpha, and the generator state. The worker treats every node as already placed, so it does not roll the generator again, then stores that generator state. Later ticks use it. The view folds the heat for that build (a fresh graph starts hot, a mostly known one only warms up) into the same message, so the worker cannot tick the new graph once at the wrong alpha. While the graph is open and still cooling, the worker schedules a tick about every 16 ms, which is the pace the layout used on the UI thread. At 20,000 notes one tick takes longer than that, so it simply runs as fast as the tick. Each tick posts new position buffers. The worker keeps its own copy.

`graph/simClient.ts` is the UI-thread end. `setGraph` still returns with positions filled in, then posts the snapshot. Incoming states replace those arrays. A state from an older graph, or from before the latest pin, is ignored. Dragging writes the node's position immediately and pins it in the worker (`fixed`, zero velocity, `alphaTarget` 0.3, reheat). Moves that arrive for a node that is not pinned are ignored. While a pin is held, any accepted state has that node's coordinates written back over it, so the pointer does not wait on a round trip. Dropping the node clears the pin.

`graph/simWorker.ts` is the module worker, built by Vite from that file (`new Worker(new URL("./simWorker.ts", import.meta.url), { type: "module" })`). The constructor lives in `view.ts`, which the unit tests do not import. There is no blob URL and no new package. `worker-src` is `'self'` in both the release CSP and the dev CSP. `child-src` stays `'none'`. `frame-src` is unchanged.

Moving the tick off the UI thread was not enough. On a quiet machine the warm 5,000-note feel run still missed `max <= 33`: p95 16.8 ms, max 33.4 ms, 7 frames over 20 ms, no long task. The frame callback itself was about 1–2 ms. The dropped vsyncs were the CPU raster of the link stroke, after the callback, inside the browser's paint. Skipping that stroke in a diagnostic cleared the gaps. Clipping each link to the canvas (plus a small pad) does not change which pixels are covered, and on this Chromium it did not remove the dropped frames; the clip stays because the picture matches and a CPU rasterizer that does not clip on its own can use it. Labels were not the per-frame cost.

Where `HTMLCanvasElement.transferControlToOffscreen` works, the view transfers the canvas before taking a 2d context and the worker draws with the same `drawGraph`. Links and nodes are one bitmap, from the positions that worker just ticked. The page still owns hit testing, the camera, zoom easing, hover, and the typing yield. It posts the labels, colours, and links when the model changes, and a small frame (camera, hover, fade, colours) when those change. A new graph keeps the previous bitmap until that picture arrives, so a tick cannot draw new positions with the previous labels. The model build runs at the start of an animation frame, and the drawable snapshot is posted on the frame after that, so the key handler that opens the graph does not straddle a vsync. A browser without the transfer keeps the old path: the page holds the 2d context and draws each frame, including the slow-canvas resolution drop.

The frame loop no longer calls `sim.tick()`. It keeps drawing until the worker reports that the layout has cooled. Pausing for typing, hiding the tab, or closing the sidebar pauses the worker. `dispose` terminates it. An empty graph does not schedule ticks. Tick and paint share the worker thread, so a heavy stroke delays the next tick. The layout math is the same; it just advances a little slower while the picture is expensive.

The dev probe records `__graphSimTicks` and `__graphSimLive` so a test can see that the worker posted, and that a hidden graph went quiet.

## Measurements

Headless Chromium (`--headless --disable-gpu`, device scale 1), synthetic vault. The warm protocol matches `scripts/test-feel.mjs`: open, wait 200 ms, close, reset the frame log, open, and sample four seconds. UI work is the time inside the frame callback (`__graphWork`). The tick column on the before runs is twelve direct `Simulation.tick()` calls after the graph was closed, so it is the algorithm cost, not the frame. Test vaults were the in-page synthetic vault only.

5,000 notes, before (simulation and drawing both on the UI thread):

| | frames | p50 | p95 | max | over 20 ms | fps | long tasks | UI work p50 / max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| cold | 207 | 16.7 | 33.4 | 50.1 | 35 | 51.1 | 0 | 7.2 / 11.1 ms |
| warm | 219 | 16.7 | 33.3 | 33.4 | 23 | 54.3 | 0 | 7.1 / 11.8 ms |

The isolated tick was 6.7 ms (max 7.0).

5,000 notes, after (simulation and the link stroke on the worker; canvas control was transferred). Load was about 0.8 when the sample started and the CPU was idle. This is the feel protocol, not a long first open:

| | frames | p50 | p95 | max | over 20 ms | fps | long tasks | UI work p50 / max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| warm | 252 | 16.7 | 16.7 | 16.8 | 0 | 60.0 | 0 | 0 / 13 ms |

The worker posted 165 ticks in those four seconds (the first 400 ms are the typing pause) and was still running. 5,013 nodes, 15,502 links. A screenshot at 800 ms showed nodes, labels, links, and the settings panel. `scripts/test-feel.mjs` enforces p95 ≤ 17 ms and max ≤ 33 ms on every run. The old `GROVE_FEEL_STRICT_GRAPH` escape is gone. The 13 ms of UI work is the model build at the start of one frame; the gap after it stayed on 16.7 ms.

20,000 notes, before:

| | frames | p50 | p95 | max | over 20 ms | fps | long tasks | UI work p50 / max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| cold | 77 | 66.6 | 83.4 | 150 | 58 | 18.5 | 59 (max 98) | 38.9 / 43.9 ms |
| warm | 93 | 50.0 | 66.7 | 100 | 71 | 22.6 | 72 (max 62) | 32.8 / 34.6 ms |

The isolated tick was 34.1 ms (max 35.7), which matched the UI work.

20,000 notes, after the simulation had moved and drawing was still on the UI thread. This was not re-run after the canvas transfer. It is not gated in `npm test`, and level of detail was not added.

| | frames | p50 | p95 | max | over 20 ms | fps | long tasks | UI work p50 / max |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| cold | 178 | 16.7 | 33.4 | 100 | 59 | 43.2 | 5 (max 75) | 1.7 / 4.6 ms |
| warm | 197 | 16.7 | 33.4 | 83.4 | 46 | 48.0 | 1 (max 70) | 1.7 / 2.8 ms |

The isolated tick was still about 33 ms, on the worker. The warm max of 83.4 ms was the reopen. The remaining over-20 ms gaps were dropped frames while the UI thread composited a 20,000-node canvas.

## Tests

`src/graph/simPort.test.ts` drives the protocol over a `MessageChannel` (no real `Worker`). Positions stay in lockstep with a `Simulation` on the test thread, including a second `setGraph` that adds a node from the shared generator state. Heat set in the same turn as the graph is the heat that ticks. A pin holds the node, a move keeps it there, and unpin lets it leave, matching the reference. An automatic timer freezes when the client pauses and stays frozen after dispose. A depth-1 local graph around `C.md` (A, C, D) lays out the same way.

`src/graph/draw.test.ts` checks the link clip: a segment inside the pad is unchanged, a miss is dropped, and horizontal, vertical, and diagonal segments are cut to the pad.

`scripts/test-graph-worker.mjs` is in `npm test`, after the feel check. On the sample vault it opens the global graph, waits until the real worker has posted a tick, drags a node and checks the centre stays on the pointer, switches to the note's tab and checks ticks stop, shows the graph again and checks they resume, closes the tab and checks they stay stopped, then opens the local graph and checks that worker posts its own ticks. `scripts/test-feel.mjs` records the 5,000-note frame budget and fails the suite if the warm graph misses it.

## How it was run

Commands started in `rebuild/app` except the Rust suite, which started in `rebuild/app/src-tauri`. No Grove window was opened. The headless numbers above are Chromium, not WebKitGTK. A WebKitGTK module worker was not launched. The worker is a same-origin module script and `worker-src 'self'` allows that. If a WebKit build has no `transferControlToOffscreen`, the page draws the canvas itself, as before.

- `cargo test --offline`: 212 passed, 0 failed, 6 ignored. That includes `csp_does_not_allow_the_unused_asset_protocol`. No Rust algorithm changed after that run. `worker-src` is not what that test asserts; it still checks that the asset protocol is absent.
- `npx vitest run src/graph/draw.test.ts src/graph/graph.test.ts src/graph/simPort.test.ts`: 20 passed, before the dev-only fill report. The full `vitest run` inside the npm suite below is the later run and includes that report.
- `node scripts/test-graph-worker.mjs`: passed after the canvas transfer (real module worker, drag pin, hide, close, local graph), and again as part of the suite below.
- `flock /tmp/grove-npm-test.lock npm test` from `rebuild/app`, started 2026-11-19T14:28:39-08:00 at load 0.38, exit 0, including posttest. The 5,000-note graph sample in that run was 240 frames, p50 16.7 ms, p95 16.7 ms, max 16.8 ms, 0 frames over 20 ms, 0 long tasks (4 slow events, event max 32 ms). Vitest reported 113 files and 1699 tests passed. The search colour-group check passed by reading the worker's fill styles (`#e05252`). An earlier full run on a busier machine missed only the graph line (max 66.6 ms, one long task of 75 ms). A quiet `test-feel.mjs` rerun cleared that (max 16.8 ms, 0 long tasks), and this suite did too. The 62 screenshots that run rewrote under `rebuild/round*-shots` were restored and are not in the commit.
- `npm run audit:offline`: passed (`tsc --noEmit`, then the Vite build, then the audit). The audit printed `Offline audit passed: 241 source files, dist/, CSP, capabilities and dependencies checked.` The worker chunk is `dist/assets/simWorker-BrHn2oHB.js`. The built graph view opens it with `new Worker(new URL("/assets/simWorker-BrHn2oHB.js", import.meta.url), { type: "module" })`, a same-origin module URL resolved from the page. The built bundle has no `blob:` worker and no `importScripts`. Both the release CSP and the dev CSP set `worker-src` to `'self'`.

## Not covered

The Tauri window and WebKitGTK were not opened. The 20,000-note frame sample was taken while drawing was still on the UI thread, and it is not part of `npm test`.

## Review round 1

Codex review 1 was PASS-WITH-FIXES. All four findings are fixed. The layout math in `sim.ts` is unchanged. `index.rs`, `search.rs`, and the link-index refresh path were not edited.

Showing a graph that went stale while it was hidden rebuilds on the next animation frame. `setActive(true)` sets that once when the model is stale or has never been built. The frame starts the rebuild only when none is already in flight, then posts the offscreen picture on the frame after, as before. A hidden file or link event, and `refresh()` on a hidden local graph, still only mark the model stale. A rebuild that rejects is logged once and is not started again on every following frame. The next time the graph is shown, an unbuilt model is marked again.

The UI client takes the worker when the view is constructed, before the first `setGraph`. `dispose` terminates that worker once. Closing on the first frame, or while the first `facts()` call is still pending, terminates it once and posts no graph message. A second `dispose` does not terminate again.

If `new Worker` throws, or the worker reports an asynchronous startup error, the page keeps a `Simulation` and ticks it on a 16 ms timer. Positions, pins, and heat stay on that simulation. The canvas stays on the page. If handing the canvas to the worker throws, or the worker reports that it could not get a 2d context, the view replaces that canvas and draws on the page. The simulation worker is kept in that case: a paint failure does not terminate it. The worker posts `{ type: "ready" }` after it is wired; the view does not time that out, so a slow start is not simulated twice. A browser without `OffscreenCanvas` still draws on the UI thread, including the slow-canvas resolution drop.

Position snapshots stay at one in flight. The page acknowledges each state, including one from an older graph, so the worker slot frees. Ticks in between overwrite one held snapshot, so the next send is the latest positions and the latest settled flag. A new graph drops the held snapshot and still waits when one snapshot is already in flight. A drag writes the pin on the page arrays before any message returns.

The 20,000-node check uses a synchronous fake worker under `heavy` (nice and ionice). Queue depth stayed 1 across 3 ticks. The snapshot delivered after the acknowledgement was tick 3. A 2-node graph stepped 400 times with no acknowledgement stayed at one posted message, and that message was settled. Pinning node 0 wrote `placed + 30` before the call returned: 1.96 ms, then 2.04 ms on the passing run. Those three ticks took 12,444.8 ms, then 12,467.4 ms. That wall time is the locked, niced process. The earlier isolated tick of about 34 ms was a different run and is still the feel number for the algorithm.

## How review round 1 was run

Commands started in `rebuild/app`, one `heavy` job at a time. No Grove window was opened. WebKitGTK was not launched. The full npm suite and `cargo test` were not rerun.

- `heavy ./node_modules/.bin/vitest run src/graph/viewLifecycle.test.ts`: 7 passed, 345 ms. Covers a hidden global edit, a hidden local neighbourhood edit, a hidden local note change through `refresh()`, close before the first frame, close while the first rebuild is pending, a rejected rebuild that is not retried, a worker constructor that throws, an asynchronous worker error, a transfer that throws, and a worker paint acknowledgement of `ok: false`. The failure-path tests log the expected worker and transfer errors.
- `heavy ./node_modules/.bin/vitest run src/graph/simPort.test.ts`: 7 passed, about 14 s. The five protocol tests from the first commit stayed green. The new ones are close-before-the-first-graph and the 20,000-node queue. The queue test's own limit is 60 s because three real ticks of 20,000 nodes exceed the default 5 s under `heavy`.
- `heavy ./node_modules/.bin/tsc --noEmit --pretty false`: exit 0. An earlier run failed on types only (a wheel-event cast, the input handle's definite assignment, the worker box setters, and the view-lifecycle fixture). Those edits do not change runtime behavior, so the two vitest files were not rerun after this typecheck.

## Review round 2

Codex review 2 was PASS-WITH-FIXES. All three findings are fixed. The layout math in `sim.ts` is unchanged, and `Simulation.settled` is still the alpha check. `index.rs`, `search.rs`, and the link-index refresh path were not edited. No Rust changed, so `cargo test` was not rerun.

A paint acknowledgement of `ok: false`, or a worker error, still replaces the transferred canvas and draws on the page. The simulation worker stays up. The replacement is a fresh element, 300×150 with no CSS size. `measure()` returns early when the pane size is unchanged, and `setRatio()` skips the bitmap when the ratio is unchanged, so `usePageDrawing` calls `setRatio(ratio, true)` after the page context is installed. That writes the pane size onto the new canvas. The presented hit snapshot is cleared, so hits go back to the live graph. A failure before the first measure still forces a 1×1 canvas; the later measure sees a size change.

Each camera frame the page actually posts carries a generation. The worker keeps one `setTimeout(0)`. Camera frames and drag moves already waiting on the port apply before that timer paints, so one draw uses the latest picture and the latest positions. After a successful draw the worker posts `{ type: "presented", gen, x, y }` with a copy of the positions that were drawn. While the canvas is offscreen and a frame has been presented, hit testing uses that snapshot: the model and radius from the send, a copy of the camera, and the worker's positions. A later present of the same generation updates the positions. An unknown generation is ignored. Generations at or below the presented one are dropped. Before the first present, and after the page takes the canvas back, hits use the live camera, simulation, and model. Hover applies a hit only when that model is still the page model. The dev probe still reads live positions, so the drag check that the node centre stays on the pointer is unchanged.

The client's `settled` getter returns false while a pin is held. With no pin and zero nodes it returns true. An empty vault, or a filter with no matches, draws its empty state and the frame queue drains. The worker and the page fallback already skip ticking zero nodes, so a hot alpha would never have cooled. Clearing the filter rebuilds a hot graph and frames stay queued until a worker state arrives with alpha under the minimum and a zero target. `onSettle` does not fire for the empty model: `setGraph` records the client as already settled, and the previous layout map is kept.

## How review round 2 was run

Commands started in `rebuild/app`, one `heavy` job at a time. No Grove window was opened. WebKitGTK was not launched.

- `heavy npx vitest run` of `camera.test.ts`, `draw.test.ts`, `graph.test.ts`, `simPaint.test.ts`, `viewLifecycle.test.ts`, and `simPort.test.ts`: 1 failed, 38 passed (39). Camera 4, draw 3, graph 12, simPaint 2, and simPort 8 passed. View lifecycle passed 9. The empty-filter test expected a picture or frame message while the page was still drawing locally, because that test had not armed `OffscreenCanvas`. simPort printed `p4 queue depth 1 across 3 ticks of 20000 (12790.1 ms); pin 1.95 ms`.
- After that test arms `OffscreenCanvas`: `heavy npx vitest run src/graph/viewLifecycle.test.ts` passed 10 tests in 171 ms. The new cases are a paint failure and a worker error after the pane is measured (replacement canvas 800×600, CSS `800px`/`600px`), a click that opens the node on the presented frame while the live state and an unflushed zoom have moved on, and an empty `file:` filter whose frame queue drains, then stays queued after the filter is cleared until a cooled worker state arrives.
- `heavy npx tsc --noEmit --pretty false`: exit 0. An earlier typecheck failed on the test fixture only (the host `open` cast, and the synthetic event's extra fields). The following `heavy npx vitest run src/graph/viewLifecycle.test.ts src/graph/simPaint.test.ts` passed 12 tests (view lifecycle 10 in 167 ms, simPaint 2 in 97 ms). simPaint checks that three camera frames posted together paint once, as the last generation, and that a pin plus several drag moves paint once at the last coordinates.
- `heavy npm test`: exit 0, including posttest. The 5,000-note graph sample was 241 frames, p50 16.7 ms, p95 16.8 ms, max 16.8 ms, 0 frames over 20 ms, 0 long tasks (4 slow events, event max 32 ms). Vitest reported 115 files and 1714 tests passed. The 20,000-node check in that run stayed at queue depth 1 (12,389.4 ms for the three ticks, pin 2.11 ms). `scripts/test-graph-worker.mjs` passed in the same chain. The screenshots that run rewrote under `rebuild/round*-shots` were restored and are not in the commit.

## Review round 3

Codex review 3 was FAIL. All three findings are fixed. The layout math in `sim.ts` is unchanged, and `Simulation.settled` is still the alpha check. The worker still rejects an out-of-range pin or unpin and leaves its control sequence where it was, so a stale unpin cannot cool a pin that a rebuild placed on a node that is still there. The page does not post that unpin and does not advance `ctrl`. `simPaint.ts` still coalesces paints with one `setTimeout(0)`; the bound is now on the messages the page posts. `index.rs`, `search.rs`, and the link-index refresh path were not edited. No Rust changed, so `cargo test` was not rerun.

Pointer-down stores the note's id. Drag, drop, and click resolve that id in the live model. A hit on the picture still showing is mapped through that id before the highlight, the adjacency, and the canvas title are written. If the id has left the graph, the gesture is cancelled: release opens nothing and unpins nothing. When the set of ids or links changes during a drag that has already moved, the pin is placed again at the new index, from the pointer when it is still over the canvas. A press that has not moved keeps the id and does not pin. A filter between press and release opens the pressed note. Removing that note opens nothing. A drag that starts while the old bitmap is still up pins the pressed note at its new index. Hover on that bitmap lights the same note on the next frame.

`setGraph` clears the pin map. When a pin was held, the graph message carries `alphaTarget` 0, taken before the layout's reheat, which only changes alpha. A drag move still waiting is dropped with that graph. An unpin whose index is outside the current graph returns without posting and without advancing `ctrl`. Release looks up the captured id, so shrinking the graph during a drag posts no pin, move, or unpin after the new graph. The worker then cools, and the page accepts the state: the position buffer swaps to the smaller graph and `settled` becomes true.

While one camera frame is in flight, a later frame replaces the single frame that is waiting, and the superseded hit snapshot is dropped. A picture that changed still posts at once with its camera, and the waiting frame is discarded. When the in-flight generation is presented, the waiting frame is posted if its snapshot is still held. Drag coordinates are written on the page at once. While one move is posted, only the latest point is kept. That slot frees when a worker state arrives, including a rejected one, or when the frame is presented. Unpin posts the kept point and then the release when the point is still this graph, this pin, and the worker. Graph, pin, and unpin messages are posted as they happen. A slow painter therefore receives one camera frame and one drag move beyond the one already in flight.

## How review round 3 was run

Commands started in `rebuild/app`, one `heavy` job at a time. No Grove window was opened. WebKitGTK was not launched.

- `heavy ./node_modules/.bin/vitest run src/graph/viewLifecycle.test.ts src/graph/simPaint.test.ts src/graph/draw.test.ts --reporter=verbose`: 1 failed, 21 passed (22), 473 ms. Draw 3 and simPaint 2 passed. The reorder fixture put the files back in their original order, so the model signature did not change and the second pin was never posted.
- After that fixture orders the files as B, A, C: `heavy ./node_modules/.bin/vitest run src/graph/viewLifecycle.test.ts src/graph/simPort.test.ts --reporter=verbose`: 2 files, 26 tests passed, 14.74 s. The new cases are a filter between press and release that opens the pressed note, a press whose note leaves before release, a drag and a hover on the bitmap still showing, a reorder that keeps the same note pinned, a shrink that posts no release of the old index, a slow painter that is sent one extra camera frame and one extra drag move, and a shrink whose cooled state the page accepts (142 ms). The 20,000-node check stayed at queue depth 1 (12,876.1 ms for the three ticks, pin 2.39 ms). The failure-path tests still log the expected worker and transfer errors.
- `heavy ./node_modules/.bin/tsc --noEmit --pretty false`: the first run failed on the new test types only (`lastMsg`'s constraint, and `delete` on a fixed `links.outgoing`). After those annotations, the same command exited 0.
- `heavy npm test`: exit 1 after 341.40 s. It stopped in `scripts/test-canvas-lazy.mjs` at the title/content settle budget (`CZ3_TASKS [83]` against the 50 ms task limit). That check is the canvas board under load, and it was not rerun. Scripts after that line, including posttest, did not run. Vitest inside the same chain reported 115 files and 1722 tests passed. The 5,000-note graph sample was 240 frames, p50 16.7 ms, p95 16.8 ms, max 16.8 ms, 0 frames over 20 ms, 0 long tasks (4 slow events, event max 32 ms). The 20,000-node check in that run stayed at queue depth 1 (12,501.0 ms for the three ticks, pin 2.09 ms). The run rewrote `rebuild/round23-shots/grove-canvas.png`, `grove-partb-fit.png`, and `grove-partb-large.png`. Those three files were restored with `git checkout -- rebuild/round23-shots` and are not in the commit.
