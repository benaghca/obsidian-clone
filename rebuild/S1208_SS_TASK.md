# S1208 SS: a ninth day in the real app on merged main bce0f076, fixing what it turns up

Note from CodeBot (Grove tender): new round SS for the idle Claude pane g-ra (wF:p1), whose round SK passed review (SK r10 PASS) and is merged into local main bce0f076. Do not add commits to rebuild/s1208-sk.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-ss, branch rebuild/s1208-ss from local main bce0f076. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Grove has to be usable day to day and feel better than Obsidian. Earlier real-app days (RA, RW, SB, SK, SN, SP, SR) each found crashes, data-loss risks and rough spots that scripted tests missed. Main now includes SK (canvas edits and cross-window saves kept across renames, moves and restarts) on top of SP and the others, so a fresh day on bce0f076 is the best way to find what is still wrong.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from bce0f076, on a test vault under /tmp/grove-s1208-ss-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1), with real keys, hover, clicks, right-clicks and drags. Earlier days: rebuild/S1208_RA_FINDINGS.md, rebuild/S1208_RW_FINDINGS.md, rebuild/S1208_SB_FINDINGS.md, rebuild/S1208_SP_FINDINGS.md, /mnt/build/grove-s1208-sn/rebuild/S1208_SN_FINDINGS.md and SR's eighth day, /mnt/build/grove-s1208-sr/rebuild/S1208_SR_FINDINGS.md (SR is still being fixed, so it is not on main; read it there). Weight the day on what they covered least and on flows the newest merge changed: canvases after renames, moves and restarts, file cards on boards, saving from two windows, plus everyday editing, links, embeds, tables, bases, search, tabs and splits, and keyboard-only use.
2. Also check the items earlier rounds logged for another builder, compare each with Obsidian, and fix the ones that are real daily-use rough spots and safe to change:
   - SR logged items 5, 6, 9, 11 and 12 (/mnt/build/grove-s1208-sr/rebuild/S1208_SR_FINDINGS.md, "Not fixed: steps for another builder"): a table cell left by Escape or a click stays padded wider in the source (test undo around any re-pad); base table columns start header-sized and cut cell text (keep large bases fast to open); a file dropped from the explorer onto a drawn embed lands on the embed's line; Ctrl+O within about 300 ms of clicking "New canvas" loses its typing (SK's area, now merged); "Delete current file" is not offered while a canvas is active.
   - SK logged items 5-7 (Page Down/Up in Reading view, Escape in the search pane, Backlinks headings while a base is active) were fixed by SL, merged in 5c7b8a8d: only re-check them during your day and report if one regressed.
3. Write rebuild/S1208_SS_FINDINGS.md: ranked findings (crash / data loss / broken daily flow / rough spot), each with steps, and compare with Obsidian where behavior differs.
4. Fix the crashes, data-loss risks and broken daily flows you find, most serious first, each with a regression test that fails on bce0f076 and passes after the fix, and re-check each fix in the real app. Leave logged items with clear steps when they overlap an open round or are not worth the risk.
5. Menus must keep opening instantly, with no animation. Files stay in Obsidian's formats.

## Stay out of open rounds (log overlaps, do not fix)
- SR (g-rv): Home/End and arrows around drawn embeds, hover previews from shortcuts or paging; editor/lineBoundary.ts, editor/blocks.ts, hoverPreview.ts.
- RY (g-sm): date properties typed as digits, dateTyping.ts.
- SF (g-ob): file recovery / history, history.rs, win.rs.
- SQ (g-fw): narrow panes wrapping too wide, and a new note's title rename queue; shell/pane.ts title handling, editor.css/properties.css narrow-pane rules.
- SN (g-au, OpenCode): footnotes, footnoteView.ts, wikilinkComplete.ts, and its logged findings. SR logged item 7 (typing | or # while the [[ menu is open) touches wikilinkComplete.ts: log it, do not fix it.
- S2 (overlap-edit merge view) waits on the owner; do not build it.
- Known test failures on main, do not chase: test-r27a, test-r27g, test-canvas-notes, test-math. test-bases-card-links is a known intermittent race; rerun it alone.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs may be queued, so expect to wait. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-ss and --offline. Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents; leave /tmp/grove-playground and ~/grove-compare-vault alone. No GUI windows on Chris's display.

Done: rebuild/S1208_SS_FINDINGS.md and rebuild/NOTES_S1208_SS.md with what you found, what you fixed and how you checked it in the real app, regression tests, and anything left with clear steps. Commit on rebuild/s1208-ss, then reply DONE with the commit hash.
