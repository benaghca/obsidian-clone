# S1208 TS notes: reading, writing, properties and clipboard

Branch `rebuild/s1208-ts`, from local `main` `434a098a`. The ranked findings from the real-app working day are in `S1208_TS_FINDINGS.md`.

## What changed

| What | Files | Details |
|---|---|---|
| Preserve rapid successive copied-file `Ctrl+V` pastes | `rebuild/app/src/editor/clipboard.ts` | Replaced the single-scalar `pendingPaste` / `pasteAction` variables with bounded FIFO queues (`PASTE_QUEUE_MAX = 16`, matching `outside.rs`'s `MOST`). Ignored bare modifier keydowns (`Control`, `Shift`, `Alt`, `Meta`) so pressing `Ctrl` for a second `Ctrl+V` does not wipe an in-flight paste action, while still clearing queues on trusted non-paste non-modifier keys and trusted `mousedown`. Consumed one action per `paste` event on `document` capture cleared in a macrotask (`setTimeout(..., 0)` — not `queueMicrotask`, which WebKitGTK runs between native event listeners on trusted `paste` events) so plain-text `Ctrl+V` cannot leak a stale action ID to a subsequent file paste. |
| Keep quick successive attachment pastes in paste order | `rebuild/app/src/editor/heldRange.ts`, `rebuild/app/src/editorHost.ts` | Assigned each held range a monotonic sequence ID and exported `annotation` (`settledRange.of(id)`) on the `holdRange` handle, attached by `saveAttachments`. When an earlier held range lands, later held ranges map after its insertion (`assoc = 1`, or to `editedEnd` when overlapping a replaced selection) without being marked `touched`, while earlier held ranges stay before a later range's insertion (`assoc = -1`) and are marked `touched` so they do not pull the caret backwards between embeds. Typing after pasting still remains behind all pending embeds, and `input.table` padding behavior is unchanged. |
| Hide closing fence markers inside blockquotes and preserve list bullets on same-line fences | `rebuild/app/src/editor/livePreview.ts` | Used `node.getChildren("CodeMark")` in `decorateCodeBlock` to detect closed fences (so unclosed fences never hide their last code line). Replaced `first.from..first.to` and the raw `/^\s*(```|~~~)/` closing-line regex with a shared `fenceStart` helper that hides leading fence indentation while stopping clear of container markers (`> ` hidden by `QuoteMark`, `- ` drawn by `ListMark`), eliminating overlapping replace ranges and stray faint `` ``` `` / `~~~` markers in both Live Preview and Reading view. Skipped `cm-formatting-code-fence` marks on `CodeMark` / `CodeInfo` when the block is not touched by the selection. |
| Regression tests and headless Chromium script | `rebuild/app/src/editor/heldRange.test.ts`, `rebuild/app/src/editor/livePreview.test.ts`, `rebuild/app/scripts/test-s1208-ts.mjs`, `rebuild/app/package.json` | Added unit regressions covering all 6 completion orders of 3 overlapping held pastes (collapsed caret, selection replacement, subsequent typing, `touched` semantics, and selection-end adjacency) and fenced code blocks inside single/tilde/nested/trailing-space/list-in-quote/quote-in-list blockquotes, unclosed quote fences, and same-line list fences. Added `scripts/test-s1208-ts.mjs` to `npm test`. |

No Rust changes, no new crates or npm packages, no Obsidian/Excalidraw code or assets. Files remain in Obsidian formats. Menus and popovers remain instant.

## Decisions

- **Keep `holdRange().take()` return shape unchanged.** Putting `annotation` on the handle returned by `holdRange` rather than on the object returned by `take()` keeps all existing `heldRange` callers and tests backwards-compatible while letting `saveAttachments` tag its paste transaction cleanly.
- **Clear `currentPasteAction` via macrotask, not microtask.** During real-app re-verification in WebKitGTK, a `queueMicrotask` scheduled in the `document` capture `paste` listener ran between the `document` capture listener and `EditorView`'s `paste` listener (per the HTML spec microtask checkpoint after each native event listener unwinds), zeroing out `currentPasteAction` before `copiedFiles()` read it. Using `setTimeout(..., 0)` (cancelled on the next `paste` or queue clear) stays live across the entire synchronous `paste` dispatch while still expiring immediately after plain-text pastes.
- **Use Lezer's `CodeMark` children instead of regex-stripping `> ` in `decorateCodeBlock`.** Relying on the parser's own opening/closing `CodeMark` nodes handles single quotes, nested quotes, tilde fences, trailing spaces, list-in-quote, quote-in-list, and unclosed fences uniformly without overlapping `QuoteMark` or `ListMark` decorations.

## Before / after verification

