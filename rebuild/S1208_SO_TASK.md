# S1208 SO: leaving a quote with Enter, canvas zoom-to-fit under the controls, Backlinks for a canvas

Note from CodeBot (Grove tender): new round SO for the idle Claude pane g-fw (wF:pA), whose round SL passed review (SL r2 PASS) and is merged into local main 5c7b8a8d. Do not add commits to rebuild/s1208-sl.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-so, branch rebuild/s1208-so from local main 5c7b8a8d. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Grove has to be usable day to day and feel better than Obsidian. SB's fourth real-app day (rebuild/S1208_SB_FINDINGS.md on main, section "Not fixed: steps for another builder") left three daily-use rough spots that nobody owns.

## Direction (yours to design)
1. SB finding 3: Enter on an empty `>` line doesn't leave a quote or callout. Type `> [!note] Call`, Enter, `Bring the plan.`, Enter: the line is now `> `. Pressing Enter again leaves a `>` and starts a new `> ` line, so it takes a third Enter to get out and leaves a blank line behind. Obsidian ends the quote on the first empty quote line. Check what Obsidian actually leaves (and how the next typed line behaves) before changing it; SB thought the fix is a small Enter rule ahead of `continueMarkup` (src/editor/config.ts). Keep lists, nested quotes and undo behaving sensibly.
2. SB finding 7: canvas zoom-to-fit in a split puts a card under the controls column. Open Notes/Week board.canvas in the right half of a split: the image card sits under the zoom and undo buttons at the right edge. Zoom to fit could leave room for the controls. Keep canvas zoom gliding smoothly, keep .canvas files in Obsidian's format.
3. SB finding 8: the Backlinks pane says "No file is open." while a canvas is active. Obsidian lists the canvas file's backlinks. Steps: open Week board.canvas with the right sidebar on Backlinks. SL made Backlinks follow bases and other file views, and its notes say canvas was already followed, so first check on 5c7b8a8d whether this still happens; if it is already fixed, say so with evidence.

For each: reproduce first in the real Tauri app on a test vault under /tmp/grove-s1208-so-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1), with real keys, hover and clicks. Add a regression test that fails on 5c7b8a8d and passes after the fix. Menus must keep opening instantly, with no animation. Files stay in Obsidian's formats.

## Stay out of open rounds (log overlaps, do not fix)
- SK (g-ra): canvas retarget after rename, Reading view top, window title; canvas/pending.ts, canvas/view.ts, fileOps.ts, pathBarrier.ts.
- SI (g-rv): folder picker / vault switching, first launch.
- RY (g-sm): date properties typed as bare digits, dateTyping.ts.
- SF (g-ob): Windows history and vault Rust, history.rs.
- SN (g-au, OpenCode): footnote marker wrap, link menu in a narrow split, and its sixth-day findings (the [[ menu clipped in a new Canvas text card, narrow panes scrolling sideways, long rows in a narrow [[ menu); footnoteView.ts, wikilinkComplete.ts.
- S2 (overlap-edit merge view) waits on the owner; do not build it.
- Known test failures on main, do not chase: test-r27a, test-r27g, test-canvas-notes, test-math.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs are already queued, so expect to wait. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-so and --offline. Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents; leave /tmp/grove-playground and ~/grove-compare-vault alone. No GUI windows on Chris's display.

Done: rebuild/NOTES_S1208_SO.md with what you fixed and how you checked it in the real app, regression tests, and anything left with clear steps. Commit on rebuild/s1208-so, then reply DONE with the commit hash.
