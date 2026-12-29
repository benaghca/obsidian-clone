# S1208 TM — indented code and HTML blocks keep their link text on rename

A working day in the real Tauri app built from this branch, inside a private headless sway (`ROUND=tm`, its own Wayland socket `/tmp/grove-s1208-tm-run/wayland-1`, 1600×1000). Real hover, clicks, right-clicks, one drag, and real typing. Vault: `/tmp/grove-s1208-tm-vault`. Weighted on rename, move, indented code blocks, HTML blocks, fenced code in lists and quotes, canvas, and drawing. This closes the gaps TL carried over from TI: wikilinks and embeds inside indented code blocks and CommonMark HTML blocks were still rewritten on rename, and the Rust backlink index still counted links inside fenced code inside lists and blockquotes.

Ranked: crash, data loss, broken daily flow, rough spot. "Fixed" means fixed on this branch. Obsidian was not run beside Grove. What an earlier round says Obsidian does is quoted from that round.

## Crash

None. The log has the same four missing-backend Enchant warnings (`aspell`, `hspell`, `nuspell`, `voikko`) and the GTK title-bar warning already noted in TL. The window stayed up across the whole working day, a clean quit (`session.sh quit`), and a restart. Sway, Vite, `vinput`, and the app were stopped at the end.

## Data loss

None observed during the working day. Unsaved typing in a canvas text card survived the rename, Ctrl+Z removed only the typing while keeping the renamed links and the untouched code/HTML blocks, drawing nudge + Ctrl+Z restored the original one-line JSON with the renamed link, declining a rename left the wikilink untouched, and quit + restart preserved the typed line and open split.

### 1. Indented code blocks and HTML blocks had wikilinks and embeds rewritten on rename — fixed

Carried over from TI and TL. **Steps:** `Welcome.md`, `TM/Guide.md`, `TM/Board.canvas`, and `TM/Sketch.excalidraw` contain live links to `TM/Alpha.md` (with aliases, `#Details`, `#^key`, Markdown links, embeds, YAML frontmatter with 4-space indentation, paragraph continuation indented 4 spaces, 5-space continuation under a `- item`, a live link between blank lines inside `<div>\n\n[[Alpha]]\n\n</div>`, and inline `<span>[[Alpha]]</span>`) alongside links and embeds inside 4-space indented code, list-nested 6-space indented code, `<pre>`, `<div>`, `<!-- -->`, `<span class="box">`, and fenced code inside lists and quotes. `TM/CodeOnly.md` mentions `TM/Solo.md` only inside indented code and a `<div>` HTML block.

**Was, on `2124a550`:** renaming a note rewrote wikilinks, embeds, and Markdown links inside indented code blocks and HTML blocks in notes, canvas text cards, and drawing text elements, and prompted to update files whose only mentions were in code or HTML blocks.

**After (including Fix r2 and Fix r3):**
- Renaming `TM/Solo.md` to `SoloRenamed.md` completed with **no** "Update links?" dialog; `TM/CodeOnly.md` stayed byte-identical.
- Renaming `TM/Alpha.md` to `Beta.md` opened the dialog counting only live links (14 links in 4 files in the r1 vault; 11 links in 3 files in the r2 vault; 13 links in 3 files in the r3 vault adding 4-space quote continuations `> Introduction\n>\n    > [[Alpha]]\n[[Alpha]]`, quote fences closed by `    > not quote`, and lazy continuations after `> 1. item\n2. lazy`).
- Clicking **Update** rewrote every live link (shortest paths, relative paths, aliases, headings, block refs, embeds, Markdown links, 4-space frontmatter list item, 4-space paragraph continuation, 5-space list line, `>\t [[Alpha]]` 3-column blockquote tab line, `> [[Alpha]]` after a 4-space `>` closes a quote fence, lazy-continuation links across dropped quotes/mismatched lists, `<div>\n\n[[Beta]]\n\n</div>`, inline `<span>[[Beta]]</span>`, canvas file card `TM/Beta.md`, drawing `text`/`originalText`) and left every link and embed inside indented code (top-level, in lists, in quotes, in blockquote-tab continuations `>\t  [[Alpha]]`, and in 4-space/tab-indented `    > [[Alpha]]` continuations), HTML blocks (`<pre>`, `<div>`, `<!-- -->`, standalone `<span class="box">`), fenced code, edge labels, and shape text untouched.
- Dragging `TM/Beta.md` into `TM/Archive` with `newLinkFormat: "relative"` updated live links across `Welcome.md`, `TM/Board.canvas`, and `TM/Sketch.excalidraw` while leaving protected `[[Beta]]` references inside 4-space indented code, `> MoveCheck\n>\n>\t  [[Beta]]`, `> MoveGap\n>\n    > [[Beta]]`, and `<div>`/`<pre>` untouched across all three surfaces.
- Both JSON files kept their formatting (`Board.canvas` indent-2 JSON; `Sketch.excalidraw` single-line JSON). (`links/internal.ts`, `links/yamlText.ts`, `links/surface.ts`)

