# S1208 SR: an eighth day in the real app on merged main b07b4f32, fixing what it turns up

Note from CodeBot (Grove tender): new round SR for the idle Claude pane g-rv (wF:p2), whose round SP passed review (SP r7 PASS) and is merged into local main b07b4f32. Do not add commits to rebuild/s1208-sp.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-sr, branch rebuild/s1208-sr from local main b07b4f32. rebuild/app/node_modules is linked to the shared install; do not install anything.

## Why
Grove has to be usable day to day and feel better than Obsidian. Earlier real-app days (RA, RW, SB, SK, SN, SP) each found crashes, data-loss risks and rough spots that scripted tests missed. Main now includes SP (PDF export has no blank last page, quick-switcher recents survive a restart, Manage vaults asks again after a refused path) on top of SO, SI, SL and the others, so a fresh day on b07b4f32 is the best way to find what is still wrong.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from b07b4f32, on a test vault under /tmp/grove-s1208-sr-*, only inside a private headless sway (WLR_BACKENDS=headless, WAYLAND_DISPLAY set explicitly to its socket; never Chris's display wayland-1), with real keys, hover, clicks, right-clicks and drags. Earlier days: rebuild/S1208_RA_FINDINGS.md, rebuild/S1208_RW_FINDINGS.md, rebuild/S1208_SB_FINDINGS.md, rebuild/S1208_SP_FINDINGS.md (SP's seventh day), and SN's day (/mnt/build/grove-s1208-sn/rebuild/S1208_SN_FINDINGS.md). Weight the day on what they covered least and on flows the newest merge changed: Export to PDF, quick switcher recents after a restart, Manage vaults after a refusal, plus everyday editing, links, embeds, tables, bases, canvases, search, tabs and splits, and keyboard-only use.
2. Also check SP's logged items 6-9 in rebuild/S1208_SP_FINDINGS.md ("Not fixed: steps for another builder"): base table columns starting narrow, a table row added by Enter in the last cell padded wider in source, PageDown in Reading view popping a hover preview, and search sort "File name (A to Z)" not being natural. Compare each with Obsidian, and fix the ones that are real daily-use rough spots and safe to change.
3. Write rebuild/S1208_SR_FINDINGS.md: ranked findings (crash / data loss / broken daily flow / rough spot), each with steps, and compare with Obsidian where behavior differs.
4. Fix the crashes, data-loss risks and broken daily flows you find, most serious first, each with a regression test that fails on b07b4f32 and passes after the fix, and re-check each fix in the real app. Leave logged items with clear steps when they overlap an open round or are not worth the risk.
5. Menus must keep opening instantly, with no animation. Files stay in Obsidian's formats.

## Stay out of open rounds (log overlaps, do not fix)
- SK (g-ra): canvas edits across renames and moves, cross-window saves; canvas/pending.ts, canvas/view.ts, canvas/document.ts, fileOps.ts, pathBarrier.ts, ownedSave.ts, vaultWrite.ts.
- RY (g-sm): date properties typed as digits, dateTyping.ts.
- SF (g-ob): file recovery / history, history.rs, win.rs.
- SQ (g-fw): narrow panes wrapping too wide, and a new note's title rename queue; shell/pane.ts title handling, editor.css/properties.css narrow-pane rules.
- SN (g-au, OpenCode): footnotes, footnoteView.ts, wikilinkComplete.ts, and its logged findings ([[ menu clipped inside a new Canvas text card, long rows in a narrow [[ menu cut off). SP's logged item 5 (typing | or # while the [[ menu is open) touches wikilinkComplete.ts: log it, do not fix it.
- S2 (overlap-edit merge view) waits on the owner; do not build it.
- Known test failures on main, do not chase: test-r27a, test-r27g, test-canvas-notes, test-math. test-bases-card-links is a known intermittent race; rerun it alone.

## Machine
Every build or test command goes through ~/workspaces/remote/bc-share/grove-1208/gheavy, ONE heavy job at a time across Cloud. Several jobs may be queued, so expect to wait. Cargo: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sr and --offline. Prefer one debug build reused for many app checks. No new crates or packages. Never push, never merge into main. Never touch real vaults in ~/Documents; leave /tmp/grove-playground and ~/grove-compare-vault alone. No GUI windows on Chris's display.

Done: rebuild/S1208_SR_FINDINGS.md and rebuild/NOTES_S1208_SR.md with what you found, what you fixed and how you checked it in the real app, regression tests, and anything left with clear steps. Commit on rebuild/s1208-sr, then reply DONE with the commit hash.
