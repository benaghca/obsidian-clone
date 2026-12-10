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
_Changed in review round 1, then replaced in review round 2 (see the end of these notes): there is no focus guard now; a PDF the viewer would open with a dialog waits for a click._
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
- _Superseded in review round 2 (below): the cause is the viewer's error/password dialog, and such a PDF now waits for a click._ **Not fixed in round 1: keys typed while the viewer holds focus.** These are the keys in the roughly 80 ms between the viewer taking focus and the note getting it back. I tried:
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

# Review round 2 fixes (FIX_r2, review FAIL at da0ae36)

Every fix has a check with real CDP input. Each was proved against da0ae36 by putting back that file's da0ae36 version on its own, running the check, and restoring the file (`/tmp/grove-s1208-fw-scratch/on-old2.sh`, logs `old2-*.log`). For the PDF checks I used a soft copy of `test-embed-typing.mjs` that reports every check instead of stopping at the first, so one run shows all of them.

### BLOCKER: typing on after completing a PDF embed
**What I tried in headless Chromium.** I used a temporary switch in `PdfWidget`. Each mode accepted `![[Doc.p` from the completion list and typed 27 keys straight on, with no waiting. Screenshots and logs are in `/tmp/grove-s1208-fw-scratch/pdfx*.png` and `pdfx*.log`.

| Mode | Readable one-page PDF | Unreadable stub (`%PDF-1.4 %%EOF`) |
|---|---|---|
| no guard | kept: frame never took focus | **lost**: focus taken ~110–350 ms after Enter |
| round-1 guard | kept | kept this run, but focus was taken (lost keys in earlier runs) |
| `visibility:hidden` until load + 300 ms | kept | **lost** |
| `inert` until load + 300 ms | kept | **lost** |
| `display:none` for 800 ms | kept | **lost** |
| `#toolbar=0` | kept | **lost** |
| `sandbox="allow-scripts allow-same-origin"` | kept, but **the viewer is blocked** (sad-page icon) | kept, same |

**The cause.** Chromium's viewer does not focus itself as a readable PDF loads. It takes focus only by opening its modal dialog, "Error: Failed to load PDF document." with a Reload button. A password prompt is a modal dialog of the same kind. Every PDF check in round 1 used the test's unreadable stub, so the "viewer focuses itself as it loads" finding was really this dialog.

**The fix (`media.ts`, `editorHost.ts`, `editor/embeds.ts`, `editor/host.ts`, `blocks.css`).**
- `pdfOpensQuietly(bytes)` checks the bytes the embed reads anyway. It passes a file that:
  - has `%PDF-` in its first KB,
  - names its catalog (`/Root` in a trailer within 64 KB of either end, or, for a damaged file, `/Type /Catalog` anywhere),
  - and has no `/Encrypt`.
- A file that passes is drawn in the viewer at once, as before.
- Any other file shows "“Bad.pdf” may not be a readable PDF, or may ask for a password." with a **Show it** button, which loads it in the viewer on a click.
- The round-1 time-window focus guard is gone, so a click into a loading PDF is never taken back.
- `media()` exposes the check as `quiet`, computed once from the bytes `holdBlob` already reads. That avoids a second read and a `fetch` of the blob URL, which the app's CSP (`connect-src`) does not allow.

**Checks (`test-embed-typing.mjs`).**
- Complete `![[Doc.p` (a readable PDF) and type 35 keys straight on. All land, in order, and the frame never takes focus. Then the same for `![[Bad.p` (the unreadable stub): all keys land, and the embed shows the note with no viewer. Clicking **Show it** loads the viewer, and the note keeps its text.
- A click into `Doc.pdf` right after its frame's load event keeps focus in the PDF. `zz` typed then does not reach the note. This is the deliberate-interaction SHOULD-FIX below.
- The test's `Doc.pdf` is now a real one-page PDF. `Bad.pdf` is the old stub.
- On da0ae36 (`embeds.ts`), four checks fail:
  - "the PDF viewer never took the focus (Bad.pdf)"
  - "the unreadable Bad.pdf waits: a note, no viewer"
  - "clicking into the PDF just after it loads focuses it, and focus stays there"
  - "keys typed then do not land in the note"

  In earlier runs it also lost keys: `![[Bad.pdf]] stilltyping`.
- This branch passed the soft copy three runs out of three, and the strict test each time.

**The production viewer (WebKitGTK).** The app on Linux is WebKitGTK 2.54.3 here (`pacman -Q webkit2gtk-4.1`).
- It shows PDFs with its bundled PDF.js 6.1.200. I extracted it from the library's `.gresource.PdfJSGResourceBundle` section.
- PDF.js sets `isViewerEmbedded = window.parent !== window`. It calls `pdfViewer.focus()` only from its own key handling and presentation mode, and its `viewer.html` has no `autofocus`.
- So in WebKitGTK the viewer should not take focus as a PDF loads, and the problem is Chromium's. That includes WebView2, which the Windows build would use.
- I read this from the source and did not run it: the real app was not started.
- Gap: in WebKitGTK, PDF.js shows its errors and password prompt inside the frame, so the click-to-show box there is a small extra step, not a fix for anything.

**Limits.**
- An encrypted PDF that needs no password (restrictions only) also waits for a click.
- A PDF the heuristic passes but the viewer still cannot open would still bring up the dialog. An example is a file with a catalog but broken page data.
- The full-tab PDF view is unchanged. Opening a file in a tab is a deliberate act.

### SHOULD-FIX: missing-note creation used a different target from lookup
- `links/internal.ts` `newNoteTarget(target, from)` decodes the target exactly as lookup does (`bareTarget`: Markdown escapes, then percent-decoding). From that it:
  - places `./` and `../` beside the note at `from`,
  - normalises any other path,
  - returns null for a target with no note name (`./`, `.`, `..`, `Crew/`, `.md`, empty) or one that climbs above the vault folder, encoded or not.
- `workspace.ts` `openLink` creates the note through it. A bare name still goes to the new-note folder.
- Unit test (`internal.test.ts`): every created path then resolves by the same target. This covers encoded, missing and existing parent-relative links, an encoded `../` climbing out, and folder-only targets.
- Browser check (`test-relative-links.mjs`, new), all with real clicks in Live Preview in `Jobs/Alpha.md`:
  - `[café](./Caf%C3%A9.md)` creates and opens `Jobs/Café.md`, not `Jobs/Caf%C3%A9.md`. The same link then finds it, and a second click creates nothing.
  - `[up](../../Out.md)`, `[up2](%2E%2E/%2E%2E/Out2.md)` and `[[./]]` open nothing and create no file.
  - `[ada](../Crew/Ada.md)` opens the existing note.
- On da0ae36 (`workspace.ts`), the check fails with "[café](./Caf%C3%A9.md) creates and opens Jobs/Café.md ("Jobs/Caf%C3%A9.md")".

### SHOULD-FIX: links in a page preview created missing notes from the wrong note
- `EditorHost.openLink` takes an optional `from`, the note the link is written in. `editorHost.ts` passes it to `ws.openLink` along with the root editor's pane.
- The preview's own host passes the previewed note (`origin`).
- The canvas card host passes `from`, falling back to the card's note. Before, a missing relative link in a file card was created beside the canvas.
- Check (`test-relative-links.mjs`): Ctrl+hover `[[Crew/Ivo]]` in `Jobs/Alpha.md`, then click the missing `[[./New]]` inside the preview. That creates and opens `Crew/New.md` in the same single pane, the preview closes, and no `Jobs/New.md` is created.
- On da0ae36 (`hoverPreview.ts`), the check fails with "(opened Jobs/New.md)".

### SHOULD-FIX: deliberate PDF interaction during the guard window
Fixed by removing the guard, as described under the BLOCKER. The check clicks right after the frame's own load event, which is inside da0ae36's 400 ms window. It fails on da0ae36 and passes here.

