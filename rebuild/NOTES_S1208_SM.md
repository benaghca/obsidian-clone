# S1208 SM: smooth and instant

Branch `rebuild/s1208-sm` from main 180a5b8. Brief: `S1208_SM_TASK.md`.

## What changed
- **Canvas edge batches go on the page in one frame** (`src/canvas/edges.ts`). A title-mode rebuild (opening a big board, and every settle after a pan or zoom in title mode) used to append its ~966 batch paths over ~31 frames. In the real app, WebKitGTK repaints every batch already on the board in each of those frames, so the 3,000-card board stuttered for seconds after opening. New batches are now built in a detached SVG `<g>` (the *stage*) and moved onto the page in one frame, together with removing every on-screen batch and the individual (content-mode) edge strokes. The old edges stay on screen until then, so there is no blank gap.
  - Staged batches are kept apart from the on-screen ones: they join `batches`/`membership` only when they land. A drag while a stage is pending redraws the on-screen batches at once (adding single-edge batches for tiles the screen lacks) and marks the edge; at publication every on-screen batch goes, including those a drag added meanwhile, and marked edges are redrawn from current geometry. Content-mode strokes still on screen follow the drag until then. A superseded stage is dropped; it never reached the page. (Review round 1, blocker 3.) Tiles are cut to the viewport, so after a pan a tile can keep its origin but grow: the on-screen check compares whole boxes, and a batch for a stale box hides the moved edge while a batch for the current tile draws it. (Review round 2.)
  - On the switch to title mode, edge hit paths, reconnect handles and labels come off at once (a label being edited stays, as before); only the strokes wait for the swap, so a click during a slow settle cannot pick an edge that is about to vanish. Returning to content mode puts hit paths back. (Review round 1.)
- **Dev hitch meter for the real app** (`src/shell/hitchMeter.ts`, dev builds only). `VITE_GROVE_HITCH_MS=<gap>` at dev-server start turns it on without localStorage and adds per-second frame summaries (frames, frames over 20 ms, max gap, last input) for seconds that had input. Vite prints the page's `console.warn` in its terminal, so a run of the real app can be read there. Production builds return before installing anything.
- **Survey and real-app scripts** (not in `npm test`):
  - `scripts/bench-s1208.mjs`: headless survey. Note switch cold/warm (`ws.open` to the second frame), quick switcher (`river signal 4`, a note in both synthetic vaults; per key: keydown to the first frame with the list rebuilt and an existing note, not the "Enter to create" row, on top; the trial fails unless that note is first at the end), search (last keydown to the last change of the results pane), 5,000-line math+footnote note (open, typing, scroll), graph, canvas (shells on the page, all canvas work settled, zoom/scroll/drag), base (open to first table rows; the 800 ms after the rows only collects frames).
  - `scripts/real-app-feel.sh` and `scripts/real-app-vault.mjs`: real Grove in a private headless sway, keyboard via `wtype`, frame log from the hitch meter. The driver takes no vault: each run makes a mode-700 `mktemp` directory under `/tmp/grove-s1208-sm-*` and generates the vault there (`gen-vault.mjs`, deterministic, plus the fixtures), next to the sway runtime and app state, so every run types into identical contents and nothing outside that directory is opened for writing or deleted. `real-app-vault.mjs` accepts only canonical directories you own inside a mode-700 `/tmp/grove-s1208-sm-*` directory, with no group- or other-writable directory on the way (so no other user can swap a parent between the check and the create), creates each fixture and Grove's config with `O_EXCL` (an existing name, hard link or symlink, is refused, never written through), and serializes the config with `JSON.stringify` (the earlier `printf` turned a vault named `x\nb` into `x`, newline, `b`). Startup fails closed: cleanup is installed before the first child, `WAYLAND_SOCKET` is cleared with the other display variables, no client starts until the private socket exists, and a timed-out sway or Vite wait stops the run with a non-zero exit. The switch steps open three existing generated notes by full name, and after the run the driver checks the app's saved tab history and the vault's file list (see the real-app section). `scripts/check-real-app-harness.sh` checks these refusals and the startup. (Review rounds 1–3.)

