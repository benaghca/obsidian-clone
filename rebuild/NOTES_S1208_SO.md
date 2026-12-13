# S1208 SO: quote Enter, canvas zoom-to-fit in a split, Backlinks for a canvas

Branch `rebuild/s1208-so` from local main 5c7b8a8d.

**Result:** on 5c7b8a8d, all three of SB's findings (3, 7, 8) were already fixed, each with a regression test in `npm test`. I reproduced each with real keys, hover and clicks in the real app and saw the fixed behavior. So this round changes no app code.

**One real gap found:**
- `test-s1208-sl.mjs` (31 checks) was missing from `npm test` on main.
- The SL merge (5bba7bf8 / 5c7b8a8d) kept main's test list, whose message says the list "already includes test-s1208-sl". It did not.
- This round adds it back.

## Real-app setup

- **App:**
  - The debug Tauri binary from SJ, copied to `/mnt/build/cargo/grove-s1208-so/grove-app`. `src-tauri` has no changes between 2855d318 and 5c7b8a8d.
  - The front end is this worktree's Vite on port 1427, with SH's probe plugin added from a scratch config, for reading state.
- **Display:**
  - A private headless sway (`WLR_BACKENDS=headless`, its own `XDG_RUNTIME_DIR` under `/tmp/grove-s1208-so-run.*`), 1280×800.
  - `wtype` for keys, and a virtual pointer (`scripts/real-app-pointer.c`) for moves, presses and hovers.
  - `grim` for screenshots.
  - Every command ran with `WAYLAND_DISPLAY` set to that socket and `DISPLAY` unset.
  - Sway, the app, Vite and Obsidian were all stopped afterwards.
- **Vault:**
  - `/tmp/grove-s1208-so-vault`, made by SB's `sb-day-vault.mjs`: 298 files, including `Notes/Week board.canvas`.
  - Plus `Notes/SO Plans.md` (`[[Week board.canvas]]`) and `Notes/SO Mention.md` (the plain text "Week board").
- Screenshots are in `/tmp/grove-s1208-so-shots/`.

## 1. Enter on an empty quote line (SB finding 3)

**Already fixed** by SE (a3e24647, merged 4c39488d): `leaveQuote` in `src/editor/config.ts`, ahead of `continueMarkup`.
- **Tests:** `scripts/test-s1208-se.mjs` (114 checks) and `src/editor/config.test.ts`.

**Grove, real keys** (Ctrl+N, title "SO Quote", Enter; 40ms per key; the probe reads the editor and `cat -A` reads the file):

| Step | Document |
|---|---|
| `> [!note] Call`, Enter, `Bring the plan.`, Enter | `> [!note] Call` / `> Bring the plan.` / `> ` (caret) |
| Enter (on the empty `> ` line) | `> [!note] Call` / `> Bring the plan.` / *(blank)* / caret on an empty line |
| `Next line.` | `…plan.` / *(blank)* / `Next line.`: drawn below the callout, not in it |

- The file on disk matches.
- Two Ctrl+Z, with less than 500ms between the Enters, give back `> [!note] Call` / `> Bring the plan.`. That is CodeMirror's usual grouping of quick edits.

**Obsidian, for comparison.** The brief asked what Obsidian actually leaves; SE could only use 2021–2022 changelogs and forum posts.
- **Setup:**
  - I ran the installed Obsidian 1.15.1 (`electron43 /usr/lib/obsidian/app.asar`) once.
  - It ran inside the same private headless sway, with no network (`unshare -rn`, its own network namespace).
  - Its home and config were throwaway: `/tmp/grove-s1208-so-obshome`. Its vault was `/tmp/grove-s1208-so-obsvault`, holding one empty `Q.md`.
  - No other Obsidian config or vault was opened.
  - No Obsidian code or assets were read or copied; I only typed into it and read the saved file.
- **Steps:** the same keys, with real clicks on Q.md and in the editor.
- **Result:**

| | Obsidian 1.15.1 file | Grove file |
|---|---|---|
| Callout, then Enter on an empty `> ` | `> [!note] Call$` `> Bring the pla…$` `$` `Next line.` | `> [!note] Call$` `> Bring the plan.$` `$` `Next line.` |
| `> > inner`, Enter, Enter, `outer`, Enter, Enter, `after` | `> > inner$` `> $` `> outer$` `$` `after` | `> > inner$` `>$` `> outer$` `$` `after` |

- **Same result:**
  - One Enter ends the quote.
  - The emptied line stays as a blank separator, and the caret moves to the next line, so the typed line is its own paragraph.
  - In a nested quote, one Enter steps out one level.
- **One whitespace difference:** for the nested separator, Obsidian writes `> ` (with a trailing space) and Grove writes `>`. Both render the same. I kept Grove's form: it is SE's deliberate choice and CodeMirror's own, and it leaves no trailing space in the file.
- In Obsidian, `wtype` dropped the last two letters of "plan." (`> Bring the pla`). The line still had text, so the test holds. This was a typing artifact, not part of the behavior.

