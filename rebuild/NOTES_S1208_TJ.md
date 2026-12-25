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
