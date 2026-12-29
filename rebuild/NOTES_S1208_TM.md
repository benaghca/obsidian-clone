# S1208 TM notes: keep wikilinks inside indented code and HTML blocks on rename

Branch `rebuild/s1208-tm`, from local main `2124a550` (TL is in that merge). The ranked findings from the real-app working day are in `S1208_TM_FINDINGS.md`.

## What changed

| What | Files | Details |
|---|---|---|
| Indented code and CommonMark HTML blocks in link rewriter | `rebuild/app/src/links/internal.ts` | Replaced `fenceReader` with `markdownBlockReader` (exported for reuse). Skips indented code blocks (4+ columns past container edge when no paragraph is open, at top level, in lists including empty items and wide markers, and in blockquotes) and all 7 CommonMark 0.31.2 HTML block types (types 1–6 interrupt paragraphs/lazy continuations; type 7 does not; types 1–5 end on closing token in container content; types 6–7 end on blank line; all close when enclosing list/quote closes). Tracks `blankFirst` on empty list items, thematic break precedence over bullet markers (`- - -`), non-interrupting list markers (`2. item`), and single-line link reference definitions. Canvas text cards and drawing text elements inherit this automatically through `surface.ts` → `rewriteLinks`. |
| Frontmatter boundary for Markdown block reader | `rebuild/app/src/links/yamlText.ts`, `rebuild/app/src/links/internal.ts` | Exported `frontmatterClose(lines)` and skipped feeding YAML frontmatter lines (`0..frontEnd`) into `markdownBlockReader`, so 4-space YAML indents still update via `yamlTexts` and `<div>` / `` ``` `` inside YAML values cannot leak into the Markdown body. |
| Rust backlink index + TS parity for fences in lists and quotes | `rebuild/app/src-tauri/src/index/parse.rs`, `rebuild/app/src/shell/linksTags.ts`, `rebuild/app/fixtures/parity/links.json` | Replaced top-level-only `fence_open`/`fence_close` in `parse_note` with a container-aware `FenceReader` (gated by a fast `content.contains("```") \|\| content.contains("~~~")` check so plain notes pay zero cost, and skipping frontmatter lines). Updated `wikilinkTargets` to use `markdownBlockReader({ indented: false, html: false })` and added 4 list/quote fence parity cases to `fixtures/parity/links.json`. |
| Regression tests and headless Chromium script | `rebuild/app/src/links/internal.test.ts`, `rebuild/app/src/links/surface.test.ts`, `rebuild/app/src-tauri/src/index/tests.rs`, `rebuild/app/scripts/test-s1208-tm.mjs`, `rebuild/app/package.json` | Added unit tests covering indented code (top-level, lists, nested lists, ordered lists, empty items, quotes, paragraph continuation, tabs/mixed tabs), HTML block types 1–7, inline HTML, YAML frontmatter interaction, canvas text cards, drawing text elements, and Rust backlinks in list/quote fences. Added `scripts/test-s1208-tm.mjs` to `npm test`. |

No new crates or npm packages. Files stay in Obsidian formats (Markdown, YAML frontmatter, JSON Canvas, Excalidraw JSON). Menus and prompts remain instant.

## Decisions

- **Extend the existing CommonMark line reader instead of pulling Lezer into `links/internal.ts`.** `internal.ts` stays DOM- and CodeMirror-free, fast across vault-wide renames, and aware of YAML frontmatter. It also avoids three `@lezer/markdown` quirks discovered during testing (Type 7 missing `\/?`, Type 4 uppercase-only `[A-Z]`, and `HTMLBlock` matching `EmptyLine` / `/>/` against raw lines with `>` markers). All remaining Lezer-compatible cases (in spaces, tabs, and mixed space+tab forms) are cross-checked directly against `markdownLanguage.parser` in `internal.test.ts`.
- **Keep `markdownBlockReader` options for `wikilinkTargets` parity.** `fixtures/parity/links.json` documents indented code and single-line HTML comments as known gaps for both `wikilinkTargets` and `parse_note`, while TL specifically flagged fenced code inside lists and quotes in the Rust backlink index. Keeping `parse_note` and `wikilinkTargets` aligned on fenced code in lists/quotes closes TL's note cleanly with a fast path (`!contains("```") && !contains("~~~")`) and zero parity breakage.
- **Skip YAML frontmatter lines in the Markdown block reader.** YAML commonly indents lists or nested keys by 4 spaces and may contain literal `"<div>"` or `` "```" `` strings. Keeping lines `0..frontmatterClose(lines)` out of `markdownBlockReader` lets `yamlTexts`/`toYaml` handle frontmatter links while starting Markdown block state cleanly on the first body line.

