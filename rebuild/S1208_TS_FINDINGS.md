# S1208 TS — reading, writing, properties and clipboard (findings)

A working day in the real Tauri app built from `rebuild/s1208-ts` (from local `main` `434a098a`), inside a private headless sway (`XDG_RUNTIME_DIR=/tmp/grove-s1208-ts-run`, `WAYLAND_DISPLAY=/tmp/grove-s1208-ts-run/wayland-1`, `HOME=/tmp/grove-s1208-ts-home`, 1600×1000). Real hover, clicks, right-clicks, drags, wheel scroll, and real keyboard typing via `scripts/ra-day/vinput.py`. Vault: `/tmp/grove-s1208-ts-vault`. "Another program" is `wl-copy` on the same private Wayland socket only.

Ranked: crash, data loss, broken daily flow, rough spot. "Fixed" means fixed on this branch and re-verified in the real Tauri app.

## Crash

None. Zero frame hitches (>50 ms) across 317 recorded real-app interactions. The log had only the pre-existing `gtk_window_set_titlebar()` warning and four missing Enchant backend plugin warnings (`aspell`, `hspell`, `nuspell`, `voikko`). Clean quit (`swaymsg kill`) and restart preserved all open tabs and saved edits. Sway, Vite, `vinput`, `wl-copy`, and the app were stopped at the end.

## Data loss

### 1. Rapid successive `Ctrl+V` pastes of copied files dropped pastes — fixed

**Steps:** put a 5 MB outside file (`file:///tmp/grove-s1208-ts-outside/clip-5m.png`) on the private Wayland clipboard (`wl-copy --type text/uri-list`), focus `ClipboardLab.md`, and press `Ctrl+V` three times rapidly (`delay 0`, `key ctrl+v ctrl+v ctrl+v`).

**Was, on `434a098a`:** only 1 of the 3 pastes landed (`![[clip-5m.png]]`); the other 2 were silently dropped with no notice and no attachments saved.

**Cause (`src/editor/clipboard.ts`):** `pendingPaste` and `pasteAction` were single scalars instead of FIFO queues, and the capture `keydown` listener zeroed both on any non-paste keydown — including bare modifier keys (`Control`, `Shift`, `Alt`, `Meta`) pressed to start the next `Ctrl+V`. When a second `grove-paste` arrived before the first `keydown` or a second `Control` keydown arrived before the first `paste` event, the native action ID was overwritten or wiped to `0` (which `outside.rs` rejects).

