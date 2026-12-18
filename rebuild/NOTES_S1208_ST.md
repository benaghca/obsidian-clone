# S1208 ST notes: tenth real-app day, plus SS's logged items 8–13

Branch `rebuild/s1208-st`, from main 136c54c4. The findings, ranked and compared with Obsidian, are in `S1208_ST_FINDINGS.md`.

## Changes

| File | Lines | What |
|---|---|---|
| `src/editor/lineBoundary.ts` | +36 −6 | `listStep`: a plain ArrowUp/ArrowDown whose landing is before or inside a list item's marker (bullet, number, checkbox, with its indent and quote prefix) lands just after the marker, keeping CodeMirror's goal column. It applies onto another line, or onto an earlier row of the same wrapped item. It does not apply on the note's first row, where CodeMirror's ArrowUp goes to the start. Everything else is CodeMirror's own move: no repair means the key goes on. Shift+arrows, selections and the embed repairs are unchanged. The `blockAhead` check now comes first; both early exits returned `false` before, so nothing changes there. |
| `src/editor/format.ts` | +16 −6 | `lineMarkup(state, line)`: where a line's text starts after its quote, list and task markers, and where its list marker is. It is taken out of `markdownHome` (Home), which now uses it, so Home's behavior is the same. |
| `src/workspace.ts` | +32 −4 | **SS item 9.** When `closeTabs` removes an emptied pane, its closed tabs remember the pane that took its place and the edge they were on. `undoCloseTab` then reopens such a tab in a new pane on that edge, through `layout.split`, as `split()` does, instead of into the remaining pane. The pane's other closed tabs then come back into that new pane. A tab whose pane is still open returns into it at its place, as before. The note is loaded and the view's chunk prepared first, under the neighbour's open token, which goes back as it was. |
| `src/shell/pane.ts` | +5 | **SS item 8.** A small, separate focus path in `renderView`: a board, base or drawing already drawn in the active pane takes the keyboard when focus is on the page body. That is the state left when the focused pane beside it is closed. Focus anywhere else is left alone, and SQ's title handling is not touched. |
| `scripts/test-s1208-st.mjs` | +210 | The regression test (below). |
| `package.json` | +1 −1 | The test runs after `test-s1208-sr.mjs` in `npm test`. |

App code: +89 −16, net +73 lines. No new packages or crates. Menus are unchanged. Files stay in Obsidian's formats.

## Regression test: `scripts/test-s1208-st.mjs`

Real CDP keys against the mock vault. Every check runs and is reported, then the script fails if any check failed.

| Part | Checks |
|---|---|
| 1. List markers | ArrowUp ×2 onto a bullet, numbered, task and nested item, ArrowDown onto a bullet and a nested item, then typing `V`. ArrowUp from a wrapped item's second row. Unchanged moves: ArrowDown from a line's end equals `moveVertically`, Shift+ArrowUp ×2 equals `moveVertically` twice, and ArrowUp on the note's first line goes to 0. |
| 2. Undo close tab | Split right and split down: Ctrl+W, then Ctrl+Shift+T reopens the tab in its own pane on that side, and typing goes into it. A two-tab split closed at once: two Ctrl+Shift+T bring both back into one pane. A tab whose pane is still open returns to that pane at its place. |
| 3. Focus | A board and a base: split, Ctrl+W, and the active element is inside the remaining pane's view. A board card moved with Shift+ArrowDown, a split closed beside it, then Ctrl+Z undoes the move on disk (y 100 → 0). |

All runs went through `gheavy`, using `/tmp/grove-s1208-st-out/ab.sh` (log in `ab2.txt`):

- **Fixed tree:** 19 of 19 pass.
- **136c54c4's four source files swapped in** (then put back): 13 fail, which is every check of the three fixes: 7 for markers, 3 for undo close tab, 3 for focus. The 6 that pass there are the unchanged-behavior checks (3), the two "typing goes into the reopened note" checks, and "a closed tab whose pane is still open comes back into it".

The first gated run of the test had one wrong expectation of my own. It expected Shift+ArrowUp ×2 to stop at the line start, but CodeMirror's own extend stops after `-`. The check now compares with `moveVertically` instead.

## Real-app checks

All in the private headless sway, with real keys, pointer moves, clicks, right-clicks and drags. The app was a debug build of this branch, loading the worktree through Vite on :1480. Screenshots are in `/tmp/grove-s1208-st-shots`.