## Before / after verification

- **Pre-fix reproduction on `2124a550`:** ran the new regressions in `src/links/internal.test.ts` and `src/links/surface.test.ts` through `gheavy` before editing production code — 4 tests failed (rewriting `    [[Old]]`, `\t[[Old#^blk]]`, list-nested `      ![[Old]]`, `<div>`, `<pre>`, and `<!-- -->` links in notes, canvas cards, and drawings).
- **Post-fix verification (all run offline, one at a time, through `~/workspaces/remote/bc-share/grove-1208/gheavy`):**
  - `git diff --check 2124a550`: PASS
  - `npx tsc --noEmit`: PASS
  - Full Vitest (`npx vitest run`): **178 files passed, 3,350 tests passed** (15.51s)
  - Headless Chromium scripts: `test-s1208-tm.mjs`, `test-s1208-tl.mjs`, `test-s1208-tk.mjs`, `test-s1208-ti.mjs`, `test-s1208-sk.mjs`, `test-links-embeds-edge.mjs`, `test-links-embeds-edge-browser.mjs`, `test-table-links.mjs`, `test-relative-links.mjs` — all PASS
  - Rust tests (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tm cargo test --offline index::`): **93 passed, 0 failed** (17.49s), including `parity` and `skips_fenced_code_inside_lists_and_quotes_for_backlinks`
  - Rust debug build (`cargo build --offline`): built `/mnt/build/cargo/grove-s1208-tm/debug/grove` cleanly

## Real Tauri app working day

- Built `/mnt/build/cargo/grove-s1208-tm/debug/grove` (`cargo build --offline`, `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tm`).
- Ran inside a private headless sway (`ROUND=tm`, `PORT=1420`, socket `/tmp/grove-s1208-tm-run/wayland-1`, `HOME=/tmp/grove-s1208-tm-home`, vault `/tmp/grove-s1208-tm-vault`, shots `/tmp/grove-s1208-tm-shots`). Never touched Chris's real Wayland display. Stopped sway, Vite, `vinput`, and the app afterward.
- Exercised real hover, clicks, right-clicks, drag-and-drop, and typing:
  - Verified Backlinks pane on `TM/Alpha.md` showed `15 backlinks` and excluded fenced links in lists and blockquotes in `Welcome.md`.
  - Opened `TM/Sketch.excalidraw` and `TM/Board.canvas` in a right split; double-clicked the canvas text card and typed `Day `.
  - Renamed `TM/Solo.md` → `SoloRenamed.md`: no link-update dialog appeared and `TM/CodeOnly.md` stayed untouched.
  - Renamed `TM/Alpha.md` → `Beta.md`: dialog asked `"Update 14 links in 4 files to point at the new name?"`; accepting updated all 14 live links across `Welcome.md`, `TM/Guide.md`, `TM/Board.canvas`, and `TM/Sketch.excalidraw` while preserving every link/embed inside indented code, HTML blocks, fenced code, edge labels, and shapes.
  - Undid `Day ` in `Board.canvas` (`Ctrl+Z`), nudged + undid in `Sketch.excalidraw`, declined `Keep` → `Kept`, dragged `TM/Guide.md` into `TM/Archive`, switched to `Welcome` via `Ctrl+O`, typed `Working day finished.` (`33` → `36` words), quit cleanly, and restarted to verify state persisted.

## Size (against `2124a550`, excluding task brief, findings, and notes)

- 10 files changed: **964 insertions, 81 deletions (net +883 lines)**.
  - Production code (`internal.ts`, `yamlText.ts`, `linksTags.ts`, `parse.rs`): +486 / -70 (+416 net).
  - Tests & fixtures (`internal.test.ts`, `surface.test.ts`, `index/tests.rs`, `fixtures/parity/links.json`, `scripts/test-s1208-tm.mjs`, `package.json`): +478 / -11 (+467 net).

## Known gaps

- `src-tauri/src/index/parse.rs` (and `wikilinkTargets`) now skip fenced code in lists and quotes (including blockquote tabs and single-line link reference definitions), but still index links inside indented code blocks and HTML blocks (documented in `fixtures/parity/links.json`).
- In Live Preview (`src/editor/livePreview.ts`), the closing fence line of a fenced code block inside a blockquote (`> \`\`\``) stays faintly visible because `decorateCodeBlock` does not strip leading `> ` markers before testing for the closing fence.
- `@lezer/markdown` ignores a tab after `>` when opening a blockquote (`isBlockquote`) and consumes all columns of a tab after `>` when continuing one (`DefaultSkipMarkup[Type.Blockquote]`), so Live Preview can still style `> Introduction\n>\n>\t  [[Note]]` as a link even though CommonMark 0.31.2 treats it as indented code and our rewriter preserves it.
- Multi-line CommonMark link reference definitions (split across multiple lines before an indented code block) are not tracked; single-line link reference definitions are.

