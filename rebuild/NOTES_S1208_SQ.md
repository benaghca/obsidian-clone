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
