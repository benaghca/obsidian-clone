# S1208 ST: a tenth day in the real app on merged main 136c54c4, fixing what it turns up

Note from CodeBot (Grove tender): new round ST for the idle Claude pane g-rv (wF:p2), whose round SR passed review (SR r6 PASS) and is merged into local main 136c54c4. Do not add commits to rebuild/s1208-sr.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-st, branch rebuild/s1208-st from local main 136c54c4. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Grove has to be usable day to day and feel better than Obsidian. Earlier real-app days (RA, RW, SB, SK, SN, SP, SR, SS) each found crashes, data-loss risks and rough spots that scripted tests missed. Main now includes SR (arrow keys and caret placement beside embeds and wrapped lines, hover previews from shortcuts or paging) on top of SK and the others, so a fresh day on 136c54c4 is the best way to find what is still wrong.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from 136c54c4, on a test vault under /tmp/grove-s1208-st-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1), with real keys, hover, clicks, right-clicks and drags. Earlier days: rebuild/S1208_RA_FINDINGS.md, rebuild/S1208_RW_FINDINGS.md, rebuild/S1208_SB_FINDINGS.md, rebuild/S1208_SP_FINDINGS.md, /mnt/build/grove-s1208-sr/rebuild/S1208_SR_FINDINGS.md, and SS's ninth day, /mnt/build/grove-s1208-ss/rebuild/S1208_SS_FINDINGS.md (SS is still being fixed, so it is not on main; read it there). Weight the day on what they covered least and on flows the newest merge changed: arrows, Home/End and caret placement around embeds and wrapped lines, hover previews after shortcuts and paging, plus everyday editing, links, embeds, tables, bases, search, tabs and splits, and keyboard-only use.
2. Also check the items SS logged for another builder, compare each with Obsidian, and fix the ones that are real daily-use rough spots and safe to change:
   - SS logged items 8-13 (/mnt/build/grove-s1208-ss/rebuild/S1208_SS_FINDINGS.md, "Not fixed: steps for another builder"): closing a split's last tab with a base or board on the other side leaves focus on the page; Ctrl+Shift+T after closing a split's last tab reopens it as the first tab of the remaining group; search results by keyboard (Down moves between files not matches, Enter opens the file at its top rather than at the match); undo through table edits passes through unevenly padded states; a base tab is not the "current file" for Delete, Move, Reveal and Copy path; a board tab left nameless stays so in a restored layout.
   - SS item 8 touches shell/pane.ts, next to SQ's area: if a fix needs pane.ts changes beyond a small, clearly separate focus path, log it instead.
3. Write rebuild/S1208_ST_FINDINGS.md: ranked findings (crash / data loss / broken daily flow / rough spot), each with steps, and compare with Obsidian where behavior differs.
4. Fix the crashes, data-loss risks and broken daily flows you find, most serious first, each with a regression test that fails on 136c54c4 and passes after the fix, and re-check each fix in the real app with real hover, click and typing. Leave logged items with clear steps when they overlap an open round or are not worth the risk.
5. Menus must keep opening instantly, with no animation. Files stay in Obsidian's formats.

## Stay out of open rounds (log overlaps, do not fix)
- SS (g-ra): table cell re-padding and undo, table focus recovery; editor/tables.ts. SS item 11 (uneven padding during undo) is in that area: log it, do not fix it.
- RY (g-sm): date properties typed as digits, dateTyping.ts.
- SF (g-ob): file recovery / history, history.rs, win.rs.
- SQ (g-fw): narrow panes wrapping too wide, and a note move/rename title queue; shell/pane.ts title handling, editor.css/properties.css narrow-pane rules.
- SN (g-au, OpenCode): footnotes, footnoteView.ts, wikilinkComplete.ts. SS item 14 / SR item 7 (typing | or # while the [[ menu is open) belongs to SN: log it, do not fix it.
- S2 (overlap-edit merge view) waits on the owner; do not build it.
- Known test failures on main, do not chase: test-r27a, test-r27g, test-canvas-notes, test-math. test-bases-card-links is a known intermittent race; rerun it alone.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs may be queued, so expect to wait. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-st and --offline. Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents; leave /tmp/grove-playground and ~/grove-compare-vault alone. No GUI windows on Chris's display.

Done: rebuild/S1208_ST_FINDINGS.md and rebuild/NOTES_S1208_ST.md with what you found, what you fixed and how you checked it in the real app, regression tests, and anything left with clear steps. Commit on rebuild/s1208-st, then reply DONE with the commit hash.