## Tests
- `src/canvas/edges.test.ts` (vitest, a manual job queue so a test can act while a title stage is pending):
  - "a drag while a title stage is pending redraws on-screen tiles at once and leaves no extra batches once it lands": 1,200 tiled edges, a pan that brings a new tile on screen, a node moved before publication. The same drag also checks a tile whose origin the screen had but whose clipped width grew from 476 to 1,024 px, and that the old narrow box no longer draws the edge. Fails on 808c91a (new tile missing) and on 30f6313 (grown tile missing), passes now. After landing, the drawn path pieces equal those of a fresh rebuild.
  - "switching to titles takes edge hit paths, handles and labels off at once and keeps the strokes until the batches land": fails on 808c91a, passes now.
  - "a title-to-title settle replaces every on-screen batch in one step, also after an interrupted settle": the screen is untouched until publication, then fully replaced; final pieces equal a fresh rebuild. A guard; it passes on both.
- `scripts/test-canvas-lazy.mjs` (browser; a MutationObserver records the animation frame in which batch paths enter and leave the page):
  - "Opening puts every title edge batch on the page in one frame": main's `edges.ts` gives 31 frames (fails); the branch gives 1.
  - "A title-mode settle swaps its edge batches in one frame" (content to title).
  - "An interrupted title-to-title settle swaps old for new batches in one frame": a second jump while the first settle's work is pending; batches enter and leave in the same single frame (e.g. `{"added":[341],"removed":[341]}`).
  - "After the interruption the board shows the paths an uninterrupted settle draws": same viewport reached without interruption, same sorted path pieces.
  - These count DOM frames, not paint time; paint cost is from the real-app runs below.
- `scripts/check-real-app-harness.sh` (harness, not in `npm test`): 23 checks, all pass. They cover refused paths, a non-private scratch directory, a group-writable directory on the way, the backslash/quote config round trip, hard-linked and symlinked fixtures, an existing config, and the driver with a stub sway that never makes a socket (it must exit non-zero, say why, start neither Vite nor the app, and stop the compositor). With 20edc24's scripts 8 fail: the private-layout checks, and the old driver launched Vite and the app after the wait timed out and exited 0. With 30f6313's `real-app-vault.mjs`, the hard-link and config checks failed as well.

## Measurements

### Headless Chromium, paired (`bench-s1208.mjs`, mock vault)
Before = main's `edges.ts` (unchanged on main since the branch point 180a5b8), after = this branch, everything else identical (the bench swaps only that file; the hitch meter is off headless). Order: before 5k, after 5k, before 20k, after 20k, after 5k, before 5k, all through the gate one at a time; 5k columns give the range of two runs (two trials each for the switcher), 20k one run. Logs: `/tmp/grove-s1208-sm-logs/paired/*.json`; the switcher row is from a rerun of that section alone in the same order (`paired-r2/*.json`), after round 2 found the old query (`river st`) matched no note and timed the "Enter to create" row. "o20" = frames over 20 ms; long = long tasks over 50 ms.

