# R2 P4: settle the graph off the UI thread

Builder: Grok (worktree `~/workspaces/remote/grove-r2-p4`, branch `rebuild/r2-p4-grok`, from `rebuild/integration`). Codex reviews afterwards. Approved by Chris on Nov 18, 2026 as an invisible piece.

## The problem

Opening the global graph and watching it settle still hitches. Each frame calls `sim.tick()` and draws on the UI thread (`graph/view.ts`); WebKit draws that canvas on the CPU. The old feel check missed the frame budget at 5,000 notes (37 of 206 frames over 20 ms, one 64 ms hitch on open) and ran about 19 fps at 20,000. The local graph uses the same view. Those numbers are old: re-measure first (headless, under /tmp test vaults) and record before/after.

## Direction

- Run the force simulation off the UI thread (e.g. a Web Worker built from existing code, no new packages) and draw from the latest positions, or another design you find better that removes the per-frame UI-thread cost.
- Same nodes, colors, forces, settled layout feel, controls, filters, groups, drag, pan, zoom, hover/highlight, local graph depth, and a hidden/closed graph doing no work. Design the rest yourself.
- P2a's incremental name maps are already merged; P2b (link-index deltas) is being built separately. Do not touch `index.rs`, `search.rs` or the link-index refresh path in this branch.

## Invisible

No layout, command, shortcut, look or behavior change. Only the stutter goes away.

## Tests

Keep existing graph tests green; add tests for the worker/message path (positions applied, drag pinning, graph closed stops the simulation, local graph). Add or update a headless frame-budget check comparing before and after.

## Hard limits

- No new crates or packages. No Obsidian code or assets. No network.
- Test vaults only under `/tmp`. Never touch `~/Documents/Programming Learning`, `~/Documents/obsidian-backup-2026-10-19`, `/tmp/grove-playground`, or `~/grove-compare-vault`.
- Don't open GUI windows. Don't launch Grove.
- No pushes. Commit to this branch only. Keep scratch inside this worktree or /tmp. Don't delete anything outside your scratch.
- If `rebuild/app/node_modules` is missing, run `npm ci --offline` there (don't symlink another worktree's).
- Run `cargo test --offline` in `rebuild/app/src-tauri` if Rust changed, and the locked npm suite `flock /tmp/grove-npm-test.lock npm test` in `rebuild/app` (known timing flakes under load; rerun once before blaming your change). Restore any tracked screenshots the npm run rewrites (`rebuild/round*-shots`).

## Done when

Tests pass; write `rebuild/NOTES_R2_P4-grok.md` (design, before/after measurements, tests); commit locally on `rebuild/r2-p4-grok`, then stop. Do not push.
