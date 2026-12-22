# S1208 ST findings: tenth real-app day

## Setup

- **App:** a debug build of `rebuild/s1208-st`, built from main 136c54c4 (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-st`, `--offline`, through gheavy). It loads Vite on :1480.
- **Session:** a private headless sway (`WLR_BACKENDS=headless`, `WAYLAND_DISPLAY` set explicitly to `/tmp/grove-s1208-st-run/wayland-1`), started with `scripts/rw-day/session.sh`.
- **Input:** real keys, pointer moves, clicks, right-clicks and drags, sent through `vinput.py`. Screenshots were taken with grim into `/tmp/grove-s1208-st-shots`.
- **Vault:** `/tmp/grove-s1208-st-vault`, made by `node scripts/sb-day-vault.mjs /tmp/grove-s1208-st-vault 2026-12-13` (298 files). A pristine copy for the end-of-day diff is in `/tmp/grove-s1208-st-pristine`.
- **Obsidian:** run offline in the same private sway, on a copy of the vault (`/tmp/grove-s1208-st-obsvault`), with a private HOME and XDG dirs under `/tmp/grove-s1208-st-obs` and no network (`unshare -n`).
- **Screenshot names:**
  - `d*`, `t*`, `b*`, `k*`, `m*` and `p*` are Grove.
  - `o*` are Obsidian.

The day followed the brief's weighting:

- arrows, Home/End and caret placement around list markers, embeds and wrapped lines;
- hover previews after paging;
- SS's logged items 8–13;
- everyday flows:
  - the daily note from the palette, tasks with alias and heading links, and the `[[` heading menu;
  - a section embed;
  - F2 rename with its 18 links updated;
  - templates;
  - a hand-typed table;
  - base cell edits, a column resize and right-clicks;
  - keyboard search;
  - Ctrl+Tab, Ctrl+Alt+Left/Right and splits.

## Ranked findings

No crash or data loss was seen. Three broken daily flows are fixed; one more is logged because it is in SS's open table area.

### 1. Broken daily flow (fixed): an arrow onto a list item puts the caret before or inside its marker, and typing breaks the item

Steps (Live Preview):

1. Make a note with `intro line`, `- short item`, a blank line, `plain line`, a blank line, `1. numbered item`, a blank line, `second plain`, a blank line, `- [ ] a task item`, a blank line, `third plain`.
2. Click `plain line`, press Home, then ArrowUp twice, and type `V`.

| | Bullet | Numbered | Task | Nested `  - item` |
|---|---|---|---|---|
| Grove on 136c54c4 | `-V short item` (no longer a list item) | `V1. numbered item` | `V- [ ] a task item` | `-W …` (from a wrapped item's second row) |
| Obsidian (o10, o11) | `- Vshort item` | `1. Vnumbered item` | `- [ ] Va task item` | `  - Vnested item` |
| Grove fixed | `- Vshort item` | `1. Vnumbered item` | `- [ ] Va task item` | `  - Vnested item` |

The same happens with ArrowDown from the start of the line above (`intro line` + Home + ArrowDown).

The same happens from the start of a wrapped item's second row. In Grove that row starts under the bullet, so ArrowUp aims at the marker. On the day this gave `-W A long list item…` in the daily note (d13–d16).

Cause: CodeMirror aims the arrow at the goal column's pixel position. On a list line, that position falls on the drawn bullet or number, or before it.

Not changed, because Obsidian does the same:

- A click on the bullet or the number puts the caret at the line's start in Obsidian too: `V- short item` and `V1. numbered item`. In Grove it lands at `-V` and `1V.`.
- Left from the text start goes inside the marker in both apps (`-V short item`).

### 2. Broken daily flow (fixed, SS item 9): Ctrl+Shift+T after closing a split's last tab reopens it inside the remaining pane

Steps:

1. Open Week board.
2. Run "Split right" from the palette.
3. Press Ctrl+W.
4. Press Ctrl+Shift+T.

| | Result |
|---|---|
| Grove on 136c54c4 | Both boards end up as tabs of the left pane (d07) |
| Obsidian | The tab comes back in a split at its old place (o7) |
| Grove fixed | The same as Obsidian |

The fixed behavior was checked with a note split down. Ctrl+O replaced its tab with Grove launch; then Ctrl+W, then Ctrl+Shift+T. The note came back in its own pane below (d29, d31), and typing went into it.

### 3. Broken daily flow (fixed, SS item 8): a board or base beside a closed split loses the keyboard

Steps:

1. Open Week board.
2. Click a card and press Shift+ArrowDown twice, which moves it 200.
3. Run "Split right", then press Ctrl+W.
4. Press Ctrl+Z.

| | Result |
|---|---|
| Grove on 136c54c4 | Nothing happens: the keyboard is on the page. SS's report used Ctrl+A, which selected the whole page (d06, d21). |
| Obsidian | The board keeps the keys: Ctrl+A selects all cards (o5, o6) |
| Grove fixed | Ctrl+Z undoes one move (d27, d28); a second Ctrl+Z restores the board file byte for byte |

Grove's board has no Ctrl+A select-all at all (finding 6), so Ctrl+A cannot show this in Grove. Board undo can.

### 4. Broken daily flow (logged, overlaps SS's tables.ts): a template inserted with the caret in a table cell is put inside the cell and breaks the table

Steps:

1. Have a note that ends with a table.
2. Press Ctrl+End; the caret goes into the last cell.
3. Press Enter twice; each adds a row.
4. Run "Templates: Insert template" from the palette and pick Meeting.

| | Result |
|---|---|
| Grove | The frontmatter merges correctly. The body (`# Table day`, `## Agenda`, …) goes into the last row's cell: the cell holds `# Table day` and the rest of the body spills out as lines below the table, with a stray `|` after `- [ ] ` (m2). The table is broken. |
| Obsidian | The frontmatter merges, the body is not inserted, and the table stays whole (o13) |

This is multi-line text going into a table cell, which is the table cell editing in `editor/tables.ts` that SS has open. Logged for SS, not fixed here.

### 5. Rough spot (logged): a base row's file link has no context menu

Steps: open `Notes/Projects.base` and right-click `Grove launch` in the file name column, or right-click a Status cell.

| | Result |
|---|---|
| Grove | No menu (b4, b5). Right-click works elsewhere, for example on a folder in the explorer (b6). In bases, only headers, group heads and summaries have menus (`bases/groups.ts`). |
| Obsidian | The link gets the file menu: Open in new tab, Open to the right, Rename, Move, Bookmark, Copy path, Reveal, Delete (o15). A cell gets Cut, Copy and Paste (o16). |

Logged because it is a missing menu rather than a broken flow. Adding one means a new menu path in the bases view.

### 6. Rough spot (logged): a board has no Ctrl+A select-all

Steps: open Week board, click empty space, press Ctrl+A.

| | Result |
|---|---|
| Grove | Nothing is selected on the board, and the page's text selection is drawn instead (d22). `canvas/editing.ts` handles undo, Delete, arrows and Escape only. |
| Obsidian | All cards are selected (o6) |

### 7. Rough spot (logged): search counts differ when the query is in file names

Steps: press Ctrl+Shift+F and search `"Rust ownership"`.

| | Result |
|---|---|
| Grove | 170 results (d02) |
| Obsidian | 173 results (o2) |

Grep finds the phrase 170 times, in 22 Markdown files, and in no other file. The three extra results in Obsidian are most likely the three files whose names contain the phrase (`Rust ownership`, `Idea 1 - Rust ownership`, `Idea 21 - Rust ownership`).

### Same as Obsidian (no change)

- **A hand-typed table turns into a table as soon as its delimiter row parses.** Typing `| Task | Owner |`, Enter, `| --- | --- |`, Enter, `| Draft | Ada |` sends the rest of the typing into a cell, with pipes escaped.
  - Grove's file ends up as `| Task | Owner-- \| |` / `| ---- | ---------- |` / `|      | \| Draft \| Ada \|           |` (t2).
  - Obsidian mangles it at least as badly: `| --- \|Task | Owner |` … (o12).
- **Nested previews need Ctrl** inside a page preview, and the editor's hover previews need Ctrl. `vinput.py` cannot hold a modifier on its own, so in the real app only Reading-view previews were checked: a plain hover opened one (d37).

## Checked and fine

- **SS item 10 does not reproduce on main.**
  - Ctrl+Shift+F and `"Rust ownership"`: the 1st Down highlights the file row 2026-10-14 and the 2nd its match row (d02, d03).
  - Enter on the match opens 2026-10-14 with the caret in the match on the Plan task line (d04).
  - Obsidian does the same (o2–o4).
- **Writing and links:**
  - Daily note from the palette: today's file is created from the Daily template (d09).
  - Alias link and `[[Grove launch#` heading menu: the file is right (d10, d11).
  - Section embed `![[Grove launch#Plan]]`: it draws (d12). ArrowDown from the wrapped item above stops on the embed's source, and End/Home stay on its line (`Y![[Grove launch#Plan]]`).
- **Rename:** F2 then Enter renamed `Habit loops` to `Habit loops v2` and updated all 18 linking notes (d18, d19).
- **Hover and paging:**
  - Reading view: a hover preview opened on the alias link (d37), and Escape closed it (d39).
  - Six PageDowns in `Long reference` with a still pointer at (900, 600) opened no preview (p0–p6). SR's fix holds.
- **Bases:**
  - Double-clicking a Status cell, typing `doing` and pressing Enter wrote `status: doing` into `Garden shed.md` (b2).
  - Dragging the file name column's edge widened it (b3).
- **Keyboard:** Ctrl+Tab cycles tabs (k1, k2); Ctrl+Alt+Left/Right go back and forward (k5, k6).

## SS items 8–13

| SS item | Status | Notes |
|---|---|---|
| 8: focus after closing a split beside a base or board | Fixed (finding 3) | A small, separate focus path in `shell/pane.ts`; SQ's title handling is not touched |
| 9: Ctrl+Shift+T reopens into the remaining pane | Fixed (finding 2) | `workspace.ts` only |
| 10: search results by keyboard | Does not reproduce on main | See "Checked and fine" |
| 11: uneven table padding during undo | Logged for SS | SS's open area (`editor/tables.ts`), as the brief says |
| 12: a base tab is not the "current file" for Delete, Move, Reveal, Copy path | Logged | Obsidian lists Move, Copy path, Delete, Reveal and Make a copy on a base (o8). SS's open branch changes `appCommands.ts` `file()`, so it is left to SS. Steps: open `Notes/Projects.base`, press Ctrl+P and type `delete`: Grove offers no "Delete current file" (b7). |
| 13: a board tab left nameless by a delete before SS fix 4 | Not applicable on main | Only reachable on SS's branch |
| 14 (SR item 7): typing `\|` or `#` while the `[[` menu is open | Logged for SN | SN's open area (`wikilinkComplete.ts`) |
