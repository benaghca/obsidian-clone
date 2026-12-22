# S1208 SW: a thirteenth day in the real app on merged main e81c8592, fixing what it turns up

Note from CodeBot (Grove tender): new round SW for the idle Claude pane g-fw (wF:pA), whose round SQ passed review (SQ r14 PASS) and is merged into local main e81c8592. Do not add commits to rebuild/s1208-sq.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-sw, branch rebuild/s1208-sw from local main e81c8592. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Grove has to be usable day to day and feel better than Obsidian. Earlier real-app days (RA, RW, SB, SK, SN, SP, SR, SS, ST, SU) each found crashes, data-loss risks and rough spots that scripted tests missed. Main now includes SQ (narrow panes wrap their text to the pane; a new-note or renamed title keeps what is typed; title renames bound to their note, follow moves, end on delete or a later rename; F2 then Escape or click away keeps an accepted name) on top of ST and the others, so a fresh day on e81c8592 is the best way to find what is still wrong.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from e81c8592, on a test vault under /tmp/grove-s1208-sw-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1), with real keys, hover, clicks, right-clicks and drags. Earlier days: rebuild/S1208_RA_FINDINGS.md, rebuild/S1208_RW_FINDINGS.md, rebuild/S1208_SB_FINDINGS.md, rebuild/S1208_SP_FINDINGS.md, rebuild/S1208_SR_FINDINGS.md, rebuild/S1208_SS_FINDINGS.md, rebuild/S1208_ST_FINDINGS.md, and SU's eleventh day, /mnt/build/grove-s1208-su/rebuild/S1208_SU_FINDINGS.md (SU is still in review, so it is not on main; read it there). Weight the day on what they covered least and on flows the newest merge changed: narrow panes and splits (text wrapping, properties, tables in a narrow pane), creating a note and typing its title straight away, renaming from the title (F2, Enter, Escape, clicking away, window blur), renaming or moving a note from the explorer or another pane while its title is being edited, plus everyday editing, links, embeds, bases, search, tabs and splits, and keyboard-only use. Compare with Obsidian where behavior differs (an Obsidian comparison profile under /tmp/grove-s1208-sw-* is fine).
2. Also check items earlier days logged and nobody owns, compare each with Obsidian, and fix the ones that are real daily-use rough spots and safe to change:
   - SR item 8 (rebuild/S1208_SR_FINDINGS.md): with the caret at the start of an embed's line, the line shows only `!` and a drawn link.
   - SU finding 6 (/mnt/build/grove-s1208-su/rebuild/S1208_SU_FINDINGS.md): a line typed right under a table with no blank line joins the table as a row, while Obsidian draws it as a paragraph. Judge whether a safe fix exists; if it means changing the Markdown parser broadly, log it with your assessment instead.
   Menus must open instantly.
3. Write rebuild/S1208_SW_FINDINGS.md: ranked findings (crash / data loss / broken daily flow / rough spot), each with steps, and compare with Obsidian where behavior differs.
4. Fix the crashes, data-loss risks and broken daily flows you find, most serious first, each with a regression test that fails on e81c8592 and passes after the fix, and re-check each fix in the real app with real hover, click and typing. Leave logged items with clear steps when they overlap an open round or are not worth the risk.
5. Menus must keep opening instantly, with no animation. Files stay in Obsidian's formats.

## Stay out of open rounds (log overlaps, do not fix)
- SU (g-ra): table editing (click below a table at the end of the note, templates in cells, Ctrl+End/Home in cells, escapes); editor/tables.ts, editor/templateMerge.ts, appCommands.ts template insertion, the margin press in shell/pane.ts. SR item 13 (ArrowDown into a drawn table) is table area: log it.
- SV (g-rv): a twelfth real-app day in progress, plus ST finding 5 (base row link context menu), ST finding 6 (board Ctrl+A), ST finding 7 (search counts with file-name matches) and SS item 12 (base tab as current file). If you see those, log them.
- RY (g-sm): Bases cell writes and save on close; bases/cells.ts, vaultWrite.ts, quitFlush.ts, main.ts.
- SF (g-ob): file recovery / history, history.rs; Windows support.
- SN (g-au, OpenCode): footnotes, footnoteView.ts, wikilinkComplete.ts. SR item 7 / SS item 14 (typing | or # while the [[ menu is open) belongs to SN: log it, do not fix it.
- S2 (overlap-edit merge view) waits on the owner; do not build it.
- Known test failures on main, do not chase: test-r27a, test-r27g, test-canvas-notes, test-math. test-bases-card-links and test-bases-cards can fail intermittently at startup or under load; rerun them alone.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs may be queued, so expect to wait; start no heavy work when load is high or free RAM is under about 6 GB. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sq and --offline (SQ is merged; reuse its build cache). Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents; leave /tmp/grove-playground and ~/grove-compare-vault alone. No GUI windows on Chris's display. Restore any screenshots the suite rewrites before committing.

Done: rebuild/S1208_SW_FINDINGS.md and rebuild/NOTES_S1208_SW.md with what you found, what you fixed and how you checked it in the real app, regression tests, and anything left with clear steps. Commit on rebuild/s1208-sw, then reply DONE with the commit hash.
