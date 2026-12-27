# S1208 TJ notes: other programs' clipboards, a note's own windows, canvas, drawing and search

Branch `rebuild/s1208-tj`, from main 2fbca199. The findings, ranked, are in `S1208_TJ_FINDINGS.md`.

## How the day was run

- The debug app with its frontend served by Vite from this worktree on port 1498, in a private headless sway (`ROUND=tj`,
  socket under `/tmp/grove-s1208-tj-run`). The app, the input driver, `grim`, `wl-copy`, Chromium and a small GTK program to drag
  files from used only that socket. Tools: `/tmp/grove-s1208-tj-tools`; screenshots: `/tmp/grove-s1208-tj-shots`.
- The baseline was a build of 2fbca199; the fixes were checked with this branch's own build.
- Vaults: `/tmp/grove-s1208-tj-vault`, and `/tmp/grove-s1208-tj-vault2` for the vault switch.

## Changes

| Finding | Files | What |
|---|---|---|
| 1 two windows, one note | `main.ts` | What is waiting is saved as the window loses the keyboard |
| 2 settings | `settings/store.ts` | A `BroadcastChannel` tells the other windows each change; they apply it without writing it |
| 3 sidebars | `main.ts`, `styles/base.css` | A note's own window has both, closed; a button closes them; no vault footer, ribbon or status bar |
| 4 paste | `src-tauri`: `clipboard.rs`, `outside.rs`, `lockdown.rs`, `lib.rs`; `editor/clipboard.ts`, `api.ts` | New command `read_clipboard_text`, only used when the page's own read is refused |
| 5 session | `noteWindows.ts` (new), `workspace.ts`, `main.ts`, `lockdown.rs` | A record for each window, by a name in its address (`&window=`) |
| 6 files | `editor/outsideFiles.ts` (`takeDrops`), `canvas/cards.ts`, `drawing/editor.ts` | Boards and drawings take pasted and dropped files |
| 7 `[[` | `editor/wikilinkComplete.ts`, `canvas/cards.ts` | The note's list is off while a cell is typed in; `menuParent` says where a cell's list goes |
| 8, 9 search | `shell/searchView.ts` | "Try again", `stale` after a failure; `copyText` |
| 10 toolbar | `styles/drawing.css` | |

- No new packages or crates. One new Tauri command, with its permission.
- Files stay in Obsidian's formats. The windows' records are in the webview's storage, beside the saved layout.

## Decisions

- **Clipboard access.** GTK notes each key and mouse button pressed in a window; `read_clipboard_text` answers once for each,
  within two seconds. The page can't make such a press. It gives text only; files take a paste key (review r1).
- **A late clipboard** pastes nothing if the text or the selection changed meanwhile. The check is the one TH added on its branch
  (`untouched`), with the same name and words, so the two merge easily.
- **Sidebars in a note's own window** instead of sending the command to the main window: Wayland compositors may refuse to raise
  another window, and the keyboard would then be nowhere.
- **Closing the main window** closes the others first and waits for them.

## Review r1 fixes

| Item | Files | What |
|---|---|---|
| 1 BLOCKER, copied files | `outside.rs`, `clipboard.rs`, `lockdown.rs`, `editor/clipboard.ts` | Reading the text no longer makes a file grant; it says only whether there are files. A paste names its key by the time it was pressed (`KeyboardEvent.timeStamp`), and gets the files copied at that press, not the newest press's. **The menu's Paste of copied files is gone with this**: it says to use Ctrl+V |
| 2 canceled quit | `noteWindows.ts`, `main.ts` | A note's window tells the main one that its close has begun, or that it stays. "Stays" ends the quit, and windows that had gone are opened again, also when the main window's own question is answered with "Keep open". A record is marked closed only as the window is destroyed. A second close goes ahead only without a window that never answered |
| 3 order of edits | `noteEditors.ts`, `editor/merge3.ts`, `main.ts` | A window tells the others a note's text as it loses the keyboard, and before each save, with the text it was made from. They take it in at once and go on from it. A told version that turns up on disk is no outside change, whichever save was first. If its window doesn't save it within 5 seconds, one that shows it does |
| 4 slow pictures | `editor/clipboard.ts` | The place is held before a picture is read, by either reader, and the note is compared too |
| 5 surviving tabs | `noteWindows.ts`, `main.ts` | A window comes back when any of its files is left. The layout is saved before a vault switch closes it |
| 6 settings | `settings/store.ts`, `main.ts` | The channel is open before the files are read. What is heard meanwhile goes on top of them, and others are asked for their changes not yet written, or made in the last 10 seconds. The later of two changes stands |
| 7 link drops | `editor/outsideFiles.ts`, `canvas/cards.ts` | The page's own drop events, one drop told twice, and links with files. In the real app Chromium gives a link as plain text, with no list of addresses, so a real drag did nothing before; text is taken now too |
| 8 toolbar | `styles/drawing.css`, `drawing/view.ts` | It wraps in panes under 456px, and a drawing is fitted below it |
| 9 tests | below | |
| 10 plain paste of HTML | `editor/htmlToMarkdown.ts` (`htmlToText`) | The words, a line for each block |

## Regression tests

`test-s1208-tj.mjs` (in `npm test` after `-te`) has 108 checks. The same script, with this branch's mock backend, on older code:

| Code | Fail | |
|---|---|---|
| 2fbca199 | 71 | |
| 696d0356, the reviewed commit | 36 | Items 1, 2, 3, 4, 5, 7, 8 and 10 each have at least one |
| here | 0 | |

Those two runs also counted the greyed-out "Redo" as a covered button, a mistake in the check, corrected since. On 696d0356 two of the 36
(460 and 455px) failed for that alone. Two more there are of `[[` in a card's table, which had passed on that commit with the script of the
time; I didn't look into why, so I don't count them as the review's. The other 32 are.

- **Item 6:** `settings/windows.test.ts`: all three cases fail on 696d0356 (with the class exported for the test).
- **Item 1:** `outside.rs`, two cases: typing and clicking give no files; three pastes asked for after all their keys were pressed keep
  their own. They need the new functions, so they don't compile on older code.
- **Items 2, 3 and 5:** also `noteWindows.test.ts` and `twoWindows.test.ts` (two windows with their own modules over one disk).
- **Hover** is checked with a real pointer on the sidebars' two buttons and on "Try again". The failing search now runs in the app's own
  sidebar, over a restart. "Copy search results" is checked with 2,500 files.
- Two older tests were changed in the first part of the round: `test-table-links.mjs` (a card no longer cuts off its table's list, so
  the part on choices out of view cuts it off itself) and `saveLoss.test.ts` (it reads `main.ts` for the call that closes the window).
  `readOrdering.test.ts` has one more field in its stand-in for the editors.

## Final checks

Through the gate, on `ead61364` (only these notes and the findings were edited after it):

- `tsc` clean; `vitest` 2450 of 2450; `npm run audit:offline` passed; `test-s1208-tj` 108 of 108.
- `cargo test --offline`: 451 passed, 8 ignored. The run before it had 9 failures in tests that write large files, with `/tmp` (a memory
  disk) nearly full; it passed once space was freed, on the same code.
- **All 156 commands of `npm test`, `posttest` and the audit**, each run by itself: 151 passed. `npm test` as one chain stops at the first
  of the known failures, so it was not run that way.
  - `test-r27a` (after 14 checks), `test-r27g` (18), `test-canvas-notes` (3) and `test-math` (5) stop at the same check on 2fbca199.
  - `test-bases-card-links` failed once, after 87 checks ("a notice when the found note cannot be loaded"). Alone it passed three
    times out of three, here and on 2fbca199. The log has it as flaky from earlier rounds.

**In the real app**, with this branch's own build, real keys, clicks, hover and drags:

- Ctrl+V, Ctrl+Shift+V, Paste and "Paste as plain text" with text, a picture and a copied file, and rich text copied in Chromium. On a
  board: text from the menu, a file with Ctrl+V.
- Two files pasted one after the other with the page stalled and the clipboard changed in between: each paste had its own.
- Files dragged onto a board from another window; a link and selected text dragged out of Chromium onto a board, and a link onto a note.
- One note in two windows, typed in by turns four times without a pause: one line, no conflicted copy.
- A quit with text in a note's window that could not be saved: "Keep open", more typing, that window closed by itself (Grove stays),
  then a fresh quit. Storage was made to refuse for this, through the test's probe.
- A restart after the shown note of a window was deleted; a vault switch and back with two tabs; Search, a new folder and the outline in a
  note's window, with the button's name on hover; settings in both windows; the toolbar at about 400 and 330px.
- From the first part of the round, not repeated: files dragged onto a drawing, `[[` in a card's table, "Copy search results".

**Only in headless Chromium:** the search that fails and "Try again"; slow pictures; a drag with both links and files; HTML with no plain
text beside it; a settings change while a window starts (unit test).

**Network:** the round's rule is none, and it was broken by accident. A test click on a pasted link had Grove open `example.org` in Chrome,
on the scratch profile, where Chrome's own extensions opened two sign-in pages; some test keys went to one of them, and nothing was signed
in. A web page card of `example.org` on a test board had loaded in the first part of the round. Chromium as "another program" was not cut
off from the network either.

## Size

Source and unit tests against 2fbca199: 1530 lines added, 197 removed, in 33 files.

## Merging

- **TH** changes `paste` and `copySelection` in `editor/clipboard.ts`: keep its `same()` checks, and this branch's `catch` and pictures.
- **RY, TD, TG** and **TI** change `noteEditors.ts`: every `this.disk.set` there is `this.nowOnDisk` here.
- **TG** changes `settings/store.ts` and **RY** and **TI** change `main.ts`; the changes here are separate blocks.

## Left for later

See the end of the findings. The largest: Paste in a property's menu (TI's file) still reads the clipboard through the page.

## Review r2 fixes

These changes follow 9abf73a1. The earlier run counts above predate this revision.

- **#3** Note messages carry operation IDs and a send time. Each window retains its latest local branch across a fast save, orders concurrent insertions consistently, and records the merged parent before saving. The disk conflict check wakes on delivery and waits up to one second. The two new cases in `twoWindows.test.ts` cover repeated delivery of an independent identical digit and two blurs before either message arrives (250 ms delay).
- **#1** GTK assigns a single-use action ID before forwarding a paste key. Rust looks up that exact ID within the window. The overlapping paste test now tries a replay and an unknown ID while another file paste waits. The TJ browser fixture provides an action ID and checks the request. Native GTK event ordering still needs desktop verification.
- **#2** Only remaining children that were individually asked at least five seconds ago and never answered can be overridden. Cancellation blocks the attempt, and coordination errors leave the parent open. Tests cover a silent sibling alongside a prompt or cancellation and a failed window list.
- **#6** Each newer change retires the previous replay for that key. Successful Grove config writes record the snapshot's per-key versions in vault-specific webview storage. Loading samples these before the file reads. The restart case closes the latest writer before starting another window, then closes all channels before reloading.
- **#7** DOM and native drops pair files and links independently per target. The new cases cover a mixed PDF and URL delivered by the DOM alone and in both dual-delivery orders.
- **#9** The TJ links use the browser harness's loopback frame fixture. No browser, desktop application or test ran in this revision. No external URL was opened.

**Verification blocked.** From rebuild/app I attempted `./node_modules/.bin/tsc --noEmit`, `./node_modules/.bin/vitest run`, `cargo test --offline --manifest-path src-tauri/Cargo.toml`, `node scripts/test-s1208-tj.mjs`, `npm run audit:offline` and `npm test` through `~/workspaces/remote/bc-share/grove-1208/gheavy` with a loopback-only network namespace requested, npm and Cargo offline, and `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tj`. Each stopped in the gate before execution because `/run/user/1000/heavy-build.lock` was read-only. The npm chain never reached its first command. Escalation requests failed. The four TypeScript regression files and TJ script were also copied onto an archive of 9abf73a1 for comparison. The gate stopped that attempt too. There are no verified before/after results for these cases or the Rust changes.

**Static checks.** `git diff --check` passed. `git diff --exit-code 2fbca199 -- rebuild/round27-shots` confirmed the five restored screenshots match the baseline.

## Review r3 fixes

- **#3** The disk merge reports overlapping hunks even when their edits agree. Dirty notes wait up to one second for the matching peer text before applying ordinary disk merge rules. Peer operation IDs still suppress repeated delivery. A bounded chain of 16 consecutive sends retains the common parent across blurs. The merged branch keeps the insertion order for a follow-up send. Added two-window cases for the 5 ms watcher beating the 40 ms message with mixed edits and for two sends before a reply.
- **#6** Bookmark versions advance separately per sending window. Startup reads committed versions before the files and skips operations already covered by the snapshot. Added a restart after the removing writer exits, followed by an unrelated save, and a test for simultaneous pending batches.
- **#7** Note drops use the same component pairing as boards. Pairing checks the target, gesture, coordinates and opposite delivery source. Added unit cases for distinct board positions and mixed note drops. The TJ browser fixture checks one PDF write, one embed and one loopback URL for page alone, native alone and both orders.
- The API and mock comments now describe the opaque native paste action ID.

