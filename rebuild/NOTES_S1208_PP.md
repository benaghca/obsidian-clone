# S1208 PP: links in a note's Properties block

Branch `rebuild/s1208-pp`, from local main 1a9b644. The gap comes from FW's known gaps: a text property's `[[link]]` showed as raw text in the note's own Properties block. List properties already drew their links as pills.

## Before

- The gap was confirmed in the app before any change. The new `scripts/test-property-links.mjs` ran against 1a9b644 and failed at its first check, "a text value's [[links]] are links".
- A text value was always an editable plain-text field. `related: See [[PpTarget]] and [[PpTarget#Part|the part]] today` read exactly as written: no link, no click, no preview and no Tab stop.

## After

The change is in `editor/propertyFields.ts` (`editable` and the new `textLinks`) and `editor/properties.ts` (the `text` case of `Block.value`). While a text value with `[[links]]` is not being edited:

- **Display:** each link shows as a link (`.property-link`, accent colour, underline, pointer cursor). The alias is its text when there is one. A heading or block link reads `Note > Heading`, which matches how the outline labels heading links. The text around the links reads as written.
- **Mouse:**
  - A click follows the link through the editor host's `openLink`, from this note's pane.
  - Ctrl+click and middle-click open it in a new tab.
  - A link to a missing note creates it, as editor links do.
- **Ctrl+hover:** shows the page preview, as editor links do. Each link carries `data-href`, which `shell/hoverPreview.ts` already reads; that file is unchanged. A plain hover shows no preview.
- **Keyboard:**
  - Tab from the name field reaches each link in turn, and Enter on a focused link follows it.
  - The links have a `:focus-visible` ring.
  - Enter on the row edits the value, as before.
- **Editing:**
  - A click beside the links edits the text as written, with the caret where the click was. The click point is mapped back to the raw text, so a click after the links puts the caret at the end.
  - Enter or leaving the field saves, and the links show again.
  - Escape drops the edit and shows the links again.
- **Front matter:** unchanged by drawing, hovering, following links or Escape. Typed text is saved as written, through the existing setter. No new format.
- **Relative links:** `"[[../PpTop]]"` in `PpDir/PpNote.md` opens `PpTop.md`. The existing opener resolves from the pane's note, so none of FW's files needed a change.
- **Unchanged:**
  - Values without links behave exactly as before; the field stays the same editable span.
  - Bases cells, which pass their own writer to `propertyValue`, keep their current display, so FW's and BV's areas are untouched.
  - List pills and the File properties view's other types are unchanged.

FW's files are not edited: `bases/cells.ts`, `editor/embeds.ts`, `links/internal.ts`, `shell/hoverPreview.ts`, `workspace.ts` and `styles/bases.css`.

## Tests

- **Regression check:** `scripts/test-property-links.mjs` runs in headless Chromium at 1280×800 with a real pointer and keyboard on the mock vault, and is now part of `npm test`. It fails on 1a9b644 at its first check and passes all 23 checks now. It covers:
  - the links drawn with alias and heading, and plain text left alone;
  - no file write;
  - a plain hover with no preview, the pointer cursor, and the Ctrl+hover preview;
  - a click opening the note, and a relative link opening from the note's folder;
  - Ctrl+click opening a new tab;
  - a click beside the links editing raw text with the caret at the click;
  - real typing plus Enter saving exactly the typed line, with the other lines untouched, and the new link drawn;
  - a click before the links;
  - Escape;
  - Tab to each link, and Enter following one;
  - Enter on the row editing the value.
- **Unit test:** `src/editor/propertyFields.test.ts` has 3 tests for `textLinks`: places, targets, labels, relative paths, and embeds, empty and unclosed links left as text.
- **Type check:** `tsc --noEmit` passed.
- **Full suite:** `npm test` ran once at the end through the gate. The failures it hit were already on main; see Checks.

## Checks

All commands ran through gheavy, one at a time.

- `node scripts/test-property-links.mjs`: failed on 1a9b644 (the gap), and 23/23 pass with the change.
- `npx vitest run src/editor/propertyFields.test.ts`: 3/3.
- `npx tsc --noEmit`: clean.
- `npm test`, run once:
  - Vitest: 135 files and 2060 tests, all passing.
  - The chain stopped at `test-r27a.mjs` on "status bar is a right-hand cluster". That check fails the same way on unchanged main 1a9b644, run alone in a scratch worktree, so it was already failing.
- Every later script in the chain was then run once, one after another, inside one gate slot:
  - 53 passed, including `test-property-links`, `test-bases*`, `test-settings-import`, `test-obsidian-vault` and `test-template-*`.
  - 3 failed, and each fails identically on unchanged main 1a9b644, so none is caused by this change:
    - `test-r27g`: the empty tab's action pills style;
    - `test-canvas-notes`: the browser can't resolve `@codemirror/state`, the bare package name, when the script runs;
    - `test-math`: "KaTeX fonts are loaded from the app itself".
- Screenshots and fixtures the scripts rewrote were restored with `git checkout`. The scratch worktree at `/tmp/grove-s1208-pp-main` was removed.

## Net line change

6 files, +293 / −3:

- code: `propertyFields.ts` +99, `properties.ts` +5/−2, `properties.css` +9;
- tests: the browser script +150 and the unit test +29;
- `package.json`: 1 line.

## Known gaps

- Links to missing notes aren't drawn faded in the Properties block, unlike the editor's unresolved links. A click still creates the note.
- List pills still don't preview on Ctrl+hover and can't be reached with Tab. That was left alone to keep this round to text values. The same `data-href` attribute would add the preview, but list pills also draw Bases table cells.
- A Markdown link `[text](note.md)` or a bare URL in a text value is still shown as text. The brief asked only for `[[links]]`.
- While a value shows links, a mouse drag over it starts editing instead of selecting text to copy. Enter on the row, or a click, gives the raw text to select.
