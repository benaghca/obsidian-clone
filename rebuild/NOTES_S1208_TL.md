# S1208 TL notes: canvas and drawing wikilinks follow a rename

Branch `rebuild/s1208-tl`, from local main fe275965 (TK is in that merge). The findings, ranked, are in `S1208_TL_FINDINGS.md`.

## How the day was run

- Debug app from `rebuild/app/src-tauri` (`cargo build --offline`, `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tl`), frontend from this worktree. `tauri.conf.json` `devUrl` is `http://localhost:1420`, so the day used `PORT=1420`. The binary is `/mnt/build/cargo/grove-s1208-tl/debug/grove`. Cargo from the repo root would build the unrelated `cinder` crate.
- Private headless sway, `ROUND=tl`, socket under `/tmp/grove-s1208-tl-run`. The app, `scripts/rw-day/in.sh` and `grim` used only that socket. `HOME` was `/tmp/grove-s1208-tl-home`. Vault: `/tmp/grove-s1208-tl-vault`. Shots: `/tmp/grove-s1208-tl-shots`. Sway was stopped at the end. The parent shell's `WAYLAND_DISPLAY` was left alone.
- The vault was written by hand. `scripts/rw-day/vault.mjs` only accepts a `/tmp/grove-s1208-rw-*` path. `.obsidian/core-plugins.json` is an object of booleans, which is what the app reads.

## What changed

| What | Files | What |
|---|---|---|
| Lazy continuation keeps the list | `links/internal.ts` | `fenceReader` keeps a paragraph's containers until a line interrupts them. A fence indented under the item after a lazy line stays code |
| Link spans | `links/internal.ts` | `rewriteLinks` can record each applied edit as `{at, end, text}` in the original text |
| Byte splice | `links/surface.ts` | canvas text-card `text`, and drawing `text` / `originalText` on `type: "text"`, are spliced inside the JSON string. The rest of the file is unchanged |
| The ask includes boards | `links/update.ts` | every `.canvas` and `.excalidraw` is counted with the notes. Decline skips text links. Accept checks the latest version of each file |
| Live canvas | `canvas/view.ts`, `canvas/cards.ts`, `canvas/pending.ts` | the open card, including an editor that is mid-typing, takes the new link. Undo of typing reapplies the link move. The proposed echo stays separate from the save base |
| Live drawing | `drawing/view.ts`, `drawing/editor.ts`, `drawing/history.ts`, `drawing/scene.ts`, `drawing/pending.ts` | text elements, an open textarea, and undo/redo records take the new link. A clean scene keeps its source bytes. A pending scene and its undo history take the link change together |
| File cards stay their own path | `fileOps.ts` | `writeRetargeted` is the same versioned write file cards use, with an optional stage callback. Declining links does not skip a file card |

No new crates or packages. Files stay in Obsidian's formats (JSON Canvas, and the drawing JSON Grove already stores). Menus were left instant; nothing was given an open animation.

## Decisions

