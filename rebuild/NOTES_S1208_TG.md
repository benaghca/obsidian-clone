# S1208 TG notes: a real-app day on daily notes, bookmarks, PDFs, math, code and folding

Branch `rebuild/s1208-tg` from main 36f4cb21. Findings, ranked, with steps: `S1208_TG_FINDINGS.md`.

## How the day was run
- Private headless sway, real input through `scripts/rw-day/in.sh` (`ROUND=tg`), the page read through SH's probe on this round's own
  Vite server. Vault `/tmp/grove-s1208-tg-vault`, with a pristine copy beside it for diffs.
- The first part ran on a debug build of main 9b959057 (its Rust differs from 36f4cb21 by one test), while the gate was busy, with this
  worktree's frontend. PDF pages and keys, Kanban lists and the last checks ran on this worktree's own debug build
  (`/mnt/build/cargo/grove-s1208-tg`, dev URL :1499).
- Obsidian ran offline (no network namespace) on a copy of the vault in the same private session, to see what it does.

## Changes
| Findings | Files | What |
|---|---|---|
| 1 | `settings/dateFormat.ts` | The rest of Moment's tokens; ready-made formats are written out first; the day of the year names a day |
| 2 | `editor/config.ts` | `fenceTyping`, before CodeMirror's bracket pairing |
| 3 | `editor/editor.ts` | `newlineAsIndented` around CodeMirror's Enter |
| 4, 7 | `lockdown.rs`, `pdfPlace.ts` (new), `workspace.ts`, `pane.ts`, `embeds.ts` | `PDF_FRAME_SCRIPT` in WebKit's viewer; `listenToPdfFrames`; `pdfPlace`; a registered blob may be opened at a `#page` |
| 5, 6 | `settings/bookmarkTree.ts` (new), `bookmarks.ts`, `shell/bookmarksView.ts` (new, out of `sidebar.ts`), `settings/obsidian.ts`, `appCommands.ts` | Four new bookmark edits, replayed on the file as it is when written, as the old three are |
| 8 | `editorHost.ts` | No note without its template |
| 9, 10, 12 | `editor/foldMemory.ts` (new), `noteEditors.ts`, `editor/fold.ts`, `editor.css` | Folds per vault in the webview's storage, as places in the text with its fingerprint (r1) |
| 11 | `editor/mathSyntax.ts`, `editor/blocks.ts` | A formula block under a list item, up to where the item ends |
| 13 | `edit.rs`, `props.rs`, `propertyEdit.ts`, `frontmatter.ts` | `typed_items` / `typedItems`, checked by the shared fixtures |
| 14-16 | `calendarView.ts`, `sidebar.ts` | Today is looked at every half minute; a saved file's own row moves; auto-reveal is stored |

No new packages or crates. Not touched: `format.ts`, `config.test.ts`, `vaultWrite.ts`, `handoffStore.ts`, `dateTyping.ts`, `bases/cells.ts`.

## Things a reviewer may ask
- **The script in the viewer** is given to every frame by Tauri and returns at once unless the frame is `webkit-pdfjs-viewer:`. It passes on
  only presses with Ctrl, Alt or an F key that the viewer has no use for. The page takes them only from a PDF frame it made, and
  runs them as hotkeys; it answers nothing but the page to open at. The navigation guard still refuses every blob not registered.
- **`pdfFrame.ts` is unchanged.** The offline audit holds it to a fixed list of statements, so all of this is in `pdfPlace.ts`.
- **A PDF embed without a page opens at page 1.** The viewer keeps one place per file, so once pages worked, a plain embed opened
  where the embed below it was. A PDF's own tab still opens where it was left.
- **Folds are not in the vault.** Obsidian keeps them in its own storage too, so there is no file of its to share.
- **A new number in a list** is written as a number only when all the list's items are; otherwise it is text, as before.
- **An unclosed `$$` under a list item** makes the item's lines up to the next blank line plain text until it is closed, as at the top level.

## Tests
All through gheavy.
- **`scripts/test-s1208-tg.mjs`** (new, in `npm test`): real CDP keys, clicks and drags on the mock vault, for findings 2, 3, 5 and 7-12,
  14-16, and the page's half of 4. With 36f4cb21's sources at least one check fails for each of them.
- **Unit tests** for 1, 3, 5, 6, 7, 9, 11, and five new shared fixtures for 13, run by TypeScript and Rust. Each new test of a fix fails on
  36f4cb21, but for the two new modules' own files, which cannot load there. The Rust side was not run on the old code: the
  five fixtures were seen failing there in TypeScript only.
- **Changed expectations**, each because the behaviour changed on purpose:
  - `mathSyntax.test.ts`: "math in a list … is not a block" now is one; in a quote it still is not.
  - `test-settings-import.mjs`: makes the imported template first, as no daily note is made without it.
  - `test-pdf.mjs`: reads the blob's address without the `#page=1` after it.
- **Checks before review r1** (r1's are below):
  - `tsc`, `vite build`, `cargo build`: pass. `cargo test`: 435 passed, 8 ignored.
  - `vitest`: 2398 of 2398 on the last run. The two runs before it had one failure each, the same one: `config.test.ts`, "Enter with
    several carets keeps a nonbreaking space…", the clock flake in TC's notes.
  - The full `npm test` list, each command alone: 146 of 152 passed. Two failures were this round's (the frame audit and
    `test-settings-import`) and are fixed. **The whole list was not run again after that.** Run again and passing: the frame and offline
    audits, settings-import, pdf, embed-typing, reading-blocks, s1208-ru, s1208-sa, daily-notes, calendar, s1208-tg.
  - The other four fail at the same check on 36f4cb21's sources: `test-r27a` (status bar cluster), `test-r27g` (pill style),
    `test-math` (KaTeX fonts loaded) and `test-canvas-notes` (`@codemirror/state` does not resolve in the page). With `CHECK_SOFT=1`
    every other check in the first three passes, on both. `test-canvas-notes` stops there, so its later checks were not run.

## Net change before r1
App source without tests, against 36f4cb21: +1085 −131 over 31 files, of which Rust +130 −14 over 3.

## Known limits
See "Logged, not fixed" in the findings. The calendar past midnight was first seen in the real app in r1 (below).

# Review r1 (`FIX_TG_r1.md`, `REVIEW_TG_r1.md`)

