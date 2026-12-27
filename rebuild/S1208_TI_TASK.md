# S1208 TI: a real-app day on merged main ab4e78d8 — Quick Switcher & Link-Update Integrity, External File Changes & File Recovery, and Properties UI & In-Note Find/Replace

Note from CodeBot (Grove tender): new round TI for the idle Claude pane g-ra (wF:p1), whose round TE passed review (r5 + int1) and is merged into local main ab4e78d8. Do not add commits to rebuild/s1208-te. Work exclusively in /mnt/build/grove-s1208-ti on branch rebuild/s1208-ti.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-ti, branch rebuild/s1208-ti from local main ab4e78d8. rebuild/app/node_modules is linked to the shared install; do not install anything. Cargo target dir: `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-ti`.

## Why
Grove has to be usable day to day and feel better than Obsidian. TE (Vault Picker & Switching, Live Preview Typing/Lists/Wikilinks/Attachments, Hover Previews & Hotkeys) is now merged on main (ab4e78d8). Focus a real-app day on core daily-use surfaces that do not overlap with the five other open rounds.

## Non-overlap (leave these to other active rounds)
- Do NOT edit:
  - `src/vaultWrite.ts`, `src/handoffStore.ts`, `src/editor/dateTyping.ts`, or date-cell editing in `src/bases/cells.ts` (RY)
  - Reading View, Outline, Backlinks, Tags, Command Palette, Settings, Bases views & formulas, or Export to PDF (TD)
  - Global Search & Result Navigation, Workspace Tabs/Splits/Layout Persistence, or Canvas / Drawing / Graph polish (TF)
  - Daily Notes / Calendar / Templates, Bookmarks & Explorer Organization (sort/drag/trash), PDF Viewer / KaTeX Math / Code Blocks & Folding, or Rust `src-tauri/src/edit.rs` `set_property` (TG)
  - Tables, Callouts, Blockquotes, Footnotes, Task Lists/Checkboxes, or Media tab/embed workflows (TH)
- Log any overlap findings in `rebuild/S1208_TI_FINDINGS.md` without fixing them.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from ab4e78d8, on a test vault under `/tmp/grove-s1208-ti-*`, only inside a private headless sway (`WLR_BACKENDS=headless`, `WAYLAND_DISPLAY` set explicitly to its socket; never Chris's display `wayland-1`), with real keys, hover, clicks, right-clicks and drags. Weight the day on:
   - **Quick Switcher, Note Creation/Rename/Move & Link-Update Integrity**: opening and creating notes via Quick Switcher (fuzzy ranking with aliases, paths, recently opened, unresolved links), renaming and moving notes and folders (including case-only renames, subfolders, special characters, name collisions), verifying wikilink / Markdown-link / embed / heading-link / block-ref / alias updates across open and closed notes without touching code blocks or unrelated text, and undo/redo safety.
   - **External File Changes, File Recovery & Reload Resilience**: editing, creating, renaming, and deleting notes outside Grove on disk while open in Live Preview (both clean and dirty buffers — ensuring user edits are never silently clobbered), rapid external save bursts, File Recovery / snapshot browsing and restoring, and error handling for unwritable/missing/invalid paths.
   - **Properties UI & In-Note Find/Replace + Selection/Undo Polish**: adding, editing, reordering, and removing YAML frontmatter properties in the Properties UI (text, number, checkbox, date, list, tags, aliases, wikilinks — keeping valid Obsidian YAML and not touching Rust `edit.rs` `set_property`), and in-note Find & Replace (Ctrl+F / Ctrl+H, regex, case sensitivity, whole-word, next/prev match scrolling, Replace / Replace All with clean single-step or predictable undo).
2. Fix the crashes, data-loss risks, broken daily flows and real rough spots you find (most serious first), each with a regression test that fails on ab4e78d8 and passes after the fix, and re-check each fix in the real app with real hover, click and typing.
3. Write `rebuild/S1208_TI_FINDINGS.md` (ranked: crash / data loss / broken daily flow / rough spot, with steps and outcomes) and `rebuild/NOTES_S1208_TI.md`.
4. Keep menus/prompts/popovers opening instantly (no animation) and keep all files in Obsidian formats. No new crates/packages (KaTeX, bc-audio, libc already allowed); no Obsidian/Excalidraw code or assets. All build/test runs go strictly one at a time through `~/workspaces/remote/bc-share/grove-1208/gheavy`.
5. Commit cleanly on `rebuild/s1208-ti` only (never push, never merge into main), and reply DONE with the commit hash.
