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

## Review r9 fixes (`FIX_SK_r9.md`)
The vault Rust is unchanged.

1. **Two windows' drawing edits, one lost before the guarded replay** (blocker). Two pages' records of one drawing, with different text, now count as independent edits in `vaultWrite.ts` `ancestry`, as two pages' records of a board without a base already did. A drawing's saves carry no base, so nothing says which one is later.
   - The same rule now applies in all three places: a page storing its record doesn't remove the other page's record (`releaseLosers`), and neither does the next start (`takeNote`, `rememberNote`). The record that isn't replayed is kept aside as a conflicted copy (`keepAside`).
   - The replayed one meets the drawing on disk as in r8: if that drawing has other text, it stays, and the record goes into a copy too.
   - One page's records of a drawing, and a markdown note's records, still go by generation, as before.
   - Regressions (`replayBase.test.ts`): two windows hand off different edits of `F.excalidraw` while a third program saved a newer one, in both orders:
     - "… the later one stored over the other's record, both survive beside a newer drawing": the second window has the higher generation and stores its record while the first's is there;
     - "… that both reach the next start both survive beside a newer drawing": the first has the higher generation.

     The newer drawing stays on disk, both windows' drawings are kept in `.excalidraw` copies, and a restart makes no more copies.

**Checks, review r9** (all through the gate, one at a time):
- **New code:**
  - tsc 0.
  - vitest 426 of 426 in the related files.
  - `test-s1208-sk` 162 PASS lines.
- **Old code:** on 5fc89d8e's page files (`git show`, then restored), both r9 tests fail, each keeping only one window's drawing (`["drawing right"]`, `["drawing left"]`).
- **Real app:** the run in the private headless sway, with real pointer and keys, passed every step as in r8:
  - hover-only connection points;
  - the drag saved `w → b`;
  - another program's card was shown;
  - both copies were kept after the outside replace and delete;
  - the open-board rename moved the cards.

  Five keys painted at a median of 5ms, at most 14ms. No sway, app or Vite of the session was left.
