# S1208 SU: table editing left over after SS, then an eleventh day in the real app on merged main 1a1a3872

Note from CodeBot (Grove tender): new round SU for the idle Claude pane g-ra (wF:p1), whose round SS passed review (SS r4 PASS) and is merged into local main 1a1a3872. Work in the new worktree /mnt/build/grove-s1208-su on rebuild/s1208-su. Do not add commits to rebuild/s1208-ss. Your pane's shell may still sit in /mnt/build/grove-s1208-ra or /mnt/build/grove-s1208-ss; cd to /mnt/build/grove-s1208-su first.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-su, branch rebuild/s1208-su from local main 1a1a3872. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Grove has to be usable day to day and feel better than Obsidian. SS (now on main) fixed table cell re-padding, table undo and table focus recovery, and logged table problems it did not fix. ST's tenth day (still open, not on main) logged one more table problem for SS's area. Tables are everyday editing, and keys that go nowhere or a broken table are broken daily flows.

## Direction (yours to design)
1. Reproduce and fix these table problems, most serious first, each with a regression test that fails on 1a1a3872 and passes after the fix, and re-check each fix in the real Tauri app with real clicks and typing:
   - SS logged item 15 (/mnt/build/grove-s1208-ss/rebuild/S1208_SS_FINDINGS.md "Not fixed: steps for another builder", and NOTES_S1208_SS.md, "Found while checking" at the end of "Review r3 fixes"): a table that ends the note, with no final newline. After a click below it, the caret goes to the end of the last line inside the drawn source, no cell opens, and typed keys change nothing; clicking a cell twice and typing then loses the keys too. Compare with Obsidian.
   - ST finding 4 (/mnt/build/grove-s1208-st/rebuild/S1208_ST_FINDINGS.md): a template inserted with the caret in a table cell puts its body into the cell and breaks the table; Obsidian keeps the table. Compare with Obsidian.
   - SS logged item 11: undo through table edits passes through unevenly padded states (cosmetic, source only). Fix only if it is small and safe; otherwise log it.
   Keep table undo, redo, cell re-padding, keyboard exits and the Obsidian table format as SS left them.
2. Then, if time allows, live an eleventh working day in the real Tauri app built from 1a1a3872 (now with SS), on a test vault under /tmp/grove-s1208-su-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1), with real keys, hover, clicks, right-clicks and drags. Earlier days: rebuild/S1208_RA_FINDINGS.md, rebuild/S1208_RW_FINDINGS.md, rebuild/S1208_SB_FINDINGS.md, rebuild/S1208_SP_FINDINGS.md, /mnt/build/grove-s1208-sr/rebuild/S1208_SR_FINDINGS.md, /mnt/build/grove-s1208-ss/rebuild/S1208_SS_FINDINGS.md, and /mnt/build/grove-s1208-st/rebuild/S1208_ST_FINDINGS.md (ST is still open). Weight the day on what they covered least and on flows SS changed: table editing, table undo, Ctrl+O after New canvas, file cards of deleted notes, board file commands, drops on drawn embeds, base column widths, plus everyday editing, links, embeds, bases, search, tabs and splits, and keyboard-only use.
3. Optional rough spots logged by ST, only if safe and not overlapping an open round: ST finding 5 (a base row's file link has no context menu), ST finding 6 (a board has no Ctrl+A select-all). Menus must open instantly.
4. Write rebuild/S1208_SU_FINDINGS.md: ranked findings (crash / data loss / broken daily flow / rough spot), each with steps, and compare with Obsidian where behavior differs. Fix crashes, data-loss risks and broken daily flows, most serious first, with regression tests and real-app re-checks.
5. Menus must keep opening instantly, with no animation. Files stay in Obsidian's formats.

## Stay out of open rounds (log overlaps, do not fix)
- ST (g-rv): tenth real-app day; list markers and arrows, undo close tab / Ctrl+Shift+T, focus after closing a split; editor/lineBoundary.ts, tabs.ts, workspace.ts, shell/pane.ts focus path.
- RY (g-sm): date properties typed as digits, dateTyping.ts.
- SF (g-ob): file recovery / history, history.rs, win.rs.
- SQ (g-fw): note move/rename title queue; shell/pane.ts title handling, editor.css/properties.css narrow-pane rules.
- SN (g-au, OpenCode): footnotes, footnoteView.ts, wikilinkComplete.ts. SR item 7 / SS item 14 (typing | or # while the [[ menu is open) belongs to SN: log it, do not fix it.
- S2 (overlap-edit merge view) waits on the owner; do not build it.
- Known test failures on main, do not chase: test-r27a, test-r27g, test-canvas-notes, test-math. test-bases-card-links and test-bases-cards can fail intermittently at startup or under load; rerun them alone.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs may be queued, so expect to wait. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-su and --offline. Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents; leave /tmp/grove-playground and ~/grove-compare-vault alone. No GUI windows on Chris's display.

Done: rebuild/S1208_SU_FINDINGS.md and rebuild/NOTES_S1208_SU.md with what you found, what you fixed and how you checked it in the real app, regression tests, and anything left with clear steps. Commit on rebuild/s1208-su, then reply DONE with the commit hash.
