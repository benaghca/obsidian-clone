# S1208 SK: a fifth day in the real app

Branch `rebuild/s1208-sk` from main 3d6e758. Brief: `S1208_SK_TASK.md`. The ranked findings, with steps for everything left open, are in `S1208_SK_FINDINGS.md`.

## How the day was run
- **Build.** The real Tauri app, as a dev-URL debug build (`cargo build --offline`, `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sk`, through the gate). It loads the page from this worktree's Vite, so page fixes were checked by restarting the app, and only the capability fix needed a rebuild.
- **Isolation.** Only inside a private headless sway with its own socket: `GDK_BACKEND=wayland`, `DISPLAY` unset, input through vinput, screenshots through grim, all on that socket.
- **Harness** (`scripts/sk-day/`, not in `npm test`). `session.sh` starts and stops sway, Vite, vinput and the app. Before each launch it resolves the vault's real path and refuses anything but a directory of mine directly at `/tmp/grove-s1208-sk-*`, so `..` or a symlink cannot lead out. It writes that checked path to the app's config every time, so a choice saved by an earlier run is never reused unchecked (review r1). `in.sh` sends input and takes screenshots. `ask.sh` puts a question to a page probe. The probe is a dev-only Vite plugin, `scripts/sh-real/probe.mjs` from SH, now taking a client file per round.
  - The SK client, `probe-client.js`, answers named questions: state, text, styles, scroll positions, the active editor's document.
  - It also records input to the first frame after the page changed, keeping any frame gap over 50ms as a hitch.
  - `scripts/sh-real/probe.mjs` changes: it reads its client on each request; a closed long-poll is dropped (a reopened page used to have its first question swallowed); and a question no page answers times out after 20s instead of hanging. A question that times out is also taken off the queue, so a page that comes back later never runs it (review r1).
- **Vault.** Made with `node scripts/sb-day-vault.mjs /tmp/grove-s1208-sk-vault 2026-12-11`. Its path guard accepts SB's and SK's scratch only (`/tmp/grove-s1208-{sb,sk}-*`, directly in `/tmp`, not a symlink), since it replaces the directory it is given (review r1).

## Review r2 fixes (`FIX_SK_r2.md`)
The board update after a move now works in one way (`fileOps.ts` `retargetBoard`/`writeBoard`). For each board that shows the moved file:
- other windows are asked to hold the board, and the hold carries the move;
- this window holds its own saves of the board;
- the board is read with its disk version (`note_version`);
- then, either unsaved text takes the move, or the board on disk is written over that exact version only (`write_note` with `expected`).

Nothing in the vault Rust changed (round SF owns it).

