# S1208 SP: a seventh day in the real app on merged main, fixing what it turns up

Note from CodeBot (Grove tender): new round SP for the idle Claude pane g-rv (wF:p2), whose round SI passed review (SI r11 PASS) and is merged into local main 3f02350f. Do not add commits to rebuild/s1208-si.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-sp, branch rebuild/s1208-sp from local main 3f02350f. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Grove has to be usable day to day and feel better than Obsidian. Earlier real-app days (RA, RW, SB, SN) each found crashes, data-loss risks and rough spots that scripted tests missed. Main now includes SI (vault Create and switching), SJ (PDF export), RZ (table link menu), SL (Reading view paging, search Escape, Backlinks for bases) and others, so a fresh day on 3f02350f is the best way to find what is still wrong.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from 3f02350f, on a test vault under /tmp/grove-s1208-sp-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1), with real keys, hover, clicks, right-clicks and drags. Earlier days: rebuild/S1208_RA_FINDINGS.md, rebuild/S1208_RW_FINDINGS.md, rebuild/S1208_SB_FINDINGS.md, and SN's day (rebuild/S1208_SN_FINDINGS.md on rebuild/s1208-sn, /mnt/build/grove-s1208-sn). Weight the day on what they covered least and on flows the newest merges changed: creating and opening vaults (including refused paths and the Manage vaults notices), switching vaults, export to PDF, links inside tables, Reading view paging and tab switches, search with Escape, Backlinks for bases and canvases, file recovery, canvas edits across a rename, date properties, and Windows-only paths only as far as Linux can show.
2. Write rebuild/S1208_SP_FINDINGS.md: ranked findings (crash / data loss / broken daily flow / rough spot), each with steps, and compare with Obsidian where behavior differs.
3. Fix the crashes, data-loss risks and broken daily flows you find, most serious first, each with a regression test that fails on 3f02350f and passes after the fix, and re-check each fix in the real app. Leave logged items with clear steps when they overlap an open round or are not worth the risk.
4. Menus must keep opening instantly, with no animation. Files stay in Obsidian's formats.

## Stay out of open rounds (log overlaps, do not fix)
- SK (g-ra): canvas edits across renames and moves, cross-window saves; canvas/pending.ts, canvas/view.ts, canvas/document.ts, fileOps.ts, pathBarrier.ts, ownedSave.ts.
- RY (g-sm): date properties typed as digits, dateTyping.ts.
- SF (g-ob): file recovery / history, history.rs, win.rs.
- SN (g-au, OpenCode): footnote popovers and marker wrap, the [[ menu in a narrow split, and its logged findings ([[ menu clipped inside a new Canvas text card, narrow panes wrapping too wide and scrolling sideways, long rows in a narrow [[ menu cut off).
- SO (g-fw): Enter on an empty quote line, canvas zoom-to-fit in a split, Backlinks for a canvas, and putting test-s1208-sl back into npm test (it is missing from main's test list).
- S2 (overlap-edit merge view) waits on the owner; do not build it.
- Known test failures on main, do not chase: test-r27a, test-r27g, test-canvas-notes, test-math.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs are already queued, so expect to wait. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sp and --offline. Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents; leave /tmp/grove-playground and ~/grove-compare-vault alone. No GUI windows on Chris's display.

Done: rebuild/S1208_SP_FINDINGS.md and rebuild/NOTES_S1208_SP.md with what you found, what you fixed and how you checked it in the real app, regression tests, and anything left with clear steps. Commit on rebuild/s1208-sp, then reply DONE with the commit hash.