## Fix r2

Addresses the independent review in `REVIEW_TM_r1.md` (1 SHOULD-FIX and all 3 NITs).

### What changed

| Item | Files | Details |
|---|---|---|
| SHOULD-FIX: Preserve unused tab columns after blockquote `>` padding | `rebuild/app/src/links/internal.ts`, `rebuild/app/src-tauri/src/index/parse.rs` | Replaced `takeQuote` / `take_quote`'s full-tab consumption with `advanceTo(line, i, c, c + 1)` / `advance_to(line, i, c, c + 1)` for both opening and continuing blockquotes. After `>`, at most one column of optional space is consumed, leaving remaining tab columns in place for content indentation (e.g. `>\t  [[Old]]` = 2 leftover tab columns + 2 spaces = 4 columns of indented code) and nested list/fence alignment per CommonMark 0.31.2. |
| NIT 1: Challenge protected links on move across all three surfaces | `rebuild/app/scripts/test-s1208-tm.mjs` | Added the reviewer's blockquote-tab continuation case (`> Introduction`, `>`, `>\t  [[Target]]`, `>\t [[Target]]`) to `Notes.md`, `Board.canvas`, and `Sketch.excalidraw`, and seeded protected references to `Renamed` (4-space indented code, `> MoveCheck\n>\n>\t  [[Renamed]]`, and `<div>`/`<pre>` HTML blocks) across all three surfaces before dragging `TM/Renamed.md` into `TM/Archive`, verifying all three afterward. |
| NIT 2: Rust/TS fence parity after link reference definitions | `rebuild/app/src-tauri/src/index/parse.rs`, `rebuild/app/fixtures/parity/links.json` | Added `is_link_ref` in `parse.rs` matching TS `LINK_REF` so single-line link reference definitions do not open a lazy paragraph before a list-indented fence. Added 3 shared parity cases to `fixtures/parity/links.json` (blockquote-tab list fence, 4-column blockquote-tab closing fence, and link-ref before lazy line + fence). |
| NIT 3: Bound repeated bullet thematic-break scanning to O(n) | `rebuild/app/src/links/internal.ts`, `rebuild/app/src-tauri/src/index/parse.rs` | Replaced per-iteration suffix rescans with `thematicEnd` / `thematic_end` plus `(failCh, failAt)` memoization inside `open`, so repeated bullet markers like `"- ".repeat(4000) + "[[Old]]"` inspect each byte at most once. |
| Regressions | `rebuild/app/src/links/internal.test.ts`, `rebuild/app/src/links/surface.test.ts`, `rebuild/app/src-tauri/src/index/tests.rs` | Added regressions for the reviewer's blockquote-tab continuation case in notes, canvas cards, and drawing text, column-offset blockquote tabs, 4-column closing fences, link-ref parity, and 4,000-deep bullet lines. Moved the two TK r4 `>\t` list-fence cases from the Lezer-cross-checked table to the CommonMark 0.31.2 block (updating expected line 4 from `> [[Old]]` to `> [[New]]` to match CommonMark rather than Lezer's tab bug), and checked `>\t-` tab variations for CommonMark column-equivalence. |

### Pre-fix reproduction on `858e8ad0` and post-fix verification

- **Pre-fix on `858e8ad0` (before editing production code, run via `gheavy`):**
  - Focused Vitest (`internal.test.ts`, `surface.test.ts`, `parity.test.ts`): **4 failed** — `internal.test.ts` rewrote `>\t  [[Old]] ![[Old#^blk]] [md](Dir/Old.md)` (`count: 5` instead of `2`); `surface.test.ts` rewrote `>\t  [[Old]]` inside canvas card and drawing text; `parity.test.ts` failed both blockquote-tab `links.json` cases (`[]` vs `["Yes"]`, `["No"]` vs `["Yes"]`).
  - Rust tests (`cargo test --offline -- blockquote_tabs_link_refs_and_deep_bullets_stay_accurate_and_fast parity`): **2 failed** — `blockquote_tabs_link_refs_and_deep_bullets_stay_accurate_and_fast` got `[("Deep.md", 1), ("Tabs.md", 3)]` instead of `[("Deep.md", 1), ("Tabs.md", 5), ("Tabs.md", 9)]`; `index::parity::corpus` failed all 3 new `links.json` cases.
