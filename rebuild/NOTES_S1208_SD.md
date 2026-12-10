# S1208 SD: Backlinks pane with a canvas active

Branch `rebuild/s1208-sd` from local main 7c9994f. This fixes SB's fourth real-app day, finding 8 (`/mnt/build/grove-s1208-sb/rebuild/S1208_SB_FINDINGS.md`).

## The bug

With `Notes/Week board.canvas` open and the right sidebar on Backlinks, the pane said "No file is open."

The right sidebar's Backlinks view (`src/shell/backlinksView.ts`) took `ws.active.path` as the file it is for. A canvas tab has no `path`: its file is in `viewFile`, with `type: "canvas"`. So the view read nothing and showed its no-file text in both sections. The other right-sidebar views already use `path ?? viewFile` (`sidebar.ts`).

## What Obsidian does

I checked with two web searches limited to obsidian.md and forum.obsidian.md, with no project details. Our shared rules otherwise say no network; the SD brief asked for this check.
- The Backlinks help page (obsidian.md/help/plugins/backlinks) describes:
  - **Linked mentions:** notes that link to the active file.
  - **Unlinked mentions:** plain-text occurrences of its name.
- Forum threads on canvas links (forum.obsidian.md "Canvas: Links in Cards and Outgoing Arrows in Graph View", "Backlinks show Canvas links") say that links from notes to a canvas already work in Obsidian. The reverse direction does not: notes placed on a canvas are not listed as the canvas linking to them.
- So a note that links to or embeds a canvas is a backlink of that canvas. SB saw the same in Obsidian.
- Unlinked mentions for a canvas: no page said either way. For a note, Obsidian searches the name without ".md". Grove does the same for the canvas, searching "Week board" as the file explorer shows it. Whether Obsidian searches a canvas's unlinked mentions at all is my assumption, not a documented fact.

## Change (`src/shell/backlinksView.ts`, +8 / −7)

- **Which file:** the right sidebar's view now takes the active tab's note, or its canvas file (`ws.active.type === "canvas" ? ws.active.viewFile`). Linked mentions then come from the same targeted backend read (`noteBacklinks`), which already keys a canvas target by its path, in the Rust index and in the mock. Rows open the linking note at the link, as for a note.
- **Unlinked mentions:** they search the explorer name (`explorerName`), and Link checks the same name. For a note that equals `noteName`, so nothing changes. For a canvas it is "Week board", not "Week board.canvas". Link writes `[[Week board.canvas|week board]]` through the existing `ws.linkTo`.
- **Unchanged:**
  - RD's vault-switch handling, the refresh gap, and the paging.
  - "Backlinks in document" and the backlinks tab, which pass their own file.
  - `test-backlinks-burst` passes.

## Before / after

**Headless Chromium** (`test-s1208-sd.mjs`, real clicks):

| | 7c9994f | After |
|---|---|---|
| Canvas opened by a file-tree click: Linked mentions | "No file is open.", no count | count 2: SD Embedder (`![[Week board.canvas]]`), SD Plan (`See [[Week board.canvas]] for this week.`) |
| Unlinked mentions, opened | "No file is open." | SD Prose, "week board" highlighted |
| Click on the SD Plan row | (no row) | opens SD Plan, caret on line 2 (the link) |
| Hover the Prose row, click Link | (no row) | `The [[Week board.canvas\|week board]] is on the wall.`; Linked mentions becomes 3 |
| Back to a note | its backlinks | its backlinks |

**Real Tauri app** (WebKitGTK):
- **Setup:**
  - Run only inside a private headless sway (`WLR_BACKENDS=headless`, its own socket under `/tmp/grove-s1208-sd-run.*`, `WAYLAND_DISPLAY` set to it, `DISPLAY` unset).
  - Input came from the virtual pointer and keyboard on that socket.
  - The binary is this worktree's Grove, built into `/mnt/build/cargo/grove-s1208-sd` (reflinked from SA's target, `cargo build --offline`, `TAURI_CONFIG` dev URL on port 1421). This worktree's vite ran on 1421, against vault `/tmp/grove-s1208-sd-vault`.
  - Everything was stopped afterwards.
- **Before** (7c9994f's `backlinksView.ts` served):
  - With the right sidebar opened while the canvas was active, both sections were blank: headers only, no rows, no text.
  - After a switch to a note ("No backlinks found.") and back to the canvas, Linked mentions said "No file is open."
- **After:**
  - Linked mentions 2 (Embedder, Plan, links highlighted).
  - A click on the Embedder row opened Embedder at the embed.
  - Unlinked mentions 1 (Prose, "week board").
  - Hovering the row showed Link. Clicking it wrote `The [[Week board.canvas|week board]] is on the wall.` to Prose.md on disk, and the pane moved it to Linked mentions (3), with "No unlinked mentions found." under Unlinked.

## Tests

`scripts/test-s1208-sd.mjs`, added to the end of `npm test`:
- the right sidebar opened, the Backlinks tab clicked;
- a note with no backlinks;
- the canvas opened from the file tree (its folder unfolded by a click);
- linked count, names and lines, and no "No file is open.";
- Unlinked mentions opened by a header click;
- the SD Plan row click, its line, and the pane following SD Plan;
- back to the canvas: hover, then Link (the button is hover-only), the note on disk, and the mention moving to Linked;
- a note again.

**New code:** all 19 checks pass.

**On 7c9994f** (`CHECK_SOFT=1`, only `backlinksView.ts` swapped back), 12 checks fail: everything from "with the canvas active" on that needs a row.

**Also run on the new code, all exit 0:** `tsc --noEmit`, `test-backlinks-burst`, `test-r27l` through `test-r27r` (backlinks pane look and behaviour), `test-s1208-rt`, and vitest `src/shell` + `src/links` (24 files, 173 tests). `test-round18` fails "Reading embedded H1 follows the Reading heading size and padding" identically on 7c9994f's `backlinksView.ts`, so SD did not cause it.

**Full `npm test` list,** run command by command (the chain stops at the first failure), with vitest via `npx vitest run`: 122 of 126 exit 0. Vitest: 2204 tests passed. The four that didn't:
- **`test-canvas-notes`** ("Failed to resolve module specifier \"@codemirror/state\"") and **`test-math`** ("KaTeX fonts are loaded from the app itself"): both fail the same way with 7c9994f's `backlinksView.ts`. This worktree's `node_modules` is a symlink into the OB worktree, and SA saw the same pair.
- **`test-r27a`** "status bar is a right-hand cluster" and **`test-r27g`** "pills are 13px normal text…": the known Chromium 158 failures (RD finding 9b), also failing on main.

## Net line change

Against 7c9994f: +102 / −8 (net +94).
- `backlinksView.ts` +8 / −7.
- `test-s1208-sd.mjs` +93 (new).
- `package.json` (test list): 1 / 1.

## Known gaps

- **Other files opened in their own view** (PDF, image, audio/video, base, drawing) still show "No file is open." in the Backlinks pane. Obsidian lists backlinks for those too, as far as I know. The brief named the canvas, and an unlinked search for an image's or PDF's file name can be noisy, so this round covers the canvas only. Extending it is the same one condition in `pathOf`.
- **The status bar's backlink count** is not shown while a canvas is active. Unchanged here.
- **Unlinked mentions for a canvas** follow the name without its extension (see "What Obsidian does"). No documentation confirmed it.
- **Out of scope:** the canvas's own cards linking to notes ("this canvas links to X"). That is outgoing links, and a separate feature in Obsidian too.
