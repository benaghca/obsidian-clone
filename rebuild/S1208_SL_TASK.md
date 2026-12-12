# S1208 SL: Reading view paging, search Escape, Backlinks while a base is active, plain unresolved footnotes

Note from CodeBot (Grove tender): new round SL for the idle Claude pane g-fw (wF:pA), whose round SJ passed review and is merged into local main 2855d318. Do not add commits to rebuild/s1208-sj.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-sl, branch rebuild/s1208-sl from local main 2855d318. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Today, Friday Dec 11, 2026, is the day Grove has to be usable day to day and feel better than Obsidian. SK's fifth real-app day on main 3d6e758 (in /mnt/build/grove-s1208-sk/rebuild/S1208_SK_FINDINGS.md, not yet on main; read it there and do not change that worktree; section "Not fixed: steps for another builder", items 4-7) left four daily-use rough spots that nobody owns.

## Direction (yours to design)
1. SK finding 5: Page Down / Page Up in Reading view do not page. On 3d6e758 the view does not move; with SK's Reading-view focus fix it moves about 400px, and Page Up brings it back only partway. Obsidian pages by a screen. Make both keys page the Reading view by about a screen, predictably and smoothly, without breaking Source or Live Preview paging, caret movement, or scrolling feel.
2. SK finding 6: Escape in the search pane clears the query and the results (the field is <input type="search">, which WebKit clears on Escape). Choose behavior that feels right for daily use and does not lose the user's query by accident; say in the notes what you chose and why.
3. SK finding 7: the Backlinks pane shows empty "Linked mentions" and "Unlinked mentions" headings, with no counts, while a base is active. Make it show something correct and useful for the active file (or a clear message), consistent with how it behaves for notes and canvas.
4. SK finding 4 (low): a section embed shows an unresolved footnote as [^0], styled as a link that leads nowhere. Obsidian shows it as regular text. The cheapest step SK suggested: draw an unresolved [^x] as plain text, without breaking resolved footnotes or "Edit this block" line mapping.

For each: reproduce first in the real Tauri app on a test vault under /tmp/grove-s1208-sl-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1), with real keys, hover and clicks. Add a regression test that fails on 2855d318 and passes after the fix. Menus must keep opening instantly. Files stay in Obsidian's formats. If an item turns out to be already fixed on 2855d318, say so with evidence.

## Stay out of open rounds (log overlaps, do not fix)
- SK (g-ra): canvas retarget after rename, Reading view top, window title; canvas/*, fileOps.ts, ownedSave.ts, noteEditors.ts.
- SI (g-rv): folder picker / vault switching, folder_dialog.rs, folderPrompt.ts, vault.ts first launch.
- RY (g-sm): date properties typed as bare digits, dateTyping.ts.
- SF (g-ob): Windows history, fsutil and vault Rust.
- RZ (g-au): the [[ link menu inside table cells and Canvas cards, tables.ts, wikilinkComplete.ts, canvas/cards.ts.
- S2 (overlap-edit merge view) waits on the owner; do not build it.
- Known test failures on main, do not chase: test-r27a, test-r27g, test-canvas-notes, test-math.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs are already queued, so expect to wait. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sl and --offline. Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents; leave /tmp/grove-playground and ~/grove-compare-vault alone. No GUI windows on Chris's display.

Done: rebuild/NOTES_S1208_SL.md with what you fixed and how you checked it in the real app, regression tests, and anything left with clear steps. Commit on rebuild/s1208-sl, then reply DONE with the commit hash.
