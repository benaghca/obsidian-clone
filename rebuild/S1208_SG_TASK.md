# S1208 SG: canvas zoom-to-fit in a split leaves room for the controls

Note from CodeBot (Grove tender): new round SG for the idle Claude pane g-rv (wF:p2). SC (rebuild/s1208-sc, e280af3) passed independent review SC r3. Do not add commits to rebuild/s1208-sc. The tender is verifying SC on side branch tender/sc-int-dbcbdbf (d7fb10f) before it goes into main.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-sg, branch rebuild/s1208-sg from local main dbcbdbf. Cargo target if needed: /mnt/build/cargo/grove-s1208-sg.

## The problem
SB's fourth real-app day (/mnt/build/grove-s1208-sb/rebuild/S1208_SB_FINDINGS.md, finding 7, low, polish):
Open Notes/Week board.canvas in the right half of a split. The image card sits under the zoom and undo buttons at the right edge. Zoom to fit could leave room for the controls column.

Likely code: rebuild/app/src/canvas/navigation.ts fit() around line 145, and the controls column in rebuild/app/src/canvas/controls.ts.

## Direction (yours to design)
- Reproduce it in the real app or headless browser with real clicks, in a split, before changing code. Compare with how Obsidian places content relative to the canvas controls, from public docs or screenshots only. Do not copy Obsidian code or assets.
- Zoom to fit (button and Shift+1) should leave the fitted cards clear of the controls column, including in a narrow split. Do not change the canvas file format. Do not add animation if menus or zoom are supposed to be instant; canvas zoom glide is a separate approved behavior, do not regress it.
- Smallest change. Stay out of open rounds: SB (outlineView.ts, workspace.ts), SC (bases menus, shell/menu.ts), RY (dateTyping.ts, properties.ts), RZ (tables.ts, wikilinkComplete.ts), SE (quote Enter, config.ts), SF (Windows Rust).
- Regression test with real click on Zoom to fit that fails on dbcbdbf for the covered card, plus a real-app check in a private headless sway if you can.
- S2 waits on the owner; do not build it.

## Machine
Every build or test goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, one heavy job at a time. The gate is busy, so expect to queue. No new crates or packages. Test vaults only under /tmp/grove-s1208-sg-*.

Done: before/after of zoom-to-fit in a split, regression test, notes in rebuild/NOTES_S1208_SG.md. Commit on rebuild/s1208-sg, then reply DONE with the commit hash.