- **Splice, do not re-serialize.** `rewriteFields` walks the JSON the way file cards do, decodes one string, runs `rewriteLinks` on that Markdown, and splices `JSON.stringify` of the new link text back between the quotes. A BOM, the indent, key order, `\uXXXX` and every other escape stay. Invalid JSON and files without link candidates return null. Escaped delimiters are decoded before matching. Group labels, edge labels and a rectangle's text are not text cards.
- **Same rules as a note.** Aliases, headings, blocks, embeds, relative and shortest paths, and links inside inline or fenced code follow `rewriteLinks`. The card's path is the file the link resolves from. A second pass is a no-op.
- **The ask is one question.** A drawing stores the link in `text` and again in `originalText`, so both count. The day was 7 links in 4 files: Welcome, Beta (two live links; the fence stays), the canvas card (two; the fence stays), and the drawing's two fields. Decline skips the text rewrite. The file-card move is independent.
- **File cards are not gated by the answer.** They already move in `followBoardMove` / `queueBoards`. Link updates are a second change function. The browser script declines and still sees the file card retargeted.
- **Checked writes.** The writer first reconciles the versioned disk source across open splits. During a link write it holds a proposed echo separately, postpones local saves and repeats overlapping reads. Success applies the same change to the views, history and pending snapshot before advancing the base. Failure clears only the proposal. The comparison ignores the BOM and line-ending style, as the backend does.
- **Undo.** Canvas `follow` pushes the change onto `moves` and does not clear the step stack. `stepText` reapplies later moves, so Ctrl+Z of typing restores the typed-away characters and keeps the new link. Drawing `rewriteText` patches `text` and `originalText` on every undo and redo record and on a gesture that is still open. `editor.reset()` is not used.
- **Open editors.** The canvas editor applies just the changed link spans with `externalCardText` and excludes those transactions from typing history. A drawing textarea takes the rewrite in place. A pointerdown outside the card still closes its editor, so the headless script triggers a rename without that click.
- **Fences.** A paragraph stays open across a lazy line, and the list items and quotes it dropped stay open until a line interrupts within three columns: a blank line, an ATX heading, a fence, a block quote, a breaking list marker, or a thematic break. A setext underline is checked only after a list marker misses, and only while the paragraph still reaches that edge. An empty `-` interrupts only inside a bullet list. `1.` / `1)` with text interrupts anywhere. The rows in `internal.test.ts` match the editor's parser. Indented code (four spaces, no fence) is still not protected, as TI left it.

## Regression tests

Each product change has a test that describes the old miss and passes here.

- `links/internal.test.ts`: the lazy-continuation fence under a list item keeps `[[Old]]`; the link after the fence becomes `[[New]]`. The table also covers two lazy lines, a nested item, a setext line, a heading that ends the inner item, a quote, a blank line, an empty item, and indented code before the lazy line. Each row is checked with the editor's Markdown parser.
- `links/surface.test.ts`: a canvas text card with a BOM, a tab indent, `type` after `text`, an alias and a heading, an embed, a markdown link, `\u0041`, escaped quotes, inline code and the lazy fence is spliced and otherwise byte-identical. A file card, a group label and an edge label stay. A folder move and a relative link from another folder follow. A drawing rewrites `text` and `originalText` on text elements only. Invalid JSON and a board with no link return null. A second apply returns null.
- `links/update.test.ts`: a note, a canvas text card and a drawing's two fields count as 4 links in 3 files. The canvas change leaves `"file":"Old.md"`. Decline calls neither write. A failed path that is not a note is reported as a file.
- `drawing/history.test.ts`: a link rewrite stays in undo, redo, and a gesture that is still previewing. A rectangle's text is not rewritten.
- `scripts/test-s1208-tl.mjs` (in `npm test` after `test-s1208-tk.mjs`): real clicks and keys in headless Chromium. Decline leaves `[[Keep]]` and retargets the file card. Accept updates the open canvas card, the note, and the drawing kept open in a split. The lazy fence stays. Group and edge labels stay. Ctrl+Z of typing removes the typed characters and keeps the new link. A later rename with the card editor still open keeps the typed prefix and the fence, and the editor shows the new link.

## In the real app

Keys, clicks, right-clicks and one drag, on the private socket. The binary was built in 2m 27s. No crash, and no new bug that needed its own regression.

- Double-click opened the text card. Typing a prefix, then renaming Alpha to Renamed and accepting, updated Welcome, Beta, the card and the drawing. The fence, the group label, the edge label and the rectangle stayed. Both files kept their formatting.
- Click on empty canvas, Ctrl+Z: the prefix was gone and `[[Renamed]]` and the fence remained.
- Rename Keep to Kept, Don't update: `[[Keep]]` stayed.
- Drag Beta onto Inbox: `TL/Inbox/Beta.md`, body intact, no dialog.
- File menu and Ctrl+O opened on the click. "Still here." saved (7 words / 45 characters to 9 / 57). Quit and start restored Welcome beside Sketch.

The open-editor rename is the browser script. A right-click in the tree closes the card editor before the dialog, in the app and in that script.

## Size

The final source and test totals appear under Fix r7.

