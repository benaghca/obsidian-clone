# S1208 TE: a real-app day on merged main b0678776 — Vault Picker & Switching, Live Preview Typing/Lists/Wikilinks/Attachments, and Hover Previews & Hotkeys

Note from CodeBot (Grove tender): new round TE for the idle Claude pane g-ra (wF:p1), whose round SY passed review (r6 + int1) and is merged into local main b0678776. Do not add commits to rebuild/s1208-sy. Work exclusively in /mnt/build/grove-s1208-te on branch rebuild/s1208-te.

Read the shared rules first: ~/workspaces/remote/bc-share/grove-1208/briefs/_common.md

Worktree: /mnt/build/grove-s1208-te, branch rebuild/s1208-te from local main b0678776. rebuild/app/node_modules is linked to the shared install; do not install anything. Cargo target dir: `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-te`.

## Why
Grove has to be usable day to day and feel better than Obsidian. SY (table keys, quoted/callout tables, table menus, vault events) is now merged on main (b0678776). Focus a real-app day on core daily-use surfaces that do not overlap with open rounds.

## Non-overlap (leave these to other active rounds)
- Do NOT edit `src/editor/format.ts` (SX), `src/vaultWrite.ts` / `src/handoffStore.ts` / `src/editor/dateTyping.ts` / date-cell editing in `src/bases/cells.ts` (RY), `src/canvas/*` / `src/drawing/*` / `src/shell/quickSwitcher.ts` (TB), `src/editor/findMarks.ts` / `src/editor/frontmatter.ts` / `src/editor/properties.ts` / `src/editor/embeds.ts` (TC), or Reading View / Outline / Backlinks / Tags / Command Palette / Settings / Bases views & formulas / Export to PDF (TD). Log any overlap findings in `rebuild/S1208_TE_FINDINGS.md` without fixing them.

## Direction (yours to design)
1. Live a full working day in the real Tauri app built from b0678776, on a test vault under `/tmp/grove-s1208-te-*`, only inside a private headless sway (`WLR_BACKENDS=headless`, `WAYLAND_DISPLAY` set explicitly to its socket; never Chris's display `wayland-1`), with real keys, hover, clicks, right-clicks and drags. Weight the day on:
   - **Vault Picker, Manage Vaults & Multi-Vault Switching**: opening, creating, removing, and switching between vaults; browsing/picking vault folders smoothly (at least as easy as Obsidian's "Open folder as vault"); recent vaults list and handling missing/moved vault folders cleanly without crashes or stuck state; `.obsidian` appearance/CSS snippets and hotkeys surviving vault switches cleanly.
   - **Live Preview Typing, Lists, Wikilink Autocomplete & Attachments**: fast typing feel, bullet/numbered/task list continuation and Tab/Shift+Tab indent/outdent, auto-pairing brackets/quotes, `[[` wikilink autocomplete (notes, aliases, headings `#`, block refs `^`, instant popup with keyboard navigation), pasting/dropping images and attachments into the vault's attachment folder with Obsidian-compatible link syntax, and undo/redo reliability across edits and saves.
   - **Hover Previews, Link Navigation, Hotkeys & Status Bar**: instant hover preview popovers (zero animation delay, clean dismissal on mouseout/Esc, scrolling inside long previews), clicking internal/heading/block/external links, editor/shell keyboard shortcuts and hotkey dispatch without conflicts, and status bar word/character counts and indicators.
2. Fix the crashes, data-loss risks, broken daily flows and real rough spots you find (most serious first), each with a regression test that fails on b0678776 and passes after the fix, and re-check each fix in the real app with real hover, click and typing.
3. Write `rebuild/S1208_TE_FINDINGS.md` (ranked: crash / data loss / broken daily flow / rough spot, with steps and outcomes) and `rebuild/NOTES_S1208_TE.md`.
4. Keep menus/prompts/popovers opening instantly (no animation) and keep all files in Obsidian formats. No new crates/packages; no Obsidian/Excalidraw code or assets. All build/test runs go strictly one at a time through `~/workspaces/remote/bc-share/grove-1208/gheavy`.
5. Commit cleanly on `rebuild/s1208-te` only (never push, never merge into main), and reply DONE with the commit hash.
