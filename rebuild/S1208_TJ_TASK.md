# S1208 TJ: a real-app day on merged main 2fbca199 — External Clipboard & Menu Paste, Pop-out Windows & Multi-Window Sync, and Canvas / Search / Workspace Polish

Note from CodeBot (Grove tender): new round TJ for the idle Claude pane wF:p2, whose round TF passed review (r2 + int3) and is merged into local main 2fbca199. Do not add commits to rebuild/s1208-tf. Work exclusively in /mnt/build/grove-s1208-tj on branch rebuild/s1208-tj.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-tj, branch rebuild/s1208-tj from local main 2fbca199. rebuild/app/node_modules is linked to the shared install; do not install anything. Cargo target dir: `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tj`.

## Why
Grove has to be usable day to day and feel better than Obsidian. Both TE and TF are now merged on local main (2fbca199). Focus a real-app day on concrete daily-use workflows and cross-surface gaps on merged main that do not overlap with the five other active rounds.

## Non-overlap (leave these to other active rounds)
- Do NOT edit:
  - `src/vaultWrite.ts`, `src/handoffStore.ts`, `src/editor/dateTyping.ts`, or date-cell editing in `src/bases/cells.ts` (RY)
  - Reading View, Outline, Backlinks, Tags, Command Palette, Settings, Bases views & formulas, or Export to PDF (TD)
  - Daily Notes / Calendar / Templates, Bookmarks & Explorer Organization (sort/drag/trash), PDF Viewer / KaTeX Math / Code Blocks & Folding, or Rust `src-tauri/src/edit.rs` `set_property` (TG)
  - Tables (`src/editor/tables.ts`), Callouts, Blockquotes, Footnotes, Task Lists/Checkboxes, or Media tab/embed workflows (TH)
  - Quick Switcher, Link-Update on Rename/Move (`src/links/internal.ts`, `src/links/yamlText.ts`, `src/fileOps.ts`), External File Watchers/Recovery, or Properties UI & In-Note Find/Replace (TI)
- Log any overlap findings in `rebuild/S1208_TJ_FINDINGS.md` without fixing them.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from 2fbca199, on a test vault under `/tmp/grove-s1208-tj-*`, only inside a private headless sway (`WLR_BACKENDS=headless`, `WAYLAND_DISPLAY` set explicitly to its socket; never Chris's display `wayland-1`), with real keys, hover, clicks, right-clicks and drags. Weight the day on:
   - **External-Program Clipboard & Menu Paste on Linux**: copying plain text, rich text, and images from another program on Linux and pasting via right-click Paste, Paste as plain text, Ctrl+Shift+V, and Ctrl+V (note TH finding G: WebKitGTK refuses `navigator.clipboard.readText` with NotAllowedError for another program's text, so menu Paste / Paste as plain text / Ctrl+Shift+V silently do nothing — add a clean Tauri clipboard read path without breaking in-app clipboard or delayed-paste guards).
   - **Pop-out Note Windows & Multi-Window Workflows**: opening notes in pop-out windows, editing the same note in main + pop-out windows without data loss, sidebar-less commands in pop-out windows (e.g. Search, Create new folder — avoid silently dropping focus or typing into the note when the dock is absent), window close/reopen/layout persistence, and focus/shortcut behavior across windows.
   - **Canvas, Drawing, Graph & Search Day-to-Day Polish**: canvas text-card editing & `[[` autocomplete (note TH finding H: typing `[[` in a canvas text card can show two suggestion lists at once, one clipped inside the card), canvas/drawing/graph real interactions (zoom, pan, drag, selection, keyboard shortcuts, persistence), and Search polish (e.g. failed first search after restore looking empty and not retrying on reopen; copy-results truncation disclosure or paging; search result navigation).
2. Fix the crashes, data-loss risks, broken daily flows and real rough spots you find (most serious first), each with a regression test that fails on 2fbca199 and passes after the fix, and re-check each fix in the real app with real hover, click and typing.
3. Write `rebuild/S1208_TJ_FINDINGS.md` (ranked: crash / data loss / broken daily flow / rough spot, with steps and outcomes) and `rebuild/NOTES_S1208_TJ.md`.
4. Keep menus/prompts/popovers opening instantly (no animation) and keep all files in Obsidian formats. No new crates/packages (KaTeX, bc-audio, libc already allowed); no Obsidian/Excalidraw code or assets. All build/test runs go strictly one at a time through `~/workspaces/remote/bc-share/grove-1208/gheavy`.
5. Commit cleanly on `rebuild/s1208-tj` only (never push, never merge into main), and reply DONE with the commit hash.

