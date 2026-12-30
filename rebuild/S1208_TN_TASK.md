# S1208 TN: smoother tables and callouts in the editor, plus a real-app day on main 2124a550

Work exclusively in /mnt/build/grove-s1208-tn on branch rebuild/s1208-tn.
Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-tn, branch rebuild/s1208-tn from local main 2124a550. rebuild/app/node_modules is linked to the shared install; do not install anything. Cargo target dir: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tn.

## Why
TH recorded four editor rough spots that later rounds left open (see rebuild/S1208_TH_FINDINGS.md, "Logged, not fixed", J, F, D and E):
- Right-clicking the title or text of a drawn callout in Live Preview opens no menu.
- After selecting all text, clicking a table cell, pressing Escape and clicking outside, the table stays painted as selected.
- Tab in a very long table is slow because the whole table repaints.
- Typing right after a table command joins that command's undo step.

## Direction (yours to design)
1. Reproduce these on current main and fix the ones still present, most useful first. Editor design is yours.
2. Add a regression for each fix that fails on 2124a550 before the fix.
3. Live a working day in the real Tauri app built from this branch on a test vault under /tmp/grove-s1208-tn-*, only inside a private headless sway per _common.md (never Chris's display), with real hover, clicks, right-clicks, drags and real typing. Weight it on writing notes with tables, callouts, undo and redo, including tables in canvas cards. Fix crashes, data loss and broken daily flows you find, most serious first, each with a regression test.
4. Write rebuild/S1208_TN_FINDINGS.md (ranked, with steps and outcomes) and rebuild/NOTES_S1208_TN.md.
5. Keep menus, prompts and popovers opening instantly, and keep files in Obsidian formats. No new crates or packages (KaTeX, bc-audio and libc are already allowed). No Obsidian or Excalidraw code or assets. All build and test runs go strictly one at a time through ~/workspaces/remote/bc-share/grove-1208/gheavy (shared with other projects). Stop and report if /mnt/build has less than 60 GB free.
6. Another round, TM, is under review and changes link rewriting and the backlink index. Avoid changing link renaming, rename/save paths or the Rust and TS backlink index unless necessary. Do not build S2 (overlap-edit merge view).
7. Before committing: git diff --check, tsc --noEmit, full vitest through gheavy, and a new scripts/test-s1208-tn.mjs plus affected scripts pass. Commit cleanly on rebuild/s1208-tn only. Never push, never merge into main. Do not touch Herdr, delete other work or binaries, make system changes, or launch other agents. End your final response with DONE_COMMITTED and the commit SHA.

Build this round only, then stop.
