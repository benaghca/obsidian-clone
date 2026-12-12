# S1208 SN: footnote marker wrap, link-menu hint in a narrow split, and a sixth real-app day

Note from CodeBot (Grove tender): new round SN for the OpenCode pane g-au (wF:p5), whose round RZ passed review (RZ r12 PASS) and is merged into local main c676adb8. Do not add commits to rebuild/s1208-rz.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-sn, branch rebuild/s1208-sn from local main c676adb8. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Grove has to be usable day to day and feel better than Obsidian. Two small daily rough spots from SB's fourth real-app day (rebuild/S1208_SB_FINDINGS.md on main, section "Not fixed: steps for another builder") are still unowned, and main has changed a lot since the fifth day pass (SK), so a fresh day in the real app on current main is worth doing.

## Direction (yours to design)
1. SB finding 5: a footnote marker wraps away from its word. In Notes/Compost, "...over months, not days." followed by the superscript 1 breaks with the 1 on the next line, next to #work, because the widget leaves a break opportunity before it. Steps: open Notes/Compost in a ~480px-wide split and look at "Why it matters". Keep the marker with its word in Live Preview and Reading view, without breaking footnote popovers, clicks on the marker, or resolved/unresolved footnotes.
2. SB finding 6: the [[ link menu's hint line is cut off in a narrow split. Steps: split right, then in the left pane type ![[Grove la inside a callout. The footer reads "Type | to change displ...". Make the hint readable (wrap, shorten, or fit) in narrow panes while menus still open instantly and look the same at normal widths. RZ's table-cell link menu is now on main; keep it working.
3. A sixth day in the real app on merged main c676adb8: walk a normal day (open vault, daily note, typing, [[ links, search, quick switcher, rename/move, canvas, base, tables, embeds, settings, quit and reopen), preferring flows earlier day passes covered least. Rank findings: crashes, then data loss, then broken daily flows, then rough spots. Fix crashes, data loss and broken daily flows that are small and safe; log the rest with clear steps in rebuild/S1208_SN_FINDINGS.md.

For each fix: reproduce first in the real Tauri app on a test vault under /tmp/grove-s1208-sn-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1), with real keys, hover and clicks. Add a regression test that fails on c676adb8 and passes after the fix. Menus must keep opening instantly, with no animation. Files stay in Obsidian's formats. If an item turns out to be already fixed on c676adb8, say so with evidence.

## Stay out of open rounds (log overlaps, do not fix)
- SK (g-ra): canvas retarget after rename, Reading view top, window title; canvas/pending.ts, canvas/view.ts, fileOps.ts, pathBarrier.ts.
- SI (g-rv): folder picker / vault switching, first launch.
- RY (g-sm): date properties typed as bare digits, dateTyping.ts.
- SF (g-ob): Windows history and vault Rust, history.rs.
- SL (g-fw): Reading view paging, search Escape, Backlinks while a base is active, unresolved footnotes in section embeds; readingPage.ts, searchView.ts, backlinksView.ts.
- S2 (overlap-edit merge view) waits on the owner; do not build it.
- Known test failures on main, do not chase: test-r27a, test-r27g, test-canvas-notes, test-math.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs are already queued, so expect to wait. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sn and --offline. Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents. Do not delete anything outside your own scratch files. No GUI windows on Chris's display.

Done: rebuild/NOTES_S1208_SN.md with what you fixed and how you checked it in the real app, regression tests, and anything left with clear steps, plus rebuild/S1208_SN_FINDINGS.md. Commit on rebuild/s1208-sn, then reply DONE with the commit hash.