## 2. Canvas zoom-to-fit under the controls (SB finding 7)

**Already fixed** by SG (merged c4f2f6d4): `fit()` in `src/canvas/navigation.ts` fits the board into the room left of the controls column when a card or group label would go under it.
- **Test:** `scripts/test-s1208-sg.mjs` (91 checks).

**Real app:**
- **Full-width pane, both sidebars open** (pane ≈ 636px):
  - A real hover on the fit button shows the tooltip "Zoom to fit (Shift + 1)".
  - A real click fits the board. The image card's right edge is at x≈904, and the controls column starts at ≈938. (`so-item2-single-fit.png`)
- **SB's steps** (palette → "Split right", canvas in the right half, ≈318px):
  - The new pane opens fitted, with the image card ending at ≈918, clear of the column at ≈938. (`so-item2-split-open.png`)
  - A real click on Zoom to fit in the left half clears its controls too. (`so-item2-split-left-fit.png`)
- **Seen, not changed:**
  - When a pane is resized (the right sidebar opening, or the left pane shrinking at "Split right"), it keeps its centre and zoom. So a card can end up under that pane's controls until you zoom to fit. (`so-item3-canvas-backlinks.png`, `so-item2-split-open.png`, left pane)
  - That is a resize, not a fit. I did not compare it with Obsidian, and it is not part of SB's finding.
  - SG's notes keep the fit instant (no glide); I left the canvas zoom glide alone.

## 3. Backlinks while a canvas is active (SB finding 8)

**Already fixed** by SD (merged dbcbdbfb; review r1 7731a266). SL's `FILE_VIEWS` in `backlinksView.ts` also covers canvas.
- **Test:** `scripts/test-s1208-sd.mjs` (29 checks).

**Real app:**
- **Steps:** Ctrl+O, "Week board", Enter (the active tab is canvas `Notes/Week board.canvas`), then palette → "Backlinks: Show backlinks".
- **Result:**
  - The pane shows "Linked mentions 1", with **SO Plans** and its line "The board: [[Week board.canvas]]". (`so-item3-canvas-backlinks.png`)
  - A real click on "Unlinked mentions" shows **SO Mention**, "Mentions Week board without a link.", with a Link button.

## Change

- `rebuild/app/package.json`: `node scripts/test-s1208-sl.mjs` added after `test-s1208-sj` (+1 test command).
- This notes file.
- **Net:** package.json ±1 line.
- No app code changed.
- **No new regression test for items 1–3:**
  - There is no bug left on 5c7b8a8d for one to fail on.
  - The fixing rounds' tests already fail on the code before their fixes; their notes give the old-code results.
  - All of those tests pass here.

## Tests

All run through `gheavy`, one at a time:
- **Existing tests:**
  - `test-s1208-se` 114/114, `test-s1208-sg` 91/91, `test-s1208-sd` 29/29, `test-s1208-sl` 31/31;
  - `vitest src/editor/config.test.ts` 15/15.
- **Full run:** see "Full run" below.

## Full run

Every `test` and `posttest` command, plus tsc, run one at a time through the gate on this tree: **132/136 exit 0**.
- tsc: 0.
- vitest: 144 files / 2228 tests.
- `test-s1208-sl` now runs in the suite: exit 0.
- The 4 failures are only test-r27a, test-r27g, test-canvas-notes and test-math, the ones known on main.
- Tracked screenshots the run rewrote were restored.

## Left, with steps

- **Nested quote separator** (`>` vs Obsidian's `> `): a whitespace difference only, as above.
- **Canvas after a pane resize:** a card can end up under the controls until you zoom to fit. Steps: open `Notes/Week board.canvas` with the right sidebar closed, then open it. If wanted, compare with Obsidian before changing it. The canvas view is SK's open round (`canvas/view.ts`).
- **Other `scripts/test-*.mjs` not in `npm test`:**
  - test-bases-b0, test-bases-groups, test-canvas-polish, test-round18, test-round19, test-s1208-sh-real.
  - These look deliberate (old rounds, and a real-app-only script), so I left them.
- **Once, not reproduced:** in the first Ctrl+N of the session, a body line typed straight after Enter in the inline title went into the file name ("Bring the plan.> [!note] Call.md"). I retried at 120, 80 and 40ms per key, and Enter then moved focus to the body every time, so I left it.
  - Separately, the rename accepts `>`, `[` and `]` in a file name. Obsidian refuses `>` and warns on `[ ]`, since they break links. That is `fileOps.ts` (`renameError`), in SK's open round, so I only logged it.
- **Not built:** S2 waits on the owner. Nothing in SK, SI, RY, SF or SN files was changed.
