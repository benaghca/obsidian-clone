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
_Changed in review round 1 (see the end of these notes): the guard now ends 400 ms after the frame's load event and when the widget goes._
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

# Review round 1 fixes (FIX_r1, review FAIL)

Each fix below has a check in `test-bases-links.mjs` or `test-embed-typing.mjs` with real CDP input. Each check was proved against round 1 (HEAD ad195c7) by putting that one fix back to round 1 alone, running the test and restoring (`/tmp/grove-s1208-fw-scratch/on-old.sh`, logs `old-*.log` beside it). Every variant fails at the check named here.

### BLOCKER: relative property links opened and previewed the wrong note
Repro (test fixture): `Jobs/Echo.md` has `owner: "[[./Owner]]"`, `Jobs/Owner.md` does not exist, root `Owner.md` does, and the Base is opened at the root. In round 1 the cell resolved `./Owner` from the row's note, but the click went through `ws.openLink(resolved-or-raw, …)`, and the hover went through `data-href` from the Base's own context. Both used the pane's path (the Base), so the click opened, or created, root `Owner.md`, and Ctrl+hover previewed it.
- `workspace.ts`: `openLink` takes an optional `from` (it defaults to the pane's note, so editor callers are unchanged). It resolves from `from`. When the target is missing, `./Name` and `../Name` are created in the linking note's folder (`normalise(parentDir(from)/target)`). A path that climbs above the vault root does nothing. `links/internal.ts` now exports `normalise` for this. Side effect, as in Obsidian: a missing `[[./New]]` clicked in an editor note is now created beside that note. Before, it was created at the vault-relative path `./New`.
- `bases/cells.ts`: a link carries its raw target in `data-href`, and its wrapper carries `data-link-from` = the row's note. Click and Enter call `openLink(target, where, group, rowNote)`.
- `shell/hoverPreview.ts`: a link inside `[data-link-from]` resolves its preview from that note.
- Checks:
  - The link is drawn as unresolved.
  - Ctrl+hover does not preview the root note.
  - The click creates and opens `Jobs/Owner.md`, and root `Owner.md` is unchanged.
  - After typing text into the new note, the link resolves and Ctrl+hover previews `Jobs/Owner.md`.
- Old code:
  - The openLink variant fails with "click creates Jobs/Owner.md beside the row's note (opened Owner.md)".
  - The hover variant fails with "Ctrl+hover on it does not preview the root Owner.md".

### SHOULD-FIX 1: PDF focus recovery
- The give-back is now limited to the load. It runs only if the note had focus when the frame was attached, and it stops 400 ms after the frame's `load` event, or after 5 s if `load` never fires. Chromium's viewer took focus about 70–85 ms after `load` in every measured run.
- It is cleaned up. An `AbortController` removes both listeners when the window ends, when the PDF reloads (file changed), and when the widget is destroyed. It also does nothing once the frame is no longer connected.
- It does not override deliberate interaction. It acts only when focus has moved into this frame, and only inside that short window. A click into the PDF after the window keeps its focus.
- Focus is handed back after the blur event, not inside it. Doing it inside moves `document.activeElement` back, but Chromium keeps sending keys to the frame.
- Check: about 300 ms after the PDF has loaded, which is inside round 1's 2 s window, a real click into the frame keeps focus in the frame, and typed `zz` does not reach the note. Round 1's `embeds.ts` fails with "clicking into the loaded PDF focuses it, and focus stays there".
- Check: after the load, the note gets focus back and typed keys land in it, in order.
- **Not fixed: keys typed while the viewer holds focus.** These are the keys in the roughly 80 ms between the viewer taking focus and the note getting it back. I tried:
  - giving focus back synchronously
  - `window.focus()` first
  - `inert` on the frame

  In none of these did keys reach the note. Chromium keeps sending keys to the out-of-process frame until it lets go of focus itself. So the test waits for focus to come back before typing, and says why. This is headless Chromium. The real app is WebKitGTK with PDF.js, which this does not cover.

### SHOULD-FIX 2: mouse handling in linked cells
- A press on a link no longer calls `preventDefault`, so the browser moves focus as usual and a dirty cell's blur writes it.
- Editing on a press beside the links happens on the primary button only.
- The links are shown and hidden by an `is-editing` class, set on the field's focus and removed on its blur. Round 1 used `:focus-within`.
- They are redrawn only when the text changed, so a link that has just taken focus is not replaced.
- Checks:
  - Gamma is made dirty with real keys, then the Alpha link is clicked. The note opens, and `Jobs/Gamma.md` is written exactly as `---\nowner: plain words edited\n---\nGamma\n`.
  - Gamma is dirty again, then the link is right-clicked. Nothing is followed, and Gamma is written.
  - Right-clicking beside a link does not start editing, and the links stay drawn.
- Round 1's mousedown handler fails with "right-click elsewhere writes the dirty cell". The left-click case happens to pass on round 1 too, because leaving the Base writes the cell. The right-click case does not, because the page stays.

### SHOULD-FIX 3: keyboard
- Each link is now an `<a href>`, so Tab reaches it and Enter follows it through the same `openLink` path. `href` is the resolved path, or the raw name for a missing note, and the click handler cancels navigation.
- A focused link stays drawn, with a 2 px accent focus ring.
- Check: from the Base view's own focus stop, real Tab presses walk the toolbar and the scroller and reach the Alpha link. The link is visible with `:focus-visible` and a solid outline, and a real Enter opens `Crew/Ivo Brandt.md`.
- Round 1's `<span>` link fails. Tab cycles `A > DIV.property-text > BODY` (the span is never focused) and does not reach the link within 30 presses.

### Not changed
- **NIT, the End-key workaround in `test-embed-typing.mjs`.** It is left as is. Ctrl+End, Home, ArrowLeft still reaches the embed's end. The headless `End` quirk is listed under Known gaps above.
- **Esc in a Base cell.** It focuses the cell (`td`), but leaving any field runs table rebuilds that were held back while it was edited, and the rebuild replaces the rows, so focus drops to `body`. This is main's behaviour for every Base cell and outside this round. The keyboard check therefore starts at the Base view, not at Esc.
- **Shift+Tab out of an edited cell.** It cannot land on that cell's links, because they are hidden while the field is edited. Tab order within a cell is the links, then the text field.

### Integration with main 1a9b644 (checked read-only, no merge)
`git merge-tree main HEAD` gives one textual conflict, `rebuild/app/package.json`:
- In `test`, keep main's additions alongside this branch's `node scripts/test-embed-typing.mjs`, which goes after `test-math-typing`. Main adds `scripts/test-audit-frames.mjs` to the `node --test` list, plus `node scripts/test-pdf.mjs` and `node scripts/test-obsidian-vault.mjs`.
- In `posttest`, main is unchanged since 180a5b8. Take this branch's line, which adds `node scripts/test-bases-links.mjs` at the end.

`embeds.ts` merges cleanly as round 1. With this round's PDF changes, the lines next to main's `showPdf(frame, url)` change too. On merge, keep `showPdf(frame, url)` in place of `frame.src = url`, along with its `createPdfFrame` and `showPdf` import.

### Tests run for this round (all through gheavy)
- `npx tsc --noEmit` is clean.
- `test-bases-links.mjs` passes all 32 checks.
- `test-embed-typing.mjs` passes all 31 checks.
- Full suite, run command by command through `/tmp/grove-s1208-fw-scratch/full.sh` (106 commands): 100 passed and 6 failed.
  - `test-r27a.mjs` and `test-r27g.mjs` fail the same way on main, as in round 1.
  - vitest: 16 failures in `hoverPreview.test.ts`. That test's fake links have no `closest()`, and my first version of the row lookup called it on the link. The lookup now starts from the hovered element (`el.closest("[data-link-from]")`, only when a link was found), which gives the same result in a real DOM. Rerun alone: vitest passes 133 files, 2015 tests.
  - `test-feel.mjs` (quick switcher timing budget), `test-canvas-navigation.mjs` (zoom frame budget) and `test-canvas-lazy.mjs` (a page variable missing mid-run) all pass when rerun alone. The suite ran while other agents' jobs held the machine, and this round touches none of those areas.
  - `test-bases-links.mjs`, `test-embed-typing.mjs`, `test-nested-hover.mjs`, `test-canvas-hover.mjs`, `test-web-embeds.mjs` and `test-links-embeds-edge-browser.mjs` passed in the suite, after the hover fix.
  - Tracked screenshots were restored after each run.

### Net line change (this round)
- Production: `cells.ts` +18/−10, `workspace.ts` +15/−7, `embeds.ts` +18/−5, `hoverPreview.ts` +3/−1, `bases.css` +3/−2, `internal.ts` +1/−1. Net +32.
- Tests: `test-bases-links.mjs` +82/−5, `test-embed-typing.mjs` +23/−5.

### Still not done
- The real Tauri app was not run. Per FIX_r1 this is not a blocker.