- **Full `npm test`:**
  - vitest 2267 of 2267;
  - 4,967 PASS lines in the browser and node steps;
  - only the same four known failures (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`).

  The tracked screenshots were restored.
- **Size:** the change is 2 product lines in `vaultWrite.ts` (the rule and its comment) and 44 test lines.

## Review r8 fixes (`FIX_SK_r8.md`)
The vault Rust is unchanged.

1. **A drawing record written over a newer drawing** (blocker). A drawing's saves carry no base, so its record took the unconditional write when no landed save was known to hold it. A drawing now replays as a board with no base does (`writeUnbasedBoard`, review r6), which keeps both versions:
   - a drawing on disk with other text stays, and the handed-off one is kept as a conflicted copy beside it, through the same copy keeper;
   - a drawing with the same text is left alone;
   - one that can't be read is created only if it is still missing.

   This covers records from before S1208 SK as well.

   Regressions (`replayBase.test.ts`):
   - "a drawing handed off with no base is kept as a copy beside a drawing changed elsewhere, not written over it";
   - "a drawing's record whose edit was dropped before a later save is kept as a copy, not written over that save". This one uses the real owner in one module instance.
2. **An edge the user removed with its card, kept because another split reconnected it** (should-fix 1). The view now passes the edges the user removed (the selection's edge set) to `rebaseCanvas`. Those go by id, wherever they end on the board now. Only an edge that went just because its card did is checked against its current ends (r7).
   - Regression: `document.test.ts` "a stale split's removal of a card and, in the same selection, the edge another split reconnected away from it removes that edge".
   - In the browser, SK test 2f h7, with real pointer input, saves held:
     - the left split reconnects edge `e7` from b to c by dragging its end;
     - the right split, drawn before, selects card b and Shift-clicks the edge;
     - Remove from the context menu takes both.
     Card b and the edge must be gone, and card c must stay.
3. **The rename scan skipping a board with a UTF-8 BOM** (should-fix 2). `fileCards` in `canvas/document.ts`, which the rename scan, `filePathMoves` and `applyFileMoves` all use, reads past a leading BOM. It keeps its places in the text as given, so a patch keeps the BOM and every other byte. The backend also keeps a file's BOM on write.
   - Regressions: `saveBarrier.test.ts` "a closed board with a UTF-8 BOM follows a rename, keeping the BOM and every other byte". As the backend does, its plain read drops the BOM and its versioned read keeps it. The board has a number past 2^53 and the old path in a text card.
   - `document.test.ts` "file cards are found past a UTF-8 BOM, and a move keeps it".
4. **Nit.** `readBoard` no longer keeps a token beside the read's entry. The entry's identity is enough: a newer read puts a new entry in place, and a read is sent again only from the latest reply.

## Review r7 fixes (`FIX_SK_r7.md`)
The vault Rust is unchanged.

1. **A board's record retired by an unrelated count** (blocker).
   - A board's or drawing's handoff record is now retired early in this page only with evidence that a landed save held its edit. Without that, it goes to its checked write, as another page's record does.
   - How the evidence works: the owner of a board or drawing (`ownedSave.ts`) now takes each edit's generation from the page's path clock (`bumpPathGen`), the same clock its records carry. It also tracks the first edit its text holds, reset when the unsaved text is dropped. When a save lands, the owner records that span of generations as on disk (`vaultRoot.ts` `markLanded`), and the replay's shortcut checks it (`landedHolds`).
   - What no longer retires a record: a file-card scan, or a failed save, that only counted the path on. Nor does a save after the edit was dropped, as when another writer replaced the board.
   - The shortcut for a markdown note is unchanged: its editor's generation is the path clock's, as before.
   - Regressions (`replayBase.test.ts`), with the real owner, the handoff and the retry in one module instance:
     - "a board's record is not retired in the page that handed it off by a path count no save of its edit reached";
     - "a board's record is retired by a later save of the page that holds its edit, and not by one after the edit was dropped". The second half is kept as a copy.
2. **Two first reads keeping each other blank** (should-fix 1). `readBoard` now has one current read per board. A newer read takes over the callers of the one it overtook, so every caller gets the latest read's reply, read again if a save of this page landed while it was out. A view's first read no longer reads again when overtaken. Change events (`checkBoard`) waiting on one read are told once.
   - Regressions: `pending.test.ts` "two splits' first reads of one board, answered in the order they were sent, both get the board". The test has the overtaken caller read again, as the r6 view did. The r6 read-order test now checks that the overtaken caller gets the newer reply.
   - In the browser, SK test 2f h6 puts back a layout with the board in both splits, with the backend answering reads in order, 40ms apart, and checks that both splits show the board.
3. **A stale split's card removal dropping a reconnected edge** (should-fix 2). `rebaseCanvas` no longer removes an edge by id when the edit dropped it only with a card it removed. Such an edge goes only if one of its ends, as the page's board has them now, is that card. An edge the edit removed itself still goes. Regression: `document.test.ts` "a stale split's removal of a card keeps the edge another split reconnected away from it, and an explicit edge removal still removes it".
4. **Nit.** The comment above `keepInput` in `canvas/view.ts` and the g4 line of the test inventory below now describe the editor closing at once. The test's own g4 comment already did.

## Review r6 fixes (`FIX_SK_r6.md`)
The r5 design stays. Where a path can't tell which of two texts is newer, both are kept: one on the board, one in a conflicted copy. The vault Rust is unchanged.

1. **A label committed in a split** (blocker 1). The group and edge label editors commit only once they close, after `endInput` has cleared the open editor, so `changed()` never saw them. `endInput` now checks the closing editor against the page's board before anything is committed. If another split's unsaved edit removed its group or edge, or changed that label, the typed label goes into a conflicted copy, nothing is committed, and this view takes the page's board. The text card goes through the same check. Its per-key commits were already covered by the rebase in `changed()`. Regressions: SK test 2f h1 to h4, with real keys in two splits: a group removed, one group relabeled in both splits, an edge removed with its card, one edge relabeled in both splits.
2. **Handoff records decided by base, not generation** (blocker 2).
   - Between two pages, a generation says nothing, so `vaultWrite.ts` `ancestry` decides by base: a record written over the other's text follows it, whatever the counters say. Two pages' records with bases, neither written over the other, are independent, as in r5, and so are two pages' records of a board where either has no base. One page's records, and two notes with no base, still go by generation, as before. `releaseLosers`, the load (`takeNote`) and `rememberNote` all use it, so a descendant is never discarded by a counter.
   - The replay's shortcut that retired a record once `pathGen` passed its generation now applies only to this page's own records. `pathGen` is this page's count, and a board scan advances it. Another page's record goes on to its checked write.
   - Regressions: `replayBase.test.ts` "a later window's record written over a board an earlier record left is not retired by that record's higher generation", and "another window's record whose write failed is not retired by this page's path generation".
3. **A board handed off with no base** (blocker 3). A record from before S1208 SK, or from a page that never read the board, replays through `writeUnbasedBoard`. If the board on disk has other text, it stays and the replayed board is kept as a conflicted copy. If it has the same text, nothing is written. If it can't be read, the board is created only if still missing (a create refuses an existing file). Regression: `replayBase.test.ts` "a board handed off with no base is kept as a copy beside a board that changed, and created where none is".
4. **Undo after a rebased edit** (should-fix 1). When an edit is made on another split's unsaved board, or a view takes that board when a label editor closes, every step of this view's undo and redo takes that split's change too (`takeShared`, with `rebaseCanvas`). An undo then reverses only what this view did. Regression: SK test 2f h5.
5. **A rejected split reconnect** (should-fix 2). `rebaseCanvas` checks a reconnect against the page's board as it is patched. A reconnect to a card that is gone there is left out, and the edge stays as it was, with its label and fields. Only a new edge with a missing card is dropped. Regression: `document.test.ts` "a split's reconnect to a card another split removed keeps the edge as it was".
6. **A split's first read** (should-fix 3). Every read of a board for this page now goes through `pending.ts` `readBoard`: a view's first read (`load`), a change event's, and the read once a copy is kept. A reply from before a save of this page landed is read again. One a newer read overtook is not taken, and `load` reads again. Regression: `pending.test.ts` "a board read from before this page's save landed is read again, and one a newer read overtook is not taken".
7. **A kept-aside copy whose source record can't be removed** (should-fix 4). A copy that keeps another record (`keepAside`) is done only once that record can no longer replay. When the copy's create lands, its retirement goes through `settleOrOwe`, which removes the record or leaves a marker naming it, and stays owed until it can. This covers a copy that lands before its own record was ever stored. Regression: `replayBase.test.ts` "a copy kept for another window's record, landed while that record can't be removed, leaves a marker: no restart copies it again".
8. **The detached editor** (from the r5 table). There is no detached editor any more. When a copy's record can't be journaled, the editor closes at once, as when it can be, so nothing typed is outside the copy. The copy is held like an unsaved write until its create lands. SK test g4 now checks that: the editor closes, later keys go nowhere, a save waits for the copy, and the copy holds what was typed.
9. **Nit.** The board read counters keep an entry only while a read is out (`readBoard`).

## Review r5 fixes (`FIX_SK_r5.md`)
The r4 design stays. Each r5 item is closed by one rule at the point every route already passes through, not by a patch per route. The vault Rust is unchanged.

1. **Two splits of one board** (blocker 1).
   - *Edits in both splits.* The page holds one board text per file (the owner), and each split draws its own copy. An edit is still computed on the split's copy, but when the owner holds an unsaved edit from another split (`owned.dirty` and its text differs from the split's), the edit is made on the owner's text instead: `document.ts` `rebaseCanvas(before, after, onto)`. It applies, by id, the cards and edges the edit added, removed or changed, and of a changed record only the fields that changed. It reorders only the cards a z-order change moved, and drops an edge whose card is gone. The split then redraws with the result. With no other split's edit waiting, nothing changes: the edit is saved byte for byte as before.
   - *A sibling's save landing under an open editor.* `adopt`, the sibling-save path, now runs the same check as a change from disk (`keepLostInput`, shared by `replace`, `adopt` and the rebase in `changed`). If the editor's card or field changed or is gone, its input is kept in a conflicted copy and the editor closes; later keys reach nothing. The same check runs when an edit is rebased onto another split's unsaved removal of the card. When another split changed the same field, the field keeps that split's text on the board (`withField`), and the copy keeps this editor's.
   - Regressions: `document.test.ts` "one split's edit goes on the board another split changed since, field by field", and SK test 2f g (g1 to g3), with real pointer and keys in two splits.
2. **Two windows' handoff records of one board** (blocker 2).
   - A generation counts one page's edits, so it can't say whether another page's record includes this one. Two records of one file are *independent* when they are from two pages, both carry a base, and neither was written over the other's text (`vaultWrite.ts` `independentEdits`).
   - Independent records are never retired by generation: not by `releaseLosers` (another window's record, item or legacy row), not at load (`takeNote`), and not when a page records its own snapshot over one it loaded (`rememberNote`, which dropped the page's own snapshot when a loaded record had a higher generation).
   - The one that replays is written over its base, as in r4. The other is kept as a conflicted copy, created through the journal (`keepAside`). The copy's record names the other record, so that record is removed only once the copy's record is stored, and a load before that still finds and keeps it.
   - Records from one page, and a record written over the other's text, still replace one another by generation, as before.
   - Regressions: `replayBase.test.ts`, the two "two windows hand off independent edits" tests (equal generations, and the older window with the higher one), and "one window's later record of a board it wrote over still replaces its earlier one".
3. **The read after a copy lands** (should-fix 1). Every board read that is compared with the page's board goes through one function, `pending.ts` `checkBoard`: the view's change event and the read after a delayed copy lands. Its reply is taken only while it is the latest read of that board and no save of this page landed while it was out. Otherwise it is read again or dropped. Regression: `pending.test.ts` "the read after a kept copy is not taken once a newer read of the board overtook it".
4. **A move inferred from a board's change** (should-fix 2). `filePathMoves` now also names the cards that moved, by id, and `applyFileMoves` moves only those cards. An unconfirmed move (a board change with no rename heard) no longer moves a card the user added on the old path. A rename this page hears (`moveOpenCanvases`) still moves every card on the path, as before. A changed card with no id is not read as a move. This holds for both the live rebase and the replay. Regressions: `document.test.ts`, the move test's r5 cases.
5. **Edge ends** (should-fix 3). The check moved from the gesture commit into `editCanvas`, which every new, reconnected and drag-to-create edge passes through. An edge is added, or a reconnect applied, only when both of its final ends are cards of the resulting board (a reconnect of one end is checked with the other end as the board has it). Boards with no card list are not checked. `rebaseCanvas` applies the same rule. When an edge is left out, the view redraws so it is not drawn. `edgesWithEnds` is gone. Regression: `document.test.ts` "a new edge, a drag-to-create's edge or a reconnect to a card deleted meanwhile is not saved".
6. **A detached editor's later input** (from the r4 table). When a copy's record could not be journaled, the copy promise, and the second copy for keys typed while detached, are held like an unsaved write (`holdCanvasWrite`). A quit or vault-switch save waits for them, and a copy that fails makes that save fail, so the window stays open. Regression: SK test 2f g4, where storage refuses the copy's record and the create is held: the save waits, and both copies hold what was typed.
7. **Nits.** The copy notice names the file the copy landed in, so a create moved to the next free name is named right. A self-loop's missing card is re-added once (`withInput`).
8. **The gate.** The day harness's `session.sh` closes the build gate's lock fd before it starts anything, so a server left running can't hold the queue. The real-app script stops the session on any exit (`trap`).

## Review r4 fixes (`FIX_SK_r4.md`)
The r3 design stays. r4 closes the routes the review found around it. The vault Rust is unchanged.

1. **An edit under another writer's change to the same field or card** (blocker 1).
   - Each editor now records its target and field (`view.ts` `Input`): a text card's text, a group's label, an edge's label. It also records what that field held when the editor opened.
   - When the board on disk changes under an open editor, the view compares that card or edge between the board before and the board now (`inputLost`). The input is lost when the card or edge is gone, or when the other writer changed that same field.
   - In that case the editor's input is put back on its target in a copy of the board now (re-added, with any card an edge needs, if it was removed). The copy is kept as a conflicted copy, then the editor closes, and the board shows the other writer's version. Keys after that reach nothing. An editor with nothing typed just closes.
   - An unrelated change (another card, another field) leaves the editor open, and its next keys patch only its own field, as in r3.
   - If the copy can't be journaled, the editor stays open but detached: nothing it holds goes on the board. It closes once the copy's create lands, and any text typed meanwhile is kept again when it closes.
   - Regressions: SK test 2f f. With the editor open, another writer changes the text card's text (once with nothing typed, once after typing), renames a group whose label is being typed, and deletes the text card after typing.
   - Known cost: with unsaved text and a conflict on the same field, two copies are made, one for the board's unsaved text and one for the editor's input.
2. **A copy that storage refuses** (blocker 2).
   - `vaultWrite.ts` `journalVaultCreate` (`queueVaultCreate` now calls it) reports whether this create's own record was stored (`ownItem`).
   - `keepCanvasCopy` returns `true` only then. Otherwise it returns a promise of the create landing, and the "kept in …" notice waits for it.
   - `boardChanged` drops the unsaved text, and moves the base to the new board, only once the copy is kept. Until then it throws, so the save fails, keeps its old base, and is tried again later (the backend refuses it, since the board on disk is not its base). When the create lands, the board is read again and settled.
   - Regressions: `saveBarrier.test.ts` "a board's conflicted copy that storage refuses is not reported kept until its create lands", and `pending.test.ts` "unsaved text is not dropped, nor its base moved, until its conflicted copy is kept".
3. **The quit and vault-switch handoff** (blocker 3).
   - A canvas owner's snapshot now carries its base (`ownedSave.ts` `snapshot`), so `preserveAccepted` records it, and the next page's replay writes with it.
   - `writeOverBase` now handles a `.canvas` as a board, not as lines. A board on disk that only moved file cards (every card on a moved path, as below) takes the replayed text on the new paths. Any other change keeps the board on disk, and keeps the replayed board as a conflicted copy (`setBoardCopier`, wired to `keepCanvasCopy` in main.ts). Until that copy is kept, the record replays again.
   - Regressions: `replayBase.test.ts`, the two "handed-off board" tests (through `preserveAccepted` and a new page's `flushHandoff`), and `pending.test.ts` "a board handed off … carries its base".
4. **A card-specific path change read as a move** (blocker 4). `filePathMoves` now accepts a move only when applying it to the board before gives every card's path on disk. A change that moved one card on a path and left another is a real change. Regression: `document.test.ts`, the one-changed, one-unchanged case.
5. **A late change-event read** (should-fix 1).
   - The owner counts its landed writes (`published`). A read begun before one of them landed is read again.
   - The owner also remembers the text it is sending, so a read that sees this page's own write before its ack is not taken as a change.
   - Regression: `pending.test.ts` "a change event that shows this page's own write in flight is not a change".
6. **A dangling edge after a deferred gesture** (should-fix 2). At commit, the view keeps only edge changes whose ends are cards of the current board or of the same commit (`document.ts` `edgesWithEnds`). A new edge or a reconnect to a card deleted meanwhile is not saved. Regression: `document.test.ts` "a new edge or a reconnect to a card deleted meanwhile is not saved".
7. **Nit.** The r3 description of the checked-save rule is marked as live saves only for r3. The capture and replay guarantee is stated in item 3 and in the known gaps.

## Review r3 fixes (`FIX_SK_r3.md`)
r2's holds, peer flushes and hold-drain permit are gone. The board update after a move now rests on four rules, all in the page; the vault Rust is unchanged.
- **At the move, in one turn** (`fileOps.ts` `followBoardMove`, `canvas/pending.ts` `moveOpenCanvases`). Every open view's board and every unsaved canvas text in this page take the move. It runs in `relocateHeld`'s `now` in the window that renamed, and in every other window from main.ts's `moved` hook. Undo and redo take it lazily: each step records how many moves it has seen and applies the rest when used (`view.ts` `Step`).
- **The scan writes only over the version it read** (`retargetBoard`). It writes with `expected` and nothing else: no holds, drains or peer requests. A board changed since is read again (three tries). A board deleted since is not created. A board too large for `note_version` is reported, not counted as done.
- **A canvas save replaces only the board it was based on** (`ownedSave.ts` `CheckedSaves`, used only by canvases). *As of r3 this held for live saves only; a save handed off at a quit or a vault switch lost its base until r4 (see "Review r4 fixes").* Each board's owner keeps the disk text its unsaved text is based on and writes with it as `base`. The backend refuses a save when the file holds other text. A refused save, and a change event in any view, go to one handler (`pending.ts` `boardChanged`):
  - equal (compared without BOM or CR): nothing happens;
  - only file-card paths differ (`document.ts` `filePathMoves`): the unsaved text and every open view take those moves, and the save goes on over the new disk text;
  - anything else: the unsaved text is put in the write journal as a conflicted copy in the same turn (`keepCanvasCopy`), then dropped, and every view shows the disk.
- **An edit saves only the fields it changed** (`view.ts` `nodePatch`/`edgePatch`, `document.ts` `editCanvas`). Each card and edge is compared with what the view last drew or committed for it. A newer board that arrived under an open editor or a gesture keeps its other fields. Every refresh path waits while an editor is open or a pointer is down. A conflict no longer reloads with `clear`, so an open label editor is never stopped by one.

1. **Typing during conflict-copy creation** (blocker 1).
   - The copy is journaled synchronously before the owner is dropped. What is typed next lands on the board from disk, under its own generation, and saves with that base.
   - Nothing older stays queued: the owner is dropped before the create is sent, and closing the tab detaches a clean owner.
   - Regressions: SK test 2f c (typing on while the copy's create is held; closing the tab while the next copy's create is held), and `pending.test.ts` "typing after a conflict…".
2. **The peer flush** (blocker 2).
   - It is removed. No window asks another to write, so one window's flush can't overwrite a newer board, and dirty peers can't overwrite one another. Each peer's own save is checked against its own base.
   - The window that renamed moves its unsaved text before the scan starts, so the foreign modify of its own scan write is a path-only change to it.
   - Regressions: SK test 2f d runs the real owner and the real change listener, not a hook. `pending.test.ts` "a save made on an older board…" covers a save on an older base.
3. **An edit after the peer ACK** (blocker 3).
   - There is no ACK or DONE in the board update now. Another window's side is the rename's news and the changed board, in either order. Neither path drops dirty text without first keeping it.
   - A differing disk base gives a conflicted copy. A failed read keeps everything.
   - Regressions: SK test 2f d (news first, disk first, and a disk board that also changed otherwise).
4. **Dirty boards and the hold-drain permit** (blocker 4).
   - `beginHoldDrain` is no longer used here, so no writer is authorized during the scan.
   - Every canvas save names its base. A save on a matching base can still land after a later external write only inside the backend's own exchange (the vault-Rust limit stated in r2).
   - An unknown base: a view that has not read the board writes without one, as before. Every opened view sets it on load.
   - A board deleted while it has a pending edit is recreated by that edit's save, the same as a note. The edit is the user's own; the scan never recreates a board.
5. **Deferred redraws** (blocker 5). As above: field patches, an edge patch for an edge deleted meanwhile is dropped, and refresh paths are deferred. Regressions:
   - SK 2f a: another program resizes a card under its open editor, and the typed text and the new size are both kept.
   - SK 2f b: a group label typed during a change on disk lands on the disk board, and the label editor stays open.
   - `document.test.ts` "a partial change patches only the fields it names".
6. **Large boards** (should-fix 6). `retargetBoard` returns "too large" when `note_version` has no text. The rename then shows a notice naming the boards still on the old path, marked "(too large to update)", and logs them. `vault.rs` is unchanged.
7. **Undo during the scan; CRLF; long history** (should-fix 7).
   - Undo and redo apply the moves they haven't seen when used, so an undo during the scan is already on the new path.
   - A change event compares the board without BOM or CR, so a CRLF board no longer looks changed and loses its history.
   - The move costs one entry per view, not a pass over the history.
   - Regression: SK 2f e, on a CRLF board: Ctrl+Z while the scan's read is held, Ctrl+Y, a second rename, then Ctrl+Z again.
8. **Hold cleanup** (should-fix 8).
   - `askHold` ends its hold when the HOLD send rejects after partial delivery, and `coordinatePaths` catches that and finishes with DONE.
   - `finishPeers` still sends DONE when it can't listen for acks: once at once, twice more after the backoff.
   - Regressions: `saveBarrier.test.ts` "a peer that took a hold is released when the hold could not be sent to every window" (two peers, one reachable) and "…still hears it ended when acks can't be heard".
9. **Nit.** The `fileOps.ts` comments and this file now state the write guarantees as the page gives them, with the backend's exchange as the stated limit.
10. **Scripted clicks.** `scripts/sk-day/in.sh` refuses any `move`, `click` or `dbl` without an on-screen x y (1600×1000), and any `drag` without four numbers. A lookup that found nothing never reaches vinput.

## Review r2 fixes (`FIX_SK_r2.md`)
*Replaced in r3:* the holds, the peer flush (`cards` hook), `beginHoldDrain`, `OwnedSaves.echo` and the eager history pass described here are gone; see "Review r3 fixes". r2's version-checked write stays.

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
1. **Moving a file updates the boards that show it** (`src/fileOps.ts`, `src/canvas/document.ts`, `src/canvas/pending.ts`, `src/canvas/view.ts`, `src/ownedSave.ts`, and in r2 `src/pathBarrier.ts`, `src/main.ts`). This describes the code after review r3; the review sections above say what each round changed.
   - Before, a rename or move rewrote Markdown links, but each board kept the old path on its file card, which said "File not found: …". Obsidian updates a board's file cards when a file moves inside the app.
   - **Only the path's bytes change.** `retargetFileCards(text, from, to)` finds the `file` string of each file card in the board's top-level `nodes`. It replaces only those strings under the moved path, so every other byte stays as it was: unknown numbers past 2^53, integer-like keys, spacing, escapes, edges and text cards. Text that can't mention the path is skipped without a parse.
   - **In move order, beside the rename.** At the moment a move lands, `relocateHeld` queues its board update behind any earlier move's. The update starts once the file list has the move, and runs alongside the link-update step, so the rename doesn't wait for it. A later rename and a closing window do wait for it: it is in `writing` and tracked as work.
   - **Every board.** At most four boards are looked at a time; one that can't mention the path ends there. Each of the rest is read with its disk version (`note_version`) and written over that version only (`expected`).
     - A board saved since is read again, up to three tries. A board deleted since is not created again.
     - **Limit.** The check is the backend's: a save that lands inside its version-checked exchange goes to file recovery (vault Rust, see r2 item 3).
     - The scan never touches unsaved text. That took the move already, at the move, in every window.
   - **Open views and unsaved text follow at the move** (`followBoardMove`), in one turn, in this window and in every other one (main.ts's `moved` hook). A view's undo and redo steps take the move when used.
   - **Saves are checked.** A canvas save names the disk text it is based on, and the backend refuses it if the board holds other text. A board that changed only in file-card paths is merged into the unsaved text. Any other change keeps the unsaved text as a conflicted copy, journaled in the same turn, and the views show the disk. The same handler runs for a change event in any view. The redraw waits while a card editor is open or a pointer is down, and an edit saves only the fields it changed.
   - A board that still can't be updated, or is too large to read with its version, is named in a notice and logged, and the rename still succeeds. The file moved; only the card is stale, as before.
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
      - iii. Another writer saves a card again, then the write is held, and a card is dragged on the open board, which hasn't heard of that save. The board on disk must keep the other writer's card and take the new path. The drag, made on the older board, must be kept as one conflicted copy, on the new path (r3: a save replaces only the board it was based on).
      - iv. The user types in a text card while the write is held, and keeps typing after it lands. The same editor element must stay focused with every key in it, and the text and the new path must be on disk.
      - v. A file card is deleted and saved, then its note is renamed, then Ctrl+Z. The card must come back on the new path.
      - vi. After a rename, a note is made again at the old name, added with the board's add-note button and dragged, then Ctrl+Z. The new card must keep the old name, and the renamed card its new one.
    - **2f: another writer changes an open board while the user works** (review r3). Its own board `SK3 board.canvas`, with a group, a file card and a text card. "Another writer" writes the file and fires the vault's change event, as the backend's watcher does.
      - a. A text card is open for editing while the other writer resizes it. The editor must stay open, and the typed text and the new width must both be saved.
      - b. A drag is unsaved and the group label is being typed when the other writer adds a card. The label editor must stay open, and the label must land on the board from disk. The drag must be kept as a conflicted copy, and the board from disk must not have it.
      - c. Typing goes on while the conflicted copy's create is held: what is typed after the change must be saved onto the board from disk, and the copy must hold only what was typed before. Then the tab is closed with Ctrl+W while the next copy's create is held: the copy must hold the drag, and nothing older may be saved over the board afterwards.
      - d. Another window's side of a rename, with an unsaved drag: the rename's news (`followBoardMove`) and that window's update of the board, in either order. The drag must be kept on the new path with no conflicted copy. With a board that also changed otherwise, the board must show it and the drag must be kept as a conflicted copy.
      - e. A CRLF board: a drag, then Ctrl+Z while the scan's read is held. The drag must be taken back on the new path. Then Ctrl+Y must redo it on the new path, a second rename must move the card, and Ctrl+Z must still have the history.
      - f (review r4). The editor's own target is changed by another writer. Nothing typed and the card's text changed: the editor closes, the board shows the other text, and later keys change nothing. Typed and saved, then the text replaced: the editor closes, the other text stays, and the user's text is in one conflicted copy. A group label typed but not committed, and the group renamed: the label editor closes, the other label stays, and the typed one is in a copy. Typed and saved, then the card deleted: the card stays deleted, and the user's card, with its text, is in a copy.
      - h7 (review r8). With saves held, the left split drags edge `e7`'s end from card b to card c. The right split, drawn before, clicks card b and Shift-clicks the edge's line, then removes both from the context menu. Card b and the edge must be gone, and card c must stay.
      - h6 (review r7). The layout is put back with the board in both splits, as a restart does, while the backend answers reads in the order they were sent, 40ms apart. Both splits must show the board; it takes 2 reads.
      - h (review r6). One board in two splits, saves held, real pointer and keys. h1: the left split removes a group from its context menu, and the right split, drawn before, relabels it with Enter; the group stays removed, and the label is in a conflicted copy. h2: both splits relabel one group, the left first; the left's label stays, and the right's is in a copy. h3: the left split removes a card, and its edge with it; the right split relabels that edge; the edge stays removed, and the copy has it, with its new label and the card it needs. h4: both splits relabel one edge, as h2. h5: typing in one card in the left split, a drag of another in the right split, then Ctrl+Z in the right split; the drag is undone, and the typing stays.
      - g (review r5). One board in two splits, with real pointer and keys. g1: a drag in the left split and typing in the right, both unsaved while saves are held; the saved board has both, and both splits show it. g2: the right split removes a card, and the user types in it in the left split, drawn before; the editor closes, the card stays removed, and the typing is in one conflicted copy. g3: the right split removes another card, unsaved, the left split opens an editor on it, then the right split's save lands; the editor closes, later keys go nowhere, nothing is copied. g4: storage refuses the copy's record and its create is held while another program changes the card being edited; since review r6 the editor closes at once, later keys reach nothing, a save waits for the copy, and the one copy holds what was typed.
    - **2d: many boards** (items 3 and 4). There are 150 boards of 41 cards each, 15 of which show the note. The note is renamed twice in a row through the explorer, as fast as the menu allows. All 15 must end on the second name, a board without the card must keep its bytes, and the time to each rename and the longest frame gap are recorded. Following one move in a 46 KB board text is also timed.
- `src/canvas/document.test.ts`: `retargetFileCards` gives exactly the input with only the matched paths replaced. The input has a number past 2^53, integer-like keys, odd spacing, an escaped `\/` path, a text card with a `file` key, and an edge label with the path. A folder move moves every card under it and only those (not `People/Ada.md.png` or `Peoplex/…`). Broken or non-board text returns null.
- `src/canvas/pending.test.ts` (review r3, new): with the real store and a mock backend that refuses a save on another base.
  - A save on an older board is kept as a copy, not written over it.
  - A board that only moved file cards keeps the unsaved edit, which saves over it.
  - After a conflict, typing goes on the board from disk, and a close leaves no older snapshot queued.
  - A move changes unsaved text and every open view in one turn.
- `src/canvas/document.test.ts` (review r3): `filePathMoves` tells a paths-only change from any other, and `applyFileMoves` applies one. `editCanvas` patches only the fields named, and drops a patch of an edge deleted meanwhile.
- Review r8 unit tests:
  - `canvas/document.test.ts`: a card and, in the same selection, the edge another split reconnected away from it, removed in a stale split: the edge goes. File cards are found past a UTF-8 BOM, and `retargetFileCards`, `filePathMoves` and `applyFileMoves` keep it.
  - `replayBase.test.ts`: a drawing handed off with no base is kept as a copy beside a drawing changed elsewhere; with the real owner in one module instance, a drawing's record whose edit was dropped before a later save is kept as a copy, not written over that save.
  - `saveBarrier.test.ts`: a closed board with a UTF-8 BOM follows a rename, and every byte but the path stays, the BOM included.
- Review r7 unit tests:
  - `canvas/document.test.ts`: a stale split's removal of a card keeps the edge another split reconnected away from it; on a board where the edge still ends on that card it goes; an edge the split removed itself goes.
  - `canvas/pending.test.ts`: two splits' first reads answered in order both get the board, in at most 2 reads; the r6 read-order test now checks that the overtaken caller gets the newer reply.
  - `replayBase.test.ts`, with the real owner (`createOwnedSaves`), the handoff and the retry in one module instance: a board's record isn't retired by a path count no save of its edit reached; one is retired by a later save holding its edit, with nothing written and no copy; and not by a save after the edit was dropped, which keeps it as a copy.
- Review r6 unit tests:
  - `canvas/document.test.ts`: a split's reconnect to a card another split removed keeps the edge as it was.
  - `canvas/pending.test.ts`: `readBoard` reads again after a save of this page landed, and doesn't take a reply a newer read overtook.
  - `replayBase.test.ts`: reverse-generation ancestry (a descendant with the lower generation replays, and no copy is made); another window's failed record isn't retired by this page's path generation; an unbased board is kept as a copy beside a board that changed, and created where none is; a kept-aside copy that lands while its source record can't be removed leaves a marker, so a restart neither replays nor copies that record again.
- Review r5 unit tests:
  - `canvas/document.test.ts`: `rebaseCanvas` (fields, removed and added cards, z-order, a dangling edge dropped); `editCanvas` leaves out a new edge, a drag-to-create's edge, and a reconnect whose final ends are not both cards; an inferred move names its cards, and a card the user added on the old path keeps it.
  - `canvas/pending.test.ts`: the read after a kept copy, overtaken by a newer read, is not taken.
  - `replayBase.test.ts`: two windows' independent handoff records of one board, with equal generations and with the older window's higher; both texts survive, one on the board and one in a single copy, and a second flush makes no second copy. A window's later record written over the other's text still replaces it.
  - Two `document.test.ts` tests from main (e91a3d86) patched edges on a board whose card list was empty, so their edges pointed at no card. Their fixtures now list the cards the edges name; what they assert is unchanged.
- Review r4 unit tests:
  - `canvas/document.test.ts`: one card of two on a path changed is not a move; `edgesWithEnds` leaves out a new edge or a reconnect to a missing card, and keeps one to a card added in the same commit.
  - `canvas/pending.test.ts`: a refused copy keeps the unsaved text and its base until the create lands, and a refused save meanwhile stays unsaved; this page's own write in flight is not a change; a handed-off board carries its base.
  - `replayBase.test.ts`: a board handed off through `preserveAccepted` and replayed by a new page is kept as a copy over a newer board, and is written on the new paths over a board that only moved file cards.
  - `saveBarrier.test.ts`: a copy that storage refuses is reported kept, and its notice shown, only once its create lands.
- `src/saveBarrier.test.ts`:
  - r3: a conflicted copy is in the write journal before the call returns, even with writes sealed.
  - r3: a peer is released when the HOLD send fails after reaching it (two peers, one reachable), and still gets DONE when acks can't be heard.
  - r3: a board too large for `note_version` is named in the notice as "(too large to update)", and is not written.
  - r2's "another window" test is removed with the peer flush.
  - **Save or delete at the write** (r2). In the mock, another writer saves one board, and deletes another, inside the version-checked write. The saved board keeps the other writer's card and takes the move when read again. The deleted board is not created again.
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
  - **The round-8 head under review, 095abb74** (review r8). The same page files, taken with `git show 095abb74:…`, then restored.
    - All 5 r8 unit tests fail:
      - the mixed-selection test, because the edge stayed;
      - the BOM test, because no card was found (null);
      - both drawing tests, because the old drawing was written over the newer one;
      - the closed-board test, because the board kept the old path.
    - With `CHECK_SOFT=1`, 1 SK check fails, h7's last one, and 161 pass. The edge the user removed with card b stayed, as `a → c`.
  - **The round-7 head under review, c5c1f83b** (review r7). The same page files, `vaultRoot.ts` and `ownedSave.ts` included, taken with `git show c5c1f83b:…`, then restored.
    - All 5 r7 unit tests fail:
      - the edge test, because the reconnected edge was removed;
      - the record test, because the board kept its old text (the record was retired by the path count);
      - the later-save test, because its record replayed and was kept as a copy;
      - the read-order test, because the overtaken caller got nothing;
      - the two-reads test, because neither split got the board.
    - With `CHECK_SOFT=1`, 1 SK check fails, h6, and 156 pass. Neither split showed the board, after 77 reads.
  - **The round-6 head under review, 4453f627** (review r6). The same page files, taken with `git show 4453f627:…`, then restored.
    - With `CHECK_SOFT=1`, 7 SK checks fail, all in the r6 cases, and 149 pass:
      - g4: the editor stayed open after its copy was refused, and a second copy took the later keys;
      - h1 and h3: the label committed for a removed group or edge was dropped, with no copy;
      - h2 and h4: the right split's label replaced the left's, with no copy;
      - h5: Ctrl+Z in the right split also took back the left split's typing (`a "A card"`).
    - 5 of the 6 r6 unit tests fail. On a wrong result: the reconnect removed the edge; the descendant's text was retired (the board kept `A`); the failed record was retired by the path generation (the board kept its old text); the unbased board was written over the board that changed. `readBoard` is new, so its test fails as not a function.
    - The kept-aside copy's marker test fails on 4453f627: the restart replays the first window's record again, and `flushHandoff` returns false. Its first version passed on 4453f627, because only one record reached the start, and nothing was kept aside. It now makes two windows hand off with neither seeing the other, as the review describes.
  - **The round-5 head under review, ee6a7287** (review r5). The same page files, taken with `git show ee6a7287:…`, then restored.
    - With `CHECK_SOFT=1`, 6 SK checks fail, all in 2f g, and 125 pass:
      - g1: the saved board lost the left split's drag (`l.x 0`);
      - g2: the editor stayed open, and no copy kept the typing;
      - g3: the editor stayed open after the sibling's save, and the next keys went onto the removed card's drawn text (`zzOther card`);
      - g4: the save did not wait for the copies.
    - The r5 unit tests, on a wrong result:
      - the inferred move had no cards to name (`paths` not iterable);
      - the drag-to-create's and the one-end reconnect's dangling edges were saved;
      - `rebaseCanvas` is new;
      - the overtaken read was taken, and the view was replaced twice;
      - in both two-window cases, one of the two texts was gone.
    - "one window's later record … still replaces its earlier one" passes on ee6a7287 too. It guards the old behaviour that should stay.
  - **The round-4 head under review, f76c3b65** (review r4). The same page files plus `vaultWrite.ts` were taken with `git show f76c3b65:…`, then restored.
    - With `CHECK_SOFT=1`, 10 SK checks fail, all in 2f f: the editor stayed open under each change, so later keys went onto the card (`"zzSome words more one two"`, then `"… mine after"`), and no copy kept the typed text or label. 102 checks pass, every check before 2f f among them.
    - The r4 unit tests, on a wrong result:
      - the one-changed card read as a move;
      - the refused copy dropped the unsaved text at once;
      - the own write in flight was taken as a change (a copy was made);
      - the snapshot had no base;
      - the handed-off board was written over the newer board;
      - the refused copy was reported kept at once.
    - `edgesWithEnds` is new in r4, so that test fails as not a function. What it guards was checked against r3 by reading the commit path.
    - The handed-off board over a board that only moved file cards passes on f76c3b65 too: for that board, the old line merge gives the same bytes. It guards the new board branch of the replay, not an old failure.
  - **The round-3 head under review, cf86c09d** (review r3). `canvas/{view,pending,document}.ts`, `fileOps.ts`, `ownedSave.ts`, `pathBarrier.ts` and `main.ts` were taken with `git show cf86c09d:…`, then restored. With `CHECK_SOFT=1`, 15 checks fail:
    - 2e iii: no conflicted copy; the drag on the older board was written over the other writer's save.
    - 2f a: the editor closed when the board changed on disk, and the typed text was lost (`"Some words"`).
    - 2f b: the label editor closed, the typed label was lost (`Team A`), and there was no conflicted copy.
    - 2f c: no copy was made, and the typing was lost.
    - 2f d: both orders lost the unsaved drag (`words.x 0`), and so did the board that also changed otherwise (no copy).
    - 2f e: Ctrl+Y redid onto the old path (`SK4/Pin.md`), and the next rename's check fails after it.
    - 85 checks pass there, including every check before 2e iii.
  - **The r3 unit tests on cf86c09d's files.** All fail.
    - On a wrong result: "a partial change patches only the fields it names" (the old `editCanvas` copies every geometry field from the node it is given, so a patch naming only the text loses `x`, `y`, `width` and `height`), both path-barrier tests (the HOLD send's error and the ack listener's error escape, with no DONE sent), and "a board too large to update" (no notice).
    - Only because the function they call is new in r3: the `filePathMoves`, `pending.test.ts` and journal tests. What they cover is checked against cf86c09d in the browser runs above (2e iii, 2f).
  - **3d6e758.**
    - The first Reading-view open is scrolled 76px, with its title at −44px.
    - The two-split, undo, redo, change-from-elsewhere, folder-rename and 150-board checks fail, because no card follows a move.
  - **Not reproduced headless.** The two quick renames ended on the second name with aa70d541's code too: the ordering gap of item 3 didn't open in headless Chromium. The queue closes it by construction, as described above.
  - In headless Chromium only the first Reading-view open reproduces the scroll. The later ones open into a pane whose content already has focus, so no reveal happens there. In the real app every open did.
- **`windowPermissions.test.ts`.** It passes now. With 3d6e758's capability file it fails: 2 of its 6 tests.
- **Type check, unit tests and related browser tests.**
  - `tsc --noEmit` exits 0.
  - Review r8: vitest 424 of 424 in the same files, tsc 0, `test-s1208-sk` 162 PASS lines. The same eleven related browser tests pass, with the same PASS counts. The first h7 run Shift-clicked the edge's label, which did not add the edge to the selection; it now Shift-clicks the edge's line.
  - Review r7: vitest 419 of 419 in the same files, tsc 0, `test-s1208-sk` 157 PASS lines; h6 took 2 reads. The same eleven related browser tests pass, with the same PASS counts, `test-drawing-commands` included (drawings share the owner).
  - Review r6: vitest 415 of 415 in the same files, and after the last test change, 118 of 118 in `replayBase`, `saveBarrier` and `canvas/`, with tsc 0. `test-s1208-sk` 156 PASS lines. The same eleven related browser tests pass, with the same PASS counts. In the first r6 runs, the new h cases found three test mistakes, not app bugs: a locator counted both splits' matches, so a removed item's sibling was looked for in the wrong split; a click plus Backspace on a group label didn't remove the group; and a selection toolbar left from h4 covered the card h5 double-clicks. The locators now look inside one split, a removal goes through the context menu, and h5 clears the selection first.
  - Review r5: vitest 409 of 409 in the same files plus every test file that hands off notes. `test-s1208-sk` 131 PASS lines. In its first r5 run, one g2 check read the board before the held save landed; the check now waits for the save, and the rerun passed. The same eleven related browser tests pass, with the same PASS counts as r4.
  - Review r4: vitest 402 pass in the same files plus `replayBase.test.ts`. `test-s1208-sk` 112 PASS lines. The same eleven related browser tests pass (82, 61, 48, 54, 72, 46, 65, 32, 49, 26 and 65 PASS lines). `test-drawing-commands` exited once with an unsettled await and no output, then passed 49 of 49 alone.
  - Review r4: one run's `test-canvas-cards` and `test-canvas-groups` failed because I edited page files while that job ran. Vite reloaded the test page, and the mock vault went with it. Rerun with the tree untouched, both pass.
  - Review r3: vitest 389 pass in `src/canvas`, `src/drawing`, `saveBarrier`, `fileOps`, `saveLoss`, `saveEpoch`, `saveBoundary` and `windowPermissions`. `saveEpoch`'s source check now looks for the canvas view's vault guard (`owned.echoing || !pageOwnsDisk()`), since the view compares the board instead of calling `deliverForeignChange`.
  - Review r3: `test-s1208-sk` 100 PASS lines. The canvas tests pass: `test-canvas-groups` (with `-polish`), `-board-menu`, `-cards`, `-edges`, `-create`, `-controls` and `-drops`, plus `test-obsidian-vault`, `test-drawing-commands`, `test-r22-bugs` and `test-explorer-drag` (82, 61, 48, 54, 72, 46, 65, 32, 49, 26 and 65 PASS lines).
  - Review r3: one run of `test-canvas-polish` found a bug in my first field-patch version. Choosing "Cover" sets a group's style back to its value at the last draw, so a patch against that draw left the change out. The snapshot now also records what the view last committed. The rerun passes.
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

**Review r8, in the real app.** The same run as r7's, on this tree, in the private headless sway, with real pointer and keys and every click target looked up first. It passed every step:
- Connection points showed only on hover (0, then 1), and the drag from one saved `w → b`.
- The open board showed another program's new card.
- The editor closed when the other program replaced or deleted the card being typed in, and copies kept "Words real" and "Second here".
- The rename with the board open moved the cards to `R4/Target 2.md`.
- Five typed keys painted at a median of 5ms, at most 13ms, with no frame gap over 50ms.
- No sway, app or Vite of the session was left.

**Review r7, in the real app.** The same run as r6's, on this tree, in the private headless sway, with real pointer and keys and every click target looked up first. It passed every step:
- Connection points showed only on hover (0, then 1), and the drag from one saved `w → b`.
- The open board showed another program's new card.
- The editor closed when the other program replaced or deleted the card being typed in, and copies kept "Words real" and "Second here".
- The rename with the board open moved the cards to `R4/Target 2.md`.
- Five typed keys painted at a median of 5ms, at most 13ms, with no frame gap over 50ms.
- No sway, app or Vite of the session was left.

**Review r6, in the real app.** The same run as r5's, on this tree, in the private headless sway, with real pointer and keys, and every click target looked up first. It passed every step:
- Connection points showed only on hover (0, then 1), and the drag from one saved `w → b`.
- The open board showed another program's new card.
- When the other program replaced the text being typed, the editor closed, and "Words real" went into a copy. When it deleted the card being typed in, the card stayed deleted, and a copy kept "Second here".
- The rename with the board open moved the cards to `R4/Target 2.md`.
- Five typed keys painted at a median of 4ms, at most 12ms, with no frame gap over 50ms.
- Afterwards, no sway, app or Vite of the session was left. The leftover check named one pid, the shell that ran the job, whose own command line holds the pattern.
- The two-split cases (2f g and h) run in the browser suite, for the reason given under r5.

**Review r5, in the real app.** The same run as r4's, on this tree, in the private headless sway, with real pointer and keys, and every click target looked up first. It passed every step. Connection points showed only on hover (0, then 1), and the drag from one saved `w → b`. The open board showed another program's new card. When the other program replaced the text being typed, the editor closed, the other text stayed, and "Words real" went into a copy. When it deleted the card being typed in, the card stayed deleted, and a copy kept "Second here". Each notice named its copy. The rename with the board open moved the board's card and both copies' cards to `R4/Target 2.md`. Five typed keys painted at a median of 10ms, at most 16ms, with no frame gap over 50ms.
- The two-split cases (2f g) run in the browser suite, not in the real app: they need the board's saves held between two gestures, and the real app has no hook for that.
- In the r5 run before this one, the session's Vite was still running after the run. `session.sh` kept the pid `$!` gave, which `setsid` may not be, and the leftover check did not match Vite's command line. That Vite, mine, did not hold the gate's lock; I stopped it by its pid. Earlier runs may have left one the same way. `session.sh` now keeps the server's own pid, stops it by pid and working directory on `down`, and closes the gate's lock fd before it starts anything. The rerun left nothing running.

**Review r4, in the real app** (private headless sway, the r1 debug build since no Rust changed, page from this worktree's Vite, vault `/tmp/grove-s1208-sk-r4vault`). Real pointer and keys through vinput; "another program" is a Python script editing the board file, so the change comes through the backend's real watcher. Every click target was looked up first, and a target not found was logged and skipped. In the first run the board was opened with the quick switcher, which doesn't list it; every later step was skipped and nothing empty was sent. The run below opens it from the explorer.
- **Hover-only control.** The text card's connection points are not shown (0) until the pointer is over the card (1). A drag from the right point to the other card saved the edge `w → b` on disk.
- **Board open, another program adds a card.** The open, clean board showed the new card. The card on disk and the edge were kept.
- **Typing, then another program replaces that card's text.** Five typed keys painted at a median of 9ms after each key, at most 15ms, with no frame gap over 50ms. The typing was saved ("Words real"). The other program wrote "From another program": the editor closed, two more keys changed nothing, the board kept the other text, and "Words real" is in a conflicted copy with the rest of the board.
- **Typing, then another program deletes that card.** "Second here" was saved. The other program deleted the card and its edge: the editor closed, more keys changed nothing, the card stayed deleted, and the copy holds the card with "Second here".
- A notice named each copy: "“R4 board.canvas” changed elsewhere while you were editing it. Your version is kept in “…”".
- **Rename with the board open** (explorer, right-click, Rename…, real keys). The board's card moved to `R4/Target 2.md` and shows the note. The two conflicted copies, also boards that show it, moved too.
- The app was quit through sway, the session stopped, and no process of it was left.

**Review r3, in the real app.** Not rerun that round. The page's new paths are covered by 2e and 2f in the browser, and the gate's queue ran long. The scripted-click guard (`in.sh`) was checked against a scratch copy with an unreachable socket. An empty position, an off-screen one and a short drag are all refused before anything is sent, and nothing reached the input fifo.

## Net line change
Against main 3d6e758, after review r8:
- **Product code:** +1,007 / −75, net +932 (`canvas/document.ts` +209, `canvas/view.ts` +193, `canvas/pending.ts` +130, `fileOps.ts` +126, `vaultWrite.ts` +115, `ownedSave.ts` +110, `vaultRoot.ts` +19, `pathBarrier.ts` +16, `noteEditors.ts` +11, `main.ts` +2, `capabilities/default.json` +1).
- **Tests:** +1,927 / −11 (`package.json`'s test script included).
- **Day harness:** +317 / −10.
- **Docs:** this file and the findings.
- Against r7's 095abb74: product code +20 / −15, tests +147 / −0.

## Full `npm test`
Review r8: run through the gate on this tree, each step on its own.
- **vitest:** 2265 of 2265 pass.
- **Browser and node steps:** 4,967 PASS lines, `test-s1208-sk.mjs` included. Every step passes except the same four known ones (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`).
- The tracked screenshots were restored with `git checkout -- rebuild/round*-shots`.