### 2. Rust backlink index counted links in fenced code inside lists and blockquotes — fixed

Carried over from TI and TL. **Steps:** `Welcome.md` contains `[[Alpha]]` inside a list-nested code fence (`- item\n    \`\`\`\n    [[Alpha]]\n    \`\`\``), inside a blockquote fence (`> \`\`\`\n> [[Alpha]]\n> \`\`\``), inside a blockquote-tab list fence (`> - item\n>\t\`\`\`\n>\t[[Alpha]]\n> [[Alpha]]`), and after a single-line link reference definition (`- [ref]: /url\nlazy\n    \`\`\`\n    [[Alpha]]\n    \`\`\``). Open `TM/Alpha.md` and open the Backlinks pane from the status bar.

**Was, on `2124a550`:** `src-tauri/src/index/parse.rs` tracked only top-level 0–3 space fences, so fenced lines inside lists and blockquotes appeared as linked mentions in Backlinks (17 backlinks instead of 15 in r1). On `858e8ad0`, `take_quote` also consumed all columns of a tab after `>` and `parse.rs` did not recognize single-line link reference definitions.

**After (including Fix r2 and Fix r3):** `parse_note` (`src-tauri/src/index/parse.rs`) and `wikilinkTargets` (`src/shell/linksTags.ts`) both skip fences inside lists, blockquotes, blockquote-tab continuations, and lazy continuations, enforce the CommonMark 3-column container boundary on both opening and continuing blockquotes, match sibling list delimiters for lazy continuations, agree on single-line link reference definitions, scan deep bullets and deep list continuations in O(n), and stay aligned under `fixtures/parity/links.json`. In the r3 real-app check, `TM/Alpha.md` reported `10 backlinks` (skipping `> [[Alpha]]` inside the quote fence while indexing `> [[Alpha]]` after `    > not quote` closed that fence and `    [[Alpha]]` in the lazy continuation after `> 1. item` / `2. lazy`).

## Broken daily flow

None found during the working day.

### 3. Canvas text card edit, rename, and undo — checked

**Steps:** open `TM/Sketch.excalidraw`, right-click `TM/Board.canvas` → **Open to the right**, hover the text card, double-click `Hello`, press `Home`, type `Day `, accept `Alpha` → `Beta`, click empty canvas, press `Ctrl+Z`.

`Day Hello` saved before the rename. Accepting `Alpha` → `Beta` updated the open card and open drawing in place. `Ctrl+Z` removed `Day ` while keeping `[[Beta]]`, `live [[Beta#Details|shown]] ![[Beta#^key]]`, the list-indented `![[Alpha]]`, the `<div>` block, and the `<!-- -->` comment.

### 4. Drawing nudge and undo — checked

**Steps:** click `Sketch`, press `Ctrl+A`, press `Right` (`x: 40` → `41`), then press `Ctrl+Z`.

