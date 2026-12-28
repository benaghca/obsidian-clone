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
| The ask includes boards | `links/update.ts` | every `.canvas` and `.excalidraw` is counted with the notes. Decline writes nothing. Accept writes through the versioned retarget path |
| Live canvas | `canvas/view.ts`, `canvas/cards.ts`, `canvas/pending.ts` | the open card, including an editor that is mid-typing, takes the new link. Undo of typing reapplies the link move. The echo matches a base staged before the write |
| Live drawing | `drawing/view.ts`, `drawing/editor.ts`, `drawing/history.ts`, `drawing/scene.ts`, `drawing/pending.ts` | text elements, an open textarea, and undo/redo records take the new link. A clean scene keeps its source bytes. A dirty scene is armed again after the echo drops the pending save |
| File cards stay their own path | `fileOps.ts` | `writeRetargeted` is the same versioned write file cards use, with an optional stage callback. Declining links does not skip a file card |

No new crates or packages. Files stay in Obsidian's formats (JSON Canvas, and the drawing JSON Grove already stores). Menus were left instant; nothing was given an open animation.

## Decisions

- **Splice, do not re-serialize.** `rewriteFields` walks the JSON the way file cards do, decodes one string, runs `rewriteLinks` on that Markdown, and splices `JSON.stringify` of the new link text back between the quotes. A BOM, the indent, key order, `\uXXXX` and every other escape stay. Invalid JSON and a file with no `[[` and no `](` return null. Group labels, edge labels and a rectangle's text are not text cards.
- **Same rules as a note.** Aliases, headings, blocks, embeds, relative and shortest paths, and links inside inline or fenced code follow `rewriteLinks`. The card's path is the file the link resolves from. A second pass is a no-op.
- **The ask is one question.** A drawing stores the link in `text` and again in `originalText`, so both count. The day was 7 links in 4 files: Welcome, Beta (two live links; the fence stays), the canvas card (two; the fence stays), and the drawing's two fields. Decline returns before any board write.
- **File cards are not gated by the answer.** They already move in `followBoardMove` / `queueBoards`. Link updates are a second change function. The browser script declines and still sees the file card retargeted.
- **Echo.** A link-only disk write is not a file-card move, so `filePathMoves` does not treat it as ours, and `replace()` would clear undo. The canvas base is set to the spliced disk text before `writeVaultNote`. A drawing pushes that text into `ours` the same way. The open view is updated after the write succeeds, including when the disk text was already current. A failed canvas write restores the previous base. Dirty canvas text is spliced in the view; the bytes written are `change(disk)`, not the dirty buffer.
- **Undo.** Canvas `follow` pushes the change onto `moves` and does not clear the step stack. `stepText` reapplies later moves, so Ctrl+Z of typing restores the typed-away characters and keeps the new link. Drawing `rewriteText` patches `text` and `originalText` on every undo and redo record and on a gesture that is still open. `editor.reset()` is not used.
- **Open editors.** The canvas card editor dispatches the new card text with `externalCardText`, so the listener updates `node.text` and does not checkpoint or reformat the board. If the user has typed further, `change.markdown` rewrites that buffer. A drawing textarea is rewritten in place; the element being edited is skipped and its raw fields follow the textarea. A pointerdown outside the card still closes the editor, which is why a tree right-click does not leave it open.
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

Source and tests against fe275965, not counting this file, the findings or the task brief: 28 files, 1131 lines added, 51 removed.

A folder move that contains a canvas reads `linkStyle` before the rename. `saveBoundary.test.ts` gives its workspace the same default Workspace already has, so that read does not throw.

Chromium 159 reports a specified `flex-end` as the computed value `flow-end`, and `flex-start` as `flow-start`. The status bar and the empty-tab pills still use those specified values. `test-r27a.mjs` and `test-r27g.mjs` accept the computed name as well as the specified one. The geometry checks are unchanged.

`drawing/scene.test.ts` asked a 5,000-element parse to finish in 25 ms. Alone it does. In the full vitest run the median was 26.5 ms while `JSON.parse` of the same text was 20.8 ms, so the flat ceiling failed a correct parse. The ceiling is 40 ms. The check that the parse stays within a small factor of `JSON.parse` is unchanged.

`test-canvas-notes.mjs` loaded `@codemirror/view` from its dist file. That file imports `@codemirror/state` by a bare name, which the page cannot resolve. The script now imports `EditorView` from `canvas/note.ts`, the same module the card editor is built with.

KaTeX's stylesheet points at font files under `node_modules`. This worktree's `node_modules` is a symlink into another tree, outside Vite's default allow list, so those `/@fs/` URLs were 403 and `test-math.mjs` saw the faces fail to load. The same failure is on fe275965 with this symlink. Putting that tree on `server.fs.allow` serves the fonts, and it also makes one frame of the 10,000-row base scroll miss a 25 ms ceiling. The dev server reads the woff2 files itself and leaves the allow list at its default. The release bundle is unchanged: it still ships only the woff2 files.

With the fonts actually loading, `test-reading.mjs` scrolled to the end of the note and the first text in the pane was the `$$` line a math block replaces. A coordinate query on that line can come back empty while the frames that draw it have a position. The test uses the first drawn frame in that mode. The hold is unchanged: every drawn frame still has to stay with that position.

`test-ra-day.mjs` stops on "the same line changed on both sides keeps the typed line whole". The disk is the outside line (`- one, done`) and the typed `- one and two` is not there. The same check fails on fe275965, with this round's files put aside. It is not from the link splice.

A canvas that already has an unsaved edit does not get the link splice written over the disk copy. That write would point the pending save at the spliced disk, the save would then treat the real disk as someone else's board, and the unsaved move would be dropped. The link goes into the unsaved text, and that save writes the move and the link together. File cards still retarget on their own write. `test-s1208-sk.mjs` turns `alwaysUpdateLinks` on, so the text card's `[[Ref note]]` follows the rename as well as the file card.

## Left for later

See the end of the findings. The day did not add one. The limits of this splice are indented code, HTML blocks, a drawing `text` that splits `[[` across lines, and a canvas save that overlaps the staged base.

## Fix r2

- A clean canvas takes the versioned disk text through `boardChanged` before staging the link write. Each failed attempt rolls back its own staged base. `saveBarrier.test.ts` checks that an external card move survives the next local save, even when the other writer already updated the link.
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
