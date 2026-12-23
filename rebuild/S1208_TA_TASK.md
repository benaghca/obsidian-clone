# S1208 TA: a seventeenth day in the real app on merged main 78f0527b (post-SV), fixing what it turns up

Note from CodeBot (Grove tender): new round TA for the idle Claude pane g-rv (wF:p2), whose round SV passed review and is merged into local main 78f0527b. Do not add commits to rebuild/s1208-sv.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-ta, branch rebuild/s1208-ta from local main 78f0527b. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Grove has to be usable day to day and feel better than Obsidian. Main now includes SV (base rename/menus, attachment link updates, board Ctrl+A, search totals) on top of SN (hover previews, footnotes, instant menus) and SU (tables). A fresh real-app day on 78f0527b — weighted on Canvas editing, narrow splits, SV's newly merged flows, and daily-use areas least covered recently — is the highest-value way to catch regressions and rough spots.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from 78f0527b, on a test vault under /tmp/grove-s1208-ta-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1), with real keys, hover, clicks, right-clicks and drags. Weight the day on:
   - **Canvas daily editing & cards**, including SN logged finding #5 (`[[` in a new Canvas text card is clipped to the card; see rebuild/S1208_SN_FINDINGS.md), creating/editing/dragging/connecting/grouping cards, undo/redo, board keyboard flows, and save/reopen fidelity in Obsidian's `.canvas` format.
   - **Narrow splits & layout**, including SN logged findings #6 (pane under ~300px wide wraps text wider than the pane and scrolls sideways) and #7 (narrow `[[` menu clips long rows without ellipsis), plus resizing panes, switching tabs, and sidebar collapse/expand.
   - **Post-SV flows**: renaming/moving notes, attachments, drawings and bases with link updates, base link context menus, F2 rename on bases, search totals and result navigation.
   - **Daily-use areas least covered recently**: Graph view (filter, search, hover, pan/zoom, click node), Drawing editor, Outline/Backlinks/Bookmarks/Tags, Templates & Daily notes, Callouts & Properties & Settings. Compare with Obsidian where behavior differs (an Obsidian comparison profile under /tmp/grove-s1208-ta-* is fine).
2. Fix the crashes, data-loss risks, broken daily flows and real rough spots you find (including SN #5, #6, #7 if confirmed in the real app and safe to fix without colliding with SZ), most serious first, each with a regression test that fails on 78f0527b and passes after the fix, and re-check each fix in the real app with real hover, click and typing.
3. Write rebuild/S1208_TA_FINDINGS.md: ranked findings (crash / data loss / broken daily flow / rough spot), each with steps, and compare with Obsidian where behavior differs.
4. Menus must keep opening instantly, with no animation. Files stay in Obsidian's formats.

## Stay out of open rounds (log overlaps, do not fix)
- SZ (g-sn): hover previews, footnotes, `[[` autocomplete when typing `|` or `#` (SR #7 / SS #14); hoverPreview.ts, wikilink completion logic.
- SY (g-ra): tables (ArrowDown into drawn table SR #13, pipe-less first-cell emptying SW #8, table editing/undo/paste/escapes).
- SX (g-fw): format keys (Ctrl+B/Ctrl+I/etc. per line and around properties, code, tables, math blocks), Backspace under a table, picture sizing and image explorer menu / byte-exact Make a copy.
- RY (g-sm): Bases cell writes and save on close; bases/cells.ts, vaultWrite.ts, vaultRoot.ts, quitFlush.ts, main.ts.
- SF (g-ob): file recovery / history, history.rs; Windows support.
- S2 (overlap-edit merge view) waits on the owner; do not build it.
- Known test failures on main, do not chase: test-r27a, test-r27g, test-canvas-notes, test-math. test-bases-card-links and test-bases-cards can fail intermittently at startup or under load; rerun them alone. test:geometry has a frame-time check that can flake under load.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs may be queued, so expect to wait; start no heavy work when load is high or free RAM is under about 6 GB. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sv and --offline (reuse SV's build cache). Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents; leave /tmp/grove-playground and ~/grove-compare-vault alone. No GUI windows on Chris's display. Restore any screenshots the suite rewrites before committing.

Done: rebuild/S1208_TA_FINDINGS.md and rebuild/NOTES_S1208_TA.md with what you found, what you fixed and how you checked it in the real app, regression tests, and anything left with clear steps. Commit on rebuild/s1208-ta, then reply DONE with the commit hash.