Review r7: run through the gate on this tree, each step on its own.
- **vitest:** 2260 of 2260 pass.
- **Browser and node steps:** 4,962 PASS lines, `test-s1208-sk.mjs` included. Every step passes except the same four known ones (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`).
- The tracked screenshots were restored with `git checkout -- rebuild/round*-shots`.

Review r6: run through the gate on this tree, each step on its own.
- **vitest:** 2256 of 2256 pass.
- **Browser and node steps:** 4,961 PASS lines, `test-s1208-sk.mjs` included. Every step passes except the same four known ones (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`).
- The marker test in `replayBase.test.ts` was changed after this run. It was rerun with `replayBase`, `saveBarrier` and `canvas/` (118 of 118), and only test code changed.
- The tracked screenshots were restored with `git checkout -- rebuild/round*-shots`.

Review r5: run through the gate on this tree, each step on its own.
- **vitest:** 2250 of 2250 pass.
- **Browser and node steps:** 4,936 PASS lines, `test-s1208-sk.mjs` included. Every step passes except the same four known ones (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`).
- The tracked screenshots were restored with `git checkout -- rebuild/round*-shots`.

Review r4: run through the gate on this tree, each step on its own.
- **vitest:** 2245 of 2245 pass.
- **Browser and node steps:** 4,917 PASS lines, `test-s1208-sk.mjs` included. Every step passes except the same four known ones (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`).
- The tracked screenshots were restored with `git checkout -- rebuild/round*-shots`.

