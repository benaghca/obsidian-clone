# S1208 SV: a twelfth day in the real app on merged main aecca256, fixing what it turns up

Note from CodeBot (Grove tender): new round SV for the idle Claude pane g-rv (wF:p2), whose round ST passed review (ST r4 PASS) and is merged into local main aecca256. Do not add commits to rebuild/s1208-st.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-sv, branch rebuild/s1208-sv from local main aecca256. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Grove has to be usable day to day and feel better than Obsidian. Earlier real-app days (RA, RW, SB, SK, SN, SP, SR, SS, ST, SU) each found crashes, data-loss risks and rough spots that scripted tests missed. Main now includes ST (arrows land after list markers, undo close tab restores a closed split, a board or base keeps the keyboard when the split beside it closes) on top of SS and the others, so a fresh day on aecca256 is the best way to find what is still wrong.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from aecca256, on a test vault under /tmp/grove-s1208-sv-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1), with real keys, hover, clicks, right-clicks and drags. Earlier days: rebuild/S1208_RA_FINDINGS.md, rebuild/S1208_RW_FINDINGS.md, rebuild/S1208_SB_FINDINGS.md, rebuild/S1208_SP_FINDINGS.md, /mnt/build/grove-s1208-sr/rebuild/S1208_SR_FINDINGS.md, /mnt/build/grove-s1208-ss/rebuild/S1208_SS_FINDINGS.md, /mnt/build/grove-s1208-st/rebuild/S1208_ST_FINDINGS.md, and SU's eleventh day, /mnt/build/grove-s1208-su/rebuild/S1208_SU_FINDINGS.md (SU is still being fixed, so it is not on main; read it there). Weight the day on what they covered least and on flows the newest merge changed: arrows and caret placement on list items, undo close tab / Ctrl+Shift+T with splits, keyboard focus after closing a split beside a board or base, plus everyday editing, links, embeds, bases, search, tabs and splits, and keyboard-only use.
2. Also check items earlier days logged for another builder, compare each with Obsidian, and fix the ones that are real daily-use rough spots and safe to change:
   - ST finding 5 (/mnt/build/grove-s1208-st/rebuild/S1208_ST_FINDINGS.md): a base row's file link has no context menu; Obsidian shows the file menu.
   - ST finding 6: a board has no Ctrl+A select-all; Obsidian selects all cards.
   - ST finding 7: search counts differ from Obsidian when the query is in file names.
   - SS item 12 (/mnt/build/grove-s1208-ss/rebuild/S1208_SS_FINDINGS.md and ST findings "SS items 8-13"): a base tab is not the "current file" for Delete, Move, Reveal and Copy path.
   Menus must open instantly.
3. Write rebuild/S1208_SV_FINDINGS.md: ranked findings (crash / data loss / broken daily flow / rough spot), each with steps, and compare with Obsidian where behavior differs.
4. Fix the crashes, data-loss risks and broken daily flows you find, most serious first, each with a regression test that fails on aecca256 and passes after the fix, and re-check each fix in the real app with real hover, click and typing. Leave logged items with clear steps when they overlap an open round or are not worth the risk.
5. Menus must keep opening instantly, with no animation. Files stay in Obsidian's formats.

## Stay out of open rounds (log overlaps, do not fix)
- SU (g-ra): table editing (click below a table at the end of the note, templates in cells, Ctrl+End/Home in cells, escapes); editor/tables.ts, editor/templateMerge.ts, appCommands.ts template insertion, the margin press in shell/pane.ts.
- RY (g-sm): Bases cell writes and save on close; bases/cells.ts, vaultWrite.ts, quitFlush.ts, main.ts.
- SF (g-ob): file recovery / history, history.rs; Windows support.
- SQ (g-fw): note move/rename title queue; shell/pane.ts title handling, editor.css/properties.css narrow-pane rules.
- SN (g-au, OpenCode): footnotes, footnoteView.ts, wikilinkComplete.ts. SR item 7 / SS item 14 (typing | or # while the [[ menu is open) belongs to SN: log it, do not fix it.
- S2 (overlap-edit merge view) waits on the owner; do not build it.
- Known test failures on main, do not chase: test-r27a, test-r27g, test-canvas-notes, test-math. test-bases-card-links and test-bases-cards can fail intermittently at startup or under load; rerun them alone.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs may be queued, so expect to wait; start no heavy work when load is high or free RAM is under about 6 GB. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sv and --offline. Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents; leave /tmp/grove-playground and ~/grove-compare-vault alone. No GUI windows on Chris's display. Restore any screenshots the suite rewrites before committing.

Done: rebuild/S1208_SV_FINDINGS.md and rebuild/NOTES_S1208_SV.md with what you found, what you fixed and how you checked it in the real app, regression tests, and anything left with clear steps. Commit on rebuild/s1208-sv, then reply DONE with the commit hash.