| Measurement | 5k before | 5k after | 20k before | 20k after |
|---|---|---|---|---|
| Note switch, cold, 6–8 notes: `ws.open` to second frame | 33–34 ms (run 1: one 211 ms open with a 203 ms long task) | 33–34 ms, 0 long | 33–34 ms, 0 long | 33 ms, 0 long |
| Note switch, warm | 33–34 ms | 33–34 ms | 33 ms | 33 ms |
| Quick switcher `river signal 4` (14 keys), keydown to a rebuilt list topped by a note, median / max per key; `river signal 4` first at the end in every trial | 5 / 12–13 ms, 0 o20, 0 long | 5 / 12–13 ms, 0 o20, 0 long | 7 / 16–17 ms, 0 o20, 0 long | 7 / 16–17 ms, 0 o20, 0 long |
| Search `river stone`: last key to last results change | 19–31 ms, 0 long | 27–28 ms, 0 long | 54 ms; 9 o20, long 56–62 ×4 | 55 ms; 10 o20, long 57–66 ×3 |
| Search `garden 12` | 20–28 ms, 0 long | 19 ms, 0 long | 46 ms; 3 o20, long 51 | 49 ms; 5 o20, long 52, 54 |
| 5,000-line math note: open to second frame | 41–45 ms | 40–41 ms | 54 ms (one 33 ms frame) | 53 ms (one 33 ms frame) |
| Same note: typing in the middle (40 ms/key, with Enter) | 0 o20, 0 long | 0 o20, 0 long | 0 o20, 0 long | 0 o20, 0 long |
| Same note: typing at the top | 0 o20, event max 24 ms | same | same | same |
| Same note: wheel fling, 400 px per 30 ms | 18/90 o20, max 33.4, 0 long | same | same | same |
| Graph open (Ctrl+G, 4 s) | max 16.8, 0 long, event 32–48 | max 16.8, 0 long, event 32 | max 33.3 (1 frame), 0 long, event 64 | max 50 (1 frame), long 51, event 72 |
| Graph pan / wheel zoom / node drag | 0 o20 | 0 o20 | 0 o20 | 0 o20 |
| Canvas 3,000 cards / 4,000 edges: all shells on the page | 117–151 ms | 133–139 ms | 128 ms | 130 ms |
| Canvas: open to all work settled | 1,442–1,492 ms; max 16.8–33.3 (0–1 o20) | 1,488–1,523 ms; max 16.8, 0 o20 | 1,403 ms; 0 o20 | 1,418 ms; 0 o20 |
| Canvas: title batch frames on open (`test-canvas-lazy`) | 31 | 1 | — | — |
| Canvas: ctrl+wheel zoom-in ×12 from fit, then settle | 7 o20, max 66.7, long 0–1 (69) | 7 o20, max 66.7, long 69–70 | 7 o20, max 50, long 68 | 8 o20, max 66.7, long 70 |
| Canvas: zoom back out | 1 o20, max 33.3 | 1 o20, max 33.4 | 1 o20, max 33.3 | 1 o20, max 33.4 |
| Canvas: zoom in again | 6–7 o20, max 50–67, 0 long | 7 o20, max 67, 0 long | 6 o20, max 67, long 67 | 6 o20, max 67, long 78 |
| Canvas: wheel scroll; drag pan | 0 o20 | 0 o20 | 0 o20 | 0 o20 |
| Base (table of every note): open to first rows | 37–43 ms; max 33.4 (1 frame) | 38–41 ms; max 33.4 (1 frame) | 77 ms; long 70 | 79 ms; long 71 |
| Base: wheel fling | 29/84 o20, max 33.4, 0 long | same | same | same |
| Folder expand (`test-feel`, one run each) | max 16.8, event 16 | max 16.8, event 16 | 6,674 rows: max 33.3 (1 frame), event 48 | max 33.3 (1 frame), event 48 |

Reading the table:
- Only canvas code differs, and only canvas rows differ beyond noise: the open no longer drops a frame in either 5k run, and batches enter in 1 frame instead of 31. The zoom-in long task (68–78 ms) is the same before and after (see gaps).
- The earlier survey's base numbers (10,236 ms on the first 5k run, 869 ms on a retry, 899 ms at 20k) included a fixed 800 ms wait and 15 ms CDP polling; rows actually appear 37–43 ms (5k) and 77–79 ms (20k) after `ws.open`. The 10 s first run was not reproduced in six later runs; it was the first open of a base in that dev-server session, most likely compiling the bases code on first request (not verified).
- Event Timing is left out where it is an artifact: typing in the long note reports ~3.2 s keydown durations at both sizes with smooth frames and no long tasks (5k now too, after the bench centred the caret), and pointer boundary events (`pointerover`/`pointerout`, fired when the element under the stationary bench cursor changes) report 0.8–1.5 s in canvas sections, before in the open and after in the first zoom-in, with no matching frame gap or long task.

`test-feel.mjs` (the enforced 5k budgets) passes on the branch: graph 241 frames, p95 16.8, max 16.8, 0 long tasks. The graph check is already enforced (the `GROVE_FEEL_STRICT_GRAPH` escape went with the graph worker, NOTES_LAND_p4); the brief's p95 33.4 ms is from before that landing. At 20k (`GROVE_FEEL_N=20000`, not in `npm test`) feel misses the same two max-≤33 budgets by one frame on main (graph max 33.3) and on the branch (graph max 33.2): graph open and folder expand. Logs: `feel20k-a.log` (main), `feel20k-after.log`, `feel5k-before.log` in `/tmp/grove-s1208-sm-logs/`.