Main cf9a999f (SX) is merged in ab9bc71a: `package.json` has main's list plus `test-s1208-tg.mjs`; `menus.ts` has SX's media menus and TG's
bookmark menu, which now offers a new window for pictures too, as SX's explorer menu does. All nine findings held up, and all are fixed.

| # | What was wrong | Now |
|---|---|---|
| 1 | A drag onto a group whose `items` was missing or no list dropped what was dragged | `bookmarkTree.ts`: the place it goes to is looked at before anything is taken out, on replay too. A missing list is made; one Grove can't read, or an entry that is no group, takes nothing and the edit does nothing |
| 2 | A group that only looked empty went without a question, with what it held | The question counts what the file holds and says how many are not shown. A removal names what the group held; if that changed, here or on disk before the save, the group stays |
| 3 | `YYYY/X` opened another day's note; `YYYY/MM/YYYY-DDDD` found no day after January | X and x name the day, and the rest of the name has to agree. The day of the year counts beside a month too. A name with a time but no whole date (`YYYY HHmm`) is no day's note: 1 January opened February's that way as well |
| 4 | A replayed edit could take the other of two alike entries | A ref has the groups the entry is in, what it holds, and how many are alike; when that does not fit, nothing is done. The only one of its kind is still found wherever it was moved |
| 5 | A text as long, with the same line breaks, opened folded | A fingerprint of the text (`fingerprint.ts`, 53 bits and the length) instead of its length |
| 6 | A repaint after midnight kept the old month | Every paint first looks whether the day changed. A month someone went to stays, also December asked for on 1 January |
| 7 | Verification | Below |
| nit | A heading's bookmark lost its heading in a new window | A new window is offered for whole files only: it can't open at a heading yet |
| nit | The test left its clock behind | `withClock` puts `Date` and `setInterval` back in a `finally` |

One thing more, found by the test for 2: after a save, the Bookmarks view went on showing an edit that the file had refused, until the next
start. It now takes on the list as it was written (`store.ts`, `adoptBookmarks`), so it also shows what another window or Obsidian added.

## Known limits
- **A removal or an ambiguous edit that is refused while saving** is shown by the view changing back, without a notice. There is a notice when
  it is refused at once.
- **A time stamp is read in this computer's time zone**, as Moment does. A note named `YYYY-MM-DD X` in another zone can name two days, and is
  then no day's note: a new one is made rather than another day's opened.

## Tests
- **Unit tests** (9 new) for 1-5, among them edits replayed on lists of alike entries, and saves over a file changed in between. All nine fail
  on ab9bc71a, the merge without the fixes.
- **`test-s1208-tg.mjs`**: the group cases, the menus, New Year (another note opened after midnight, a month browsed to, the calendar hidden
  meanwhile). On ab9bc71a the checks for 1, 2 and 6 fail. New cover for what already worked: the fold arrow under a real pointer (absent, shown,
  kept on the way to it, clicked), and `PDF_FRAME_SCRIPT` itself, read out of `lockdown.rs` and run in a stand-in for WebKit's viewer with
  real keys: the page it asks for, the find field and what is typed in it, Ctrl+O. Chromium has another viewer, so page
  selection in the real one is only seen in the app.
- **The real app** (private headless sway, debug build, a new vault `/tmp/grove-s1208-tg-r1vault`), all seen working: a full group dragged onto a
  group without a list and an entry onto a broken one, with `bookmarks.json` read after each; Remove on a group with only hidden entries
  (Cancel, then Remove); a group removed and filled on disk before the save, which stayed and came back in the view; both menus; daily notes in
  `YYYY/MM/YYYY-DDDD` and `YYYY/X` made, found again, dotted, previous and next; New Year with the page's clock moved (a note opened, 32 s
  left alone, November browsed); the fold arrow, a restart, a text as long put in its place; PDF embeds at pages 1 and 5, a link to page
  7, find with its matches and Enter to the next, Ctrl+O from the viewer. No page errors.
- **Final run, all through gheavy, on 62e1d536** (only these notes and the findings changed after it):
  - `tsc`: pass. `vitest`: 2421 of 2421. `cargo test --offline`: 435 passed, 8 ignored. `npm run audit:offline`: pass.
  - The whole `npm test` list, each command alone so that a failure does not hide the rest: 148 of 153 passed, `test-s1208-tg` among them.
    `npm test` itself stops at the first failure below, as it does on cf9a999f.
  - **Failing before TG, four:** `test-r27a` (status bar cluster), `test-r27g` (pill style), `test-math` (KaTeX fonts loaded) and
    `test-canvas-notes` (`@codemirror/state` does not resolve in the page). Run on cf9a999f's own sources too, each fails at the same check.
    With `CHECK_SOFT=1` every other check in the first three passes, on both. `test-canvas-notes` stops there, so its later checks were
    not run on either.
  - **Failed once, one:** `test-bases-card-links`, at "Board embedded", after 'Ctx/Vanish.md is open in a background tab'. The script
    scrolls to a link right after a tab switch without waiting for the Base to be drawn (line 295), and the link was not there yet. Alone
    it passed here and on cf9a999f, once each. The script is not TG's and is left as it is.
  - None of the five is a failure of TG's own tests.

## Net change with r1
App source without tests, against cf9a999f: +1219 −145 over 34 files, of which Rust +130 −14 over 3 (none of it from r1).

# Review r2 (`FIX_TG_r2.md`, `REVIEW_TG_r2.md`)

All three findings held up, and all are fixed. No Rust file changed.

| # | What was wrong | Now |
|---|---|---|
| 1 | `YYYY-DDDHHmm` on 12 January at 12:34 writes `2026-121234`, which was read as 1 May, 23:4. `XHHmm` and `XSSS` lost the stamp's boundary the same way | `dateFormat.ts` no longer trusts one greedy match. A padded time and a fraction have exactly the digits their token writes, an hour is an hour, a stamp ends in 2286. Every way to share out the characters is then read; those the format would write itself count first, then those with a leading zero or another time zone's hour. If two days are left, the name is no day's note |
| 2 | Of `[A, B, A, C]` with alike A's, a replayed move moved the other A; with two groups alike but for what they hold, swapped on disk, a removal took A from the wrong one | An entry with others of its kind is found only while the whole list is as it was when the edit was made (`BookmarkRef.whole`); otherwise the edit does nothing. This replaces r1's group path and counts. "Its kind" leaves the title out, so a rename can't make one pass for the other |
| 3 | "New group" named at once was made a second time by a replay | A group is known by when it was made, whatever it is called, holds or is in by then. `Bookmarks.add` gives no two entries the same moment |

