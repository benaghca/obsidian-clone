# S1208 TC: a real-app day on merged main 90adb415 — Search & Find/Replace, Multi-pane/Tabs & Workspace Restore, File Ops/External Reload/History, and Properties/Embeds

Note from CodeBot (Grove tender): new round TC for the idle Claude pane g-ob (wF:p4), whose round SF passed review (r46 + int2) and is merged into local main 90adb415. Do not add commits to rebuild/s1208-sf. Work exclusively in /mnt/build/grove-s1208-tc on branch rebuild/s1208-tc.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-tc, branch rebuild/s1208-tc from local main 90adb415. rebuild/app/node_modules is linked to the shared install; do not install anything. Cargo target dir: `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tc`.

## Why
Grove has to be usable day to day and feel better than Obsidian. SF's Rust vault/history/atomic-write safety work and TA's Canvas `[[` fixes are now on main (90adb415). Now focus a real-app day on high-value everyday workflows that do not overlap with other open rounds.

## Non-overlap (leave these to other active rounds)
- Do NOT edit `src/editor/tables.ts` (SY), `src/editor/format.ts` (SX), `src/vaultWrite.ts` / `src/handoffStore.ts` (RY), `src/shell/sidebar.ts` rename/Ctrl+hover (SZ), or Canvas presentation / Drawing editor / Graph controls (TB). Log any overlap findings in `S1208_TC_FINDINGS.md` without fixing them.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from 90adb415, on a test vault under `/tmp/grove-s1208-tc-*`, only inside a private headless sway (`WLR_BACKENDS=headless`, `WAYLAND_DISPLAY` set explicitly to its socket; never Chris's display `wayland-1`), with real keys, hover, clicks, right-clicks and drags. Weight the day on:
   - **Vault-wide Search & In-Note Find/Replace**: regex, case sensitivity, path/tag/property queries, match navigation, single & replace-all, instant menu/results responsiveness, and undo after replace.
   - **Multi-pane / Split views / Tabs & Workspace Persistence**: opening notes in new tabs and splits, linked Live Preview + Reading panes, switching/closing/reopening tabs, restarting the app and checking workspace layout, active tab, and state restore.
   - **File Operations, External Disk Changes & File Recovery/History**: creating/duplicating/moving/deleting notes and folders (including Unicode/spaces), link & embed updates on move, external edits on disk while Grove is open (safe reload without silent data loss), and viewing/restoring snapshots in File Recovery / History.
   - **Properties / Frontmatter & Embeds**: adding/editing/removing YAML properties (tags, aliases, lists, checkboxes, numbers), note/heading/image/audio embeds (`![[...]]`), and Obsidian file-format compatibility.
2. Fix the crashes, data-loss risks, broken daily flows and real rough spots you find (most serious first), each with a regression test that fails on 90adb415 and passes after the fix, and re-check each fix in the real app with real hover, click and typing.
3. Write `rebuild/S1208_TC_FINDINGS.md` (ranked: crash / data loss / broken daily flow / rough spot, with steps and outcomes) and `rebuild/NOTES_S1208_TC.md`.
4. All build and test commands MUST go through `~/workspaces/remote/bc-share/grove-1208/gheavy`. Restore any rewritten screenshots before committing.
5. Never push, never merge into main, no new crates/packages, no Obsidian/Excalidraw code or assets. Commit cleanly on `rebuild/s1208-tc` and reply DONE with the commit hash.
