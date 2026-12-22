# S1208 SY notes

The round: a working day in the real Tauri app built from local main ab4fb385. Findings, ranked, with steps and Obsidian comparisons, are in `rebuild/S1208_SY_FINDINGS.md`.

## How the day was run

- **App:** the real app in a private headless sway, using `scripts/sy-day/` (session.sh, in.sh, ask.sh, obsidian.sh, probe-client.js), copied from su-day.
  - Input is real: uinput keys, pointer moves, clicks, right-clicks and drags.
  - `ask.sh` reads app state through a dev-only probe page that the Vite config adds.
  - New probe reads: `graph`, `graphStats` and `vaultLinks`.
- **Build:** `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sq cargo build --offline` from the round's base (ab4fb385 plus the brief), through gheavy.
- **Vaults**
  - Grove: /tmp/grove-s1208-sy-day, from `scripts/sb-day-vault.mjs`.
  - Obsidian: offline (`unshare -rn`), with a scratch HOME, on a copy at /tmp/grove-s1208-sy-obsvault.
  - The modification time of ~/.config/obsidian was unchanged (2026-12-07 18:11:41).
- **Covered:**
  - **Tables:** typing them by hand, rows under them, pipe-less tables, paste/undo/redo/escapes in cells, arrows in and out, tables in callouts, after embeds and under headings, and the "Edit this block" button.
  - **Canvas:** cards, edges, the background menu.
  - **Graph:** what it draws and the ribbon button.
  - **Other views and tools:** Reading view ⇄ Live Preview, callouts (folding), bookmarks, palette, quick switcher, outline, backlinks, search, tabs and splits, properties, hover preview, right-click menus, keyboard-only tab keys.

## What was fixed

Most serious first.

### 1. The graph had no links after the app started (src/vault.ts)

**Cause**
- `Vault.open()` starts the link index read without waiting for it.
- main.ts then adopts the vault with `setBackendRoot()`.
- The root-change handler bumped `linksRequest`, so that reply was dropped, and nothing read the index again until the first save.

**Fix**
- The vault notes which read is in flight (`linksReading`).
- A root change that drops it reads again, in a microtask, when the new root is this vault's own path.
- A vault switch still leaves the read to the switch's own `open()`, because the root then isn't this vault's path yet.
- `abandon()` bumps `linksRequest` first, so a page going away never reads again.

### 2. A table typed by hand, and a row typed under a table (src/editor/tables.ts: `tableSource`, `inTable`)

**Cause**
- The key that made the table valid drew it and moved the caret into a cell, so the rest of the typed row went into that cell, escaped.

**Fix**
- When a typed key (`input.type`, not a cell edit) makes a table around a caret that wasn't in a table before, or joins the caret's line to one, the table shows its source. It stays that way while the caret is in it.
- The table keys (Enter, Tab, Shift-Tab, Shift-Enter) now act only on drawn tables. While a table shows its source, Enter after a row starts the next line as written.
- This also applies to a table opened with "Edit this block" (checked in the real app, d52).
- Keys in a drawn cell are unchanged: the cell editor handles its own Tab and Enter.

### 3. Emptying the first cell of a table without outer pipes (SW item 8; src/editor/tables.ts, the cell editor's forward path)

**Fix**
- When a cell edit empties the first cell of a row with no leading pipe, the same transaction adds a leading `|` to each table line that lacks one.
- The caret and the cell's bounds move by the number of pipes added at or before the cell.
- The re-pad on leaving then writes the padded table.

### 4. A click in a cell of a table in a callout (src/editor/tables.ts mousedown)

**Fix**
- The fragment case mapped every click to the callout's first line. It now maps the cell's offset through the callout's painting with `sourceSpan()` from render.ts, which already did this for embeds in callouts.
- `cellPos` is split into `cellOffset` plus the table's start.
- An embed's table still falls back to the embed.

## How each fix was checked in the real app

| Fix | Real-app check | Screenshots |
| --- | --- | --- |
| 1 | Restarted the app. `vaultLinks` showed 285 notes and 1239 links (it had been empty), and the graph probe showed 295 nodes and 1193 links. | d35 |
| 2 | Typed the table with real keys in a new note (Ctrl+N), then the row on the blank line under a table. | d36–d41 |
| 3 | Clicked cell "1", then End and Backspace (`\| \| 2`, caret in the cell). Typed 9 (`\| 9\| 2`), Backspace, clicked below (padded, 2 under b). Same for the header cell "a" with Z. | d42–d44 |
| 4 | Clicked cell "2" of the table in a callout and typed Q, giving `> \| 1 \| Q2 \|`. | d45 |

## Regression tests

Each one fails on ab4fb385 and passes after the fix. The old-code runs used the new test files in an export of ab4fb385 at /tmp/grove-s1208-sy-old.

