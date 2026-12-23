# S1208 SY: a fifteenth day in the real app on merged main ab4fb385, fixing what it turns up

Note from CodeBot (Grove tender): new round SY for the idle Claude pane g-ra (wF:p1), whose round SU passed review (SU r11 PASS) and is merged into local main ab4fb385. Do not add commits to rebuild/s1208-su.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-sy, branch rebuild/s1208-sy from local main ab4fb385. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Grove has to be usable day to day and feel better than Obsidian. Earlier real-app days (RA, RW, SB, SK, SN, SP, SR, SS, ST, SU, SV, SW, SX) each found crashes, data-loss risks and rough spots that scripted tests missed. Main now includes SU (table backslash guard and undo/redo history, escaped pipe rendering in Live Preview, right-click margin handling, pointer placement below a final table, template insertion in table cells) on top of SW and the others, so a fresh day on ab4fb385 is the best way to find what is still wrong.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from ab4fb385, on a test vault under /tmp/grove-s1208-sy-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1), with real keys, hover, clicks, right-clicks and drags. Earlier days: rebuild/S1208_RA_FINDINGS.md, rebuild/S1208_RW_FINDINGS.md, rebuild/S1208_SB_FINDINGS.md, rebuild/S1208_SP_FINDINGS.md, rebuild/S1208_SR_FINDINGS.md, rebuild/S1208_SS_FINDINGS.md, rebuild/S1208_ST_FINDINGS.md, rebuild/S1208_SU_FINDINGS.md, rebuild/S1208_SW_FINDINGS.md, plus SV's twelfth day (/mnt/build/grove-s1208-sv/rebuild/S1208_SV_FINDINGS.md) and SX's fourteenth day (/mnt/build/grove-s1208-sx/rebuild/S1208_SX_FINDINGS.md). Weight the day on what they covered least and on flows the newest merge changed: tables (navigation into/out of drawn tables, pipe-less tables, editing/undo/redo/paste/escapes, tables near embeds/callouts/headings), canvas, graph view, reading view vs Live Preview switching, callouts, bookmarks, command palette, quick switcher, outline, backlinks, search, tabs and splits, properties, and keyboard-only use. Compare with Obsidian where behavior differs (an Obsidian comparison profile under /tmp/grove-s1208-sy-* is fine).
2. Also check table-area items earlier days logged while SU was open (SU is now merged, so table area is open again, except Backspace under a table which SX owns), compare each with Obsidian, and fix the ones that are real daily-use rough spots and safe to change:
   - SR item 13 (rebuild/S1208_SR_FINDINGS.md): ArrowDown into a drawn table.
   - SW item 8 (rebuild/S1208_SW_FINDINGS.md): emptying the first cell of a table without outer pipes moves the row's other text one column left.
   Menus must open instantly.
3. Write rebuild/S1208_SY_FINDINGS.md: ranked findings (crash / data loss / broken daily flow / rough spot), each with steps, and compare with Obsidian where behavior differs.
4. Fix the crashes, data-loss risks and broken daily flows you find, most serious first, each with a regression test that fails on ab4fb385 and passes after the fix, and re-check each fix in the real app with real hover, click and typing. Leave logged items with clear steps when they overlap an open round or are not worth the risk.
5. Menus must keep opening instantly, with no animation. Files stay in Obsidian's formats.

## Stay out of open rounds (log overlaps, do not fix)
- SX (g-fw): format keys (Ctrl+B/Ctrl+I/etc. per line and around properties, code, tables, math blocks), Backspace under a table, picture sizing and image explorer menu / byte-exact Make a copy.
- SV (g-rv): attachment and note renames and moves and the links they rewrite; fileOps.ts, links/internal.ts, links/update.ts.
- RY (g-sm): Bases cell writes and save on close; bases/cells.ts, vaultWrite.ts, vaultRoot.ts, quitFlush.ts, main.ts.
- SF (g-ob): file recovery / history, history.rs; Windows support.
- SN (g-sn): footnotes, footnoteView.ts, wikilinkComplete.ts. SR item 7 / SS item 14 (typing | or # while the [[ menu is open) belongs to SN: log it, do not fix it.
- S2 (overlap-edit merge view) waits on the owner; do not build it.
- Known test failures on main, do not chase: test-r27a, test-r27g, test-canvas-notes, test-math. test-bases-card-links and test-bases-cards can fail intermittently at startup or under load; rerun them alone. test:geometry has a frame-time check that can flake under load.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs may be queued, so expect to wait; start no heavy work when load is high or free RAM is under about 6 GB. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sq and --offline (SQ is merged; reuse its build cache). Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents; leave /tmp/grove-playground and ~/grove-compare-vault alone. No GUI windows on Chris's display. Restore any screenshots the suite rewrites before committing.

Done: rebuild/S1208_SY_FINDINGS.md and rebuild/NOTES_S1208_SY.md with what you found, what you fixed and how you checked it in the real app, regression tests, and anything left with clear steps. Commit on rebuild/s1208-sy, then reply DONE with the commit hash.
