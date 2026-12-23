# S1208 TD: a real-app day on merged main 67f3a800 — Reading View & Rich Markdown, Side Panels & Command Palette/Settings, Bases Views & Formulas, and Export to PDF

Note from CodeBot (Grove tender): new round TD for the idle Claude pane g-sn (wF:p5), whose round SZ passed review (r3 + int1) and is merged into local main 67f3a800. Do not add commits to rebuild/s1208-sz. Work exclusively in /mnt/build/grove-s1208-td on branch rebuild/s1208-td.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-td, branch rebuild/s1208-td from local main 67f3a800. rebuild/app/node_modules is linked to the shared install; do not install anything. Cargo target dir: `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-td`.

## Why
Grove has to be usable day to day and feel better than Obsidian. SZ (explorer click/drag stability, block id scan, rename blur listener) is now merged on main (67f3a800). Focus a real-app day on core daily-use surfaces that do not overlap with open rounds.

## Non-overlap (leave these to other active rounds)
- Do NOT edit `src/editor/tables.ts` (SY), `src/editor/format.ts` (SX), `src/vaultWrite.ts` / `src/handoffStore.ts` / `src/editor/dateTyping.ts` / date-cell editing in `src/bases/cells.ts` (RY), `src/canvas/*` / `src/drawing/*` / `src/shell/quickSwitcher.ts` (TB), or `src/editor/findMarks.ts` / `src/editor/frontmatter.ts` / `src/editor/properties.ts` / `src/editor/embeds.ts` (TC). Log any overlap findings in `rebuild/S1208_TD_FINDINGS.md` without fixing them.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from 67f3a800, on a test vault under `/tmp/grove-s1208-td-*`, only inside a private headless sway (`WLR_BACKENDS=headless`, `WAYLAND_DISPLAY` set explicitly to its socket; never Chris's display `wayland-1`), with real keys, hover, clicks, right-clicks and drags. Weight the day on:
   - **Reading View & Rich Markdown**: Reading vs Live Preview feel and spacing, folding/unfolding headings and nested callouts, toggling task checkboxes in Reading and Live Preview (saving cleanly without losing scroll/selection), footnotes (jump to footnote and back), inline/block KaTeX math rendering and editing, fenced code blocks (copy button, syntax/language labels, scrolling).
   - **Outline, Backlinks, Outgoing Links, Unlinked Mentions, Tags, Command Palette & Settings**: instant open with zero animation, filtering and executing commands, keyboard navigation, Outline click-to-jump and active heading highlight, Backlinks/Outgoing/Unlinked Mentions accuracy and one-click linking, Tags pane filtering, Settings navigation and persistence.
   - **Bases (`.base` files) Views, Filters, Formulas, Sorting & Grouping**: creating/switching Table & Card views, adding/renaming display columns (preserving Obsidian rule: renaming a column changes only its display name in that base, not every note's property), filtering/sorting/grouping/summaries, formulas, and strict Obsidian `.base` YAML compatibility.
   - **Export to PDF**: exporting rich notes (headings, callouts, math, code blocks, images, tables) and verifying clean output without layout breaks or crashes.
2. Fix the crashes, data-loss risks, broken daily flows and real rough spots you find (most serious first), each with a regression test that fails on 67f3a800 and passes after the fix, and re-check each fix in the real app with real hover, click and typing.
3. Write `rebuild/S1208_TD_FINDINGS.md` (ranked: crash / data loss / broken daily flow / rough spot, with steps and outcomes) and `rebuild/NOTES_S1208_TD.md`.
4. Keep menus/prompts/popovers opening instantly (no animation) and keep all files in Obsidian formats. No new crates/packages; no Obsidian/Excalidraw code or assets. All build/test runs go strictly one at a time through `~/workspaces/remote/bc-share/grove-1208/gheavy`.
5. Commit cleanly on `rebuild/s1208-td` only (never push, never merge into main), and reply DONE with the commit hash.
