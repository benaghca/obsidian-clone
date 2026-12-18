# S1208 SQ: narrow panes wrap to the pane; Enter in a new note's title always moves to the body

Branch `rebuild/s1208-sq` from local main 3f02350f. Both items were reproduced in the real app and fixed. Each has a regression test in `scripts/test-s1208-sq.mjs`, which is now in `npm test`.

## Real-app setup

- **App:**
  - A debug build of this branch, built through the gate (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-sq cargo build --offline`).
  - `TAURI_CONFIG` pointed its dev URL at `http://localhost:1447`. Port 1427, which I used before, was taken by RY's own Vite, which I left alone.
  - The front end is this worktree's Vite on 1447, with SH's probe plugin added from a scratch config, for reading state.
- **Display:**
  - A private headless sway (`WLR_BACKENDS=headless`, its own `XDG_RUNTIME_DIR` under `/tmp/grove-s1208-sq-run.*`), 1280×800.
  - `wtype` for keys, a virtual pointer (`scripts/real-app-pointer.c`) for moves, presses, drags and hovers, and `grim` for screenshots.
  - Every command ran with `WAYLAND_DISPLAY` set to that socket and `DISPLAY` unset.
  - Sway, the app and Vite were stopped afterwards.
- **Vault:**
  - `/tmp/grove-s1208-sq-vault`, from SB's `sb-day-vault.mjs`.
  - `Notes/Git internals.md` was renamed to `Notes/Git internals v2.md`, as on SN's day.
- Screenshots are in `/tmp/grove-s1208-sq-shots/`.

## 1. A narrow pane wraps wider than it is (SN finding 6)

### Cause

Git internals v2 has a Properties block with a number field (`rating: 3`). An `<input>` keeps its intrinsic width as its min-content, even with `min-width: 0`.
- In WebKitGTK the rating row's minimum is 144px (the name column) plus the field: 324px for the whole content.
- In Chromium it is 358px.

CodeMirror's `.cm-lineWrapping` content may shrink (`flex-shrink: 1`), but it keeps `min-width: auto`. So the widest block's minimum became the minimum for every line of the note:
- the text wrapped at 324px in a 226px column;
- the end of each line was cut off;
- a sideways scrollbar appeared under the pane.

Panes of about 400px and up never reached that minimum, which is why only narrow panes showed it.

### Fix

- **`styles/editor.css`:** `.cm-content.cm-lineWrapping { min-width: 0 }`. Wrapped text always takes the pane's column, whatever block is in the note.
- **`styles/properties.css`:**
  - In a note, a property row may wrap (`.cm-content .property { flex-wrap: wrap }`), with the value at `flex: 1 1 120px`.
  - A value that would get under 120px beside its 144px name goes under it at full width. Otherwise a tag pill broke mid-word ("learni|ng") in the 82px left beside the name.
  - At normal widths the value column is wider than 120px, so every row stays on one line as before.
  - The sidebar's File properties are untouched.
- **`styles/noteView.css`:**
  - In a pane of 220px or less, the side margins are 8px, and a table's strip used to reach 16px into them. That pushed 8px past the pane and scrolled it sideways.
  - Now the strip reaches into the margins only as far as they go.
  - It uses `.view-content .cm-table-widget`, because `blocks.css` loads later and a container query adds no specificity.

### Real app

Real drags of the split divider (virtual pointer), and a real hover and click on the pane's view switch (its tooltip read "Current view: editing / Click to read / Ctrl+Click to open to the right").

| Left pane | Mode | 3f02350f | SQ |
|---|---|---|---|
| 270px | Reading | text measure **324px** in a 226px column; content 340px wide in a 258px pane (sideways scroll); first line ends at 288px | measure 226px = column; content 258px = pane (no sideways scroll); first line ends at 177px |
| 270px | Live Preview | (same block, same cause) | measure 226px; no sideways scroll |
| 220px | Live Preview and Reading | — | measure 192px = column; content 208px = pane |
| 668px | Live Preview | — | column 592px (the pane's room), unchanged |

- **Screenshots:** `sq-real-270-old.png`, `sq-real-270-live.png`, `sq-real-270-reading.png`, `sq-real-220-reading.png` and `sq-real-wide.png`.
- At 220 and 270px the Properties values sit under their names, with the pills whole. In the wide pane beside them, every value stays beside its name.

## 2. A new note's title takes text typed straight after Enter (SO's one-off)

### Reproduced

- **Steps** (fresh launch):
  - Ctrl+O "Week board", Enter (a canvas in the pane).
  - Palette → "Split right".
  - A click in the left pane, then Ctrl+N.
  - Typed as separate `wtype` calls: `> [!note] Call`, Enter, `Bring the plan.`, Enter, Enter, `Next line.`.
- **Result:** the file became `Inbox/Bring the plan.> [!note] Call.md`, and the body was `\nNext line.`, exactly SO's case. It reproduced each time with this setup.
- With one `wtype` call for the whole sequence it did not reproduce, at 40, 80 or 120ms per key.

### Cause

I found it with a probe log of keydowns, focus changes and the title's text, plus temporary logging in `commitTitle` (removed).
- Each `wtype` call adds a virtual keyboard and removes it afterwards.
- WebKitGTK sends the focused title a `blur` when that keyboard goes, with no `focusout`, and the title's blur handler starts the rename.
- 7ms later, Enter's own `commitTitle` found a rename in progress and returned `false`. Enter therefore never moved focus to the body.
- When the rename landed, the pane set the title's text again (the same name, because the path changed), and that moved the focused title's caret to its start.
- The next keys went in front of the name. The next blur renamed the file to all of it.

In real use, any blur of the focused title can set this up just before Enter: the window losing keyboard focus, an input method's window, another keyboard. The rename is still running when Enter arrives.

### Fix (`shell/pane.ts`)

- **Enter (and Down) in the title:**
  - It checks the name at once (`renameError`, the same check the rename makes).
  - If the name can be used, it moves the caret to the start of the body before the next key; the blur does the rename meanwhile.
  - A name that can't be used keeps the caret in the title, with the reason shown, as before.
- **Renames from the title run one after another.** Each uses the text as it was when asked for, and only for the tab it was typed for.
  - They replace the `renaming` flag, which dropped a second request.
  - A rename that finishes while the title is focused leaves the draft alone.
- **The pane leaves the title's text alone when it is already the note's name.** Setting the same text moved a focused title's caret to the start.

### Real app (after the fix)

- **The same steps:** the file is `Inbox/> [!note] Call.md`. On disk it is `Bring the plan.$ $ Next line.`, and the caret is in the body.
- **Ctrl+N with no pause** (`Second`, Enter, `Body two.`): `Inbox/Second.md`, body `Body two.`
- **Ctrl+N again with the same name `> [!note] Call`, then Enter:** the caret stays in the title, with the message "There's already a file with the same name". I hit that by accident first, with a file left from an earlier run.

## Tests

`scripts/test-s1208-sq.mjs` uses headless Chromium and the mock vault, and is added to `npm test` after test-s1208-sj.

- **Narrow pane:**
  - Split right, then real divider drags to 270 and 220px.
  - A real click on the pane's view switch, for each of Live Preview and Reading view. At each width and in each mode it checks:
    - no sideways scrolling;
    - the text measure equals the column;
    - a long line ends inside the column, over 3+ lines;
    - the Properties rows and number field fit;
    - the tags go under their name with each pill on one line;
    - a wide table scrolls inside its own strip within the pane.
  - Drags to 420 and 760px check the column is the readable width or the pane's room, with each value beside its name.
- **Title:**
  - Ctrl+N, then `Plan title` typed with real keys.
  - The mock rename is held for 400ms, and the title gets a bare `blur`, as WebKitGTK sends it.
  - Then a real Enter, with `Body text` typed at once.
  - It checks the caret is in the body, the body is `Body text`, and the note is `Plan title.md`.

**Results** (through the gate, one at a time):
- tsc 0.
- test-s1208-sq 43/43.
- On 3f02350f's four files (`editor.css`, `properties.css`, `noteView.css`, `pane.ts`), 26 checks fail. They include every narrow-pane check, the 420px one (its measure was 358px in a 344px column), and the title one (`body ""`, focus still in the title).

### Another test, changed

**`scripts/test-bases-kanban-move.mjs`** failed in the full run at "block move". The cause is the same bug as item 1:
- **3f02350f:** a Kanban base embedded in a note widened the whole note to 1888px. The note itself scrolled sideways: 1544px of content in a 924px view.
- **With the fix:** the board scrolls inside its own 700px box, as a table does. The test's card (x 1045–1299) was then past the board's visible edge (1156), so its press grabbed nothing.
- **The change:** the test now scrolls the board to show the card, as a user would, and drops on the visible part of the "todo" column.
  - On 3f02350f the board has nothing to scroll, so the test does what it did before.
  - It passes 39/39 on both.

### Full run

Every `test` and `posttest` command, plus tsc, run one at a time through the gate: **131/137 exit 0** before the kanban test change.
- tsc: 0.
- vitest: 148 files / 2253 tests.
- test-s1208-sq: 0.
- **Failures:**
  - **Known on main:** test-r27a, test-r27g, test-canvas-notes, test-math.
  - **test-bases-kanban-move:** fixed as above. Rerun alone: exit 0, on the fix and on 3f02350f's CSS.
  - **test-bases-card-links:** intermittent.
    - It fails on 3f02350f too, with the same error: `scrollIntoView` on an element not yet drawn, column 35.
    - On this branch, alone, it passed once and failed once.
    - It is not caused by this change, and I left it.
- Tracked screenshots the run rewrote were restored.

## Net line change

In `rebuild/app`:
- `shell/pane.ts` +34/−23;
- `styles/editor.css` +6;
- `styles/properties.css` +8;
- `styles/noteView.css` +5;
- `package.json` ±1;
- `scripts/test-s1208-sq.mjs` +155 (new);
- `scripts/test-bases-kanban-move.mjs` +4/−2.

## Left, with steps

- **A rename that fails after Enter** (I/O, or another window taking the name between the check and the rename) shows its error on the title while the caret is already in the body. The clash and bad-character cases are caught before the caret moves, so this needs a failure inside `relocate`.
- **File properties in the sidebar** (`.file-properties`) keep their own layout. I didn't change them; they were not part of the finding.
- **The `>`, `[` and `]` characters** are still accepted in a file name (SO's note). That check is in `fileOps.ts` (`renameError`), which is SK's open file.
- **test-bases-card-links is intermittent on main:** its `scrollTo` helper can run before the card is drawn. Steps: run `node scripts/test-bases-card-links.mjs` a few times on 3f02350f.
- **Not built:** S2 waits on the owner. Nothing in SK, RY, SF, SN, SO or SP files was changed. The rename's own code in `fileOps.ts` is untouched; only its caller in `pane.ts` changed.

## Review r1 fixes

The Codex review of 0af0e34c (`REVIEW_SQ_r1.md`) failed the round on the title queue. All findings are fixed in `shell/pane.ts` (+37/−11), each with a check in `scripts/test-s1208-sq.mjs` (+77).

### Blocker: a queued title could rename a different note

- **Cause:** a queued request kept only the tab. Opening another note reuses the tab object (`workspace.ts` sets `tab.path`), so the request read the new note's path and renamed it.
- **Fix:** each request is now bound to the note's path and the vault (`sourceVault()`) it was typed for.
  - Its path follows that note's confirmed moves, through `ws.onMove`, so a rename queued behind the note's own rename still applies.
  - It runs only while its tab is active, in this pane, and still showing that path. A tab that moved on to another note drops it.
- **Check:** delay renames 400ms, blur the title ("Alpha one"), type " more", blur again, then open `SQ Other.md` in the same tab. The test asserts the tab was reused, and that no rename was asked for `SQ Other.md`.
  - **On 0af0e34c:** `SQ Other.md → Alpha one more.md` was asked for. A later blur then renamed it back, which is why the check reads the requests, not only the files.

### Should-fix 1: a finished rename erased a newer draft

- **Cause:** when the note's rename landed, the pane saw a new path and replaced the focused title's text with the old name. It also cleared the draft's check and put the caret at the start.
- **Fix:**
  - While the title is focused, the pane's record of the shown path follows the note's moves, so the same note's rename is not a new path. The draft, its caret and its check stay.
  - A rename's result is applied only to the draft that asked for it. An unfocused title takes the new name; a focused one keeps a newer draft, and its error is shown only if the text is still what was asked for.
- **Check:** rename to "Beta" held 400ms, then " gamma" typed in the still-focused title. After the rename lands, the note is `Beta.md`, the title still reads `Beta gamma` with the caret at its end, and nothing is flagged. Enter then names it `Beta gamma.md`.
  - **On 0af0e34c:** `Beta`, caret 0.

### Should-fix 2: a queued rename outlived a closed split

- **Cause:** a closed split's group keeps its last tab as `active`, and disposing the pane left the queue running.
- **Fix:**
  - Disposing the pane marks it closed, stops its move listener and drops its pending requests.
  - A request also checks, before it starts, that its tab is still in this pane's group (`ws.layout.groupOf(tab) === group`).
  - Late results after closing change nothing on screen.
- **Check:** split, then in the new split's tab name a note "Gone one", with its rename held. Ctrl+N gives a second note, named "Gone two" and blurred. Close the split's tabs.
  - **Result:** the split is gone, "Gone one.md" exists, and the second note keeps its `Untitled 1.md` name.
  - **On 0af0e34c:** "Gone two.md".

### Nit: the table check

At 270 and 220px in both modes, the test now also checks that the table is wider than its strip, and that scrolling the strip to its end shows every row's last cell inside it.

### Checks

All through the gate, one at a time:
- tsc 0.
- `test-s1208-sq` 51/51.
- With 0af0e34c's `pane.ts` swapped in, it fails exactly the four new title checks (reused tab, draft, Enter after it, closed split).

**Real app** (private headless sway, debug build, Vite on 1447, real keys and clicks):
- SO's sequence (Week board, Split right, a click in the left pane, Ctrl+N, `> [!note] Call` Enter `Bring the plan.` …) still gives `Inbox/> [!note] Call.md` with the body as typed.
- Ctrl+N, then "Second" and " take" typed as separate bursts, then Ctrl+O to `Sourdough` at once while the rename runs: the new note is `Inbox/Second take.md`, and `Notes/Sourdough.md` keeps its name.

**Full run** (every `test` and `posttest` command plus tsc, through the gate): **132/137** exit 0.
- vitest: 148 files / 2253 tests.
- test-s1208-sq and test-bases-kanban-move: pass.
- **Failures:**
  - Known on main: test-r27a, test-r27g, test-canvas-notes and test-math.
  - test-bases-card-links: intermittent. It fails on 3f02350f too, as noted above.

## Review r2 fixes

The Codex review of 264ac0bd (`REVIEW_SQ_r2.md`) failed the round on the title queue again.

**Changes:**
- `shell/pane.ts` +39/−18.
- `workspace.ts` +7: a small `onForget` hook beside `onMove`, emitted from `forget()`.
- `scripts/test-s1208-sq.mjs` +61/−5.

### Blocker: a queued title could rename a new note made at a deleted note's path

- **Cause:** a request knew its note only by path. Deleting a note clears its tab's path, and a new note made at the same path can reuse that tab. Every guard then passed, and the new note got the old note's title.
- **Fix:** a note's deletion (`ws.forget`, used by Grove's own deletes and by deletes seen on disk) now ends every request for it. Something at that path later is another note.
  - An ended request is also out of the set, so a later move of the new note can't carry it along.
- **Check:** hold renames for 1200ms and name a new note "Xray" (its blur rename starts). In the same tab, open `SQ Same.md`, type " two" in its title and blur it. Then delete `SQ Same.md`, make a new `SQ Same.md`, and open it in the same tab, all before Xray's rename is released.
  - **Result:** no rename is asked for `SQ Same.md`, and the new note keeps its name.
  - **On 264ac0bd:** `SQ Same.md → SQ Same two.md` was asked for.

### Should-fix 1: Enter could drop the name just accepted

- **Cause:** Enter moved the caret to the body, and the blur queued the name. If the tab then went to another note before an earlier rename finished, the queued name was dropped as a stale draft.
- **Fix:** the blur that Enter (or Down) causes queues the name as **accepted**.
  - An accepted name runs wherever its note is now shown, as long as the note still exists as the same note in the same vault.
  - It also runs after its pane closed; the pane's move and delete listeners stay until the queue is done.
  - If an accepted name fails, the reason is shown on the title when the note is still shown there, or else in a notice ("Couldn't rename …").
- **Drafts left by a plain blur still need their tab and pane**, as in r1: the reused-tab and closed-split checks are unchanged.
- **The caret still moves to the body at once.**
- **Check:** "Echo" with a held blur rename, then " final", a real Enter, and the tab opening `SQ Other.md` straight away.
  - **Result:** the note is `Echo final.md`, and nothing is asked for `SQ Other.md`.
  - **On 264ac0bd:** `Echo.md`.

### Should-fix 2: an earlier success hid the latest rename's error

- **Cause:** results were matched to the title by its text. An earlier rename's success set the title to its own name, and the latest rename's error then looked like it belonged to some other text.
- **Fix:** the pane remembers the latest request it was asked for. Only the latest one sets the title. When it fails while the note is shown, its name goes back on the title with the reason, unless a newer draft is being typed there.
- **Check:** "Delta" with a held rename, then " late" and a real Enter. The mock rename to `Delta late.md` throws "Disk full".
  - **Result:** the caret is in the body, the note is `Delta.md`, and the title reads `Delta late`, marked invalid with "Disk full" under it.
  - **On 264ac0bd:** the title read `Delta` with no error.

### Should-fix 3: skipped requests were kept

The guards are now inside the `try`, so `finally` removes every request, run or skipped.

### Nit

Removed the redundant `Math.min(padR, 0)` from the table check.

### Checks

All through the gate, one at a time:
- tsc 0.
- `test-s1208-sq` 54/54.
- With 264ac0bd's `pane.ts` swapped in, exactly the three new checks fail (the deleted-and-remade note, Enter's name, and the failed latest rename).

**Real app** (private headless sway, debug build, Vite on 1447, real keys and clicks):
- SO's sequence still gives `Inbox/> [!note] Call.md`, with the body as typed.
- Ctrl+N, then "Echo" and " final" typed as separate bursts, then Enter and Ctrl+O to `Sourdough` at once: the note is `Inbox/Echo final.md`, and `Notes/Sourdough.md` keeps its name.

**Full run** (every `test` and `posttest` command plus tsc, through the gate): **133/137** exit 0.
- vitest: 148 files / 2253 tests.
- test-s1208-sq, test-bases-kanban-move and test-bases-card-links: pass.
- **Failures:** the four known on main (test-r27a, test-r27g, test-canvas-notes, test-math).

## Review r3 fixes

The Codex review of 445f110e (`REVIEW_SQ_r3.md`) failed the round on the title queue again.

**Changes:**
- `shell/pane.ts` +63/−16.
- `vault.ts` +4: an `onDiskChange` hook, emitted where the backend's `vault-changed` events enter (`Vault.onChanged`), after its own ownership check.
- `scripts/test-s1208-sq.mjs` +93/−4.

No Rust, `fileOps.ts` or other round's files changed.

### Blocker: a queued title could rename a note replaced on disk

- **Cause:** the disk watcher never ended queued requests. A note deleted and made again outside Grove, at the same path, passed every guard.
- **Fix:** each pane listens to the watcher's reports as they arrive. A report of the note's path, or of a folder above it, ends its queued requests: a remove, a create, a modify (a remove and create can come as one) or a move. A note's later replacement is then another note.
  - Reports of Grove's own moves are not news and are skipped: the rename this pane is running, its paths before and after, which the watcher can report before the window has followed it. Moves already followed are skipped too, from this window or told by another, kept as their last 16 mappings.
  - Grove's own writes never reach the hook: the backend drops them.
  - An external edit of the note while a name waits also ends that name. That is the safe side, and an accepted name says so in a notice.
- **Check:** for each way the watcher can report it (a remove and a create, or one modify):
  - Steps: a held rename, "SQ Ext N two" accepted with Enter behind it, then the file deleted and made again through the backend API directly (no `deleteFile`), with the report sent to `Vault.onChanged` as the `vault-changed` event would.
  - **Result:** no rename is asked for the path, the new file keeps its name, and a notice says the name couldn't be saved.
  - **On 445f110e:** the new file was renamed in both cases.
- **Left, and why:** a request that has already started is inside `renameFile`. It can wait there for other windows' holds, save drains and link reads before the backend renames whatever is at the path then.
  - Checking identity at that point needs the rename itself to check it. The backend already keeps a file id per path (`vault.rs` `ids`, `remember_id`), so a `rename_path` that takes the expected id would be the right fix.
  - That changes the Tauri command and its caller in `fileOps.ts`, which is SK's open file, so it is not done here. It is logged for SK or the owner.
  - The pane re-checks everything at the moment it starts a request. The window left is the one rename in flight, normally milliseconds.

### Should-fix 1: an older accepted name overwrote a newer rename made elsewhere

- **Cause:** every confirmed move retargeted the queued request, including a later rename of the same note made elsewhere.
- **Fix:** when a move that this pane's running rename didn't make renames a waiting request's note itself (its file name changes), the request gives way to that newer name. This covers a move from another pane, the file list or another window.
  - A move of a folder above the note keeps the request following it, as before.
- **Check:** Xpane's rename held, "SQ Cross old" accepted behind it. The note is then renamed "SQ Cross new" through `renameFile`, as the file list does.
  - **Result:** `SQ Cross new.md` stays, and nothing renames it.
  - **On 445f110e:** it ended as `SQ Cross old.md`.

### Should-fix 2: an accepted name could vanish on a quiet abort

- **Cause:** `renameFile` can return without an error and without renaming: another window refusing its hold, writes sealed, or a stale backend root.
- **Fix:** a rename is now a success only if the note has the name afterwards. Otherwise it counts as a failure, shown on the title as "Another window or a vault switch held the note; it keeps its name." when the note is still shown there, or else in a notice.
  - The queue's own reasons to skip an accepted name (its note gone or renamed again, the vault changed) are told the same way.
  - A name accepted with Enter is tracked work (`trackWork`) from the moment it's queued, not only once its rename starts. A close waits for it, and a vault switch waits for it or names it.
- **Check (quiet abort):** "Foxtrot", writes sealed (`sealWrites`, the same quiet return as a refused hold), then Enter.
  - **Result:** the caret is in the body, and the title reads `Foxtrot`, marked invalid with that reason.
  - **On 445f110e:** the title read the old name with no error.
- **Check (tracked work):** with "SQ Cross old" waiting, `pendingWork()` names it.
  - **On 445f110e:** only the running rename was named.

### Should-fix 3: a late result showed on a note made in its place

- **Fix:** a rename's result reaches the title only while its request is still live (not ended by a delete, the watcher or a later rename) and its note is shown there. An accepted name's failure otherwise goes to a notice.
- **Check:** "SQ Late x" accepted, with its rename held and then failing. Meanwhile `SQ Late.md` is deleted through Grove, made again and opened in the same tab.
  - **Result:** the new note's title reads `SQ Late` with no error, and a notice tells of the failure.
  - **On 445f110e:** the new note showed `SQ Late x` and "Disk full".

### Checks

All through the gate, one at a time:
- tsc 0.
- `test-s1208-sq` 60/60.
- With 445f110e's `pane.ts` swapped in, exactly the six new checks fail.

**Real app** (private headless sway, debug build, Vite on 1447, real keys and clicks, the real backend watcher echoing each rename):
- SO's sequence gives `Inbox/> [!note] Call.md` with the body as typed.
- "Echo" + " final", Enter, then Ctrl+O to Sourdough at once: `Inbox/Echo final.md`, and Sourdough keeps its name.
- "Hotel", Enter and body text, then a real click on the title, End, " two", Enter and more typing: `Inbox/Hotel two.md`, with the typing in its body.
- No notice and no title error appeared in any of these, so the watcher's reports of Grove's own renames end nothing.

**Full run** (every `test` and `posttest` command plus tsc, through the gate): **133/137** exit 0.
- vitest: 148 files / 2253 tests.
- test-s1208-sq: pass.
- **Failures:** the four known on main (test-r27a, test-r27g, test-canvas-notes, test-math).
- Screenshots the run rewrote were restored.

## Review r4 fixes

The r3 rules guessed at watcher reports from paths: a 16-entry cache of recent moves, and "any event on the path ends the request". Each guess opened a new race. r4 swaps them for two simpler rules, both in `shell/pane.ts`:

- **Provenance of the running rename.** The pane records the move it asked for (`running = {from, to}`). A workspace move counts as its own only when it maps `from` to exactly that `to`, and that is recorded once (`moved`). The same flag decides success afterwards. The move cache (`knownMoves`) and the old "ours = changes the running path" test are gone.
- **What a watcher report means.** Only a **remove** of the note (or a folder above it), or a **rename of the note itself** (its file name changes), ends a request. A modify or a create never does, and neither does a move that keeps the file name (a folder move); the workspace's move hook follows those. The running rename's exact echo (`from` → `to`) is skipped, and nothing else is. While it runs, a report on its destination counts for the requests still at its source.

### Blocker 1: a replacement inherited a queued name though the watcher reported it

- **Cause:** every report that fit the running rename's predicted pair was skipped as an echo, including the remove and create of a replacement at its destination.
- **Fix:** only the exact rename report `[from, to]` of the running move is skipped. A remove at the running rename's destination ends the requests waiting behind it.
- **Check ("Kilo"):** the backend moves `Untitled` → `Kilo` at once, and the rest of the rename is held 1.2 s. With "Kilo two" accepted behind it, `Kilo.md` is removed and made again (remove and create reported). Result: the new `Kilo.md` stays, no rename from it is asked for, and a notice tells of the dropped name.
  - **On f12b61b5:** `Kilo.md` → `Kilo two.md` was asked for, and the replacement was renamed.

### Blocker 2: the mutation can reach a replacement before the watcher reports it

- **Narrowed here:** a request that waited behind another rename now waits a further 400 ms (`WATCH_REPORT_MS`, the watcher's burst limit in `watch.rs`) before it starts. A replacement made while it waited has been reported by then.
  - The cost is 400 ms per queued rename, only when a second name is accepted before the first finishes. A lone rename starts at once.
- **What remains:** a replacement made inside the running `renameFile` itself (between its flush, link lookup, peer hold and `api.renamePath`), or within 400 ms of the next request starting, can still be renamed.
  - Closing that needs the backend to check file identity at the rename: `rename_path` taking the expected file id (vault.rs keeps ids per path already), passed from `fileOps.relocateHeld`. That's SK's open file and a backend change, so it's logged here for SK or the owner rather than patched with more path guesses.
- **How realistic:** low in daily use. It needs another program to delete a note and write a new file at the same path within the few milliseconds of an in-flight title rename (up to about 2 s if another Grove window is slow to grant its hold), and a second name has to be queued. Sync tools that replace files usually do it with an atomic save, which is a modify, and that is meant to keep the name (should-fix 2).

### Should-fix 1: a peer folder move cancelled a name that should follow it

- **Fix:** a move that keeps the file name never ends a request: the watcher's rename report of the folder is ignored, and the workspace's move (from the peer's DONE or this window) carries the request into the new folder.
- **Check ("Lima"):** `SQF/Lima.md`, with "Lima two" accepted behind a held rename. The disk report `SQF` → `SQArch` arrives first, then the move itself. Result: `SQArch/Lima two.md`, with no notice.
  - **On f12b61b5:** `SQArch/Lima.md` and a "deleted, replaced or renamed" notice.

### Should-fix 2: an ordinary outside save cancelled an accepted name

- **Fix:** modify and create reports never end a request.
- **Checks:** with a name accepted behind a running rename, the note is saved in place elsewhere (modify) or atomically (create). Result: renamed to the accepted name, with no notice. The 'removed and made again' case still ends the name and says so.
  - **On f12b61b5:** both kept the old name and gave a notice.

### Should-fix 3: a later rename taken for this pane's own, and a quiet stop not told

- **Fix:** the "ours" test is now exact provenance (above), so a later rename from elsewhere supersedes the request. A superseded request ends silently, since the newer name is the user's latest. Success is judged by `moved` whether or not the request is still live, so an invalidated request whose rename then stops quietly is told in a notice.
- **Check ("Mike"):** the pane's rename to "Mike two" is held after its backend move. After 300 ms, `renameFile(Mike → Mike later)` runs from elsewhere. Result: `Mike later.md`, no `Mike two.md`, no notice.
  - **On f12b61b5:** `Mike two.md`.
- **Check ("November"):** the running rename to "November two" is held on its link lookup, `November.md` is removed on disk meanwhile, and writes are then sealed so the rename returns quietly. Result: a notice "Couldn't rename "November" to "November two"…".
  - **On f12b61b5:** no notice.

### Known limits (by design)

- A replacement reported only as a modify or a create (an atomic replace by another program) can't be told apart from a save, so it keeps the accepted name. Should-fix 2 takes priority, and an identity check at the backend (blocker 2) would cover this too.
- On a platform whose watcher reports Grove's own rename as a remove and a create (no rename pairing), the remove would end a queued name, with a notice. The Linux watcher pairs renames; this has not been seen.

### Checks

All through the gate, one at a time:
- tsc 0.
- `test-s1208-sq` 65/65.
- With f12b61b5's `pane.ts` swapped in, exactly the six new r4 checks fail: saved in place, saved atomically, Kilo, Lima, Mike and November.
- The external-case wait went from 2.8 s to 4.2 s, because a queued rename now waits 400 ms more.

**Net change:** `pane.ts` +45/−33, `test-s1208-sq.mjs` +126/−14.

**Real app** (private headless sway, debug build, Vite on 1447, real clicks and keys, the real backend watcher):
- New note "Romeo" with a body. Then a click on the title, End, " two", Enter, a second click, End, " three", Enter at once.
  - An outside append, racing the first rename, made a separate `Romeo two.md`. The first rename clashed with it, and the queued name was then applied: `Inbox/Romeo two three.md` with the body, and the outside file was left alone.
- "Sierra" the same way, with an outside append to the note's current file: `Inbox/Sierra two three.md`, holding both the body and the outside line.
- No notice and no title error appeared (`.notice` and `.rename-error` are empty), so the watcher's reports of Grove's own queued renames end nothing.
- The harness was stopped afterwards.

**Full run** (every `test` and `posttest` command plus tsc, through the gate): **132/137**.
- vitest: 148 files / 2253 tests.
- test-s1208-sq: pass.
- **Failures:**
  - The four known on main: test-r27a, test-r27g, test-canvas-notes, test-math.
  - test-bases-card-links, the known intermittent one (an uncaught page exception). Rerun alone through the gate, it passed.
- Screenshots the run rewrote were restored.

## Review r5 fixes

All fixes are in `shell/pane.ts`. SK's files (`fileOps.ts`, `pathBarrier.ts`) are untouched, and no new watcher guesses were added. The three blockers are mostly the known identity gap, logged below with my judgment. What could be fixed safely in SQ's own file is fixed.

### Should-fix 1: a `.MD` note's rename was taken for someone else's

- **Cause:** the pane predicted `A.MD` → `B.MD`, while `renameFile` writes `B.md`.
- **Fix:** the destination is now computed the way `renameFile` computes it (`viewFileExt(path) || ".md"`), so the exact-move test and the success check see the real operation.
- **Check ("SQ Upper.MD"):** " two" and then " three" accepted in a row, with the renames held. Result: `SQ Upper two three.md`, with no notice and no title error.
  - **On 5759a7ea:** `SQ Upper two.md`, plus a "held the note" notice.

### Should-fix 2: the destination counted as the note before the note got there

- **Fix:** the running rename now has a `landed` flag. It is set when the exact move is reported by the watcher, or when the workspace is told of it. Until then, a request still at the source is judged at the source only. After it, the request is judged at the destination only.
  - In one watcher batch, `watch.rs` drops removes and creates at a rename's two ends, and emits removes before renames, so the order across batches is the order on disk.
- **Check ("Oscar"):** the move is held before the backend. A file made and removed at `Oscar.md` does not end "Oscar two". Result: `Oscar two.md`, with no notice.
  - **On 5759a7ea:** `Oscar.md`, plus a "deleted or replaced" notice.
- **Kilo** (the r4 case) now delivers the real watcher's report of the move before the replacement's remove and create, as the real watcher would. Its result is unchanged: the replacement is left alone, and a notice is given.

### Should-fix 3: supersession depended on which report came first

- **Fix:** a rename of the note from elsewhere ends a waiting request the same way whichever arrives first, the workspace's move or the watcher's rename report. An accepted name ended this way is told: "Couldn't rename "Mike" to "Mike two". The note was renamed elsewhere meanwhile."
  - The reason a request ended is kept with it (`endedWhy`), so the notice says what happened. It is no longer silent, and no longer "deleted or replaced" for a rename.
- **Checks:**
  - **Mike (workspace first):** `Mike later.md` and that notice.
    - On 5759a7ea: no notice.
  - **Papa (watcher first):** `Papa later.md` and the same notice.
    - On 5759a7ea: "deleted or replaced".

### Blocker 2, partly: an outside folder move

- **Fixed for waiting requests:** a watcher-reported move that keeps the note's file name (a folder above it, or the note into another folder) is now followed directly, not only when the workspace is told. The two are idempotent: whichever comes second finds nothing left to move.
- **Check ("Quebec"):** `SQG` is moved outside Grove (backend rename, watcher report, no workspace move) and a new `SQG/Quebec.md` is made, while "Quebec two" waits. Result: `SQGArch/Quebec two.md`, and the new `SQG/Quebec.md` is left alone.
  - **On 5759a7ea:** `SQG/Quebec two.md`, which renamed the new note.
- **Still open:** a move that arrives after the running rename has captured its source. That is the in-flight window below.

### Nit

- The 400 ms is now `WATCH_GRACE_MS`, described as a grace period, not a guarantee.
- A request that has already ended skips the grace period, so a dropped item no longer prolongs a close or switch.

### Still open, logged for SK or the owner

These need file identity checked at the backend rename: `rename_path` taking the expected file id (vault.rs already keeps ids per path), passed through `fileOps.relocateHeld`.

- **Blocker 1:** a replacement whose watcher reports are merged with the move's own batch, or reported only as a modify or create (an atomic replace), can't be told from a save by paths. It still inherits a queued name. Separately reported removes are caught, as Kilo shows.
  - **How realistic:** low. Another program has to delete or atomically replace the note at its new name within about 100–400 ms of Grove's own rename landing, while a second title is queued.
- **Blocker 3 and the in-flight part of blocker 2:** the backend renames whatever is at the path when `api.renamePath` runs, after `renameFile`'s waits (flush, peer hold, link lookup).
  - **How realistic:** low in daily use. It needs a sync tool or another program to replace the note, or move its folder, during that window. Usually that is milliseconds; it is up to about 2 s when another Grove window is slow to grant its hold. I agree it is the remaining real risk for synced vaults with several windows open, and the backend id check is the right fix.

### Observation (not this round's code)

In the private WebKitGTK session, End did nothing in the inline title (a `plaintext-only` contenteditable), while it worked in the body (CodeMirror).
- This round does not touch title keys. A click past the end of the title places the caret at the end, which is what the r3–r5 real-app checks relied on.
- It's worth a look in a later round. It may be a WebKitGTK default keybinding gap.

### Checks

All through the gate:
- tsc 0.
- `test-s1208-sq` 69/69.
- With 5759a7ea's `pane.ts` swapped in, exactly the five new or changed checks fail: Mike, Papa, Upper, Oscar and Quebec.

**Net change:** `pane.ts` +54/−39, `test-s1208-sq.mjs` +92/−5.

**Real app** (private headless sway, debug build, Vite on 1447, real clicks and keys, the real watcher):
- New note "Tango" with a body. Then " two" and Enter, and " three" and Enter at once, with typing after: `Inbox/Tango two three.md`, with the typing in the body.
- An outside-written `Inbox/Uniform.MD`, opened with Ctrl+O and renamed twice in a row: one `.md` file. My click landed inside the word, so the text went before the last letter: `Unifor two threem.md`. The note itself was renamed correctly.
- No notice and no title error in either case, so the real echoes of `.MD` → `.md` and of queued moves end nothing.
- The harness was stopped afterwards.

**Full run** (every `test` and `posttest` command plus tsc, through the gate): **133/137**.
- vitest: 148 files / 2253 tests.
- test-s1208-sq: pass.
- **Failures:** the four known on main (test-r27a, test-r27g, test-canvas-notes, test-math).
- Screenshots the run rewrote were restored.

## Review r6 fixes

r5's folder-follow from watcher reports caused r6 blocker 1 and should-fix 1. Following FIX_SQ_r6's guidance, I removed it rather than adding another guess. All changes are in `shell/pane.ts`; SK's files are untouched.

### Blocker 1 and should-fix 1: folder-follow removed; an unclear move ends the request

- **Rule now:** a waiting request follows a move only when the workspace is told of it (`ws.onMove`). That is the same mapping that moves the note's tab and editor.
- **When only the watcher reports a move:** if the watcher reports a move that keeps the note's file name (a folder above it, or the note into another folder), the request is marked unsettled. A workspace move of the request clears that mark.
- **At run time:** a request still unsettled when its turn comes does not run. It ends, and an accepted name is told in a notice: "The note was moved on disk meanwhile; it keeps its name." The pane can't tell where its note is, and a guess could rename another note.
- **Where it ends up in each case:**
  - **Peer folder move (another Grove window):** its DONE normally arrives before the queue resumes, so the name follows the folder as before (Lima).
  - **Outside folder move, or a peer whose mapping comes late:** nothing is renamed, and the user is told. The name is dropped rather than risking the wrong note.
- **Checks:**
  - **Sierra (blocker 1):** a folder move with the note's new path removed in the same burst (remove reported first), then a new note made there. Result: nothing is renamed, with a notice.
    - On ad8cfd60: `SQH2/Sierra two.md`, so the new note was renamed.
  - **Victor (should-fix 1):** a folder move the watcher reports, with its workspace move arriving only after the waiting name's turn. Result: nothing is renamed, with a notice. Once the move arrives, the tab and the editor show `SQV2/Victor.md` and its body.
    - On ad8cfd60: `SQV2/Victor two.md`, while the tab pointed at the missing `SQV2/Victor.md`, still showing the old text.
  - **Quebec (changed):** an outside folder move plus a new note at the old path. Now neither note is renamed, with a notice.
    - r5 renamed the moved note.
    - On ad8cfd60 this check fails.
  - **Lima** now also asserts that the tab shows `SQArch/Lima two.md`.

### Should-fix 2: landing inferred from paths

**Fixed (small, safe):**
- The running rename's exact report (`from` → `to`) is always its own echo, including late, after landing. It no longer falls through as an outside rename for a request at a reused source.
- A request at the source is judged at the destination only between landing and the workspace's move (`landed && !moved`). After the workspace has moved the existing requests, a new request for a different note at a reused source is judged at its own path.
- **Check (Whiskey):** the pane's rename is followed but not finished, and a new note is made at its old path and given a name. A remove of the first note's new path, plus a late echo of the first move, leave it alone. Result: `Untitled two.md` (the new note renamed), with no notice.
  - **On ad8cfd60:** a "deleted or replaced" notice, and no rename.

**Not changed, logged:** these need operation identity, not more path rules.
- **Same-pair peer move:** an outside or peer move with exactly the same `from` → `to` pair would count as this rename's landing, or as its move. That needs another program to make the very same rename at the same moment.
- **Split or delayed echo:** on platforms that don't pair renames, a split or delayed echo leaves `landed` unset until the workspace follows. A split remove at the source can end a later name (the caveat noted in r4).
- **Ancestor remove:** a remove at an ancestor of the destination is also an ancestor of the source, since title renames keep the folder. It is caught either way.

### Nit

Upper and Oscar now clear notices before the action under test.

### Still open, logged for SK or the owner

- **Blocker 2:** the in-flight rename can move whatever is at the path when `api.renamePath` runs, after `renameFile`'s waits.
  - **Fix needed:** file identity at the backend rename (`rename_path` with the expected file id), through `fileOps.relocateHeld`.
  - **How realistic:** I agree with the review that this is the credible remaining risk in synced, multi-window vaults, since a single Enter can hit it. In daily single-window use it is rare (a window of milliseconds).
- **r5 blocker 1:** a replacement reported only as a modify or create, or merged into the move's own batch, is the same identity item.

### Checks

All through the gate:
- tsc 0.
- `test-s1208-sq` 72/72.
- With ad8cfd60's `pane.ts` swapped in, exactly the four new or changed checks fail: Quebec, Sierra, Victor and Whiskey.

**Net change:** `pane.ts` +26/−14 (the folder-follow code is gone), `test-s1208-sq.mjs` +94/−7.

**Real app** (private headless sway, debug build, Vite on 1447, real clicks and keys, the real watcher):
- New note "Yankee" with a body. Then a click past the end of the title, " two" and Enter, another click, " three" and Enter, and typing: `Inbox/Yankee two three.md`, with the typing in the body.
- The title reads "Yankee two three", with no notice and no title error.
- The harness was stopped afterwards.

**Full run** (every `test` and `posttest` command plus tsc, through the gate): **132/137**.
- vitest: 148 files / 2253 tests.
- test-s1208-sq: pass.
- **Failures:**
  - The four known on main: test-r27a, test-r27g, test-canvas-notes, test-math.
  - test-bases-card-links, the known intermittent one (it also fails on 3f02350f, and failed once in the r4 full run).
- **The card-links failure:**
  - Its symptom is in the test's own `scrollTo`: the Board view's percent-link cell is not found after the dashboard reopens (`document.querySelector(sel)` is null). No title rename is involved, and the pane's listeners only act on queued title renames.
  - **Rerun alone through the gate:** failed once with the same symptom. Then, in one gated job, it passed 1 of 2 runs with this change and 2 of 2 with ad8cfd60's `pane.ts`.
  - I read this as the existing flake, not a regression, but I'm recording the counts as they are.
- Screenshots the run rewrote were restored.

## Review r7 fixes

### Blocker: a workspace folder move re-enabled a request the watcher had made unsettled

- **Cause:** a workspace move cleared the `unsettled` mark. In Sierra's burst (the note's new path removed, reported before the folder move, which matched only the old path), a later workspace mapping moved the request to that vacant path and re-enabled it. A new note made there would then be renamed.
- **Fix (`shell/pane.ts`):** a workspace move no longer clears the mark. Once the watcher has seen the note's folder move before the workspace moved the request, the request stays unsettled. It ends at its turn, and an accepted name is told ("moved on disk").
- **What still carries the title:** a move made in this window is mapped in `relocateHeld` after the backend reply, once the moved folder's pending saves have flushed. That is normally a few milliseconds, well before the watcher's report (100 ms quiet). The request has already followed by then, the report no longer matches its path, and it is never marked.

### The trade-off

- **Another window's folder move:** its watcher report here usually comes before its DONE. That now drops a waiting title with a notice, even when nothing else happened.
- **This window's folder move:** this only happens if flushing the folder's saves outlasts the watcher's quiet period.
- **Why accept it:** in both cases the pane can't tell a clean move from one where the new path was emptied and refilled in between. As the brief asks, I chose the safer behaviour: the user loses the name change, and is told which one, rather than risking a rename of another note.

### Checks

- **Tango (new):** Sierra's burst, then the workspace's folder move before the name's turn, then a new note at the new path. Result: the new note keeps its name, and "Couldn't rename "Tango" to "Tango two"…" is told.
  - **On c11a75a3:** `SQT2/Tango two.md`, so the new note was renamed, with no notice.
- **Romeo (new):** the other-window order, with the watcher report first and the workspace move before the name's turn. Result: nothing is renamed, the "moved on disk" notice is shown, and the tab shows `SQR2/Romeo.md`.
  - **On c11a75a3:** `SQR2/Romeo two.md` with no notice. That was right for a clean move, but indistinguishable from Tango.
- **Lima** now uses this window's real order: `renameFile` for the folder first, then the watcher report. It still carries the title to `SQArch/Lima two.md`, with the tab following, on both the new code and c11a75a3. Notices are now cleared before Enter (the nit).

### Still open, logged for SK or the owner (unchanged)

- The in-flight rename window needs file identity at the backend rename (`rename_path` with the expected file id).
- The same applies to replacements reported only as a modify or create, or merged into the move's own batch.

### Results

All through the gate:
- tsc 0.
- `test-s1208-sq` 74/74.
- With c11a75a3's `pane.ts` swapped in, exactly Romeo and Tango fail.

**Net change:** `pane.ts` +11/−10 (the `unsettled` mark is no longer cleared, plus comments), `test-s1208-sq.mjs` +64/−5.

**Real app** (private headless sway, debug build, Vite on 1447, real clicks and keys, the real watcher):
- New note "Zulu" with a body. Then " two" and Enter, and " three" and Enter in a row, with typing after: `Inbox/Zulu two three.md`, with the typing in the body.
- The title reads "Zulu two three", with no notice and no title error.
- The harness was stopped afterwards.

**Full run** (every `test` and `posttest` command plus tsc, through the gate): **133/137**.
- vitest: 148 files / 2253 tests.
- test-s1208-sq: pass.
- test-bases-card-links: passed this time.
- **Failures:** the four known on main (test-r27a, test-r27g, test-canvas-notes, test-math).
- Screenshots the run rewrote were restored.

## Review r8 fixes

### Blocker: a workspace follow between the two watcher reports carried a title onto a replacement

- **Cause:** the order was child remove (`G/A.md`), then workspace follow (`F` → `G`), then the folder report.
  - The remove missed the request still at `F/A.md`.
  - The follow moved it to `G/A.md`.
  - The folder report no longer matched its path, so it never became unsettled.
  - A new note at `G/A.md` then got the name.
- **Fix (`shell/pane.ts`):** while requests wait, the pane keeps the paths the watcher reported removed (`removedOnDisk`). A move from elsewhere that the workspace applies, carrying a request onto one of those paths or under one, ends the request ("deleted or replaced"). An accepted name is told.
  - The pane's own rename mapping is exempt: a file removed at its destination before its move lands is Oscar's harmless transient.
  - The set only ends requests, never renames one, and is cleared when the queue empties.
- **Why not the reviewer's other idea:** remembering the folder paths a request has occupied, so a later folder report from an earlier path still marks it, would also mark a clean move made in this window (Lima: follow first, then the report). That clean case would then lose its title.

### Check ("Uniform")

- **Sequence:** child remove reported, then workspace follow, then the folder report, then a new note at `SQU2/Uniform.md`.
- **Result:** the new note keeps its name, and "Couldn't rename "Uniform" to "Uniform two"…" is told.
- **On 60243a1a:** `SQU2/Uniform two.md`, so the new note was renamed, with no notice.
- Lima, Tango and Romeo still pass.

### Remaining narrow case

The child remove is kept only while a request waits. If the remove is reported before any title request exists, and a title is then typed for the note before the workspace follows the folder move, that remove is not known.
- This needs the user to accept a title within the gap between this window's watcher seeing the note removed at its new place and the workspace follow: normally milliseconds, up to about 2 s for a slow peer DONE. It also needs a replacement made after that.
- Keeping every remove in memory for the whole session would close it, at the cost of an unbounded record. I judged that not worth it here. A backend identity check on the rename (logged for SK or the owner) covers it fully.

### Nit

The `unsettled` comment now says that a move made in this window *usually* reaches the workspace before its watcher report, and that its post-move save waits can put the report first.

### Results

All through the gate:
- tsc 0.
- `test-s1208-sq` 75/75.
- With 60243a1a's `pane.ts` swapped in, only Uniform fails.

**Net change:** `pane.ts` +14/−4, `test-s1208-sq.mjs` +35.

**Real app** (private headless sway, debug build, Vite on 1447, real clicks and keys, the real watcher):
- New note "Alfa" with a body. Then " two" and Enter, and " three" and Enter in a row, with typing after: `Inbox/Alfa two three.md`, with the typing in the body.
- The title reads "Alfa two three", with no notice and no title error.
- The harness was stopped afterwards.

**Full run** (every `test` and `posttest` command plus tsc, through the gate): **132/137**.
- vitest: 148 files / 2253 tests.
- test-s1208-sq: pass.
- **Failures:**
  - The four known on main: test-r27a, test-r27g, test-canvas-notes, test-math.
  - test-canvas-cards, once: "Six on-screen link cards load a frame", a wait for canvas link-card web frames to load. No title rename is involved.
- **The canvas-cards failure:** rerun through the gate, it passed 48/48 twice with this change and once with 60243a1a's `pane.ts`. I take it as a load-timing flake under the full run.
- Screenshots the run rewrote were restored.

## Review r9 fixes

### Should-fix: an earlier removal at a move's future destination dropped a valid title

- **Cause:** r8 recorded every removal reported while requests waited, with no order. Here is the clean sequence it got wrong:
  1. A title for `Active/A.md` waits.
  2. Sync removes the old `Archive` folder (or the old `Archive/A.md`).
  3. The user renames `Active` to `Archive` (or moves the note there).
  4. The request ends with "deleted or replaced", though the note moved intact.
- **Fix (`shell/pane.ts`):** each recorded removal now carries the requests it is known to have come before. When the remove is reported, the vault's list is still from before it. If that list has both the removed path (another file or folder was there) and the request's note at its own path, the removal happened before the note's move. It is then never counted against that request.
  - **Uniform's removal** is the moved note itself at a path the vault never listed (or, if a refresh did catch the move, the source is no longer listed). So it still counts, and the request still ends.
  - A create at the destination plays no part.
- **Notice:** a title dropped by this guard now says "The note was moved, and it could not be verified as the same note; the name was skipped." It no longer claims a deletion.

### Checks

- **Bravo (new):** the old folder `SQArc` (with an old `Bravo.md`) is removed on disk while "Bravo two" waits. Then this window renames `SQAct` to `SQArc`, followed by the watcher report. Result: `SQArc/Bravo two.md`, the tab there, and no notice.
  - **On d249334e:** `SQArc/Bravo.md` and "deleted or replaced".
- **Charlie (new):** an old `SQArc2/Charlie.md` is removed, then this window moves `SQAct2/Charlie.md` into `SQArc2`. Result: `SQArc2/Charlie two.md`, the tab there, and no notice.
  - **On d249334e:** "deleted or replaced".
- **Uniform** now asserts the reason ("could not be verified"). That is the nit, and Uniform fails on d249334e only because of it, since the old reason was "deleted or replaced". Its file outcome is unchanged.
- Lima, Tango and Romeo still pass.

### Limits, unchanged in kind

- **Requests made after the removal:** a request made after a removal was reported isn't in that removal's "came before" set. If the workspace then carries it onto the removed path, it is dropped with the "could not be verified" notice. That's the conservative side.
- **Remove before the first request:** a remove reported before any request waits isn't recorded (the r8 logged limit).
- **In-flight window:** the in-flight backend rename window, and coalesced or ambiguous replacement reports, stay logged for SK or the owner (file identity at `rename_path`, compared against the note the title was typed for).

### Results

All through the gate:
- tsc 0.
- `test-s1208-sq` 77/77.
- With d249334e's `pane.ts` swapped in, Bravo, Charlie and Uniform (its reason) fail.

**Net change:** `pane.ts` +18/−7, `test-s1208-sq.mjs` +42/−1.

**Real app** (private headless sway, debug build, Vite on 1447, real clicks and keys, the real watcher):
- New note "Delta" with a body. Then " two" and Enter, and " three" and Enter in a row, with typing after: `Inbox/Delta two three.md`, with the typing in the body.
- The title reads "Delta two three", with no notice and no title error.
- The harness was stopped afterwards.

**Full run** (every `test` and `posttest` command plus tsc, through the gate): **133/137**.
- vitest: 148 files / 2253 tests.
- test-s1208-sq: pass.
- **Failures:** the four known on main (test-r27a, test-r27g, test-canvas-notes, test-math).
- Screenshots the run rewrote were restored.

## Review r10 fixes

### Blocker: the r9 exemption could let a queued title rename a replacement

- **Cause:** r9 exempted a request from a recorded removal when this window's cached file list held both the removed path and the request's note. Two entries listed together give no order between the removal and the note's move.
  - **The failing case:** in a synced vault, a peer moves `F` onto a vacant `G` while this window's list still holds an older `G/A.md`. The moved child is then removed, and its remove arrives before the workspace follow. Both lookups succeed, the request is exempted and follows to `G/A.md`, and a replacement there gets the title.
- **Fix (`shell/pane.ts`):** the exemption is gone. No ordering is taken from the cached list.
  - A removal reported while requests wait is recorded.
  - A workspace move from elsewhere that carries a request onto or under a recorded path ends it, with "The note was moved, and it could not be verified as the same note; the name was skipped."
  - The pane's own rename mapping stays exempt. That exemption comes from the operation itself (an exact `from` → `to` the pane asked for), not from the list.
  - Against d249334e (r8), the only production change left is that notice text. r8 said "deleted or replaced".

### Check: Uniform, extended

Uniform now runs twice:
1. **The original order:** only the source listed.
2. **With this window's list still holding an older note at the new path as well as the source** when the child remove arrives. The test asserts that both were listed at that moment.

In both, the replacement keeps its name and its body ("Someone else."), and the skipped title is told ("could not be verified").
- **On 63097712, the second run:** "listed both true" and `SQW2/Uniform two.md`. The replacement was renamed, exactly as the review described.

### Bravo and Charlie: the trade-off now taken

An old folder or same-name note removed on disk, then this window moving the note onto that path, can't be told from Uniform's removal (the moved note itself) without an ordering the pane doesn't have.
- **Result:** the waiting title is skipped with the "could not be verified" notice, which names both titles. The note, its body and its tab all follow the move: `SQArc/Bravo.md`, and `SQArc2/Charlie.md`.
- **Why accept it:** losing a typed name with a notice that names it is accepted in FIX_SQ_r10. Renaming a different note is not.
- **On 63097712:** both checks fail, because the title was applied and there was no notice. That was the r9 exemption.
- **When the trade-off bites:** only when sync removes something at the move's destination while a title is still waiting, and that title's note is then moved there.

### Logged limits (unchanged)

- **Remove before the first request:** a remove reported before any title request exists is not recorded (r8).
- **Backend window:** the in-flight backend rename window, and replacements without a separately observable remove, need file identity at `rename_path`, compared against the note the title was typed for. Logged for SK or the owner.

### Results

All through the gate:
- tsc 0.
- `test-s1208-sq` 78/78. Lima, Tango, Romeo and both Uniform runs pass.
- With 63097712's `pane.ts` swapped in, the stale-list Uniform, Bravo and Charlie fail.

**Net change:** `pane.ts` +8/−17 (the exemption removed), `test-s1208-sq.mjs` +50/−35.

**Real app** (private headless sway, debug build, Vite on 1447, real clicks and keys, the real watcher):
- New note "Foxglove" with a body. Then " two" and Enter, and " three" and Enter in a row, with typing after: `Inbox/Foxglove two three.md`, with the typing in the body.
- The title reads "Foxglove two three", with no notice and no title error.
- The harness was stopped afterwards.

**Full run** (every `test` and `posttest` command plus tsc, through the gate): **132/137**.
- vitest: 148 files / 2253 tests.
- test-s1208-sq: pass.
- **Failures:**
  - The four known on main: test-r27a, test-r27g, test-canvas-notes, test-math.
  - test-bases-card-links, the known intermittent one. It had the same symptom as in r6: the Board view's `scrollIntoView` target was null. Rerun twice through the gate, it passed both times.
- Screenshots the run rewrote were restored.

## Review r11 fixes

### Blocker: the pane's own move could carry a waiting title past a recorded removal of the moved note

- **Cause:** the recorded-removal check (r8–r10) skipped this pane's own rename mapping.
  - **The failing case:** a running rename `A.md` → `B.md` has moved on disk, and the workspace follow is still pending on post-move flushes. Sync deletes `B.md`, and the watcher reports that removal before any echo of the move. The rescan path reports removals without a paired rename.
  - The removal is recorded, but the requests are still at `A.md`. The exact mapping then carried the waiting title to `B.md` unchecked, and a replacement there got the name.
- **Fix (`shell/pane.ts`):** the check now applies to this pane's own move too. An exact mapping says where the note went, not whether an earlier removal came before or after that.
  - A waiting request that any workspace move carries onto or under a path removed while titles wait ends, with "The note was moved, and it could not be verified as the same note; the name was skipped."
  - The running request itself is not ended: its rename has already happened.

### Check ("Golf", new)

- **Sequence:**
  1. The backend moves the new note to `Golf.md` at once, while the rest of the rename (the workspace follow) is held.
  2. "Golf two" is accepted behind it.
  3. `Golf.md` is removed and reported, then the exact echo `Untitled.md` → `Golf.md` arrives.
  4. A new `Golf.md` ("Someone else.") is made and reported.
  5. Then the follow.
- **Result:** the new note keeps its name and body, there is no `Golf two.md`, and "Couldn't rename "Golf" to "Golf two"… could not be verified" is told.
- **On f239e89a:** `Golf two.md` (the replacement renamed), and the body at `Golf.md` was gone.

### Trade-off: Oscar now skips its second title

- Oscar (r5) makes and removes a file at the running rename's destination before the move reaches the disk.
- That removal is reported before the move lands, so it looks the same to the pane as Golf's removal of the moved note itself. Nothing in the operation shows which came first without SK's backend id.
- **Result:** the first rename applies (`Oscar.md`), and the second title is skipped with the "could not be verified" notice, which names both titles.
- **On f239e89a:** `Oscar two.md` with no notice, the old expectation.
- **When it bites:** only when something on disk is removed at the rename's destination while a second title waits.

### Unchanged

- Kilo (a removal after the echo) still ends via the watcher handler.
- Lima, Tango, Romeo, both Uniform runs, Bravo and Charlie pass.
- The logged limits for SK or the owner stand: a removal before the first request, the in-flight backend rename, and replacements without a separate remove.

### Results

All through the gate:
- tsc 0.
- `test-s1208-sq` 79/79.
- With f239e89a's `pane.ts` swapped in, Golf and Oscar fail.

**Net change:** `pane.ts` +7/−5, `test-s1208-sq.mjs` +38/−3.

**Real app** (private headless sway, debug build, Vite on 1447, real clicks and keys, the real watcher):
- New note "Juniper" with a body. Then " two" and Enter, and " three" and Enter in a row, with typing after: `Inbox/Juniper two three.md`, with the typing in the body.
- The title reads "Juniper two three", with no notice and no title error. Ordinary successive renames are unaffected.
- The harness was stopped afterwards, and port 1447 is closed.

**Full run** (every `test` and `posttest` command plus tsc, through the gate): **131/137**.
- vitest: 148 files / 2253 tests.
- test-s1208-sq: pass.
- **Failures:**
  - The four known on main: test-r27a, test-r27g, test-canvas-notes, test-math.
  - test-canvas-cards: "Six on-screen link cards load a frame", the same symptom as r8.
  - test-bases-card-links: the Board view's `scrollIntoView` target was null, the same symptom as r6 and r10.
- **The two extra failures:** neither involves a title rename.
- **Reruns, one at a time in one gated job:**

  | Test | With this change | With f239e89a's `pane.ts` |
  | --- | --- | --- |
  | canvas-cards | passed twice | passed once |
  | card-links | failed once (same Board symptom), then passed | passed once |

  I read both as the known timing flakes, not regressions, and record the counts as they are.
- Screenshots the run rewrote were restored.

## Review r12 fixes

### Should-fix: F2 and Escape (or F2 and a click away) could undo an accepted rename

- **Cause:** every title blur queued a draft.
  - **The failing case:** accept B with Enter on `A.md` while that rename waits (the tab still says `A.md`). F2 loads "A" from the current path, and Escape (or a click back into the body) blurs the title.
  - That blur queued "A" as a new draft. It was carried to `B.md` when A → B landed, and after the grace period it renamed `B.md` back to `A.md`, with no notice.
- **Fix (`shell/pane.ts`):**
  - **Escape** now suppresses the blur it causes (`cancelling`, set around the editor focus in `cancelTitle`).
  - **A blur asks for nothing** while the title's text, trimmed, is still the shown note's current name. That covers F2 and away, and a click in and out, which are the only ways the old name gets queued behind a running rename.
  - A name that failed and is shown again with its error (`aria-invalid`) is still asked for again.
  - Deliberate edits, Enter acceptance and a second deliberate title are unchanged: their text differs from the current name.
  - A skipped blur still shows the name trimmed ("Name " and Enter shows "Name"), as the no-op rename did before. The first full run caught this: `test:fixes` (round 19), "no-op rename displays the trimmed file title", failed in all three modes until the skip path set the title to the note's name.
- **One case can't be expressed now:** typing the old name back while the rename to the new name is still running is treated as untouched. The user can rename again once the first rename lands.

### Checks (new)

- **SQ Hotel (real Enter, F2 and Escape) and SQ India (real Enter, F2 and a click in the body):**
  - The renames are held 1.5 s. The title is checked to be focused after F2.
  - After the queue would have drained, only `SQ Hotel.md` → `SQ Hotel two.md` (and the same for SQ India) was asked for.
  - The tab and file are the renamed note, the title reads "… two", the body is intact, and there is no notice.
  - **On e8c31ddf:** a second request was asked for, `… two.md` → `….md`, renaming the note back. Both fail.
- **Nit:** the narrow-pane loop now asserts that each width measured both modes, Live Preview and Reading. Both pass.

### Results

All through the gate:
- tsc 0.
- `test-s1208-sq` 83/83. Golf, Oscar, Lima, Tango, Romeo, both Uniform runs, Bravo and Charlie still pass.
- With e8c31ddf's `pane.ts` swapped in, exactly the two F2 checks fail.

**Net change:** `pane.ts` +18/−1, `test-s1208-sq.mjs` +30.

**Real app** (private headless sway, debug build, Vite on 1447, real keys and clicks, the real watcher):
- New note "Kestrel" with a body. Then " two" and Enter, and " three" and Enter in a row: `Inbox/Kestrel two three.md`, with typing in the body.
- Then F2 and Escape, and F2 and a click in the body followed by typing: the file stays `Kestrel two three.md`, the typing went into the body, and there is no notice and no title error.
- **Second run:** a screenshot after F2 shows the whole title selected for renaming. After Escape the title is back to normal and nothing was renamed.
- These real-app runs came before the trim line was added; that line only sets the shown text on the skip path.
- The harness was stopped afterwards, and port 1447 is closed.

### Full run

Through the gate, on the final tree:
- 137 commands, 132 exit 0. vitest: 148 files, 2253 tests.
- `test-s1208-sq`, `test:fixes` and `test-r26-fixes` pass.
- **Failures:**
  - The four known main failures: test-r27a, test-r27g, test-canvas-notes and test-math.
  - test-bases-card-links, the known intermittent one. It had the same symptom as in r6, r10 and r11: the Board view's `scrollIntoView` target was null.
- **test-bases-card-links reruns (twice, through the gate):**
  - Run 1 passed all 112 checks.
  - Run 2 timed out on a different check, "List embedded: a notice when the found note cannot be loaded" (a 3 s wait for a notice after a click on a Bases card). An earlier round's rerun log (`bcl-new-1.log`) has the same failure. It concerns Bases card opening, which this round doesn't touch, so it is logged as intermittent too.
- **The first full run, before the trim line,** failed `test:fixes` as described above. That is how the trim case was found.

## Review r13 fixes

### Should-fix: an untouched F2 title could still undo an accepted rename when the rename landed before the click away

- **Cause:** r12 compared the blurred title with the note's *current* name.
  - **The failing case:** accept B with Enter on `A.md`, then press F2 while the rename waits. The title loads and selects A.
  - If the rename lands before the click away, the focused title's `titlePath` moves to `B.md`, but the title still reads A. The blur then compared A with B, queued A against `B.md`, and renamed the note back.
  - **Reproduced** on 55051744 by the new check ("SQ India late"): the requests were A → B, then B → A.
- **Fix (`shell/pane.ts`, local to title editing):** the pane tracks whether the title was actually typed in (`titleEdited`).
  - **Set** by the title's `input` event.
  - **Cleared** by F2 / `focusTitle`, by Escape / `cancelTitle`, when render shows a new note's name, and when focus returns to a title that reads the note's name.
  - **Kept** when focus returns to a draft (the window blurred and focused again), so the draft is still asked for.
  - **A blur asks for nothing when untouched** (and not cancelled or failed), and shows the note's name as it is now. A failed name shown again with its error (`aria-invalid`) is retried as before.
  - **A typed name is always asked for,** even the note's name from before the waiting rename. This removes r12's documented limit: retyping A and pressing Enter while the tab still says A now renames B back to A, as asked, after A → B.
  - **When a confirmed move lands** (the workspace's `onMove`) while the title is focused and untouched and still reads the old name, it reads the new name. It stays fully selected if F2 left it selected; otherwise the caret goes to its end. An edited draft, its caret and its check are left alone, as before.

### Found in the real app: F2, then typing, inserted before the name (an SQ regression from r12)

- **Symptom:** checking "editing a title after F2" in the private sway, F2 then typing "Merlin four" gave `Merlin fourMerlin two three.md`.
- **Bisected on the real app with the page's own log:**
  - 3f02350f's `pane.ts` gave "Plover four.md", correct.
  - 55051744's gave "Pelican fourPelican.md", and r13 before this fix gave "Osprey fourOsprey.md".
  - A temporary on-page log, since removed, showed the sequence. The keyboard leaving and re-entering the window (each `wtype` run does this, as does switching windows) blurs the title while it stays focused. r12's unchanged-blur path then set `title.textContent` to the same name, and WebKit dropped F2's selection and put the caret at the start.
- **Fix:**
  - That path now writes the name only when the text differs (a trimmed or stale name).
  - It removes `is-renaming` only when focus really left. The commit path already did that, and otherwise a title shown only for the rename would hide while focused.
- **Check (SQ Lark):** F2, a blur with the title still focused, then real typing and Enter.
  - The name stays selected and focused, with `is-renaming`, and the typing replaces it: `SQ Lark four.md`.
  - **On 55051744:** "SQ Lark fourSQ Lark.md", with the selection empty and `is-renaming` gone.

### Checks (new)

- **SQ India late:** real Enter on " two" with the rename held 1.5 s, then real F2, then a wait until the tab says `… two.md` while the title is still focused.
  - The title reads the new name, fully selected.
  - Then a real click in the body. Only A → B was asked for. The file, tab and title are B, the body is intact, and there is no notice.
- **SQ Juliet:** Enter on " two" with the rename held. Then a real click into the title, Ctrl+A, the old name typed and Enter. Both renames were asked for, in order (A → B, B → A). The note, tab and title are A, the body is intact, and there is no notice.
- **SQ Lark:** described above.
- Hotel, India's early click, Beta's edited draft, Golf, Oscar, Lima, Tango, Romeo, both Uniform runs, Bravo and Charlie are unchanged and pass.

### Results

All through the gate:
- tsc 0.
- `test-s1208-sq` 87/87.
- With 55051744's `pane.ts` swapped in, exactly the four new checks fail (India late ×2, Lark, Juliet).

**Real app** (private headless sway, debug build, Vite on 1447, real keys and clicks, the real watcher), on the final code:
- New note "Robin" with a body, then " two" and Enter, then " three" and Enter: `Inbox/Robin two three.md`.
- **Editing after F2:** F2, "Robin four" and Enter: `Robin four.md`.
- **F2, a 2.5 s pause, then a click in the body and typing:** still `Robin four.md`, and the typing went into the body.
- **F2 then Escape:** unchanged.
- No notice and no title error. The harness was stopped, and port 1447 is closed.
- Text typed right after a title's Enter goes to the start of the body. That is the existing Enter behaviour (the caret goes to the body's start).

**Net change:** `pane.ts` +41/−9, `test-s1208-sq.mjs` +54/−1.

### Full run

Through the gate, on the final tree:
- 137 commands, 132 exit 0.
- `test-s1208-sq` (87/87), `test:fixes` and `test-r26-fixes` pass. test-bases-card-links passed this time.
- **Failures:**
  - The four known main failures: test-r27a, test-r27g, test-canvas-notes and test-math.
  - vitest: 2252 of 2253 tests passed. The one failure was the timing ceiling in `src/bases/edge.test.ts`, "sorts 10,000 rows inside the 50ms ceiling" (54 ms). That is Bases sorting, which this round doesn't touch. Rerun alone twice through the gate, it passed 7/7 both times.