`Sketch.excalidraw` returned to the original single-line JSON bytes with `x: 40`, `[[Beta|sketch]]`, and `[[Alpha]]` still intact inside indented code and `<pre>`.

### 5. Declined rename — checked

**Steps:** right-click `TM/Keep.md` → **Rename...** → type `Kept` + `Enter` → click **Don't update**.

`TM/Kept.md` still contains `See [[Keep]] here.`

### 6. File tree drag move — checked

**Steps:** drag `TM/Guide.md` onto `TM/Archive`.

The file moved to `TM/Archive/Guide.md` with its frontmatter, live links, indented code blocks, and HTML blocks intact.

### 7. Menus, Quick Switcher, typing, quit and restart — checked

**Steps:** right-click items in the file tree, press `Ctrl+O`, type `Welcome` + `Enter`, move to the end of `Welcome.md`, type `Working day finished.`, quit via `session.sh quit`, restart via `session.sh app`.

Context menus and `Ctrl+O` opened immediately with no animation delay. Word count updated from `33 words / 279 characters` to `36 words / 298 characters`. After quit and restart, `Welcome` reopened beside `Board` with `Working day finished.` saved and word count still `36 words / 298 characters`.

## Rough spots

- **Closing fence marker inside a blockquote stays faintly visible in Live Preview.** In `Welcome.md` (`> \`\`\`\n> [[Alpha]] (fenced in quote)\n> \`\`\``), `decorateCodeBlock` in `src/editor/livePreview.ts` checks `/^\s*(```|~~~)/` on the last line without stripping leading `> ` quote markers, so the closing ` ``` ` renders faintly below the quoted code line instead of hiding. Visual only; no link or text corruption.
- **Rust backlink index still counts links in indented code and HTML blocks.** This round fixed fenced code inside lists and quotes in `parse.rs` (the item TL flagged) and kept `fixtures/parity/links.json` parity with `wikilinkTargets`. Indented code and HTML comments in backlinks remain documented gaps in `fixtures/parity/links.json`.
- **CommonMark/Lezer edge differences exist in the editor highlighter.** `@lezer/markdown` omits `\/?` on HTML Type 7 self-closing tags, restricts Type 4 declarations to uppercase `A-Z`, tests `EmptyLine` / `/>/` against raw lines inside blockquotes (so a blockquote `>` blank line doesn't close Type 6 in Lezer), ignores a tab after `>` when opening a blockquote, and consumes all columns of a tab after `>` when continuing one (so `> Introduction\n>\n>\t  [[Alpha]]` still renders as a link in Live Preview). Our rewriter (`links/internal.ts`) and Rust fence reader (`index/parse.rs`) follow CommonMark 0.31.2 on all of these.

## Carried over from TA–TL

**Fixed here**

| Logged by | What | Where it stands |
|---|---|---|
| TI, TL | links in an indented code block or HTML block are still rewritten on rename | finding 1 |
| TI, TL | Rust backlink index counts links in fenced code inside lists and quotes | finding 2 |

**Still open** (not exercised or unchanged in this round):

- **TH J, F, D, E:** right-click on a drawn callout, table painted as selected, Tab in a long table, table command joining next undo step.
- **TD:** Bases formula helpers and two no-op view controls; Collapse all, tag shown without property line, quick switcher query `Lab/Books`.
- **TJ:** note in two windows syncs on save/focus rather than key by key; only notes open in pop-out windows; fast drag drop behind pointer.
- **TG:** "Create new note from template" fills `{{title}}` with "Untitled"; web-page embed holds keyboard.
- **TB / TH:** `gst-plugins-good` not installed for audio/video playback.
- **TE:** CSS snippets not applied by decision.
- **TI:** Ctrl+Z inside find field under WebKitGTK; external rename outside Grove does not update links (matches Obsidian).
- **TL:** drawing `text` wrapping `[[` across lines; mixed LF/CRLF files normalized on versioned write.
