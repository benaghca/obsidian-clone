# S1208 SN: footnote marker wrap, link-menu hint in a narrow split, footnote popovers, and a sixth real-app day

Branch `rebuild/s1208-sn` from local main c676adb8. The day's findings, with steps, are in
`rebuild/S1208_SN_FINDINGS.md`.

## What changed

1. **A footnote marker stays with its word** (SB finding 5). `footnoteDecorations` (footnoteView.ts)
   puts a `cm-footnote-keep` mark (`white-space: nowrap`, editor.css) around the word before the
   marker and the punctuation right after it. The marker is a replace widget with a zero-width
   `<img>` buffer on each side, and a line may break at either. The mark is `inclusiveEnd`:
   without it CodeMirror leaves a mark that ends where a replaced range ends outside the widget
   (the first attempt marked only "days."; found with a debug label showing the marker's parent
   element). Capped at 24 characters before and 12 after. Live Preview and Reading view share the
   decoration; a marker whose source is shown, an unresolved footnote and a marker with no word
   beside it get no mark. The widget, its hover and its click are untouched.
2. **The `[[` menu fits its pane and its hint wraps** (SB finding 6). The menu was drawn 480px
   wide from the caret and the pane clipped it (rows and footer). `wikilinkComplete.ts` now sets
   `--link-menu-room` on the editor's `.workspace-leaf` (when the menu opens, and again when the
   pane or window resizes while it is open), editor.css caps `max-width` with it, and `menuShift`
   keeps the left edge inside the pane as well as the window. The three hints are `nowrap` spans in
   a footer that may wrap. At a normal width nothing changes (the room only caps). No transition,
   no animation, placed in the same frame as before. The table cell's menu (RZ) is unchanged.
3. **Footnote popovers open again** (found on the day; already gone on c676adb8). The hover code
   looks up the hovered element's editor with `EditorView.findFromDOM`; CodeMirror 6.43's version
   returns null for an element inside a widget (the link in the marker), so no popover opened,
   in Reading view or with Ctrl in Live Preview. `editorOf(el)` in hoverPreview.ts starts from the
   element's `.cm-editor`.
4. **Settings copy**: the General page's note on the `.obsidian` folder is now a sentence
   (`OBSIDIAN_FOLDER_NOTE`).

## Tests (each fails on c676adb8)

`scripts/test-s1208-sn.mjs` (added to `npm test`), real pointer and key input in headless Chromium:
- marker: sweeps the editor width from 300 to 520px in 2px steps, in Live Preview and Reading view,
  and checks that the superscript is on the line of the character before it. On c676adb8 four
  widths fail in each view (376, 378, 380, 382); with the fix none.
- popover: plain hover in Live Preview opens nothing, Ctrl+hover opens the footnote with its text,
  it closes when the pointer leaves, a plain hover in Reading view opens it, a click scrolls to the
  note. With c676adb8's hoverPreview.ts the two hover checks fail.
- hint: at a normal width the hint is one line inside a menu at most 480px wide and reads as before,
  with no transition or animation; after Split right in a 760px window the menu lies inside its
  pane, every part of the hint lies inside the menu, on three lines. On c676adb8 the menu was
  320-758 in a pane 552-760 and the hint was cut off.
- `footnotes.test.ts`: the marks cover "days.[^a]," and "more.[^a]", none for the marker the caret
  is on or for a marker with no word beside it (fails on c676adb8: no marks).
- `obsidianStore.test.ts`: the Settings note reads as a sentence (fails on c676adb8: no export).
- `test-r27c.mjs` and `test-round22b.mjs` asserted `white-space: nowrap` on the footer to mean one
  line; they now measure the footer's height (under three line heights), which is what they meant.

## Checked in the real app

Real Tauri debug build of c676adb8 on WebKitGTK, in a private headless sway only (see the findings
file for the setup), real hover, click and typing: the marker at the width where it used to
orphan (Live Preview and Reading view); the hint in 356px and 270px panes; the footnote popover on
hover in Reading view (nothing before); RZ's table-cell menu (`[[Grove la` typed in Compost's table
in a 610px pane: it opens inside the pane, hint on one line, as before). Quit and reopen restores
the layout.

## Checks run through gheavy

`tsc --noEmit` clean; `vitest run` passes; each of the 120 commands of `npm test` run one by one on
the final tree: all pass except the four known on main (test-r27a, test-r27g, test-canvas-notes,
test-math), with the same assertions as before. test-round18 ("Reading embedded H1 follows the
Reading heading size and padding"), outside that list, fails the same way on c676adb8's sources
(SB logged it on b02b993) and was not touched. The counter-checks ran with c676adb8's version of
each changed source swapped in through the gate, and the tree was restored after each.

## Net lines since c676adb8 (`git diff --numstat`)

Source: footnoteView.ts +16/-2, wikilinkComplete.ts +27/-6, hoverPreview.ts +7/-2, editor.css
+7/-1, settings/obsidian.ts +4, sections.ts +2/-1. Tests: test-s1208-sn.mjs +118,
footnotes.test.ts +8, obsidianStore.test.ts +6, r27c and round22b ±1 each, package.json ±1.

## Left (with steps, in the findings file)

- `[[` in a new Canvas text card is clipped to the card (needs RZ's card rules revisited).
- A pane under about 300px wraps wider than itself.
- A long row in a narrow `[[` menu ends at the menu's edge without an ellipsis.