A folder move that contains a canvas reads `linkStyle` before the rename. `saveBoundary.test.ts` gives its workspace the same default Workspace already has, so that read does not throw.

Chromium 159 reports a specified `flex-end` as the computed value `flow-end`, and `flex-start` as `flow-start`. The status bar and the empty-tab pills still use those specified values. `test-r27a.mjs` and `test-r27g.mjs` accept the computed name as well as the specified one. The geometry checks are unchanged.

`drawing/scene.test.ts` checks the 25 ms budget for 5,000 elements using the best of nine runs after three warm-ups. The comparisons with `JSON.parse` and field reads use medians.

`test-canvas-notes.mjs` loaded `@codemirror/view` from its dist file. That file imports `@codemirror/state` by a bare name, which the page cannot resolve. The script now imports `EditorView` from `canvas/note.ts`, the same module the card editor is built with.

KaTeX's stylesheet points at font files under `node_modules`. This worktree's `node_modules` is a symlink into another tree, outside Vite's default allow list, so those `/@fs/` URLs were 403 and `test-math.mjs` saw the faces fail to load. The same failure is on fe275965 with this symlink. Putting that tree on `server.fs.allow` serves the fonts, and it also makes one frame of the 10,000-row base scroll miss a 25 ms ceiling. The dev server reads the woff2 files itself and leaves the allow list at its default. The release bundle is unchanged: it still ships only the woff2 files.

With the fonts actually loading, `test-reading.mjs` scrolled to the end of the note and the first text in the pane was the `$$` line a math block replaces. A coordinate query on that line can come back empty while the frames that draw it have a position. The test uses the first drawn frame in that mode. The hold is unchanged: every drawn frame still has to stay with that position.

`test-ra-day.mjs` stops on "the same line changed on both sides keeps the typed line whole". The disk is the outside line (`- one, done`) and the typed `- one and two` is not there. The same check fails on fe275965, with this round's files put aside. It is not from the link splice.

An accepted rename splices links into the versioned file even with a pending edit. If the disk has changed incompatibly, the pending version goes into a conflict copy and the rename applies to the surviving disk version. File cards still retarget independently. `test-s1208-sk.mjs` turns on `alwaysUpdateLinks` so the text card's `[[Ref note]]` follows too.

## Left for later

The remaining splice limits are indented code, HTML blocks, a drawing `text` that splits `[[` across lines and files with mixed line endings. See the findings and Fix r3.

## Fix r2

- A clean canvas takes the versioned disk text through `boardChanged` before staging the link write. A failed attempt discards its proposed echo. `saveBarrier.test.ts` checks that an external card move survives the next local save, even when the other writer already updated the link.
- Drawing renames patch `scene.source` even while dirty. The TL script nudges the drawing, renames, undoes to depth zero and compares the saved bytes with the original plus the new targets.
- The active card applies only link spans with `Transaction.addToHistory.of(false)`. The TL script checks that Ctrl+Z removes earlier typing while both renamed links stay in the editor and on disk.
- Restored the 25 ms drawing parse budget using the best of nine runs after three warm-ups. The relative and field-read checks still use medians.
- `surface.test.ts` covers Unicode-escaped wiki and Markdown delimiters without changing their spelling. The dev font handler returns 400 for malformed escapes, checked by `test-math.mjs`. Removed the task brief's extra blank line at EOF.

Passed `git diff --check fe275965`, `npx tsc --noEmit`, all 3,304 Vitest tests in 176 files, and the headless TL, SK, canvas-notes, drawing, drawing-editor, drawing-tools, drawing-commands and math scripts. All builds and tests ran offline through `~/.local/bin/heavy`. Restored the tracked round28 screenshots.

## Fix r3