### SHOULD-FIX: a Base cell's background focused its field on any button
- `bases/view.ts`: the `td` mousedown handler now acts on the primary button only, like the link wrapper's.
- In this layout a cell's value fills the `td`, so the test narrows Alpha's value to 60% to expose the cell's own background (checked with `elementFromPoint`).
- Check: a right press and a middle press there leave the field unfocused and open nothing, each checked right after the press. A primary click there still edits.
- On da0ae36 (`view.ts`), the check fails with "right-clicking the cell background does not start editing".

### NITs
- The comment above the completion test now says what the test does: keys typed straight on, without waiting, stay in the note.
- The End-key workaround is left as is, as FIX_r2 says.

### Integration with main 1a9b644 (read-only `git merge-tree`, no merge)
- `rebuild/app/package.json` conflicts:
  - In `test`, keep main's additions (`test-audit-frames.mjs` in `node --test`, `test-pdf.mjs`, `test-obsidian-vault.mjs`) alongside this branch's `test-embed-typing.mjs`, which goes after `test-math-typing`.
  - In `posttest`, take this branch's line, which ends `test-bases-links.mjs && test-relative-links.mjs`.
- `rebuild/app/src/editor/embeds.ts` now also conflicts, in one hunk inside `PdfWidget.load`. Keep this branch's block (`show`, the quiet check, the **Show it** box) with main's `showPdf(frame, url)` in place of `frame.src = url`. Keep main's `createPdfFrame(fileName(path))` and its import.
- `editorHost.ts` merges cleanly. PDFs keep main's `allowPdfBlob` step, and `quiet` sits beside it.
- Main's offline audit allows only `pdfFrame.ts` and `webEmbed.ts` to create frames. This branch creates no new frame.

### Tests run (all through gheavy)
- `tsc --noEmit` is clean.
- vitest passes for `links/internal`, `media` and `shell/hoverPreview`.
- `test-relative-links.mjs`, `test-bases-links.mjs` and `test-embed-typing.mjs` pass.
- Full suite, run command by command (`full.sh`, now 107 commands with `test-relative-links.mjs`): 103 passed.
  - vitest (all files), `test-embed-typing.mjs`, `test-bases-links.mjs` and `test-relative-links.mjs` passed in the suite.
  - `test-r27a.mjs` and `test-r27g.mjs` fail on main too, as before.
  - `test-feel.mjs` (quick switcher hitch budget) and `test-bases-edge.mjs` ("10k scroll p95 16.8 max 33.3") are frame-time budgets. Both passed when rerun alone. The suite ran with other agents' builds on the machine.
  - Tracked screenshots were restored.

### Net line change (this round, da0ae36..HEAD)
- Production: +106/−64, net +42. Of that, `embeds.ts` is −12 and `editorHost.ts` is +5; the rest is the two helpers, the openLink `from` plumbing, CSS and the button guard.
- Tests: a new 81-line script, about +85 in the two existing scripts, and +44 in unit tests.


# Review round 3 fixes (FIX_r3, review FAIL at c25179a)

Every fix has a check with real CDP input. Each was proved against c25179a by putting back that file's c25179a version on its own, running the check, and restoring the file (`/tmp/grove-s1208-fw-scratch/on-old3.sh`, `r6.sh`, logs `old3-*.log`). The PDF checks use the soft copy again, so one run shows all of them.

### BLOCKER: a PDF the byte check passed could still open the viewer's dialog
**What the files do.** I made two files the round-2 check passed, and ran them in headless Chromium:
- `Broken.pdf`: a normal header and trailer, and a `/Root` catalog whose page tree is missing.
- `Locked.pdf`: an encrypted file whose trailer spells the key `/Encr#79pt`.

Both open Chromium's modal dialog, which takes the focus. A catalog whose page tree is present but whose page is missing opens without a dialog. Nothing short of parsing the file tells these cases apart, and the app has no PDF parser (no new packages).

**The fix (`editor/embeds.ts`, `editor/livePreview.ts`, `blocks.css`).**
- The byte check is gone, along with its `quiet` plumbing (`media.ts`, `editorHost.ts`, `editor/host.ts`) and its unit test. That also removes the false positives (`/Encrypt` in a comment or a stream) and the whole-file scan on the UI thread.
- `typedRanges`, a view plugin in Live Preview, records the ranges the user has typed, pasted or deleted (transactions with a user event) since the editor last gained focus. It maps them through later changes, ends inward, so a script replacing the document does not count as typing.
- When a PDF embed's bytes arrive, it checks the editor. If the editor has focus and the user has written or edited inside this embed's source, the embed waits as a box with the file name and a **Show PDF** button. Otherwise it is drawn in the viewer at once, as before. That covers a note being opened, reading view, a preview, and embeds the user did not just type.
- So the dialog-capable viewer never starts in the middle of the user's typing, whatever the file. Starting it is a click.
- The box has the frame's size: the same inline width and height from `|300` or `|300x200`, and otherwise the frame's `100%` × `480px`. So the note does not jump when it is shown.

**Checks (`test-embed-typing.mjs`).**
- Complete `![[Doc.p`, `![[Bad.p`, `![[Broken.p` and `![[Locked.p` from the list and type 35 keys straight on. For each:
  - all keys land, in order;
  - nothing takes the focus;
  - the embed waits in its box, with no viewer.
- Then **Show PDF** loads each one. For the three unreadable ones the test checks that the viewer then does open its dialog and take the focus, which proves the fixtures are real cases. For `Doc.pdf` it checks the focus is left alone.
- `![[Doc.pdf|300]]` typed by hand waits in a 300 × 480 box, and is shown in a 300 × 480 frame.
- `Remark.pdf`, readable with `/Encrypt` in a comment, is drawn in its frame at once when it is already in the note.
- On c25179a (`embeds.ts` and the files the byte check lived in), 13 checks fail, including:
  - "keys typed straight after completing ![[Broken.pdf]] all land in the note" (got `![[Broken.pdf]] and t`);
  - the same for `Locked.pdf`, and "nothing took the focus" for both;
  - "Remark.pdf … is drawn in its frame at once";
  - "the box is the frame's size" (there was no box).

**Limits.**
- A PDF that is already in a note, drawn when the note opens, is not typing, so it loads at once. If it is damaged or locked, Chromium's dialog then takes the focus a moment after the note opens. A user who opens such a note and starts typing within about 300 ms can lose those keys to the dialog. Round 1's repro was about completing an embed, and that path never starts the viewer now.
- An embed typed while the user is typing stays a box until it is clicked or the note is drawn again.
- As noted in round 2, WebKitGTK (the Linux app) shows PDFs with PDF.js, which keeps its errors and password prompt inside the frame. There the box is only an extra click.

### SHOULD-FIX: the canvas card host resolved a preview's link from the card
- `canvas/view.ts`: the card host's `openLink` now passes the target as given to `ws.openLink`, with `from ?? origin`. `ws.openLink` resolves it once, from that note, and creates a missing note there.
- Check (`test-relative-links.mjs`), in `Jobs/Board.canvas`, where `Jobs/Later.md` and `Jobs/Soon.md` exist beside the canvas and the card's note:
  - A drawn note card of `Jobs/Card.md`: Ctrl+hover `[[Crew/Ivo]]`, then click the missing `[[./Later]]` in the preview. This creates and opens `Crew/Later.md` and leaves `Jobs/Later.md` alone. A drawn card's preview opens through the pane's host, so this case passed before too.
  - A text card being edited, which is where the preview opens through the card host: double-click the card, Ctrl+End, Ctrl+hover `[[Crew/Ivo]]`, click the missing `[[./Soon]]`. This creates and opens `Crew/Soon.md`, and `Jobs/Soon.md` is unchanged.
- On c25179a (`view.ts`), the check fails with "text card being edited: … (opened Jobs/Soon.md)".

### SHOULD-FIX: the `.md` extension was stripped before normalisation
- `links/internal.ts` `placePath(target, base)` joins and normalises the path with its extension, then strips `.md`. `newNoteTarget` uses it. So does lookup, for relative and partial-path targets. Creation and lookup now treat a path the same way.
- `[[./..md]]` from `Jobs/Alpha.md` is the file `Jobs/..md`, not `Jobs.md`.
- Unit test (`internal.test.ts`):
  - `./..md` makes `Jobs/.` and `./...md` makes `Jobs/..`, each found again by the same link;
  - `./..md` does not find a root `Jobs.md`.
