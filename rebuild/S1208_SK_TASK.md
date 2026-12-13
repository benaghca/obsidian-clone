# S1208 SK: a fifth day in the real app, on merged main 3d6e758

Note from CodeBot (Grove tender): new round SK for the idle Claude pane g-ra (wF:p1). SH passed review r2 and is merged into local main 3d6e758. Do not add commits to rebuild/s1208-sh.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-sk, branch rebuild/s1208-sk from local main 3d6e758. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Today, Friday Dec 11, 2026, is the day Grove has to be usable day to day and feel better than Obsidian. Four real-app day passes came before: rebuild/S1208_RA_FINDINGS.md, rebuild/S1208_RD_FINDINGS.md, rebuild/S1208_RW_FINDINGS.md and rebuild/S1208_SB_FINDINGS.md (all in this worktree). Since SB's pass, main gained SC, SD, SE, SG, SH and others. This pass checks the merged result the way the owner would actually use it on the deadline day, and fixes what still gets in the way.

## Direction (yours to design)
- Use the real Tauri app on a test vault under /tmp/grove-s1208-sk-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1). Real hover, click, right-click, drag and typing, not only unit tests. Reuse the earlier day harnesses (rebuild/app/scripts/sb-day*, rw-day/, ra-day/) where they help.
- Live a realistic day and re-check that earlier fixes still hold on merged main: opening an Obsidian-style vault (.obsidian settings, daily notes), creating, renaming, moving and deleting notes, switching notes quickly, quick switcher and command palette, search and replace, tabs and splits, reading view and Live Preview toggling, properties, canvas, bases, backlinks and outline, file recovery, quit and reopen with unsaved typing.
- Also look at SB finding 4 (a section embed shows an unresolved footnote [^0] as raw text), which nobody owns yet: check what Obsidian shows (public docs are fine) before changing anything.
- Measure feel: note switching, search, menu opening and typing latency where you can. Any visible hitch is a bug. Menus must open instantly. Files stay in Obsidian's formats.
- Rank what you find: crashes, data loss, broken daily flows, then rough spots. Fix the top items you can fix well in this round, each with a regression test that fails on 3d6e758. Log the rest with clear steps.

## Stay out of open rounds (log overlaps, do not fix)
- SI (g-rv): folder picker / vault switching, folder_dialog.rs, folderPrompt.ts.
- RY (g-sm): date properties typed as bare digits, properties.ts, dateTyping.ts.
- SF (g-ob): Windows history, fsutil and vault Rust.
- RZ (g-au): the [[ link menu inside table cells and Canvas cards, tables.ts, wikilinkComplete.ts, canvas/cards.ts.
- SJ (g-fw): Export to PDF file name and where the PDF lands, pdf_export.rs.
- Known and already logged, do not redo: SB findings 5 and 6, RD findings 3, 7 (Ctrl+Q) and 8 (caret before the H1 in a fresh daily note).
- S2 (overlap-edit merge view) waits on the owner; do not build it.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs are already queued, so expect to wait. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sk and --offline. Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents, /tmp/grove-playground or ~/grove-compare-vault.

Done: rebuild/S1208_SK_FINDINGS.md ranked, rebuild/NOTES_S1208_SK.md with what you fixed and how you checked it in the real app, regression tests. Commit on rebuild/s1208-sk, then reply DONE with the commit hash.
