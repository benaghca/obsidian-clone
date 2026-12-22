# S1208 SX notes

The round brief is `rebuild/S1208_SX_TASK.md`. The findings, ranked, with steps and Obsidian comparisons, are in `rebuild/S1208_SX_FINDINGS.md`. The base is 942d6cbe, local main with SW merged.

## Setup

- **App:** the real Tauri debug build from SW (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sq`). No `src-tauri` file has changed between e81c8592 and 942d6cbe, so it was not rebuilt. Its devUrl points at a Vite server on port 1448 serving this worktree, so the front-end fixes ran in the same build.
- **Display:** a private headless sway (1600x1000, its own Wayland socket under /tmp/grove-s1208-sx-run). The app, the input driver and grim ran only with `WAYLAND_DISPLAY` set explicitly to that socket, `GDK_BACKEND=wayland` and `DISPLAY` unset. Input was real: keys, pointer moves, clicks, right-clicks and drags.
- **Grove vault:** /tmp/grove-s1208-sx-vault, from `node scripts/sb-day-vault.mjs … 2026-12-21` (298 files), plus `Inbox/SX desk.md`. /tmp/grove-s1208-sx-pristine is a copy for the end-of-day diff.
- **Obsidian 1.15.1:** run offline (`unshare -U -n`), with its HOME and config under /tmp/grove-s1208-sx-obs, against a copy of the vault in /tmp/grove-s1208-sx-obsvault.
- **Screenshots:** Grove x01–x26 and y01–y11, Obsidian o01–o17, in /tmp/grove-s1208-sx-shots (scratch, not committed).

## Fixes

| # | What | Where | Lines (code, then comments) |
|---|------|-------|-------|
| 1 | Backspace at the start of a line right under a drawn table puts the caret at the end of the last cell instead of joining the line into the last row, where its text went into an undrawn cell | `editor/blocks.ts` (`backspaceUnderTable`, a `Prec.high` Backspace key beside the arrow keys) | +22 −1 |
| 2 | A format key wraps each selected line's text, past its quote, list, task or heading markup and without its edge spaces; the same markers inside come off; properties, code, tables and math blocks are left alone | `editor/format.ts` (`toggleWrap`, `wrapParts`, `marksWithin`, `inBlock`) | +61 −8 |
| 3 | A picture opened in a tab keeps its own size | `styles/blocks.css` (`.image-container { align-items: flex-start }`) | +2 |
| 4 | A picture's explorer menu: Open in new tab, Open to the right, Open in new window, Make a copy; audio, video and PDF: the open items and Make a copy. A media tab's ⋮: the file items | `shell/menus.ts` (`file`, `mediaViewItems`, `isMediaTab`) | +31 −3 |
| 4 | Make a copy of a non-note file copies its bytes under `name 1.ext` and opens it | `fileOps.ts` (`copyNote` → `copyBytes`) | +26 −2 |

Net source change: +142 −14 lines in 5 files. Comments are about a third of that; without them it is about +113. Tests add +175 −1 lines: 41 in `format.test.ts`, 133 in the new `scripts/test-s1208-sx.mjs`, and one `package.json` entry.

### Before and after

1. **Backspace under a table.**
   - Before: `| milk | 1   |After the table, a paragraph…`. The paragraph disappeared from view, and typing went to a new line further down.
   - After: the note is unchanged, the caret is after `1` in the last cell, and typing `9` makes `| milk | 19  |`.
2. **Format keys.**
   - ` [[Sourdough]]` + Ctrl+B. Before: `a** [[Sourdough]]** link` (not bold). After: `a **[[Sourdough]]** link`.
   - Two list items + Ctrl+B. Before: `- **first … **bold** …` / `… link**`. After: `- **first item with bold and *soft***` / `- **second item with a [[Typography]] link**`, as Obsidian writes it.
   - Ctrl+A + Ctrl+B over code, a table and math. Before (942d6cbe): one pair around the whole note. After: each paragraph and the rule are wrapped, and the blocks are untouched, as in Obsidian.
3. **Picture tab.** Before: a 240x160 PNG was drawn about 240x890. After: 240x160.
4. **Picture menus.**
   - Before: explorer: Move, Bookmark, Copy path, Delete; tab ⋮: Split right/down.
   - After: as in the table above. Make a copy of `diagram-0.png` writes `diagram-0 1.png`, which `cmp` reports identical, and opens it.

## Regression tests

| Test | Fails on 942d6cbe | Passes now |
|------|-------------------|-----------|
| `format.test.ts`: "a format key wraps each selected line's text, spaces and block markup outside, the same markers inside taken off" | yes. Its block-skip case also fails on 1c9dad12, the first version of fix 2 | yes |
| `scripts/test-s1208-sx.mjs` (30 checks, real key, click and right-click events in headless Chromium): Backspace under a table; Shift+arrow selections with Ctrl+B on and off; a picture's drawn size; the ⋮ and explorer items; Make a copy's bytes, name and opened tab; Open to the right | yes: 14 checks fail, then the run stops at the missing Reveal item | yes, 30 of 30 |

The browser test draws its own 240x160 PNG with an `OffscreenCanvas` and writes it through `writeFileBytes`, so it needs no fixture file. It is registered in `npm test` after `test-s1208-sw`.

## Real-app re-checks

These were done in the debug build in the private sway, after the fixes:

1. **Backspace under a table (x21):** click into the paragraph, Home, Backspace, type `9`. On disk: `| milk | 19  |`, with the paragraph on its own line.
2. **Format keys (x22, y10):**
   - Right ×37, Shift+Left ×14, Ctrl+B gave `a **[[Sourdough]]** link`, and Ctrl+B again removed it.
   - Home, Shift+Down, Shift+End, Ctrl+B gave Obsidian's two list lines, and Ctrl+B again removed both.
   - Ctrl+A, Ctrl+B across fenced code, a table, math and a rule wrapped only the paragraphs and the rule; Ctrl+B again gave the note back byte for byte.
3. **Picture tab (x24):** 240x160 (`.image-container img` measured).
4. **Picture menus (x23–x26):**
   - The explorer right-click menu was open within 60 ms with the new items.
   - Make a copy wrote `Attachments/diagram-0 1.png`, identical to the original, opened it and listed it.
   - The ⋮ menu lists the file items.
   - Open to the right opened `diagram-1.png` in a new pane.

## Results

- **Full suite before the block-skip change** (`npm test`'s 129 commands, run one by one through gheavy, continuing past failures): 125 passed. Vitest passed 2315 of 2315 tests in 150 files, and test-s1208-sx passed 30 of 30 checks. The four failures are the known ones: test-r27a ("status bar is a right-hand cluster"), test-r27g ("pills are 13px normal text…"), test-canvas-notes (`@codemirror/state` module specifier) and test-math ("KaTeX fonts are loaded from the app itself").
- **After the block-skip change** (`format.ts`, plus the new test cases): tsc exits 0. Vitest passes all 2315 tests, the new cases sitting in the same `format.test.ts` test. test-s1208-sx passes 30 of 30 checks, and test-s1208-sw 26 of 26, its part 1 being the format keys. These are the checks `format.ts` can reach; the rest of the suite was not rerun for this change.

## Left open, with steps

These are in the findings, numbered as there.

5. **The explorer shows `diagram-0.png PNG`** where Obsidian shows `diagram-0 PNG`. Not safe this round: the inline rename edits that label, and SV's open branch is rewriting that rename. It is a small change once SV merges.
6. **Rename for a picture** is left out of the new menus. On 942d6cbe it gives a `.md` name (SV finding 1, fixed on SV's branch).
7. **A cell past a table's columns is not drawn** (SU's area).
8. and 11. **A reference link and its definition** draw their source (`[the docs][ref]`, `[ref]: url`), where Obsidian shows `the docs` and a dimmed `ref`.
9. **Footnote numbering in `Notes/Typography.md`** (SN's area).
10. **No note suggestions after `[[` in a property value.** The `[[` completion is SN's `wikilinkComplete.ts`.
12. **A tab whose picture was deleted while Grove was closed** comes back blank, with no message.

## Merge notes

- **SV:** SV's branch edits the explorer's `file()` menu in `shell/menus.ts` (isBase, opening bases, and Rename for every file), the same lines this round changes. The conflict is textual. Keep both: SV's Rename and base items, and this round's `isImage`/`isMedia` open items and Make a copy. SV's `fileOps.ts` import line also gains `isNoteFile`, as this round's does, so take either.
- **SU:** this round adds a Backspace key in `editor/blocks.ts`, not in `tables.ts`. It does nothing while a table's source is open (`tableSource`), so SU's table editing keeps its own keys.
- **RY:** `vaultWrite.ts` was not changed. `copyBytes` only calls `submitBytes`, `queuedBytes` and `reservedPaths`.

## Cleanup

- Sway, Vite (port 1448), the app and Obsidian were stopped; no process of theirs is left and the port is closed.
- The Grove vault matches /tmp/grove-s1208-sx-pristine again. Restored or removed:
  - `Inbox/SX desk.md`;
  - `Notes/Tax prep.md` (status from the board drag);
  - `Notes/Week board.canvas` (a typed card);
  - `Notes/Projects.base` (the due sort);
  - a meeting note's `status` and `owner`;
  - `Attachments/diagram-0 1.png`;
  - three scratch format notes, also from the Obsidian copy.

  Every one of those edits had been written in Obsidian's format: Markdown, YAML front matter, JSON Canvas, Bases YAML, and PNG bytes.
- Screenshots the suite rewrote under `rebuild/round*-shots` were restored before committing.
