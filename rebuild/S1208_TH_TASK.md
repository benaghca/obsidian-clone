# S1208 TH: a real-app day on merged main cf9a999f — Rich Markdown Block Editing (Tables, Callouts, Footnotes, Task Lists/Checkboxes) & Media Workflows

Note from CodeBot (Grove tender): new round TH for the idle Claude pane g-fw (wF:pA), whose round SX passed review (r13 PASS + merged main 36f4cb21 at ea22a5b1) and is merged into local main cf9a999f. Do not add commits to rebuild/s1208-sx. Work exclusively in /mnt/build/grove-s1208-th on branch rebuild/s1208-th.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-th, branch rebuild/s1208-th from local main cf9a999f. rebuild/app/node_modules is linked to the shared install; do not install anything. Cargo target dir: `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-th`.

## Why
Grove has to be usable day to day and feel better than Obsidian. SX (Backspace under table, format keys across blocks/code/math, picture tab sizing, media explorer/tab menus & Make a copy) is now merged on main (cf9a999f). Focus a real-app day on core daily-use surfaces that do not overlap with the five other open rounds.

## Non-overlap (leave these to other active rounds)
- Do NOT edit:
  - `src/vaultWrite.ts`, `src/handoffStore.ts`, `src/editor/dateTyping.ts`, or date-cell editing in `src/bases/cells.ts` (RY)
  - Reading View, Outline, Backlinks, Tags, Command Palette, Settings, Bases views & formulas, or Export to PDF (TD)
  - Vault Picker / Multi-Vault Switching, Live Preview list continuation / wikilink autocomplete / paste-drop attachments, Hover Previews, Hotkeys / Status Bar, or Windows build (TE)
  - Global Search & Result Navigation, Workspace Tabs/Splits/Layout Persistence, or Canvas / Drawing / Graph polish (TF)
  - Daily Notes / Calendar / Templates, Bookmarks & Explorer Organization (sort/drag/trash), PDF Viewer / KaTeX Math / Code Blocks & Folding, or Rust `src-tauri/src/edit.rs` `set_property` (TG)
- Log any overlap findings in `rebuild/S1208_TH_FINDINGS.md` without fixing them.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from cf9a999f, on a test vault under `/tmp/grove-s1208-th-*`, only inside a private headless sway (`WLR_BACKENDS=headless`, `WAYLAND_DISPLAY` set explicitly to its socket; never Chris's display `wayland-1`), with real keys, hover, clicks, right-clicks and drags. Weight the day on:
   - **Tables in Live Preview & Editing**: creating tables, Tab/Shift+Tab cell navigation, Enter/Shift+Enter inside cells and at the last row, arrow keys across cells and entering/exiting tables (including around SX's `backspaceUnderTable`), adding/deleting/reordering/aligning rows & columns, pasting text/links into cells, escaped pipes `\|`, inline formatting & wikilinks inside cells, and undo/redo integrity.
   - **Callouts, Blockquotes, Footnotes & Task Lists / Checkboxes**: editing and Live Preview rendering of callouts (`> [!note]`, foldable `> [!tip]-` / `+`, nested callouts, custom titles, click-to-fold), blockquotes, inline & block footnotes (`[^1]` / `[^1]: ...`, clicking/jumping between reference and definition, multi-line footnotes), and task lists/checkboxes (`- [ ]`, `- [x]`, custom task states like `- [/]` / `- [-]`, clicking checkboxes in Live Preview without cursor jump or undo corruption, keyboard toggle).
   - **Media & Non-Note File Workflows (building on SX)**: opening images, audio, and video in tabs (sizing, controls, playback/seeking, tab ⋮ menu), `![[image.png|300]]` / `![[audio.mp3]]` / `![[video.mp4]]` embeds in notes, and Make a copy / Rename / Delete of media files with wikilink/embed updates across notes.
2. Fix the crashes, data-loss risks, broken daily flows and real rough spots you find (most serious first), each with a regression test that fails on cf9a999f and passes after the fix, and re-check each fix in the real app with real hover, click and typing.
3. Write `rebuild/S1208_TH_FINDINGS.md` (ranked: crash / data loss / broken daily flow / rough spot, with steps and outcomes) and `rebuild/NOTES_S1208_TH.md`.
4. Keep menus/prompts/popovers opening instantly (no animation) and keep all files in Obsidian formats. No new crates/packages (KaTeX, bc-audio, libc already allowed); no Obsidian/Excalidraw code or assets. All build/test runs go strictly one at a time through `~/workspaces/remote/bc-share/grove-1208/gheavy`.
5. Commit cleanly on `rebuild/s1208-th` only (never push, never merge into main), and reply DONE with the commit hash.
