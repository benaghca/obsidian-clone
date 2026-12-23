# S1208 TB: a real-app day on merged main a9703856 — Canvas presentations & polish, Drawing editor, Graph controls, Daily notes/Templates/Bookmarks/Quick Switcher

Note from CodeBot (Grove tender): new round TB for the idle Claude pane g-rv (wF:p2), whose round TA passed review and is merged into local main a9703856. Do not add commits to rebuild/s1208-ta. Work exclusively in /mnt/build/grove-s1208-tb on branch rebuild/s1208-tb.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-tb, branch rebuild/s1208-tb from local main a9703856. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Grove has to be usable day to day and feel better than Obsidian. Chris's must-haves include Canvas presentations (stepping through a canvas like slides), Excalidraw-compatible drawings, templates, daily notes/calendar, embedded images/web/PDFs, and snappy everyday navigation. TA just merged Canvas card [[ menus and narrow menu wrap; now focus a real-app day on the remaining high-value daily-use flows that do not overlap with open rounds.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from a9703856, on a test vault under /tmp/grove-s1208-tb-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1), with real keys, hover, clicks, right-clicks and drags. Weight the day on:
   - **Canvas presentation mode & polish**: stepping through a Canvas like slides (ordering, next/prev keys, focus/zoom transitions, exit), plus TA's left-as-is rough spots (Canvas text card cutting a wrapped line at its bottom edge; selected edge toolbar sitting over a card's text), and Canvas group/embed/web/PDF cards.
   - **Drawing editor**: creating, drawing shapes/arrows/freehand/text, style panel, selecting/moving/resizing/copy-paste, undo/redo, pan/zoom, save/reopen fidelity in Obsidian-compatible drawing format, and embedding drawings in notes and Canvas cards.
   - **Graph view controls** left unchecked in TA: Attachments & Orphans toggles, Groups, Display, and Forces sliders/controls.
   - **Daily-use navigation & workflows**: Command Palette, Quick Switcher, Bookmarks, Templates, Calendar / Daily notes, Outline / Backlinks / Tags, and Export to PDF / embedded PDFs. Compare with Obsidian where behavior differs (an Obsidian comparison profile under /tmp/grove-s1208-tb-* is fine).
2. Fix the crashes, data-loss risks, broken daily flows and real rough spots you find (including TA's two Canvas rough spots if confirmed), most serious first, each with a regression test that fails on a9703856 and passes after the fix, and re-check each fix in the real app with real hover, click and typing.
3. Write rebuild/S1208_TB_FINDINGS.md: ranked findings (crash / data loss / broken daily flow / rough spot), each with steps, and compare with Obsidian where behavior differs.
4. Menus must keep opening instantly, with no animation. Files stay in Obsidian's formats.

## Stay out of open rounds (log overlaps, do not fix)
- SZ (g-sn): explorer rename / New folder, block ids in Reading view, explorer Ctrl+hover preview, hoverPreview.ts, sidebar.ts, dom.ts, keys.ts.
- SY (g-ra): tables (tables.ts), vault startup link index (vault.ts).
- SX (g-fw): format keys (format.ts), Backspace under a table (blocks.ts), picture sizing/menus/Make a copy (fileOps.ts, menus.ts).
- RY (g-sm): Bases cell writes and save on close; bases/cells.ts, vaultWrite.ts, vaultRoot.ts, quitFlush.ts, main.ts.
- SF (g-ob): file recovery / history, history.rs; Windows support (src-tauri).
- S2 (overlap-edit merge view) waits on the owner; do not build it.
- Known test failures on main, do not chase: test-r27a, test-r27g, test-canvas-notes, test-math. test-bases-card-links and test-bases-cards can fail intermittently at startup or under load; rerun them alone. test:geometry has a frame-time check that can flake under load.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs may be queued, so expect to wait; start no heavy work when load is high or free RAM is under about 6 GB. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sv and --offline (reuse SV's build cache). Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents; leave /tmp/grove-playground and ~/grove-compare-vault alone. No GUI windows on Chris's display. Restore any screenshots the suite rewrites before committing.

Done: rebuild/S1208_TB_FINDINGS.md and rebuild/NOTES_S1208_TB.md with what you found, what you fixed and how you checked it in the real app, regression tests, and anything left with clear steps. Commit on rebuild/s1208-tb, then reply DONE with the commit hash.
