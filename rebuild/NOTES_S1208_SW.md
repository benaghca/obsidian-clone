# S1208 SW notes

The round brief is `rebuild/S1208_SW_TASK.md`. The findings, ranked, with steps and Obsidian comparisons, are in `rebuild/S1208_SW_FINDINGS.md`. The base is e81c8592, local main with SQ merged.

## Setup

- **App:** a real Tauri debug build of e81c8592.
  - Built with `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sq --offline`, through gheavy.
  - Its devUrl points at a Vite server on port 1448, serving this worktree, so front-end fixes could be re-checked in the same build without rebuilding.
  - The app's HOME was /tmp/grove-s1208-sw-home.
- **Display:** a private headless sway (`WLR_BACKENDS=headless`, 1600x1000).
  - The app, wtype and grim ran only with `WAYLAND_DISPLAY` set explicitly to its socket, `GDK_BACKEND=wayland`, and `DISPLAY` unset.
  - Input was real: keys, pointer moves, clicks, right-clicks, drags and wheel.
- **Grove vault:** /tmp/grove-s1208-sw-vault, from `node scripts/sb-day-vault.mjs … 2026-12-18` (298 files). /tmp/grove-s1208-sw-pristine is a copy for the end-of-day diff.
- **Obsidian:** run offline with `unshare -U -n`, its HOME and config under /tmp/grove-s1208-sw-obs, against a copy of the vault in /tmp/grove-s1208-sw-obsvault.
  - The real ~/.config/obsidian was not touched (its mtime is unchanged).
- **Screenshots:** Grove d01–d42 and Obsidian o01–o17, in /tmp/grove-s1208-sw-shots (scratch, not committed).

## Fixes

