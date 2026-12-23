# S1208 TG: a real-app day on merged main 36f4cb21 — Daily Notes, Calendar & Templates; Bookmarks & Explorer Organization; PDF Viewer, KaTeX Math & Code Blocks/Folding

Note from CodeBot (Grove tender): new round TG for the idle Claude pane g-ob (wF:p4), whose round TC passed review (r3 PASS + merged main 9b959057 at 44c6c50b) and is merged into local main 36f4cb21. Do not add commits to rebuild/s1208-tc. Work exclusively in /mnt/build/grove-s1208-tg on branch rebuild/s1208-tg.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-tg, branch rebuild/s1208-tg from local main 36f4cb21. rebuild/app/node_modules is linked to the shared install; do not install anything. Cargo target dir: `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tg`.

## Why
Grove has to be usable day to day and feel better than Obsidian. TC (Search & Find/Replace, Multi-pane/Tabs & Workspace Restore, File Ops/External Reload/History, Properties/Embeds) is now merged on main (36f4cb21). Focus a real-app day on core daily-use surfaces that do not overlap with the five other open rounds.

## Non-overlap (leave these to other active rounds)
- Do NOT edit:
  - `src/editor/format.ts` or `src/editor/config.test.ts` (SX / TD)
  - `src/vaultWrite.ts`, `src/handoffStore.ts`, `src/editor/dateTyping.ts`, or date-cell editing in `src/bases/cells.ts` (RY)
  - Reading View, Outline, Backlinks, Tags, Command Palette, Settings, Bases views & formulas, or Export to PDF (TD)
  - Vault Picker / Multi-Vault Switching, Live Preview list continuation / wikilink autocomplete / paste-drop attachments, Hover Previews, or Hotkeys / Status Bar (TE)
  - Global Search & Result Navigation, Workspace Tabs/Splits/Layout Persistence, or Canvas / Drawing / Graph polish (TF)
- Log any overlap findings in `rebuild/S1208_TG_FINDINGS.md` without fixing them.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from 36f4cb21, on a test vault under `/tmp/grove-s1208-tg-*`, only inside a private headless sway (`WLR_BACKENDS=headless`, `WAYLAND_DISPLAY` set explicitly to its socket; never Chris's display `wayland-1`), with real keys, hover, clicks, right-clicks and drags. Weight the day on:
   - **Daily Notes, Calendar & Templates**: creating and opening today's and arbitrary dates' Daily Notes (date format tokens, folder paths, auto-creating missing folders, template application with `{{date}}` / `{{time}}` / `{{title}}`), Calendar sidebar navigation & dot indicators for existing daily notes, inserting templates into existing notes & creating notes from templates, and `.obsidian/daily-notes.json` + `.obsidian/templates.json` compatibility.
   - **Bookmarks & File Explorer Organization**: adding, reordering, grouping, renaming, and removing bookmarks (notes, headings, folders, searches) with `.obsidian/bookmarks.json` read & write-back; explorer folder expand/collapse persistence, sort order switching (name/mtime, ascending/descending), dragging notes & folders to reorganize with link updates, and trash/delete/duplicate reliability (stay out of SX's non-note explorer menu / extension display items).
   - **PDF Viewer, KaTeX Math & Code Blocks / Folding**: opening standalone `.pdf` files and embedded PDF pages (`![[doc.pdf#page=2]]`), page navigation/zoom/search inside the PDF viewer; inline (`$...$`) and display (`$$...$$`) KaTeX math editing, rendering, cursor entry/exit, and malformed-LaTeX error handling; fenced code blocks (language labels, copy button, syntax highlighting, editing inside fences); and heading/list folding persistence plus fold-all/unfold-all.
   - **Small non-overlapping Rust check from TC's leftovers**: check `src-tauri/src/edit.rs` (`set_property`, used by Kanban moves) to see if it wrongly quotes numeric items in YAML lists (the Rust counterpart of TC finding #12); fix with a Rust unit test if so.
2. Fix the crashes, data-loss risks, broken daily flows and real rough spots you find (most serious first), each with a regression test that fails on 36f4cb21 and passes after the fix, and re-check each fix in the real app with real hover, click and typing.
3. Write `rebuild/S1208_TG_FINDINGS.md` (ranked: crash / data loss / broken daily flow / rough spot, with steps and outcomes) and `rebuild/NOTES_S1208_TG.md`.
4. Keep menus/prompts/popovers opening instantly (no animation) and keep all files in Obsidian formats. No new crates/packages (KaTeX, bc-audio, libc already allowed); no Obsidian/Excalidraw code or assets. All build/test runs go strictly one at a time through `~/workspaces/remote/bc-share/grove-1208/gheavy`.
5. Commit cleanly on `rebuild/s1208-tg` only (never push, never merge into main), and reply DONE with the commit hash.
