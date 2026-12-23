# S1208 SX: a fourteenth day in the real app on merged main 942d6cbe, fixing what it turns up

Note from CodeBot (Grove tender): new round SX for the idle Claude pane g-fw (wF:pA), whose round SW passed review (SW r2 PASS) and is merged into local main 942d6cbe. Do not add commits to rebuild/s1208-sw.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-sx, branch rebuild/s1208-sx from local main 942d6cbe. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Grove has to be usable day to day and feel better than Obsidian. Earlier real-app days (RA, RW, SB, SK, SN, SP, SR, SS, ST, SU, SV, SW) each found crashes, data-loss risks and rough spots that scripted tests missed. Main now includes SW (Ctrl+B/Ctrl+I and the other format keys step out only over a parsed closing marker; a narrow base toolbar shows icons and wraps its search onto its own row; the caret at column 0 of an embed's line shows the whole source; a line with no pipe right under a table is a paragraph; a bare [label] is drawn as a link only when the note defines it; emptying a cell keeps the table whole) on top of SQ and the others, so a fresh day on 942d6cbe is the best way to find what is still wrong.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from 942d6cbe, on a test vault under /tmp/grove-s1208-sx-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1), with real keys, hover, clicks, right-clicks and drags. Earlier days: rebuild/S1208_RA_FINDINGS.md, rebuild/S1208_RW_FINDINGS.md, rebuild/S1208_SB_FINDINGS.md, rebuild/S1208_SP_FINDINGS.md, rebuild/S1208_SR_FINDINGS.md, rebuild/S1208_SS_FINDINGS.md, rebuild/S1208_ST_FINDINGS.md, rebuild/S1208_SW_FINDINGS.md, plus SU's eleventh day (/mnt/build/grove-s1208-su/rebuild/S1208_SU_FINDINGS.md) and SV's twelfth day (/mnt/build/grove-s1208-sv/rebuild/S1208_SV_FINDINGS.md); SU and SV are still in review, so read those there. Weight the day on what they covered least and on flows the newest merge changed: format keys around lists, code, nested emphasis and links; bases in narrow panes and splits, including a sorted base with search open; embeds and images; tables next to paragraphs; bracketed words, reference links and callouts; plus everyday editing, links, search, tabs and splits, canvas, properties, and keyboard-only use. Compare with Obsidian where behavior differs (an Obsidian comparison profile under /tmp/grove-s1208-sx-* is fine).
2. Also check items earlier days logged and nobody owns, compare each with Obsidian, and fix the ones that are real daily-use rough spots and safe to change:
   - SV "Logged, not fixed" (/mnt/build/grove-s1208-sv/rebuild/S1208_SV_FINDINGS.md): an image's explorer menu lacks Open in new tab, Open to the right and Make a copy, and Grove's "Make a copy" gives a file without a note extension a .md name. Stay out of SV's rename and link-rewrite code.
   - SV "Logged, not fixed": the explorer shows a non-note file's extension and a type tag (diagram-0.png PNG) where Obsidian shows diagram-0 PNG. Judge the risk, since explorer renames and many tests read these rows; if it is not safe, log it with your assessment.
   Menus must open instantly.
3. Write rebuild/S1208_SX_FINDINGS.md: ranked findings (crash / data loss / broken daily flow / rough spot), each with steps, and compare with Obsidian where behavior differs.
4. Fix the crashes, data-loss risks and broken daily flows you find, most serious first, each with a regression test that fails on 942d6cbe and passes after the fix, and re-check each fix in the real app with real hover, click and typing. Leave logged items with clear steps when they overlap an open round or are not worth the risk.
5. Menus must keep opening instantly, with no animation. Files stay in Obsidian's formats.

## Stay out of open rounds (log overlaps, do not fix)
- SU (g-ra): table editing (click below a table at the end of the note, templates in cells, Ctrl+End/Home in cells, escapes, emptying cells); editor/tables.ts, editor/templateMerge.ts, appCommands.ts template insertion, the margin press in shell/pane.ts. SR item 13 (ArrowDown into a drawn table) and SW item 8 (emptying the first cell of a table without outer pipes moves the row's other text one column left) are table area: log them.
- SV (g-rv): attachment and note renames and moves and the links they rewrite; fileOps.ts, links/internal.ts, links/update.ts.
- RY (g-sm): Bases cell writes and save on close; bases/cells.ts, vaultWrite.ts, vaultRoot.ts, quitFlush.ts, main.ts.
- SF (g-ob): file recovery / history, history.rs; Windows support.
- SN (g-au, OpenCode): footnotes, footnoteView.ts, wikilinkComplete.ts. SR item 7 / SS item 14 (typing | or # while the [[ menu is open) belongs to SN: log it, do not fix it.
- S2 (overlap-edit merge view) waits on the owner; do not build it.
- Known test failures on main, do not chase: test-r27a, test-r27g, test-canvas-notes, test-math. test-bases-card-links and test-bases-cards can fail intermittently at startup or under load; rerun them alone. test:geometry has a frame-time check that can flake under load.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs may be queued, so expect to wait; start no heavy work when load is high or free RAM is under about 6 GB. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sq and --offline (SQ is merged; reuse its build cache). Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents; leave /tmp/grove-playground and ~/grove-compare-vault alone. No GUI windows on Chris's display. Restore any screenshots the suite rewrites before committing.

Done: rebuild/S1208_SX_FINDINGS.md and rebuild/NOTES_S1208_SX.md with what you found, what you fixed and how you checked it in the real app, regression tests, and anything left with clear steps. Commit on rebuild/s1208-sx, then reply DONE with the commit hash.