One more of the same kind, found by a test that replays every possible edit of five small lists: a move before an entry that is no longer there
put what was already in that group at its end. It now stays where it is.

## Known limits of r2
- **A format that writes the same name for two days** (`YYYY-DDDHmm`: 12 January 1:34 and 1 January 21:34; `YYYY-MD`: 11 January and 1 November)
  can't be told apart by any reader. Such a name gets no dot and no previous/next. (r2 still opened the file that had the name; since r3 nothing is.)
- **An edit of an entry that has an exact twin** is dropped when anything else in `bookmarks.json` changed before the save; the view then changes back.
  Entries without a twin are not affected, and Grove makes no twins itself.
- **A replay on a list that went on changing** can still change the order: something moved to a group's end goes to the end again, after
  what was added behind it since. Nothing is lost or doubled.
- **A time written with fewer digits than its format** (`2026-10-03 915` for `HHmm`) is no day's note any more. Grove and Obsidian never write it.

## Tests of r2
All through gheavy, on the committed sources.
- **10 new unit tests and one changed.** On b9c9e5cf's sources all eleven fail; its other 65 tests in the three files pass. They cover: 23 formats
  without gaps at 6 times on 6 days each (the own note found at another time, no other day's, the calendar's list, previous and next); 18
  formats that can be ambiguous, 400 moments each, never read as another day; the reviewer's lists for 2 and 3; and the edits of a new group
  written again after a crash through the real store. That last one stops on b9c9e5cf at two groups made in the same moment, before its replay;
  the replay itself is seen failing there in `bookmarkTree.test.ts`.
