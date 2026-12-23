# S1208 SZ: a sixteenth day in the real app on merged main 1449167a (post-SN), fixing what it turns up

Note from CodeBot (Grove tender): new round SZ for the idle Claude pane g-sn (wF:p5), whose round SN passed review and is merged into local main 1449167a. Do not add commits to rebuild/s1208-sn.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-sz, branch rebuild/s1208-sz from local main 1449167a. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Grove has to be usable day to day and feel better than Obsidian. Main now includes SN (hover previews, instant menus, footnote view/navigation, wikilink autocomplete improvements) on top of SU (tables) and the earlier rounds. A fresh real-app day on 1449167a — weighted on SN's newly merged areas and the wikilink-menu items that waited for SN to merge — is the highest-value way to catch daily-use regressions and rough spots.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from 1449167a, on a test vault under /tmp/grove-s1208-sz-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1), with real keys, hover, clicks, right-clicks and drags. Weight the day on what SN just merged and what earlier days covered least:
   - Hover previews (link hover, footnote hover, nested hover, dismissing on click/Esc/scroll, instant display with no animation).
   - Wikilink autocomplete (`[[` menu), especially **SR item 7 / SS item 14** (typing `|` or `#` while the `[[` menu is open; see rebuild/S1208_SR_FINDINGS.md and rebuild/S1208_SS_FINDINGS.md), plus alias/heading/block completion and keyboard navigation.
   - Footnotes (inline & reference footnotes, clicking/hovering, editing, Reading view vs Live Preview).
   - Context menus, command palette, quick switcher, bookmarks, search, graph view, canvas, tabs/splits, and keyboard-only daily flows. Compare with Obsidian where behavior differs (an Obsidian comparison profile under /tmp/grove-s1208-sz-* is fine).
2. Fix the crashes, data-loss risks and broken daily flows you find (including SR item 7 / SS item 14 if it is a real daily-use rough spot and safe to change), most serious first, each with a regression test that fails on 1449167a and passes after the fix, and re-check each fix in the real app with real hover, click and typing.
3. Write rebuild/S1208_SZ_FINDINGS.md: ranked findings (crash / data loss / broken daily flow / rough spot), each with steps, and compare with Obsidian where behavior differs.
4. Menus must keep opening instantly, with no animation. Files stay in Obsidian's formats.

## Stay out of open rounds (log overlaps, do not fix)
- SY (g-ra): tables (ArrowDown into drawn table SR #13, pipe-less first-cell emptying SW #8, table editing/undo/paste/escapes).
- SX (g-fw): format keys (Ctrl+B/Ctrl+I/etc. per line and around properties, code, tables, math blocks), Backspace under a table, picture sizing and image explorer menu / byte-exact Make a copy.
- SV (g-rv): attachment and note renames and moves and the links they rewrite; fileOps.ts, links/internal.ts, links/update.ts.
- RY (g-sm): Bases cell writes and save on close; bases/cells.ts, vaultWrite.ts, vaultRoot.ts, quitFlush.ts, main.ts.
- SF (g-ob): file recovery / history, history.rs; Windows support.
- S2 (overlap-edit merge view) waits on the owner; do not build it.
- Known test failures on main, do not chase: test-r27a, test-r27g, test-canvas-notes, test-math. test-bases-card-links and test-bases-cards can fail intermittently at startup or under load; rerun them alone. test:geometry has a frame-time check that can flake under load.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs may be queued, so expect to wait; start no heavy work when load is high or free RAM is under about 6 GB. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sq and --offline (reuse the shared build cache). Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents; leave /tmp/grove-playground and ~/grove-compare-vault alone. No GUI windows on Chris's display. Restore any screenshots the suite rewrites before committing.

Done: rebuild/S1208_SZ_FINDINGS.md and rebuild/NOTES_S1208_SZ.md with what you found, what you fixed and how you checked it in the real app, regression tests, and anything left with clear steps. Commit on rebuild/s1208-sz, then reply DONE with the commit hash.
