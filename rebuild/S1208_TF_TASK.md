# S1208 TF: a real-app day on merged main 9b959057 — Global Search & Replace, Workspace Tabs/Splits/Layout Restore, and Canvas/Drawing/Graph Follow-up Polish

Note from CodeBot (Grove tender): new round TF for the idle Claude pane g-rv (wF:p2), whose round TB passed review (r4) and is merged into local main 9b959057. Do not add commits to rebuild/s1208-tb. Work exclusively in /mnt/build/grove-s1208-tf on branch rebuild/s1208-tf.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-tf, branch rebuild/s1208-tf from local main 9b959057. rebuild/app/node_modules is linked to the shared install; do not install anything. Cargo target dir: `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tf`.

## Why
Grove has to be usable day to day and feel better than Obsidian. TB (Canvas presentation/copy-paste/PDF cards, Drawing copy-paste/crisp zoom, Quick Switcher aliases/folders, Graph groups) is now merged on main (9b959057). Focus a real-app day on high-value daily-use surfaces that do not overlap with open rounds.

## Non-overlap (leave these to other active rounds)
- Do NOT edit:
  - **SX**: `src/editor/format.ts`, `src/editor/blocks.ts` (table backspace), `src/styles/blocks.css` (image stretching), `src/shell/menus.ts` (media menus), `src/fileOps.ts`
  - **RY**: `src/vaultWrite.ts`, `src/handoffStore.ts`, `src/editor/dateTyping.ts`, date-cell editing in `src/bases/cells.ts`
  - **TC**: `src/editor/findMarks.ts`, `src/editor/frontmatter.ts`, `src/editor/properties.ts`, `src/editor/embeds.ts`
  - **TD**: Reading View, Outline, Backlinks, Tags, Command Palette, Settings, Bases views & formulas, Export to PDF
  - **TE**: Vault Picker / Manage Vaults / Multi-Vault Switching, Live Preview list/auto-pair/wikilink autocomplete/attachment drop-paste, Hover Previews, Hotkey dispatch, Status Bar
- Log any overlap findings in `rebuild/S1208_TF_FINDINGS.md` without fixing them.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from 9b959057, on a test vault under `/tmp/grove-s1208-tf-*`, only inside a private headless sway (`WLR_BACKENDS=headless`, `WAYLAND_DISPLAY` set explicitly to its socket; never Chris's display `wayland-1`), with real keys, hover, clicks, right-clicks and drags. Weight the day on:
   - **Global Search & Result Navigation**: search sidebar queries, case-sensitivity, regex, operators (`path:`, `file:`, `tag:`, `line:`, `section:`, property search), collapsing/expanding results, context toggle, sort order, clicking matches to open/scroll/highlight accurately, live updates when notes change on disk or in the editor, and keyboard navigation through results.
   - **Workspace Tabs, Split Panes & Layout Persistence**: opening multiple tabs, splitting horizontally/vertically, dragging tabs between splits and reordering, pinning tabs, closing/reopening closed tabs (`Ctrl+Shift+T`), pane focus & active-tab restoration, and restarting Grove to verify workspace layout, active tabs, and a restored Graph tab (verify TB finding #9: restored graph tab shows links after SY merged).
   - **Canvas, Drawing & Graph Follow-up Polish** (building on TB now on main):
     - Graph view with Attachments off: Obsidian still shows `.canvas` files in the graph; check Grove's behavior and fix if canvases are wrongly hidden as attachments.
     - Drawing editor polish from TB's leftover list: style panel covering the left edge on initial zoom-to-fit, and bring-to-front / send-to-back ordering if missing.
     - Canvas polish from TB's leftover list: "Convert to file…" on a text card and Alt+drag to duplicate a card.
2. Fix the crashes, data-loss risks, broken daily flows and real rough spots you find (most serious first), each with a regression test that fails on 9b959057 and passes after the fix, and re-check each fix in the real app with real hover, click and typing.
3. Write `rebuild/S1208_TF_FINDINGS.md` (ranked: crash / data loss / broken daily flow / rough spot, with steps and outcomes) and `rebuild/NOTES_S1208_TF.md`.
4. Keep menus/prompts/popovers opening instantly (no animation) and keep all files in Obsidian formats. No new crates/packages; no Obsidian/Excalidraw code or assets. All build/test runs go strictly one at a time through `~/workspaces/remote/bc-share/grove-1208/gheavy`.
5. Commit cleanly on `rebuild/s1208-tf` only (never push, never merge into main), and reply DONE with the commit hash.