| Fix | Before (136c54c4 code, same session) | After |
|---|---|---|
| List markers | `-V short item`, `V1. numbered item`, `V- [ ] a task item`, `-W A long list item…` | `- Vshort item`, `1. Vnumbered item`, `- [ ] Va task item`, `  - Vnested item`, and `- VA long…` from a wrapped item's second row (d20 and the checks after it) |
| SS item 9 | Both boards end up as tabs of one pane (d07) | A note split down: Ctrl+O replaced its tab, then Ctrl+W, then Ctrl+Shift+T. The note came back in its own pane below (d29, d31), typing `ZZ` went into it, and Ctrl+Z restored the file to pristine. |
| SS item 8 | Ctrl+A selected the page (d06, d21) | A card moved 2× with Shift+ArrowDown, then a split, Ctrl+W and Ctrl+Z: the board undid one move (d27, d28). A second Ctrl+Z restored the board file byte for byte (`cmp` against the pristine copy). |

Where Obsidian differs, it was compared offline in the same sway (o2–o16): search by keyboard, a board after a split closes, undo close tab, a base's "current file" commands, arrows onto list items, clicks and Left at markers, a hand-typed table, a template in a table cell, and a base row's right-click.

Vault diff at the end of the day, against `/tmp/grove-s1208-st-pristine`: 24 entries, all intended.

- New notes: today's daily note, `Arrow check` and `Table day`.
- `Habit loops.md` renamed to `Habit loops v2.md`, with its content unchanged, and 18 notes' links updated by the rename. Only the links changed.
- `Garden shed.md`: `status: todo` → `doing` (the base cell edit).
- `Projects.base`: `columnSize: file.name: 217` (the column drag).

## Left with steps (see the findings)

