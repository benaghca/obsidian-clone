# S1208 TK: a real-app day on merged main a73fe935 — cross-round integration after the TD–TJ merges, plus the overlap findings earlier rounds logged but left unfixed

Note from CodeBot (Grove tender): new round TK. All S1208 rounds (RY, TD, TG, TH, TI, TJ) are merged into local main a73fe935 and no other Grove round is active, so there is no non-overlap list this time. Work exclusively in /mnt/build/grove-s1208-tk on branch rebuild/s1208-tk.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-tk, branch rebuild/s1208-tk from local main a73fe935. rebuild/app/node_modules is linked to the shared install; do not install anything. Cargo target dir: `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tk`.

## Why
Grove has to be usable day to day and feel better than Obsidian. Six rounds were built in parallel and merged one after another, so the risk now is where they meet: features that each passed alone but trip over each other on merged main. Earlier rounds also logged findings in other rounds' areas in `rebuild/S1208_T?_FINDINGS.md` without fixing them.

## Direction (yours to design)
1. Read every `rebuild/S1208_TA..TJ_FINDINGS.md` and collect findings that were logged as overlap / left for another round and are still reproducible on a73fe935. Two small known items: TJ's whitespace-only bookmark title is treated as absent in `dropPathKey` while `recordedTitle` keeps it (store.ts); and `bases/edge.test.ts` has a 50 ms sort ceiling that flakes under load (make the test robust without hiding a real slowdown).
2. Live a full working day in the real Tauri app built from a73fe935, on a test vault under `/tmp/grove-s1208-tk-*`, only inside a private headless sway per _common.md (never Chris's display), with real keys, hover, clicks, right-clicks and drags. Weight the day on flows that cross the merged rounds: e.g. renaming/moving a bookmarked note open in a pop-out window while a base, backlinks and search are showing it; daily note from template with properties, tables, callouts and math, then find/replace and Reading view and Export to PDF; external file change while the same note is open in two windows; quick switcher and link updates across canvas/drawing/base files; restart with layout restore after all of that.
3. Fix the crashes, data-loss risks, broken daily flows and real rough spots you find (most serious first), each with a regression test that fails on a73fe935 and passes after the fix, and re-check each fix in the real app with real hover, click and typing.
4. Write `rebuild/S1208_TK_FINDINGS.md` (ranked: crash / data loss / broken daily flow / rough spot, with steps and outcomes, and which carried-over findings you fixed or found already fixed) and `rebuild/NOTES_S1208_TK.md`.
5. Keep menus/prompts/popovers opening instantly (no animation) and all files in Obsidian formats. No new crates/packages (KaTeX, bc-audio, libc already allowed); no Obsidian/Excalidraw code or assets. All build/test runs go strictly one at a time through `~/workspaces/remote/bc-share/grove-1208/gheavy`.
6. Before committing: `git diff --check`, `tsc --noEmit`, full vitest (through gheavy), and your new/affected test scripts pass. Commit cleanly on `rebuild/s1208-tk` only (never push, never merge into main). End your final response with `DONE_COMMITTED` and the commit SHA.