### Real app, paired (WebKitGTK in a private headless sway, 20,000-note vault, release Rust)
`real-app-feel.sh` steps, hitch meter at 34 ms, gaps rAF-to-rAF. Before = main's `edges.ts`, after = this branch, same build, run back to back (18:15 and 18:16) through the gate, each in a fresh private directory with a freshly generated, identical vault. Output: `/tmp/grove-s1208-sm-feel.WiSJpa` (before) and `/tmp/grove-s1208-sm-feel.br17t8` (after). Headless sway has no GPU, so WebKit paints in software; both runs share that.

Both runs are verified. The note switches open three existing generated notes by full name (`Folder 01/Sub 0/copper garden 101.md`, `Folder 07/Sub 0/forest cloud 7.md`, `Folder 15/Sub 1/ember copper 4040.md`; 1.4–3.8 KB, 20–60 lines with frontmatter, tags and links). After the run the driver reads the app's saved tab history and fails unless it shows exactly those notes, then the first two again, the long note, the canvas and the base. It also fails if the vault gained or lost a file (`files.diff` is empty in both runs). Windows run from one step's mark to the next; the log stamps whole seconds, so canvas-open frames are told from the fit step by their last input. "Per s o20" = frames over 20 ms in each second with input.

| Step | Before | After |
|---|---|---|
| Quick switcher and cold switches to 3 existing notes | one 46 ms gap (switcher open); per s o20 1, 3, 2, 1, 0, 2, … (max 46) | one 46 ms gap (switcher open); per s o20 3, 1, 0, 0, 2, 2, … (max 46) |
| Warm switches back to 2 of them | no gap over 34 ms (max 22) | no gap over 34 ms (max 23) |
| Open the 5,000-line math note | 44, 35 ms | 48 ms |
| PageDown ×40 in it (~33 keys/s) | 41, 49 ms; per s o20 13, 28, 5 | 39, 45 ms; per s o20 20, 22 |
| Typing a line, Enter and a line in the middle (40 ms/key) | one 36 ms gap; per s o20 1, 3, 1, 2 | one 42 ms gap; per s o20 3, 3, 1, 0 |
| Search `meeting river` as you type | 35, 51 ms | 35, 54 ms |
| Graph open | 97, 74, 38, 49 ms | 96, 70, 38, 41 ms |
| **Canvas open (3,000 cards)** | **34 frames over 34 ms, 3.0 s in total, worst 185 ms, over ~5 s** | **7 frames over 34 ms, 0.66 s in total: six card-shell frames of 36–101 ms, then one 307 ms frame (the swap)** |
| Fit the canvas (Shift+1) | no gap over 34 ms | no gap over 34 ms |
| Quick switcher opened over the canvas | 266 ms | 271 ms |
| Base open | 72, 95 ms | 64, 101 ms |

The canvas open has far fewer and shorter hitches in total, but **a worse single peak**: the swap paints every batch in one 307 ms frame, where the worst of the before run's 34 frames was 185 ms. With software paint that one frame is a visible hitch; see Known gaps. The other rows differ by noise (no code change there). The after run also logged one 156 ms startup frame during the boot wait, before the first step. Interactive title-to-title settles (pan or zoom on the board) need pointer input and could not be timed in the real app.

Earlier real-app pairs are superseded. The round 1 pair (15:27/15:29) reused one vault. The round 2 pair (16:59/17:00) started from fresh vaults, but its switcher queries named no generated note, so Enter created empty notes: its cold and warm switch rows timed note creation and reopening empty files. Their canvas rows agree with this pair (32–33 frames and 2.9–3.1 s before, 7–8 frames and 0.66–0.7 s after, with a worst frame of 180–211 ms before against 312 ms after).

