# S1208 RW notes: a third day in the real app (fixes + ranked findings)

Branch `rebuild/s1208-rw` from local main fafea20 (includes RA, RP, BV, FW). Findings, ranked, with steps: `rebuild/S1208_RW_FINDINGS.md`.

## What was done

1. **The real app, private and headless.** `scripts/rw-day/session.sh up` starts a headless sway (`WLR_BACKENDS=headless`, `XDG_RUNTIME_DIR=/tmp/grove-s1208-rw-run`, socket `/tmp/grove-s1208-rw-run/wayland-1`), this worktree's Vite on :1440, and RA's virtual input driver. `session.sh app [VAULT]` runs the debug Tauri build from `/mnt/build/cargo/grove-s1208-rw` with `TAURI_CONFIG` pointing at :1440, private config/data/cache under `/tmp/grove-s1208-rw-home`, `GDK_BACKEND=wayland`, `DISPLAY` unset. `scripts/rw-day/in.sh` sends pointer and key lines and takes `grim` shots; both scripts refuse any socket outside `/tmp/grove-s1208-rw-run`. `session.sh down` stops everything.
   - `ra-day/vinput.py` gained `mark PATH` (the driver writes the file once every earlier line is delivered, so `in.sh` knows when to shoot). Its and `measure.py`'s socket guard, and `ra-day-vault.mjs`'s path guard, now accept any `/tmp/grove-s1208-<round>-…` path, so later rounds can reuse them.
