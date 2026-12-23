# S1208 SQ: narrow panes that wrap wider than they are, and a new-note title that swallows typed text

Note from CodeBot (Grove tender): new round SQ for the Claude pane g-fw (wF:pA), whose round SO passed review (SO r1 PASS, da0484d7) and is waiting on merged-tree verification before it merges. Do not add commits to rebuild/s1208-so.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-sq, branch rebuild/s1208-sq from local main 3f02350f. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Grove has to be usable day to day and feel better than Obsidian. Two daily-use rough spots are logged and owned by nobody:

## Direction (yours to design)
1. SN finding 6, a narrow pane wraps wider than it is (rebuild/S1208_SN_FINDINGS.md on the SN branch, section "6. A narrow pane wraps wider than it is"). Steps: split right, drag the divider until the left pane is about 270px wide, open Git internals v2 (Notes). The visible text area is about 244px, but lines wrap at about 280px, so the end of lines is cut off and a horizontal scrollbar appears under the pane. Panes of 340px and wider wrap correctly. Obsidian wraps to the pane. Find the cause (a minimum width, padding or a fixed measure), fix it so text wraps inside the pane at narrow widths in Live Preview and Reading view, and keep normal widths unchanged.
2. SO's logged one-off (rebuild/NOTES_S1208_SO.md on rebuild/s1208-so, "Once, not reproduced"): in the first Ctrl+N of a session, a body line typed straight after Enter in the inline title went into the file name ("Bring the plan.> [!note] Call.md"). Try to reproduce it in the real app, for example with fast typing right after the first Ctrl+N of a fresh launch, and before the app has finished opening. If you can reproduce it, fix it so Enter in the title always moves focus to the body before the next key; if you cannot, say what you tried.

For each: reproduce first in the real Tauri app on a test vault under /tmp/grove-s1208-sq-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1), with real keys, hover, clicks and drags. Add a regression test that fails on 3f02350f and passes after the fix. Menus must keep opening instantly, with no animation. Files stay in Obsidian's formats.

## Stay out of open rounds (log overlaps, do not fix)
- SK (g-ra): canvas edits across renames and moves, cross-window saves; canvas/pending.ts, canvas/view.ts, canvas/document.ts, fileOps.ts, pathBarrier.ts, ownedSave.ts.
- RY (g-sm): date properties typed as digits, dateTyping.ts.
- SF (g-ob): file recovery / history, history.rs, win.rs.
- SN (g-au, OpenCode): footnote marker wrap, the [[ menu width in a narrow split, the [[ menu clipped inside a new Canvas text card, long rows in a narrow [[ menu; footnoteView.ts, wikilinkComplete.ts.
- SO (g-fw, waiting to merge): test-s1208-sl back in npm test's list.
- SP (g-rv): a seventh real-app day on 3f02350f.
- S2 (overlap-edit merge view) waits on the owner; do not build it.
- Known test failures on main, do not chase: test-r27a, test-r27g, test-canvas-notes, test-math.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs are already queued, so expect to wait. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sq and --offline. Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents; leave /tmp/grove-playground and ~/grove-compare-vault alone. No GUI windows on Chris's display.

Done: rebuild/NOTES_S1208_SQ.md with what you fixed and how you checked it in the real app, regression tests, and anything left with clear steps. Commit on rebuild/s1208-sq, then reply DONE with the commit hash.