1. **An edit on a stale board during the scan** (blocker 1).
   - Unsaved text whose view was based on the board now on disk takes the move and saves as usual.
   - Unsaved text based on an older board would replace the newer save. It is kept as a conflicted copy (`keepConflictCopy`, also on the new path), and the view drops it and shows the board on disk, which then takes the move.
   - A clean view is shown the version just read before it is written. An edit made during the write is therefore on that version, and the landed write moves it once.
   - The view no longer reloads after a move, so the "load discards its result once dirty" path is gone.
   - Each view now tracks the disk text it is based on (`disk`: set on read, own write, sibling's write and move).
   - Regressions: SK test 2e i–iii hold the `note_version` reply or the version-checked write while a card is dragged. One of them has another program's card saved that the open board hasn't heard of.
2. **A pending edit in another window** (blocker 2).
   - The board's own hold goes through `coordinatePaths(board, board, …, cards)`. The other window takes the move into its own unsaved text and views of that board (`followBoardMove`, a new `cards` hook on the path barrier), saves it, and holds the board until this window has written.
   - While the board is held there, a change on disk that is exactly the board that window already has (its base, moved) keeps its unsaved edit instead of dropping it. Any other change is handled as before.
   - Regression: `saveBarrier.test.ts` "a rename saves another window's pending edit of a board showing the file…". The board is outside the renamed path, and the other window has an edit pending. The edit is saved first and the board then carries both the edit and the new path.
3. **A newer version or a deletion at publication** (blocker 3).
   - The base write is replaced by the version-checked write.
   - A board saved elsewhere after the read is refused and read again; nothing is displaced to a conflicted copy, and no "kept" reply is taken as success.
   - A board deleted after the read is refused: the version-checked write never creates a missing file, and the next read finds nothing.
   - A refused write that was queued keeps its version check on replay.
   - Regression: `saveBarrier.test.ts` "a board saved or deleted elsewhere just before the move's write keeps that version". In the mock, the save or delete lands inside the write call.
   - **Limit, stated plainly.** In the backend's own exchange (`write_note_expected`), another save that lands between the version check and the rename-exchange is displaced into file recovery, and the moved board stays at the path. That window is inside one syscall pair in the vault Rust, and the frontend cannot see it. Closing it is a backend change for the round that owns `vault.rs`.
4. **Undo after a move** (should-fix 4).
   - Every open view's undo and redo snapshots take each move when it lands (`moveCanvasHistory`), whether or not the board on disk had a match. Other windows do the same when told of the move.
   - Snapshots taken later are never rewritten, so a note made again at the old name keeps it.
   - Regressions: SK test 2e v (delete a card, save, rename, undo) and vi (rename, recreate the old name, add it as a card, drag, undo).
5. **Mixed line endings** (should-fix 5). **Limit, stated plainly; not fixed.**
   - The backend's `NoteFormat::apply` turns every line break into CRLF in a board that has any CRLF. So in a board with mixed LF and CRLF, the move's write changes the LF breaks too.
   - Every ordinary canvas save goes through the same code, so the move does what a save already does. A board with only LF or only CRLF keeps its bytes apart from the path. The comparison reads both sides without CR (`plainText`), so CRLF boards are not mistaken for changed ones.
   - Keeping unrelated bytes needs a backend change (vault Rust, round SF).
6. **A redraw under an active editor or gesture** (should-fix 6).
   - A move, or a shown disk version, changes the view's model at once. The board is redrawn only when no card editor is open and no pointer is down: after `pointerup` or `pointercancel`, or a `keyup` or `focusout` once the editor has closed.
   - An edit made meanwhile is applied to the moved model (`editCanvas` never writes a card's `file`).
   - Regression: SK test 2e iv. The user types in a text card while the move's write is held, and keeps typing after it lands. The same editor element stays focused and holds every key, and the saved text and the new path are both on disk.
7. **The older-code label** (nit 7). See "Checks that each test fails on the old code".

## Review r1 (`FIX_SK_r1.md`)
1. **Two splits could lose an unsaved edit.** Fixed: one rewrite of the held text per board path, and views follow in their own models without editing (2a).
2. **A change made elsewhere could be overwritten.**
   - Fixed: a board without unsaved text is changed only by a guarded write over the text that was read, announced as the board's own write. Views that didn't show it read the board again.
   - An edit made meanwhile takes the move (2b).
3. **A second rename could miss the first one's update.**
   - Fixed: board updates queue in the order the moves landed, and are in `writing` and tracked work, so the next rename and a closing window wait for them.
   - No view edits for a move any more, so a quit's edit freeze can't refuse one.
4. **The vault-wide scan was unbounded.**
   - Fixed: at most four reads at a time, beside the link update instead of before it.
   - A text that can't mention the path is skipped without a parse, and history is updated per undo or redo step.
   - Measured with 150 boards (2d).
5. **The whole board was reserialized.** Fixed: only the matched strings are replaced; byte-exact unit test and browser check.
6. **The harness guards.** Fixed: the session checks the real path, and the generator accepts SB's and SK's scratch only.
7. **Evidence.**
   - The Reading loop asserts the active note.
   - Search and replace and source mode were exercised in the real app.
   - The four suite failures known on main are stated as accepted.
8. **Expired probe questions.** Fixed: they are dropped from the queue.

## What changed
1. **Moving a file updates the boards that show it** (`src/fileOps.ts`, `src/canvas/document.ts`, `src/canvas/pending.ts`, `src/canvas/view.ts`, `src/ownedSave.ts`, and in r2 `src/pathBarrier.ts`, `src/main.ts`). This describes the code after review r2; "Review r2 fixes" above says what r2 changed.
   - Before, a rename or move rewrote Markdown links, but each board kept the old path on its file card, which said "File not found: …". Obsidian updates a board's file cards when a file moves inside the app.
   - **Only the path's bytes change.** `retargetFileCards(text, from, to)` finds the `file` string of each file card in the board's top-level `nodes`. It replaces only those strings under the moved path, so every other byte stays as it was: unknown numbers past 2^53, integer-like keys, spacing, escapes, edges and text cards. Text that can't mention the path is skipped without a parse.
   - **In move order, beside the rename.** At the moment a move lands, `relocateHeld` queues its board update behind any earlier move's. The update starts once the file list has the move, and runs alongside the link-update step, so the rename doesn't wait for it. A later rename and a closing window do wait for it: it is in `writing` and tracked as work.
   - **Every board.** At most four boards are looked at a time; one that can't mention the path ends there. For each of the rest:
     - Other windows are asked to hold it, with the move. They apply it to their own unsaved text and views of the board and save it first. This window holds its own saves of it, and reads it with its disk version.
     - **Unsaved text this page holds** takes the move once (`OwnedSaves.rewrite`) and saves as usual, if it was made on the board now on disk. If it was made on an older board, it is kept as a conflicted copy and the view shows the disk.
     - **Otherwise the disk.** Clean views are shown the version read. The board is written only over that disk version (`expected`). A board saved or deleted since is never replaced or recreated; it is read again, up to three tries. When the bytes land, an edit made in the board meanwhile takes the move as well. The vault is told as the board's own write (`OwnedSaves.echo`), so no open view drops that edit or reloads for it.
   - **Open views follow in their own models.** Each view of the board (`trackCanvas`, which existed but had no caller) updates its own text. It never edits for the move, so a split holding an older copy can't replace another split's unsaved edit. A clean view that doesn't show what was written takes it. The redraw waits while a card editor is open or a pointer is down.
   - **Undo and redo.** Every open view's snapshots take each move when it lands, whether or not its board shows the file now. Later snapshots are left alone.
   - A board that still can't be updated is logged, and the rename still succeeds. The file moved; only the card is stale, as before.
   - Text-card `[[links]]` are not touched. Obsidian's forum (thread 49222) reports that its link updater historically didn't cover them either, so that is left as a known gap.
2. **A note opened in Reading view starts at its top** (`src/noteEditors.ts`).
   - Before, every note opened while its tab was in Reading view landed 76px down: "Properties" was at the top edge and the inline title above it, out of sight. This happened from the quick switcher, the explorer or a link.
   - **Cause.** `workspace.open` focuses the editor. WebKitGTK's user agent says `Version/60.5 Safari/605.1.15` (read from the real app), and CodeMirror 6.43 turns `preventScroll` off for "Safari 26 or later", which it judges from that number. So every focus is plain: CodeMirror restores the scroll at once, and about 50ms later WebKit reveals the focused non-editable content by scrolling its top edge, below the inline title, to the top. A note already open stayed put on Ctrl+E only because its content already had focus.
   - **Fix.** A pane editor's `focus()` first focuses Reading-view content with `preventScroll: true` when it isn't already focused. Editable content keeps CodeMirror's own focus, which keeps the caret in sight.
3. **The window title follows the note** (`src-tauri/capabilities/default.json`).
   - `syncTitle()` has called `setTitle` on every switch since 2026-10-23. The capability file never allowed `core:window:allow-set-title`, so each call was refused with an unhandled rejection in the console, and the title never changed.
   - The permission is now granted, and the file's description says so.

## Tests
- `scripts/test-s1208-sk.mjs` (browser, added to `npm test`):
  - **Part 1.** Before the app loads, the page gets WebKitGTK's exact user agent and vendor, and a `focus()` that moves focus without `preventScroll` scrolls the element into view a moment later, as WebKit's does. The test then opens four notes in Reading view through the quick switcher. Each must start at scroll 0, with its inline title in view and the focus in the content.
  - **Part 1** also checks that each quick-switcher open made the requested note the active one (review r1).
  - **Part 2.** A board with a file card for `SK/Ref note.md#Plan`, a picture card, a text card with an unknown key, and an edge.
    - **2a: two splits** (review r1, blocker 1). The board is opened, then split with "Split right" from the palette. A text card in the left split is dragged with the mouse while the board's saves are held, so the move is unsaved. Then the note is renamed from the explorer's menu. The saved board must have the new path and keep the drag. Both splits must show the renamed card. Ctrl+Z in the left split must undo the drag and keep the new path, and Ctrl+Y must redo it.
    - **2b: a change from elsewhere** (blocker 2). Another writer adds a card to the board on disk. The open, clean board hasn't shown it yet; the test records that it hadn't. Then the note is renamed. The board on disk and on screen must have both the other writer's card and the new path.
    - **2c: closed board, folder renamed.** The card must follow the folder, and every other byte must be as the other writer left it.
    - **2e: replies held while the user works** (review r2). Its own note `SK2/Pin.md` and board `SK2 board.canvas`. The page wraps `api.noteVersion` or the board's version-checked `api.writeNote` so that the next call waits until the test lets it go.
      - i. The read is held while a card is dragged. The drag and the new path must be on disk, with no conflicted copy.
      - ii. Another writer saves a card the open board hasn't heard of, then the read is held while a card is dragged. The other writer's card and the new path must be on disk, and the drag kept as one conflicted copy, also on the new path. The board must show the other writer's card.
      - iii. Another writer saves a card again, then the write is held. The board must show the version read before it is written. Then a card is dragged. The board on disk must have both cards, the drag and the new path, with no conflicted copy.
      - iv. The user types in a text card while the write is held, and keeps typing after it lands. The same editor element must stay focused with every key in it, and the text and the new path must be on disk.
      - v. A file card is deleted and saved, then its note is renamed, then Ctrl+Z. The card must come back on the new path.
      - vi. After a rename, a note is made again at the old name, added with the board's add-note button and dragged, then Ctrl+Z. The new card must keep the old name, and the renamed card its new one.
    - **2d: many boards** (items 3 and 4). There are 150 boards of 41 cards each, 15 of which show the note. The note is renamed twice in a row through the explorer, as fast as the menu allows. All 15 must end on the second name, a board without the card must keep its bytes, and the time to each rename and the longest frame gap are recorded. Following one move in a 46 KB board text is also timed.
- `src/canvas/document.test.ts`: `retargetFileCards` gives exactly the input with only the matched paths replaced. The input has a number past 2^53, integer-like keys, odd spacing, an escaped `\/` path, a text card with a `file` key, and an edge label with the path. A folder move moves every card under it and only those (not `People/Ada.md.png` or `Peoplex/…`). Broken or non-board text returns null.
- `src/saveBarrier.test.ts` (review r2):
  - **Another window.** It has an unsaved edit of a board outside the renamed path. The rename hands it the move with the board's hold, the edit is saved first, and the board ends with both the edit and the new path.
  - **Save or delete at the write.** In the mock, another writer saves one board, and deletes another, inside the version-checked write. The saved board keeps the other writer's card and takes the move when read again. The deleted board is not created again.
- `src/windowPermissions.test.ts`: each Tauri window call the frontend makes (set title, minimize, toggle maximize, fullscreen, drag regions) has its permission in the capability file.

## Checks that each test fails on the old code
All runs went through the gate, one at a time.
- **`test-s1208-sk.mjs`.** Every check passes on this branch. For the old runs, `noteEditors.ts`, `canvas/{view,pending,document}.ts`, `fileOps.ts` and `ownedSave.ts` were put back to the version named, with `CHECK_SOFT=1`.
  - **The round-1 head, ea24d239** (review r1). The page files were taken from aa70d541 with `git show aa70d541:…`. ea24d239 differs from it only in `NOTES_S1208_SK.md` and `S1208_SK_FINDINGS.md`, so its code is the same.
    - Two splits: the saved board lost the unsaved drag (`words.x` 0, blocker 1).
    - A change from elsewhere: the other writer's card was lost from disk and from the board (blocker 2).
    - Every other byte: the board was reformatted (item 5).
  - **The round-2 head under review, fe405e79** (review r2). The page files were taken with `git show fe405e79:…`. `canvas/{view,pending,document}.ts`, `fileOps.ts`, `ownedSave.ts`, `pathBarrier.ts` and `main.ts` were put back, then restored. 10 checks fail, all in 2e:
    - i, ii: "the reply is held" fails, because that code never asked for the board's disk version.
    - ii: no conflicted copy.
    - iii: the board did not show the version read before writing it. The board on disk lost the other writer's card `later` (blocker 1).
    - iv: the editor was destroyed by the redraw (`same: false`), and the keys typed after the write were lost (`"Plain words one two"`).
    - v: Ctrl+Z brought the card back on the old path `SK2/Pin 5.md`. The next check, that the card follows the next rename, fails as a result.
    - vi: undo redirected the new card from `SK2/Pin 6.md` to `SK2/Pin 5.md`, the earlier name.
    - Every check before 2e, and 2d, still passes there.
  - **`saveBarrier.test.ts`, the two r2 tests, on fe405e79's files.** Both fail.
    - The other window was never asked, so the order was only `["board follows the move"]`.
    - After the save at the write, the board stayed on `Old.md`.
  - **3d6e758.**
    - The first Reading-view open is scrolled 76px, with its title at −44px.
    - The two-split, undo, redo, change-from-elsewhere, folder-rename and 150-board checks fail, because no card follows a move.
  - **Not reproduced headless.** The two quick renames ended on the second name with aa70d541's code too: the ordering gap of item 3 didn't open in headless Chromium. The queue closes it by construction, as described above.
  - In headless Chromium only the first Reading-view open reproduces the scroll. The later ones open into a pane whose content already has focus, so no reveal happens there. In the real app every open did.
- **`windowPermissions.test.ts`.** It passes now. With 3d6e758's capability file it fails: 2 of its 6 tests.
- **Type check, unit tests and related browser tests.**
  - `tsc --noEmit` exits 0.
  - Review r2: vitest 96 pass in `src/canvas`, `saveBarrier`, `fileOps` and `pathBarrier`.
  - Review r2: the same ten browser tests pass, plus `test-canvas-drops` (61, 48, 46, 72, 54, 65, 32, 49, 26 and 65 PASS lines).
  - vitest: 163 tests pass, covering `src/canvas`, `windowPermissions`, `fileOps`, `saveLoss` (the `trackCanvas` tests), `saveEpoch` and `saveBarrier`.
  - Browser tests that pass:
    - `test-canvas-board-menu`, `-cards`, `-controls`, `-create`, `-edges` (undo, redo, saves);
    - `test-obsidian-vault` (rename with `alwaysUpdateLinks`);
    - `test-drawing-commands`;
    - `test-r22-bugs`;
    - `test-explorer-drag` (moves).

## In the real app, before and after
| What | 3d6e758 | This branch |
|---|---|---|
| Rename `Notes/Grove launch` with Week board open | card keeps `Notes/Grove launch.md`: "File not found" (seen with Ada Park in the day) | board file says `Notes/Grove launch 2027.md` 1.5s after Enter; the card shows the note; screenshot `d22-canvas-renamed.png` |
| r1: the same with Week board in two splits ("Split right" from the palette) | as above | `diff` of the board file shows exactly that one path changed. Both splits show "Grove launch 2027", the rename added no undo step, and no frame gap over 50ms. Renaming it back gives the board's original bytes (`cmp`). Screenshot `e3-two-splits.png` |
| Rename it back with the board closed | as above | board file back to `Notes/Grove launch.md`, valid JSON, other cards unchanged |
| Open a note in Reading view (quick switcher, explorer), four notes | scroll 76px each time, inline title hidden | scroll 0, title in view, focus in the content |
| Window title after switching to Compost | stays on the first title; console: "window.set_title not allowed" | sway's tree shows "Compost - grove-s1208-sk-vault - Grove", the same as `document.title` |

**Also exercised in the real app in r1.** The first day didn't record these.
- **Search and replace.** Ctrl+H in Compost opens the find-and-replace bar at the top of the note; the caret starts in Replace. Find "months", replace with "seasons", Replace all: the one match changed on disk. Inputs painted 16ms after the key at the median, 24ms at worst, with no frame gap over 50ms.
- **Source mode.** "Toggle Live Preview/Source mode" from the palette showed the raw front matter. The palette opened in 13ms and the switch painted 13ms after Enter. Typing in source mode took 7ms per key at the median and 8ms at worst (18 keys). Undo removed it on disk, and the palette toggled back to Live Preview.

**Many boards, measured in headless Chromium (2d).** 150 boards, 15 showing the note.
- Two renames through the explorer: the first showed in 334ms and the second in 656ms, including opening the menu and typing the name.
- Every board was on the second name 657ms after the first Enter.
- The longest frame gap was 17ms.
- Following one move in a 46 KB board text takes 0.49ms, or 0.015ms when the text doesn't mention the path.

Feel was unchanged by the fixes. For the measured typing, menus, switching and search, see the findings' "Checked and fine" table. The Reading-view fix only adds one `focus({preventScroll:true})` when a non-editable view takes focus.

**Review r2, in the real app** (private headless sway, the r1 debug build, page from this worktree's Vite).
- Four boards in the scratch vault show `SKR/Target.md`: a CRLF board, a mixed one (11 CRLF, 11 LF), an LF one, and one more LF one.
- The note was renamed to `Target 2` from the explorer's menu. That goes through the real `note_version` and the version-checked write on disk.
- The CRLF and LF boards are byte-identical except for the path (`"SKR/Target.md"` → `"SKR/Target 2.md"`), with no conflicted copy.
- The mixed board came back all CRLF (22 CRLF, 0 LF). That is the limit stated in r2 item 5.
- Not done in the real app this time: the same rename with the board open. The explorer row of the board was off screen in this vault, and the scripted run stopped. The open-board path is covered by 2a, 2b and 2e in the browser and was seen in the real app in r1 (`d22`, `e3`). The session was stopped and nothing of this round was left running.

## Net line change
Against main 3d6e758, after review r2:
- **Product code:** +376 / −14, net +362 (`fileOps.ts` +135, `canvas/pending.ts` +67, `canvas/document.ts` +64, `canvas/view.ts` +54, `ownedSave.ts` +19, `noteEditors.ts` +11, `pathBarrier.ts` +9, `main.ts` +2, `capabilities/default.json` +1).
- **Tests:** +554 / −1.
- **Day harness:** +294 / −10.
- **Docs:** this file and the findings.

## Full `npm test`
Review r2: run through the gate on this commit's tree, with this worktree's `node_modules` linked from `grove-s1208-ob` as set up. Every step of the `test` script ran in order, carrying on past a failure, since `npm test` itself stops at the first one.
- **vitest:** 2229 of 2229 pass.
- **Browser and node steps:** 4,877 PASS lines, `test-s1208-sk.mjs` included. Every step passes except the same four as in r1, which also fail on 3d6e758's source (checked in r0):
  - `test-r27a.mjs`: "status bar is a right-hand cluster".
  - `test-r27g.mjs`: "pills are 13px normal text, padded 8px 12px, with the icon and label on the left".
  - `test-canvas-notes.mjs`: the page throws "Failed to resolve module specifier \"@codemirror/state\"".
  - `test-math.mjs`: "KaTeX fonts are loaded from the app itself".

  They are known on main, and per the review they stay acceptable for this round. The last two look like the dev server's dependency setup with the linked `node_modules`; the first two are layout checks for whoever owns those files. All four are logged in the findings (item 9).
- In r1 the one vitest failure was the timing test `unlinked.test.ts` "is quick on a long note" (319ms), which passed 4 of 4 alone. It did not recur in r2.
- The tracked screenshots were restored with `git checkout -- rebuild/round*-shots`.

## Known gaps
- Text-card `[[links]]` on a board are not updated on a move (see above).
- A board that keeps changing during three read-and-write tries is logged and left on the old path.
- Review r2 limits (vault Rust, not changed): a save that lands inside the backend's version-checked exchange goes to file recovery; a board with mixed line endings comes back all CRLF.
- Review r2: another window keeps an edit made during the board's hold only when the board on disk is exactly what it already has, moved. Any other change on disk is handled as before (the edit is dropped and the board reloaded). This relies on the backend's change event reaching it before the hold's release; it was not run with two real windows.
- Review r2: an edit made on an older board than the one on disk is kept as a conflicted copy, not merged.
- Review r2: undo and redo now take a move up front. A view with 200 snapshots that all mention the moved file costs about 105ms once (r1's measurement). Snapshots that don't mention it are skipped by a string check, about 0.015ms each.
- A board whose read fails is skipped silently, as an unreadable board was before.
- After a move, the board menu's Undo and Redo can be enabled for a step that only differs by the moved path. Such a step is skipped when used.
- The ordering of two quick renames (item 3) is made by the queue. Its gap never opened in headless Chromium, so the test checks the outcome, not the race.
- Reading-view keyboard paging, Escape in the search field, the Backlinks headings while a base is active, and SB finding 4 are logged in the findings, not fixed.
- Not touched (other rounds' files): `properties.ts`, `tables.ts`, `wikilinkComplete.ts`, `canvas/cards.ts`, `folder_dialog.rs`, `pdf_export.rs`, the vault Rust.
