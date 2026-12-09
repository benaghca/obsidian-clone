# S1208 FW: notes (embed typing, Bases link properties)

Builder: Claude. Branch `rebuild/s1208-fw` from main `180a5b8`. Every build and test ran through `gheavy`, one at a time.

## 1. Typing inside a rendered embed's source

### Reproduced on main 180a5b8 (yes, it is on main)
`scripts/test-embed-typing.mjs` types with real CDP key events (`Input.dispatchKeyEvent`, one character at a time) in the mock vault, Live Preview. Run against main's `livePreview.ts` and `embeds.ts` (soft-check copy of the same steps, log kept at `/tmp/grove-s1208-fw-scratch/main-repro-soft.log`):

| Case (keys) | Expected | main 180a5b8 |
|---|---|---|
| `![[Nope.pdf]]` (missing): Ctrl+End, Home, ArrowLeft ×3, type `\|3` | `![[Nope.pdf\|3\|]]` | `![[Nope.pdf\|]]` then `3` on the next line |
| `![[Doc.pdf]]`: hover, click "Edit this block", ArrowRight, type `\|300` | `![[Doc.pdf\|300\|]]` | `![[Doc.pdf\|]]003\|` (reversed, after `]]`) |
| `![[Pic.png]]`: caret before `]]`, type `\|120` | `![[Pic.png\|120\|]]` | `![[Pic.png\|]]021\|` (reversed) |
| type `![[Doc.pdf` (`[[` closes itself), then `\|300` | `![[Doc.pdf\|300\|]]` | covered by the same cause: the name resolves, the PDF is drawn over the caret |
| type `![[Doc.p`, Enter in the completion list, then ` ok` | `![[Doc.pdf]] ok` | ` ok` is lost: it goes into the PDF frame, which took focus as it loaded |
| `[[Some note]]`: caret before `]]`, type `\|x` | `[[Some note\|x\|]]` | correct (plain links were fine) |

Cause: an image, audio, video, PDF, drawing or web-page embed is a `Decoration.replace` widget over its source. Arrow keys still move the caret into the replaced range, and its edit button + ArrowRight leaves the caret there too (any selection change clears the "editing" flag, so the widget comes back over the caret). The browser cannot put its DOM caret inside a widget, so typed text goes in at the DOM position past the widget and CodeMirror's caret does not follow, hence the wrong place and reverse order.

### Fix (`src/editor/livePreview.ts`)
One helper, `drawn(from, to)`: an embed is drawn in place of its source unless its edit button is active (as before) or a selection end lies strictly inside its source. With the caret inside, the source shows, as it already does after the edit button; with the caret at either edge or elsewhere the embed looks exactly as before. Used for wiki embeds (image, audio, video, PDF, drawing) and Markdown embeds (`![](x.png)`, media, PDF, web page). Note embeds and bases already showed their source on the caret's line and are unchanged.

### Esc after "Edit this block" (`src/editor/livePreview.ts`)
On main, Esc after an embed's edit button collapsed the selection inside its source and the embed was drawn again over the caret (the mistyping state), which `test-web-embeds.mjs` relied on ("Esc draws the page again"). With the fix the source would have stayed. A small Esc binding (only while the edit button's selection is active) now puts the caret just past the embed, so it is drawn again with the caret outside. Checked for a PDF in `test-embed-typing.mjs` and for a web page in `test-web-embeds.mjs`.

### Changed expectation
`src/editor/webEmbed.test.ts` asserted a web page embed stays drawn with the caret at offset 8, which is inside its source (`![|…`). It now checks the caret at the end of its line (still drawn) and inside the source (source shows).

### PDF frame focus (`src/editor/embeds.ts`)
Found while testing: Chromium's PDF viewer focuses itself as its frame loads, so keys typed into the note right after a PDF embed appears (for example after accepting `Doc.pdf` from the completion list) go into the frame and are lost. It also made the test's own setup flaky. A PDF embed drawn while the note has focus now hands focus back to the note if its frame takes it within two seconds (a `window` blur listener, removed after 2 s). 7 lines. Gap: a user who clicks into a brand-new PDF within those two seconds gets the note focused once; the next click works. Not checked in WebKitGTK (the real app), where the viewer is PDF.js; the guard does nothing if the frame never takes focus.

## 2. Base table: link properties as links

### Reproduced on main
`scripts/test-bases-links.mjs` on main's `cells.ts`: the owner cell of `owner: "[[Ivo Brandt]]"` shows the raw text `[[Ivo Brandt]]` with no link.