### Comparisons not available
- Real app, pointer input (graph pan/drag, canvas wheel/drag, base scroll, card drag during a settle): a headless seat with no input devices does not deliver `swaymsg seat … cursor` events to clients. Headless Chromium only.
- Real app at 5,000 notes: not run; the real-app pair is 20k only.
- Real app, result latency (keydown to results shown) for the switcher and search: the hitch meter logs frame gaps only. Result timing is headless only (table above).
- Real app with a GPU: unavailable in headless sway, so WebKit paint costs here are software costs.
- Headless typing latency by Event Timing in the long note: unusable (see above); frames and long tasks are reported instead.

## Known gaps (not fixed, and why)
- **Canvas zoom-in from fit (headless Chromium):** each ctrl+wheel zoom-in from the fitted 3,000-card board has one 68–80 ms long task. A trace shows the frame's own work is ~7 ms; the rest is `LayerTreeHost::WaitForCommitCompletion`, the main thread waiting on software raster (526 raster tasks, 343 ms in 320 ms). Raster per zoom-in is ~1,520 ms. Hiding the edge SVG cuts it to 385 ms; drawing edges at 2 px halves it. The cause: during the gesture, edges keep the stroke width of the band they were drawn at (24 board px at band −16) until the zoom settles, so the zoom-in rasters very thick strokes. Fixing it means restyling ~1,000 batch paths every gesture frame, against the canvas zoom design (one band at settle). Alternatively the world could stay a layer while at rest, which blurs a zoomed board in WebKitGTK; the CSS comment covers this. Neither was done. `test-canvas-lazy.mjs` does not hit this, because its zooms are single jumps. Deferring canvas work after the settle (50/100 ms) and the dot-grid variants tested (SVG dot, own layer) did not remove it.
- **Canvas in WebKitGTK, software paint:** opening still has one ~300 ms frame (307–312 ms in the paired runs; the swap paints every batch once) and seven 39–101 ms card-shell frames. The swap frame is a visible hitch and the worst single frame of the open (before, the worst was 180–211 ms), but it replaces 32–34 frames totalling 2.9–3.1 s. Splitting the swap would bring back the per-frame full-board repaints this round removed; inserting all shells at once would break the Chromium "no task over 50 ms" budget that CZ3 enforces. When the canvas was restored at app start, the shell chunks grew 209 → 623 ms, apparently because each inserted chunk repaints the whole fitted board (3,000 cards with shadows). Opening the quick switcher over the board costs ~250 ms the same way. A real GPU should shrink these costs, but that could not be measured here.
- **Graph at 20k:** the first build runs to completion on open (so the first frame has nodes): one 33–50 ms frame (and up to a 51 ms long task) in headless Chromium, 70–96 ms gaps in WebKit, before and after alike. Closing the graph tab at 20k once gave a 171 ms gap in WebKit (29–37 ms in the paired runs).
- **Paging through the long math note (real app):** PageDown ×40 at ~33 keys/s drops 7–30 frames a second (max 30–51 ms; before and after alike) while KaTeX renders newly shown lines. Typing in the same note stays at 1–3 frames over 20 ms a second.
- **Search at 20k:** 35–63 ms gaps while typing in the real app (every note matches `meeting`); 46–55 ms to results with 50–66 ms long tasks in headless, where the mock searches on the page.
- **Pointer input in the real app:** `swaymsg seat … cursor` does not reach clients in a headless seat with no input devices. Graph pan/drag, canvas wheel/drag and base scroll were measured only headless. `real-app-feel.sh` is keyboard-only.
- **Headless wheel-scroll frames:** fast flings (400 px every 30 ms) drop 18–29 of 84–90 frames on the long note, the base table and a trivial static page alike, with no frame over 50 ms of app work (Long Animation Frames: none). That is headless software compositing. At 100 px steps the math note scrolls with 1/90 over 20 ms.
- **Event Timing in headless runs:** see "Reading the table" above; the long-note keydown and canvas pointer-boundary durations are bench artifacts, not latency.
- **Found, not in scope:** every note switch in the real app logs an unhandled rejection, `plugin:window|set_title not allowed by ACL`: `capabilities/default.json` has no `core:window:allow-set-title`, so the OS window title never changes.

