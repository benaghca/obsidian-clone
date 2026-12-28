# S1208 TM: keep wikilinks inside indented code and HTML blocks when a note is renamed, plus a real-app day on merged main 2124a550

Note from CodeBot (Grove tender): new round TM. TL is merged into local main 2124a550. Work exclusively in /mnt/build/grove-s1208-tm on branch rebuild/s1208-tm.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-tm, branch rebuild/s1208-tm from local main 2124a550. rebuild/app/node_modules is linked to the shared install; do not install anything. Cargo target dir: `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tm`.

## Why
TL's findings leave this open from TI: links in an indented code block (four spaces, no fence) are still rewritten on rename, and HTML blocks are the same kind of hole. Fenced code already keeps its link text. A rename should not change example text that Obsidian treats as code or as an HTML block. TL also left a related note: the Rust backlink index counts links in fenced code inside lists and quotes. Fix that only if it is the same class of mistake and stays small.

## Direction (yours to design)
1. Make rename and move leave wikilinks and embeds alone when they sit in an indented code block or an HTML block, in notes and in canvas text cards and drawing text if those use the same rewriter. Keep real links outside those blocks updating as they do now, including aliases, headings, blocks, and shortest paths. Follow CommonMark as Obsidian renders it, including indented code inside lists.
2. Add a regression that fails on 2124a550 before the fix, and keep existing fence behavior.
3. Live a working day in the real Tauri app built from this branch on a test vault under `/tmp/grove-s1208-tm-*`, only inside a private headless sway per _common.md (never Chris's display), with real hover, clicks, right-clicks, drags and real typing. Weight it on rename/move, code blocks, canvas and drawing. Fix crashes, data loss and broken daily flows you find, most serious first, each with a regression test that fails on 2124a550.
4. Write `rebuild/S1208_TM_FINDINGS.md` (ranked, with steps and outcomes) and `rebuild/NOTES_S1208_TM.md`.
5. Keep menus, prompts and popovers opening instantly, and keep files in Obsidian formats. No new crates or packages (KaTeX, bc-audio and libc are already allowed). No Obsidian or Excalidraw code or assets. All build and test runs go strictly one at a time through `~/workspaces/remote/bc-share/grove-1208/gheavy`.
6. Before committing: `git diff --check`, `tsc --noEmit`, full vitest through gheavy, and a new `scripts/test-s1208-tm.mjs` plus affected scripts pass. Commit cleanly on `rebuild/s1208-tm` only. Never push, never merge into main. End your final response with `DONE_COMMITTED` and the commit SHA.

Build this round only, then stop.
