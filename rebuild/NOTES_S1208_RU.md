# S1208 RU: notes (canvas file cards, first open, FW int1 should-fix items)

Builder: Claude. Branch `rebuild/s1208-ru` from local main `b91c6d3`, in the FW worktree (`/mnt/build/grove-s1208-fw`). Every build and test ran through `gheavy`, one at a time.

## How it was checked

- **Real app:** a private headless sway (`WLR_BACKENDS=headless WLR_LIBINPUT_NO_DEVICES=1`, its own config and socket under `/tmp/grove-s1208-ru-run.*`), the existing debug Grove binary (`/mnt/build/cargo/grove-s1208-rd/debug/grove`, which loads its page from this worktree's Vite on port 1420), a fresh XDG config/data dir per launch, and the test vault `/tmp/grove-s1208-ru-vault`.
  - Input came from a virtual pointer and US-keymap keyboard on that socket (RA/RD's `vinput.py`, copied to `/tmp/grove-s1208-ru-harness`). Screenshots came from `grim`.
  - The app, `grim` and the input tool ran only with `WAYLAND_DISPLAY` set to the private socket path, `GDK_BACKEND=wayland` and `DISPLAY` unset. Nothing ran on the user's display.
- **Headless Chromium:** `scripts/test-s1208-ru.mjs` (new, in `npm test`) runs against the mock vault with native CDP pointer and key events.
- **Before:** the same script with `CHECK_SOFT=1` against b91c6d3's product files (`git checkout b91c6d3 -- <files>`, then restored), keeping the new test and the mock's `?nowelcome`.

## 4. A canvas file card shows the note's name twice

**Before, in the real app (b91c6d3).** `Board.canvas` has four file cards:
- `Project Alpha.md`, starting with `# Project Alpha`, showed the name three times: the label above the card, the card's own bold title, and the H1.
- `Meeting.md` has front matter, then `# Meeting`. It showed the same three.
- `Other note.md` (no heading) and `Renamed.md` (`# Different heading`) showed the label, the title, then the body.

**Obsidian:** its canvas file cards show the note through an embed with the inline title (when *Show inline title* is on) above the note's own text, and it does not compare the two. So Obsidian repeats the name too. It is the same duplication users hide with a CSS snippet. On a card, which is a fixed box, the repeat costs a full heading line of the card's content, so leaving it out is clearly calmer. Grove's note view is unchanged; it repeats the inline title and H1 exactly as Obsidian does.

**Change (`src/canvas/spacing.ts`, `src/canvas/view.ts`):**
- `opensWithName(state, name)` checks whether the card's text opens with an H1 that is the note's name. The text is after front matter, as the card paints it; the label is compared with `headingLabel`, so a closing `#` and spaces don't count.
- If so, the card leaves out its own `.canvas-note-title`.
- The label above the card still names it. A card whose H1 says something else, or with no heading, is unchanged.
- Editing the card reuses whatever title the painted card had, so editing matches too. Typing the H1 into something else brings the title back when the card is painted again, and changing it back takes the title away.

**Editing the card (`src/styles/canvas.css`).** Editor headings carry 16px top padding (`editor.css`), the first line included. With the title gone, the H1 is the card's first block, painted with no space above it. A double-click to edit then moved it 16px down (seen in the real app). The card editor's first-line heading now has no top padding.
- Measured in Chromium: H1 top 17px painted → 17px editing (card without a title), and 61 → 61px (card with a title, as on b91c6d3).

**After, in the real app:**
- `Project Alpha` and `Meeting` show the H1 alone, at the y where the title was (242px on screen).
- `Other note` and `Renamed` are unchanged.
- A real double-click on the H1 opens the card editor with the H1 in place. End, then typing ` v2`, and Escape saved `# Project Alpha v2` to the note, and the card showed `Project Alpha` above `Project Alpha v2` again.
- The `.canvas` file is untouched.

## 6. First launch with no saved layout opens `vault.notes[0]`

**Before, in the real app (b91c6d3):** with a fresh XDG dir (no saved layout) on a vault with no `Welcome.md`, the first note in sorted order, `2026-10-10`, opened.

**Obsidian:** a vault opened for the first time without a `workspace.json` shows an empty tab. Its own `Welcome.md` comes from the workspace of a vault Obsidian itself created.

**Change (`src/main.ts`):** with nothing to restore, Grove opens `Welcome.md` if the vault has one (as before, so the sample vault and Obsidian-made vaults are unchanged), or else leaves the empty tab. The empty tab offers New note, New canvas, New base, and Go to file. This also covers a saved layout with only empty tabs, which `restoreLayout` treats as nothing saved. Open daily note on startup still runs afterwards.

**After, in the real app:** "New tab" with those four actions, and the file tree as before.

## FW int1 SHOULD-FIX 1: the caret-line buffer exception (`livePreview.ts`, `blocks.css`)

**Before (b91c6d3), note `intro\n![[Doc.pdf|200]]![[Doc2.pdf|200]]\nafter`:**
- **Chromium:** the PDF line is 984px tall.
  - ArrowRight from the end of `intro` puts the caret at the line's start. The `cm-caret-before` class then restored the buffer before *each* PDF, so the line grew to 1040px: an empty line beside the second PDF as well. This is the review's case.
  - End from there goes (CodeMirror's line boundary) to between the two PDFs. No class covers that place, so the caret had no box there and was read back as position 0, where typed keys would go.
- **Real app (WebKitGTK):** the caret could not get onto that line at all. End then ArrowRight, then End, left the caret after `intro`, and a typed `X` landed there (`introX`). With one PDF on the line, ArrowRight then typing worked.

**Found on the way, on b91c6d3:** the line classes themselves (`cm-caret-after`/`-before`, a line decoration added when FW integrated RV) made CodeMirror draw a block embed that starts the line again each time the caret came to or left the line's edge.
- A web page reloaded: `test-web-embeds.mjs` fails on b91c6d3 at "with the caret on its line it stays drawn".
- A PDF got a new viewer frame. A mutation trace showed the `.web-embed` element removed and a new one added.
- With the caret-line loop switched off, the frame stayed.

**Change (`livePreview.ts` `caretEmbeds`, `blocks.css`):**
- No line decoration. The block embed just before the caret gets `is-caret-after`, and the one just after it `is-caret-before`, on the widget's own element. They are found through the Live Preview decorations that end or start at the caret, matched to the line's `.block-embed` elements by `posAtDOM`.
- CodeMirror ignores changes inside a widget's element, so nothing is drawn again.
- CSS keeps only the buffer between such an embed and the caret:
  - at the line's start, the first buffer;
  - at its end, the last;
  - between two embeds, the two buffers there, which share one line box.
- This works for any number of embeds on the line.
- Beside the caret, the line's `.cm-reading-text` span is a block, not `display: contents`. Chromium moves a caret out of a span with no box after a native key press: a dispatched selection kept position 18, the real End key ended at 0. Typed text at the line's end also landed on the next line.
- **When the classes are set:** in the step where CodeMirror reads the content's attributes. The function adds no attributes and runs on each update, after the DOM is drawn and before the caret is put in it. WebKitGTK moves a caret it is given where nothing has a box at once. In an update listener, after the caret was set, the real app lost the caret again.

**After:**
- **Chromium (test):**
  - Line start: buffer 0 only, 984 → 1008px.
  - End: caret 18 (between), buffers 2 and 3 only, 1016px. `Z` typed lands between.
  - End: caret 31 (line end), the last buffer only, 1008px. `W` typed lands at the line's end.
  - Through all of it both PDF viewer frames stay the same elements.
  - `test-web-embeds.mjs` passes again.
- **Real app (WebKitGTK), keys only:** `1`, `2` and `3` typed at the line's start, between and at its end landed there (`1![[Doc.pdf…`, `…]]2![[Doc2…`, `…]]3`). Only one line of room opened, beside the caret.

**Harness note:** a click on a PDF puts the keyboard focus in its viewer. Ctrl+O there opened WebKit's own GTK file dialog (inside the private sway), and typed keys go nowhere. Those runs were redone with the editor focused and keys only.

## FW int1 SHOULD-FIX 2: a pending PDF load after teardown (`embeds.ts`)

Teardown released the holder but left `held === mine`, so a read still pending would attach the frame to the removed box and hand it a URL that is being revoked. Teardown now sets `held = null`, so the completion and failure callbacks see they no longer hold it.

This is not visible in the app: the box is already gone. It is shown in Chromium with reads slowed to 1.2s. Ctrl+A then Backspace takes the embed down before its bytes arrive.
- **b91c6d3:** the removed box got its iframe and `is-loaded`.
- **Now:** neither.

**Known gap:** image and audio/video embeds (`ImageWidget`, `MediaWidget`) have the same pattern (no `held = null` on teardown). They were left as they are; the review named the PDF.

## NIT

`scripts/test-embed-typing.mjs`: the comment no longer blames Reading view for ArrowDown passing a line that is only a block embed. Its widget buffers are hidden in Live Preview as in Reading view.

## Tests

`scripts/test-s1208-ru.mjs` (added to `npm test`):

- Canvas: the card whose note opens with `# Same Name` has no title, and its H1 is the first thing in the card; its label still names it. A card with another H1 keeps its title. Hover, then a double-click on the H1 edits it, with the H1 in the same place (±1px) and no title. Typed End + ` plan` and Escape brings the title back and saves the note. Backspace ×5 and Escape takes it away again. The `.canvas` bytes are unchanged.
- Two PDFs on one line: what each caret position shows and where typed keys land, as listed above. The two viewer frames stay the same elements while the caret moves to the line's start, between the PDFs, and to its end.
- PDF teardown with slowed reads: as above.
- First open (`?nowelcome`, local storage cleared, page loaded again): no note open, one empty tab, its actions shown. A real click on Go to file focuses the switcher, and typing `Ideas` then Enter opens `Ideas.md`.

**New code:** 34 checks pass.

**On b91c6d3** (`CHECK_SOFT=1`), 15 checks fail:
- the repeated title (painted, while editing, and after the H1 is put back);
- the line start restoring buffers 0 and 3 (984 → 1040px);
- End reaching 0, and `Z` landing at the note's start;
- End again, with `W` landing after `intro`;
- both no-redraw checks (the viewer frames replaced);
- the late viewer attaching to the removed box (`is-loaded`, an iframe on a blob URL);
- `Big note.md` opening on first launch, and the two switcher checks after it.

**Full `npm test` list,** run command by command (the chain stops at the first failure). 113 of 116 commands pass, including `tsc`, geometry and every canvas, embed, reading, PDF, web-embed and Bases script. The three that don't:
- `vitest run`: exit 127, because the runner called it without npm's bin path. Run separately with `npx vitest run`: 136 files, 2072 tests passed.
- `test-r27a.mjs` "status bar is a right-hand cluster": RD finding 9b. Chromium 158 reports `justify-content` as `flow-end`. It fails the same way on main.
- `test-r27g.mjs` "pills are 13px normal text, padded 8px 12px, with the icon and label on the left": it fails the same way on RD's baseline run (`/tmp/grove-s1208-rd-harness.3MXdu2/old-r27g.log`). Nothing in RU touches pills.

## Net line change

Against b91c6d3: +240 / −26 (net +214). Of that, 169 lines are the new test.

- Product code and CSS: +65 / −23. That is `spacing.ts` +7, `view.ts` 2/2, `embeds.ts` +3, `livePreview.ts` +38/−14 (most of it the comment on `caretEmbeds`), `main.ts` +4/−1, `blocks.css` +9/−6 and `canvas.css` +2.
- Mock: `?nowelcome`, +3 / −1.
- `test-embed-typing.mjs` comment: +2 / −1.
- `package.json` (test list): 1 / 1.

## Not done

- No Obsidian or other app was run for comparison. The Obsidian behaviour above is from its documented and widely reported behaviour.
- Grove's note view keeps the inline title above a same-named H1, as Obsidian does. Only the card changed.
- The canvas card title still ignores *Show inline title* (Obsidian's cards follow it). Unchanged and logged here.