- Browser check (`test-relative-links.mjs`): a click on `[dots](./..md)` creates and opens `Jobs/..md`, creates no `Jobs.md`, and the link then resolves to it.
- On c25179a (`internal.ts`), the check fails with `[dots](./..md) creates and opens Jobs/..md ("Jobs.md")`.

### Integration with main 1a9b644 (for a later merge; no merge done)
- `rebuild/app/package.json`: keep main's audit, PDF and vault tests (`test-audit-frames.mjs` in `node --test`, `test-pdf.mjs`, `test-obsidian-vault.mjs`) alongside this branch's `test-embed-typing.mjs` in `test`. In `posttest`, keep this branch's line ending `test-bases-links.mjs && test-relative-links.mjs`.
- `rebuild/app/src/editor/embeds.ts`, in `PdfWidget`:
  - Keep main's `createPdfFrame(fileName(path))` and its import.
  - Route both ways into the viewer through main's `showPdf(frame, url)`: the immediate `show()` and the **Show PDF** click both call `show`, so `show` calls `showPdf(frame, url)` in place of `frame.src = url`.
  - Keep this branch's `typedRanges` plugin and the `typedHere` check.
- `editorHost.ts` is back to its da0ae36 form apart from passing `from`, so it merges cleanly and keeps main's `allowPdfBlob` step.
- No new frame is created, so main's frame audit still holds.

### Tests run (all through gheavy)
- `tsc --noEmit` is clean. vitest passes for `src/links`, `src/editor` and `media`.
- `test-relative-links.mjs` and `test-embed-typing.mjs` pass.
- Full suite (`full.sh`, 107 commands): 104 passed, including vitest on all files, `test-canvas-hover.mjs`, `test-embed-typing.mjs`, `test-bases-links.mjs` and `test-relative-links.mjs`.
  - `test-r27a.mjs` and `test-r27g.mjs` fail on main too, as before.
  - `test-friction.mjs` missed its F1 frame-time budget in the suite and passed when rerun alone. Other agents' builds were running on the machine.
  - An earlier vitest run under load missed three timing ceilings (`bases/edge`, `editor/config`, `shell/unlinked`), none of them in code this round touches. The suite's vitest run passed.
  - Tracked screenshots were restored.

### Net line change (this round, c25179a..HEAD)
- Production: +104/−77, net +27. The byte check (−19 in `media.ts`, −17 in `editorHost.ts`) is replaced by `typedRanges` and the box in `embeds.ts` (+44 net).
- Tests: about +50 net across `test-embed-typing.mjs` and `test-relative-links.mjs`, and +4/−16 in unit tests.

# Review round 4 fixes (FIX_r4, review FAIL at 94bb800)

Every fix has a check with real CDP keys and clicks in `test-embed-typing.mjs`, plus a unit test (`editor/pdfGate.test.ts`). They were proved against 94bb800 by putting back its gate files (`embeds.ts`, `editor.ts`, `livePreview.ts`, `blocks.css`) and running a soft copy of the test that reports every check (`/tmp/grove-s1208-fw-scratch/on-old4.sh`, log `old4-soft.log`). The soft copy used 94bb800's own setup: a reset with no user event, because its tracker counted any user event as typing. On 94bb800, 30 checks fail, covering every finding below. The unit test fails there too (3 of 3: the field does not exist).

### BLOCKERS: the start decision depended on the focus, and was forgotten
**What changed (`editor/embeds.ts`, `editor/editor.ts`, `editor/livePreview.ts`).** Round 3's tracker is gone. It was a Live Preview view plugin that was cleared on blur, kept only the last 256 ranges, and was asked when the bytes arrived whether this view had the focus. Two things replace it, and both are installed in every note editor, whatever its mode (`pdfStartGate` in `createNoteState`).
- **`editedText`, a state field.** It records where the note's text has changed from inside the app this session.
  - Every doc change counts except one annotated `external`, which is the app's own line between an edit and a file changed on disk (`noteEditors.ts` only skips `noteEdited` for those). That covers typing, paste, completion, undo and redo, commands with or without a user event, and a table cell's edits copied into the note.
  - A change copied into another pane of the same note goes through that pane's field too.
  - Marks are mapped through later changes and merged, never cleared on blur and never evicted.
  - A deletion leaves an empty mark that counts on either edge of what it touches.
  - A change from disk adds nothing, and drops the marks it touches.
- **The update's own flag.** `editWatch` records, for each view, whether the update it is drawing changed the text from inside the app. It is reset when a view gets a new state, as when it switches notes.

`PdfWidget` decides once, when the editor has put its DOM in place (a microtask after `toDOM`, before paint). It waits, as a box with **Show PDF**, if either:
- the update drawing it changed the text, so it appeared because of an edit, wherever the edit was. A fence deleted lines above it counts. So does the same change arriving in a second pane, which has no focus.
- or `editedText` touches its source. A painted one (in a table cell or a callout) is checked against the whole block it is painted in, found from the editor's widget that holds it (`sourceOf`). A page preview's DOM is not in the editor's text, so a preview starts its viewer as before.

When the update flag is what made it wait, the widget also marks its source (or block) in `editedText`. So a redraw waits too. Source mode and back is tested. Scrolling out of view and back, and a pane switching notes and back, are not tested; they depend on the note's state being kept, which the field is part of.
- No bytes are read until **Show PDF**, so how long a read takes cannot matter.
- A file change on disk reloads only an embed already shown.
- **Show PDF** clears the marks over that source (or block) and starts the viewer.

**Checks (`test-embed-typing.mjs`).** Each one types with real keys, checks every key landed in order, checks nothing took the focus (`window.onblur` with an iframe active) and no viewer started, and checks the box is there.
- The same note in two panes: `![[Broken.p`, Enter, typing on in the left pane. It waits in both panes.
  - On 94bb800 the right pane started the viewer and took the focus (got `![[Broken.pdf]] and `).
- Reads slowed to 1.5 s. `![[Locked.p` and Enter, a click into another note in the right pane, a click back, then typing on. It still waits after the read time has passed.
  - On 94bb800 the read finished after the blur had cleared the ranges, and the viewer took the focus.

