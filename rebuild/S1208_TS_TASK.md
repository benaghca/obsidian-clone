# S1208 TS: Reading, writing, properties and clipboard, plus a real-app day on main 434a098a

Work exclusively in /mnt/build/grove-s1208-ts on branch rebuild/s1208-ts.
Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-ts, branch rebuild/s1208-ts from local main 434a098a. rebuild/app/node_modules is linked to the shared install; do not install anything. Cargo target dir: CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-ts.

## Why
Everyday writing and reading are the core of Grove. Earlier rounds recorded rough spots in properties, clipboard and Live Preview: pasting another program's text into a property menu did nothing, quick successive pastes of copied files could land out of order (rebuild/S1208_TJ_FINDINGS.md), and a closing fence inside a blockquote stays faintly visible in Live Preview (rebuild/S1208_TM_FINDINGS.md).

## Direction (yours to design)
1. Live a working day in the real Tauri app built from this branch on a test vault under /tmp/grove-s1208-ts-*, using an isolated HOME and private Wayland runtime directory under /tmp, only inside a private headless sway per _common.md (never Chris's display), with real hover, clicks, right-clicks, drags and real typing. Weight it on daily notes, writing and reading ordinary notes, switching between Live Preview and Reading view, properties, and copying and pasting text and attachments. Rank what you find by crashes, data loss, broken daily flows and rough spots, and fix the most important problems. Use only private clipboard data.
2. Check whether the earlier recorded issues above still exist. If you find a higher-priority crash or data-loss problem during the day, fix that first. Choose the smallest coherent set of fixes; the design is yours.
3. Add a regression for each fix that fails on 434a098a before the fix.
4. Write rebuild/S1208_TS_FINDINGS.md (ranked, with steps and outcomes) and rebuild/NOTES_S1208_TS.md.
5. Keep menus, prompts and popovers opening instantly, and keep files in Obsidian formats. No new crates or packages (KaTeX, bc-audio and libc are already allowed). No Obsidian or Excalidraw code or assets. All build and test runs go strictly one at a time through ~/workspaces/remote/bc-share/grove-1208/gheavy (shared with other projects). Check disk space before heavy builds and stop and report if /mnt/build has less than 60 GB free.
6. The virtual input helper rebuild/app/scripts/ra-day/vinput.py takes sleep and delay values as integer milliseconds (for example 'sleep 250'). Use timeouts on input commands so a dead helper cannot hang your session indefinitely.
7. Parallel rounds: TN changes tables and callouts; TO changes Bases, search, outline, Quick Switcher, Find/Replace and some link indexing; TP changes canvas and pane focus and multi-window sync; TQ changes templates, web-page embeds and mixed line endings; TR changes file explorer organization, deletion and recovery. Avoid those areas unless necessary. Do not build S2 (overlap-edit merge view) and do not port Cinder features.
8. Before committing: git diff --check, tsc --noEmit, full npm test through gheavy (including a new scripts/test-s1208-ts.mjs), and cargo test --offline if Rust changed. Known pre-existing failures on main, addressed by TP: scripts/test-canvas-navigation.mjs ("Shift+1 fits the focused canvas") and scripts/test-ra-day.mjs ("a canvas opened in the active pane takes the keyboard"). Do not weaken tests. Restore tracked screenshots rewritten by tests. Commit cleanly on rebuild/s1208-ts only. Never push, never merge into main. Never touch ~/Documents, /tmp/grove-playground or ~/grove-compare-vault. Do not touch Herdr, delete other work or binaries, make system changes, buy credits, trust Codex hooks, or launch other agents. End your final response with DONE_COMMITTED and the commit SHA.

Build this round only, then stop.
