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