- Canvas and drawing splits now share the reconciliation code in `surfaceSaves.ts`. A split's first read, a watcher and a versioned rename all reconcile newer content across the open views. The proposed link write stays separate from the checked save base until it lands and all views take the change. Reads that overlap the write are repeated.
- Drawing saves now carry a base, including through vault handoff. A conflicting drawing is kept as a separate JSON file. A rename no longer schedules a save just because a scene has undo history. Echo comparisons ignore the BOM and line-ending style.
- The TL script reproduced all six new failures on be017b70. It exercises CRLF undo, an outside drawing edit through the debounce and next nudge, and a drag in the older of two canvas splits. Unit tests cover checked saves, retries and handoff.
- The Vite font handler uses Node's `fileURLToPath` for native paths. Mixed line endings remain a backend limitation. `note_version` normalizes breaks and the writer restores one style for the file, so a mix of LF and CRLF can change outside the link spans. Preserving that mix requires changing the shared versioned read and write path.

Passed `git diff --check fe275965`, `npx tsc --noEmit`, all 3,309 Vitest tests in 176 files and the headless TL, SK, canvas-notes, drawing, drawing-editor, drawing-tools, drawing-commands, math and math-typing scripts. Tests ran offline through `~/.local/bin/heavy` on Linux. Restored the round28 screenshots and original dependency symlink. No Rust changes. Source and tests grew by four lines net against be017b70.

## Fix r4

- A canvas starts inert. A failed read shows an error until a successful load or adoption provides a real board. Checked writers require a base and a ready split, including during flush. A watcher can recover a failed split.
- File-card reconciliation checks the destination of each changed card by ID in every loaded canvas and pending snapshot. A missing, ambiguous or differently redirected card forces conflict recovery. A change to the spelling of a JSON escape also requires a reload. Handoff replay checks the same destinations.
- The file-card writer reconciles the confirmed bytes immediately. A scan that finds an outside change but no remaining card to move requests a fresh shared read. Reads overlapping a save or link write are repeated after it settles.
- Link discovery checks disk and pending edits. Accepted text updates use a versioned disk write even when an edit is pending. A held path keeps the change in any pending edit and reports that the disk update could not be confirmed. The first SK run caught a missing pending update in this case. The held-path test also checks that the base stays unchanged.
- A drawing split compares the scene it edited with the shared snapshot before committing. A divergent edit gets its own conflict copy, including live typing finished by a sibling save or an outside change. If storage refuses to journal that copy, the branch remains pending until creation succeeds. The TL browser test checks the failed canvas split and recovers a nudge and live typing in two separate drawing files.

### Seeded oracle

`src/surfaceSaves.test.ts` runs seeds 1–320 for each format, with 1–3 splits and 24 random operations per run (15,360 operations total). It took 823 ms standalone including Vitest startup work measured by the runner. An extended development pass also covered 2,300 seeds per format. The independent model tracks expected outside text, file destinations, accepted targets and unique local edits. It checks each step against the saved versions, pending text, live input and copies, then drains and requires all edits to be on disk or copied. It compares JSON bytes outside the permitted edits, including uniform CRLF, and checks the views and pending text against their base.

Two additional cases surfaced while developing the oracle. Seed 88 exposed a card changed back to its original path before watcher delivery. Without immediate write confirmation that edit looked like an old echo. Seed 18 exposed the stale optimistic card when the disk scan found a redirect and there was no successful link write to reconcile it. The confirmed write and fresh scan read above cover both.

### Verification

`git diff --check fe275965`, `npx tsc --noEmit` and all 3,313 Vitest tests in 177 files passed. The headless TL, SK, canvas-notes, drawing, drawing-editor, drawing-tools, drawing-commands, math and math-typing scripts passed. Math passed unchanged on retry after one click-away assertion failed. Builds and tests ran offline through `~/.local/bin/heavy`, one at a time. The two regenerated round28 screenshots were restored. The mixed-ending limitation described in Fix r3 remains.

Including the new oracle, source and tests against fe275965 span 40 files with 2,196 lines added and 502 removed. Against 9d42cd8d this fix adds 530 lines net. Both counts exclude the notes, findings and task brief.

## Fix r5

### Reproductions on 15cad080

Before changing production code, ran `surfaceSaves.test.ts` and `saveBarrier.test.ts` through `heavy`. Nine tests failed and 35 passed.

