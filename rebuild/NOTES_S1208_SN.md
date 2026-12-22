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
Reading heading size and padding") is not in the `npm test` list and was not part of that run: it
was a separate check, and it fails the same way on c676adb8's sources (SB logged it on b02b993), so it is not a
fifth failure of the run. It was not touched. The counter-checks ran with c676adb8's version of
each changed source swapped in through the gate, and the tree was restored after each.

## Net lines since c676adb8 (`git diff --numstat`)

Source: footnoteView.ts +16/-2, wikilinkComplete.ts +27/-6, hoverPreview.ts +7/-2, editor.css
+7/-1, settings/obsidian.ts +4, sections.ts +2/-1. Tests: test-s1208-sn.mjs +118,
footnotes.test.ts +8, obsidianStore.test.ts +6, r27c and round22b ±1 each, package.json ±1.

## Left (with steps, in the findings file)

- `[[` in a new Canvas text card is clipped to the card (needs RZ's card rules revisited).
- A pane under about 300px wraps wider than itself.
- A long row in a narrow `[[` menu ends at the menu's edge without an ellipsis.

## Review r1 fixes

Review (Codex, `1ff8e674`): FAIL with no blocker, three should-fixes, one nit.

- **Footnote mark can overflow breakable text, and split a surrogate pair.** `wordAround` (footnoteView.ts) now
  walks whole characters (a surrogate pair is one) and, in a script that breaks between any two characters (Han,
  Hiragana, Katakana, Thai, Lao, Khmer, Myanmar), keeps only the character beside the marker with it: the rest of the
  run can still wrap. Caps stay (24 before, 12 after). Tests: `footnotes.test.ts` (`。[^a]`, `文[^a]`, an emoji pair
  kept whole); `test-s1208-sn.mjs` sweeps a Han paragraph from 200 to 420px in Live Preview and Reading view and
  requires that the marker is on its character's line, that the kept span never runs past the editor, and that at
  most 8 characters are kept. On 1ff8e674 up to 37 characters were kept in each view. Real app: a 300px and a 200px
  pane drew the Han paragraph wrapping at every character with the marker after "。".
- **Menu width floor.** The 160px floor is gone: `menuRoom(paneWidth, scale)` is the pane's width in CSS pixels
  less 8 (at least 1), also for a zoomed card. The autocomplete list's own 250px minimum is now
  `min(250px, room)`, and a hint is an inline block that is as wide as its text up to the menu's width and wraps inside
  when it is wider. Tests: a 150px pane (menu 142px, 5 hint lines, inside the pane; on 1ff8e674 it was 552-712 in a
  pane 552-702 and the hint ran out), and `menuShift.test.ts` for `menuRoom` (150px, a 300px pane at 2x, 5px). A
  browser scenario with a scaled editor in a narrow pane was tried and dropped: the editor never opened a menu there
  on either version, which says nothing about the fix. RZ's table-cell menu: `test-table-links.mjs` passes.
- **Opening time.** The room is measured when a menu opens (the query went from none to some), not on every update;
  while it stays open the existing measure phase re-measures it. `test-s1208-sn.mjs` now records the menu's frames
  from the key that opens it: it first shows 45 ms (single pane), 52 ms (narrow split) and 46 ms (150px pane) after
  the key, and in the first frame it shows it is already at its final left, top, width and height (within 1px).
- **Record of the day.** Quick switcher and moving a note were done in the private real-app session with real keys
  and clicks and are in the findings file: Ctrl+O ranks and opens Hiring loop, Shift+Enter on "Zzq plan" creates
  Inbox/Zzq plan.md; dragging Grove launch onto Inbox moves the file, and its links and embeds (written by name)
  need no change and still draw.
- **Nit.** The test-round18 sentence above now says it is outside the `npm test` list.

Checks through gheavy on the final tree: `tsc --noEmit`, `test-s1208-sn`, `test-table-links`, `test-r27c`,
`test-round22b` pass; `vitest run` and `test-canvas-cards` each failed once on timing under load (a 10,000-row sort
at 54ms against a 50ms ceiling; "Six on-screen link cards load a frame") and passed on a rerun alone. Earlier in the
round on the same code: `test-r27r`, `test-r27t`, `test-links-embeds-edge-browser`, `test-reading`,
`test-reading-blocks`, `test-math-typing`, `test-s1208-sg`, `test-canvas-editing`, `test-canvas-board-menu`. With
1ff8e674's sources swapped in, the Han, 150px-pane and unit tests fail. Net since 1ff8e674: `git diff --numstat 1ff8e674`.

## Review r2 fixes

Review (Codex, `e1d70a41`): FAIL with no blocker, two should-fixes, one nit.

- **Footnote range starts inside a visible character.** `wordAround` (footnoteView.ts) now works on grapheme clusters
  (`Intl.Segmenter`; without it, marks and joiners stay with the character before them) instead of code points, and the
  script decision (Han, Thai, …) is made on the whole cluster: a Thai base with its tone mark is one cluster, so the
  range no longer starts between them, and a combining sequence or a joined emoji is never cut at the 24/12 caps. The
  scan windows are 200/100 UTF-16 units and drop a cluster the window may have cut. Tests (`footnotes.test.ts`): `ก้`,
  `e` + U+0301 (also 30 of them: exactly 24 kept), 60 emoji pairs (exactly 24 kept, past the old 96-unit cutoff), joined
  family emoji (12, and 30: exactly 24 kept), with the marker's tail kept whole. On e1d70a41 the Thai case gives
  `้[^a]` (the base outside).
- **Footer clipping at a tiny room.** The footer's and the "↵ to accept" line's horizontal padding is
  `min(12px, room / 8)` (still 12px from a room of 96px up), and both, and each hint, may break inside a word
  (`overflow-wrap: anywhere`). Browser test: panes of 56, 52, 48 and 44px (the room a 150px pane has at about 3x to 4x
  zoom; a Canvas card zoomed in) are each held to "the menu lies inside its pane and every part of the hint is inside the
  menu"; a pane this narrow may leave no room for a menu, so every width that opens one is checked and at least one
  must. The earlier 70px width did not tell old from new (the menu opened and the text fit either way) and was dropped;
  40px opens no menu on either version. The 150px case stays. RZ's table-cell menu shares the footer rule:
  `test-table-links.mjs` passes.
- **Nit: when the room is measured.** The condition is now `bracketQuery(update.startState) == null`: the read happens
  when a bracket query begins (an empty `[[` is a query), no longer again for the first typed character, and the comment
  says so. While the query goes on, `request()` measures in the measure phase as before.

(One work-in-progress commit of this round caught the gate's swapped-in old sources by mistake and the next commit
restored them; the final tree is `git diff e1d70a41` as stated above.)

Checks through gheavy on the final tree: `tsc --noEmit`, `test-s1208-sn`, `test-table-links`, `test-r27c`, `test-round22b`,
`test-r27r`, `test-r27t`, `test-links-embeds-edge-browser`, `test-reading`, `test-s1208-sg`, `test-canvas-cards`,
`test-canvas-board-menu` pass; `vitest run` passes (2,233 tests) after one run failed on a timing ceiling (a 5,000-element
drawing parse at 25.004ms against 25ms). With e1d70a41's sources swapped in, the four tiny-pane cases and the new
grapheme test fail. Real app (private sway): a Thai paragraph with a marker after a base-and-tone-mark letter drew the
marker after the whole letter in Reading view.

## Review r3 fixes

Review (Codex, `ae07fde9`): FAIL with no blocker, two should-fixes, one nit.

- **Footnote scan can start inside a flag.** A window cut in the middle of a run of regional indicators changes how they
  pair up, and dropping the first segment kept that shift. `wordAround` (footnoteView.ts) now reads the word before the
  marker from its start (the last space or the line's start, looking back at most 400 units), where a character boundary
  is certain, and segments from there. A word too long to reach its start gets no mark on its near side (a guess could cut
  a flag); the far side's window starts at the marker and was never in doubt. The fallback without `Intl.Segmenter` now
  pairs regional indicators from the start of the run and keeps skin tones and variation selectors with their emoji.
  Tests (`footnotes.test.ts`): 50 flags and one single indicator before the marker, behind 150 characters (past the old
  200-unit window) and behind a space: exactly the last 24 characters, a single indicator and 23 whole flags; 600
  characters before three flags: no mark; a skin-toned emoji kept whole. The flag case fails on ae07fde9.
- **Empty heading menu wider than a tiny pane.** `.cm-link-suggest:has(> ul > li.is-empty)` had `min-width: 94px`, which
  beats the room-based `max-width`; it is now `min(94px, room)`. Normal-width menus are unchanged (the room is at least
  94px there). Browser test: in a 56px pane `[[#` in a note with no headings (the muted "Heading" row) and in a note with
  headings (the "↵ to accept" line) must open a menu inside the pane whose content does not run past it
  (`scrollWidth - clientWidth`, which covers the generated accept line). On ae07fde9 the empty-heading menu was 94px wide.
- **Nit: the tiny-width sweep.** It now requires a menu at 56px, a width that opens one on both revisions (it did in
  the e1d70a41 run), and keeps the sweep of 52, 48 and 44px for what else opens. The heading and accept-line check above
  is the horizontal-bounds check for the generated hint. A scaled (transformed) editor still has no browser case here:
  the earlier attempt never opened a menu on either revision, so the scale arithmetic stays covered by `menuRoom`'s unit
  test and the unscaled tiny panes exercise the same CSS.

Two more CSS lines came out of the new test: the empty heading list may now be narrower than its text
(`max-width: 100%`; its row is clipped inside the menu), and the ordinary list's minimum is `room - 2px`, because the
menu's own 1px borders left a 2px overflow in the headings menu at a 56px pane. Both only matter where the room is tiny.

Checks through gheavy on the final tree: `test-s1208-sn`, `test-table-links`, `test-r27c`, `test-round22b`,
`test-math-typing` pass; the rest of the usual set (`tsc --noEmit`, `vitest run`, `test-r27r`, `test-reading`,
`test-canvas-cards`) passed on the tree one CSS line earlier. With ae07fde9's footnoteView.ts and editor.css swapped in,
the flag test and both 56px heading cases fail (the empty-heading menu was 552-646 in a pane 552-608).

## Review r4 fixes

Review (Codex, `9f331147`): FAIL with no blocker, three should-fixes, two nits.

- **Long unspaced lines lost the footnote mark, and the whitespace cut split a space from its mark.** r3 read the word
  from the last space inside a 400-unit window and dropped the whole near side when the window held none. `wordAround`
  now segments the whole 400-unit window (so a space and its combining mark are one cluster, and the whitespace test runs
  on whole clusters) and, when the window starts mid-line, drops only what its start could have changed: the first
  cluster (it may have lost its base) and a run of flag halves at the start (they pair from the run's true start, out of
  sight). The rest is exact, so a long run keeps its last characters. Tests (`footnotes.test.ts`): 401 Han characters keep
  the last one with the marker (r3: nothing); 500 ASCII characters keep 24; 600 characters then three flags and a single
  indicator keep 20 + the flags; a window of nothing but flag halves keeps none; `"a \u0301[^a]"` keeps none (the space-led
  cluster ends the scan, as in ae07fde9).
- **Stale width cap on the pane.** The link menu's `--link-menu-room` stayed on the pane after the menu closed, and TeX
  completion (same `cm-link-suggest` class, no bracket query) was held to it. The plugin now removes the property from the
  pane in `release()` (query ended, menu gone, editor destroyed), and `.cm-math-suggest` has its own `max-width` and list
  minimum in editor.css so the cap never applies to it. Browser test: open a link menu in a 150px pane (the pane carries
  the cap), end the query (the cap is gone), widen the pane, type `$\fr`: the TeX list opens uncapped (max-width over 400px).
  On 9f331147 the cap stays.
- **Nit: heading test.** Each fixture's expected row is asserted: the muted "Heading" row and no heading rows for a note with
  no headings; "One" and "Two" as heading rows, not the muted row, for a note with headings; and the generated "↵ to accept"
  line (`::after` content) in both.
- **Nit: the fallback and the cutoff test.** `splitClusters(text, native)` is exported and `footnotes.test.ts` runs it with
  and without `Intl.Segmenter`: flag pairs and a lone half, skin tones, a variation selector, a joined family, and an
  emoji tag sequence (the fallback now keeps tag characters with their base). The cutoff test no longer expects a short
  flag suffix to lose its mark (see the first item).

Checks through gheavy on the final tree: `tsc --noEmit`, `vitest run`, `test-s1208-sn`, `test-table-links`, `test-r27c`,
`test-round22b`, `test-r27r`, `test-reading`, `test-math-typing`, `test-canvas-cards`, `test-s1208-sg` pass. With 9f331147's
footnoteView.ts, wikilinkComplete.ts and editor.css swapped in, the footnote vitest, both 56px heading cases and the stale-cap
checks fail. Real app (private sway): a link menu opened in a 200px pane, the query ended, the pane dragged wide, `$\fr`
typed: the TeX list opened at its own 250px width.

## Review r5 fixes

Review (Codex, `1592ae06`): FAIL with no blocker, one should-fix, three nits.

- **The lookback could still start inside a flag or a joined emoji.** A window that starts on the second half of a flag
  (or after a joiner) segments as if the half were whole, and dropping only the first cluster kept that error. The scan
  (footnoteView.ts) now uses the 400-unit window only from the first cluster that starts a cluster whatever came before it:
  an ASCII character (space included) or a character of a script that breaks between any two (Han and the like). Anything
  before that, being split on out-of-sight context, is left out; a window of flags or joined emoji alone keeps nothing.
  A long run of Han or ASCII still keeps its last characters. Tests (`footnotes.test.ts`): 150 flags then `x` keep
  `x[^a]` (r4: a mark starting on a flag's second half); 150 `👩‍` then `👩` keep none; 150 `👩‍` then `x` keep `x[^a]`. Every
  exact-range case in that test now runs twice, with `Intl.Segmenter` and with the fallback (`scan.native`, a test switch),
  and the two must agree.
- **Nit: the empty heading label.** The test reads the label and requires "Heading" itself.
- **Nit: the stale-cap test.** It asserts the cap is exactly `142px` while the menu is open, and that it is gone right after
  Escape with the query text still in the note (the measure that finds no tooltip releases it), not only after the text is
  deleted.
- **Nit: cap ownership.** A pane's cap now has an owner (`roomOwner`, a WeakMap on the pane): only the editor whose menu
  set it takes it off, so a table cell's editor and the note's editor cannot remove each other's cap; the owner rewrites it
  with every measure while its menu is open.

Running every exact-range case with the fallback as well found that it joined any character after a joiner (so
"👩‍x" became one character); it now joins only a pictograph (`Extended_Pictographic`), as `Intl.Segmenter` does. The browser
check for the 142px cap waits for it (it is written again by the next measure if one measure released it first).

Checks through gheavy on the final tree: `tsc --noEmit`, `vitest run`, `test-s1208-sn`, `test-table-links`, `test-r27c`,
`test-round22b`, `test-reading`, `test-math-typing`, `test-canvas-cards` pass. With 1592ae06's footnoteView.ts and
wikilinkComplete.ts swapped in, the browser test is unchanged (the owner rule and the scan are not visible there); the new
exact-range cases are the vitest that fails on 1592ae06 (its flag-and-joiner cases). No real-app session this round: the
changes are the scan's internals and which editor removes the cap.

## Review r6 fixes

Review (Codex, `592ce2dd`): FAIL with no blocker, three should-fixes, one nit. The reviewer asked for a general rule instead
of another allowlist, so the "sure starter" test of r5 is gone.

- **A general rule for the window start.** When the 400-unit window starts mid-line, `wordAround` (footnoteView.ts) now
  segments 64 more units before it and drops every cluster that starts before the window (the cluster that contains the
  window's start, whatever it is: a base before marks, a Prepend character, a joined chain), plus a run of flag halves at the
  start (they pair up from the run's true start, which can be anywhere). Every cluster left starts where it does with the
  context it needs, in any script. Where the line's start is within that context nothing is dropped. This fixes the
  Prepend case (`"y"×100 + "\u0600a" + 399 × U+0301`: no mark rather than a boundary inside the cluster) and brings back the
  suffix for ordinary letters of every script (`я`×401 and precomposed `é`×401 keep their last 24, as 1592ae06 did; r5 kept
  none).
- **The fallback joins like `Intl.Segmenter`.** A joiner joins a pictograph after a pictograph (`a‍👩` is two characters,
  as native) and a letter after a virama (a Devanagari conjunct is one character, so the 24-character cap cannot cut it); a
  Prepend character joins what follows; conjoining Hangul jamo make a syllable (leading, vowel, trailing, and the LV and
  LVT blocks). Tests: `splitClusters` cases for all of these run with and without `Intl.Segmenter`, and every exact-range
  case runs both ways and must agree. A joined chain longer than the window gives no mark (a shorter one is a single exact
  cluster from the line start and is kept whole; the earlier test of that was moved to a chain of 250 so it still tests the
  cut). With 592ce2dd's footnoteView.ts the footnote vitest fails (the Prepend, `я` and the fallback joins).
- **Nit: cap handback.** A pane's width caps are kept per editor (a map on the pane): a menu that ends gives the pane the cap
  of another that is still open, and only removes it when none is; the latest writer's value is the one on the pane, so two
  editors at different scales no longer remove each other's. No browser case for two overlapping menus (the table-cell
  handoff does not overlap in the real flows I could drive); the single-menu cases are unchanged.

Checks through gheavy on the final tree: `tsc --noEmit`, `vitest run`; on the tree one test-only edit earlier
`test-s1208-sn`, `test-table-links`, `test-reading`, `test-math-typing`, `test-r27c`, `test-round22b`, `test-canvas-cards`
pass (one `vitest run` before that edit failed on a 10,000-row sort at 51ms against a 50ms ceiling and on the chain test
whose expectation this round corrected). No real-app session this round (the scan and which editor owns the cap).

## Review r7 fixes

Review (Codex, `1fc8d348`): FAIL with no blocker, four should-fixes, one nit. Where a bounded context cannot prove a safe
restart the scan now chooses no mark over a boundary that might fall inside a grapheme.

- **Context that starts inside a run of marks.** `wordAround` (footnoteView.ts) goes back in steps of 128 units (to 2048 at
  most) while the segmented context starts with a mark, joiner, variation selector, skin tone or tag, i.e. inside a cluster.
  If it never reaches a base it uses no near side. `"👩" + 500 × U+0301 + U+200D 👩 + 23 × "x"` now keeps the whole emoji and
  the letters (r6 started the mark at the second pictograph).
- **Decorated flag halves.** A segment that is regional indicators followed by marks counts as a flag half still: the
  filter at the window's start skips it as well. `🇺🇸×150 + U+0301` keeps no mark, and `🇺🇸×150 + U+0301 + "abc"` keeps `abc`.
- **The fallback follows the native rules at the cap.** Any Extend character (not just VS16 and modifiers) may sit between a
  pictograph and its joiner; a virama joins only a letter of the same Indic script (`क्a`: the Latin `a` is its own
  character, so the cap keeps `a` + 23 letters); a stack of Prepend characters joins what follows. The exact-range cases for
  all three run with both segmentation paths and must agree.
- **Two menus on one pane.** The observer on a menu's ancestors now compares each element's style without the width cap:
  a cap write (by this menu or another on the same pane) is not a move, so two menus at different scales no longer
  remeasure for each other's write and the shared property cannot alternate. A canvas pan, a resize or any other style
  change still counts. No browser case for two overlapping menus (none can be driven in the real flows); the single-menu
  cases, including the canvas pan test, are unchanged and pass.
- **Nit: the 452-unit chain.** Asserted as well: `"👩‍"×150 + "👩"` and `"👩‍"×150 + "x"` keep the whole chain (its start is
  in the line-start context), next to the 250-repetition cases that reject a chain starting outside it.

Checks through gheavy on the final tree: `tsc --noEmit`, `vitest run`, `test-s1208-sn`, `test-table-links`,
`test-canvas-cards`, `test-canvas-editing`, `test-canvas-board-menu`, `test-r27c`, `test-round22b`, `test-math-typing` pass.
With 1fc8d348's footnoteView.ts the footnote vitest fails (the mark-run case). No real-app session this round.

## Review r8 fixes

Review (Codex, `5e906de8`): FAIL with no blocker, four should-fixes, one nit. Each round found a narrower Unicode case of the
same boundary rules, so the scan was rebuilt on one rule instead of another list.

- **One proved boundary replaces the context walk, the flag filter and the fallback's rules.** `wordAround` (footnoteView.ts)
  reads the 400 units before the marker from a boundary it can prove. At the line's start that is trivial. When the window
  begins mid-line it is the first place in it where `breaksBetween(a, b)` holds: `a` is a letter, number, punctuation, symbol
  or space that is not a mark, joiner, variation selector, skin tone, tag, conjoining jamo, Prepend letter (U+0D4E, or a
  supplementary letter that is not Han) and `b` is a letter, number, punctuation, symbol or space that does not continue a
  cluster (not a mark or `Grapheme_Extend`, not a skin tone, not Thai/Lao sara am or a jamo), and not two flag halves. Nothing
  before that place is looked at, so no flag, joined emoji, conjunct or base-with-marks can be cut by where the window happens
  to start; a window with no such place (flags, joined emoji or marks alone) gives no mark on the near side. Ordinary text, in
  any script, restarts after its first letter and keeps its last 24 characters; a long unspaced run of Han, Cyrillic, accented
  Latin or ASCII does too. This removes the 128-unit walk (and its 2048 overshoot) altogether, so the nit is moot.
  Exact-range cases at the cap (all in `footnotes.test.ts`): the supplementary variation selector case (`👩 + 300 × U+E0100 +
  U+0301 U+200D 👩 + 23 × x` keeps the letters), the 2,500-mark cluster before `abc` + letters (keeps `bc` + the letters: the
  `a` after a mark is not a proved restart, so `bc`), a decorated flag half with U+0301 or U+FF9E (alone: no mark; before `abc`:
  `bc`), and the earlier flag, chain, Prepend and script cases. The 150- and 452-unit joined chains now give no mark (r7 kept them
  whole from line-start context; with 452 > 400 units there is no proved boundary).
- **The fallback never splits what native keeps together.** Without `Intl.Segmenter` it breaks only where `breaksBetween` proves
  a break, so its clusters can be longer than the real ones and are never shorter. Every exact-range case runs both ways: the
  fallback marks the same places, its mark holds the native one, and starts on a boundary `Intl.Segmenter` agrees with. A corpus
  test (spacing marks before a joiner, ZWNJ in a conjunct, an independent vowel after a virama, Prepend letters, jamo, sara am,
  halfwidth voiced marks, flags, tags, …) checks that every fallback break is a native break, and that they agree where nothing
  is in doubt. The cases the review named: `👩 U+0903 U+200D 👩`, `क् U+200C ष`, `क्अ`, `U+110BD a` are exact ranges.
- **Each menu carries its own cap.** The pane's cap still sizes a menu's first frame (before the menu exists to measure); from
  its first measure on, the menu sets `--link-menu-room` on its own tooltip, so two menus on one pane at different scales each
  keep the size they measured, not the last writer's. (The pane map and the observer rule from r6 and r7 stay for the first
  frame and the cleanup.) No browser case for two overlapping menus; the single-menu cases pass.

Checks through gheavy on the final tree: `tsc --noEmit`, `vitest run`, `test-s1208-sn`, `test-table-links`, `test-canvas-cards`,
`test-canvas-editing`, `test-canvas-board-menu`, `test-r27c`, `test-round22b`, `test-math-typing`, `test-reading` pass. No
real-app session this round (the scan and which tooltip holds the cap).

## Review r9 fixes

Review (Codex, `06fbf252`): FAIL with no blocker, two should-fixes, one nit. The previous builder stopped partway through this
round; its uncommitted change to footnoteView.ts was read and partly kept: line breaks are no longer a base for the fallback (so
CR LF is never split) and a Hangul syllable never proves a break after it. Its other part, segmenting a line whole from its
start when the marker is within 2000 units (with a 256-unit keep cap), was dropped: it left the window restart, which every line
past 2000 units and the fallback still use, as it was, and the restart below makes it unnecessary.

- **The restart dropped the keep mark on marked text.** With `Intl.Segmenter` the restart is now asked of the segmenter itself
  (`provedBreak`, footnoteView.ts): a place in the window is a restart when the segmenter breaks there with the two code points
  alone, and also after each context that can join two code points it breaks between when they stand alone. UAX #29 has two
  such contexts: a consonant and a virama before a mark or joiner and a consonant (GB9c, an Indic conjunct) and a pictograph
  before a joiner and a pictograph (GB11, an emoji ZWJ sequence). Flag pairing is the other rule with context, and it only turns
  a join into a break, so a pair the segmenter joins is never taken. A lone surrogate (the half of a code point the window
  start cut) is never a restart. Without the segmenter `breaksBetween` also proves a break after a mark or joiner before a letter
  of a script that forms no conjuncts and is no pictograph (Latin, Greek, Cyrillic, Armenian, Han, kana, Thai, Lao, ASCII,
  spaces). So ordinary marked text restarts within its first characters and keeps its suffix: `"ก้"×225` keeps `ก้[^a]`,
  `"é"×225` keeps the last 24, `"👩‍"×150 + "x"` keeps `x[^a]`, and the decorated flag and 2,500-mark cases now keep
  `abc` (the `a` after a mark is a proved restart). Exact-range cases where every earlier place is joined (400 Prepend letters
  first) and the first candidate lies inside a cluster: a conjunct whose mark comes before the consonant (`क्́क`), a ZWJ
  before a pictograph, and Hangul LV with the Kirat Rai vowel. In each, the letters after the cluster are kept and the cluster is
  not. The last one checks the native path alone: the fallback cannot prove the break after the vowel (a supplementary letter),
  so it restarts one letter later, which is shorter than the native mark.
- **The predicate could split a native grapheme.** CR LF is one cluster in the fallback (line breaks are no base). Hangul LV +
  U+16D63, where the segmenter knows Unicode 16 (Node 26 here has ICU 78, Unicode 17): with the native restart, the segmenter
  joins them and no restart falls between them. In the fallback, a Hangul syllable proves no break after it. Tests: the corpus adds
  `\r\n`, `a\r\nb`, `가\u{16D63}`, Prepend-led Hangul, marks before Latin, Thai and Devanagari letters, ZWJ before a letter and
  before a pictograph, a supplementary variation selector and a skin tone (every fallback break must be a native break), and
  `"é"×225 + "가\u{16D63}" + 23 × x` keeps both halves (or, on an older segmenter, starts at the vowel). Every native mark is
  now also checked to start on a native boundary, which is how the lone-surrogate case (150 flags then `x`, a window that starts
  in the middle of a code point) was found during the round.
- **Nit: overlapping menus.** Only the menu opened last writes the pane's cap (`writeRoom(room, opening)`, wikilinkComplete.ts):
  an older menu's measure updates its own entry and its own tooltip, so it can no longer take the pane back and give a newer
  menu's next first frame the wrong width. A menu that comes back inside its query (after Escape, or when its list emptied and
  filled again) counts as opening again and writes the pane before its new tooltip draws. Before, only the start of a query did.
  Browser test (`test-s1208-sn.mjs`): a nested link editor as a table cell has (`cellLinkSuggest` of the note, its menu drawn in
  the note's editor), drawn at 2x in the note's 400px pane, outside the note's document. A real cell ends when the note's
  document changes, and a blur closes a menu, so no real flow holds two menus open. Its menu is typed with real keys (cap 192px),
  then the note's is opened by a typing transaction while the nested editor keeps the focus (392px). The checks: the note's
  first shown frame is at 392px where it stays; both menus carry their own caps and the pane the latest; a measure of the nested
  editor's menu leaves the pane at 392px; the note's list empties (pane back to 192px) and comes back at 392px in its first
  frame; either menu closes and the other stays open at its own cap with the pane holding it; with both closed the pane has none.

Counter-checks (through gheavy, with 06fbf252's footnoteView.ts and wikilinkComplete.ts swapped in and restored after): the
footnote vitest fails on the Thai suffix (`expected [] to deeply equal ['ก้[^a]']`) and on CR LF in the corpus (`the fallback
broke at 1`); the browser test fails on "the cell menu's own measure does not take the pane back" (pane 192px). The
reopened-first-frame check passes on 06fbf252 as well (the tooltip's own cap is written before it paints either way), so it
guards the new opening write without telling the revisions apart.

Checks through gheavy on the final tree: `tsc --noEmit`, `test-s1208-sn` (all checks, the 11 overlap checks included),
`test-table-links`, `test-canvas-cards`, `test-r27c`, `test-round22b` and `test-reading` pass. `vitest run` passes 2,233 of
2,234: the one failure was the 10,000-row sort at 72ms against its 50ms ceiling (bases, untouched; it failed the same way under
load in r1 and r6), and `src/bases/edge.test.ts` passes on a rerun alone. `test-math-typing` failed once on "Tab accepts the
picked command" (Tab took `\forall` before the list had filtered to `\fr`; the TeX list returns before the changed line) and
passed twice on a rerun alone. A browser-test run rewrites `round24-shots/grove-partb.*`; those were put back and are not part
of the commit. No real-app session this round: the changes are the scan's internals and which menu writes the pane's cap, and
the browser test drives both menus with real keys and clicks. Net since 06fbf252: footnoteView.ts +37/-10, wikilinkComplete.ts
+12/-8, footnotes.test.ts +30/-7, test-s1208-sn.mjs +77.

## Review r10 fixes

Review (Codex, `a8da7210`): FAIL with no blocker, one should-fix, one nit. The r9 CR LF, Hangul LV + Kirat Rai and
overlapping-menu fixes are kept as they were.

- **The restart dropped the keep mark on ordinary Devanagari syllables.** `"कु"×225 + "[^a]"`: every pair in the window is
  KA × U (joined) or U before KA, which the r9 probe asked after KA + VIRAMA, so it made a conjunct and was refused. No
  restart was found and the near side kept nothing. `provedBreak` (footnoteView.ts) now takes the window's points and an
  index. The UAX #29 rules that look back (GB9c conjuncts, GB11 emoji ZWJ sequences) reach back only through the run of marks
  and joiners right before the candidate and the one character before that run. When that character is in the window (and is
  not a lone surrogate the window start cut), the segmenter is asked with the real text from it, which is exact: `कु` before
  `क` breaks, because the run holds no virama. Only when the run reaches the window's start is the context out of sight; then
  the r9 probe after each joining context (JOINING) still decides, so a truncated conjunct or ZWJ sequence is never cut. The
  pair the segmenter joins on its own stays refused (flag parity from out of sight can only turn a join into a break), as does a
  lone surrogate. Test: `"कु"×225` keeps exactly the last 24 syllables and the reference (native path; `keeps` also checks that
  the mark starts on a native boundary). The `क्́क` case after 400 Prepend letters, which has a virama in the run, still
  keeps only the letters after the conjunct. The fallback without a segmenter is unchanged and conservative: telling a vowel
  sign from a virama needs the InCB=Linker data, which JS regexes do not expose, so it keeps nothing on the near side here
  (Devanagari stays outside AFTER_MARK). It never splits a native cluster, as the corpus test checks.
- **Nit: a bare `[[` reopened kept no early cap write.** `options` is empty for an empty query (it only feeds the first-row
  selection), so a bare `[[` dismissed with Escape and reopened with Ctrl+Space skipped the opening write, and its first frame
  had no pane cap. The reopen test now asks `currentCompletions(update.state)` (wikilinkComplete.ts), which holds the bare
  `[[`'s list too. `options` itself is unchanged, so selection and priming behave as before. Browser test
  (`test-s1208-sn.mjs`): in a 150px pane, real keys type ` [[` (the cap is 142px), Escape closes the menu (cap and tooltip
  gone, the `[[` still in the note), and Ctrl+Space reopens it. A MutationObserver records the pane's cap at the moment the new
  tooltip node is added: 142px. After its measure the menu and the pane both have 142px.

Counter-checks (through gheavy, with a8da7210's footnoteView.ts and wikilinkComplete.ts swapped in and restored after): the
footnote vitest fails on the new Devanagari expectation (`expected [] to deeply equal [ Array(1) ]`), and the browser test fails
on "when the new tooltip is added the pane already has the menu's 142px cap" (`{"pane":"","own":""}`). Every other check,
the 11 overlap checks included, passes on both.

Checks through gheavy on the final tree: `tsc --noEmit`, `test-s1208-sn` (all checks, the new reopen checks and the 11 overlap
checks included), `test-table-links`, `test-r27c`, `test-round22b`, `test-reading` and `test-math-typing` pass. `vitest run`
passed 2,233 of 2,234 in the full run under load: the one failure was config.test.ts "Enter with several carets keeps a
nonbreaking space" (its 2,000-paragraph note is parsed within a time budget, so under load Enter's continuation can see no tree).
It passed three times on a rerun alone, with footnotes.test.ts beside it (45/45 each time). `test-canvas-cards` failed once
on "Six on-screen link cards load a frame" (a 1s wait for frames) and passed twice on a rerun alone. Neither test touches the
footnote scan or the link menu. A browser-test run rewrites `round24-shots/grove-partb.*`; those were put back and are not part
of the commit. No real-app session this round: the changes are the scan's restart and which completion list counts for the
reopen write, and the browser test drives the reopen with real keys. Net since a8da7210: footnoteView.ts +22/-11 (most of it
comments), wikilinkComplete.ts +4/-4, footnotes.test.ts +6, test-s1208-sn.mjs +29/-1.

## Integration with main 942d6cbe

Review r11 (Codex, static, `558b7f0d`): PASS, no blocker, no should-fix, no new nit. Main had moved on to 942d6cbe (97 commits
past the round's base c676adb8), so it was merged in before the hand-off.

- `git merge --no-ff --no-commit 942d6cbe` in /mnt/build/grove-s1208-sn. Only three files changed on both sides
  (`git diff --name-only` of c676adb8..942d6cbe against c676adb8..558b7f0d): package.json, src/shell/hoverPreview.ts and
  src/styles/editor.css. Merge commit `33251e93`.
- **rebuild/app/package.json** (the one conflict): the `test` line is main's list, unchanged and in its order, with
  `node scripts/test-s1208-sn.mjs` once at the end, after `test-table-links.mjs`, where SN had put it. Main's nine new round
  tests (SQ, SW, SL, SK, SI, SP, SS, SR, ST) are kept. `posttest` and the other scripts are main's. A word diff against
  942d6cbe shows nothing else.
- **src/shell/hoverPreview.ts** (auto-merged): main (S1208 SR) added the scroll flag and the "still pointer after a scroll"
  filter in the pointermove listener, and moved the close-on-key listener to the window's capture phase. SN changed only the
  editor lookup (`editorOf`, from the `.cm-editor` root, so a footnote marker's link inside a widget finds its editor) in
  `inspect` and in the link test. Main's filter returns before `inspect`, and a Ctrl press on a still pointer still reaches
  `inspect` and so `editorOf`. There is no other `EditorView.findFromDOM` in the merged file. The two do not touch.
- **src/styles/editor.css** (auto-merged): main added `.cm-content.cm-lineWrapping { min-width: 0 }` at the top. SN's
  `.cm-footnote-keep { white-space: nowrap }`, the `--link-menu-room` caps, the TeX-list exception and the wrapping footer
  are untouched lower down. The keep span is capped at 24 clusters before the marker and 12 after, so main's narrower content
  measure leaves it as before: a long unbroken token may still run past the line, as it already could.

Verification on the merged tree, one gated job (`~/workspaces/remote/bc-share/grove-1208/gheavy bash integrate.sh`, run in
rebuild/app, 01:04-01:40 PT on Dec 22). It runs `npx tsc --noEmit`, `npx vitest run`, `node scripts/test-s1208-sn.mjs` and
`npm run audit:offline`, then every command of the `test` and `posttest` lists on its own (144 commands, `&&` taken
apart so a known failure does not stop the rest), each with its exit code:
- `tsc --noEmit` exit 0. `vitest run` exit 0: 150 files, 2,320 of 2,320 tests. `test-s1208-sn` exit 0 (61 checks, none
  failed). `audit:offline` exit 0 ("Offline audit passed: 279 source files, dist/, CSP, capabilities and dependencies
  checked").
- Full list: 139 of the 143 commands besides `vitest run` (run above) exit 0. Among them are `test:geometry`, test-s1208-sr
  (main's hover fixes), test-s1208-sw, test-s1208-sq, test-canvas-hover, test-nested-hover, test-canvas-edge-hover,
  test-table-links, test-reading, test-reading-blocks, test-math-typing and test-s1208-sn. Four fail, the known ones:
  test-r27a ("status bar is a right-hand cluster"), test-r27g ("pills are 13px normal text…"), test-canvas-notes (a bare
  `@codemirror/state` module specifier in the page) and test-math ("KaTeX fonts are loaded from the app itself").
- The suites rewrote 60 tracked files under `rebuild/round23-shots` through `rebuild/round33-shots`. All were put back with
  `git checkout --`; `git status` was clean before this notes commit.

No real-app session: the merge changes none of SN's code paths, and the browser suites drive the merged hover and menu code.
Not pushed, not merged into main.

## Integration with main ab4fb385

Main moved from 942d6cbe to ab4fb385 (15 commits, the SU merge: table backslash guard, pipe escape, right-click margin) after
the integration above, so it was merged in too.

- `git merge --no-ff --no-commit ab4fb385` in /mnt/build/grove-s1208-sn. The only file changed on both sides
  (942d6cbe..ab4fb385 against 942d6cbe..73826846) is rebuild/app/package.json, and that is the one conflict. SU and SN
  share no source file. Merge commit `83b4d50a` (19 files, +2138/-23 from main).
- **rebuild/app/package.json:** the file is main's, with `node scripts/test-s1208-sn.mjs` added once at the end of the
  `test` list, after `test-table-links.mjs`. `test-s1208-su.mjs` is kept where main put it, and every other script is
  main's. `git diff --word-diff=porcelain ab4fb385 -- rebuild/app/package.json` shows only that addition.

Verification on the merged tree, one gated job (`~/workspaces/remote/bc-share/grove-1208/gheavy bash integrate2.sh`, run in
rebuild/app, 02:41-02:44 PT on Dec 22):
- `npx tsc --noEmit` exit 0.
- `npx vitest run` exit 0: 150 files, 2,320 of 2,320 tests.
- `node scripts/test-s1208-sn.mjs` exit 0: 61 checks, none failed.
- `node scripts/test-s1208-su.mjs` exit 0: 200 checks, none failed.
- `npm run audit:offline` exit 0 ("Offline audit passed: 279 source files, dist/, CSP, capabilities and dependencies
  checked").
- No suite rewrote a tracked file this time. `git status` was clean before this notes commit.

As the brief says, no real-app session and no rerun of the full list: SU changes none of SN's code paths, and the full list
passed on the 942d6cbe merge apart from the four known failures. Not pushed, not merged into main.
