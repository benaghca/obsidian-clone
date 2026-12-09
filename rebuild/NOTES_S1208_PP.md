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

## Review r1 fixes

The independent review of c84a4f9 (VERDICT: FAIL) found one blocker, three should-fix items and one nit. All are fixed in this round.

- **Blocker, a quoted value could be rewritten without any change.**
  - A YAML string such as `multi: "See [[Target]]\nSecond line"` decodes to a real newline. Entering the field and leaving it unchanged, or pressing Escape, flattened the newline to a space and wrote the value back.
  - `editable` now compares the field's raw text with the value as read, before any normalization. Unchanged means no write. Escape sets a cancel flag, so the blur it causes writes nothing; any typing clears the flag.
  - This also covers values without links, which had the same flatten-on-blur path before PP.
- **Should-fix, caret mapping.**
  - Each shown part now records its whole source span. A link records its full `[[...]]`, not only its end.
  - A hit inside a label's text walks up to its link and takes the nearer end of the `[[...]]`. A boundary before a link maps to the link's start.
  - A press in the field's padding above or below the text is hit-tested on the nearest line. Chromium alone answers "start of the field" there.
- **Should-fix, scanner.** `textLinks` now takes no `[` (or newline) inside a link, as the editor's parser does (`syntax.ts`). In `See [[unfinished and [[Target]]`, only `[[Target]]` is a link, and clicking it opens Target. Before, the click created a note named after the broken text.
- **Should-fix, right-click and drag.**
  - Right-click on a property row now opens the property menu that the row icon opens (Property type, Cut, Copy, Paste, Remove). That covers the name, the icon, a link, and a value shown with its links.
  - Before, right-click on the block did nothing: the editor ignores events in the widget, and the app suppresses the browser menu. A field being typed in, or the name input, is left alone.
  - A right press on a shown value no longer starts editing it. The browser check now also covers a real drag across a shown value, and a drag off a link.
- **Nit:** the new hover colour and focus ring are scoped to `.property-text .property-link`. List pills and Bases are unchanged.

FW's files are not edited: `bases/cells.ts`, `editor/embeds.ts`, `links/internal.ts`, `shell/hoverPreview.ts`, `workspace.ts` and `styles/bases.css`.

## Tests

- **Regression check:** `scripts/test-property-links.mjs` runs in headless Chromium at 1280×800 with a real pointer and keyboard on the mock vault, and is now part of `npm test`. It fails on 1a9b644 at its first check. It had 23 checks in the first round and now has 46, all passing (see the review r1 additions below). It covers:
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
- **Review r1 additions to the browser check, now 46 checks:**
  - right-click on a link and beside the links: the property menu, up 0.8 ms after the `contextmenu` event on its first open, with no link followed, no editing and no write;
  - a click before the "d" of "and" puts the caret at raw offset 19, and an `X` typed with no caret move lands there;
  - a click in the field's padding above a link's label puts the caret after its `]]`, and a typed `Y` lands there;
  - a quoted `"…\n…"` value: entering and leaving it unchanged, and typing then Escape, each leave the editor's document and the file byte for byte, checked after the 300 ms save delay;
  - the link after an unclosed `[[` opens PpTarget and creates no file;
  - a real drag across a shown value edits it, with the caret at the press point and no selection, no link followed and no write;
  - a drag off a link follows nothing and edits nothing.
- **On the reviewed head c84a4f9:** the new checks were run in a scratch worktree with failing checks logged instead of stopping the run, and with sections cut so each later one could run. These fail there:
  - the nested-link display, and its click, which created a note;
  - both right-click checks: no menu, and a right press started editing;
  - the padding caret (offset 0, and the `Y` went elsewhere);
  - the unchanged leave, in the editor and on disk;
  - Escape after typing, in the editor and on disk.
  - The drag checks pass on c84a4f9 too. They add the right-click and drag coverage the shared rules ask for and pin existing behaviour; they guard no changed behaviour.
- **Unit test:** `src/editor/propertyFields.test.ts` has 3 tests for `textLinks`: places, targets, labels, relative paths, and embeds, empty and unclosed links left as text. Review r1 added a 4th: no `[` inside a link, and recovery at the next `[[`. It fails on c84a4f9.
- **Type check:** `tsc --noEmit` passed.
- **Full suite:** `npm test` ran once at the end through the gate. The failures it hit were already on main; see Checks.

## Checks

All commands ran through gheavy, one at a time.

**Review r1 round:**
- `tsc --noEmit`: clean.
- Full `vitest run`: 2061 tests, all passing.
- `test-property-links`: 46/46.
- Passing: `test-template-merge`, `test-template-create`, `test-bases-edit`, `test-bases-cards`, `test-bases-fit`, `test-bases`, `test-settings-import` and `test-obsidian-vault`.
- The full `npm test` chain was not rerun. It stops at `test-r27a`, which already failed on main, as below.
- Rewritten screenshots were restored. The scratch worktree `/tmp/grove-s1208-pp-old` was removed.

**First round:**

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

Against main 1a9b644, 6 app files, +488 / −5:

- code: `propertyFields.ts` +142 net, `properties.ts` +13 net, `properties.css` +9;
- tests: the browser script +287 and the unit test +38;
- `package.json`: 1 line.

Review r1 alone: +237 / −23, notes included.

## Known gaps

- Links to missing notes aren't drawn faded in the Properties block, unlike the editor's unresolved links. A click still creates the note.
- List pills still don't preview on Ctrl+hover and can't be reached with Tab. That was left alone to keep this round to text values. The same `data-href` attribute would add the preview, but list pills also draw Bases table cells.
- A Markdown link `[text](note.md)` or a bare URL in a text value is still shown as text. The brief asked only for `[[links]]`.
- While a value shows links, a mouse drag over it starts editing at the press point instead of selecting text to copy. The browser check pins this behaviour. Enter on the row, or a click, gives the raw text to select.
- An edited value with a newline is still saved on one line, with the newline as a space, as before PP. Only an unchanged value or Escape is guaranteed to leave the source as written.
- On focus, the value's suggestion list can show the value itself, so the first Escape may only close that list. This is existing suggest behaviour for every value field.