**Verification (#9)** The sandbox stopped the serial gheavy invocation at the read-only lock /run/user/1000/heavy-build.lock before the loopback-only namespace or any command started. The requested environment set Cargo and npm offline and CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tj. TypeScript, Vitest, offline Rust tests, the TJ browser fixture, the offline audit and npm test did not run. The npm chain never started. No baseline comparison or desktop run was verified for r3. Two rapid native pastes on a stalled webview, desktop retry and slow-image behavior remain unchecked. Earlier counts do not establish r3 results. The static git diff --check passed.

## Review r4 fixes

- **#3** An equal overlap with no conflict is remembered with the parent it was typed from when the disk watcher gives up. A later message from that parent is merged with `mergeTyped`, so the second identical insertion is kept and then saved. If that merge cannot be done, the other window's text is kept as a copy instead of being dropped. An outside edit that is not one of Grove's own messages still uses the ordinary disk merge. The new case in `twoWindows.test.ts` uses a 5 ms watcher, a 1500 ms channel, and typing on another line through 1200 ms.
- **#6** Committed bookmark coverage stays the snapshot high-water. Each live batch has its own id, so hearing Y does not skip X. Batches received out of order are replayed onto the loaded list in sender order. The new case delivers Y, then the replay `[X, Y]`, while the reader is still loading, then saves an unrelated bookmark and reads it back after a restart.
- **#7** A note drop whose page half is only a plain `https` URL goes through the same pairing as a file drop. Prose and a drag that started in Grove still take the ordinary path. The unit tests cover both orders against a native PDF plus URL, and two board drops at one point with a dragover between them.

**Verification.** Not run in this revision. `git diff --check` is the static check. The tender runs the gheavy gate.

## Review r4 follow-up

- **#3** Clearing the equal-overlap note no longer throws when that map was never built. An ordinary reload that kept local typing still keeps the disk text as a copy and schedules the save. A live peer channel still remembers an equal overlap and merges the late message.
- **#7** A plain URL inserted by the page is remembered at the position it ends. The native file of that same drop is embedded there, after the URL.

## Review r5 fixes

- **#3** A late peer message is merged against the note from before `merge3`, then typing done after the timeout is replayed. A remote-only insertion `merge3` already applied is left as the one copy. An equal insertion `merge3` collapsed is put back (`omega00`). A failed ambiguity copy stays unseen, with the pending parent kept, until `keepCopy` succeeds, so a redelivery can retry.
- **#6** Saving bookmarks records this window's own writer as covered. A live batch from another window stays out of `covered`, so a save after Y and before X does not drop X.

## Bookmark replay after adopt

`adoptBookmarks` now makes the written list the replay base. Batches that snapshot is known to cover are dropped. A batch it does not cover is replayed onto it, so the next local or remote bookmark edit does not rebuild from the list read at load and drop what Obsidian or another window had put in the file. The TG bookmark fixtures plant the same snapshot into the replay base when they replace the list directly. Coverage is `obsidianStore.test.ts`, "adopting a written bookmark list keeps that snapshot, and a batch the snapshot does not cover".

## Merge of main (d5e3592e)

`main` at `d5e3592e` (TH, on top of RY, TD and TG) is merged into this branch. `package.json` keeps every test script, including `test-s1208-th.mjs` and `test-s1208-tj.mjs`. In `editor/clipboard.ts`, TH's `same()` checks, `attachmentPaste` and cell paste stay, and so do this branch's system-clipboard `catch`, the picture hold before the bytes are read, the note path in `untouched`, and the file-manager paste action.

## Reconciliation after the main merge

Adopting a written bookmark list still drops a batch the snapshot covers and replays one it does not. A live operation ordered before a covered operation on the same bookmark is not replayed on top of that snapshot, so an older add from another window cannot bring back a bookmark this window already removed. `obsidianStore.test.ts` covers window A adding X and saving it, window B receiving that add and removing X, Obsidian adding E, and B's write landing as E without X.

## Reconciliation follow-up

A covered operation suppresses an earlier one only when the adopted snapshot actually contains the later effect. Window A can add X without saving it, B can receive that add and rename it, and B can then adopt a file that holds only external E: the rename never landed, so A's add stays and replays to the renamed bookmark. An operation that did land leaves its order behind after its batch is dropped. A's saved add can arrive after B has removed X and adopted E without X; that older add is rejected. An unrelated late batch still applies, and so does a re-add newer than the removal.

## Reconciliation r5

A landed title does not drop an earlier move of that bookmark into a group. Those effects do not supersede each other, and a placement made before the rename still finds the renamed bookmark. A remove and an add in one batch keep their places in that batch, so the add is not treated as already landed while the remove is replayed over it. Dropping a group remembers each group inside it. An older insert aimed at one of those groups stays out. A newer insert still applies.

## Reconciliation r6

A landed insert into a group no longer records a presence floor on that group, so a second insert into the same group is kept. The group is still checked when it was removed. A placement finds its group, and the entry it goes before, after a rename: every field but the title, creation time included. A title stays on the strict signature. A file added again with another creation time is not moved by the old placement. A placement that the adopted file already satisfies, renamed entry included, is dropped and is not replayed onto a later snapshot.

## Reconciliation r7

Dropping a group still records an absence floor when the written list is already the one on screen, including each group inside it, so a delayed older insert cannot bring the drop back by changing what the group holds. A placement floor is per bookmark: creation time and every field but the title. Two bookmarks that share a path and were created apart do not cancel each other's moves. An older removal of that path still loses to the placement that landed.

## Reconciliation r8

An ordinary flush, where the written list is already the one on screen, also records a placement floor and the path floor that goes with it. An older removal of that path no longer replays first and leaves the placement with nothing to move. A placement into a removed group is rejected the same way an insert is, for the group itself and for a group inside it, so an older place cannot change what the drop holds and bring the group back.

## Reconciliation r9

A placement keeps its floor when a later sibling is placed into the same group before the flush. The file holds both, in the order they were placed, and an older removal of the earlier one does not delete it. Dropping a group also rejects an older placement that would take an entry out of that group, or out of a group inside it. A newer placement, and an older one that does not touch the dropped group, still apply.

## Reconciliation r10

A landed placement keeps its floor when any later sibling op is in the same flush, not only a later placement. An insert into the group, an add at the end of the list, or a title of that new sibling is replayed with the place, so the file comes back as it was written and an older removal of the placed bookmark does not delete it. Dropping a group rejects every older edit that would change what the group held or the name the drop was aimed at: a title, a removal, a move or a drop of an entry inside it, directly or in a group inside it, a title of the group, and an insert aimed at it. A newer edit, and an older one outside the dropped group, still apply.

## Reconciliation r11

A placement keeps its floor when a sibling inserted, added or placed after it is renamed before the flush. The introduced entry is followed through that rename, including a chain of renames, a title along the way, and a sibling inside a nested group, so the file comes back as it was written and an older removal of the placed bookmark does not delete it. A newer removal still applies. Dropping a group remembers each path a descendant had before a rename in that flush, including a chain and a descendant inside a nested group. An older edit aimed at one of those former paths cannot change what the drop held. The rename itself still replays. An older edit outside the group, and a newer edit, still apply.

## Reconciliation r12

A placement keeps its floor when the path a later sibling was renamed away from is used again by a different bookmark, creation time included, before the flush. The rename is still the one that landed, so the file comes back as it was written and an older removal of the placed bookmark does not delete it. A newer removal still applies. The same holds for a chain, a title along the way, and a sibling inside a nested group. Adopting a changed snapshot that already contains a group's removal does not replay a rename that removal took when the bookmark is gone and a different file sits on the old path, at the root or nested. The same bookmark still on that path is renamed, and so is a rename the drop did not take. A chain that still replays renames that bookmark and leaves a different one that reused a path along the way.

## Reconciliation r13

A second adoption of a chain that still replays reconstructs each move by the identities it already remembered, then refreshes that memory from the reconstruction. The file on a path the chain passed is not recorded as one the later move created, so a further adoption still leaves it. That holds for a nested chain and for a longer one at the root, and for one rename of a path another file shares. An identity the list being reconstructed does not hold is kept, so a snapshot that dropped the bookmark does not make the next replay rename whatever file is on that path. When the same bookmark comes back, the chain renames it and leaves the other file.

## Reconciliation r14

A rename shared by two bookmarks is retired only when every bookmark it remembers is accounted for. A reconstruction that moved only one of them no longer treats that as the whole rename: the other one, back on the old path after it had disappeared, is still renamed, including through a chain and inside a group. A different file on that path is left where it is. The rename is retired when every remembered bookmark is at the new path, even if this reconstruction had none of them left to move, and when a drop the snapshot contains took them. One that then comes back on the old path stays there.

## Reconciliation r15

A shared rename chain is retired from the last rename back. When one bookmark has reached the end and a covered drop took the other, the earlier renames follow that consumed rename and are retired with it, including a longer chain and a bookmark nested in the dropped group. A later file that puts the survivor back on the original path leaves it there. A survivor still on the original path, or still short of a later rename the snapshot has not contained, keeps the chain, and a further file is renamed through.

## Reconciliation r16

A covered drop that a changed snapshot already contains is kept as identity evidence while a rename it accounts for is still open. The drop is not replayed. A later snapshot can still retire that rename once every bookmark it remembers has arrived or was taken by the drop. That holds when the survivor was put back on the original path first, or only part way along the chain, and for a bookmark nested in the dropped group. The evidence is dropped once those renames are retired. It is also dropped when the removed bookmark or its group is back in the file, so a later disappearance does not count as that drop, and a survivor that has not landed keeps the chain.

## Reconciliation r17

An identical adoption prunes a covered drop whose group or bookmark has come back, so a later disappearance is not that drop. A chain that is still open renames the survivor again. A covered drop is remembered by the rename identities it took, at the path each rename recorded. A different file in the dropped group does not account for a renamed bookmark outside it, even when the creation time is the same or both are missing.

## Reconciliation r18

A bookmark a covered drop took counts as back only on a path its renames tracked. An unrelated file with the same creation time, or with none, does not clear that evidence, so the chain still retires once the survivor arrives. A later file that puts the survivor on the original path leaves it there. The same bookmark back on a tracked path still clears the drop, and an open chain renames it.

## Reconciliation r19

A rename extends a bookmark's chain only when it happens after the previous step. An earlier rename that reused an intermediate path, including one that left W for Y before X moved to W, is not that chain. A later file with the same creation time, or with none, still at Y does not clear a covered drop of the bookmark that later passed through W. The chain still retires once the survivor reaches Z, and putting that survivor back at X leaves it there.

The page-layout checks wait until the probed node moves, a queued graph paint settles on its zero-delay timer, and a settings broadcast is waited out until its delivery settles. A fixed delay could return first when the event loop was busy.

## Reconciliation r20

A covered drop records the move ops that carried each bookmark, in order, when the drop is covered. Later snapshots decide that the bookmark came back, or that a rename is consumed, only from that record. Another chain that reached the same path earlier, such as Q to W to Y before X to W to Z, a second chain into that path, a chain that crossed the destination, a later arrival on the path, or the creation time added again on a path the earlier chain left, does not count. That holds when the creation time is the same and when both are missing. The chain still retires once the survivor reaches Z, and putting that survivor back at X leaves it there. The same bookmark back on a path its own chain recorded still clears the drop.

`heard()` waits out two quiet timer turns after a delivery, so a broadcast posted in the same timer phase is delivered before a negative assertion.

## Reconciliation r21

A rename is superseded by the chain of moves that carried its bookmarks, not by a path those moves used. A later rename through that path, one that ends on it, or an add or a removal of another file there, does not retire an earlier chain that is still open. The unrelated bookmark stays, when the creation time matches and when both files have none. The chain still retires once the survivor reaches Z, and putting that survivor back at X leaves it there. The path floor that rejects an older removal stays on the path the rename landed on.

`heard()` also requires the delivery counter to advance before those quiet turns, so a wait cannot succeed on silence alone.

## Reconciliation r22

A covered drop still raises `member-path` for each descendant path, and that key is what rejects a move with no recorded chain. A remembered move is rejected only when one of its chains has `member-path-chain` for the path it leaves. The chain is the earliest move that held that descendant in the list the drop saw, the same walk as the former-path floors. A remembered identity that is not in that list does not get a floor: matching it by creation time would put the floor on a chain that only shared a path. Former paths sit at the rename's order, and the path at the drop sits at the drop, so the chain's own rename still replays. An older edit of the bookmark the drop took still loses.

Rename X to W to Z, drop G, flush, and adopt A back at X. A is shown at Z and the chain stays open. P, inside H, shares B's creation time, or neither has one and they share a heading. Rename P to W, drop H, and adopt A at X with H gone. A is still shown at Z. The same holds when P is nested, and when W is only a path P left on the way to Q. Adopting A already at Z retires the chain, and putting A back at X leaves it there. On the path-only check all six stop at W.

Floor and supersession keys, and whether one can reject or retire a move that carried a different bookmark and only shares a path:

- `rename-chain`. A later step of the chains a move carried. A different bookmark does not share the key. No change (r21). Corrected in r27: two bookmarks one move carried did share it.
- `path`. Adds, removes, inserts, and a move with no recorded chain. A remembered move does not consult it. An unrecorded move renames every file on the path, so it should still lose. No change.
- `kind`. A placement, creation time and every field but the title. A different creation time does not match, and moves do not consult it. No change.
- `group`. The group's creation time, including a group nested in a drop and the group an insert or a placement names. Not a path. No change.
- `member` (`kind` of an entry a drop took). Titles, places, and drops. The signature includes the path and the creation time. No change.
- `member-path`. The path-only absence floor. It was rejecting A's W to Z after an unrelated drop of P at W. Fixed: remembered moves use `member-path-chain` instead. A move with no chain still uses this key.
- `member-path-chain`. The new key. It matches only a chain that carried the descendant the list held.
- `member-plain`. A removal. The op names a path and deletes every plain bookmark on it. Moves do not consult it. No change.
- `query`, `url`, and `sig`. Bookmarks that are not files, or a signature that did not parse. Not a path. No change.
- Covered-removal lineage. A drop accounts for a rename only when that move is in the chain recorded for the bookmark it took. No change (r20).

No other family can reject a move of a different bookmark that only shares a path. `heard()` was left as r21 fixed it.

r23 corrects this list. It names every op inside each family, and it includes titles, which this list left out.

## Reconciliation r23

A covered drop's chain floor stops where `carryLineage` stops. An insert of another bookmark on a path the chain left is a gap, so the walk does not continue into the earlier rename, whether the creation times match or both are missing. Rename X to W to Z, drop G, and adopt A at X. Insert a different bookmark at W into an empty H, with A's creation time and subpath, or with neither creation time and the same heading. Drop H and adopt A at X with H gone. A is still shown at Z. The chain still retires once A is already at Z, and putting A back at X leaves it there.

A title supersedes another title only for the same bookmark: every field but the title, creation time included. Two files at one path that were created apart keep both titles, and so do a file and a folder that share a path, two searches that share a query, and two pages that share an address. That holds when one of them has no creation time. The path, query, or url key still carries the title, so an older removal of that path loses. A drop of a different bookmark that only shares the key does not lose to the title, or to a placement of the other bookmark. A drop of the bookmark that was titled still loses.

Floor and supersession keys. For each op the key carries, whether it can reject or retire an op of a different bookmark:

- `rename-chain`, effect `path`. Raised by a contained move, one key for the move that started the chain. Consulted by a later move of that same chain. A move of a different bookmark is a different op and does not share the key. Two bookmarks one path-wide move carried are that one chain. No change (r21). Corrected in r27: those two bookmarks shared this key. The chain names each bookmark.
- `path` (`path:` plus a heading). The op kinds:
  - `add`, effect `presence`. The op names a path. `bookmarkTree` treats creation time as irrelevant for a second file at that path. It rejects an older removal or unrecorded move of the path. It does not reject a title or a placement. No separate identity. No change.
  - `remove`, effect `absence`. Deletes every plain bookmark on the path. It rejects an older add, insert, drop, or unrecorded move of that path. The conflict is the path, including a drop of one of the files there. No change.
  - `insert` of a file or folder, effect `presence`. Same path key as an add, and the same rule: a second file at that path is the same insert. No change.
  - `drop` of a file or folder, effect `absence`. Recorded on the path key, so an older add or unrecorded move of the path still loses and the dropped file is not brought back. A title or a placement on that key used to reject the drop too. A drop now ignores those two effects on the shared key and reads them from the bookmark instead, so a title or a placement of a different file does not reject it. A removal of the path still does.
  - `place`, effect `placement`, also raised here beside `kind`. Consulted by a remove, an add, an insert, and an unrecorded move, so an older removal of the path loses. A drop does not read placement on this key (see `drop`). Two placements do not consult it. No change to the removal.
  - `title` of a file or folder, effect `title`, also raised here beside `title-id`. A title does not consult this key for another title (r23). A remove still does, so an older removal of the path loses. A drop does not read title on this key. No other op kind is rejected: title supersedes only a title and an absence.
  - A move with no recorded chain consults `path` on both ends. It renames every file there, so it should still lose. A remembered move does not consult it. No change.
- `title-id`. The kind signature, title removed, prefixed so it is not the placement key. Raised by a title. Consulted by an older title, and by a drop of that bookmark. A different creation time does not match, and neither does a missing creation time against one that is present, nor a file against a folder. Two bookmarks that differ only by title share it, including when the creation times are equal or both are missing: the place in the list is not part of the key. A signature that did not parse stays on `sig`, which already names one bookmark. New (r23).
- `kind`. A placement. Creation time and every field but the title. Consulted by a placement, and by a drop of that bookmark. A different creation time does not match. Moves and titles do not consult it. No change.
- `group`. The group's creation time. Insert, title, and drop of a group, and the group an insert or a placement names. A different group does not share it. A title of a group consults `title-id` for another title, not this key. No change.
- `query`. Insert, title, and drop of a search. The same split as `path`: the insert is the query, because a second search of that query is the same insert. The title consults `title-id`, so a different creation time keeps its title. The drop ignores title and placement on this key and reads them from the bookmark. The drop's own absence stays on the query, so an older insert of that query still loses. No separate remove op exists for a search.
- `url`. Insert, title, and drop of a page. The same split as `query`.
- `sig`. A signature that did not parse, for whichever op carried it. The text is the whole signature, so a different bookmark does not share it. Two titles of one unparsed bookmark do not share it either, because the title is inside the signature. No change.
- `member`. The kind signature of an entry a drop took, prefixed. Titles, placements, and drops of that entry. The signature includes the path and the creation time. A different bookmark does not match. Moves do not consult it. No change.
- `member-path`. The path-only absence floor from a drop, including a path a descendant left. Consulted only by a move with no recorded chain. That move renames every file on the path, so it should still lose. A remembered move does not consult it. No change.
- `member-path-chain`. Absence for one chain and one path. A remembered move consults it. The chain is the continuous walk `carryLineage` uses. An insert of another bookmark, or any gap, stops the walk, so the floor is not attached to an earlier rename that only shares a creation time or a missing one. Fixed (r23).
- `member-plain`. A removal. The op names a path and deletes every plain bookmark on it. Moves do not consult it. No separate identity. No change.
- Covered-removal lineage. A drop accounts for a rename only when that move is in the chain recorded for the bookmark it took. The record already uses `carryLineage`, so a gap was already excluded there. The floor walk now matches it. No change (r20, r23).

`heard()` was left as r21 fixed it.

## Reconciliation r24

`formerDescendantFloors` walked every earlier move and skipped everything else, so an insert of another bookmark on a path the chain had left did not stop it. The walk then raised a `member` floor for an earlier file that only shared a creation time, or shared having none. A title of that file, ordered before the rename, was rejected, and the file reached Z without the title. The walk is now `lineageBack`, the same continuity as the chain floor. Rename X to W to Z, drop G, and adopt A at X. Insert a different bookmark at W into an empty H, drop H, then deliver a title of A at X ordered before X to W. A reaches Z with the title, for equal creation times and for none. The chain still retires once that titled file is already at Z, and putting A back at X leaves it there, still titled.

A title is contained only for the bookmark it names. Two files at one path, created apart, can both be titled with the same text. A changed snapshot that has that title only on the second file used to count both ops as contained, because `titleMatches` used `sameBookmark` and ignored creation time. The first file lost the edit, and `title-id` never saw it. Containment now uses the title identity, including after a rename. When a covered move has already carried the file and will not replay, the title that is still open is aimed at the path the snapshot holds, and only when that identity is gone from the old path and present on the new one. A different creation time does not follow.

`chainStep` is the one continuity check. `back` and `forward` are the same rule. A bookmark that was not on the path stops the walk. A move that meets another arrival of this identity stops it too.

Every backward walk in `store.ts`, and the forward half that shares the helper:

- `lineageBack`. History backward from a bookmark and a path. Uses `chainStep`. A gap stops it, including an insert, and so does an ambiguous move. No change to the rule (r23). `formerDescendantFloors` now calls it (r24).
- `carryLineage`, forward of the move. Uses `chainStep`. The backward half is `lineageBack`. No change (r23).
- `formerDescendantFloors`. Was its own backward pass over moves only. Now `lineageBack`. Fixed (r24).
- `carriedMemberPathFloors`. Calls `lineageBack`. Already this continuity. No change (r23).
- `identitiesCoveredByDrop`, `rememberMoveLineage`, `unresolvedCarry`. Each calls `carryLineage` (or a lineage that call recorded). No change.
- `movesConsumedByCoveredRemoval`. Last move first. It does not walk a path through earlier steps. An open later step is `carryLineage`. No change.
- `effectsContained`, and the pass over moves that changed nothing. Last op first, judging the snapshot. Not a path walk. No change.
- `rewindMoves`. Undoes later moves on one list, last first. It stops when this identity is still on the old path and also at the new one (`sameMovedMember`). There is no per-step before and after, so `chainStep` does not apply. No change.
- `absorbIntroduced`. Drops entries from a follow list. Not history. No change.
- `pathAtDrop`. Follows a lineage that was already built. No change.

Every bookmark comparison, and the identity it uses:

- `sameBookmark`. Insert sameness, as bookmarkTree's `same`: a group by creation time, anything else by path, heading, search or address. Creation time of a file does not count. Used only by `insertedBookmarkPresent`. A title, a drop, and a placement do not use it. No change.
- `sameTitleIdentity`. The bookmark a title, a drop, or a placement names, title aside. Every field but the title, creation time included, so a missing creation time does not match a present one. A group is when it was made. New (r24).
- `titleMatches` and `titledEffectContained`. `sameTitleIdentity`, including once a later contained move has rewritten the path. The identity is copied onto that path. Fixed (r24).
- `retargetTitleAfterMoves`. A title that is still open, whose file or folder a covered move already carried. The sig follows those moves only when this identity is absent at the old path and present at the new one. It does not search the tree for another bookmark that shares a creation time. New (r24).
- `bookmarkIdentityPresent`. `sameTitleIdentity`. A drop is contained when that bookmark is gone, even if another file remains at the path. Fixed (r24).
- `treeItemMatches`. `sameTitleIdentity`. A placement, a drop of an introduced entry, and a move followed through a later contained op. A missing creation time does not match a present one. Fixed (r24).
- `descendantMembers` and `descendantGroupKeys`. `sameTitleIdentity`. A drop of one folder does not take the children of another folder that only shares the path. Fixed (r24).
- `sameMovedMember` and `sameMovedIdentity`. Type, path, heading, and creation time. Both missing matches. One missing and one present does not. The move identity. No change.
- `sameCreatedBookmark`. The same, without the path, because a chain changes the path. No change.
- `bookmarkOnPaths` and `removalTakes`. `sameMovedMember`. No change.
- `introducedPresent` for an add. The path, and creation time when both name one. A missing creation time matches a present one. That is how an add applies: any plain file at the path counts, and the op will not add a second. Tightening it would keep an add the writer will not apply. No change.
- `insertedBookmarkPresent`. `sameBookmark` or the whole signature. A second file at that path is the same insert. No change.
- `titleIdentityKeys` and `placementKeys`. The kind signature, title removed, creation time included. Title versus title, and a placement, already used these (r23). No change.
- `replayBookmarkOps` for a remembered move. `sameMovedMember`. No change.

`heard()` was left as r21 fixed it.

## Reconciliation r25

r24 left three places where a conflict was decided on something other than the bookmark the op names, once a rename had aimed that bookmark somewhere else. A move whose destination already held both files was contained only when a later op was also contained, and the comparison was the whole JSON, title included, so a title the snapshot had edited kept the move open and the open title never followed it. A title that was still open was checked against the path it named before the covered move aimed it, so a clear at the destination lost and the old title came back. A drop recorded absence on the path, query, or url, so a covered drop of one bookmark rejected an older drop of a different bookmark that only shared that key.

A fourth gap showed up in the same pass. A title the snapshot contains only after a covered move floored the identity the op named, the path from before the move. An older title whose signature already named the destination did not meet that floor, and it replaced the title that had landed. The floor is now raised on the landed identity as well, at the op's own order. An identical snapshot still does not floor titles.

The decision points, and whether each one compares the bookmark after any retarget. Path-wide means the op really does rewrite every plain bookmark on the path.

Effect pairs in `effectSupersedes`. The pair is not the identity. The key that carries the effect is. The same effect wins. Then:

- `presence` beats `absence` and `path`. An add or an insert. The key is the path, query, url, or group. A second file at a path is the same insert, so the path key is path-wide on purpose.
- `absence` beats `presence` and `path`. A removal. It deletes every plain bookmark on the path, so the path key is path-wide. A drop no longer raises this effect on a shared path, query, or url.
- `path` beats `presence` and `absence`. A remembered move raises it on the chain, which is the bookmark. A move with no chain raises it on the path, which is path-wide.
- `title` beats `absence` only. Title versus title is the same effect on `title-id`. It does not beat a placement.
- `placement` beats `absence` only. Placement versus placement is the same effect on `kind`. It does not beat a title.
- `drop` beats `presence`, `absence`, and `path`. It does not beat a title or a placement. No op's own effect list is `drop`, and a drop skips this effect on a shared key, so drop versus drop is not this pair. New (r25).

Where one op rejects another. `uncoveredBookmarkBatches` drops what the snapshot contains, then calls `bookmarkOpSuperseded` with the retargeted title and the index the op had in its batch. `hearBookmark` calls the same check on the signature the writer sent. A heard op is not aimed: the move that would aim it is already gone from the batches, and strict apply does not put a title onto a path the signature does not name. A title that already names the landed path still meets the floor raised there.

- A remembered move. `rename-chain`, effect `path`. One key for the move that started the chain. A different bookmark does not share it. Judged on the move itself. There is no retarget. No change (r21). Corrected in r27: a path-wide move's bookmarks shared that key. Each bookmark has its own.
- A move with nothing recorded. `path` on both ends. The op renames every file there. Path-wide. No change.
- A title. `title-id` of the signature the caller passes. During adoption that is the signature after the covered move has aimed it, and the index stays the one the batch delivered, so a later clear of that bookmark still wins. Fixed (r25). The path key is not read for another title. It still carries the title, so an older removal of the path the title names loses.
- A drop. `title-id`, then the placement key, then `bookmarkOpKeys` with `title`, `placement`, and `drop` skipped. The placement key carries absence for this bookmark, title aside, so another drop of this bookmark loses, and so does a placement of it. A drop of a different bookmark shares the path, query, or url only as effect `drop`, which this check skips. Absence left on that shared key is a removal of every plain bookmark there, and it still rejects the drop. Fixed (r25).
- An add, a remove, an insert, or a place. `bookmarkOpKeys`. An add, a remove, and a file insert are path-wide: the op names a path, and a second file there is the same insert. A place is `kind`, creation time and every field but the title, path included. A place is not retargeted. The kind includes the path, and a stale place does not find the bookmark that has left it. No change.
- `destinationRemovalKey`. The group's creation time, absence only, and a placement is rejected there too. A group drop still raises absence on `group:`. A different group does not share it. No change.
- `moveMemberPathSuperseded`. `member-path-chain` for the chain and the path the move left, or `member-path` when nothing was recorded. The unrecorded move is path-wide. No change.
- `descendantMutationKeys`. `member:` plus the kind signature for a title, a drop, or a place of an entry a drop took. `member-plain` for a removal, which is path-wide. A drop of a descendant is still rejected here, not through the shared path key. No change.
- A title of a group the drop removed. The group's absence key. No change.

Floors a contained op raises. The order is the op's own, including when the floor is copied onto the landed identity.

- A move. `rename-chain` and the path the bookmarks landed on. An intermediate path is not floored. No change.
- A drop. Absence on the placement key, so drop versus drop is this bookmark. Effect `drop` on a shared path, query, or url, so an older add, a path-wide removal, or an unrecorded move of that key still loses. Absence stays on a key that is already one bookmark: a group, or a signature that did not parse. The shared key no longer carries absence. Fixed (r25). `formerDescendantFloors` and `carriedMemberPathFloors` are unchanged, and a gap still stops both walks.
- A title. The path, query, or url, and `title-id`, of the signature the op named. When the snapshot holds that title only after a later covered move, the same two floors are raised again for the identity the move landed, at this op's order. An older title that already names the destination meets that floor. An identical snapshot does not do this: its batches stay and rebuild the list. Fixed (r25).
- A place. `kind`, and the path, effect `placement`. Not copied onto a later path. No change.
- An identical snapshot. Removals, placements, and drops. A drop is included because its own effect list is absence, and the drop branch runs whenever a floor is raised. Titles are not floored. No change.

Containment. This decides whether the op leaves the batch. It is not a second supersession.

- A move's destination. Each remembered bookmark, title aside (`treeItemMatches`), followed through later contained moves. No later op is a follow that changes nothing, so the comparison is the same either way. The source still being occupied uses `sameIdentityAt`, which also ignores the title. A title the snapshot edited does not keep the move open. Fixed (r25). `createdByMove` still uses the whole JSON to see which items appeared at the destination. That records who the move carried. It does not reject another op.
- A title. `titleMatches` on `sameTitleIdentity`, and the same match after `titleAimed` follows later contained moves of that path. The identity is copied onto the landed path. A different creation time does not follow. No change to the match (r24). `titleAimed` is the helper both containment and the extra floor use (r25).
- A removal. No plain bookmark left at the path. Path-wide. No change.
- An add or an insert. The introduced entry, followed through later moves. An add treats a missing creation time as the file that is there: that is how an add applies, and tightening it would keep an add the writer will not apply. An insert uses `sameBookmark`, which ignores a file's creation time, because a second file at that path is the same insert. No change.
- A drop. `bookmarkIdentityPresent`. The bookmark, title aside, path included. It is not retargeted. Aiming a drop at the path the snapshot still holds would delete the file that the move carried. No change.
- A place. The list after replay equals the snapshot. The place is not retargeted. A later contained op is replayed with it, and a rename is rewound first so the place can find the entry by the path it had then. No change.
- `effectsContained` treating a changed list as the only candidate, apart from a remembered move that moved nothing this time. That is whether the op changed the window's list. It is not an identity conflict. No change.

Consumption and retarget.

- `movesConsumedByCoveredRemoval` asks `identitiesAccountedAtDestination`. A title difference no longer keeps that move open. The move landed. It follows from the containment fix (r25).
- `returnedOnRecord` and the removal evidence. The bookmark's creation identity and the chain that carried it. A different file with the same creation time, or with none, is not a return. No change.
- `retargetTitleAfterMoves`. Only a title the snapshot does not contain. The covered moves are the ones containment kept. The signature follows them only when this identity is gone from the old path and present at the new one. Supersession then sees that signature, and the op keeps its index. A clear later in the same batch still beats the title. Fixed (r25). Places and drops are not retargeted.

Regressions that failed on the store r24 left, and the guards that already passed there.

Failed before this round:

- An identical title follows a covered rename when nothing is added after the move. Both files end at Z, the title only on the second, and the first stayed untitled.
- A covered clear after a rename rejects the older title, judged at the destination. The clear is its own batch. "Old" came back.
- A clear later in the same batch still beats the older title after the rename aims it. The index is the one the batch delivered. "Old" came back.
- A title made before a covered rename floors the destination against an older title already aimed there. The delivered title named Z and replaced the one that had landed.
- A covered drop of one file does not reject an older drop of the other file at that path. The same for a file with no creation time, for two searches that share a query, and for two pages that share an address. The older drop was rejected and the other bookmark stayed.

Already passed, and they still have to:

- An older title retargeted onto Z still loses to the newer title made before the rename. Checking the retargeted signature without also flooring that identity would let the older title win.
- An older drop of the same file still loses to the covered drop once that file returns. The absence floor is on the placement key. The shared `drop` effect is skipped, so forgetting the placement floor would delete the file on its return.
- A path-wide removal still rejects an older drop, including after that file returns.
- A covered drop still rejects an older removal and an unrecorded move of that path, and a covered drop of the only file still rejects an older add of that path.

`heard()` was left as r21 fixed it.

## Reconciliation r26

A covered rename of B from Y to X raised `path` on X. An older drop of A, the file already at X, read that effect. `path` beats `absence`, so the drop was rejected and A stayed. The rename now floors each bookmark it carried on that bookmark's placement key, at the path it left and the path it landed on. A drop reads `path` there, so a drop of B still loses, including once B is put back on the path the drop named. A drop does not read `path` on the shared path, query, or url. A removal that clears every plain bookmark on the path still rejects the drop: that floor is `absence`, and the drop still reads it.

A title that is still open is retargeted by building a new op. The new op was stamped with its place in the batch after earlier ops had been removed, so a later clear lost to an older title. Every derived op copies the stamp from the op it was built from. A pass that filters, and a later pass that derives again, both keep the index the batch delivered.

Effect pairs in `effectSupersedes`. The pair is not the identity. The key that carries the effect is. The same effect wins. The r25 list stands, with this pair added:

- `path` beats a drop of a bookmark the move carried, and does not beat a drop that only shares the path the move landed on. The carried bookmark's key is its placement key, at the path it left and the path it landed on. The shared path still carries `path` for a removal of every plain bookmark there, and the drop still reads that `absence`. A move with nothing recorded still raises `path` on the path, which is path-wide for a removal, and a drop does not treat that as its own bookmark. New (r26).

Where one op rejects another. The r25 rows stand, except:

- A title. `title-id` of the signature the caller passes. During adoption that is the signature after the covered move has aimed it. The index is the stamp on the op that was delivered, copied onto each derived op, so a pass that already removed earlier ops does not renumber it. A later clear of that bookmark still wins. Fixed (r26). The path key is not read for another title.
- A drop. `title-id`, then the placement key, then `bookmarkOpKeys` with `title`, `placement`, `drop`, and `path` skipped. The placement key carries absence for this bookmark, and `path` for a rename that carried it. A drop of a different bookmark shares the path, query, or url only as effect `drop` or `path`, which this check skips. Absence left on that shared key is a removal of every plain bookmark there, and it still rejects the drop. Fixed (r26).

Floors a contained op raises. The r25 rows stand, except:

- A move. `rename-chain`, the path the bookmarks landed on, and the placement key of each bookmark carried, at the path it left and the path it landed on. The path key is what an older removal of that path loses to. The placement key is what an older drop of that bookmark loses to. An intermediate path is not floored on the path key. Fixed (r26).

Regressions that failed on the store r25 left. Each one adopts twice, so an earlier pass has already filtered the batch:

- A covered rename of B onto X does not reject an older drop of A, the file that was already there. A stayed.
- That rename still rejects an older drop of B. Putting B back on Y used to let the drop remove it.
- A title changed from "First" to "Second" before X moves to Z keeps the index it was delivered with after an earlier adoption removed two unrelated adds. The second adoption has Z titled "First". "Second" was numbered by what remained, and "First" stayed.

`heard()` was left as r21 fixed it.

## Reconciliation r27

A path-wide rename remembers every bookmark it carried. A later rename of only one of them used the same `rename-chain` key, because the key was the earliest move and nothing else. That later step raised `path` on the one key, `moveSuperseded` treated every chain as superseded, and the first rename was dropped while another bookmark it carried was still on the old path.

Rename X to Y for A and B, flush, and adopt only A back at X. The first rename stays and shows A at Y. Rename Y to Z and flush. That step remembers only A. Adopt A at Z and B back at X. B is shown at Y. The same holds when neither file has a creation time and the headings differ, and when a third bookmark came along on the first rename and is back at X too. Both of those move to Y. The first rename stays while any bookmark it carried has no later step. That kept the superseded bookmark on the op, and the next file moved it again (r28).

The chain key is the earliest move and the bookmark: type, creation time and heading. The path is not part of it. A missing creation time does not match a present one.

Keys built from a move, and whether two bookmarks that move carried collapse into one:

- `rename-chain`, effect `path`. Was one key for the earliest move, so every bookmark it carried shared it. Now one key per bookmark. A later step floors only the bookmarks it carried. The move is retired when every one of those keys has a later step. A key that already has a later step stayed on the op, and replay still renamed that bookmark. Corrected in r28.
- `member-path-chain`. Built from that chain key. It had the same collapse, so a drop of one bookmark floored the chain of the others. The floor is now that bookmark's chain. A move that did not carry the dropped bookmark does not match. A move that still carries it is rejected when that bookmark's chain has the floor on the path it leaves: the op would rename it too. Fixed (r27). A bookmark a later step has removed from the op no longer carries the key, so the floor does not reject the others (r28).
- `movedDropKeys`, the placement key of each bookmark a move carried, at the path it left and the path it landed on. Already one key per bookmark. A different creation time does not match, and a missing one does not match a present one. Two with none still differ by type and heading. No change (r26).
- `path`, the path the bookmarks landed on. Path-wide on purpose: an older removal of every plain bookmark there still loses. A remembered move does not consult it for its own supersession. A drop does not read `path` there. No change (r26).
- `member-path`. The path alone, for a move with nothing recorded. That move renames every file on the path, so it should still lose. Not a remembered identity. No change.
- `moveLandedPaths`. The paths a contained move reached, not a bookmark key. It feeds the path floor above. No change.

`heard()` was left as r21 fixed it.

## Reconciliation r28

A path-wide rename that stays open because one bookmark has no later step still remembered the bookmarks that did. Replay renamed those too. `moveSuperseded` asks whether every chain key has a later step, and keeping the op kept every identity in `movedAs`.

Rename X to Y for A and B, then Y to Z for A. Adopt A at Z and B at X: A is shown at Z and B at Y. Adopt a changed file with A at X and B at Y. A used to move back to Y, because the retained X to Y op still named both. A stays at X. The later rename already landed, so A is no longer on the first op. B stays at Y. The same holds when neither file has a creation time and the headings differ, and when a third bookmark came along on the first rename: that one stays at Y, and A stays at X.

The op is still retired only when every bookmark it still remembers has a later step. A bookmark whose later step has landed is dropped from the op while the others remain, including one the list does not hold and one still on the old path. That happens after containment, so a move still floors every bookmark it carried. Replay, the next reconstruction, and the chain keys all use the shorter memory. A member-path floor on a bookmark that memory no longer names does not reject the ones that remain. A drop kept for a rename still open does not stay on account of a bookmark the op no longer names. Emptying the memory is not how the op is retired: an empty rename would rename every file on the path.

What is replayed or derived from `movedAs`, and whether a superseded bookmark is still in it:

- `movedAs`, read by `replayBookmarkOps`. Was every bookmark the move carried, until the whole op was retired. A later step now drops that bookmark. The next replay does not rename it. Fixed (r28).
- The refresh in `noteCoveredBookmarkFloors` (`retainedMoveIdentities`). The prior memory is that shorter list, so a file this reconstruction placed at the new path is not added back. Fixed (r28).
- `rememberMoveLineage`, which builds `rename-chain` and then `member-path-chain`. The keys of bookmarks dropped from the memory are dropped with them. A floor on a retired bookmark's chain does not reject the op. The op is superseded when every key it still has has a later step. No change to the key (r27). The memory now follows it (r28).
- `raiseBookmarkFloor` via `movedDropKeys`. A contained move still floors every bookmark it carried, at the path it left and the path it landed on. The retirement runs after that floor is raised. No change (r26).
- `retainCoveredRemovals`. A covered drop stays while a rename that still replays remembers a bookmark it took. A bookmark just dropped from that memory no longer keeps the drop. The bookmarks still on the op do. Fixed (r28).
- `path`, `member-path`, `moveLandedPaths`. Not a remembered identity. No change.

`heard()` was left as r21 fixed it.

## Reconciliation r29

A shared rename that had already landed stayed open, because containment followed another bookmark's later rename. `followTreePath` applied every later contained move to every identity. Rename X to Y for A and B, then Y to Z for A. Adopt A at Z and B at Y. Both bookmarks are where their own moves left them, so both renames are done. Adopt a changed file with A at Z and B at X. B stays at X. It used to move back to Y: the first rename was not contained, r28 dropped A from it, and the retained op still named B. The same holds when neither file has a creation time and the headings differ, and when a third bookmark came along on the first rename. That one stays at X too.

A later move is followed only when it carried that bookmark. Nothing recorded still renames every file on the path, which is how an unremembered move applies. The op is still retired only when every bookmark it remembers has reached its own destination or was taken by a removal.

Every walk of a later move, and whether it follows per bookmark:

- `followTreePath` (`renameCarriedTree`). Containment and consumption of a rename, through `identitiesAccountedAtDestination`. Was every later move whose path matched. Now only a move whose memory names that bookmark. Fixed (r29).
- `carriedDestination`. A title's aim (`titleAimed`) and a title that is still open (`retargetTitleAfterMoves`). Was every later move of the path. Now only a move that carried that bookmark, so the title floor and the retarget use the same rule. Fixed (r29).
- `absorbIntroduced`, with `followIntroduced` and `introducedBy`. An add or an insert followed to the path the snapshot holds, and the entries a place strips before it is judged. Was every later move of the path, including a file nested in an introduced group. Now only a bookmark that move carried. A plain add matches on type as well as creation time. Fixed (r29).
- `rewindMoves`. A place undone back to the path it named. A move with nothing recorded is still path-wide, and it still stops when the same bookmark is on both paths. A move that remembers who it carried rewinds only those bookmarks. Fixed (r29).
- `replayContainedOps`. The same place played forward again. A remembered move renames only the bookmarks it carried, and still spares one the snapshot has kept on the old path. A move with nothing recorded stays path-wide. Fixed (r29).
- `rememberMoveLineage`. Where a contained move's bookmarks ended. The walk is `carryLineage`, which already names one bookmark, and it follows only later steps of that lineage. No change.
- `pathAtDrop`. Follows a lineage already built for one bookmark. No change.
- `carryLineage`, `lineageBack`, `chainStep`. The continuity check. A gap stops it. Retirement (`retireSupersededMoveIdentities`), `unresolvedCarry`, and the chain keys use this, so a later step still floors only the bookmark it carried. No change (r27, r28).
- `replayBookmarkOps`. Applies one move, not a later walk. A remembered move renames the identities still on the op. No change (r28).
- `formerDescendantFloors` and `carriedMemberPathFloors`. `lineageBack`, one bookmark. No change (r24, r27).
- `movedDropKeys`. The placement key of each bookmark a move carried, at the path it left and the path it landed on. Not a later walk. No change (r26).
- `moveSuperseded`. One chain key per bookmark. A move with nothing recorded still uses the path. No change (r27).

The three new regressions failed on the store r28 left. Each one adopts A at Z and the others at Y, which already matched, then adopts the others back at X. The screen showed them at Y:

- A and B differ by creation time. B moved back to Y.
- Neither file has a creation time. The headings differ. B moved back to Y.
- A, B and C share the first rename. B and C both moved back to Y.

`heard()` was left as r21 fixed it.

## Reconciliation r30

A finished round trip stayed open. Presence at the path a rename left was judged before that bookmark's own later moves. Rename X to Y for A and B, then Y to X for A. Adopt A at X and B at Y. Both are where their own moves left them. Adopt A at X and B at X. B stays at X. It used to move back to Y: A was on the path the first rename left, so the whole rename was rejected, the later rename dropped A, and the retained op still named B. The same holds when neither file has a creation time, when B is the one that returns, and when a third bookmark stayed at Y. A chain X to Y to Z to X is the same rejection. An unfinished return still moves the bookmark that has not arrived: A at Y and B at X shows A at X and B at Y.

A split has the same shape once the bookmarks meet again. A goes X to Y to Z to Y and rejoins B. Both at Y, then B back at X: B stays. A and B also diverge, A to Z and B to W, and A then moves to W. Both at W retires the shared rename. B back at X stays there. The intermediate step had already been contained and taken out of the batch while the other bookmark was still open. The chain walk only looked at the list in front of it, which no longer held A, so the later step did not count as A's chain and the shared rename kept both. A move that remembers the bookmark, and leaves the path the chain is on, is still that chain when the list does not hold the bookmark. A move with nothing recorded does not jump the gap, and neither does one that remembers a different bookmark. A gap the list does show still stops the walk.

A drop of B, then A's return to X, retires the rename once A is adopted at X: A has arrived and the drop took B. Putting B back at X leaves it there. A title on A, set before the shared rename or after it and before the return, stays on A. B put back at X is not titled. The title and the drop together do the same.

Where a bookmark on the old path is judged, and whether the follow comes first:

- `identitiesAccountedAtDestination` (`waitingOnOriginalPath`). Containment of a rename. Was: any remembered bookmark on the path the move left rejected the whole rename, before the follow. Now each bookmark is followed through the later moves that carried it, and presence on the old path rejects it only when that is not where it ended. Fixed (r30).
- `movesConsumedByCoveredRemoval`. The same early rejection, so a drop could not retire the rename while the returned bookmark sat on the old path. The follow is the one containment uses. Fixed (r30).
- `carryLineage` and `lineageBack`. Retirement, the chain keys, `unresolvedCarry`, and the drop's lineage. A gap the list shows still stops the walk. A list that never held the bookmark is not that gap: a remembered move that meets the path stays in the chain. An unrecorded move does not. Fixed (r30). The keys are unchanged (r27).
- `followTreePath`. Still only a move whose memory names that bookmark. No change (r29). The rejection now runs after it.
- `carriedDestination`, `absorbIntroduced`, `rewindMoves`, `replayContainedOps`. No change (r29). A place still spares a bookmark the snapshot kept on the old path of the move being replayed. A round trip's first step is that path for the bookmark that came back, and the return step is what puts it there.
- `replayBookmarkOps`, `movedDropKeys`, `moveSuperseded`, `formerDescendantFloors`, `carriedMemberPathFloors`. No change (r26, r27, r28). The floors still use the chain `carryLineage` records, which now includes the remembered step the list did not show.

The new regressions, each checked on disk and on screen:

- X to Y, then Y to X for A. A at X and B at Y, then B at X, then A at Y and B at X. With creation times, without, and with a third bookmark. Also with B as the one that returns.
- X to Y to Z to X. The same adopts, and A left on Z with B at X. With and without creation times.
- A leaves to Z and rejoins B at Y. With and without creation times.
- A and B diverge to Z and W, then A joins B at W. B back at X stays. A on Z and B on X stay.
- The return has not landed: A at Y and B at X shows A at X and B at Y.
- Drop B, return A, adopt A at X, put B back at X. With and without creation times.
- Title A before the rename, and title A at Y before the return. B stays untitled. Without creation times for the title set first.
- Title A, drop B, return A. B put back at X stays untitled.

`heard()` was left as r21 fixed it.

## Reconciliation r31

An unrelated bookmark could stop a finished return from joining the rename it undid. A and B start at X. A has no creation time, B has creation time 2. Rename X to Y for both, then Y to X for A. Adopt only a plain file at Q, also with no creation time. Adopt A and B at X, with that file still at Q. A stays at X and B moves to Y. Both used to move to Y. The file at Q matched A on type, heading and a missing creation time, and the path was not compared, so the walk treated Q as A still being on the list. The return was contained, but its floor used the return itself as the chain root. The shared rename still carried A and replayed it. The same happens when A and the file at Q share a creation time. A longer chain back to X, and a split that rejoins at Y, do the same: after the unrelated file, putting the walker back on a path the shared rename left does not move the walker. The other bookmark still moves.

The list holds the bookmark only when the match sits on a path the recorded chain named. That set is the walk path, the path stored on the bookmark, each end of a move that remembers it, and an end a step shows once the other end is already included. An empty path does not count. A file at any other path is not a gap, so a remembered move that meets the walk can still bridge it. A gap the list shows on a chain path still stops the walk, including an insert of another bookmark on a path the chain left.

A move the replay base did not show is remembered as renaming every file on its path. Adopting only the unrelated file, then merging the next hop onto the walker, used to do that, and the hop then renamed the other bookmark too. When the snapshot holds the bookmark the previous step carried to the old path, and does not still hold it there, that move now carries the same bookmark. With nobody to inherit, it stays unrecorded.

On `d7b0e004`, before this change:

- The round trip, with no creation time and with a shared one, failed when the unrelated file was adopted after the return and both bookmarks were then put at X. The screen moved both to Y.
- The longer chain failed the same way. So did the rejoin, on the adopt that puts the walker back at X after the other bookmark has moved to Y.
- Adopting the unrelated file after the walker was alone failed for the chain and the rejoin. The chain's next hops renamed both bookmarks. The rejoin's later adopt moved the walker to Y. The round trip's single return still left the other bookmark's adopt correct at that step, and when the file was adopted before the return. Inserting the file before each hop of the longer chain already left the final adopt correct.
- A landed adopt, a return that had not been retired, and the unrelated file kept in every list of the existing regressions already held.

Where a bookmark is compared, and whether the path counts:

- `listHoldsBookmark`. Was type, heading and creation time anywhere in the step's lists. A missing creation time matched another missing one, and the path was ignored. Now the match also has to sit on a path `bookmarkChainPaths` recorded. Fixed (r31).
- `bookmarkChainPaths`. The paths a chain walk will treat as this bookmark. A move contributes its ends only when its memory names the bookmark. Showing the bookmark is `matchingAt`, which includes the path. New (r31).
- `inheritedMoveIdentities`. A move with nothing recorded yet. The snapshot bookmark has to be at the move's new path, and an earlier move has to have carried that identity to the old path, and the snapshot must not still hold it there. A file at another path cannot inherit. New (r31).
- `lineageBack` and `carryLineage`. They ask `listHoldsBookmark` before bridging. The bridge is unchanged: the move has to remember the bookmark and meet the walk path. A move with nothing recorded still does not jump a gap. Fixed (r31) by the presence check.
- `sameCreatedBookmark`. Still type, heading and creation time, without the path, because a chain changes the path. No change (r24).
- `rememberedBridge`. The memory check is `sameCreatedBookmark`, and the endpoint has to be the walk path. No change (r30).
- `retainCoveredRemovals`. The member has to be in that move's memory, and the recorded lineage has to include the op. Not a list-presence check. No change.
- `chainPaths`. The same identity and a shared lineage op, then the paths that lineage named. No change.
- `recordedLineage`. The same identity, and the lineage has to contain the move. No change.
- `returnedOnRecord` and `removalTargetReturned`. The same identity, then `bookmarkOnPaths` on the chain's paths. No change.
- `removalEvidenceTakes`. The lineage has to contain the move, the identity has to match, and the bookmark must not be back on those paths. No change.
- `identitiesCoveredByDrop`. Dedupes one identity on one lineage. Not list presence. No change.
- `moveCarriesItem`. The memory check ignores the path on purpose. Callers compare the path first. Nothing recorded still renames every file on the path. No change (r29).
- `rewindMoves`. The identity check is followed by the path. No change (r29).
- `replayContainedOps`. The path is checked first, then the identity. No change (r29).
- `sameMovedMember`, `sameMovedIdentity`, `matchingAt`. Type, path, heading and creation time. Not this hole. No change.
- `sameBookmark`. A group by creation time, anything else by path, heading, search or address. Not this hole. No change.
- `sameTitleIdentity`. Every field but the title, path included. Not this hole. No change.
- `heard()` is not in `store.ts`. It was left as r21 fixed it.

The new regressions, each checked on disk and on screen, with no creation time and with the unrelated file sharing A's creation time:

- Round trip, longer chain, and split/rejoin. The unrelated file is adopted alone after the rename, after the walker is alone, before each later hop, and after the walk. Then the other bookmark is put back at the shared origin while the walker is home. The walker stays. The other bookmark moves.
- The same moments, then a landed adopt. It stays. A return that has not been retired still replays. On the round trip, once the return hop itself was adopted from the unrelated file, that return has landed: putting the walker back on Y leaves it there, and the other bookmark still moves.
- The unrelated file kept in every list of those three regressions. Each adopt of the existing sequence stays.

## Reconciliation r32

An unrelated bookmark's own rename could still break a finished return. A and B start at X. C starts at Q. A has no creation time, or A and C share one. B was created at 2. Rename X to Y, and rename Q on its own. Adopt A alone at X, return A from Y to X, then adopt C alone so C's rename stays open. Adopt A and B at X and C where that rename left it. A stays at X, B moves to Y, and C stays. A used to move to Y as well. C's rename matched A on type, heading and creation time, and both of its paths were added to the set the walk treats as A's. The list then looked like it held A, the return never joined the shared rename, and that rename replayed A.

The same happens when C's rename is a round trip that has not landed, and when C's rename ends on a path A's chain already uses. Sharing that path does not pull C's other path into A's chain. A is already home, so the file still on the path the return left is C, and the return does not replay onto C.

A chain is the recorded moves reachable from the walk, for one carried bookmark. The root is the walk path and the path stored on the bookmark. A remembered move joins when one of its ends is already on that chain. A later move that arrives from outside, while an earlier move of this bookmark already arrives from a chain path, does not join: that is a different bookmark that reached the same path. A move that shares no end with the chain stays out, whether or not the creation time matches. The walk, the hold check, the bridge, containment, consumption, the floors and retirement all use that chain.

On `0a61886c`, before this change, each new regression failed. The pending rename and the round trip moved A to Y. The rename that shares Y moved C to X as well.

Where a bookmark is compared, and whether the chain is required:

- `bookmarkChain`. Replaces `bookmarkChainPaths`. The paths and the move ops reachable from the root. A remembered move contributes its ends only when the chain can reach it. A later outside arrival onto a path this bookmark already reached does not. Fixed (r32).
- `moveRemembers` and `foreignArrival`. How that chain decides. `sameCreatedBookmark` names the bookmark a move recorded. Connection decides whether the move is this chain. Not a path-blind shortcut.
- `listHoldsBookmark`. The match still has to sit on a path of that chain. A disconnected rename's paths are not in the set, so a file there is not a gap. Fixed (r32) by the chain.
- `lineageBack` and `carryLineage`. A list-shown carry is kept only when the chain took that move (`acceptsCarry`). A remembered move the chain did not take is skipped, and it is not treated as the list holding this bookmark. Fixed (r32).
- `rememberedBridge`. Was any remembered move that matches on type, heading and creation time and meets the walk path. Now the move has to be one the chain reached. Fixed (r32).
- `waitingOnOriginalPath`. Containment of a rename. Was any same identity still on the path the move left. Now a bookmark already at the path its own later moves leave it on is not waiting: the file left behind is a different bookmark. Fixed (r32). `identitiesAccountedAtDestination` and `movesConsumedByCoveredRemoval` use that check.
- `formerDescendantFloors`, `carriedMemberPathFloors`, `rememberMoveLineage`, `retireSupersededMoveIdentities`. Floors and retirement. They walk `lineageBack` and `carryLineage`. Fixed (r32) by those walks.
- `inheritedMoveIdentities`. An unrecorded move. The earlier move's new path has to be this move's old path, and the snapshot must not still hold the bookmark there. A rename that never met this path cannot inherit. Safe (r31).
- `retainCoveredRemovals`. The member's lineage has to include the op, and that op's memory has to name the member. The lineage is the chain. Safe.
- `chainPaths`. The same identity and a shared lineage op, then the paths that lineage named. The lineage is the chain. Safe.
- `recordedLineage`, `returnedOnRecord`, `removalTargetReturned`, `removalEvidenceTakes`. The lineage has to contain the move, then the identity. Come back is `bookmarkOnPaths` on that lineage's paths. Safe.
- `identitiesCoveredByDrop`. Dedupes one identity on one lineage. The lineage is `carryLineage`. Safe.
- `moveCarriesItem`. Callers compare the path first. A move whose endpoint is not the bookmark's current path does not carry it, so a disconnected rename does not. Nothing recorded still renames every file on the path. Safe (r29). `followTreePath`, `carriedDestination`, `absorbIntroduced` and `renameCarriedTree` go through it.
- `rewindMoves`. The identity check is followed by the path: only a bookmark sitting on the move's new path is rewound. Safe (r29).
- `replayContainedOps`. The path is checked first, then the identity. A bookmark the snapshot already has on the old path is spared. Safe (r29).
- `sameCreatedBookmark`. Still type, heading and creation time, without the path, because a chain changes the path. It no longer collects paths by itself. No change (r24).
- `sameMovedMember`, `sameMovedIdentity`, `matchingAt`. Type, path, heading and creation time. Not this hole. No change.
- `sameBookmark`. A group by creation time, anything else by path, heading, search or address. Not this hole. No change.
- `sameTitleIdentity`. Every field but the title, path included. Not this hole. No change.
- `heard()` is not in `store.ts`. It was left as r21 fixed it.

The new regressions, each checked on disk and on screen, with no creation time and with A and C sharing a creation time:

- C's pending rename, Q to R. Adopt C at Q. Then A and B at X and C at R. A stays, B moves to Y, C stays at R.
- C's round trip, Q to R to Q, adopted at R so the return stays open. Then A and B at X and C at Q. A stays, B moves, C stays at Q.
- C's rename Q to Y, which shares Y with A's chain. Adopt C at Q. Then A and B at X and C at Y. A stays, B moves to Y, C stays at Y.

## Reconciliation r33

The r32 review confirmed r31. It found one regression from r32. An existing bookmark at the destination could discard a pending rename. A starts at X titled Alpha. C starts at Y titled Charlie. The titles differ. The creation times match, or both are missing. Rename X to Y and flush, so both sit at Y. Adopt a stale snapshot that still has A at X and C at Y. A should replay to Y. `waitingOnOriginalPath` treated C's presence at Y as A arriving. `sameMovedMember` ignores the title, containment succeeded, the rename retired, and A stayed at X. `createdByMove` had recorded A on its own, because the full item includes the title, and C was already at Y before the move.

The destination exception now asks for evidence that the bookmark at the destination belongs to the recorded chain. `titleAfterChain` is the title the move stored, walked through later contained titles. A title applies only when it names this chain's current title, the path is the current path or the origin, and the creation time matches, including both missing. A different bookmark that only shares that time is not retitled. `chainArrivedAt` then accepts a candidate at the destination whose shown title equals that. When none does, it still accepts the bookmark if this creation time, type and heading are unique in the whole snapshot. A sole bookmark the snapshot retitled still counts, which is the r25 case. A second bookmark that shares the creation time, or shares having none, and carries a different title, is not this arrival. A round trip whose followed path is the path the move left is still the destination, and that check runs before the title check, so the r32 shared-path returns stay.

The seeded oracle then found three more collisions of the same class. Each one is a store fix.

A later move of a different title could retire a drop that shares the creation time, or shares having none. A and C start at X. Move both to Y, drop A, move C off Y and back, flush, and adopt both still at Y. A should be gone and C should stay. C's return raised `path` on `placementKeys`, and that key forces the title to null, so A's drop shared it. `path` beats `absence`. The floor a move raises for a drop is now `dropPathKey`. The title stays on the key. A blank title is omitted and a title is trimmed. The prefix is `drop-path:`. It is raised at the path the bookmark had, the path it left, and the path it landed on. A different title does not share it. Two untitled bookmarks of the same creation time still share it, which is how an older drop of the same file still loses. Placement keys stay title-stripped, and a place's placement effect still rejects an older drop through them. Title-identity keys stay title-stripped, so a retitle still supersedes.

A later drop could retire an earlier drop the same way. Drop A, drop C, and flush. The file is empty and matches the screen, so the identical adopt keeps the batches and raises floors. Adopt both back. Both drops should replay. Each drop had raised `absence` on the shared title-stripped placement key. The later drop's order won, so A's drop was discarded. C's drop then missed: its ref was captured when C was the only bookmark of that kind, and the planted list has two. Absence for a drop is now raised on `dropPathKey`, with the title kept. The drop check reads that key. A shared path, query or url still gets the effect `drop`, so another drop of a different bookmark is not rejected with an older add or a path-wide removal. Absence on that shared key is a real removal, and it still rejects a drop.

A drop could look finished because the snapshot did not yet have the bookmark at the path the drop names. Move X to Y, flush, adopt both back at X, drop A, and flush. Disk stays the adopted file. The screen should be only C at Y. The drop named A at Y. The snapshot had A at X, so presence at Y was false and the drop was contained. The pending move then replayed and put A at Y. `dropArrivesByEarlierEdit` walks the snapshot items that match this creation time and follows earlier moves and titles in the same replay. A move is taken only when it carries this item, and when the move remembers a title, that title has to be the one being tracked. A title applies only when it names the tracked title at the tracked path. The drop stays open when that walk ends at the path and title the drop names, and the path or the title changed along the way. `effectsContained` passes the earlier ops into that check.

`bookmarkChain` was left as r32 fixed it. `heard()` was left as r21 fixed it.

Where a bookmark is compared:

- `chainArrivedAt` and `titleAfterChain`. The destination belongs to this chain when a candidate shows the title the chain recorded, or when this creation time, type and heading are unique in the snapshot. A second bookmark with a different title is not arrival. New (r33).
- `waitingOnOriginalPath` and `accountedAtResolvedDestination`. They call `chainArrivedAt` instead of a title-blind match at the followed path. A round trip back to the path the move left is still not waiting. Fixed (r33).
- `dropPathKey` and `movedDropKeys`. The title stays on the path floor a move raises against a drop. New key (r33). The places it is raised are unchanged: the path the bookmark had, the path it left, and the path it landed on.
- `raiseBookmarkFloor` for a drop. Absence is raised on `dropPathKey`. The shared path, query or url is raised as `drop`, not as absence. Fixed (r33).
- `bookmarkOpSuperseded` for a drop. It reads `dropPathKey` as well as the title-identity keys and the placement keys. A sibling drop no longer loses on the title-stripped placement key. Fixed (r33).
- `dropEffectContained` and `dropArrivesByEarlierEdit`. A drop is not contained while an earlier edit in this replay still brings that titled bookmark to the path it names. New (r33).
- `placementKeys` and `titleIdentityKeys`. Still title-stripped. A title change does not make a new key, and a place still rejects an older drop. No change.
- `sameMovedMember`, `sameCreatedBookmark`, `treeItemMatches`. Still ignore the title. The destination check and the drop floors name the title around them. No change.
- `heard()` is not in `store.ts`. It was left as r21 fixed it.

The named regressions, each with no creation time and with a shared creation time, checked on disk and on screen:

- An existing bookmark at the destination does not discard a pending rename. A at X titled Alpha, C at Y titled Charlie, rename X to Y, flush, adopt A at X and C at Y. Disk stays that file. The screen is both at Y.
- A later move of another bookmark does not retire a drop. Oracle seed 3. Both start at X, move to Y, drop Alpha, move Charlie off Y and back, flush, adopt both at Y. Disk stays both at Y. The screen is only Charlie at Y.
- A drop still removes a bookmark a pending rename brings to that path. Oracle seed 89. Move X to Y, flush, adopt both at X, drop Alpha, flush. Disk stays both at X. The screen is only Charlie at Y.
- A later drop does not retire an earlier drop. Oracle seed 97. Drop Alpha, drop Charlie, flush, adopt both back. Disk stays both. The screen is empty.

The r32 shared-path returns still hold: C's pending rename, C's round trip, and C's rename onto a path A's chain already uses.

### Reference model

`seeded bookmark chains stay on their own ops` in `obsidianStore.test.ts`. The generator is a hand-rolled mulberry32 (`oracleMulberry32`). No new package. Seeds 1 through 200. On a failure it prints the seed and stops after five. Each seed uses two to four bookmarks. Every creation time is missing, or every one is 1. The titles differ. The first two start on the same path. A seed is four to eight steps, chosen from a rename, a round trip, a drop, a title edit, a flush, a stale checkpoint, or a changed snapshot that relocates a bookmark, omits one, or retitles one outside Grove.

Each bookmark is one id. A rename carries the ids that were on its path when it was made, and a later replay moves those ids only. A title Grove set is part of that chain. A drop Grove made removes that id when the ref still hits.

A title or a drop names the list it was made against. The model stores that list's canon and whether the entry was the only one of its kind. Kind is the creation time and the path. The edit lands on a file, or on a later replay, when that entry is the only one of its kind on both the capture list and the current list, or the current list canon equals the captured canon. Applying it whenever the id was still present was a model mistake (seeds 35, 76, 91). A second bookmark that shares the creation time, or shares having none, changes the ref, and the edit does not guess.

A title whose bookmark a contained rename has carried is aimed at the path the snapshot holds, when that entry is the only one of its kind there (`oracleRetarget`). The follow stops at a later move the snapshot has not contained. Leaving the title on the path the edit named was a model mistake (seed 178): the store already aims that title, and a finished chain then kept the new title. The model was corrected. The store was not.

Adopting a snapshot replays the ops the snapshot does not already satisfy. An id is satisfied when the snapshot has it where this op and its own later ops leave it. A round trip back to the path it left counts as arrived. Another id on that path does not, even when the creation time matches or both are missing. Once every id a rename still carries has arrived, or a drop Grove made took it, the rename is done. An id the snapshot omits, with no such drop, does not retire the rename and is not put back.

The bytes on disk are a different step. Edits sit in the write lane until a flush. A flush writes that lane onto the file that is already on disk. Planting a snapshot replaces that file first, then the flush writes the lane onto the planted bytes. A move renames every file the file currently has on that path. That is how an unflushed bookmark save has always been written. A title or a drop lands only when the ref hits. When the written file is already the list on screen, the batches stay and are not retired. Retiring them whenever the file contained them, and expecting every flush to leave the screen's list on disk, was a model mistake (seeds 9, 10, 21 and 28 for the written file; seeds 10, 28, 36 and 70 for identical-snapshot retirement). A flush leaves the file the lane produced. The screen is that file only when the two already matched, or after the ops the file does not contain are replayed.

Creation time does not separate these bookmarks. The id does.

Seeds 1 through 200 passed. `obsidianStore.test.ts` is 216 tests and finished in 1.12s, which includes those seeds. The r16 through r32 regressions in that file passed with them.

## Reconciliation r34

The r33 review confirmed the r32 finding and the three oracle discoveries, and it agreed with the r33 reference-model corrections. It found two regressions.

An omitted bookmark could still lose its pending rename. A starts at X titled Alpha. C starts at Y titled Charlie. The titles differ. The creation times match, or both are missing. Rename X to Y and flush, so both sit at Y. Adopt a snapshot that has only C at Y. A is omitted and no drop took A. `chainArrivedAt` accepted C because he was the only file of that creation time left, even though C was already at Y before the rename. The rename retired. Adopting the original file then left A at X. The r25 rule still holds: the sole bookmark of that creation time, including one the snapshot retitled, is the arrival. A bookmark the move already knew is not that sole file. `knownStrangers` records those bookmarks beside `movedAs`, destination residents and any same-creation-time title the move did not carry. `chainArrivedAt` ignores them. Empty strangers leave the r33 check as it was.

A bookmark the same rename carried is not that sole file either. A and C both start at X. Rename X to Y, flush, and adopt only C at Y. C's title is not A's arrival, so the rename stays. Adopting both back at X moves both to Y. `notThisBookmark` adds the other carried titles, followed through later titles the snapshot contains, and leaves this chain's own title out so the r25 retitle still counts.

Replay could still move an unrelated bookmark that shared the path the rename left. A at X titled Alpha, C at Y titled Charlie. Rename X to Z and flush. Adopt both at X. The rename stays pending, and replay moved both to Z. `sameMovedMember` ignores the title. Replay now moves a bookmark only when it is the one the move recorded. The recorded title matches. So does the other title of an edit of that bookmark, pending or already landed, in either direction and through more than one step. So does the one file of this creation time the move did not already know, when the move has exactly one recorded title that is not on the path. Two of either stay: the titles do not say which is which. A title the move knew on a different bookmark stays, including when that bookmark now shares the path.

A landed title used to be written back onto the remembered identity. The title op then left the replay list, and a stale file that still had the old name no longer matched. The recorded title stays. `titleLinks` remembers the pair, including each step of a chain, and replay accepts either name. Replacing the recorded title was rejected.

A later move of one title could carry a different title that shares the creation time, or shares having none. `moveCarriesItem` stays title-blind. A title op named "First" still follows a move that recorded "Second", which is how a retargeted title keeps its batch index. `carriesRecordedTitle` is the narrower check. `followTreePath`, `titleAfterChain`, and `chainPathsAfter` use it, so a later move of Charlie does not aim Alpha. `carriedDestination` stays on `moveCarriesItem`.

The chain key had the same collapse. It was the earliest move, the type, the creation time, and the heading, and not the title. A and C share a creation time, or both have none, and neither has a heading. Rename X to Y for both, then move C back to X. Adopting both at X has to show A at Y and C at X. C's return raised `path` on the one key, `moveSuperseded` treated A's chain as superseded, and A stayed at X. The key now includes the title the earliest move recorded for that bookmark. A later retitle maps back to that title, through a pending edit or a remembered pair, so the later step still floors this bookmark and not the other. `carriedIdentityKey` does not gain the title. `retainedMoveIdentities` pairs a retitle by that key. Putting the title there dropped the retitled bookmark: the created item was a new class with no prior.

An id the oracle had already placed at the end of a later move was still replayed by the earlier rename once the chain key told the two bookmarks apart. The store does not do that. r28 drops a bookmark from the earlier op once that bookmark's later step has landed, and the sibling stays. The model kept every id and moved each one that sat on the path the earlier rename left, so the landed return was undone. The model now drops those ids when the later move has landed for every id it carried. An id that has only arrived at this rename stays on it while a sibling is open. Dropping that id was the other mistake: a survivor that comes back still walks this chain, and a covered drop still sees it. A title the snapshot already shows retires every earlier title of that same id. The write lane can land the later title before the model looks at the file. Keeping the earlier title put the old name back on a later snapshot. A later title that has not landed stays.

`dropTargetPresent` does not rewind moves. A bookmark a pending rename has not put at the drop's path is `dropArrivesByEarlierEdit`, not presence. Rewinding the move made the bookmark look absent, the drop retired, and the rename then left it in place. Presence is the path and the title, or an earlier title edit walked back to the title the drop named. `removalTakes` and `removalEvidenceTakes` require that title. A title-blind removal took every same-creation-time sibling and consumed the whole rename.

The changed-snapshot branch of the seeded oracle had been dead. The roll was `pick(7)`, and roll 6 is the stale checkpoint, so the else never ran. Rolls are `pick(8)`. The changed file relocates a bookmark, omits one and then adopts a checkpoint that still has that bookmark on the path a pending rename left, retitles one outside Grove, or parks an unrelated bookmark and the rename's own bookmarks on the path that rename left. Seeds are 1 through 400. `obsidianStore.test.ts` is 228 tests and finished in 1.51s, which includes those seeds.

`heard()` was left as r21 fixed it. The r16 through r33 regressions in that file passed with these.

Where a bookmark is compared:

- `knownStrangers`, `strangersIn`, `isRecordedStranger`, `chainArrivedAt`. A bookmark the move already knew is not the sole file of this creation time. The r25 retitle still counts when that file is the only one the move did not know. New (r34).
- `notThisBookmark`. Another bookmark this move carried, or a later move carried, under a different title is not this arrival. This chain's own title is left out. New (r34).
- `replayClaimsBookmark`, `titlesLinkBookmark`, `uniqueRetitle`. Replay moves the recorded bookmark: by the recorded title, by a title edit of that bookmark, by the one unmatched retitle, or by the sole unknown file. A different title stays. New (r34).
- `titleLinks`, `rememberTitleLinks`. A landed title is remembered and the recorded title is not replaced. New (r34).
- `carriesRecordedTitle`. The follow of a later move for containment and for the paths a title belongs to. `moveCarriesItem` stays title-blind. New (r34).
- `renameChainKey`. The title the earliest move recorded, so one later step does not floor the other bookmark. `carriedIdentityKey` is unchanged. Fixed (r34).
- `dropTargetPresent`. Title edits explain a name. Moves do not. Fixed (r34).
- `removalTakes`, `removalEvidenceTakes`. The title at the drop has to match. Fixed (r34).
- `heard()` is not in `store.ts`. It was left as r21 fixed it.

The named regressions, each with no creation time and with a shared creation time, checked on disk and on screen:

- An omitted bookmark does not lose its pending rename. A at X titled Alpha, C already at Y titled Charlie, rename X to Y, flush, adopt only C at Y, then the original file. Disk stays each file. The screen ends with both at Y.
- A replay does not move an unrelated bookmark that shares the original path. Rename X to Z, flush, adopt both at X. The screen is A at Z and C at X.
- A later return of one bookmark does not retire the earlier rename of the other title. Both start at X, rename X to Y, move C back to X, adopt both at X. The screen is A at Y and C at X.
- An omitted bookmark the rename carried does not lose that rename. Both start at X, rename X to Y, adopt only C at Y, then both at X. The screen ends with both at Y.
- A landed title chain still moves the bookmark that shows the old title. Alpha, then Mid, then Beta, then X to Z. Adopt Beta at X, which replays Beta to Z. Adopt Alpha and C both at X. The screen is Alpha at Z and C at X.
- An external retitle of the one unmatched file still moves. Both start at X, rename X to Z, adopt C and Beta at X. The screen is Beta and C at Z.

### Reference model

Seeds 1 through 400. The changed snapshot runs, as the roll above. Two corrections, both in the model. The store already behaved this way.

A move stays whole for an id that has arrived at this rename while another id it carried is still open. Filtering the carried list down to the ids that had not arrived made a survivor that came back skip the chain, and a covered drop lost it. The id stays, and the next snapshot moves it when it is sitting on the path the rename left.

An id whose later rename has landed leaves the earlier carried list. The later rename counts as landed only when every id it carried is at the end of that rename. The earlier rename then does not move the id. Keeping it moved a bookmark whose return had already landed (seed 73, once the chain key distinguished the titles). That disagreed with r28.

A title the snapshot already shows at the path it aims at retires every earlier title of that id (`oracleTitleLanded`). A later title that has not landed stays. The write lane can show the later title on the file the flush just wrote while the earlier title is still in the op list. Keeping the earlier title renamed the bookmark back (seed 35).

## Reconciliation r35

The r34 review confirmed both r33 findings and agreed with the r34 model corrections. It found two more of the same kind. One destination entry could satisfy two carried identities, and one replay check could take a creation time from one bookmark and a title from another. Those were the ninth round of pairing a snapshot entry to the wrong bookmark. The split checks are gone. Arrival, containment, retirement and replay share one match.

`matchIdentitiesOneToOne` pairs the entries at one path with the identities the move recorded. An entry matches an identity only when the creation time is that identity's and the shown title is in that identity's own title list. The preferred title weighs more than an earlier name in the same chain. The heaviest set that uses each identity once and each entry once is kept. A file the move already recorded under a different title is not an entry. After those pairs, the r25 retitle remains, and only then: exactly one identity and exactly one entry of that creation time are still unmatched, and that entry takes that identity. Two identities left over do not share the one entry. Two entries do not guess which title moved. An identity that already shows one of its own titles on another path is not competing for the unmatched entry, and it is not marked arrived. A sibling that only shares the creation time does not settle it.

`notThisBookmark`, `unknownSiblingCount`, `uniqueRetitle`, `titlesLinkBookmark`, `replayClaimsBookmark`, `chainArrivedAt`, `titleAfterChain` and `accountedAtResolvedDestination` are gone. `knownStrangers`, `carriesRecordedTitle`, `followTreePath`, `chainPathsAfter` and `titleLinks` stay.

One externally retitled survivor does not retire an omitted sibling's rename. Alpha and Charlie start at X. The creation times match, or both are missing. Rename X to Y and flush. Adopt a snapshot that has only Beta at Y: Charlie was retitled outside Grove and Alpha was omitted. Both identities used to accept that same Beta, the rename retired, and the following stale file left both at X. Beta now pairs with one identity. The other stays unmatched, so the rename stays. Adopting both back at X moves both to Y.

Replay does not join one bookmark's creation time to another's title. Alpha at X has creation time 1. Charlie at X has creation time 2. An unrelated Charlie at Y has creation time 1. Rename X to Z and flush. Adopt all three at X. The unrelated Charlie used to pass one check on Alpha's creation time and the other on the carried Charlie's title, and moved to Z. The creation time and the title have to belong to the same recorded identity. The same holds when Alpha and the unrelated file both have no creation time and the carried Charlie has one. The unrelated file stays at X.

The seeded oracle mixes creation times in every seed: two share one, one has another, and one is missing. A changed snapshot can retitle one carried bookmark and omit another in the same file, and it can copy a carried title onto an unrelated bookmark whose creation time differs. Seeds 1 through 1000 passed. `obsidianStore.test.ts` was 252 tests and 3.12s at that count, which is past the budget, so the file runs seeds 1 through 440 and finished in 1.88s. Every failure past 440 is a named regression below. The r16 through r34 regressions in that file passed with these.

Four corrections, all in the model. The store already behaved this way.

`screenRef` matches the path, the title and the creation time. A snapshot that copies one title onto a file with another creation time is a different bookmark, and the edit names the file it was made against (seed 228).

`oracleResolved` stops at a later rename the snapshot has not contained. Following that open rename made an id that sat at its destination look finished here (seed 335).

`oracleRetarget` requires that later rename to have landed for every id it carried. One id already at the end does not aim the title while another id keeps the rename open. The title stays where it was named (seed 289).

A title whose bookmark is absent from the snapshot stays. The file is gone, so a drop of it is already contained, and the title has not been shown. A later snapshot that brings the old name back still receives it. Dropping the title with the file put the old name back on that snapshot (seed 660). That one is a model correction only, and it has no separate regression.

The oracle also found store bugs. Each has a named regression, once with a shared creation time and once with that creation time missing.

A pending title of a known stranger covers the old name and the new one. The reconstruction already shows the new name. A stale snapshot still shows the old one. Both are the file the move knew, so neither is the unmatched retitle of the bookmark it carried (seed 536).

A restored file is not a sibling that already shows its own title somewhere else. That sibling is settled and does not take the restored entry. The drop of the restored bookmark still removes it (seed 570).

An external retitle still moves when the other file of that creation time is already home under its own title. The home file is not competing for the unmatched entry (seeds 583 and 644). On 644 the flush writes the path-wide move, so the file on disk still has the retitled bookmark on the path the rename left. The screen continues it.

A pending title is not a stranger of the bookmark it renamed. The reconstruction shows the new name while the recorded title is still the old one. That name is the bookmark, not a sibling the move knew under another title (seed 584).

A sibling move's stranger record does not hide this bookmark. The later move stored this identity because the creation time matched and the title did not. Arrival drops a stranger record that is this identity's own creation time and own title (seed 623).

A stranger record does not hide a title the chain has since learned. The entry stays in the pool when this identity's own chain accepts that title (seed 948).

A sibling sitting on the path a move left is not the dropped bookmark still waiting there. Waiting requires the title as well as the creation time (seed 746).

An external retitle of the one bookmark of its creation time keeps the title Grove set. The recorded title stays, and the pair is remembered, so a stale file that still has the old name still matches. Several new titles at once still replace the recorded set: which title became which is not determined (seed 800).

A sibling on a path the chain recorded is not the dropped bookmark coming back. Coming back requires the title. Treating the sibling as the return kept the rename, and the stale file then moved both (seed 979).

Where a bookmark is compared:

- `matchIdentitiesOneToOne`, `strictTitleWeight`, `maximumWeightAssignment`, `createdClassKey`. One entry for one identity, on that identity's creation time and that identity's own titles. The unique retitle is the one identity and one entry still open in the class. New (r35).
- Arrival, containment and retirement use that match, and a settled identity is not arrived. r35 judged one move at a time (`arrivedIdentities`, `identitiesAccountedAtDestination`). r36 judges every pending move in the pass together (`arrivedAcrossMoves`, `moveAccountedInPass`). `waitingOnOriginalPath` is unchanged.
- `replayBookmarkOps`. Replay uses the same match against the path the rename left. Only the claimed entry changes path. New (r35).
- `expandStrangerTitles`, `strangerTitles`. A pending title of a known stranger covers both names. New (r35).
- `strangersIn`. A pending title of a carried bookmark is that bookmark, not a stranger. Fixed (r35).
- `sameIdentityAt`, `bookmarkOnPaths`. The title has to match. A same-creation-time sibling is not this bookmark. Fixed (r35).
- `retainedMoveIdentities`. One new title for the one bookmark keeps the recorded title and remembers the pair. Fixed (r35).

The named regressions, each checked on disk and on screen except the learned-title case, which checks the screen:

- One retitled survivor does not retire an omitted sibling's rename. Both start at X, rename X to Y, flush, adopt only Beta at Y, then both at X. The screen ends with both at Y.
- A replay does not join one bookmark's creation time to another's title. The unrelated file that shares one of those facts stays on the path the rename left.
- A pending title of a known stranger is not the unmatched retitle.
- A restored file is not a sibling that already shows its own title.
- An external retitle still moves when the other file of that creation time is already home.
- A pending title is not a stranger of the bookmark it renamed.
- A sibling move's stranger record does not hide this bookmark.
- A retitle still moves when its sibling already shows its own title.
- A sibling on the path a move left is not the dropped bookmark still waiting.
- An external retitle keeps the title Grove set on the stale name.
- A stranger record does not hide a title the chain has learned.
- A sibling on the chain path is not the dropped bookmark coming back.

## Reconciliation r36

The r35 review confirmed both r34 findings, confirmed that replay, arrival, containment and retirement share `matchIdentitiesOneToOne`, and agreed with the four r35 model corrections (seeds 228, 289, 335, 660). It found two more.

One survivor could retire two independent renames that converge on the same destination. Alpha at X and Charlie at Y, creation times equal or both missing. Rename X to Z and Y to Z, flush. Adopt a snapshot with only Beta at Z: Charlie was retitled outside Grove and Alpha was omitted. Each move built its own assignment, both accepted Beta as their unique retitle, and both retired. The stale list then left Alpha's rename behind. Containment and retirement now build one assignment for every identity of every pending move in the pass (`arrivedAcrossMoves`, `moveAccountedInPass`). An entry is used once across those moves. `effectsContained` asks that matching on both of its walks, and `movesConsumedByCoveredRemoval` uses the same arrival. Replay stays per move, at the path that move left. Adopting Beta leaves both renames open. Adopting Alpha and Charlie back on their own paths moves both to Z. The disk stays the adopted list.

A remembered title link could hand a title to another creation time. Alpha created at 1 and Alpha created at 2 share X. An unrelated Beta created at 2 sits at Y. Rename X to Z and flush. Adopt Alpha(1) retitled Beta at X, Alpha(2) still at X, and the unrelated Beta still at Y. The first Alpha moves to Z under Beta. Adopt Beta(1) and the unrelated Beta(2) both at X, with Alpha(2) omitted. The Alpha to Beta pair used to be remembered with no creation time and no recorded title, so both Alphas took it and the unrelated Beta moved to Z. Every `TitleLink` now carries the originating identity: creation time, type, subpath, and the title the move recorded (`titleLinkOf`, `titleLinkMatches`). `replayTitleChain`, `arrivalTitleChain` and `chainTitleEdges` use a link only for that identity. The first adopt still moves Beta(origin) by the unique retitle. The second leaves the unrelated Beta at X. The same holds when the first Alpha has no creation time and the other two were created at 2.

The oracle also found two store bugs past seed 440. Each is pinned, and the scan through seed 2000 agrees with the store.

`retireSupersededMoveIdentities` used to shorten an earlier move before the next move recomputed its chain key. The next key then missed the floor the landed step had raised, and that move replayed over the landing (seed 1839). The pass now decides every drop against the memory it just recorded, then applies the drops.

`recordedChainRoot` follows recorded moves of the same creation time and the same title back to the earliest one, and only when `bookmarkChain` already includes that move. The list walk stops when another file of that creation time was already on the path, so a later landing looked like a new chain and its floor missed the rename that still remembered the bookmark (seed 1433). A different bookmark that only arrives on a path the chain already reaches stays out: sharing the destination used to put its pending rename on the finished return's key, the return no longer floored the original rename, and that rename replayed. A different title does not bridge. A retitle still joins through the list walk and `chainTitle`.

The seeded oracle can now rename a second path onto the same destination, copy a title onto a bookmark whose creation time differs, and give an unrelated bookmark the title of another identity's retitle. The default run is seeds 1 through 440. The failures past that are pinned beside it.

The rest of the disagreement was the model. The store already behaved this way.

A title the snapshot already shows has landed at the path contained moves leave that bookmark on, even when the op is still aimed at the old path. Aiming still needs the old name, so a file that already carries the new name used to look unfinished and the next stale file received the title again (seed 76).

`screenRef` names the earlier of two files that share a path, a title and a creation time. `addressed` records that same file for a title and for a drop. Recording the later id applied the edit to a bookmark the ref did not name (seed 574).

One entry does not retire two bookmarks of one creation time, and it does not retire one bookmark that is still recorded under two titles. `oracleAccounted` keeps one row per recorded title. The unique retitle is the one unsettled row and the one open entry (seeds 1008, 1091, 1156, 1594).

A drop settles a move only once no present id still has an open later step on that path. Every id still present and arrived settles the move even when a later rename has not landed (seeds 691 and 784). An id leaves an earlier move only when a later settled move continues that path under the same recorded title (seed 1321).

A title follows a later move only when every id that move carried is still present and has arrived. A move a drop merely consumed is not one of those, and the title stays on the path it named so a stale file there still receives it (seeds 1597 and 1847).

A later move that recorded a different title, while another bookmark of this creation time was already on the path, starts its own chain. `oracleResolved` stops there. Following it retired the earlier rename, and the file the store still replays stayed put (seed 1964). A title change on its own does not split the chain (seeds 256 and 301). Replay of the kept move still accepts a title the snapshot already shows, including one that has left the replay list.

Where a bookmark is compared, beyond r35:

- `arrivedAcrossMoves`, `moveAccountedInPass`, `matchClaimsOneToOne`. One matching per containment and retirement pass. An entry is used once across every pending move.
- `TitleLink`, `titleLinkOf`, `titleLinkMatches`. A remembered title names the creation time and the recorded title it was learned for.
- `recordedChainRoot`. Same creation time and same recorded title bridge a gap the list walk stopped on, only along a move `bookmarkChain` already includes.
- `retireSupersededMoveIdentities`. Every drop is decided against the memory this pass recorded, then applied.

The named regressions, each checked on disk and on screen:

- One survivor does not retire two renames that converge on its path. Both creation times missing, and both created at 1. Adopting only Beta leaves both renames open. Adopting both back on their own paths moves both.
- A remembered title link stays on the identity it was learned for. The other creation time, and a missing creation time against a present one, do not take it.
- Oracle seeds 691, 784, 1008, 1091, 1156, 1321, 1433, 1594, 1597, 1839, 1847 and 1964 stay agreed with the store.

## Reconciliation r37

The r36 review confirmed both r35 findings, confirmed the chain bridge, and agreed with the model corrections. It found one more.

Independent renames that converge on one path could still share a survivor when their recorded titles matched after trimming. Alpha at X and "Alpha " at Y, creation times equal or both missing. Rename both to Z and flush. Adopt a snapshot with only Beta at Z. `clusterArrivalClaims` joined the two claims because the trimmed titles were equal, and it never asked whether the moves were one chain. The single row took Beta as its unique retitle, and both renames retired. The stale list then left both files where they started.

A claim joins another claim's row only when the recorded spelling is the same and the moves show continuity. Continuity means the earlier move's lineage still includes the later move, or the chain walked from the path that earlier move left already includes it (`arrivalClaimsShareChain`). A trim is a different spelling, so it does not join. The same spelling on two moves that do not continue each other stays two rows as well. Two steps of one chain that recorded one spelling still share the entry. Adopting Beta leaves both renames open. Adopting the two files back on their own paths moves each to Z under the spelling it had. The disk stays the adopted list.

The spelling a move or a snapshot recorded is what tells bookmarks apart. `shownTitle` stays the trimmed result a title edit stores. A chain that renamed a recorded spelling still accepts that result, and it does not accept another bookmark whose title only trims to the same word. The same split is used wherever a normalized title was standing in for identity across bookmarks: strangers and the titles a pending edit gives them, the identities a move retains, arrival and replay title lists, the strict weight, who a move carries, removal and drop matching, and the drop's path floor. A blank title is still absent on that floor. Any other spelling stays, so the floor does not retire the trim.

The oracle now builds titles that differ only by that trim, and it does not draw to do it. Even seeds pad one initial title with a leading or trailing space around another id's title. Every third seed can plant an external retitle that is only a trim of another id. A title edit that copies a donor stores the trimmed spelling, which is what the edit writes, and the donor keeps its spaces. Seeds 1 through 440 stay the default run. A scan from 441 through 2000 agreed with the store, so no seed was added to the pinned list. The r16 through r36 regressions still hold, including seeds 691, 784, 1008, 1091, 1156, 1321, 1433, 1594, 1597, 1839, 1847 and 1964.

Where a bookmark is compared, beyond r36:

- `recordedTitle`. The spelling a move or a snapshot stored. A trim of it is a different bookmark. `shownTitle` is only the result a title edit stores.
- `arrivalClaimsShareChain`, `clusterArrivalClaims`. Same spelling and one chain share a row. Anything else stays two rows in the one assignment.
- `strangersIn`, `retainedStrangers`, `strangerTitles`, `expandStrangerTitles`, `isRecordedStranger`, `retainedMoveIdentities`. The recorded spelling tells the known file from the one the move carried.
- `titlesAfterMoves`, `replayTitleChain`, `arrivalTitleChain`, `strictTitleWeight`. The list starts at the recorded spelling and continues with the trimmed result of each title edit.
- `sameIdentityAt`, `bookmarkOnPaths`, `carriesRecordedTitle`, `removalTakes`, `coveredCopy`, `titleAtRemoval`, `removalEvidenceTakes`, `dropArrivesByEarlierEdit`, `dropTargetPresent`, `dropPathKey`. A sibling that only trims to the same word is not this bookmark.

The named regression, checked on disk and on screen:

- A trim of a title does not let one survivor retire two converging renames. Both creation times missing, and both created at 1. Adopting only Beta leaves both renames open. Adopting both back on their own paths moves both, each under its own spelling.