- **Post-fix (all run offline, one at a time, through `~/workspaces/remote/bc-share/grove-1208/gheavy`):**
  - Focused Vitest (`internal.test.ts`, `surface.test.ts`, `parity.test.ts`): **3 files passed, 516 tests passed** (199ms).
  - `npx tsc --noEmit`: PASS.
  - Rust index tests (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tm cargo test --offline index::`): **94 passed, 0 failed** (4 ignored benchmarks, 17.19s), including `index::parity::corpus` and `blockquote_tabs_link_refs_and_deep_bullets_stay_accurate_and_fast`.
  - Full Vitest (`npx vitest run`): **178 files passed, 3,354 tests passed**.
  - Full `npm test`: passed all unit tests (Vitest 178/178, 3,354/3,354) and early browser scripts up to `scripts/test-canvas-navigation.mjs`, which failed on a pre-existing `Shift+1 fits the focused canvas` focus/timing assertion (also reproduced when rerun alone; unrelated to links/parsing). Tracked `rebuild/round23-shots/grove-canvas.png` restored via `git checkout --`.
  - Affected headless Chromium scripts (all PASS): `test-s1208-tm.mjs`, `test-s1208-tl.mjs`, `test-s1208-tk.mjs`, `test-s1208-ti.mjs`, `test-s1208-sk.mjs`, `test-links-embeds-edge.mjs`, `test-links-embeds-edge-browser.mjs`, `test-table-links.mjs`, `test-relative-links.mjs`, `test-property-links.mjs`.
  - `git diff --check 2124a550`: PASS.

### Real Tauri app check (Fix r2)

- Rebuilt `/mnt/build/cargo/grove-s1208-tm/debug/grove` (`cargo build --offline`, `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tm`).
- Ran inside a fresh private headless sway (`WAYLAND_DISPLAY=/tmp/grove-s1208-tm-r2-run/wayland-1`, `VAULT=/tmp/grove-s1208-tm-r2-vault`, 1600×1000, never touching Chris's real display).
- Verified Backlinks on `TM/Alpha.md` showed `5 backlinks` (skipping list fence and `>\t[[Alpha]]` in `> - item` tab fence, while including `> [[Alpha]]` after that fence exits and `    [[Alpha]]` after `- [ref]: /url` + `lazy`).
- Opened `TM/Board.canvas` and `TM/Sketch.excalidraw` side by side (context menus opened instantly), renamed `TM/Alpha.md` → `Beta.md` (`"Update 11 links in 3 files to point at the new name?"`), accepted **Update**, and verified all 11 live links updated while `>\t  [[Alpha]]`, 4-space indented code, and HTML blocks stayed untouched across all three files (keeping indent-2 canvas JSON and single-line drawing JSON).
- Dragged `TM/Beta.md` into `TM/Archive` with `newLinkFormat: "relative"`, verifying live links updated to `TM/Archive/Beta` / `Archive/Beta` across `Welcome.md`, `TM/Board.canvas`, and `TM/Sketch.excalidraw` while protected `[[Beta]]` in `    [[Beta]]`, `> MoveCheck\n>\n>\t  [[Beta]]`, and `<div>`/`<pre>` stayed unchanged.
- Switched to `Welcome` via `Ctrl+O`, typed `Fix r2 verified.`, confirmed disk save, closed cleanly via `swaymsg kill` (no crashes), and stopped sway, Vite, `vinput`, and the app.

### Size (Fix r2)

- Fix r2 alone (against `858e8ad0`, excluding notes/findings): **7 files changed, 372 insertions, 54 deletions (net +318 lines)** (`internal.ts` +37/-20, `parse.rs` +140/-19, tests/fixtures/script +195/-15).
- Cumulative against `2124a550` (excluding task brief, notes, and findings): **10 files changed, 1,306 insertions, 105 deletions (net +1,201 lines)**.

## Fix r3

Addresses the independent review in `REVIEW_TM_r2.md` (1 SHOULD-FIX swept across the whole CommonMark container/lazy/indented-code boundary class in both TS and Rust, plus all 3 NITs).

### What changed

| Item | Files | Details |
|---|---|---|
| SHOULD-FIX (class sweep): Enforce CommonMark 0.31.2 container, quote, list, lazy-continuation, and indented-code boundaries in both TS and Rust | `rebuild/app/src/links/internal.ts`, `rebuild/app/src-tauri/src/index/parse.rs` | Enforced the 0–3 column container boundary on **both** opening and continuing blockquotes (fixing `> Introduction\n>\n    > [[Old]]` and tab/nested-quote/list-nested-quote variants, as well as fenced blocks inside quotes closed by 4-column-indented `>`). Tightened lazy-continuation list interruption to check only the exact failed container `boxes[matched.n]` and require matching list delimiter (`-`/`+`/`*`/`.`/`)`) for sibling items (so non-interrupting markers like `2. lazy` or empty `-` after a dropped quote, or `+` / `2)` after a mismatched list, stay lazy per CommonMark 5.2–5.3; also handles leading-zero `01.` start=1). Tightened closing code fence trailing whitespace to ASCII spaces/tabs only per CommonMark 4.5. |
| NIT 3: Linear `matchPrefix` whitespace scanning for deep list continuations | `rebuild/app/src/links/internal.ts`, `rebuild/app/src-tauri/src/index/parse.rs` | Replaced per-item `indentOf`/`indent_of` rescans in `matchPrefix`/`match_prefix` with single-pass `scanSpace`/`scan_space` cached per quote segment, making deep nested list continuations strictly O(n) in both TS and Rust. |
| NIT 1: Exercise `FenceReader` in Rust deep-bullet performance test | `rebuild/app/src-tauri/src/index/tests.rs` | Added a fenced block and an 8,000-space deep list continuation line to `Deep.md` in `blockquote_tabs_link_refs_and_deep_bullets_stay_accurate_and_fast` so `has_fence` is true and `FenceReader` actually scans both the 4,000 bullets and the deep continuation line (and added the same deep continuation line in `internal.test.ts`). |
| NIT 2: Retain generated tab/mixed variations wherever `vary()` produces tabs | `rebuild/app/src/links/internal.test.ts` | Replaced the `/^[ \t]/` pre-guard with checking whether `vary()` actually produced tabs (restoring tab/mixed coverage for `quote then list`, `quote, list, quote`, and `indented code inside a blockquote`), tracking whether `bump()` ran so column-preserving `>\t` variants check CommonMark column-equivalence while bumped rows still cross-check `@lezer/markdown`. |
| Shared parity regressions + Chromium end-to-end coverage | `rebuild/app/src/links/surface.test.ts`, `rebuild/app/fixtures/parity/links.json`, `rebuild/app/scripts/test-s1208-tm.mjs` | Added one shared CommonMark boundary parity regression in `surface.test.ts` exercising 7 variant groups (4-space/tab/space+tab before and after `>`, opening and continuation lines, nested quotes, nested quotes+lists, lazy continuations, and quote-fence closure) identically across notes (`rewriteLinks`), canvas text cards (`surfaceChange("canvas", ...)`), and drawing text (`surfaceChange("drawing", ...)`). Added 6 matching TS/Rust parity cases to `fixtures/parity/links.json`, and added `QuoteGap` / `MoveGap` (`    > [[Target]]`, `    > [[Renamed]]`) across all three surfaces in `scripts/test-s1208-tm.mjs`. |

### Pre-fix reproduction on `2ab15a23` and post-fix verification

- **Pre-fix on `2ab15a23` (before editing production code, run via `gheavy`):**
  - Focused Vitest (`internal.test.ts`, `surface.test.ts`, `parity.test.ts`): **7 failed** — `surface.test.ts` rewrote `    > [[Old]]` to `    > [[New]]` after `> Introduction\n>`; `parity.test.ts` failed all 5 new `links.json` cases (`four spaces before quote marker...` got `[]` vs `["Yes"]`, `tab before quote marker...` got `[]` vs `["Yes"]`, `nested quote fence...` got `["No", "Yes2"]` vs `["Yes1", "Yes2"]`, `list-nested quote fence...` got `[]` vs `["Yes1", "Yes2"]`, `non-interrupting list markers...` got `[]` vs `["Yes1", "Yes2", "Yes3", "Yes4"]`).
  - Rust tests (`cargo test --offline -- index::parity::corpus index::tests::blockquote_tabs_link_refs_and_deep_bullets_stay_accurate_and_fast`): **1 failed** — `index::parity::corpus` failed the exact same 5 new `links.json` cases with identical mismatches.
- **Post-fix (all run offline, one at a time, through `~/workspaces/remote/bc-share/grove-1208/gheavy`):**
  - Focused Vitest (`internal.test.ts`, `surface.test.ts`, `parity.test.ts`): **3 files passed, 523 tests passed** (205ms).
  - `npx tsc --noEmit`: PASS.
  - Rust index tests (`CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tm cargo test --offline index::`): **94 passed, 0 failed** (4 ignored benchmarks, 17.29s), including `index::parity::corpus` and `blockquote_tabs_link_refs_and_deep_bullets_stay_accurate_and_fast`.
  - Full Vitest (`npx vitest run`): **178 files passed, 3,361 tests passed**.
  - Full `npm test`: passed all unit tests (Vitest 178/178, 3,361/3,361) and early browser scripts up to the pre-existing `scripts/test-canvas-navigation.mjs` `Shift+1 fits the focused canvas` focus/timing failure (unrelated to links/parsing, as noted in `REVIEW_TM_r2.md`). Restored tracked `rebuild/round23-shots/grove-canvas.png` via `git checkout --`.
  - Affected headless Chromium scripts (all PASS): `test-s1208-tm.mjs` (22 live links across Notes.md, Board.canvas, Sketch.excalidraw on rename + drag-move), `test-s1208-tl.mjs`, `test-s1208-tk.mjs`, `test-s1208-ti.mjs`, `test-s1208-sk.mjs`, `test-links-embeds-edge.mjs`, `test-links-embeds-edge-browser.mjs`, `test-table-links.mjs`, `test-relative-links.mjs`, `test-property-links.mjs`.
  - `git diff --check 2124a550`: PASS.

### Real Tauri app check (Fix r3)

- Rebuilt `/mnt/build/cargo/grove-s1208-tm/debug/grove` (`cargo build --offline`, `CARGO_TARGET_DIR=/mnt/build/cargo/grove-s1208-tm`).
- Ran inside a fresh private headless sway (`XDG_RUNTIME_DIR=/tmp/grove-s1208-tm-r3-run`, `WAYLAND_DISPLAY=wayland-1`, `VAULT=/tmp/grove-s1208-tm-r3-vault`, 1600×1000, never touching Chris's real display), driven with real Wayland virtual-pointer hover/clicks/right-clicks/drag (`zwlr_virtual_pointer_v1`) and real keyboard typing (`wtype`).
- Verified Backlinks on `TM/Alpha.md` showed `10 backlinks` (skipping `> [[Alpha]]` inside the quote fence while including `> [[Alpha]]` after `    > not quote` closed that fence and `    [[Alpha]]` in the lazy continuation after `> 1. item` / `2. lazy`).
- Opened `TM/Board.canvas` and `TM/Sketch.excalidraw` side by side (context menus opened instantly), renamed `TM/Alpha.md` → `Beta.md` (`"Update 13 links in 3 files to point at the new name?"`), clicked **Update**, and verified on disk and visually that live links updated across `Welcome.md`, `TM/Board.canvas`, and `TM/Sketch.excalidraw` while `    > [[Alpha]]`, `>\t  [[Alpha]]`, fenced `> [[Alpha]]`, and `<div>\n[[Alpha]]\n</div>` stayed untouched (preserving indent-2 `.canvas` JSON and single-line `.excalidraw` JSON).
- Dragged `TM/Beta.md` onto `TM/Archive` with `newLinkFormat: "relative"`, verified live links updated to `TM/Archive/Beta` / `Archive/Beta` across all three files while `> MoveGap\n>\n    > [[Beta]]` stayed untouched.
- Pressed `Ctrl+O` → `Welcome` (Quick Switcher), clicked the left split (`TM/Archive/Beta.md`), typed `Fix r3 verified.`, quit cleanly via `swaymsg kill`, restarted Grove to confirm `Fix r3 verified.` and open splits persisted (`8 backlinks`, `7 words / 47 characters`, zero crashes), and stopped sway, Vite, and the app.

### Size (Fix r3)

- Fix r3 alone (against `2ab15a23`, excluding notes/findings): **7 files changed, 464 insertions, 220 deletions (net +244 lines)** (`internal.ts` +100/-98 = +2 net, `parse.rs` +86/-98 = -12 net, tests/fixtures/script +278/-24).
- Cumulative against `2124a550` (excluding task brief, notes, and findings): **10 files changed, 1,629 insertions, 184 deletions (net +1,445 lines)**.