### Fix (`src/bases/cells.ts`, `src/styles/bases.css`)
A text property cell draws its `[[links]]` as links while it isn't being edited, as Obsidian does:
- `[[Ivo Brandt]]` shows "Ivo Brandt"; `[[Note|alias]]` shows the alias; `[[Note#Heading]]` shows "Note > Heading"; text around links stays; a link to a missing note is faded like unresolved wikilinks in the editor.
- Links resolve from the row's note (as Obsidian resolves a property's links).
- Click opens the note (Ctrl/Cmd: new tab, Ctrl+Alt: to the right, middle click: new tab), through `ws.openLink`, so a missing note is created as a clicked wikilink would be.
- Ctrl+hover shows the usual page preview (the link carries `data-href`, which `hoverPreview.ts` already handles). A plain hover does not, the same as links in the editor and sidebar.
- A click beside the link focuses the text field, which shows the raw `[[Ivo Brandt]]` for editing; on leaving it the links are drawn again. Tab still reaches the field (it is transparent, not removed).
- Files are unchanged in format: the note keeps `owner: "[[Ivo Brandt]] x"` in YAML front matter after an edit, and the `.base` file is not written.

## Tests
- `scripts/test-embed-typing.mjs` (new, 25 checks): the cases in the table above, plus hover-only edit button (hidden, then shown on hover, then clicked), the embed drawn again when the caret leaves, the typed widths applied (PDF 300px, image 120px), plain `[[links]]` unchanged. Real keys only; the document is set up by a dispatch before the keys, as `test-math-typing.mjs` does.
- `scripts/test-bases-links.mjs` (new, 16 checks): links drawn, unresolved faded, plain text plain, aliases and text around links, 30px rows; real hover (pointer cursor, no preview without Ctrl), real Ctrl+hover (page preview with the note's text, closes on leave); real click (opens the note; a missing note is created and the link then resolves); real click beside the link, typed ` x` + Enter, file text checked byte for byte; `.base` untouched.
- Both fail on main 180a5b8's sources (run before the Esc binding was added; the cases that fail are unchanged) (`/tmp/grove-s1208-fw-scratch/on-main.sh`, which swaps in main's four source files, runs both, restores): embed `typing |3 ... (got "intro\n![[Nope.pdf|]]\n3|after")`; bases `{"text":"[[Ivo Brandt]]","links":[]}`. Both pass on this branch.
- Both added to `npm test` (`test-embed-typing` after `test-math-typing`; `test-bases-links` in `posttest` with the other Bases scripts).
- Full suite: see below.

## Full suite
`npm test` stops at the first failing script, and `test-r27a.mjs` fails on main too, so the whole `test` + `posttest` chain was run command by command through `gheavy` (106 commands: vitest, every browser script, the fuzz):
- 104 pass, including vitest (133 files, 2015 tests), `test-embed-typing.mjs` and `test-bases-links.mjs`; `npx tsc --noEmit` is clean.
- 2 fail, both the same on main 180a5b8's sources (checked by swapping in main's four changed files): `test-r27a.mjs` "status bar is a right-hand cluster" and `test-r27g.mjs` "pills are 13px normal text, padded 8px 12px, with the icon and label on the left". Styling checks this round does not touch; pre-existing.
- `test-bases-kanban-move.mjs` failed once in an earlier full run and passed on the rerun alone, on both this branch and main (timing).
- Tracked screenshots and fixtures the scripts rewrote were restored after each run.

## Net line change
Production: `livePreview.ts` +25/-8, `embeds.ts` +7, `cells.ts` +44/-1, `bases.css` +5: net +72. Tests: two new scripts +234, `webEmbed.test.ts` +4/-2, `package.json` two script names.

## Known gaps
- Cards, list and Kanban views of a Base still show `[[links]]` in text properties as text (the brief named the table; the same helper could serve them). A list property's `[[links]]` already showed as link pills.
- Markdown-style links `[text](Note.md)` in a text property are not drawn as links (Obsidian's properties use wikilinks).
- The note's own Properties panel still shows a text property's `[[link]]` raw while not editing; not in this round.
- Headless Chromium only: `End` on a line holding only a rendered embed moved the caret to the document start, and ArrowDown past an embed box jumped to the document end, on main and here; the test reaches the embed's end with Ctrl+End, Home, ArrowLeft instead. Hovering a PDF's iframe did not set `:hover` on the embed (the edit button shows when the pointer is over the button's own spot). Not checked in the real app; worth a look in WebKitGTK.
- The real Tauri app was not run (no private sway session started); all checks are headless Chromium against Vite and the mock vault.