- **Finding 4 (SS's `editor/tables.ts`):** a template inserted with the caret in a table cell puts its body in the cell and breaks the table. Obsidian keeps the table.
- **Finding 5:** a base row's file link has no context menu.
- **Finding 6:** a board has no Ctrl+A select-all.
- **Finding 7:** search counts differ from Obsidian's, most likely because Obsidian counts file-name matches.
- **SS items:**
  - 11: SS's area.
  - 12: overlaps SS's open change to `appCommands.ts`.
  - 13: SS-only state.
  - 14: SN's area.
  - 10: does not reproduce on main.

## Known gaps

- **Editor hover previews (Ctrl+hover) were not checked in the real app.** `vinput.py` cannot hold a modifier on its own, as in SR. Reading-view hover and paging were checked.
- **Pane size on reopen:** a reopened split takes half of its neighbour's space, as a new split does, not the size it had before it closed. Obsidian's exact size was not measured.
- **One tsc run skipped gheavy.** The first `tsc --noEmit` after the code change was run directly, not through gheavy; it was short and passed. Every later tsc, test and suite run went through gheavy.

## Full suite

`npm test`'s commands were run one at a time through gheavy, going on past failures (`/tmp/grove-s1208-st-out/suite.mjs`; log in `suite1.txt`, failure logs in `suite-logs/`): 140 commands, 134 passed, 6 failed.

- **Known failures on main:** test-r27a, test-r27g, test-canvas-notes, test-math.
- **test-bases-card-links:** the known intermittent race. It passed when rerun alone through gheavy.
- **test-math-typing:** failed at "the first command, \frac, is picked". That check reads the completion list's selected item right after the list appears, a timing check. The step uses no arrow keys and no list markers, so this round's change is not in its path. It passed when rerun alone through gheavy (`rerun-math-typing.txt`).

Includes `test-s1208-st.mjs` (19 of 19), `vitest run` and `tsc --noEmit` (through gheavy, in `ab.sh`). The tracked screenshots and fixtures the suite rewrote were restored with `git checkout -- rebuild/round*-shots`.

## Cleanup

Stopped: Grove, Obsidian (its own process group), and the private sway, Vite and vinput (`session.sh down`). Only programs started for this round were stopped. Scratch stays in `/tmp/grove-s1208-st-*`.

## Review r1 fixes

From `FIX_ST_r1.md` (Codex review of 7e00b77b: two should-fix items and one nit). All three are fixed, each with a regression that fails on 7e00b77b.

### Should-fix 1: successive closes lose the first pane's restore target

**Cause.** A closed tab remembered the group that took its pane's place (`beside.group`). With columns A | B | C, closing C records B. Closing B then removes B too, so C's target was dead. The first undo brought B back as a new group B′, and the second undo fell back to the active group: C opened as a tab in B′, not as a third column.

**Fix (`src/workspace.ts`).** `replaced` (line 84) is a `WeakMap` from each removed pane to its successor:
- When a pane is removed on close, it maps to the group that took its place (line 381).
- When undo reopens a pane, the old pane maps to the reopened one (line 474).
- Undo follows that chain from `beside.group` to a live group (lines 436–439).
- Pending closed entries whose own pane was the one reopened are pointed at it (line 473).

So C's target B resolves to B′, and C comes back to its right.

**Regression.** `test-s1208-st.mjs`: "close C, close B, then Ctrl+Shift+T twice gives back three columns A, B, C in order". It uses real Ctrl+W and Ctrl+Shift+T and checks the three pane rectangles. On 7e00b77b, B and C end up as tabs of one pane (`Col C.md+Col B.md`).

### Should-fix 2: reopening beside a nested split changes the layout

**Cause.** With A | (B / C), closing A recorded only the nearest group, B. Undo split B to the left, which gave (A | B) / C: A took half of B's row, not the whole left column.

**Fix.**
- **`src/workspace.ts`.** A closed entry now also keeps the neighbouring node (`beside.node`, a group or a whole split) and the edge (line 47, set at line 382).
  - On undo, if that neighbour is still in the tree and is a split across the edge (B over C, closing to its left), the tab comes back beside the whole split (lines 465–471).
  - Otherwise it comes back beside the nearest group, as before.
- **`src/layout.ts`.** `Layout.split` now takes any node, not only a group (lines 123–147).
  - Splitting the root split keeps the root's identity: its children move into a new inner split. The view (`shell/pane.ts`) draws the root by the root split's id. Without this, the old root was re-parented under a new root, and `arrange` tried to insert the root element into itself (`HierarchyRequestError`, caught by the harness's no-exceptions check on the first try).
  - A same-direction root split takes the new group at that end.
  - `shell/pane.ts` is unchanged.

**Regressions.**
- `test-s1208-st.mjs`: "closing A beside a split of B over C and undoing puts A back as the whole left column, also after a layout save and restore". It checks A [0,0,50,100], B [50,0,50,50] and C [50,50,50,50] (percent) after the split, after the undo, and after `saveLayout`/`restoreLayout` round-tripped through JSON.
- `src/layout.test.ts`: "splits a whole root split beside a new group, keeping the root's identity". It fails on 7e00b77b's `layout.ts`: the root is replaced.

### Nit: mixed carets above an embed and above a bullet

**Cause.** In `lineBoundary.ts`, once any caret faced a drawn embed, ArrowDown routed every range through the embed branch. A second caret at column zero above a bullet skipped the list-marker repair and landed before `- `.

**Fix (`src/editor/lineBoundary.ts`).** The marker check is now `afterMarker` (line 164). `listStep` uses it (line 182), and the embed branch applies it per caret that the embed rule doesn't move (line 213). When no caret takes the embed step, the whole move falls back to `listStep` (lines 200, 217).

**Regression.** `test-s1208-st.mjs`: "with a caret above a drawn embed and another above a bullet, ArrowDown stops the first on the embed's line and lands the second after the bullet". On 7e00b77b the item reads `-V item one`.

### Test runs (all through gheavy, one at a time)

- **`ab.sh` (tsc plus `test-s1208-st.mjs`):**
  - Fixed tree: tsc exit 0, and all 22 checks pass with no browser exceptions (`/tmp/grove-s1208-st-out/ab4.txt`).
  - Each check's source files swapped to 7e00b77b: exactly the 3 new checks fail.
  - Swapped to main 136c54c4: 16 of the 22 fail (`ab3.txt`; the test file has not changed since that run).
- **`vitest run`:** 150 files, 2301 tests passed. `layout.test.ts` against 7e00b77b's `layout.ts`: the new test fails, and the other 11 pass (`sub.txt`).
- **Related browser tests,** all exit 0: test-tabs, test-close-freeze, test-friction, test-embed-typing, test-s1208-sr, test-s1208-sp, test-s1208-si, test-reading, test-nested-hover.
- **Full suite:** not rerun for r1. The change is limited to undo-close, `Layout.split` on a whole root split, and the list-marker step. The tests that drive those paths were run above.
- **Tracked files:** no tracked screenshots or fixtures were rewritten. `git status` showed only the five intended files.

### Real-app checks (private headless sway, real clicks and keys)

Vault `/tmp/grove-s1208-st-vault`, with notes Col A/B/C and Mixed added. Shots are in `/tmp/grove-s1208-st-shots/r1-*.png`.
- **Three columns.** Built with tab menu → Split right twice, Ctrl+O to open each note. Clicked into C, Ctrl+W; clicked into B, Ctrl+W. A was left alone, then Ctrl+Shift+T twice gave back A | B | C in order, at equal widths (`r1-abc`, `r1-closed`, `r1-undone`).
- **Nested.** From A | B, Split down on B and opened C, giving A | (B / C) (`r1-nested`). Clicked into A, Ctrl+W: B / C fill the width (`r1-nested-closed`). Ctrl+Shift+T gave back A as the whole left column with B over C (`r1-nested-undone`). Typing `Z` went into A's note. Restarting the app restored the same layout from the saved workspace (`r1-nested-relaunch`).
- **Mixed carets:** not checked in the real app. `vinput.py` cannot hold Ctrl through a click to add the second caret, as noted for hover. It is covered by the browser test with real CDP key events.

### Gaps

- **Merged neighbour.** If the neighbouring split has since been merged into another split by a later close, undo puts the tab beside the nearest live group, as before r1, not beside a rebuilt subtree.
- **Pane size.** A reopened pane still takes half of the space it splits, as in the round (see Known gaps).
- **Leftover Vite and input-driver restart.**
  - The round's Cleanup line above was not fully true: the round's Vite on port 1480 had stayed running since Dec 13.
  - This r1 check reused it (it serves this worktree's live sources). It was then stopped, by its pid, after confirming it was this worktree's.
  - The private session was also restarted once in r1: a mistyped input line (`sleep` without its argument) crashed `vinput.py` before any input reached the app.
  - Grove, sway, vinput and Vite are all stopped now.

## Review r2 fixes

From `FIX_ST_r2.md` (Codex review of e0493843: one should-fix item and one nit). Both are fixed.

### Should-fix: undo could reopen a pane outside the visible layout

**Cause.** The layout was D | (A over (B | C)). Closing A removed its column split, and B | C merged into the outer row, leaving D | B | C.
- The discarded B | C split kept its `parent` pointer, so walking up from it still reached the root.
- r1's whole-split check accepted it, and `Layout.split` replaced it inside a parent that no longer held it (`children[-1]`).
- A became the active group but was in no part of the tree that is drawn or saved. It showed nowhere, typing missed it, and `saveLayout` wrote active index −1.

**Fix (`src/workspace.ts`, undo close).** Before using the saved neighbouring split, undo checks every link up to the root: each node must still be in its parent's `children`. A split that a later close merged away fails this check, and the tab comes back beside the nearest live group, as the r1 notes intended.

For this layout, A comes back above B in B's column: D | (A over B) | C. `layout.ts` is unchanged in r2.

**Regressions (`test-s1208-st.mjs`).** These build D | (A over B | C), close A, and undo with real Ctrl+Shift+T:
- "brings A back once, in the layout and active, above B": A appears exactly once among the tabs; there are four tabs; the active group is in the tree; and the rectangles are D [0,0,50,100], A [50,0,25,50], B [50,50,25,50], C [75,0,25,100].
- "typing after that undo goes into A": a real `Q` keystroke lands in A's note and in no other.
- "a layout save and restore keeps all four panes": `saveLayout`/`restoreLayout` round-tripped through JSON.

On e0493843 all three fail: tabs D, B and C only, active group not in the tree, the typed `Q` not in A's note, and three panes after restore.

### Nit: the three-column check accepted stacked panes

The check now also requires that, sorted by x, the panes have strictly increasing x, y = 0 and full height. Each pane's rectangle after the two undos must also equal its rectangle before the closes. Three stacked rows would fail on full height and on increasing x.

### Test runs (all through gheavy, one at a time)

- **Fixed tree** (`/tmp/grove-s1208-st-out/r2.txt`, `r2-st.txt`):
  - tsc: exit 0.
  - `vitest run`: 2301 passed.
  - `test-s1208-st.mjs`: 25 of 25 pass.
  - test-tabs, test-close-freeze, test-friction, test-s1208-sr: all exit 0.
- **e0493843's sources swapped in** (`ab5.txt`): the three new four-pane checks fail, and the rest pass.
- **First fixed-tree run failed on my own expectation.** In `ab5.txt` I had expected equal thirds. The merge keeps the panes' shares (D half, B and C a quarter each), so A correctly came back at [50,0,25,50]. I corrected the expected rectangles and reran.
- **Full suite:** not rerun for r2. The change is one guard in undo close, and the tests on that path were run.
- **Tracked files:** no tracked screenshots or fixtures were rewritten.

### Real-app check (private headless sway, real clicks and keys)

1. Built D | (A over B | C) with Ctrl+O into each pane and the tab menu's Split right on B (`r2-four`).
2. Clicked into A, Ctrl+W: D | B | C (`r2-closed`).
3. Ctrl+Shift+T brought A back above B in B's column. Typing `Q` went into A's note (on disk: `Col A.md` only) (`r2-undone`).
4. Restarting the app restored all four panes from the saved workspace (`r2-relaunch`).

Shots are in `/tmp/grove-s1208-st-shots/r2-*.png`.

### Session tooling note

`scripts/rw-day/session.sh up` starts Vite with `(cd "$APP" && setsid node … & echo $! > vite.pid)`. The `&` backgrounds the whole `cd && setsid` list, so `vite.pid` holds a bash subshell, not Vite:
- `down` kills the subshell and Vite keeps running. This is how the round's Vite outlived Dec 13 (see r1).
- The subshell keeps the caller's stdout open, so `session.sh up | tail` never returns. That hung my first r2 start before the app launched; I stopped that task and started the app separately.

Both times I stopped the leftover Vite by its pid, after checking it was this worktree's and started by this round. The script is shared rw-day tooling and is left unchanged here. A fix would be `(cd "$APP" || exit; setsid node … & echo $! > …)`.

At the end, Grove, sway, vinput and Vite are all stopped.

## Review r3 fixes

From `FIX_ST_r3.md` (Codex review of f223021f: one should-fix item). It is fixed.

### Should-fix: two undos around an intact middle column reopened the last pane at half height

**Cause.** The layout was A | (B over C) | D.
1. Closing D saved the B-over-C split as its neighbour (left of D).
2. Closing A removed the outer row, so that same B-over-C split became the root.
3. Undoing A reopened it beside the whole root split. To keep the root object, which the view draws the root by, `Layout.split` turned the root into a vertical split and moved B and C into a new inner split.
4. D's saved neighbour was still the root object, now vertical. The whole-split check rejected it for the right edge, and D was split off C alone: A | (B over (C | D)). The saved layout kept that.

**Fix (`src/workspace.ts`, undo close).** When the undo wraps the root this way, other closed tabs whose saved neighbour was the root are pointed at the new inner split, which now holds that column. `wrapped` is a whole split without a parent; that is the only path where `Layout.split` moves a split's contents into a new object.

D then finds B-over-C intact and comes back to its right, full height: A | (B over C) | D. The r1 and r2 paths are unchanged: the successor map, the parent-membership walk and the nearest-group fallback.

**Regressions (`test-s1208-st.mjs`).** These build A | B | D and split B down to C. They close D, then A, each by a real mouse click into the pane and a real Ctrl+W, then press Ctrl+Shift+T twice:
- "A | (B over C) | D: close D, close A, Ctrl+Shift+T twice gives back A | (B over C) | D with D full height": the rectangles before the closes and after the two undos must both be A [0,0,33,100], B [33,0,33,50], C [33,50,33,50], D [67,0,33,100]. After the closes only B and C remain.
- "and a layout save and restore keeps it": the same rectangles after `saveLayout`/`restoreLayout` round-tripped through JSON.

On f223021f both fail, with exactly the reported layout: D at [75,50,25,50] under C's half, and B and C at different widths. The same layout survives the restore.

### Test runs (all through gheavy, one at a time)

- **`ab.sh` on the fixed tree** (`/tmp/grove-s1208-st-out/ab6.txt`): tsc exit 0, and `test-s1208-st.mjs` passes 27 of 27, which includes the r1 and r2 checks.
- **f223021f's sources swapped in:** the 2 new checks fail, and the other 25 pass.
- **Related tests** (`r3.txt`): `vitest run` 2301 passed; test-tabs, test-close-freeze, test-friction and test-s1208-sr all exit 0.
- **Full suite:** not rerun for r3. The change is one remap in undo close.
- **Tracked files:** no tracked screenshots or fixtures were rewritten.

### Real-app check (private headless sway, real clicks and keys)

1. Turned the r2 workspace into A | (B over C) | D by clicking into each pane and opening notes with Ctrl+O (`r3-start`).
2. Clicked into D, Ctrl+W; clicked into A, Ctrl+W: B over C fill the window (`r3-closed`).
3. Ctrl+Shift+T twice gave back A | (B over C) | D with D full height on the right (`r3-undone`). Typing `R` then went into D's note, and only that file changed on disk.
4. Restarting the app restored the same layout from the saved workspace (`r3-relaunch`).

Shots are in `/tmp/grove-s1208-st-shots/r3-*.png`.

### Cleanup

Grove, sway and vinput were stopped by `session.sh down`. The Vite it leaves behind (see the r2 session tooling note) was stopped by its pid, after checking that it was this worktree's and started by this round.