- `src/vault.events.test.ts`: "reads the link index again when the startup read was dropped by adopting the vault as the root" (fix 1).
- `src/editor/tables.test.ts`: "a table that typing creates or extends around the caret stays source while the caret is in it" (fix 2, state level).
- `scripts/test-s1208-sy.mjs` (added to `npm test`), with real key events in a browser:
  - A: a table typed key by key goes in as typed, shows source, and draws once left.
  - B: a row typed under a table, then Enter.
  - A drawn cell's Enter still goes to the cell below.
  - SW 8: a body cell, typing on, undo, and the header cell.
  - C: a callout cell click, then typing.

Results, all through gheavy, one heavy job at a time:

**On ab4fb385** (the new tests, run in /tmp/grove-s1208-sy-old)
- vitest: the 2 new tests fail; the other 42 pass.
- test-s1208-sy, one case per run (A, B, SW 8, C): each fails at its first check.
  - A: `| Task | Owner-- \| |`
  - B: `| 3 \| 4 \|`
  - SW 8: ` | 2`
  - C: the caret is at 9, the callout's first line.

**On rebuild/s1208-sy**
- tsc: exit 0.
- vitest: 34 files, 350 tests passed.
- test-s1208-sy: all 23 checks pass.
- Full `npm test`, every one of its 130 commands run on its own (it is an `&&` chain):
  - 125 passed.
  - test-r27a, test-r27g, test-canvas-notes and test-math fail on main as before, and failed again when rerun alone. They fail on the status bar, the pills, the `@codemirror/state` specifier and the KaTeX fonts.
  - test-s1208-sw failed. Its text checks pinned a pipe-less row after the first cell was emptied and retyped (`9 | 2`), and ` | 2` after leaving.
- An earlier whole-suite run stopped at test-canvas-cards ("Six on-screen link cards load a frame", a 1 s timing check). It passed in the per-command run.

**test-s1208-sw, updated** (two checks; no other changes)
- The retyped row may carry the leading pipe.
- After leaving, the check now asserts what SW item 8 asked for: cells `["", "2"]`, with 2 under "b" and the row padded with its leading pipe. Before, it accepted 2 in either column.
- Rerun alone: all 28 checks pass.

The screenshots the suite rewrote were restored (`git checkout -- rebuild/round*-shots`).

## Left, with steps

The details are in the findings file.

- **D. Tab at the end of a callout's title line puts a tab before `>`.** Obsidian breaks the callout too. Indenting lives beside SX's format keys.
- **E. The graph ribbon opens a new tab when the active tab shows a note.** Obsidian replaces the note in the current tab instead; both end up with two graph tabs.
- **F. In a narrow split, the "tags" property label sits below its pills.** Cosmetic.
- **G. A table right after a paragraph line is drawn (GFM).** Obsidian shows it as source.

Nothing found overlapped an open round's files (SX, SV, RY, SF, SN, S2).

## Before and after

| | Before | After |
| --- | --- | --- |
| Graph at startup | No links | 1193 links |
| Typed `\| a \| b \|` ⏎ `\| --- \| --- \|` ⏎ `\| Ship \| Ada \|` | `\| a \| b-- \\| \|` | As typed |
| Typed `\| 3 \| 4 \|` under a table | `\| 3 \\| 4 \\|` | As typed |
| `1 \| 2` with its first cell emptied | ` \| 2` (2 moves left) | `\|     \| 2   \|` |
| Click in a callout table's cell | Caret on the `> [!note]` line | Caret at the cell's text |

## Net line change

Measured against ab4fb385.

| Area | Files | Change | Net |
| --- | --- | --- | --- |
| App code | src/vault.ts, src/editor/tables.ts | +51 / −9 | **+42** |
| Unit tests | | +47 | |
| Browser test | test-s1208-sy.mjs, plus its line in package.json | +119 / −1 | |
| Real-app harness | scripts/sy-day, 6 files copied from su-day plus the graph probe reads | +382 | |

The findings and these notes are not counted.

## Known gaps

- **Enter while a table shows its source.** Enter after a row while the table shows its source (typed, or "Edit this block") now starts a plain line. Before, it added a padded row, as in a drawn cell. Tab there is plain indenting too.
- **Typing in a row inside a callout.** If typing makes a table inside a callout, that table also counts as typed source, so the table keys don't act on it until the caret leaves. Before, they formatted the quoted table oddly.
- **Hover preview with Ctrl.** The input driver can't hold Ctrl while moving the pointer, so the hover preview in Live Preview wasn't tried. Reading view's hover preview works.
- **The click position inside a callout table cell.** The caret goes to the start of the cell's text, not to the clicked character. That is how a click in a drawn cell first lands, before the cell editor takes over.