- **The changed one** (r1's, on alike entries): two alike entries, or groups, that changed places on disk were still told apart. Now neither is changed.
- `tsc`: pass. `vitest`: 2431 of 2431. `dateFormat.test.ts` also passes in UTC, Sao Paulo, New York, Kolkata, Auckland and London time.
- `test-s1208-tg` (67 checks, two of them new: dragging one of two alike entries), `test-settings-import`, `test-calendar`, `test-daily-notes`,
  `test-obsidian-vault` and `audit:offline`: pass.
- **Not run again:** the rest of the `npm test` list and the real app (last on 62e1d536), and `cargo test`, as no Rust file changed.

## Net change with r2
App source without tests, against cf9a999f: +1324 −174 over 34 files; r2 alone, against b9c9e5cf, +159 −83 over 3.

# Review r3 fixes (`FIX_TG_r3.md`, `REVIEW_TG_r3.md`)

Both findings held up, and both are fixed. No Rust file changed.

| # | What was wrong | Now |
|---|---|---|
| Blocker | A file at the path a day's note would have was opened without asking whether the name is another day's too: 1 January at 21:34 opened, and was typed into, 12 January's `2026-12134.md` | `dateFormat.ts` `dailyNoteClash`: a second day the format writes the same name for is looked for before anything is opened, made, or shared with a note being made. If there is one, `openDailyNote` does nothing and a notice names the path, both days and the format. A day that has a note only it can have written still opens that one |
| Nit | Groups with one creation time, as an import leaves them, folded together | `bookmarksView.ts` `foldIds`: the second and later ones are numbered. The first keeps its old key, so folds already kept stay |

## Known limits of r3
- **A name that is two days' is not made either.** With `YYYY-DDDHmm` most times are fine and some are not; with `YYYY-MD`, 11 January and
  1 November never get a daily note this way. A note made there could not be opened again. A file that has such a name opens from the explorer.
- **A name with a time but no day** (`YYYY HHmm`): a file that is there is not opened, as it may be from any day. So a second click in the same
  minute shows the notice instead of the note just made.
- **Formats that give many days one note on purpose** (`YYYY-MM`, `GGGG-[W]WW`, `MM-DD`, `[Welcome]`) open it as before.
- **The notice lies over the calendar's first rows** for 12 seconds, where all of Grove's notices are, or until it is clicked.
- **Numbered folds** go by the order in the list: when such groups change places, their folds do not go along.

## Tests of r3
All through gheavy.
- **`src/dailyNote.test.ts`** (new, 5 tests) goes through `openDailyNote` with a vault that is typed into: both days asked for one after the other and
  at once, with the file there and not; a day with a note of its own; a time without a day; and a month's note, which must go on working.
- **On b5347a06's sources** four of these five fail, the first because the 1st's text is in the 12th's note; the month's note passes there, as it should.
  The two other new unit tests (`dailyNoteClash` in `dateFormat.test.ts`, `foldIds` in `bookmarkTree.test.ts`) can only fail there, as they call functions that did
  not exist. Their behaviour is seen failing there in the browser: `test-s1208-tg` has a click on 1 January in the calendar opening the 12th's
  note, and one group folding both.
- `tsc`: pass. `vitest`: 2438 of 2438. The date and opener tests also pass in UTC, Sao Paulo, New York, Kolkata and Auckland time.
- `test-s1208-tg`: 76 checks pass. Its first run on the fix failed three: the test clicked on the notice, which lay over the calendar, instead of the day.
  It now closes the notice with a click first. Only that script changed after the other checks ran, and `tsc` and it were run again.
- `test-calendar`, `test-daily-notes`, `test-settings-import` and `audit:offline`: pass.
- **Not run again:** the rest of the `npm test` list and the real app (last on 62e1d536, before r2), and `cargo test`, as no Rust file changed.
- Main has moved on to ab4e78d8 (TE) since; it is not merged here, and nothing was tested with it.

## Net change with r3
App source without tests, against cf9a999f: +1429 −185 over 34 files; r3 alone, against b5347a06, +137 −43 over 3.

# Review r4 fixes (`FIX_TG_r4.md`, `REVIEW_TG_r4.md`)

The finding held up and is fixed. No Rust file changed.

- **What was wrong.** To see whether another day writes the same name, r3 rebuilt one moment of that day and wrote it out. Without an hour in the name
  it took midnight, which writes AM: so `2026-111 PM.md` (`YYYY-MD A`) was taken to be 1 November's alone, or 11 January's alone, and each opened the other's.
- **Now** (`dateFormat.ts`, `canWrite` and `momentsOf`): what a name leaves open about the time is tried, not guessed. The same function serves reading names
  back, so a name in such a format that only one day can have written gets its dot and its previous/next, where a second, looser reading used to stand in its way.
- **The sweep** over the time tokens found one more of the kind: an offset without an hour (`YYYY-MD Z`), or with an hour the clocks go through twice. On the day
  they change, midnight has another offset than the afternoon: in a US zone 1 November 2026 is such a day, and has 11 January's name again.
  Of the others, `h` without AM or PM now stands for both hours (no format tried went wrong for it); H, k, m, s, S, X and x say all there is to know.
- **What the sweep covers:** 26 formats, each compared with every whole hour of 2026. Formats with minutes are not in that comparison; three with an offset have a test of their own.

## Tests of r4
All through gheavy.
- **3 new unit tests.** `dailyNote.test.ts`, through `openDailyNote`: `YYYY-MD A`, `YYYY-MD a` and `AYYYYMD`, 11 January and 1 November at 13:00, with the file there,
  with an empty vault (either day first) and both at once: a notice naming both days, nothing opened or made, the file's text unchanged; and an afternoon no other day shares
  still opens. `dateFormat.test.ts`: the comparison with every hour of a year, and offsets on every day of the year.
- **On ac93923a's source** the first two fail, the opener test because `2026-111 PM.md` was opened. The third passes there too: it guards against refusing too much.
- **Which formats ac93923a gets wrong**, by the same comparison run to its end there: in UTC the nine of the 26 with A or a, no hour, and a date that can be read two ways;
  in New York also `YYYY-MD Z`, `YYYY-MDHH Z` and `YYYY-MDhh ZZ`. On the fix: none.
- `tsc`: pass. `vitest`: 2441 of 2441. The date and opener tests also pass in UTC, Sao Paulo, New York, Kolkata, Auckland, Lord Howe, Cairo and London time.
- `test-s1208-tg`: 76 checks pass. `test-calendar`, `test-daily-notes`, `test-settings-import` and `audit:offline`: pass.
- **Failed on the way:** `tsc`, and `audit:offline` with it, on a type error in the new opener test, since corrected; only that test's types changed after the browser tests ran.
  One full `vitest` run failed "is quick on a long note" (`unlinked.test.ts`, 309 ms against 300, not touched here); it passed alone and in both full runs since.
- **Not run again:** the rest of the `npm test` list and the real app (last on 62e1d536, before r2), and `cargo test`, as no Rust file changed.
- Main is at ab4e78d8 (TE); it is not merged here, and nothing was tested with it.

## Net change with r4
App source without tests, against cf9a999f: +1447 −185 over 34 files; r4 alone, against ac93923a, +27 −9 over 1.

# Review r5 fixes (`FIX_TG_r5.md`, `REVIEW_TG_r5.md`)

The finding held up and is fixed. No Rust file changed.

- **What was wrong.** r4 rebuilt a moment and wrote it out in this machine's time zone. A name with another zone's offset can't come out of that, so of the two days
  that can have `2025-111 -0500.md` (`YYYY-MD ZZ`), Chicago saw only 1 November, and opened the note New York had made for 11 January.
- **Now** (`dateFormat.ts`, `clockOf` and `clocksOf`): a day is compared as what a clock there showed, at the offset the name has. This machine's zone has no part in it.
  Reading names back (dots, previous/next, the note found under another name) and the check before opening use the same function.
- **What changes for someone who never leaves one zone:** in a format with an offset, a date that can be read two ways is refused even where only one of the days has
  that offset at home, as the name can't say where it was written. The notice says the format gives the other day the same name. `YYYY-MM-DD ZZ` is not touched by this.
- **Two more of the kind, found on the way and fixed:**
  - An hour the clocks skip here was one elsewhere: `2022-722` (`YYYY-DDDH`) is 7 January 22:00, or 13 March 2:00, which New York did not have.
  - A time stamp with an offset beside it (`X ZZ`) has its day at that offset. Half past midnight in New York was the day before in Chicago.
- **Left as it is:** a time stamp without an offset has its day where it is read (r1); its name does not say where it was written.

## Tests of r5
All through gheavy.
- **3 new unit tests.** `dailyNote.test.ts`, through `openDailyNote` in Chicago with the note New York made there: `YYYY-MD ZZ`, `YYYY-MD Z`, `ZZ YYYYMD` and `YYYY-MD HHmm ZZ`,
  asked for 1 November at 13:00, 9:30 and 23:00 and for 11 January: a notice naming both days, nothing opened or made, the text unchanged, no dot. As a control
  `YYYY-MM-DD ZZ`: January's note is found, November gets its own, both have their dots, no notice. `dateFormat.test.ts`: names of 11 formats written in each of five
  zones and read in each of the five; and the two cases above.
- **The r4 comparison** with every hour of a year took an offset to tell days apart, as the code did. It no longer does.
- **On adcc2971's source** these four fail, the opener test because `2025-111 -0500.md` was opened for 1 November.
- `tsc`: pass. `vitest`: 2444 of 2444. The date and opener tests also pass in UTC, Sao Paulo, New York, Chicago, Kolkata, Auckland, Lord Howe, Cairo and London time.
- `test-s1208-tg`: 76 checks pass. `test-calendar`, `test-daily-notes`, `test-settings-import` and `audit:offline`: pass.
- **Not run again:** the rest of the `npm test` list and the real app (last on 62e1d536, before r2), and `cargo test`, as no Rust file changed.
- Main is at ab4e78d8 (TE); it is not merged here, and nothing was tested with it.

## Net change with r5
App source without tests, against cf9a999f: +1466 −190 over 34 files; r5 alone, against adcc2971, +53 −39 over 1.

# Review r6 fixes (`FIX_TG_r6.md`, `REVIEW_TG_r6.md`)

The finding held up and is fixed. No Rust file changed.

- **What was wrong.** r5 took this machine's zone out of the time, but the days were still local Dates. Samoa had no 30 December 2011, and a local Date for it is the 31st.
  So Hawaii's `2011-3645 -1000.md` (`YYYY-DDDm ZZ`, the 30th at 13:05) was taken to be 5 February's alone, and its `X ZZ` note of the 30th to be the 31st's.
- **Now** (`dateFormat.ts`, `dayOn` and `midnightHere`): a day is a date of the calendar from the first to the last step: the days tried, the check of a name's parts,
  the search for another day of the same name, and the date in the notice. Only the one day left at the end is turned into a midnight here, and only if there was that day here.
- **A note from a day this zone never had** is no day's here: no dot, not in previous/next, not opened for a day beside it. It opens from the explorer like any note.
- `editorHost.ts`: a type only. A date in a property already opened nothing when there was no such day here (`dailyDate`).
- **Left as it is:** the calendar in Samoa shows December 2011 with the 31st twice, once where the 30th would be; both are the 31st's. Where a zone
  went without the first of a month, that month's weekdays in the grid are one off. Neither opens a wrong day: a cell opens the date it shows.

## Tests of r6
All through gheavy.
- **9 new unit tests** in `dailyNote.test.ts`, through `openDailyNote` in `Pacific/Apia` with the note Hawaii made there. `YYYY-DDDm ZZ`: 5 February at 13:45 (the note's own name)
  and at 13:46 (found by reading names back), and 31 December: a notice naming both days, nothing opened or made, the text unchanged; 5 February at 13:07, which no other day has, gets
  its own note; no dot for Hawaii's. `X ZZ`, `x Z`, `YYYY-MM-DD X ZZ`, `YYYY-MM-DD ZZ` and `YYYY-DDDD`: the 29th and the 31st get their own notes and dots, the 30th's is left alone and has none.
- **On 7b85cb3b's source** five of the nine fail: 13:45, 13:46 and 13:07 typed into the 30th's note, as did the 31st in `X ZZ` and `x Z`. The other four pass there too and are controls.
- The r5 sweep between time zones now has 2011 with Samoa, Hawaii and UTC as well, and looks at the check before opening too. It passes on 7b85cb3b: none of its formats has this case.
  Three older assertions compare the other day by its date, as it is no longer a Date.
- `tsc`: pass. `vitest`: 2453 of 2453. The date and opener tests also pass in UTC, Sao Paulo, New York, Chicago, Apia, Kolkata, Auckland, Lord Howe, Cairo and London time.
- `test-s1208-tg`: 76 checks pass. `test-calendar`, `test-daily-notes`, `test-settings-import` and `audit:offline`: pass.
- **Not run again:** the rest of the `npm test` list and the real app (last on 62e1d536, before r2), and `cargo test`, as no Rust file changed.
- Main is at ab4e78d8 (TE); it is not merged here, and nothing was tested with it.

## Net change with r6
App source without tests, against cf9a999f: +1477 −190 over 34 files; r6 alone, against 7b85cb3b, +36 −25 over 2.

# Main merged in (`INTEGRATE_MAIN_TG.md`)

Local main at ab4e78d8 (with S1208 TE) is merged into this branch at eed173ed. Main itself is untouched and nothing is pushed.

## Conflicts
- **`package.json`**: the test list runs both `test-s1208-tg.mjs` and `test-s1208-te.mjs`.
- **`config.ts`**: both rounds had fixed the stray backtick after "```". One handler, TE's `fenceTick`, is left and does both: TE's works anywhere on a line,
  TG's at several carets. TE's Shift+Enter and `nextItem` are as in main.
- **`menus.ts`**: both blocks are kept, TG's `open` for bookmarks and TE's items that make files, which wait for the app to be up.

## Files git merged by itself
- **`editorHost.ts`** imported `notice` twice, once from each side, and did not compile. One is removed. The daily notes and TE's attachments are both whole.
- **`lockdown.rs`, `main.ts`, `sidebar.ts`**: their difference from main has the same changed lines as TG's own had. "Open daily note on startup" runs inside TE's startup, before
  the commands it holds are let go. With no vault open it does nothing, and a daily note asked for there gives TE's notice.

## Found between the two rounds, and fixed
- **Bookmarks while the app starts.** TE holds commands until the app is up, but two buttons in TG's Bookmarks view, "New bookmark group" and "Bookmark the active tab", ran at once.
  A group made before the settings were read was lost, and so was the group the vault already had. Both buttons now go through `commands.whenUp` (`bookmarksView.ts`).

## Known limit
- In a list, a formula begun as Shift+Enter, `$$`, Enter has its closing `$$` on the formula's own line, not on a line of its own: Enter in `$$|$$` makes three lines at the
  left margin only (`mathPair.ts`), and TE's line is indented. The formula is closed and in its item. This is the same in TG alone on an indented line; left as it is.

## Tests of the merge
All through gheavy.
- **New, `typingTogether.test.ts`** (10 tests): fences, formulas and code in lists, with Enter and Shift+Enter, typed through the note's own handlers. On TG alone 4 fail, on TE alone 6.
- **New, part 11 of `test-s1208-tg`** (4 checks): a bookmark group asked for before the file list is in. Without `whenUp` on that button neither group is left, shown or saved.
  The other button has the same guard and no test of its own.
- `tsc`: pass. `vitest`: 2480 of 2480. `test-s1208-tg`: 80 checks pass. `test-s1208-te`: 91. `audit:offline`: pass. `cargo test --offline`: 447 pass, 8 ignored.
- Also run, as both rounds are near them: `test-s1208-si` (72), `test-calendar` (28), `test-daily-notes` (11), `test-settings-import` (14), `test-pdf` (15), `test-startup-chunk`: pass.
- **Not run on the merge:** the rest of the `npm test` list and the real app (last on 62e1d536, before r2 and without TE).

# Main merged in again (`INTEGRATE_MAIN_TG2.md`)

Local main at 2fbca199 (with S1208 TF) is merged into this branch at 561804e1. Main itself is untouched and nothing is pushed.

## Conflicts
- **`package.json`**: main's test list, `test-s1208-tf.mjs` included, with `test-s1208-tg.mjs` where TG had it.
- **`sidebar.ts`**: TF's saved view and query, and TG's Bookmarks view and kept auto-reveal, are all there. `searchFor` is TF's (the query first, then the view); a click on a
  bookmarked search then selects Search, which gives its field the keyboard.

## Files git merged by itself
- **`main.ts`, `icons.ts`, `pane.ts`, `appCommands.ts`**: their difference from main has the same changed lines as TG's own had.
- **`appCommands.ts`**, one line changed after that: "Bookmark current search" reads `left.query`, which TF saves the layout with, in place of TG's own `searchQuery`, now gone.

## Found between the two rounds, and fixed
- **A new bookmark group while the app starts.** The button waits for the app to be up, and by then TF has put the sidebar back as it was left, maybe closed or on another view.
  The group's name field was then out of sight and the name went into the note, the fault TF fixed for new folders. The button now runs "Show bookmarks" first (`bookmarksView.ts`).

## Tests changed
- **`test-s1208-tf.mjs`**: one route is gone. It used "New folder" in a bookmarked folder's menu, and TG gave bookmarks Obsidian's own menu, without that item. The check now takes
  "New folder" from the file list's menu while the app starts, with the sidebar saved closed on Search, which needs the same line of TF's.
- **`test-s1208-tg.mjs`**: part 11 starts with the sidebar saved closed on Files, and looks at where the keyboard is and at the note. New part 12: a bookmarked search takes the
  keyboard to its field; a restart comes back on Bookmarks with a closed group closed; "Bookmark current search" has the search that came back.
- **Without the two guards** (the group button's, and TF's `select("files")` for a new folder): 3 checks of part 11 fail and part 12 can't go on, and TF's 2 for "New folder" fail; both names went into the note.

## Checks of this merge
All through gheavy.
- `tsc`: pass. `vitest`: 2503 of 2503. `test-s1208-tg`: 85 checks pass. `test-s1208-tf`: 103. `test-s1208-te`: 91. `audit:offline`: pass. `cargo test --offline`: 447 pass, 8 ignored.
- **Two things failed in the first full run:** "is quick on a long note" (`unlinked.test.ts`, 314 ms of 300), the timing test known for it, which passed alone and in a second full run;
  and a check of the new part 12 that bookmarked a search already bookmarked, which Grove doesn't do twice. The check was wrong and is corrected; no source changed after that run.
- Also run: `test-s1208-si` (72), `test-s1208-tc` (63), `test-calendar` (28), `test-daily-notes` (11), `test-settings-import` (14), `test-pdf` (15), `test-search-commands` (10), `test-tabs`,
  `test-startup-chunk`, `test-r2-s1-reload` (39), `test-r27q` (74): pass.
- **Not run on the merge:** the rest of the `npm test` list and the real app (last on 62e1d536, before r2 and without TE and TF).

# Integration review int1 fixes (`FIX_TG_int1.md`, `REVIEW_TG_int1.md`)

Both findings held up and are fixed. No Rust file changed.

- **What was wrong.** "Bookmark heading under cursor" took its heading from the syntax tree, and a jump looked for a line that starts with `#`. A heading underlined with `---` or `===`
  was saved and then not found, or a later `## ` of the same text was opened.
- **Now** (`editor/headings.ts`, `headingTargets`): one list of a note's headings and their #targets, read from the tree. The command saves from it and `headingPos` jumps by it.
  `headingPos` takes the editor's state in place of its text. `[[Note#Heading]]` links use the same jump, so they reach these headings too.
- **More of the kind, found on the way and fixed:**
  - A `# ` line inside code took the jump from the heading below it. An indented heading was not found.
  - A heading underlined below two lines was saved by its first line only; its target is now both lines.
  - A `#` in a heading's text (`C# notes`) divided the target. It is a space in one now: the bookmark is `#C notes`.
  - The `---` that ends the properties made their last line a heading for the command. The Outline already left it out.
- **Nit:** part 12 of `test-s1208-tg` opens the restored group "Shut" and looks for "inside".

## Known limits of int1
- Of two headings with the same text a bookmark or link goes to the first, as before.
- An embed of an underlined heading's section (`![[Note#Budget]]`) is still not found: `embedSection` reads `#` lines. Link completion offers a heading of two lines by its first line,
  which the jump does not know. Neither worked before; completion is TE's.

## Tests of int1
All through gheavy.
- **New part 13 of `test-s1208-tg`** (7 checks): the command run below a heading, the caret moved away, the bookmark clicked, and the line the caret is on. An underlined heading with a later `## ` of
  the same text, one with `===`, one of two lines, one below code with the same line, an indented one, `C# notes`; and no bookmark from properties alone.
- **On db22b74e's source** all 7 fail: the first goes to the `## Budget` further down. The new check of part 12 passes there, as the fold was right.
- **New unit tests** (6) in `headings.test.ts`: the targets of each kind, and that each leads back to its line. Older tests of `headingPos` pass a state; so does `test-links-embeds-edge.mjs`.
- `tsc`: pass. `vitest`: 2509 of 2509. `test-s1208-tg`: 93 checks pass. `test-s1208-tf`: 103. `audit:offline`: pass.
- **Failed on the way:** the first run stopped on two test files not yet changed for the new `headingPos` (`searchPropsEdge.test.ts`, `test-links-embeds-edge.mjs`); no app source changed after it.
  In the second, "sorts 10,000 rows inside the 50ms ceiling" (`bases/edge.test.ts`) took 57 ms; it passed alone and in the whole suite after that.
- Also run, as links use the jump: `test-s1208-te` (91), `test-links-embeds-edge` (144), `test-links-embeds-edge-browser` (49), `test-link-subpaths` (47), `test-startup-chunk`: pass.
- **Not run:** the rest of the `npm test` list, the real app, and `cargo test`, as no Rust file changed.

## Net change with int1
App source without tests, against db22b74e: +32 −27 over 4 files.

# Integration review int2 fixes (`FIX_TG_int2.md`, `REVIEW_TG_int2.md`)

Both findings held up and are fixed. No Rust file changed.

- **1, headings alike but for a #.** int1 put its "a # is a space" into `headingTarget`, which links, embeds and completion share, so `[[Note#C notes]]` and its embed went to an earlier `## C# notes`.
  `headingTarget` is main's again. `findHeading` (`editor/headings.ts`) looks for the heading with exactly the target's text first, and only when there is none for one that has it but for a `#` or `^`.
- **2, headings that begin with a ^.** A target is a block's only if it is an id: `^` with letters, digits and dashes to its end. `^start pattern` is a heading's. A looser id without spaces (`^my_id`),
  which main follows and Obsidian doesn't, is looked for after the headings. A bookmark is saved without the `^` (`#start pattern`), so even a heading that reads as an id (`^abc`) has a target of its own.
- **The command checks what it saves** (`targetOf`): the target, as Obsidian writes it or else as the heading is written, has to lead back to that heading. When neither does, nothing is saved and a notice says why.
  So the second of two headings with the same text is refused; before, its bookmark opened the first.
- **Embeds and hover previews use the same headings** (`embedSection`), read from the parsed note. An embed of an underlined heading's section now works, and a section also ends at an underlined heading.
  This takes 2.0 ms where it took 0.2 in a note of 300 headings, once each time the embed is drawn, not while typing.

## Known limits of int2
- The int1 limit on embeds of underlined headings is gone. Still there: a link to one of two headings with the same text goes to the first, and link completion (TE's) offers a heading of two lines by its first.
- `[[Note#C# notes]]` goes to a heading "Notes" if there is one ("Notes" under "C", as on main), and to `C# notes` otherwise. `![[Note#C# notes]]` does the same.
- `#C# notes`, saved when both `C# notes` and `C notes` are there, is told apart by Grove; Obsidian reads it as "notes" under "C".

## Tests of int2
All through gheavy.
- **Part 13 of `test-s1208-tg`**, 16 more checks: bookmarks of the second heading in both orders, underlined, with a leading `^` and as an id; the links and embeds beside them, drawn and followed; `^id` links to
  a line's and a block's own id; the refusal, with its notice. **On 509c83bd's source** 12 fail; the 4 that pass there are guards (the order that worked, and block ids).
- **Unit tests:** `headings.test.ts` has 14 notes, each heading with the target saved for it and the jump back, and two tests of the order of matching and of ids. `blocks.test.ts` has the same for embeds, which fails on 509c83bd.
- `tsc`: pass. `vitest`: 2520 of 2520. `test-s1208-tg`: 109 checks pass. `test-s1208-tf`: 103. `audit:offline`: pass.
- Also run, for links, embeds and previews: `test-s1208-te` (91), `test-links-embeds-edge` (144) and `-browser` (49), `test-link-subpaths` (47), `test-link-display` (29), `test-nested-hover` (34), `test-canvas-hover` (34),
  `test-reading` (61), `test-reading-blocks` (64), `test-s1208-sl` (31), `-sr` (25), `-sw` (27), `-sz` (67), `test-r27c` (22), `test-startup-chunk`: pass.
- **Not run:** the rest of the `npm test` list, the real app, and `cargo test`, as no Rust file changed.

## Net change with int2
App source without tests, against 509c83bd: +91 −62 over 5 files.

# Integration review int3 fixes (`FIX_TG_int3.md`, `REVIEW_TG_int3.md`)

The finding held up and is fixed. No Rust file changed. int2's notes said that a heading that reads as an id always has a target of its own; it doesn't when another heading has the text without the `^`.

- **Saving** (`targetOf`): a target was taken when it led to the heading's place, also by way of a block's id. Now it has to be found among the headings, and one that names a block is never saved.
  In the review's note (`^abc` underlined on line 1, `## abc` below) the bookmark is refused, with the notice.
- **Finding a block** (`isHeadingText`, for jumps in `blockPos` and embeds in `blockPart`): a heading's own text is not an id, so `[[Note#^abc]]` and its embed reach `Real block. ^abc` below such a heading.
  The same for `## ^abc`, and for a `^abc` in a heading of several lines anywhere but at its end.
- **As before:** the id at the end of a heading (`Title ^abc`, or on the last of its lines) is the heading's, and one alone on line 1, not underlined, is an id. When no block has the id, the link goes to the heading that reads so.
- **Embeds keep the last note's headings**, so many parts of one note on a board are not each a parse. `embed_section` in `test-links-embeds-edge` has a median of 0.1 ms for the same note again (2.0 before); the first is still a parse.

## Tests of int3
All through gheavy.
- **`test-s1208-tg`, part 13**, 3 more checks: the review's note: the refusal and its notice, the link to the block, the embed of it. **On 97b29469's source** all 3 fail; it saved `#^abc`.
- **Unit tests:** `headings.test.ts` has 3 more notes for the saved targets, 6 for blocks beside such headings, and one test of the ids that stay ids; `blocks.test.ts` has the same for embeds. On 97b29469's source 9 fail;
  the two that pass there are guards.
- `tsc`: pass. `vitest`: 2531 of 2531. `test-s1208-tg`: 112 checks pass. `test-s1208-tf`: 103. `audit:offline`: pass.
- Also run: `test-s1208-te` (91), `test-links-embeds-edge` (144) and `-browser` (49), `test-link-subpaths` (47), `test-link-display` (29), `test-nested-hover` (34), `test-canvas-hover` (34), `test-canvas-cards` (48),
  `test-canvas-drops` (65), `test-canvas-lazy` (18), `test-reading` (61), `test-reading-blocks` (64), `test-s1208-sl` (31), `-sr` (25), `-sw` (27), `-sz` (67), `test-r27c` (22), `test-startup-chunk`: pass.
- **Not run:** the rest of the `npm test` list, the real app, and `cargo test`, as no Rust file changed.

## Net change with int3
App source without tests, against 97b29469: +73 −58 over 3 files.

# Integration review int4 fixes (`FIX_TG_int4.md`, `REVIEW_TG_int4.md`)

The finding held up and is fixed. No Rust file changed.

- **What was wrong.** A link found a block's id in any case, an embed only as written. int3 made an embed go to the heading that reads as the id when no block has it, so with `Real block. ^AbC` below such a heading
  `![[Note#^abc]]` showed the heading's section, where `[[Note#^abc]]` went to the block. An embed whose id differs in case found nothing before int3 either.
- **Now** (`findBlock` in `editor/headings.ts`): one search for the line that has the id, inline or alone, for links and embeds both. The id is cut off an embed as the note spells it.
- **An id written as the target is comes first**, before one that differs in case only. Without that, an embed of `^abc` would have changed to an earlier `^ABC`. For links this is new: they went to the first of the two.
- **Left as it is, as on main:** for an id alone on a line below a paragraph that follows a `## ` line without a blank between, the link goes to the `## ` line and the embed shows the paragraph.

## Tests of int4
All through gheavy.
- **`test-s1208-tg`, part 13**, 4 more checks: the note of int3 with `^AbC` at the end of the block's line, and alone below it: the link's line, and the embed's text, which is `Real block.` and nothing more.
  **On 5c51d8c9's source** both embeds fail, showing the heading's section; the links pass there and are guards.
- **Unit tests:** `headings.test.ts` has 3 more notes for links (guards: they pass on 5c51d8c9) and one of ids alike but for their case; `blocks.test.ts` has the same for embeds. That one, and the embeds', fail on 5c51d8c9.
- `tsc`: pass. `vitest`: 2535 of 2535. `test-s1208-tg`: 116 checks pass. `test-s1208-tf`: 103. `audit:offline`: pass.
- Also run, the list of int3, with the same counts: `test-s1208-te`, `test-links-embeds-edge` and `-browser`, `test-link-subpaths`, `test-link-display`, `test-nested-hover`, `test-canvas-hover`, `-cards`, `-drops` and `-lazy`,
  `test-reading`, `test-reading-blocks`, `test-s1208-sl`, `-sr`, `-sw` and `-sz`, `test-r27c`, `test-startup-chunk`: pass.
- **Not run:** the rest of the `npm test` list, the real app, and `cargo test`, as no Rust file changed.

## Net change with int4
App source without tests, against 5c51d8c9: +43 −43 over 2 files.

# Integration review int5 fixes (`FIX_TG_int5.md`, `REVIEW_TG_int5.md`)

Both findings held up and are fixed. No Rust file changed.

- **An id in a property.** A link looked for a `^id` in the whole note, an embed in the text below the properties, so `description: See ^abc` took the link. Both now look in the text only,
  code fences counted from its start (`bodyStart` in `editor/headings.ts`); the link's place is still one in the whole note.
- **An id alone on its line, indented.** `findBlock` now returns the whole block: its lines, the line with the id, and whether the id stands alone. A link and an embed take it from there, and neither searches by itself.
  So the limit int4 left is gone too: for a paragraph right below a `## ` line, with its id alone further down, the link goes to the paragraph, as the embed shows it.
- **Found on the way: a property that opens a code fence, a `$$` or a `<!--`** and doesn't close it. The parser takes the properties for markdown, so the text below was part of that, and since int1 a link found none of its
  headings; on main it did. The text is now read by itself when something that began in the properties runs on into it (`headingsIn`). The Outline and Live Preview still read such a note as the parser does, as on main.
- **What changes for a link:** an id that is only in a property, or alone below the properties with nothing above it but blank lines, leads nowhere. It went into the properties; the embed never found it.
- **Still different on purpose:** for an id at the end of a line in a paragraph of several, the link goes to that line and the embed shows the paragraph.

## Tests of int5
All through gheavy.
- **Unit tests:** `headings.test.ts` has 14 whole notes, each with the line of the link (`headingPos`) and the line the embed starts at (`embedPart`), which have to be the same: ids in properties with the block's inline, alone and
  on the first line, properties that hold a fence, a formula or HTML, ids alone and indented. One more for bookmarks below such properties. **On 399d9aae's source** 13 of the 15 fail; the formula and the indented id on the first line are guards.
- **`test-s1208-tg`, part 13**, 4 more checks: the note of int4 with `description: See ^abc`, inline and alone. On 399d9aae's source both links fail (line 4, not 11); the embeds are guards.
- `tsc`: pass. `vitest`: 2550 of 2550. `test-s1208-tg`: 120 checks pass. `test-s1208-tf`: 103. `audit:offline`: pass.
- Also run, the list of int3, with the same counts: `test-s1208-te`, `test-links-embeds-edge` and `-browser`, `test-link-subpaths`, `test-link-display`, `test-nested-hover`, `test-canvas-hover`, `-cards`, `-drops` and `-lazy`,
  `test-reading`, `test-reading-blocks`, `test-s1208-sl`, `-sr`, `-sw` and `-sz`, `test-r27c`, `test-startup-chunk`: pass.
- **Not run:** the rest of the `npm test` list, the real app, and `cargo test`, as no Rust file changed.

## Net change with int5
App source without tests, against 399d9aae: +64 −58 over 2 files.

# Integration review int6 fixes

- The editor and embeds now use the same note mode in `splitFrontmatter`. Both delimiters must start in column one. Trailing whitespace is fine. The index keeps its existing whitespace and BOM handling for parity with Rust.
- With an indented `---` and `See ^abc` in a YAML literal, the jump and embed both select `Real block.` on line 8, whether `^AbC` is inline or on its own line. The literal remains an unknown, read-only property. Editing the title below it preserves the literal exactly.
- With an indented opener, both readers keep the paragraph in Markdown. The jump goes to the ID on line 2 and the embed includes the paragraph from line 1.
- All four new tests failed against 8d3ab833 in the focused Vitest run through gheavy.
- Through gheavy after the fix, `tsc --noEmit`, Vitest (2,554 tests across 160 files) and `npm run audit:offline` passed. The TG browser script ran through gheavy but stopped before any checks because the sandbox denied listening on 127.0.0.1 (EPERM). Approval requests for a loopback run failed.

# Integration review int7 fixes

- Kanban property edits now require a column-one closing `---`. The Rust index and both parses in the native writer share `props::frontmatter`. The TypeScript index, note reader, property writer and template merge share the same fence check. Rust tag indexing follows the same closing rule.
- Both writers also verify the original closing line and line ending after editing. Native raw frontmatter and the mock backend now skip indented rules. Property indexing and edits still tolerate leading whitespace on the opener. A closer may have trailing spaces only. The two old spaced-fence inputs now expect no properties or refusal with unchanged text. Separate positive cases cover trailing spaces.
- A shared index case checks the full unknown scalar and the status below it. Two shared property-edit cases compare the entire note after inserting or updating status below a literal containing an indented rule. Both preserve the literal, blank line and body.
- Verification was blocked before execution. The sandbox denied write access to gheavy’s shared lock and escalation requests failed. Neither the baseline failures on 16a007cf nor the fixed TypeScript, Vitest, Rust and offline audit runs were verified. The browser script did not run, so loopback access was not checked this round.

# Integration review int8 fix

- Native link resolution now recognizes only column-one `alias` and `aliases` keys. Indented list items still count under a genuine key.
- The regression checks that `[[Project]]` resolves to Z.md even when A.md contains an indented rule and `aliases: [Project]` inside a YAML literal. It also checks that `[[Local]]` resolves to A.md through the list below the literal.
- `git diff --check` passed. The focused Rust test could not start because the sandbox made gheavy’s lock read-only and the approval request failed.
- Follow-up from int8: align the TypeScript and Rust search region readers with the column-one closing rule and cover section and block searches through YAML literals.