Review r3: run through the gate on this commit's tree, each step on its own as before.
- **vitest:** 2238 of 2238 pass, including the r3 too-large test (also run alone on the fix: pass; on cf86c09d's files: fails, no notice).
- **Browser and node steps:** 4,905 PASS lines, `test-s1208-sk.mjs` included. Every step passes except the same four known ones (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`), failing on the same checks as below.
- The tracked screenshots were restored with `git checkout -- rebuild/round*-shots`.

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
- Review r2 limits (vault Rust, not changed): a save that lands inside the backend's version-checked exchange goes to file recovery; a board with mixed line endings comes back all CRLF.
- Review r3: an unsaved edit is merged with a newer board on disk only when that board differs in file-card paths alone. Any other difference, including another program reformatting the file, keeps the edit as a conflicted copy, not merged.
- Review r3: another window's side was run in one page, with the real store, views and change listener, and the rename's news called as main.ts's hook calls it. It was not run with two real windows.
- Review r3: in another window, if the board on disk also changed otherwise and arrives before the rename's news, the conflicted copy keeps the old path on its file card. The scan ran before the copy existed.
- Review r3: a save whose base the page doesn't know (no view of the board has read it in this page) is written without a check, as before. Every view sets the base when it loads. Since r4 the base is handed off with the unsaved text at a quit or a vault switch, and the replay checks it the same way.
- Review r8: a drawing record that no landed save is known to hold, met by a drawing on disk that differs, is always kept as a copy, even when the disk drawing is just this page's later save after a reload. As for boards, that can't be told apart. Only extra copies result, never lost text.
- Review r7: the early retirement of a board's or drawing's record is known only in the page that saved it, and only until that page reloads. After a reload, the record goes to its checked write. If the page had saved that edit and more since, the record is kept as a conflicted copy beside the board: a copy that wasn't needed, but nothing lost.
- Review r7: a markdown note's record still goes by the path count, as before S1208 SK.
- Review r6: two pages' independent records of one board, or two pages' records where one has no base, still put the higher generation on the board and the other in a copy. Which edit was later is not known, so neither is chosen by that; both are kept.
- Review r6: a markdown note's two records with no base, from two pages, still go by generation, as before S1208 SK. Only boards keep both.
- Review r6: an unbased board on disk that differs from the handed-off one now always makes a copy, even when the disk board is just this user's older save; that can't be told apart.
- Review r5: two splits' edits of the same field of one card, both unsaved: the later edit's field wins on the board. When an editor is open on it, the other split's text stays and the editor's input goes into a copy.
- Review r5: an edit made in one split on a card another split removed, unsaved, is dropped with the card (the removal was the later act), except an open editor's input, which is kept in a copy.
- Review r5: two windows' independent handoff records make one conflicted copy. Which one lands on the board is the higher generation, which says nothing about which edit was later.
- Review r5: a card with no `id` that changes path is not read as a move: the board is kept as a conflicted copy instead.
- Review r4: an editor whose card or field another writer changed closes once its input is kept. With unsaved board text and a conflict on the same field, that makes two copies: one of the board's unsaved text, one of the editor's input.
- Review r4: a drag or resize of a card another writer deleted during the gesture is not saved. The card stays deleted, and the gesture is not kept in a copy.
- Review r4: when storage refuses a copy's record, the copy lives only in memory until its create lands. Closing the window in that time loses the copy, but the unsaved text stays in the page's own journal entry until then.
- A board whose first read fails (deleted, or unreadable) is skipped without a notice, as before. One that is too large, or whose versioned read or write fails, or that keeps changing through three tries, is named in a notice after the rename.
- After a move, the board menu's Undo and Redo can be enabled for a step that only differs by the moved path. Such a step is skipped when used.
- The ordering of two quick renames (item 3) is made by the queue. Its gap never opened in headless Chromium, so the test checks the outcome, not the race.
- Reading-view keyboard paging, Escape in the search field, the Backlinks headings while a base is active, and SB finding 4 are logged in the findings, not fixed.
- Not touched (other rounds' files): `properties.ts`, `tables.ts`, `wikilinkComplete.ts`, `canvas/cards.ts`, `folder_dialog.rs`, `pdf_export.rs`, the vault Rust.