- **Pre-fix reproduction on `434a098a` (via `gheavy`, before editing production code):**
  - `src/editor/heldRange.test.ts`: **FAIL** — received `'![[c.png]]![[b.png]]![[a.png]]X'`, expected `'![[a.png]]![[b.png]]![[c.png]]X'`.
  - `src/editor/livePreview.test.ts`: **FAIL** — received `['Top', '', '', 'const a = 1;', '```']`, expected closing line `''`.
  - `scripts/test-s1208-ts.mjs`: **FAIL** — `mockPastesAt` received `[0,0,0]` instead of `[201,202,203]` and overlapping embeds landed backwards.
- **Post-fix verification (all run offline, one at a time, through `~/workspaces/remote/bc-share/grove-1208/gheavy`):**
  - `git diff --check 434a098a`: **PASS**.
  - `npx tsc --noEmit`: **PASS**.
  - Focused Vitest (`heldRange.test.ts`, `livePreview.test.ts`, `clipboard.test.ts`, `outsideFiles.test.ts`): **4 files passed, 39 tests passed**.
  - Full Vitest (`npx vitest run`): **177/178 passed (3,362/3,363)** on the full run; the single load timing flake in `src/editor/config.test.ts` (`Enter with several carets keeps a nonbreaking space at every one of them`) passed **20/20** when rerun alone through `gheavy`.
  - Full `npm test` + `posttest` (all node unit tests, all 14 scripts between `vitest` and `test-canvas-navigation.mjs`, and all 143 remaining scripts including `scripts/test-s1208-ts.mjs`): **every script passed except the two documented pre-existing TP failures on `main`** (`scripts/test-canvas-navigation.mjs`: `Shift+1 fits the focused canvas`; `scripts/test-ra-day.mjs`: `a canvas opened in the active pane takes the keyboard`).
  - Restored all tracked screenshots/fixtures rewritten by the full test run (`git checkout -- rebuild/round*-shots`).

## Real Tauri app working day

- Built `/mnt/build/cargo/grove-s1208-ts/debug/grove` (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-ts cargo build --offline`).
- Ran inside a private headless sway (`XDG_RUNTIME_DIR=/tmp/grove-s1208-ts-run`, `WAYLAND_DISPLAY=/tmp/grove-s1208-ts-run/wayland-1`, `HOME=/tmp/grove-s1208-ts-home`, 1600×1000, vault `/tmp/grove-s1208-ts-vault`). Never touched the real display. Stopped sway, Vite, `vinput`, `wl-copy`, and Grove when finished.
- **Baseline day on `434a098a`:** 317 recorded interactions, **0 frame hitches (>50 ms)**, zero crashes. Confirmed property menu Paste from `wl-copy` already worked in both the note Properties block and File properties sidebar; reproduced dropped rapid `Ctrl+V` copied-file pastes (`1/3` landed), backwards overlapping 15 MB copied-file pastes (`![[clip-15m 1.png]]![[clip-15m.png]]`), and visible closing fences inside backtick/tilde/nested blockquotes in both Live Preview and Reading view. Exercised daily notes + Calendar, `LongRead.md` Live Preview ↔ Reading view switching and scroll stability, drag-select copy, hover-only fold chevrons and code copy buttons, `Ctrl+hover` link previews, property editing/drag-reorder/draft commit, and clean quit + restart.
- **Post-fix live re-verification in the real Tauri app:**
  - `Welcome.md` quoted backtick, tilde, and nested-quote closing fences completely hidden in both Live Preview (`welcome-live-fixed.png`) and Reading view (`welcome-reading-fixed.png`).
  - `ClipboardLab.md`: plain-text `Ctrl+V` followed by copied-file `Ctrl+V` landed `plain-first ![[clip-one 1.png]]`; rapid 3× `Ctrl+V` (`delay 0`) on 5 MB file landed all three in order `![[clip-5m.png]]![[clip-5m 1.png]]![[clip-5m 2.png]]`; holding `Ctrl` and tapping `V` twice 15 ms apart on 15 MB file landed in order `![[clip-15m.png]]![[clip-15m 1.png]]`.

## Size (against `434a098a`, excluding task brief, findings, and notes)

- 8 files changed: **439 insertions, 25 deletions (net +414 lines)**.
  - Production code (`clipboard.ts`, `heldRange.ts`, `livePreview.ts`, `editorHost.ts`): +82 / -21 (**+61 net lines**).
  - Tests & script (`heldRange.test.ts`, `livePreview.test.ts`, `scripts/test-s1208-ts.mjs`, `package.json`): +357 / -4 (**+353 net lines**).

## Known gaps

- Property menu `Paste` remains intentionally disabled in Reading view (guarded by `pasteStillApplies` and asserted by `scripts/test-s1208-tk.mjs`), even though direct property editing is allowed in Reading view.
- `scripts/test-canvas-navigation.mjs` (`Shift+1 fits the focused canvas`) and `scripts/test-ra-day.mjs` (`a canvas opened in the active pane takes the keyboard`) remain pre-existing failures on `main` addressed by parallel round TP.