### SHOULD-FIX: user actions that make an embed, Source mode, and changes from disk
- Covered by the field and the update flag above.
- Checks:
  - deleting the opening `` ` `` of `` `![[Broken.pdf]]` ``, where the deletion is empty and sits on the embed's edge;
  - deleting a code fence two lines above `![[Broken.pdf]]`;
  - after that, Source mode and back: the embed is drawn again and still waits;
  - typing `![[Broken.pdf` in Source mode, then Live Preview.

  Each fails on 94bb800, losing keys and the focus.
- The test's setup now annotates its resets `external`, like a file changed on disk. Existing embeds after a reset are still drawn at once ("a PDF embed is drawn with its frame", `Remark.pdf`).
- Unit tests (`pdfGate.test.ts`):
  - edits are mapped and merged, and a change with no user event counts;
  - a change from disk does not count, and drops what it touches;
  - a deletion's empty mark follows the text after it;
  - a pasted embed's mark survives 400 later edits.

### SHOULD-FIX: table cells and callouts
- Through `sourceOf`, a PDF painted inside a block is judged by the block's range in the note, and it shares the update flag with the editor that paints it. Its **Show PDF** releases the block's marks.
- Checks:
  - A click into a table cell, ` ![[Broken.pdf` typed there, Escape, a click on the last line, and typing on: it waits inside the table.
  - The caret moved into a callout's body with arrow keys, ` ![[Broken.pdf` typed there, arrows out, and typing on: it waits inside the callout.

  Both fail on 94bb800, which started the viewer and lost keys.

### SHOULD-FIX: the box and the frame take the same room, and keyboard activation
- `blocks.css` gives the frame and the box the same rules: `width: 100%`, `max-width: 100%`, `height: 480px`, `min-width: 160px`, `min-height: 96px`, `box-sizing: border-box`.
- An inline `|width` is now set as the element's `max-width`, not its `width`. A fixed width had widened the note itself: CodeMirror's content grows to fit a fixed-width child, so `max-width: 100%` could not hold it.
- The box's name is one line with an ellipsis, and the box clips what is left.
- Checks, for `|5000` (wider than the note) and `|40x30` (too small for the box):
  - the box is no wider than the note and holds its name and button;
  - after Tab and Enter, the frame has the box's size;
  - the note is unchanged by the keys.

  Both size checks fail on 94bb800: a 5000px box, and a 40 × 30 box with its button spilling out.
- Keyboard: in Live Preview, Tab indents. That is the editor's binding, so Tab cannot leave the note there. In Reading view the box still waits; Tab reaches **Show PDF**, and Enter starts the viewer. The test sends Enter as a keyboard does (`code`, key code 13, text `\r`).

### SHOULD-FIX: a newly written readable PDF also needs a click. Kept, and why
Telling a readable PDF from one Chromium's viewer opens with a dialog means reading the file the way the viewer does:
- the round-3 byte check could not, and was fooled by a broken page tree and by `/Encr#79pt`;
- the app has no PDF parser, and the brief allows no new packages;
- the viewer itself offers no way to ask.

Starting the viewer when typing pauses would still let the dialog land on the next keys. So an embed the user has just written waits for one click, and an embed already in a note starts as before. In WebKitGTK (the Linux app), PDF.js keeps its errors inside the frame, so there the click is only an extra step (see round 2).

### NIT: `]]` typed, not paired
The test now separates three cases:
- `![[Doc.pdf` with pairing supplying `]]` (the earlier case, now said in its label);
- `![[Broken.pdf]]` typed in full, where the typed `]]` steps over the paired one (one `]]`, caret after it);
- the paired `]]` deleted with Delete, then `]]` typed by hand, which is a real insertion that makes the embed.

Both new cases wait.

### Limits (recorded, not fixed)
- A damaged or locked PDF already in a note still starts the viewer when the note opens, and Chromium's dialog can take the first keys. This existed before FW.
- The same goes for an embed the user wrote earlier in a pane that has since been closed. A newly opened editor starts with no marks, so it loads that embed like any other.
- A PDF inside an embedded note (`![[Other note]]`) is painted when that note changes. It is not judged by the other note's edits.
- One **Show PDF** in a table or callout releases the whole block. The other PDFs there start when they are next drawn, not at once.

### Integration with main 0163ba8 (read-only `git merge-tree`, no merge)
- `rebuild/app/package.json`: keep main's audit, PDF and vault tests alongside this branch's `test-embed-typing.mjs` in `test`. Keep this branch's `posttest` line, which ends with `test-bases-links.mjs && test-relative-links.mjs`.
- `rebuild/app/src/editor/embeds.ts` has one hunk left. Take main's `const frame = createPdfFrame(fileName(path));` with this branch's `if (size.width) frame.style.maxWidth = ...`.
  - The rest merges cleanly. `load()` already calls main's `showPdf(frame, url)`, and both ways into the viewer go through `load()`: the immediate start, and **Show PDF** by click or Enter.
- `editorHost.ts` merges cleanly and keeps main's blob authorization (`allowPdfBlob`).
- Main's `test-pdf.mjs` opens its note fresh, so its embeds have no marks and start at once, as it expects.

### Tests run (all through gheavy)
- `tsc --noEmit` is clean, after one type fix in the new unit test, rerun alone.
- vitest passes for `pdfGate` and `livePreview`.
- The soft copy of `test-embed-typing.mjs` reported 0 failures here.
- Full suite (`full.sh`, 107 commands, at load average 12–20 from other agents' builds): 102 passed, including:
  - vitest on all files;
  - the strict `test-embed-typing.mjs`;
  - `test-canvas-hover.mjs`, `test-bases-links.mjs` and `test-relative-links.mjs`.
- Of the five failures:
  - `test-r27a.mjs` and `test-r27g.mjs` fail on main too.
  - `test-feel.mjs` and `test-friction.mjs` (frame-time budgets) and `test-r27f.mjs` (a folder-tree reload check, nothing to do with PDFs) passed when rerun alone.
- Tracked screenshots were restored.

### Net line change (this round, 94bb800..HEAD)
- Production: +150/−57, net +93. Most of it is `embeds.ts`: the field, the update flag, `sourceOf`, and the widget's decision. CSS accounts for about +20.
- Tests: +168/−4 in `test-embed-typing.mjs`, and a new 35-line unit test.

# Review round 5 fixes (FIX_r5, review FAIL at dbf918f)

Every fix has a check with real CDP keys and clicks in `test-embed-typing.mjs`, and the gate has unit tests (`editor/pdfGate.test.ts`). They were proved against dbf918f by putting back its gate files and running a soft copy of the test that reports every check (`/tmp/grove-s1208-fw-scratch/on-old5.sh`, logs `old5-soft.log` and `new5-soft.log`). The files put back were `embeds.ts`, `editor.ts`, `livePreview.ts`, `noteEditors.ts`, `appCommands.ts` and `blocks.css`.
- On dbf918f, 16 checks fail, covering every finding below, and the unit test fails 5 of 5.
- On this branch the soft copy has 0 failures, and the strict test passes.
- The test now finds a waiting embed by the file name its box shows, so the same checks run on both.

### What changed: one waiting entry per PDF embed the user wrote
Round 4 recorded every changed range in a note and held any PDF whose source (or block) a range touched. It was replaced, because:
- a pane opened later started without the record;
- one **Show PDF** dropped a whole range;
- marks grew with every edit;
- a block's PDFs were held for any edit in it.

**`pdfGate` (`editor/embeds.ts`) is a state field holding one entry per PDF embed that waits: its source's span.**
- **Adding entries.** A change made in the app (not `external`) is scanned around where it lands. The scan covers the changed lines, at most 1 KB either side, and only if `.pdf` appears there. It adds every PDF embed source the change wrote or touched:
  - `![[x.pdf…]]`, including `\|` in a table, `![alt](x.pdf)`, `![alt](x.pdf "title")` and `![alt](<x y.pdf>)`;
  - a deletion (empty) counts on either edge;
  - an insertion only if it overlaps, so Enter or text typed just after an embed adds nothing.
- **Mapping.** Entries are mapped through later changes.
- **Removing entries.** An entry goes:
  - when that embed is shown (`releasePdfAt`, its own span only);
  - when its text is deleted;
  - when a change from disk rewrites that embed (only that one).
- **Cost.** Notes without PDF embeds keep an empty field. A test runs 2000 scattered edits over a 2000-line note: the field stays empty and the run takes well under its 2 s ceiling.

**A pane opened on a note another pane shows starts with the note's entries.** `noteEditors.present` passes `waitingOf(owner.state)` to `createNoteState`, which sets the field's initial value.
- A hold or a show dispatched in one pane is copied to the note's other panes (`gateEffects`, in `noteEditors.dispatch`), as changes already were.
- The owner's cached state is updated for those as well.

**`PdfWidget`** decides once it is in place, reading nothing until it starts.
- **An embed the editor draws itself** waits if an entry overlaps its span. It also waits if it is drawn for the first time in an update that changed the text: for example, a code fence above it was deleted, so it became an embed. That case adds an entry, so redraws wait too.
  - Each view keeps the spans it has drawn, mapped through changes. So an embed that was in the note before is not held when an edit redraws it, for example after the caret left its source and Enter was typed.
- **An embed painted in a table or callout** is pinned to its own source: the k-th occurrence of its source text in the block, for the k-th embed of that source drawn there (`paintedSpan`).
  - It waits only if that span has an entry. So editing other text in the block holds nothing, and showing it releases only it.
  - When the counts differ (one occurrence is in code), it waits if any entry in the block has its exact text, and **Show PDF** releases none.

### BLOCKER: a split opened after the edit
- Check: complete `![[Broken.p` with Enter, type on, and see it wait. Then open a split of the note. Broken.pdf waits in both panes and nothing takes the focus. Then click back into the first pane, press Ctrl+End and type: every key lands. The round-4 check, splitting before typing, is kept.
- On dbf918f the new pane started the viewer, which took the focus ("a split opened afterwards…", "typing on after the split: nothing took the focus", "no viewer started").

### BLOCKER: one **Show PDF** released other embeds
- Check: paste `![[Doc.pdf]]![[Broken.pdf]]` (`Input.insertText`), then **Show PDF** on Doc.pdf. Broken.pdf still waits, with nothing taking the focus, after each of these:
  - its source is entered (ArrowLeft into it shows the source) and left;
  - Source mode and back, when Doc.pdf is drawn in its viewer again.
- The same with `![[Doc.pdf` and `![[Broken.pdf` typed into two cells of one table, the table drawn again.
- On dbf918f all three fail. Its table check also failed at the click: a press on the box's button inside a table started editing the cell. The button now stops its own mousedown, so a table or callout it is painted in leaves it alone.

### SHOULD-FIX: holding untouched PDFs, and the cost
- Covered by the per-embed entries and the drawn-spans list above.
- Checks: `Doc.pdf` and a `Remark.pdf` in a table cell are already in the note.
  - Text typed in the next cell (the table draws its other cells again with each key) leaves Remark.pdf in its viewer.
  - The table drawn again afterwards (Source mode and back) leaves Remark.pdf in its viewer.
  - Enter typed just after Doc.pdf, then text, leaves Doc.pdf in its viewer.

  On dbf918f the last two fail.
- The 2000-edit unit test covers the bound.

### SHOULD-FIX: narrow containers, and the keyboard in Live Preview
**Sizing.**
- The shared minimum width is now `min(160px, 100%)`.
- The box has `contain: inline-size`, so its name and button never widen the line it is on. The frame is a replaced element, so it never did.
- The button can wrap its words and is at most the box's width.

Check, with the window at 420 px (CDP `Emulation.setDeviceMetricsOverride`) and the note 48 px wide:
- the box is inside the note;
- the button is inside the box;
- the frame after **Show PDF** has the box's size.

On dbf918f the 160 px minimum held the note at 160 px.

**The keyboard.**
- In Live Preview Tab indents, and that stays.
- A new command, **Show the PDFs waiting in this note** (`editor:show-waiting-pdfs`), is offered only while one waits. It releases the note's entries and starts the waiting embeds. Ctrl+P, its name, then Enter, all as keys.
- Check: a typed Doc.pdf waits; Ctrl+P opens the palette, which offers the command; Enter starts the viewer. Fails on dbf918f (no such command).
- Tab and Enter in Reading view are still checked.

### NIT: nothing is read while an embed waits
The slow-read check now counts reads:
- Locked.pdf is read 0 times while it waits, through the focus round trip;
- after **Show PDF**, exactly once, and the viewer starts.

### Limits (recorded, not fixed)
- A damaged or locked PDF already in a note still starts the viewer when the note opens. This existed before FW.
- An embed written in a pane, with every pane of that note then closed, loads like any other when the note opens again. The entries live in the open editors' state.
- An embed that becomes one through an edit far from it is held when it is in view at that moment (the fence case). In a table or callout, or out of view, it is not held: those are judged by entries only.
- In a table or callout whose occurrences cannot be pinned (the same source also in code), **Show PDF** shows that one but leaves the entry, so it waits again when drawn again.

### Integration with main 0163ba8 (read-only `git merge-tree`, no merge)
- `rebuild/app/package.json`: keep main's audit, PDF and vault tests alongside this branch's `test-embed-typing.mjs`. Keep this branch's `posttest` line.
- `rebuild/app/src/editor/embeds.ts` has one hunk. Take main's `const frame = createPdfFrame(fileName(path));` with this branch's `if (size.width) frame.style.maxWidth = ...`.
  - The merged `load()` calls main's `showPdf(frame, url)`. Every start goes through `load()`: the immediate one, **Show PDF** by click or Enter, and the new command (which clicks the buttons).
- `noteEditors.ts`, `appCommands.ts`, `editor.ts` and `editorHost.ts` merge cleanly. `editorHost.ts` keeps main's blob authorization.

### Tests run (all through gheavy)
- `tsc --noEmit` is clean.
- vitest passes for `pdfGate` (5 tests) and `livePreview`.
- Full suite (`full.sh`, 107 commands): 105 passed, including:
  - vitest on all files;
  - the strict `test-embed-typing.mjs`;
  - `test-canvas-hover.mjs`, `test-bases-links.mjs` and `test-relative-links.mjs`.
- `test-r27a.mjs` and `test-r27g.mjs` fail on main too.
- Tracked screenshots were restored.

### Net line change (this round, dbf918f..HEAD)
- Production: +168/−80, net +88.
  - `embeds.ts` holds most of it: the per-embed field and scan, the drawn spans, `paintedSpan`, and the command's helpers.
  - The rest: `noteEditors.ts` +9/−1 (copying entries and effects), `appCommands.ts` +4, and CSS +9/−2.
- Tests: +143 in `test-embed-typing.mjs`, and the unit test rewritten (68 lines changed).

# Review round 6 fixes (FIX_r6, review FAIL at f4e6181)

Every fix has a check with real CDP keys, clicks and pastes in `test-embed-typing.mjs`, and the gate has unit tests (`editor/pdfGate.test.ts`, and one in `editor/livePreview.test.ts`).
- They were proved against f4e6181 by putting back its production files and running a soft copy of the browser test that reports every check, plus both unit test files (`/tmp/grove-s1208-fw-scratch/on-old6.sh`, logs `old6-soft.log`, `new6-soft.log`, `old6-unit.log`). The files put back were `embeds.ts`, `livePreview.ts`, `render.ts`, `tables.ts`, `callouts.ts` and `appCommands.ts`.
- On f4e6181, 18 browser checks fail, covering every finding below, and 5 of the 15 unit tests fail.
- On this branch, all 196 browser checks and all 15 unit tests pass.

### What changed: one parse for the renderer and the gate, and the painter's own positions
Round 5's gate found PDF embeds with a regular expression, while Live Preview draws a PDF from the Markdown parse. A painted PDF was matched to the note by counting occurrences of its text. A per-view list of drawn spans held an embed drawn for the first time during an edit. All three are gone.

**One test for "this is a PDF embed".** `pdfEmbedFile(node)` in `embeds.ts` decides this for an Image or a `!`-WikiLink syntax node, and both users call it:
- Live Preview's `decorateImage` and `decorateEmbed`, so the note and every block it paints draw a `PdfWidget` for exactly these nodes;
- the gate.

**The gate (`pdfGate`) works from the editor's own parse.** After each change it parses the note with `markdownSyntax`, as the editor and every painter do.
- **Cost.** The parse is incremental: the previous text's tree is reused through `TreeFragment.applyChanges`, and each text is parsed once (a `WeakMap` keyed by `Text`). A note with no `.pdf` in it is not parsed at all.
- **What it adds.** A change made in the app (not `external`) adds each PDF embed that it touched (an insertion or replacement overlapping it, or a deletion inside it), and each embed that was not one before the change. The second case covers a code fence or a backtick deleted above or around it, a list marker typed above a blank line, or any other change of context, at any distance.
- **What it keeps.** An entry is kept only while its exact span is still a PDF embed in the parse. So a remnant left by an edit that undoes an embed goes, and so does text in code.
- **The bound.** The entries are never more than the note's PDF embeds.
- **Timing.** 1201 scattered edits of a 2000-line note (paragraphs of four lines) took 107 ms without PDFs and 217 ms with 20 PDF embeds, about 0.2 ms an edit. The test's ceiling is 3 s.

**A painted PDF's place comes from its painter (`sourceSpan` in `render.ts`).**
- Every widget painted from text is recorded with its painting and its offset there (`widgetDom`).
- A painting of the note's own text says where its offsets are in its block's text (`Painted.home`):
  - a table maps offset for offset;
  - a callout maps its title after `[!type] `, and each body line after its `> `.
- A PDF in a table in a callout goes through each painter in turn, ending at the editor's position for the outermost block.
- Text from elsewhere (another note, a preview) has no `home`, so its PDFs are not this note's.

**`PdfWidget`** waits exactly when an entry overlaps its span. **Show PDF** releases that span, and with it only that embed's entry.

### BLOCKER: a valid Markdown PDF embed in a table or callout bypassed the gate
`![scan](Broken.pdf 'Scan')` is drawn as a PDF, and the regex (double-quoted titles only) missed it.
- Checks (in each, Broken.pdf waits in its box inside the block, no viewer starts, nothing takes the focus, and every key typed straight after it lands in the note in order):
  - pasted into a table cell, then the cell left;
  - pasted at the end of a callout's body with a paragraph after it, so the callout paints it straight away;
  - also typed into a table cell. That one passes on f4e6181 too, because typing passes through `![scan](Broken.pdf)` with the paired `)`, which the old regex caught.
- **A code fence deleted above a table** exposes `![[Broken.pdf]]` in the table. It waits in its box, and the keys typed on land in the note.
- On f4e6181 all three proof checks fail: the viewer starts and its dialog takes the keys.
- Unit tests:
  - Live Preview's drawn PDFs equal the gate's entries for a paste of 13 forms. These include single-quoted, double-quoted and parenthesised titles, `#page`, `|size`, a remote URL, code, a comment, and `![](a b.pdf)`.
  - `![x](<c d.pdf>)` is not drawn as a PDF (its URL keeps the `<>`), so it is not held either. The old regex held it.

### SHOULD-FIX: the keyboard command
- **"Show the waiting PDFs on screen"** (`editor:show-waiting-pdfs`) now acts only on the waiting boxes that are drawn, not hidden, and inside the visible area. The visible area is the window, cut down by every box around the editor that clips.
- It clicks each one's **Show PDF**, so each releases only its own entry and starts now.
- It is offered only while such a box is on screen. So it is not offered in Source mode, or for a PDF in a folded callout, and an embed out of view keeps waiting.
- Checks:
  - A pasted Broken.pdf in view and a Locked.pdf 60 lines below. Ctrl+P, "show pdfs", Enter:
    - Broken.pdf's viewer starts at once, and its dialog takes the focus, as after a click on **Show PDF**. That is its stated effect: the user asked for it.
    - Clicking back into the note and pressing Ctrl+End, Locked.pdf still waits, nothing takes the focus, and the keys land.
  - In Source mode the command is not offered.
  - A pasted folded callout with Broken.pdf: the command is not offered. Unfolded by a click on its title, Broken.pdf still waits.
- On f4e6181, the old command, found by the same search, released Locked.pdf without showing it. Its viewer then started when Ctrl+End scrolled to it.

### SHOULD-FIX: stale entries, and untouched PDFs held by the drawn-span list
**Stale entries.** Entries are bounded by the parse, as above. Unit tests:
- an embed pasted into a fenced code block with blank lines adds nothing;
- deleting an embed's `!` drops its entry, and so does changing `.pdf` to `.txt`;
- a fence typed above an entry makes it code and drops it;
- typing, Backspace and Enter beside saved embeds, text in a table cell beside one, and a list marker at the top hold nothing.

**The drawn-span list is gone.**
- Check: a note with Doc.pdf 300 lines down. A split opened at the top does not draw it. In the first pane, Ctrl+End, then Shift+Ctrl+Home and Backspace delete everything above Doc.pdf, which brings it into the split's view during that edit.
- Doc.pdf is in its viewer in both panes. On f4e6181 it was held in both (`[["box"],["box"]]`).

### SHOULD-FIX: repeated source text in a painted block
- Painted PDFs are found by the painter's offsets, never by matching text, so repeats are unambiguous.
- Check: a callout with `` `![[Doc.pdf]]` `` in code and a saved `![[Doc.pdf]] saved`, and a second `![[Doc.pdf]]` pasted between them:
  - the saved one is in its viewer and the pasted one waits;
  - **Show PDF** starts the pasted one;
  - drawn again (Source mode and back), both are in their viewers.
- On f4e6181 both waited, and the shown one asked again after the redraw.

### Limits (recorded, not fixed)
- A damaged or locked PDF already in a note still starts the viewer when the note opens. This existed before FW.
- An embed written in a pane, with every pane of that note then closed, loads like any other when the note opens again.
- A note that is one very long paragraph is reparsed whole on each edit, as the editor's own parser does. A 2000-line single paragraph took about 6 ms an edit.
- An embed moved by a line move (Alt+Up or Alt+Down) is touched by the change, so it waits again.

### Integration with main 0163ba8 (read-only `git merge-tree`, no merge)
- `package.json` conflicts as before.
- `embeds.ts` has the same single hunk: take main's `createPdfFrame(fileName(path))` with this branch's `maxWidth`. The merged `load()` calls main's `showPdf(frame, url)`.
- `render.ts`, `tables.ts`, `callouts.ts`, `livePreview.ts` and `appCommands.ts` merge cleanly.

### Tests run (all through gheavy)
- `tsc --noEmit` is clean.
- vitest passes for `pdfGate` (7 tests) and `livePreview` (8).
- Full suite (`full.sh`, 107 commands), first run: 104 passed and 3 failed. Passes included vitest on all files, the strict `test-embed-typing.mjs`, `test-canvas-hover.mjs`, `test-bases-links.mjs` and `test-relative-links.mjs`. The 3 failures:
  - `test-search-commands.mjs` stopped with an unsettled await (the browser did not answer). Run again alone, it passed.
  - `test-r27a.mjs` and `test-r27g.mjs` fail on main too.
- After that rerun: 105 of 107 pass. The 2 left are the ones that fail on main.
- Tracked screenshots were restored.

### Net line change (this round, f4e6181..HEAD)
- Production: +202/−145, net +57.
  - `embeds.ts`: +135/−136.
  - `render.ts`: +34 (`sourceSpan` and the painted-widget record).
  - The rest: `callouts.ts` +16, `livePreview.ts` +12/−7, `appCommands.ts` +3/−2 and `tables.ts` +2.
- Tests: `test-embed-typing.mjs` +135/−14, `pdfGate.test.ts` +58/−16, `livePreview.test.ts` +20/−4.

# Review round 7 fixes (FIX_r7, review FAIL at 8bb9a58)

Proved against 8bb9a58 by putting back its `embeds.ts`, `render.ts`, `editor.ts` and `noteEditors.ts`, then running the soft copy of the browser test and the gate's unit tests (`/tmp/grove-s1208-fw-scratch/on-old7.sh`, logs `old7-soft.log`, `new7-soft.log`).
- On this branch, all 210 browser checks and all 15 unit tests pass.
- On 8bb9a58, the blocker's 5 checks fail.
- The visibility check cannot fail on 8bb9a58 (see below).

### BLOCKER: a callout's painter and the note's parse disagree
A callout paints its title and its body each from its own parse, without their `> `. The note's parse sees the callout whole. So `` > [!note] `label `` followed by `` > ![[Broken.pdf]]` `` is one code span to the note, but the body painter draws a PDF. Round 6 held only what the note's parse calls an embed, so this one loaded.

**The fix uses the painter's own parse.**
- The painter's parse is what draws a PDF, and the painter gives its exact place in the note (`sourceSpan`, which now also says whether a painter was involved).
- If the note's parse has a PDF embed at exactly that span, the round 6 rule decides: it waits when an entry overlaps it.
- If not, the two parses disagree, and nothing can say whether the user wrote it. Such a PDF waits.
- Its **Show PDF** records the span in the gate's new `shown` list. The list is mapped through changes and drops a span once any change touches it. It is copied to other panes with the release, and into panes opened later (`gateOf`).
- The cost of this rule: a saved note with such a callout asks once per open note too. Only text where the two parses disagree is affected.

**Check.** On a blank line, paste a two-line callout (`` > [!note] `label `` and `` > ![[Broken.pdf]]` ``) followed by a paragraph, with keys typed straight after.
- Every key lands in the note, in order. Nothing takes the focus, no viewer starts, and Broken.pdf waits in its box inside the callout.
- **Show PDF** starts it. Drawn again (Source mode and back), it stays in its viewer.
- On 8bb9a58 the viewer started, its dialog took the keys, and there was no box to click.

### SHOULD-FIX: work on every edit
- **No copy of the note.** The gate no longer copies the note into a string on any edit.
  - A note known to have no ".pdf" is checked only around what each change wrote.
  - The first look at a note scans it a piece at a time.
- **Parsing.** The parse reads the editor's text in place (`DocInput`), and reuses the last tree where the text did not change.
- **Embeds.** They are collected piece by piece through the tree (blocks and balancing groups), with each piece's embeds cached by the piece object (`WeakMap`). A block the parser reused is not walked again.
- **Unit timing:** 1201 edits of a 2000-line note in paragraphs took 67 ms without PDFs and 193 ms with 20 PDF embeds.
- **End-to-end timing.** CDP typing of 61 keys into a 2000-line note, timing each key's `EditorView.update` (state, gate, view), over three runs on the loaded build machine:

  | Note | Median, no PDF | Median, 20 PDF embeds |
  | --- | --- | --- |
  | Paragraphs | 0.4–0.6 ms | 0.5–1.0 ms |
  | One 2000-line paragraph | 6.2–12.4 ms | 12.0–12.4 ms |

  The browser test checks the paragraph note against a frame (16 ms) and reports the other.
- **Follow-up (not done here).** In the one-paragraph case the gate's parse repeats the editor's, about 6 ms an edit by the unit test. Reusing the editor's own tree would need the gate to settle after the editor parses, rather than inside the transaction. That widens the change.

### SHOULD-FIX: what "on screen" means for the command
- A waiting box counts only if:
  - its computed `visibility` is `visible`;
  - something of it is left after cutting it down by every ancestor that clips, starting from its own parent (a table that scrolls sideways, the note's scroller, the panes), and then by the window.
- **Check.** In a 2200 px wide window, a pasted table holds a long word and then `![[Broken.pdf]]`. The box sits past the table's right edge, scrolled out of the table's sight:
  - the command is not offered;
  - a mouse wheel over the table scrolls it sideways;
  - the command is then offered.
- **Why this check cannot fail on 8bb9a58.** In this app the table widget reaches 16 px past the note's scroller on each side, so a box scrolled out of a table is also outside the scroller, which 8bb9a58 already clipped by. No layout here separates the two tests. The new test is the one the command's name promises.

### NIT
The round 6 "Tests run" now gives the first full-suite result (104 of 107, 3 failures) apart from the count after rerunning the one that stopped (105 of 107).

### Tests run (all through gheavy, kept narrow as asked)
- `tsc --noEmit` is clean.
- vitest on all files: 2023 of 2024 passed. The failure was `shell/unlinked.test.ts`'s 300 ms timing guard (351 ms on the loaded machine), in code FW does not touch. It passed when run again alone (4 of 4).
- The strict `test-embed-typing.mjs` passed, twice.
- The soft copy and the gate's unit tests ran on this branch and on 8bb9a58, as above.
- The full browser suite was not run this round. The change is confined to the PDF gate, its widget and the editor's gate wiring.
- Tracked screenshots were restored.

### Net line change (this round, 8bb9a58..HEAD)
- Production: +133/−61, net +72.
  - `embeds.ts`: +122/−51. Most of it is the piece-by-piece walk, the `.pdf` checks, the `shown` list and the clipping walk.
  - The rest: `render.ts` +4/−3, `editor.ts` +5/−5 and `noteEditors.ts` +2/−2.
- Tests: `test-embed-typing.mjs` +72/−1, `pdfGate.test.ts` +7.

### Integration with main 0163ba8
Not integrated this round, as asked. It still conflicts in `package.json` and in the same `embeds.ts` frame hunk. Resolve the hunk with main's `createPdfFrame` plus this branch's `maxWidth`, after a PASS.

# Review round 8 fixes (FIX_r8, review FAIL at 3710640)

Proved by putting back older production files, then running the soft copy of the browser test and the editor's gate, Live Preview, block and footnote unit tests (scripts `/tmp/grove-s1208-fw-scratch/on-old8.sh` and `on-old8b.sh`):
- On this branch, all 223 browser checks and 58 unit tests pass.
- On 3710640 (its `embeds.ts` and `callouts.ts`), 4 browser checks fail, all for the blocker. 2 unit tests fail: the two-way callout reading and the parse that stops.
- On 8bb9a58 (also its `render.ts`, `editor.ts` and `noteEditors.ts`), 11 browser checks fail:
  - the round 7 backtick callout (5, one of them "nothing to click");
  - this round's blocker (4);
  - the two new on-screen checks (2).

  1 unit test fails. The parse-stopping test passes there, because 8bb9a58 searched the whole text for ".pdf" on every edit; it fails on 3710640, which this round fixes.

### BLOCKER: an edit that makes a callout paint a PDF the note's parse already had
In `> [!note]` followed by `>     ![[Broken.pdf]]`, the note's parse continues the paragraph and sees a PDF. The callout paints its body without `> `, where four spaces make indented code, so it paints none. Deleting the spaces up to the embed leaves the note's parse unchanged there: same span, not touched. Round 7's fallback then found it in the note's parse and loaded it.

**The fix: the gate reads the note both ways.**
- For each parse, it keeps two lists:
  - the PDF embeds in the note's own parse (`top`);
  - the embeds as Live Preview paints them (`paint`): a table from the parse of its text, a callout's title and body each from their own parse, and tables and callouts in a body or title again as they paint themselves. Offsets are mapped back through the `> ` exactly as the painter's `home` maps them.
- An edit holds an embed that is new, or touched, in either list. So when a change makes a block paint a PDF, the gate holds it whether or not the note's parse changed there, and in both directions (round 7's backtick case is the other one).
- **Shared code.** The callout's header, title and body, and the body-to-text offset map, now live in `calloutText.ts`. `callouts.ts` paints from it and the gate reads with it, so the two cannot drift. `blocks.ts` and the tests still import them from `callouts.ts`, which re-exports them.
- **Cost.** It is per tree piece as before: a block's two lists are cached with the piece, and a table or callout is parsed again only when its block is reparsed.
- **Safety net.** The draw-time fallback stays: a painted PDF that is not in the gate's `paint` list waits until shown. With the gate reading the painters, a saved callout like round 7's backtick case is now in `paint` and loads like any saved embed. Round 7's documented limit (it asked once per open note) is gone.

**Check.** The note `intro`, a blank line, `> [!note]`, `>     ![[Broken.pdf]]`, a blank line, `end`.
- Saved, the callout paints no PDF.
- With the caret just before the embed, in Source mode: Shift+ArrowLeft four times and Backspace delete the four spaces. ArrowDown twice and End go to `end`. Then Live Preview, and keys typed straight on.
- Every key lands, nothing takes the focus, no viewer starts, and Broken.pdf waits in its box in the callout.
- On 3710640 its viewer started, took the focus and lost the keys.
- **Why Source mode.** In Live Preview a saved PDF embed is drawn whenever the caret is beside it rather than inside it, as in Obsidian (`drawn` in `livePreview.ts`). The caret cannot reach the embed's start there without starting that saved PDF, on any version. So the deletion is made in Source mode and the result shown in Live Preview, which is the same gate path. The unit test makes the review's literal deletion.

### SHOULD-FIX: the parse after the last ".pdf" is gone
- Round 7 kept parsing once a text had a parse. Now a text gets a parse only when it has ".pdf" in it:
  - after a text without one, the gate looks only at what each change wrote;
  - after a text with one, it searches the whole text again (a piece at a time) only when a change took text from near a ".pdf".
- So once the last ".pdf" is deleted, typing parses nothing. A unit test watches the parser and checks this. Typed back, the embed is read and held again.
- **The long paragraph:** the gate's own parse of an edited 2000-line paragraph is still a follow-up. Medians from three strict runs under load:
  - 6.0–6.7 ms with no ".pdf" in the note;
  - 12.2–12.8 ms with 20 PDF embeds.
- **A slowdown caught and fixed.** One intermediate run measured 23 ms. The new walk had asked each node for its parent to find top-level blocks, which builds a node object per node. It now finds them by position, and the time is back to round 7's.
- **Paragraph notes** stay under 1 ms a key.
- **Not done:** removing the second parse means reusing the editor's tree after it parses, which widens the change, as recorded in round 7.

### SHOULD-FIX: on-screen check that tells the clipping apart
A pasted callout made to scroll (`.callout-content { max-height: 4em; overflow: auto }`, as a CSS snippet might) holds 12 lines and then `![[Broken.pdf]]`. The box is below the callout's sight but well inside the note's scroller (checked).
- **Scrolled away:** the command is not offered.
- **After a mouse wheel over the callout:** it is offered.
- **With the box `visibility: hidden`:** it is not offered.

8bb9a58 offered it in both the scrolled-away and the hidden case: both checks fail there and pass here.

The reviewer's remark stands: ancestors are clipped by their border boxes, so a few pixels of a scrollbar or border could count as on screen. Recorded, not changed.

### Tests run (all through gheavy, kept narrow)
- `tsc --noEmit` is clean.
- vitest `src/editor`: 263 of 263 pass.
- The strict `test-embed-typing.mjs` passed (223 checks).
- The soft copy and the unit tests ran on this branch, on 3710640 and on 8bb9a58, as above.
- The full browser suite was not run: the change is confined to the PDF gate and the callout painter's text reading.
- Tracked screenshots were restored.

### Net line change (this round, 3710640..HEAD)
- Production: +164/−58, net +106.
  - `embeds.ts`: +109/−22 (the painters' reading and the two lists).
  - `calloutText.ts`: +50, new (moved out of `callouts.ts`).
  - `callouts.ts`: +5/−36.
- Tests: `test-embed-typing.mjs` +47, `pdfGate.test.ts` +53/−2.

### Integration with main 0163ba8
Not integrated this round, as asked. The conflicts are unchanged: `package.json`, and the PDF frame construction in `embeds.ts`. Resolve with main's `createPdfFrame` plus this branch's width limit, keeping the shared `showPdf` path, after a PASS.

# Integrate main 8038b29

Local main 8038b29 (RV: Reading view spacing, the Live Preview/Reading toggle and editing feel) merged into rebuild/s1208-fw (`git merge main`, no rebase). Four files conflicted. Three things that merged without conflicts did not work together; each is fixed below.

### The conflicts
- **`package.json`, `test` and `posttest`:** every command from both sides, each once, checked against both versions (101 in `test`, 14 in `posttest`).
  - Main's `test-reading`, `test-reading-blocks` and `test-editing-feel` are kept.
  - This branch's `test-embed-typing` (after `test-math-typing`), and `test-bases-links` and `test-relative-links` (at the end of `posttest`), are kept.
- **`callouts.ts` imports:** main's list without `paintWith` (RV moved the callout body's block spacing into `render.ts`'s rhythm, so `callouts.ts` no longer paints it), plus this branch's `calloutParts` from `calloutText.ts`.
  - The painted text is unchanged by RV: its rhythm adds decorations, not text. So the PDF gate's reading of callouts and tables, done the way their painters do it, is still exact.
- **`livePreview.ts`:**
  - **Imports:** the union (this branch's `Prec`, main's `StateField`).
  - **Web embed:** this branch's rule for when it is drawn (`drawn(from, to)`: not while the caret is inside its source, so typed keys land where the caret is), with main's widget signature (no `reading` argument: RV draws the same widget in both views, so Ctrl+E keeps the frame).
  - **Extensions:** both kept. RV's `readingGaps` state field and this branch's `leaveEmbed` (Esc after "Edit this block"). `livePreview` lists `editingEmbed, footnotesField, readingGaps, livePreviewPlugin, …, linkClicks, leaveEmbed`.
- **`webEmbed.test.ts`:** both sides' expectations.
  - This branch's: drawn with the caret elsewhere on its line, source shown with the caret inside it.
  - Main's: Reading view draws the same widget as Live Preview (`read.eq(live)`).

### What the merged tree broke, and the fixes
**1. Typing straight after a PDF embed jumped to the note's start.**
- **Cause:** main hides the widget buffers around every `block-embed` (`blocks.css`), so that no empty line shows beside the embed. FW's PDF embed now has that class. A line that is only a drawn PDF then has no place for the caret at its end. The browser puts the selection at the note's start, and the editor reads it back: keys typed after completing `![[Doc.pdf]]` went in before "intro". The first strict run stopped there.
- **Fix:** Live Preview marks the line holding an empty caret at its end (`cm-caret-after`) or start (`cm-caret-before`). On that line only, the buffer beside the caret keeps its box.
  - Every other line keeps RV's spacing, and so does Reading view, which has no caret.
  - The cost: while the caret sits there, the line has the caret's own line beside the embed.

**2. A PDF's bytes stayed held after its embed was gone.**
- **Cause:** with fix 1, a click on "Show PDF" moves the focus to the button. The caret's line loses its class, and the editor draws the line again, so the embed is torn down and drawn anew. The click handler then loaded on the torn-down widget. Nothing released that, and the shared blob was never freed. Found by the check that "Show PDF" reads the file once: the next show read nothing.
- **Fix:** a PdfWidget already torn down does not load (`embeds.ts`, `load`). The one drawn in its place loads, from the gate that the click already released. Any other redraw during the click is covered too.

**3. ArrowDown passes a line that is only a block-level embed.**
- This is main's behaviour: RV's `test-editing-feel` walk allows passing such lines. It is kept.
- This branch's test reached the end of Doc.pdf's line with ArrowDown and End. It now uses ArrowRight from the end of "intro", then End. What it checks (Enter after a saved PDF: drawn in its viewer, not held) is unchanged.

### Checks (through gheavy, one job at a time)
- `tsc --noEmit` is clean.
- vitest on `livePreview`, `webEmbed`, `blocks` (the callout tests), `pdfGate` and `footnotes`: 70 of 70 pass.
- Browser tests:
  - `test-reading.mjs` passed (61 checks);
  - `test-embed-typing.mjs` passed (223 checks; typing medians as in round 8: under 1 ms a key in paragraphs, 6.3/12.2 ms in one 2000-line paragraph without and with PDFs);
  - RV's `test-reading-blocks.mjs` (64) and `test-editing-feel.mjs` (16) passed too, as the caret rule touches block embeds.
- Before fixes 1 and 2, the merged tree failed `test-embed-typing` (keys at the note's start, then "Show PDF reads it once"). Both were reproduced in isolation: bytes still held after a reset with the caret rule and no guard.
- No full suite and no release build, as asked. Tracked screenshots were restored.

# Integrate main d460e82

Local main d460e82 (PQ: multiline paste in a Properties value) merged into rebuild/s1208-fw after 9500df7 (`git merge main`, no rebase).
- **Conflict:** only `rebuild/app/package.json`. `test` now has main's `test-property-paste.mjs` and this branch's `test-embed-typing.mjs`; `posttest` keeps this branch's `test-bases-links.mjs` and `test-relative-links.mjs` at the end.
- **Check:** against `git show` of 9500df7 and of d460e82, no command from either is missing, none is duplicated, and none was added. `test` has 100 commands, `posttest` 14. Every other script and field is as in main.
- **No source code changed in this step.** PQ's `propertyFields.ts` and its test come in as main has them.
- **Not built or tested here, as asked.**
- **Not done, as asked:** review int1's two SHOULD-FIX items and its NIT stay open:
  - with two PDFs on one line, the caret line's buffer can come back beside the earlier one;
  - a pending PDF load can finish after teardown;
  - a test comment mentions Reading view.