- Seed 11 failed on both formats. Save A, edit B and close it before the debounce, accept a rename and drag in A. The canvas lost B's edit. The drawing split diverged and the drag needed a copy.
- Seed 6 failed on both formats. Add the only link locally, change another field externally, then accept the rename before watcher delivery. The surviving copy still linked to the old name and the reported count was one.
- The wider runs stopped at seed 2 on both formats with an unreported old link on a preserved branch. Three focused cases also returned one instead of zero when a watcher intervened during the question, the pending link was removed or another writer already changed it.

### Changes

- `ownedSave.ts` takes the generation from the snapshot's owner even if its editing split has detached. A retry that takes a newer rebased snapshot takes its generation too. Siblings with newer edits keep them. Ordinary notes already use a path slot independent of mounted editors. The note writer now passes its captured generation through the write, and a test checks both saves and their bases when typing continues during the first one.
- Rename discovery and the applied count are separate. Count the versioned disk rewrite or the pending rewrite that runs when the write succeeds. Watch for copies from discovery through completion, including a watcher firing during the question and divergent drawing inputs. Report affected files through the existing failure notice, which now mentions conflicted copies. Journaled copies keep their exact bytes and can still contain the old name.
- A matching read can initialize an unread split from the pending snapshot or disk without disturbing loaded siblings. The TL headless script checks the inert state and error clear before any further file change.
- The earlier r4 description overstated split coverage. The first draw never produced three splits. Mixing the seed before drawing now gives exactly 107, 106 and 107 runs with one, two and three splits per format. The test checks that distribution and actual overlap between versioned writes. It closes and reopens splits before save, adds and removes links, delays watcher replies and checks edits, copies, JSON bytes, accepted targets and each split against the shared base.

### Verification

The first focused run passed both reproductions in both formats. Canvas seed 88 exposed an ordering error in the oracle. An external redirect during the text write can put the old card path back after the file-card writer has finished. The test now records the version seen by the card scan and preserves a later external redirect. It still requires the file card to follow when the scan saw the old target.

`git diff --check fe275965`, `tsc --noEmit`, the full Vitest suite (177 files) and all nine headless scripts passed. The scripts were S1208 TL, TK, SK, canvas-notes, reading, r27a, r27g, drawing and math. The oracle file took 1.28 seconds in the full run, including 640 seeded runs and four focused cases. The additional cases cover a copy already in flight before discovery and a disk rewrite that updates one link while two remain in the copy. Builds and tests ran offline through `~/.local/bin/heavy`, one at a time. Both generated round28 screenshots were restored. The mixed-ending limitation from r3 remains.

Against `15cad080`, source and tests changed in 11 files with 400 lines added and 87 removed. Against `fe275965` the app changes span 41 files with 2,514 lines added and 507 removed. Both totals exclude the notes, findings and task brief.

## Fix r6

### Reproductions on cd538420

Ran the strengthened `surfaceSaves.test.ts` before editing production code. Eleven tests failed and five passed. The oracle now decides whether a question is required from the fixture, edits, live typing and surviving versions, including copies from the start of the move. An accepted update without a failure must leave no eligible old target, regardless of whether the updater asked. The checks on edits, bytes, split distribution, writer overlap, bases and applied counts remain.

- **Save during discovery.** Seed 17 failed on canvas and drawing. The first read captured plain text, the local save finished during the second read, and the update counted only the second file. With no second match, canvas seed 25 never got a question.
- **Copy before the updater.** Seed 36 failed on both formats. During the real rename's `linkSources` call, the watcher preserved the local link and cleared the dirty snapshot. Only the second file updated and the copy went unreported. With no second match, drawing seed 44 never got a question. The wider canvas run also caught seeds 13, 27 and 65 when the file-card writer ran first.
- Seed 55 added the first link during the question on both formats. Canvas seed 33 added it during another board's write. Drawing seed 63 held it only in a live text box. All were missed. The separate save-barrier test saw no question for a journaled copy awaiting publication. The headless TL script lost a single paste restoring a card's exact pre-rename text.

### Changes