| # | What | Where | Lines |
|---|------|-------|-------|
| 1 | Ctrl+B / Ctrl+I (and the other wrap keys) at the end of a span they opened step past its closing marker instead of inserting another pair | `editor/format.ts` (`toggleWrap`) | +14 |
| 2 | A base in a narrow pane: icon-only actions, a shortening view name and count, a 64px search box, tooltips on icon-only actions | `styles/bases.css` (container query), `shell/dom.ts` (tooltip target) | +18 −2 |
| 3 | SR item 8: a caret on an embed's `!` shows the embed's whole source | `editor/livePreview.ts` (`decorateWikiLink`) | +4 −2 |
| 4 | SU finding 6: a table ends at a line with no pipe, or with a leading pipe unlike the table's | `editor/syntax.ts` (`TableEnd` endLeaf) | +30 −1 |
| 5 | A bracketed word with no definition (`[draft]`, a callout's `[!note]` being edited) is text, not a link | `editor/livePreview.ts` (`decorateLink`) | +8 |

Net source change: +74 −5 lines in 5 files. Tests add +73 lines in 3 vitest files, plus `scripts/test-s1208-sw.mjs` and one `package.json` entry.

Fix 4 is a narrow parser extension, not a broad parser change:
- It only decides where a table leaf ends.
- It leaves SU's table editing (`editor/tables.ts`) and the canvas parser alone.
- Its reasoning is in the findings, item 4.

## Regression tests

Each new test was run against e81c8592's versions of the changed source files: it fails there, and passes on this branch.

- **`src/editor/format.test.ts`:** "the same format key at the end of a span it opened steps past its closing marker". Fails on e81c8592.
- **`src/editor/livePreview.test.ts`:**
  - "a caret on an embed's ! shows the embed's whole source…". Fails on e81c8592.
  - "a bracketed word with no definition is text…". Fails on e81c8592 (`-t "bracketed word"`: 1 failed).
- **`src/editor/syntax.test.ts`:** "a table ends where Obsidian ends it…". Fails on e81c8592.
- **`scripts/test-s1208-sw.mjs`** (added to `npm test` after test-s1208-sq), in headless Chromium with real key, mouse and drag events. Its five parts are Ctrl+B/Ctrl+I, the embed caret, the bracketed words, the table in both views, and the narrow base toolbar: the divider dragged to 250px, hover, clicks and search.
  - With e81c8592's sources and `CHECK_SOFT=1`, 8 checks fail: Ctrl+B, the embed, the table in both views, and four narrow-toolbar checks. The bracket part was added later and is covered by its vitest test failing on e81c8592.

## Real-app re-checks

Each fix was re-checked in the same running app with real input, after Vite reloaded the fixed files.

1. **Ctrl+B and Ctrl+I.** Typed Ctrl+B urgent Ctrl+B ` items`, then Enter, then Ctrl+I soft Ctrl+I ` word`. The file on disk reads `**urgent** items` / `*soft* word`.
2. **Narrow base toolbar.** Projects.base in a 256px pane: all nine controls fit (d24–d26, d31).
   - Hovering the Properties icon shows "Properties" (d29). A click opens its menu at once (d27).
   - Search, then typing "Garden", gives one row, with New still in the pane (d31).
   - That check ran with the search box at 72px. It was narrowed to 64px after the app was stopped, so only the headless test covers the final width.
3. **Embed caret.** Typed `![[Sourdough]]` and `after`, then ArrowUp and Home. With the caret at column 0, the line shows `![[Sourdough]]` with the embed drawn below (d34).
4. **Table.** `Inbox/Table under.md`, typed on the day as a table followed by `3 after` on the very next line, now shows a 2-row table, then paragraphs, in Live Preview (d37) and Reading view (d38).
5. **Bracketed words.**
   - Typed `[draft] text and [x] here`. Before the fix (d32, d33) it showed teal link text. After, it is plain text.
   - A callout title being edited shows plain `[!note]` (d39).

The inline title in the real app was also re-checked:
- Escape restores the old name.
- Clicking into the note commits the new name.
- F2, Ctrl+A, a name and Enter renames, and the name went back to the original afterwards.

## Results

- **Typecheck and unit tests:** `npx tsc --noEmit` is clean. `vitest run` passes 2314 of 2314, after the test-helper fix in the next point.
- **Bracket test helper fix:** in the first full-suite run, the new bracket test failed on this branch. A definition line's own URL is styled `cm-link` too. The test now counts the first line only; the fix itself was unchanged.
- **Full `npm test` + posttest** (144 commands), one run through gheavy:
  - Every command passed except the known failures test-r27a, test-r27g, test-canvas-notes and test-math.
  - vitest and test-s1208-sw also failed in that run. Both were fixed and rerun alone (see the next point).
  - Screenshots the suite rewrote under `rebuild/round*-shots` were restored before committing.
- **test-s1208-sw.mjs search check, first runs:** at 250px, the search check failed for two reasons, both fixed:
  - The 72px search box left New within 4px of the pane's edge. The compact box is now 64px.
  - The fixture's second note had the status "done", which contains the search text "one". It is now "doing".
  - The rerun alone, through gheavy, passes: tsc is clean, `vitest run` passes 2314 of 2314, and test-s1208-sw.mjs passes 15 of 15.
- **End-of-day vault diff** against the pristine copy: no existing note changed and none is missing. The only differences are four notes created during the day:
  - Inbox/Day plan, Kestrel notes, Table under;
  - Daily/Drop draft.
  - Day plan still holds the `****` typed by the Ctrl+B bug before the fix. Drop draft's body starts with " More." typed after F2 and Enter, because Enter moves the caret to the start of the body, as in Obsidian.

## Left open, with steps

Details are in the findings.

- **Finding 6:** dragging an explorer row while that note's title is being edited drops the drag (the rename commits, and nothing moves). Obsidian moves the wrong note in the same case, so Grove's behaviour is the safer one and was left as is.
- **Other rounds' items, logged only:**
  - SR item 13 (ArrowDown into a drawn table) belongs to SU.
  - SR item 7 / SS item 14 (`|` or `#` while the `[[` menu is open) belongs to SN.
- **A callout's `[!note]` being edited** is now plain text. Obsidian shows it slightly dimmer, a small difference left as is.

## Cleanup

- The sway session, vinput, Vite on port 1448 and the app were stopped at the end, and port 1448 is closed.
- Obsidian was stopped after its comparisons.
- Scratch stays under /tmp/grove-s1208-sw-* only.

## Review r1 fixes

The review (REVIEW_SW_r1) found no blocker, four should-fix items and one nit. Each is fixed below. Findings items 1, 2, 4 and 5 are updated to match, and item 8 is new.

### 1. Emptying a cell no longer splits a live table (`editor/syntax.ts`)

- **Problem:** `TableEnd` ended a table on a line whose leading pipe differed from the header's, in both directions. In `a | b` / `--- | ---` / `1 | 2` / `3 | 4`, emptying cell `1` makes the table editor write ` | 2`, whose trimmed line starts with a pipe. The table ended there, and `3 | 4` fell out as a paragraph once the widget was redrawn.
- **Fix:** the rule now works one way only. A line without a leading pipe ends a table whose first line has one, and a line with no pipe ends any table (SU finding 6, kept). The other direction is dropped.
- **Why the kept direction is safe:** the table editor's formatting writes `| … |` rows, and its re-pad only ever adds outer pipes, so no edit inside a `| x | y |` table can produce a row without its leading pipe.
- **Cost:** `| 5 | 6 |` under an `a | b` table now stays a row, as GFM reads it. Obsidian ends the table there; the findings say so.
- **Tests:**
  - `syntax.test.ts`: ` | 2` and `| 2` rows under a pipeless header stay in the table, followed by `3 | 4`; an emptied cell in a `| a | b |` table; the nit's cases (a lone `` `c|d` `` line is a row under `a | b` and a paragraph under `| a | b |`); a table inside a list item, next to the quote case.
  - `test-s1208-sw.mjs` part 4b, all real input in the browser: click cell `1`, End, Backspace, type 9, Backspace, then click the `after` line below the table so the widget is redrawn from the parse, then Ctrl+Z until the note is back. At every step the table has both body rows, and `3 | 4` is the last.
- **Old code, checked:** with 78cf46c8's `syntax.ts` the click below the table leaves rows `a|b`, `2|` only, so `3 | 4` has dropped out and the first undo step fails too.
- **Harness note:** my first version of 4b passed on the old code, because the widget is not redrawn while a cell has focus. The leave-the-cell click is what exposes the split.
- **Logged, not fixed (findings item 8, SU):** the row ` | 2` the table editor writes is read by `splitRow` in `editor/tables.ts` as one cell, as GFM reads it. After leaving the cell, `2` is drawn under `a`. That is the table editor's write, in SU's file, so 4b checks rows and not columns.

### 2. Ctrl+I steps only over a closer the parser matched (`editor/format.ts`)

- **Problem:** counting markers on the line took a list bullet `* `, a star in code, an escaped `\*`, a lone `*` and nested emphasis for openers.
- **Fix:** `closesAt` asks the syntax tree (parsing up to the marker if needed). The caret steps out only when it sits on the last child mark of a node that began before the caret and ends right after the marker.
- **Tests:** `format.test.ts` now runs these cases with the note's Markdown parser:
  - `* task ` Ctrl+I soft Ctrl+I;
  - `* task |*later*` keeps the opener;
  - stars in code, escaped, and alone (`2 * 3`);
  - nested `**bold *soft|***` with Ctrl+I then Ctrl+B, and `*soft **bold|***` with Ctrl+B then Ctrl+I;
  - `**bold|**` with a typed `*`.

  `test-s1208-sw.mjs` part 1 adds the list item with real keys.

### 3. Link definitions come from the parse (`editor/livePreview.ts`)

- **Fix:** `definedLabels(state)` collects `LinkReference` labels from the syntax tree. It walks only the document, quotes and lists, so a definition in a quote counts and one in fenced or indented code does not.
- **Label matching:** labels are normalised as in CommonMark (trimmed, case folded, runs of white space made one).
- **Caching:** the set is cached per `Tree` in a WeakMap, so a caret move that keeps the tree reuses it.
- **Tests:** `livePreview.test.ts` covers definitions in a quote, in a list, in fenced code and in indented code; label normalisation; and the cache (the same object after a caret move, a new one after an edit).

### 4. A sorted base with search open stays usable at 250px (`styles/bases.css`)

- **Problem:** with the Sort badge showing, the 64px search box pushed New past the pane's edge. The old check only asked for a positive width, so it passed a clipped button.
- **Fix:** below 620px the toolbar wraps:
  - the action buttons join the toolbar's own row (`display: contents`) as icons;
  - the view name and result count shrink first, each down to 28px;
  - the Sort badge stays as a small number;
  - the search box breaks onto a full-width second row.
- **Tests:** `test-s1208-sw.mjs` part 2 now uses a base with a group and a sort. At about 250px, sorted, with search open and typed into, every control from View to New must:
  - have its right edge at least 2px inside the pane;
  - be at least 20px wide;
  - be the element under its own centre.

  The search box must be at least 100px wide. Sort and Properties must open their menus, and Escape must close the search. The placement checks run again at the divider's 200px minimum.
- **Old code, checked:** the old CSS fails the 250px sorted-search check (New at 578–600 past the 594 edge) and the 200px check.

### Results

- **Gated runs, new code:**
  - `npx tsc --noEmit` is clean.
  - `test-s1208-sw.mjs` passes 26 of 26.
  - `vitest run` passed 2313 of 2314. The one failure was `config.test.ts` "Enter with several carets keeps a nonbreaking space…", an Enter-in-blockquote test in another area, which parses a long generated note within a time budget. It passed alone (15 of 15) right after, and in the earlier full run. It is timing under load, not these changes.
- **Gated runs, 78cf46c8's sources** (format, livePreview, syntax, bases.css):
  - the three new vitest cases fail;
  - `test-s1208-sw.mjs` fails the list Ctrl+I check (`* task *soft* more**`), the 250px sorted-search check and the 200px check;
  - with the old `syntax.ts` alone, 4b's leave-the-cell check fails.
- **Full `npm test` + posttest** (144 commands) through gheavy, in two parts, because the first run was stopped from outside (SIGTERM) after command 53 while the machine was busy:
  - **Commands 1–53**, on these r1 changes: all exit 0 except the known failures test-r27a, test-r27g and test-canvas-notes, and vitest. vitest's one failure was `bases/edge.test.ts` "sorts 10,000 rows inside the 50ms ceiling", the known flaky timing check; 2313 of 2314 passed.
  - **Commands 54–144**, rerun later through gheavy on the same uncommitted tree: all exit 0 except the known failure test-math. That covers every base test (test-bases, -edit, -menus, -columns, -fit, -results, -search, -cards, -card-links, -kanban and the rest), test-canvas-bases, test-table-links and test-s1208-sw.
  - Screenshots the suite rewrote under `rebuild/round*-shots` were restored both times.

### Real app, after the fixes

Same private sway, debug app, scratch vault and real input as the day.
- **List item:** `* task ` Ctrl+I soft Ctrl+I ` more` gives `* task *soft* more`, and Enter then `plain ` Ctrl+I soft Ctrl+I ` more` gives `* plain *soft* more`.
  - Typing the `*` itself auto-pairs to `**` ("Auto-pair Markdown syntax"), so typing `* task ` leaves `* task |*`, and the same keys then end with a stray `*`.
  - Obsidian, offline, with the same keys gives exactly the same three states (`**`, `* task *`, `* task *soft* more*`), so this matches and is left as is.
- **Table:** a no-leading-pipe table with a row after it. Click cell `1`, Backspace, type 9, Backspace, then click below the table (r1-03).
  - The table keeps three rows, and `after` stays a paragraph.
  - The `2` is drawn under `a` (item 8, SU).
  - Four Ctrl+Z steps bring the file back to its original text byte for byte (r1-04).
- **Base:** Projects.base in the 255px pane. Sort, Add sort, then due gives `sort: - property: due, direction: ASC` in the file and the badge `1`. Search with "Garden" typed gives one row (r1-07).
  - The search box is on its own row, 240px wide.
  - View, Sort, Group, Filter and Properties each open their menu on a real click with search still open (r1-08).
  - Hovering New shows "New".
  - Every control lies within x 352–592 of a 345–600 pane.
- **References:** `See [ref] and [code].`, with `> [ref]: https://example.com` and `[code]: …` inside a fence.
  - `[ref]` is a link, and `[code]` is plain text (r1-09).
  - A second `[ref]` typed on the line is a link too (r1-10).

Screenshots r1-01 to r1-10 and r1-o01, r1-o02 were in /tmp/grove-s1208-sw-shots (not committed; a later reboot cleared /tmp). The base's sort was put back from the pristine copy afterwards.

### Cleanup

- The sway session, vinput, Vite on 1448, the app and Obsidian were stopped, and port 1448 is closed.
- The fixture notes `Inbox/R1 list`, `R1 table` and `R1 refs` stay in the scratch vault only.
