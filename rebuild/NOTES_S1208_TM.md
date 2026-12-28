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

- `src-tauri/src/index/parse.rs` (and `wikilinkTargets`) now skip fenced code in lists and quotes, but still index links inside indented code blocks and HTML blocks (documented in `fixtures/parity/links.json`).
- In Live Preview (`src/editor/livePreview.ts`), the closing fence line of a fenced code block inside a blockquote (`> \`\`\``) stays faintly visible because `decorateCodeBlock` does not strip leading `> ` markers before testing for the closing fence.
- Multi-line CommonMark link reference definitions (split across multiple lines before an indented code block) are not tracked; single-line link reference definitions are.