2. **A vault shaped for this day.** `scripts/rw-day/vault.mjs` builds on RA's day vault: daily notes in `Daily/YYYY/MM/`, Weekly and Monthly Review templates and past reviews, an Excalidraw drawing, and a three-slide canvas.
3. **The day,** by real pointer and keys: daily note from the template; the calendar; links (RP's folder line and "Note > Heading"); tasks; Ctrl+N Inbox notes and renames; weekly and monthly reviews from templates (with a table); move, rename and delete files; add text, tags, aliases and date properties; paste an image; File recovery; canvas presentation; drawing (rectangle and text); Bases table/board links (BV); search; split right; a second window; quit and reopen; an outside atomic write while typing (RA); a vault switch and back; Export to PDF. Menu timings were measured by screen pixels.
4. **Fixed the top six findings,** each with a regression test that fails on fafea20.

## What changed

| # | Fix | Files | Test (fails on fafea20) |
|---|-----|-------|------|
| 1 | File recovery's Restore and Clear history go through the write ingress like every other ticketed command, instead of failing with "vault write queue is closed" | `src-tauri/src/queue.rs`, `src-tauri/src/write_dispatch.rs` | `lib.rs` `every_ticket_command_goes_through_the_write_ingress` (checks every command in the handler that takes a `WriteTicket`) |
| 2 | Escape (or ↓/→ out of the last cell) in a table that ends the note adds a blank line and puts the caret on a paragraph line under it, instead of inside the table's hidden source | `src/editor/tables.ts` | `scripts/test-rw-day.mjs` part K |
| 3 | After naming a new list/tags/aliases property, and on Enter on its row, the caret goes to its new-item field, so typed values land | `src/editor/properties.ts` | `scripts/test-rw-day.mjs` part A |
| 4 | One suggestion popover at a time; it closes when focus or a pointer press goes elsewhere, so a re-render that removes the field no longer strands it on screen | `src/shell/suggest.ts` | `scripts/test-rw-day.mjs` part B |
| 5 | Export to PDF puts the page back when `window.print()` returns (WebKitGTK sends no `afterprint`), and calls it two frames late so the palette is gone and Reading view is painted | `src/appCommands.ts` | `scripts/test-rw-day.mjs` part F |
| 6 | Drawing text: each line's `<tspan>` carries `dominant-baseline`, since WebKit does not inherit it from `<text>` | `src/drawing/render.ts` (+ snapshot) | `src/drawing/render.test.ts` "hangs every line of a text from its top edge, in WebKit too" |

`scripts/test-rw-day.mjs` is added to `npm test`.

## How each fix was checked in the real app

All in the private headless sway, by the virtual pointer and keyboard, with `grim` screenshots (kept under `/tmp/grove-s1208-rw-shots`, not committed). The frontend fixes were live through this worktree's Vite. The Rust fix was checked on a debug build made after it (22:30).

1. **File recovery:** in the Monthly Review, select the body and type `oops`. Then Settings → File recovery → View, pick the 10:07 PM snapshot, Restore. The notice "Restored the snapshot." appears and the file on disk is the full review again. Clear history → Clear gives "Cleared file recovery history.", and View then shows "No snapshots found." On fafea20 both failed with "vault write queue is closed".
2. **Table at the end of a note:** in the Monthly Review, click the `12` cell, Escape, type "Done for the month.". The file has the table unchanged, a blank line, then the sentence, drawn as a paragraph under the table. Before, the same keys (with Backspace) deleted the row's closing pipe and the cell's text unseen.
3. **List property:** a new `aliases` property, then `Weekly` and Enter: the alias is in the note.
4. **Tag list:** after adding two tags and switching tab, no list is left on screen.
5. **Export to PDF:**
   - While the print dialog is open, no palette is behind it, and the note is in Reading view.
   - Cancel brings back the dark theme and Live Preview.
   - Print to File: the PDF holds the note in Reading view and the light theme, without properties, and the app is dark and in Live Preview afterwards.
   - On-screen timestamps added for the run (and removed) showed that WebKitGTK's `window.print()` blocks from 3202 ms to 5811 ms (the Cancel click), and that no `beforeprint` or `afterprint` arrives.
6. **Drawing:** "Shed floor" and "Door here" sit inside their boxes, and a click on the words selects the text.

## Before/after

| What | Before (fafea20) | After |
|---|---|---|
| File recovery → Restore | notice "Couldn't restore the snapshot. vault write queue is closed"; note unchanged | "Restored the snapshot."; the note is back on disk |
| File recovery → Clear history | "Couldn't clear history. vault write queue is closed" | "Cleared file recovery history."; View shows "No snapshots found." |
| `tags` property: name, Enter, type `review` Enter `weekly` Enter | row empty, tags lost | `tags: [review, weekly]` |
| Tag suggestion list after adding tags, then switching tab | stays on screen until restart | gone |
| Drawing text "Shed floor" | drawn one line above its box; click on words misses | inside its box; click selects it |
| Export to PDF, then Print or Cancel | palette frozen behind the dialog; afterwards the app stays light and the note in Reading view (saved with the workspace) | no palette behind the dialog; dark theme and Live Preview back after Print and after Cancel |
| Monthly Review (table at the end): click a cell, Escape, type | text goes into the table's hidden source; Backspace deletes its pipes and cells unseen | a paragraph under the table; the table unchanged |

Menu timings (real app, debug build, through the input driver): palette 68–72 ms, explorer context menu 111–113 ms, `[[` menu 118–122 ms; the Add property name list is drawn 2 ms after the click handler and painted the next frame. No menu is slow.

## Tests

Each regression test was run on this branch and on fafea20's code (the fix removed, or the test run against an export of fafea20). Every run went through `gheavy`.

| Test | fafea20 | This branch |
|---|---|---|
| `cargo test` `every_ticket_command_goes_through_the_write_ingress` (fix 1) | fails: "clear_file_recovery takes a WriteTicket but is not a write command" | passes (12 ticketed commands checked) |
| `render.test.ts` "hangs every line of a text from its top edge, in WebKit too" (fix 6) | fails | passes |
| `test-rw-day.mjs` part K, with only `tables.ts` reverted (fix 2) | 2 failures | passes |
| `test-rw-day.mjs` part A, with only `properties.ts` reverted (fix 3) | 5 failures | passes |
| `test-rw-day.mjs` part B, with only `suggest.ts` reverted (fix 4) | 1 failure (the list is left on screen) | passes |
| `test-rw-day.mjs` part F, with only `appCommands.ts` reverted (fix 5) | 2 failures | passes |

Part B blocks `blur` on the removed field, as WebKitGTK does; without that, Chromium's own blur hides the bug. Part K sets Live Preview first, so the test does not depend on part F.

Full checks on this branch:

- `tsc --noEmit`: clean.
- `vitest run`: 140 files, 2182 tests passed.
- `cargo test --offline` (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-rw`): 340 passed, 7 ignored.
- `npm test`:
  - The 39 commands before `test-r27a` passed. (`test-rw-day.mjs` comes later and is among the 78 passes below.)
  - It stops at `test-r27a` ("status bar is a right-hand cluster"). That test fails the same way when run alone, and on main's source. `log.md` records it as known for RV, PP, AU and RD.
  - The remaining 81 commands (the rest of `test` plus `posttest`) were run one by one: **78 passed, 3 failed.** Each failure was rerun once alone and failed the same way.
    - `test-r27g` ("pills are 13px normal text…"): the known Chromium computed-value failure on main (RD finding 9c).
    - `test-web-embeds` ("with the caret on its line it stays drawn, as an image does"): **fails the same way on an export of fafea20**. RU is already looking into it.
    - `test-bases-card-links` (":297 List embedded: a notice when the found note cannot be loaded"): the known flaky line. `log.md` records it failing on main in the BV and RA merged-tree checks. It failed in the chain run and the single rerun here. It passed 2 of 2 on the fafea20 export. Then it **passed 3 of 3 in a row on this branch**. None of this round's changes touch notices, Bases list views or `ws.editors.load`.

Tracked screenshots that the test runs rewrote were restored (`git checkout -- rebuild/round*-shots`). The drawing render snapshot change is intended, and kept.

## Net line change

From `git diff --numstat` against fafea20:

- **Product code: +67 −21 (net +46).**
  - `queue.rs` +2
  - `write_dispatch.rs` +15 −2
  - `appCommands.ts` +14 −12
  - `render.ts` +3 −2
  - `properties.ts` +5 −2
  - `tables.ts` +8 −2
  - `suggest.ts` +20 −1
- **Tests: +228 −6.**
  - `lib.rs` test +26
  - `render.test.ts` +14
  - snapshot ±5
  - new `scripts/test-rw-day.mjs` 182
  - `package.json` ±1
- **Real-app harness: +262 new, +11 −6 changed.**
  - new `scripts/rw-day/`: `session.sh` 84, `in.sh` 25, `vault.mjs` 153
  - changed: `ra-day/vinput.py` +7 −2, `ra-day/measure.py` ±1, `ra-day-vault.mjs` ±3 (path guards and `mark`)

No dead code was left behind. The old `afterprint` path in `exportPdf` was replaced, not kept beside the new one.

## Known gaps

- Logged, not fixed (findings 7–11): a date property typed as bare digits in WebKitGTK; Export to PDF's printer and file name defaults (needs native print settings); keyboard choice in the Bases view menu; no link menu in a table cell; RU's duplicate file-card name in presentations.
- Fix 2 covers leaving forward from a table that ends the note. Leaving backward (↑/← from the first cell) from a table that starts the note still puts the caret at the start of the table's source. And a line typed directly under a table still joins it as a row, which is GFM.
- `test-rw-day.mjs` runs in headless Chromium, which hides WebKit-only issues; the drawing baseline fix is pinned by a render unit test instead, and was checked in the real app.
- Export to PDF's print dialog itself is native GTK and not covered by any test.