**Fix (`src/editor/clipboard.ts`):** keep bounded FIFO queues (`pendingPastes`, `pasteActions`, capped at 16 matching `outside.rs`'s `MOST`), ignore bare modifier keydowns so starting a subsequent `Ctrl+V` never clears an in-flight paste action, clear queues on trusted non-paste non-modifier keys and trusted `mousedown`, and shift one action per `paste` event on `document` capture cleared in a macrotask (`setTimeout(..., 0)` — not a microtask, which WebKitGTK runs between native event listeners on trusted `paste` events) so plain-text `Ctrl+V` cannot leak a stale ID to a later file paste.

**After (re-verified in the real Tauri app):** `delay 0`, `key ctrl+v ctrl+v ctrl+v` saved all three files and inserted `![[clip-5m.png]]![[clip-5m 1.png]]![[clip-5m 2.png]]`; a plain-text `Ctrl+V` followed by a copied-file `Ctrl+V` inserted `plain-first ![[clip-one 1.png]]`.

## Broken daily flow

### 2. Quick successive pastes of copied files landed out of order — fixed

Carried over from TJ (`rebuild/S1208_TJ_FINDINGS.md`).

**Steps:** put a 15 MB outside file (`file:///tmp/grove-s1208-ts-outside/clip-15m.png`) on the private Wayland clipboard (`text/uri-list`), focus `ClipboardLab.md`, hold `Ctrl`, and tap `V` twice 15 ms apart (`hold ctrl`, `key v`, `sleep 15`, `key v`, `release ctrl`).

**Was, on `434a098a`:** paste 1 reserved `clip-15m.png` and paste 2 reserved `clip-15m 1.png`, but they landed backwards in the note as `![[clip-15m 1.png]]![[clip-15m.png]]`.

**Cause (`src/editor/heldRange.ts`, `src/editorHost.ts`):** `heldRanges` always mapped collapsed held carets with `assoc = -1` (staying before any edit at that position) and marked `touched = true` on every change. When paste 1 finished first and inserted at `p`, paste 2 stayed before paste 1's embed and later inserted in front of it. The same inversion occurred when overlapping pastes replaced the same selection.

**Fix (`src/editor/heldRange.ts`, `src/editorHost.ts`):** assign each held range a monotonic sequence ID and attach its `settledRange` transaction annotation in `saveAttachments`. When an earlier held range lands, later held ranges map after its insertion (`assoc = 1`, or to the end of its replacement when overlapping) without being marked `touched`, while earlier held ranges stay before a later range's insertion (`assoc = -1`) and are marked `touched` so they do not pull the caret backwards between embeds. User typing after pastes still stays behind all pending embeds, and table padding (`input.table`) is unchanged.

**After (re-verified in the real Tauri app):** holding `Ctrl` and tapping `V` twice 15 ms apart on `clip-15m.png` landed in exact paste order `![[clip-15m.png]]![[clip-15m 1.png]]`, and rapid 3× `Ctrl+V` landed as `![[clip-5m.png]]![[clip-5m 1.png]]![[clip-5m 2.png]]`. Unit tests verify all 6 completion permutations for 3 overlapping pastes at a caret, over a selection, and with subsequent typing.

## Rough spots

### 3. Closing fence marker inside a blockquote stayed faintly visible in Live Preview and Reading view — fixed

Carried over from TM (`rebuild/S1208_TM_FINDINGS.md`).

**Steps:** open `Welcome.md` containing fenced code blocks inside blockquotes (backtick `` > ```js ``, tilde `> ~~~ts`, nested `` > > ``` ``) and inspect `.cm-codeblock` lines visually and in the DOM in both Live Preview and Reading view.

**Was, on `434a098a`:** in both Live Preview (`welcome-live.png`) and Reading view (`welcome-reading.png`), every quoted code block rendered a stray faint `` ``` `` or `~~~` on its closing fence line. Additionally, `decorateCodeBlock` hid `first.from..first.to` unconditionally, overlapping `QuoteMark` replacements and hiding the `ListMark` bullet on a fence starting on the same line as `- `.

**Cause (`src/editor/livePreview.ts`):** `decorateCodeBlock` checked `/^\s*(```|~~~)/` on the raw `last.text` without accounting for leading `> ` markers, instead of using the `FencedCode` node's own `CodeMark` children.

**Fix (`src/editor/livePreview.ts`):** use `node.getChildren("CodeMark")` to detect closed fences (so unclosed fences keep their last code line visible), hide both opening and closing fences via a shared `fenceStart` helper that includes leading fence indentation while stopping clear of container markers (`> ` hidden by `QuoteMark`, `- ` drawn by `ListMark`), and skip `cm-formatting-code-fence` marks when the block is not touched by the selection.

**After (re-verified in the real Tauri app):** screenshots (`welcome-live-fixed.png`, `welcome-reading-fixed.png`) and `.cm-codeblock` checks confirm all backtick, tilde, nested-quote, and list-in-quote closing fences are completely hidden in both Live Preview and Reading view, clicking into a quoted code block reveals its fences for editing, unclosed quoted fences keep their code line visible, and same-line list fences keep their bullet.

## Earlier recorded issues checked

- **Pasting another program's text into a property menu (TJ, fixed in TK):** already working on `434a098a`. Re-verified live in the real Tauri app with `wl-copy` (`priority: high\nsource: external\n` and `from_sidebar: ok\n`) in both the in-note Properties block and the right-sidebar File properties view; menus opened instantly and YAML properties were inserted cleanly.
- **Quick successive pastes of copied files landing out of order (TJ):** still present on `434a098a`; fixed here (finding 2, alongside finding 1 for dropped rapid `Ctrl+V` pastes).
- **Closing fence inside a blockquote staying faintly visible in Live Preview (TM):** still present on `434a098a` (in Reading view as well); fixed here (finding 3).

## Checked and fine during the working day

- **Daily notes & Calendar:** ribbon "Open today's daily note" created `Daily/2026-12-29.md` from `Templates/Daily.md` with `{{date}}` and `{{title}}` expanded and editor focused; Calendar showed dots on `2026-12-28` and `2026-12-29`, click opened `2026-12-28`, Ctrl+click opened `2026-12-29` in a new tab; clicking the date property's "Open daily note" icon opened `Daily/2026-12-28.md`.
- **Reading view & Live Preview switching (`LongRead.md`, `Welcome.md`):** `Ctrl+E` preserved scroll position (`Section 8` stayed at `y=162 → 155 → 163`), `PageDown`/`PageUp` returned to exact scroll offset (`2930 → 3812 → 2930`), drag-select + `Ctrl+C` in Reading view copied `Section 8` without Markdown markers, hover-only code Copy button appeared (`opacity: 1`) and copied code, `Ctrl+hover` link preview appeared, and task checkboxes toggled in Reading view.
- **Properties:** inline editing, multiline `wl-copy` paste into a text value flattened cleanly onto one line, switching notes mid-property-edit committed the draft without data loss (`commitPropertyDraft`), `Add file property` worked on a frontmatter-less note (`NoProps.md`), drag-reordering rows by icon rewrote YAML cleanly, hover-only fold chevron appeared on hover (`opacity: 0 → 1`) and collapsed/expanded, and All properties / File properties sidebars stayed in sync.
- **Clipboard:** plain text, HTML-to-Markdown conversion, URL-over-selection wrapping (`Ctrl+V` and context-menu `Paste`), PNG image paste (`wl-copy --type image/png`), and context-menu notice for copied files (`Copied files are pasted with Ctrl + V.`).