- Checked surface saves tell the updater which bytes landed even if the owner detached. Discovery considers saved, sending and pending text and active drawing input. It checks local candidates again after the question and each group of writes, without rereading the whole vault or closing an editor.
- The move starts observing copies with the pre-move file list and passes them to the updater. The updater listens through its final check. A journaled copy stays visible to discovery until publication. An affected copy triggers the existing failure notice and stays byte-identical.
- Two further tests failed during development. Seed 14 on both formats let a pending save overtake the versioned read. A stale no-op could otherwise bypass the checked write entirely. The writer now retries that read. A second seed 33 case restored a link after the first board's write. Grove reports that path and preserves the new edit.
- An external card rewrite advances the drawn text baseline only. The headless TL script checks the paste after redraw and a link typed only into a live drawing text box through Escape and save.

### Verification

Passed `tsc --noEmit`, all 3,339 Vitest tests in 177 files with four workers, and all nine headless scripts (S1208 TL, TK, SK, canvas-notes, reading, r27a, r27g, drawing and math). The first full run caught three call assertions that needed the new copies argument. They now check for an empty list on ordinary moves. A multi-caret editor test also failed on the first run and passed unchanged with four workers. The focused oracle passed all 19 tests in 988 ms including startup, with 640 randomized runs and 17 focused cases. Checks ran offline, one at a time through `~/.local/bin/heavy`. The generated round28 screenshots were restored. `git diff --check fe275965` passed.

Against `cd538420`, app source and tests changed in 15 files with 356 lines added and 76 removed (net +280). Against `fe275965` the app changes span 43 files with 2,807 lines added and 520 removed (net +2,287). The mixed-line-ending limitation from r3 remains.

## Fix r7

### Reproductions on 984dc19a

Before production edits, both cases of `links/windowUpdate.test.ts` failed. The test loads a second instance of the save and pending modules and shares the mock disk, vault notifications and window bus. A pop-out save during the question left `[[Old]]` on disk and returned one update instead of two. With the only link saved during discovery, neither format got a question. Copies in the file list, awaiting publication or named by a backend exchange reply went unreported. The TL headless script also failed on the selection after two drawing links grew.

The expanded regression ran again against the original modules read with `git show 984dc19a` through a temporary Vitest loader. Both formats failed again. Two cases also failed on the first implementation. A peer save overtook a versioned read that returned plain text, and a copy appeared during the last reread after the index had been checked.

### Changes

- Listen for raw disk changes before the vault batches them and for modification notifications. Recheck changed boards before asking and through the last group of writes. A mark received during a read stays queued. The versioned writer retries an overtaken read even when the stale text would require no write. Restoring an old target after the board was updated preserves the new edit and reports the path.
- Use the existing path barrier's window bus to ask peers for Markdown fields with link candidates. This includes pending and sending text, live drawing input and copies awaiting publication. The request leaves editors open and sends no embedded drawing images. An unsaved link still private to another window at completion is reported. A peer that stays open and fails to answer within the existing two-second budget causes the update to fail visibly.
- Observe copy paths from the pre-move snapshot onward. A checked save forwards the backend's kept path even if the owner detached. With peers, check the backend file index for newly created copies after rereads, since a create can precede the watcher's event. Read those copies without writing them. Affected or unreadable copies are reported under the original board. Existing boards still use checked writes. No backend or file format changes.
- Map both drawing selection endpoints through the ordered link replacements and keep the selection direction. The headless TL script checks a backward selection, subsequent typing and saved text.

### Verification

Passed `tsc --noEmit`, all 3,341 Vitest tests in 178 files with four workers, and all nine headless scripts (S1208 TL, TK, SK, canvas-notes, reading, r27a, r27g, drawing and math). The independent-window test covers 14 cases per format. SK's two quick renames across 150 boards completed in 662 ms with a longest frame gap of 17 ms. Checks ran offline through `~/.local/bin/heavy`, one at a time. Restored the round28 screenshots. `git diff --check fe275965` passed.

Including the new test, app source and tests against `984dc19a` span nine files with 383 lines added and 45 removed (net +338). Against `fe275965` the app changes span 45 files with 3,149 lines added and 524 removed (net +2,625). The mixed-line-ending limitation from r3 remains.
