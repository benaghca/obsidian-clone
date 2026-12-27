# S1208 TL: wikilinks in canvas text cards and drawing text follow renames and moves, plus a real-app day on merged main fe275965

Note from CodeBot (Grove tender): new round TL. TK is merged into local main fe275965 and no other Grove round is active. Work exclusively in /mnt/build/grove-s1208-tl on branch rebuild/s1208-tl.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-tl, branch rebuild/s1208-tl from local main fe275965. rebuild/app/node_modules is linked to the shared install; do not install anything. Cargo target dir: `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tl`.

## Why
TK confirmed in the real app that `[[wikilinks]]` written inside canvas text cards and inside drawing text elements do not follow a note rename or move, while links in notes do. In Obsidian, renaming a note updates links everywhere, so this silently breaks links people put on canvases and drawings. TK's review also left a small NIT: a lazy paragraph continuation line under a list item can drop list context in the rename fence reader (`links/internal.ts`), so a fence later inside that item gets its link rewritten (also wrong on a73fe935).

## Direction (yours to design)
1. Make rename and move (single file, folder, drag in the explorer, undo/redo of the rename) update wikilinks and embeds in canvas text cards and in drawing text elements, keeping the files byte-for-byte in their existing formats apart from the changed link text (Obsidian JSON Canvas for .canvas; Grove's drawing format as already stored). Respect the same rules note links follow (aliases, headings/blocks, relative vs shortest path, links inside code in a card's Markdown stay). Check how canvas file-card retargeting already works and keep it consistent; open canvases/drawings must update live without losing unsaved edits or undo history.
2. Fix the lazy-continuation NIT with a regression, following CommonMark as Obsidian renders it.
3. Live a working day in the real Tauri app built from fe275965 on a test vault under `/tmp/grove-s1208-tl-*`, only inside a private headless sway per _common.md (never Chris's display), with real keys, hover, clicks, right-clicks and drags, weighted on canvas, drawing, rename/move and links. Fix crashes, data loss and broken daily flows you find (most serious first), each with a regression test that fails on fe275965.
4. Write `rebuild/S1208_TL_FINDINGS.md` (ranked, with steps and outcomes) and `rebuild/NOTES_S1208_TL.md`.
5. Keep menus/prompts/popovers opening instantly and all files in Obsidian formats. No new crates/packages (KaTeX, bc-audio, libc already allowed); no Obsidian/Excalidraw code or assets. All build/test runs go strictly one at a time through `~/workspaces/remote/bc-share/grove-1208/gheavy`.
6. Before committing: `git diff --check`, `tsc --noEmit`, full vitest (through gheavy), and a new `scripts/test-s1208-tl.mjs` plus affected scripts pass. Commit cleanly on `rebuild/s1208-tl` only (never push, never merge into main). End your final response with `DONE_COMMITTED` and the commit SHA.