## Checks
Review round 3 fixes (1cba34a):
- `check-real-app-harness.sh`: 23/23 pass; 8 fail on 20edc24's scripts (log in this round's transcript; rerun with `bash scripts/check-real-app-harness.sh`).
- Real-app pair rerun through the gate from fresh vaults; both runs verified by the driver's tab-history and file-list checks.
- No app or test code changed in round 3 (only the harness scripts and this file), so the round 2 suite results below still apply.

Review round 2 fixes (from f2b1d5c on):
- `edges.test.ts` drag test with the grown clipped tile: fails on 30f6313, passes now. `check-real-app-harness.sh`: 14/14 pass; 4 fail on 30f6313's script.
- Switcher pairs rerun through the gate (6 runs, `paired-r2/`), real-app pair rerun from fresh vaults (2 runs).
- `tsc --noEmit`: pass. Full `npm test` (`/tmp/grove-s1208-sm-logs/npmtest-r2.log`): every script before vitest passed, including `test-feel.mjs` (graph 241 frames, p95 16.7, max 16.8, 0 long tasks). Vitest stopped the chain on one timing check, `unlinked.test.ts` "is quick on a long note" (302.6 ms against < 300, code this branch does not touch). The chain from vitest on was then rerun command by command (`rest-r2.log`, 92 commands plus posttest). That run had a vitest failure and a `test-bases-edge.mjs` scroll timing miss (max 33.4) as well as the known `test-r27a.mjs` and `test-r27g.mjs` failures. Run alone afterwards, `unlinked.test.ts` passed 4/4, the whole of vitest passed 2,018/2,018, and `test-bases-edge.mjs` passed (max 16.8 ms). `test-canvas-lazy.mjs` passed in the chain, including the interrupted title-to-title checks.

Review round 1 fixes (from 4634663 on):
- `tsc --noEmit`: pass (after 8a8d528; the first r1 run caught an untyped test array).
- `vitest`: 133 files, 2,018 tests pass, including the three new `edges.test.ts` cases. With 808c91a's `edges.ts` the drag-during-stage and retire tests fail (2 of 6).
- Full `npm test` (`/tmp/grove-s1208-sm-logs/npmtest-r1.log`): every script before vitest passed, including `test-feel.mjs` (graph 241 frames, p95 16.7, max 16.8, 0 long tasks; folder max 16.8). The browser chain passed through `test-canvas-lazy.mjs` (open batch frames 1, interrupted swap `{"added":[339],"removed":[339]}`, clean paths, `CZ3_TASKS []`) and stopped at `test-r27a.mjs`. The other 65 commands, posttest included, were then run one after another (`rest-r1.log`): all pass except `test-r27g.mjs`.
- `test-r27a.mjs` ("status bar is a right-hand cluster") and `test-r27g.mjs` ("pills are 13px…") fail the same way with main's `edges.ts` and `hitchMeter.ts` swapped in: existing failures in this environment, on UI this branch does not touch. Not investigated further.
- Harness guards: `real-app-vault.mjs` refuses `/tmp/grove-playground`, a `..` path, a symlinked vault and a nonexistent one, and fails with `ELOOP` on a symlinked fixture file (its target was not created). `real-app-feel.sh` refuses a nonexistent vault, a symlinked vault, a `..` path and a vault containing a symlink. The driver ran end to end twice (the paired runs above), each in its own `mktemp` directory.
- Tracked screenshots rewritten by the runs were restored (`git checkout -- rebuild/round*-shots`).
- Before round 1: the same `test-r27a`/`test-r27g` result, and the first full run's 3 `edges.test.ts` failures (no `createDocumentFragment` in the DOM stub) led to the `<g>` stage (6324599).

## Net line change
Against the branch point 180a5b8, excluding the brief and this file:
- App source: `src/canvas/edges.ts` +60/−20, `src/shell/hitchMeter.ts` +23/−4 (dev only). Net +59.
- Tests: `src/canvas/edges.test.ts` +60/−3, `scripts/test-canvas-lazy.mjs` +19/−2.
- Measurement and harness scripts, not in `npm test`: `scripts/bench-s1208.mjs` (318), `scripts/real-app-feel.sh` (135), `scripts/real-app-vault.mjs` (40), `scripts/check-real-app-harness.sh` (67).
