# S1208 SB notes: fourth real-app day

Branch rebuild/s1208-sb from main b02b993. Findings, ranked, with steps: S1208_SB_FINDINGS.md.

## How the day was run

- App: a dev-URL debug binary, which loads http://localhost:1420. Vite served this worktree, so
  fixes reloaded live in the running app. Check a binary with
  `strings <bin> | grep /assets/index-`: a hit means it embeds its own bundle (RA's did).
- Display: a private headless sway, `WLR_BACKENDS=headless`, with `WAYLAND_DISPLAY` set to its own
  socket under /tmp/grove-s1208-sb-run. GDK_BACKEND=wayland, with DISPLAY, SWAYSOCK and
  HYPRLAND_INSTANCE_SIGNATURE unset. Nothing opened on the user's display.
- Input: a small Python Wayland client (virtual-keyboard and virtual-pointer protocols) that
  refuses any socket but the private one. It reads `click/drag/scroll/key/type` commands from a
  FIFO, and grim takes the screenshots. Scripts and screenshots stayed in
  /tmp/grove-s1208-sb-{tools,shots}. Keys need the literal character (`ctrl+,` not `ctrl+comma`).
- Vault: `node scripts/sb-day-vault.mjs /tmp/grove-s1208-sb-vault 2026-12-10` (committed; refuses
  any directory not under /tmp/grove-s1208-sb-). It is RA's day vault plus `Notes/Weekly digest.md`
  for embeds, callouts, math and footnotes.

## Fixes

1. **Heading jumps land at the top of the view.**
   - `noteEditors.glide(group, pos, y)` and `workspace.jumpTo(selection, y)`. The outline's `jump()`
     passes `"start"`.
   - In `workspace.open`, a jump with `heading` and no `line` uses `y: "start"`, `yMargin: 0`, both
     on the glide path (note already shown) and on the instant path.
   - Jumps by line or match (search results, `line`/`ch`) stay centred, as in Obsidian.
   - `yMargin: 0` matters. The outline's `follow()` marks the last heading at or above the line at
     the top edge, so with CodeMirror's default 5px margin the line above the heading would sit at
     the edge and the outline would mark the previous section again.
2. **Replace row.**
   - `styleSearchPanel` wraps the replace field in the same `.cm-search-input` box as the find
     field. It relabels CodeMirror's buttons "Replace" and "Replace all" and gives them a
     `cm-search-text-button` class (editor.css: normal text colour, interactive background, input
     shadow).
   - The buttons and their handlers are CodeMirror's own, so test-round18's
     `button[name=replace]` and `[name=replaceAll]` clicks are unchanged.
   - `editor:open-search-replace` gets its own `when`: the usual `canEdit`, or focus inside the
     active note's `.cm-search`. Ctrl+H from the find field opens the replace row and moves the
     caret into it; any rebound hotkey works the same way.

Regression test: `scripts/test-s1208-sb.mjs`, in `npm test` after test-s1208-ru. It has 17 checks.
On b02b993 with `CHECK_SOFT=1`, 11 fail:
- heading 445px down, outline on Section 18 or 23;
- Ctrl+H leaves the caret in the find field;
- replace field border 0px;
- labels "replace" and "replace all", in rgb(0, 0, 0).

## Not touched

Overlaps with open rounds are logged in the findings and left alone:
- SA: the footnote marker wrap, in livePreview.ts.
- RZ and RW: the link menu's cut-off hint, in wikilinkComplete.ts and suggest.ts.

Enter on an empty `>` line (finding 3) is left until Obsidian's exact result is known; the
findings say why.

## Checks

All through gheavy, as one queued job (`/tmp/grove-s1208-sb-out/all.sh`):
- tsc;
- the narrow checks: test-s1208-sb, test-round18 (find and replace), test-r27o (outline) and
  test-link-subpaths;
- every `test` and `posttest` command once.

Results (04:10–04:36, then a rerun alone):
- tsc passed, and test-s1208-sb, test-r27o and test-link-subpaths passed.
- 121 of the 124 `test`/`posttest` commands passed, vitest included.
- test-math-typing failed once ("the first command, \frac, is picked") and passed when rerun
  alone: timing.
- **Already failing on b02b993**, with the same first assertion with and without the fixes (each
  run alone on both trees). Not caused by SB; left for their owners:
  - test-r27a: "status bar is a right-hand cluster";
  - test-r27g: "pills are 13px normal text, padded 8px 12px…";
  - test-round18 (not in `npm test`; run as the find-and-replace neighbour): "Reading embedded H1
    follows the Reading heading size and padding". That check comes after all of its find and
    replace checks, which pass.

## Review r1 fixes

Review SB r1 of f220b36 (FAIL). Every item is addressed below.

- **Blocker: block links top-aligned.**
  - The cause: `headingPos` also resolves `^id` targets, but f220b36 chose the placement only
    from whether a line was given.
  - The fix: `workspace.open` now treats a target whose last `#` part starts with `^` as a block
    (`headingTarget(...).startsWith("^")`, the test `headingPos` uses). A block keeps
    `y: "center"`, as on b02b993.
  - This covers the same-note glide, a newly opened note, and canvases and embeds, which forward
    through `open`.
  - Only a real heading gets `"start"`.
- **Should-fix: a last heading can't reach the top.**
  - The rule, now in `outlineView.follow()`: when the note is scrolled as far as it goes, the
    outline marks the section that holds the caret, if that heading is on screen and comes after
    the top-edge section. Otherwise the top-edge rule applies, as before.
  - A jump leaves the caret on the heading, so a click on the last heading, in the outline or
    through a link, marks that heading.
  - Scrolling back up leaves the end of the note, so the top-edge rule returns.
  - The outline's `jump()` also calls `follow()` on the next frame. Already at the end of the
    note, a jump may not scroll at all, so no scroll event would come.
- **Nit: real clicks in the test.** The same-note heading check is now a real click on
  `[[#Section 33]]`, and it checks the marked outline row. Every heading case now checks the
  outline row.
- **Nit: the duplicated vault script.**
  - `scripts/sb-day-vault.mjs` is now a 55-line wrapper. It runs `ra-day-vault.mjs` into the
    directory, then adds `Notes/Weekly digest.md`.
  - RA's guard now accepts `/tmp/grove-s1208-<round>-*`. It was `-ra-` only, and it still refuses
    anything else.
  - The digest's heading embed is now labelled "One section of another note:". It was "A key
    block:".
  - Apart from that line, the generated vault is identical to f220b36's (`diff -r`).

Tests added to `scripts/test-s1208-sb.mjs`, which now has 27 checks:
- The long note has the block id `^mid` on Point 20.6, with 19 sections above and 20 below. Its
  last section is "Last words", one line long.
- Block link within the note (real click on `[[#^mid]]`): the block stays centred (461 of 922px).
- Block link from another note (`[[SB long#^mid|the block]]`): also centred (536 of 922px).
- Outline click on "Last words": the note is scrolled to its end, the heading is on screen at
  320px, and the outline marks "Last words".
- Three wheel notches up: the outline marks the top-edge section again (Section 39).

Results by tree:

| Tree | Checks failing | Which |
|------|----------------|-------|
| r1 | 0 of 27 | none |
| f220b36 | 3 | both block checks (0px, top-aligned); last heading marked as Section 40 |
| b02b993 | 14 | the heading, outline, last-heading and replace-row checks |

Real app, private headless sway, real hover and click, using scratch notes `Notes/SB jumps.md`
and `Notes/SB jump links.md` in /tmp/grove-s1208-sb-vault:
- Clicking "the block" opened SB jumps with Point 20.6 in the middle of the view (e-02).
- Clicking "Last words" in the outline put the note at its end, and the outline marked "Last
  words" (e-04).
- Clicking `SB jumps > Last words` from the links note gave the same (e-06, e-07).

r1 checks, all through gheavy:
- tsc passed, and test-s1208-sb, test-r27o and test-link-subpaths passed (06:30–06:56).
- 121 of the 124 `test`/`posttest` commands passed.
- test-r27a and test-r27g fail with the same assertions as on b02b993, so they were already
  failing (see above).
- test-bases-card-links failed in the full run ("List embedded: a notice when the found note cannot
  be loaded"). Alone it failed once more, at a different step (a `scrollIntoView` on a missing row).
  Then, back to back in one job, it passed all 112 checks on r1 twice, but failed the same "List
  embedded" check on f220b36's source. Its own merge note (776407b) already records a flaky
  run, so this is timing, not r1.

## Review r2 fixes

Review SB r2 of 55f58f0: FAIL, no blocker. Its three should-fix items are one theme, the outline at
the end of a note. They are fixed with one change: the end-of-note rule now belongs to a heading
jump.

- **The workspace announces heading jumps.**
  - `Workspace.onHeadingJump(fn)` is a dedicated emitter, like `onMove`, so other `ws.on`
    listeners see nothing new.
  - It is called with the editor and the heading's position after every top-aligned heading jump:
    `jumpTo(.., "start")` (outline click and same-note heading links) and the instant path in
    `open()` (a heading link into another note).
  - Block and line jumps don't emit it.
- **The outline keeps that jump** (`jumped`: editor, position, and the scroll it left), and looks
  again on the next frame, after CodeMirror's scroll.
  - A second jump that does not scroll, from the outline or a link, therefore marks the new heading
    (r2 item 2).
  - While the jump stands and the view cannot scroll any further, the jumped heading is marked when
    it is on screen.
  - "Cannot scroll further" is `scrollTop + clientHeight >= scrollHeight - 2`, so a note with no
    scroll range counts too. The `scrollTop > 0` requirement is gone (r2 item 1).
- **A jump ends** when the caret is no longer on the heading or the scroll differs from where the
  jump left it (more than 1px), and when the pane shows another note ("show"/"pane").
  - The outline also re-checks on `pointerup` and `keyup` in the note, so a caret the user moves
    ends the jump at once.
  - A caret the user places is never a jump, so wheeling up and back to the end marks the top-edge
    section, not the caret's (r2 item 3).
- **Nit:** `headings.ts` exports `isBlockTarget(heading)`. `headingPos` and `workspace.open` both
  use it, so the classification lives in one place.
- Left alone, as the brief says: RA's widened vault guard (main c8158f5 has the same).

Tests added to `scripts/test-s1208-sb.mjs`, which now has 41 checks. The long note now ends with
"Penultimate" (with `[[#Last words]]` and `[[#Penultimate]]` in its text) and "Last words"; neither
can reach the top.
- Outline "Last words", then outline "Penultimate": the scroll is unchanged and "Penultimate" is
  marked.
- Then links `[[#Last words]]` and `[[#Penultimate]]` at the same scroll: each is marked in turn.
- A real click in the text under "Last words": the top-edge section is marked. Three wheel notches
  up, then back to the end: still the top edge, not "Last words".
- Outline "Last words" again, wheel up (top edge), wheel back to the end: the top edge, not "Last
  words".
- A short note, `SB short.md`, with no scroll range (0px): a click on "Two" in the outline marks
  "Two".

Results by tree:

| Tree | Checks failing | Which |
|------|----------------|-------|
| r2 | 0 of 41 | none |
| 55f58f0 | 5 | "Last words" after a jump that does not scroll (marked "Penultimate"); caret moved by the user; back at the end after a scroll, twice (marked "Last words"); no scroll range (marked "Short") |
| b02b993 | 20 | |

Real app, private headless sway, real hover and clicks, using scratch notes in
/tmp/grove-s1208-sb-vault (`Notes/SB jumps.md` now ends with Penultimate and Last words; there is
also `Notes/SB short.md`):
- SB short, outline "Two": "Two" marked (f-02).
- SB jumps, outline "Last words": the note at its end, "Last words" marked (f-04).
- The `Penultimate` link in the text: no scroll, "Penultimate" marked (f-05).
- A click in "A short last section.": Section 40, the top edge, marked (f-06).
- Wheel up 3 and back to the end: Section 40, not "Last words" (f-07).

r2 checks, all through gheavy (08:31–08:57):
- tsc passed, and test-s1208-sb, test-r27o and test-link-subpaths passed.
- 122 of the 124 `test`/`posttest` commands passed, test-bases-card-links included.
- The two that failed are test-r27a and test-r27g, with the same assertions as on b02b993, so they
  were already failing.

## Review r3 fixes

Review SB r3 of 2ede4d7: FAIL, no blocker. The r2 cases are confirmed fixed. What ends a heading jump
is now decided by what the user does, not by the scroll offset.

- **Item 1: a jump outlived scrolling while the outline was hidden.**
  - `setActive(false)` now drops the jump.
  - `onHeadingJump` records a jump only while the outline is shown, so a jump made while it is
    hidden is never held.
  - When the outline is shown again, it marks by the top-edge rule.
- **Item 2: a wheel at the scroll limit left the jump active.** The user's own scroll gestures on
  the note's scroller now end the jump directly:
  - `wheel` and `touchmove` (passive);
  - a `pointerdown` whose target is the scroller itself, which is its scrollbar.

  This works at the scroll limit and in a note with no scroll range, where the offset never
  changes. The scroll-offset comparison is gone, so a scroll the user did not make (CodeMirror
  holding its place as line heights settle) no longer ends a jump.
- **Nit: caret tracking.**
  - `NoteEditors` gets an optional `selected(view)` event, called for every transaction that sets
    the selection or changes the text, whatever its source: keys, pointer, a drag that ends
    elsewhere, a command, another surface.
  - The workspace passes it on as `onSelection`. The outline ends the jump when the caret in the
    jumped editor leaves the heading.
  - This replaces the r2 `pointerup`/`keyup` listeners on the scroller.
  - The jump's own selection dispatch ends any earlier jump before the new one is recorded.
- **Nit: the subscription while hidden.** Covered by item 1, since jumps are ignored while hidden.
  The one outline instance keeps its one subscription.

Tests added to `scripts/test-s1208-sb.mjs`, which now has 54 checks:
- **At the scroll limit:** outline "Penultimate", then three wheel notches down at the end. The
  scroll does not move, and the top-edge section is marked.
- **Outline hidden by another view:** outline "Last words", then a real click on Backlinks in the
  right sidebar. Wheel up 3 and back to the end with the caret unchanged, then a real click on
  Outline: the top edge is marked, not "Last words".
- **Whole sidebar hidden:** the same with the right sidebar toggled off and on (Toggle right
  sidebar).
- **Selection set from elsewhere:** outline "Last words", then a selection set by a dispatch with
  no pointer or key: the top edge is marked.
- **No scroll range:** in the short note, after "Two" is marked, a wheel over the note marks the
  top heading again ("Short").

Results by tree:

| Tree | Checks failing | Which |
|------|----------------|-------|
| r3 | 0 of 54 | none |
| 2ede4d7 | 5 | exactly the five new cases |
| b02b993 | 25 | |

Real app, private headless sway, real hover, clicks and wheel:
- SB jumps at its end, outline "Penultimate", then a wheel down that does not scroll: Section 40,
  the top edge, marked (g-01, g-02).
- Outline "Last words", then Backlinks, wheel up and back down, then Outline: Section 40 marked,
  not "Last words" (g-03 to g-06).
- SB short, outline "Two", then a wheel over the note: "SB short" marked (g-07, g-08).

r3 checks, all through gheavy (10:00–10:27):
- tsc passed, and test-s1208-sb, test-r27o and test-link-subpaths passed.
- 122 of the 124 `test`/`posttest` commands passed, vitest included (the NoteEditors unit tests
  build it without `selected`, which is optional).
- The two that failed are test-r27a and test-r27g, with the same assertions as on b02b993, so they
  were already failing.

## Review r4 fixes

Review SB r4 of af8dbd3: FAIL, no blocker. Two should-fix items, both in how the outline tells the
user's own scrolling apart from everything else.

- **Item 1: a keyboard scroll that leaves the caret where it is kept the jump.**
  - In Reading view, the content is focusable but not editable. PageUp, PageDown, Space, Home,
    End and the up and down arrows scroll the note there without moving the caret, so the caret
    rule never saw them.
  - The outline now listens for `keydown` on the note's scroller. A scroll key (not while
    composing) ends the jump directly, the same way `wheel` and `touchmove` do.
  - This also covers a key at the scroll limit, where the offset does not change.
  - Programmatic scrolls still do not end a jump: the scroll listener only re-marks. So
    CodeMirror keeping its place as line heights settle leaves the jump standing.
- **Item 2: the scrollbar test also matched a press on the side padding.**
  - The note's padding belongs to `.view-content` itself, so `target === scroller` was true
    there too.
  - A new `scrollbarHit(el, e)` in `shell/dom.ts` tells the two apart by position. The
    scrollbars sit outside the element's client box (right of
    `left + clientLeft + clientWidth`, below `top + clientTop + clientHeight`); the padding is
    inside it.
  - The outline ends a jump only for a press that is on the scrollbar.
- **The scrollbar path on the app's webview.**
  - An on-screen probe in the real app showed that WebKitGTK gives a scrollbar press to
    `.view-content` as both `pointerdown` and `mousedown` target.
  - Before this fix, the pane's margin handler (`pane.ts`, from aa1f3bf: margins put the caret
    beside the line) took the scrollbar press for a margin click and moved the caret. That was
    what ended the jump in the app, not the scrollbar test.
  - The margin handler now skips `scrollbarHit` presses. A scrollbar press or drag no longer
    moves the caret, and the jump ends through the outline's own scrollbar check.
  - A click in the padding still places the caret beside the line, as before. Beside the jumped
    heading, that keeps the caret on the heading, so the jump stays. Beside any other line, the
    caret moves and the caret rule ends the jump.

Tests added to `scripts/test-s1208-sb.mjs`, which now has 69 checks:
- **Reading view, keyboard:**
  - outline "Last words";
  - Shift+Space scrolls up, then Space brings the note back to the end, and the caret never moves;
  - the top edge is marked, not "Last words".
- **Side padding:**
  - outline "Last words", then a real click 8px inside the pane beside the heading (checked to
    be the scroller itself);
  - nothing scrolls, the caret stays on the heading, and "Last words" stays marked.
- **Programmatic correction:** `scrollTop` nudged up 40px, then set back to the end by script:
  "Last words" is still marked.
- **Scrollbar thumb drag:**
  - a real press, move and release on the thumb;
  - the note scrolls and the caret stays on "Last words";
  - back at the end by script, the top edge is marked.

Results by tree:

| Tree | Checks failing | Which |
|------|----------------|-------|
| r4 | 0 of 69 | none |
| af8dbd3 | 4 | keyboard scroll; side padding; the programmatic correction (there the padding click had already ended the jump); a scrollbar press moving the caret |
| b02b993 | 30 | |

Real app (dev-URL build on WebKitGTK), private headless sway, real clicks, drags and keys:
- **Live Preview**, outline "Last words":
  - a click in the left padding beside the heading keeps "Last words" marked (h-10);
  - a drag of the scrollbar thumb up scrolls to Section 28 and the caret stays on the heading
    (h-11);
  - dragging back to the end marks Section 40, the top edge (h-12).
- **Reading view**, outline "Last words":
  - PageUp twice scrolls to Section 36 (h-19);
  - PageDown back to the end marks Section 40, not "Last words" (h-20, h-21);
  - End, or Space at the end, also ends a fresh jump (h-15, h-17).
- **Before the pane fix**, the probe showed a scrollbar press ending the jump through a caret
  move, from `noteEditors.dispatch` (h-09).

r4 checks, all through gheavy (13:14–13:40, then the reruns):
- tsc passed, and test-s1208-sb, test-r27o and test-link-subpaths passed.
- 124 of the 128 `test`/`posttest` commands passed. The other four:
  - **test-r27a and test-r27g:** the same assertions as on b02b993, so they were already failing.
  - **vitest:** one timing check, the 5,000-element drawing parse at 25.2 ms against a 25 ms
    limit. Rerun alone, all 37 of `scene.test.ts` passed.
  - **test-bases-card-links:** the known flake. In the test's own lookup, `scrollIntoView` reads
    null after 107 checks. Run twice on each tree, it failed once on af8dbd3 src and once on r4
    src, at the same place both times, and passed with 112 checks on the other run.

## Review r5 fixes

Review SB r5 of 48e34c1: FAIL, no blocker. The r4 cases are confirmed fixed. Two should-fix items
and a test nit.

- **Item 1: the scroll-key handler also caught keys typed into the editor and into fields.**
  - The `keydown` listener sits on the note's scroller, so it also heard keys meant for the
    editor and for inputs inside the note. For example, Home at the start of the jumped heading
    or a space typed into the in-note find field ended the jump, though nothing moved.
  - `onKey` in `outlineView.ts` now has two paths:
    - **A plain scroll key on content that is only read** (Reading view): PageUp, PageDown,
      Home, End, the up and down arrows, Space and Shift+Space. "Plain" means the target is not
      editable and not a control (`input`, `textarea`, `select`, `button`, `a[href]`,
      `summary`, or the button, checkbox, link and textbox roles), with no Ctrl, Alt or Meta.
      Such a key ends the jump at once, still also at the scroll limit.
    - **Any other key** (in the editor, in a field such as find, on a control, or with a
      modifier) ends the jump only if the note's scroller moved within the two frames after
      it. What the key does to the caret is left to the caret rule.
  - So Home at the heading start, or a key that types into find, keeps the jump. Shift+Arrow or
    Ctrl+Home move the caret, so the caret rule ends it.
  - The in-note find selects the nearest match as you type. A query that matches moves the
    caret, and the caret rule ends the jump; the key itself does not.
- **Item 2: `scrollbarHit` only knew a right or bottom gutter.** It moves to its own module,
  `shell/scrollbar.ts`:
  - **`scrollbarAt(geometry, x, y)`** is a pure function with a vitest file of 7 cases.
  - **`scrollbarHit(el, e)`** reads the geometry from the element and its computed style.
  - **Borders:** the border widths come from the computed style, and a point on a border is
    never a scrollbar.
  - **A reserved scrollbar** (classic, or a `scrollbar-gutter`): its width is the offset size
    beyond the client size and both borders. It is on the left when `clientLeft` is larger than
    the left border (right-to-left), otherwise on the right; a horizontal one is at the bottom.
  - **An overlay scrollbar** reserves no space. When an axis can scroll and nothing is reserved,
    the scrollbar is taken as a 16px strip at the inline end (the left when right-to-left) and
    at the bottom. 16px is the widest platform overlay bar: Windows' expanded one; macOS's is
    15px. `scrollbar-width: none` means no scrollbar.
  - **Not scrollable:** a scrollbar only counts while its axis can scroll, so an empty stable
    gutter in a short note is treated as padding again. A press there puts the caret beside
    the line, as before r4.
  - **The app's own path is unchanged.** On Linux, `.view-content` has a 12px right gutter
    (`scrollbar-gutter: stable`, styled `::-webkit-scrollbar`) and no border, so the first
    branch applies there exactly as before.
  - **Why overlay is unlikely in this app:** a styled `::-webkit-scrollbar` turns overlay
    scrollbars off in Chromium (WebView2) and WebKit, so the overlay branch is a guard.
- **Nit: tests stand on their own.** Each case after the Reading-view one starts its own jump
  through a helper (`jumpLast`): a click on "Last words" in the outline, then the note set to its
  end.

Tests in `scripts/test-s1208-sb.mjs`, now 91 checks. New in r5:
- **Live Preview, Home:** the caret at the heading start, then a real Home. Neither the caret
  nor the view moves, and "Last words" stays marked.
- **Find:** Ctrl+F, a jump, a real click into the find field, then real keys `z`, `q` and Space.
  - The field reads "zq ", and the query matches nothing, so find selects nothing.
  - Neither the caret nor the view moves, and "Last words" stays marked.
- **Padding beside another line:** a real click 8px into the pane beside "A short last section."
  puts the caret at that line's start, and the jump ends.
  - The padding-beside-the-heading case now picks the heading line. The first line containing
    "Last words" is the Penultimate paragraph with its link.
- **`scrollbarHit` on real elements:** a 4px-bordered scroller with a stable gutter, and a
  right-to-left one with a left border.
  - The right gutter is a scrollbar; its padding, both borders and the left padding are not.
  - The left scrollbar is one; its border and the right padding are not.
  - With `scrollbar-width: none`, the edge is padding.
  - On 48e34c1 the page check uses that tree's `scrollbarHit` from `dom.ts`, so the old helper
    is tested on the same elements.
- **`src/shell/scrollbar.test.ts`:**
  - the pane's gutter;
  - borders;
  - a left reserved bar;
  - overlay bars (left-to-right and right-to-left);
  - no bar where an axis cannot scroll, or with bars hidden;
  - horizontal bars;
  - points outside the element.

Results by tree (the new files taken out for the old ones):

| Tree | Checks failing | Which |
|------|----------------|-------|
| r5 | 0 of 91 | none |
| 48e34c1 | 4 | Home at the heading start; the space typed into find; the old helper counting the right border as a scrollbar; the old helper missing the left scrollbar (`{"rightBorder":true,…,"rtlGutter":false}`) |
| af8dbd3 | 4 | the r4 cases (Reading-view keys, padding, scrollbar caret), and no `scrollbarHit` at all |

Real app (dev-URL build on WebKitGTK), private headless sway, real clicks, drags and keys:
- **Live Preview**, outline "Last words":
  - Home keeps "Last words" marked (i-01);
  - Ctrl+F keeps it marked (i-02);
  - typing "zq " into the find field keeps it marked, with 0 of 0 matches (i-03).
- **Reading view**, outline "Last words": PageUp, then PageDown back down, ends it; the top edge
  is marked (i-05, i-06).
- **Live Preview again**, a scrollbar drag away and back: Section 40 is marked, and the caret
  stays on the heading (i-07, i-08).

r5 checks, all through gheavy (18:23–18:50):
- tsc passed; test-s1208-sb, test-r27o and test-link-subpaths passed.
- 126 of the 128 `test`/`posttest` commands passed, vitest included (with `scrollbar.test.ts`)
  and test-bases-card-links.
- test-r27a and test-r27g failed with the same assertions as on b02b993, so they were already
  failing.

## Review r6 fixes

Review SB r6 of f1c1c57: FAIL, no blocker. These r5 fixes are confirmed:
- the settled Home-at-heading-start and find-space cases;
- the left scrollbar and border handling;
- the jump each check now starts on its own.

There are two should-fix items and a test nit.

- **Item 1: the two-frame sample credited a key with movement it did not cause.**
  - **The problem:**
    - r5 ended the jump when the note's scroller moved within two frames of a key. So a layout correction
      in those frames was blamed on the key.
    - A scroll that started later (smooth or deferred) was missed.
  - **The fix:** there is no time window any more. `onKey` in `outlineView.ts` decides from what the key
    means where it was pressed.
    - **Which keys count:** PageUp, PageDown, Home, End, the up and down arrows, Space and Shift+Space,
      with no Ctrl, Alt or Meta, while no IME composition is running. Their default action scrolls a page
      when the focus is not in a field.
    - **In a field** (the editor in Live Preview or Source, the inline title, find, any `input`,
      `textarea`, `select` or editable element), the key belongs to the field. CodeMirror keeps the caret
      in view, so a key that scrolls there also moves the caret, and the caret rule decides. A key that
      moves nothing keeps the jump, even when a correction moves the view in the next frame.
    - **On content that is only read** (Reading view's `.cm-content`), the key ends the jump at once. This
      includes at the scroll limit, where nothing moves.
    - **Anywhere else in the note** (a link or a button the focus is on), the key ends the jump, because
      its default action still scrolls the note, however late that scroll lands. Two exceptions:
      - an earlier handler took the key (`defaultPrevented`);
      - Space presses the control (a button, `summary`, or the button, checkbox, switch, menu item, tab
        and option roles).
  - **Left out on purpose: the left and right arrows.** `.view-content` sets only `overflow-y`, so it can
    scroll sideways when content is wide. A sideways scroll does not change which heading is on screen,
    so it has no reason to end a jump. In the editor, those keys move the caret, and the caret rule
    already applies.
- **Item 2: `scrollbarHit` guessed overlay scrollbars from nothing.** `shell/scrollbar.ts`:
  - **The overlay guess is gone.** A 16px strip at the edge used to count as a scrollbar whenever an axis
    could scroll and nothing was reserved. Now only a reserved scrollbar counts: the offset size beyond
    the client size and both borders. A press where an overlay bar might be drawn is padding, as before r4.
    An overlay bar leaves no trace in the geometry: it may be hidden, and its width is not known.
  - **A real scrollbar needs an overflow policy the user can scroll** (`auto`, `scroll` or `overlay`) as
    well as a range. With `overflow: hidden` or `clip`, a script can still scroll the element, and a
    `scrollbar-gutter` still reserves space, but no scrollbar is drawn there. So it is padding.
  - The `rtl` and `hidden` fields are gone from `ScrollGeometry`, which now carries `overflowX` and
    `overflowY`. The side comes from `clientLeft` beyond the left border, as in r5.
  - **The app's normal path is unchanged.** `.view-content` has no border, a 12px reserved right gutter
    (`scrollbar-gutter: stable`, styled `::-webkit-scrollbar`) and `overflow-y: auto`. So a press in that
    gutter is a scrollbar press while the note can scroll, exactly as in r4 and r5.
- **Nit: shared Reading-view jumps.**
  - Shift+Space and Space each start with their own jump: a real click on "Last words" in the outline,
    with the note at its end.
  - Space at the bottom pins cancellation without movement: `scrollTop` stays the same, and the jump
    ends.
  - End was not used for that check: in Reading view, CodeMirror's End moves the caret to the line's
    end, so the caret rule could end the jump as well.

Tests in `scripts/test-s1208-sb.mjs`, now 108 checks. New in r6:
- **Reading view:** Shift+Space and Space at the bottom, each with its own jump (see the nit).
- **Live Preview, Home during a correction:**
  - The setup:
    - a jump;
    - a capture `keydown` listener that moves the view up 40px in the next frame, like a layout
      correction;
    - then a real Home at the heading start.
  - The caret does not move, and the view does.
  - Back at the end by script, "Last words" stays marked: the key is not credited with the correction.
- **A button in the note, PageDown with a late scroll:**
  - The setup:
    - a jump;
    - a real click that focuses a button in the note;
    - a real PageDown whose browser scroll is cancelled after the note has seen it;
    - the scroll made by script five frames later, past the old two-frame window;
    - then back at the end.
  - The top edge is marked: the jump ended.
- **The same button, Space:** the button is pressed (its counter goes up by one), and "Last words" stays
  marked.
- **`scrollbarHit` on real elements:**
  - `overflow-y: hidden` with nothing reserved: a point 8px from the edge is padding.
  - `overflow-y: hidden` with `scrollbar-gutter: stable`: the 12px gutter is not a scrollbar.
- **`src/shell/scrollbar.test.ts`:**
  - Overlay cases now expect padding.
  - New cases for `overflow` `hidden`, `clip` and `visible` with a gutter, and for a horizontal bar under
    `overflow-x: hidden`.

Results by tree (the new files taken out for the old ones):

| Tree | Checks failing | Which |
|------|----------------|-------|
| r6 | 0 of 108 | none (vitest `scrollbar.test.ts` 7 of 7, tsc clean) |
| f1c1c57 | 5 | Space at the bottom (nothing moved, so the sample kept the jump); Home credited with the correction; PageDown with the late scroll missed; the overlay guess at 8px under `overflow: hidden`; the hidden-overflow gutter counted as a scrollbar |
| af8dbd3 | 5 | Space at the bottom; PageDown on the button; the r4 cases (padding, scrollbar caret); no `scrollbarHit` |

Real app (dev-URL build on WebKitGTK), private headless sway, real clicks, drags and keys, outline
"Last words" on `Notes/SB jumps.md`:
- **Live Preview:**
  - Home at the heading start keeps "Last words" marked; the pointer was moved off the outline before
    the check (j-04, j-05).
  - A click in the left padding beside the heading keeps it marked (j-06).
  - Ctrl+F and typing "zq " (0 of 0 matches) keep it marked (j-07).
- **Reading view:**
  - Space at the bottom does not move the view, and it ends the jump: Section 40, the top edge, is
    marked (j-08, j-09).
  - A fresh jump, then PageUp, ends it: Section 38 is marked (j-10).
- **Live Preview again:** a fresh jump, then a scrollbar drag up and back down. The jump ends (Section
  39 is marked), and the caret stays on the heading (j-11, j-12).

r6 checks, all through gheavy (three trees 22:19; real app 22:47; full suite 22:50–23:18):
- tsc passed; test-s1208-sb, test-r27o and test-link-subpaths passed.
- 126 of the 128 `test`/`posttest` commands passed, including vitest (with `scrollbar.test.ts`) and
  test-bases-card-links.
- test-r27a ("status bar is a right-hand cluster") and test-r27g ("pills are 13px normal text…")
  failed with the same assertions as on b02b993, so they were already failing.

## Review r7 fixes

Review SB r7 of 6d781f8: FAIL, no blocker. These r6 fixes are confirmed:
- the overlay scrollbar guess is gone;
- the r6 nit is fixed;
- the two-frame sample is gone.

Should-fix 1 was partly fixed. There are three should-fix items and a nit.

- **Items 1 and 2: a key on a widget inside the note's content was judged by its ancestors.**
  - **The problem:** r6 looked up the tree from the key's target.
    - Any `[contenteditable=true]` ancestor counted as "the editor took the key". CodeMirror draws its widgets
      (`contenteditable=false`) inside its editable content, so in Live Preview a Page key on the Properties
      heading was left to the caret rule. The browser scrolls the note there and the caret stays, so the
      jump stood and came back at the end.
    - Any `.cm-content` ancestor counted as Reading view's surface. That rule ran before `defaultPrevented`
      and Space activation were checked. So Space on Reading view's Copy button, or Space folding the
      Properties heading, ended the jump.
  - **The fix:** `onKey` in `outlineView.ts` now classifies the focused element itself (the key's target):
    - **an editing host or a text field:** `target.isContentEditable` (the element's own state, false inside
      a widget), or a `textarea`, `select` or text-like `input`. The caret rule decides, as before.
    - **Reading view's surface itself** (`target.matches(".cm-content")`, not editable there): a plain scroll
      key ends the jump, also at the scroll limit. CodeMirror's own `preventDefault` for its Page-key caret
      move does not count here.
    - **anything else is a control:** a widget's button or heading inside the content, or a link. A plain
      scroll key ends the jump unless a handler took it (`defaultPrevented`) or Space presses the control.
      Pressed controls are buttons, `summary`, the pressed input types, and the button-like roles.
  - Checkboxes, radios and other pressed input types are no longer counted as fields. A Page key on one
    scrolls, and Space on one presses it.
- **Item 3: the late-scroll probe did not show that the key started a scroll.**
  - The old probe cancelled PageDown, then scrolled by script, and used a probe button outside
    `.cm-content`. It is removed.
  - The no-op overlap probe (Home during a correction) stays.
  - The new probes use real widgets on a short note (`SB widgets.md`: properties, three short sections and a
    code block). Its Properties block is still drawn with the view at the end.
  - **Live Preview, Properties heading:**
    - focused (`focus({preventScroll:true})`), not editable inside an editable ancestor;
    - a real PageUp, then a real ArrowUp, each with a fresh jump. Each has separate checks: the caret is
      unchanged, and the jump is cleared ("Last words" is not marked back at the end). ArrowUp also checks
      that the note scrolled up;
    - a real Space folds the block (the heading takes the key), the caret stays and "Last words" stays
      marked; Space again unfolds it.
  - **Reading view, the code block's Copy button:** a real hover shows it, then the focus goes to it.
    - Space presses it (a click counter goes up by one), nothing moves, and the jump stands.
    - An uncancelled PageUp and an uncancelled ArrowUp, with room above: the caret stays and the jump ends.
      ArrowUp also checks the scroll.
    - A consumed key is checked on its own: a `keydown` handler on the button takes PageUp. Nothing scrolls,
      the caret stays, and the jump stands.
  - **Why the scroll is asserted with ArrowUp:** in headless Chromium, a Page key with the focus on such a
    control reaches the note unhandled and scrolls nothing, while an arrow key scrolls. A probe showed both:
    PageUp on the Copy button 233 -> 233, `defaultPrevented` false; ArrowUp 233 -> 193. PageUp is asserted
    for the caret and the jump, and its message reports the scroll. The real app (WebKitGTK) does scroll on
    a Page key there; see below.
- **Nit:** the key checks name the focused element in their messages, for example `key on
  div.properties-heading`, `key on button.copy-code-button`, `key on div.cm-content (editable)`.

Tests in `scripts/test-s1208-sb.mjs`: now 151 checks.

| Tree | Checks failing | Which |
|------|----------------|-------|
| r7 | 0 of 151 | none (tsc clean) |
| 6d781f8 | 4 | PageUp and ArrowUp on the Properties heading kept the jump; Space on the Copy button ended it; a PageUp the button's handler took ended it |

Real app (dev-URL build on WebKitGTK), private headless sway, real clicks and keys. Scratch-vault notes
`Notes/SB widgets.md` and `Notes/SB props.md` (properties and two short sections):
- **Reading view, SB widgets** (k-10 to k-12):
  - outline "Last words", then Tab: the focus goes to the Properties heading, and WebKit scrolls it into
    view;
  - a real PageDown there scrolls the note back to its end (WebKitGTK scrolls for a Page key on the
    control, unlike headless Chromium);
  - "Last words" is not marked: the jump ended.
- **Reading view, SB props** (k-21 to k-25):
  - outline "Last words", then Tab to the Properties heading, and "Last words" is still marked;
  - a real Space folds the properties, so the note no longer scrolls, and "Last words" stays marked: the
    consumed Space keeps the jump. On 6d781f8 the `.cm-content` rule would have ended it;
  - a real PageDown, with nothing to scroll, ends it ("Opening" is marked);
  - Space unfolds the block again.
- **Live Preview, SB props:**
  - **Tab is no way in** (k-09): in the editor, Tab indents the line (the scratch note was restored with
    Ctrl+Z).
  - **A press on the Properties heading with a jump standing** (k-03 to k-07): WebKitGTK first moves
    CodeMirror's caret to the top and scrolls a little. That press's click is lost (no fold), and the caret
    rule ends the jump; a second press folds. This happens before any key and is outside this change; it is
    noted here, not changed.

r7 checks, all through gheavy (two trees; widget probe; real app 00:46; full suite 00:49–01:17):
- tsc passed; test-s1208-sb, test-r27o and test-link-subpaths passed.
- 126 of the 128 `test`/`posttest` commands passed, including vitest and test-bases-card-links.
- test-r27a ("status bar is a right-hand cluster") and test-r27g ("pills are 13px normal text…")
  failed with the same assertions as on b02b993, so they were already failing.

## Review r8 fixes

Review SB r8 of 860276f: FAIL, no blocker. Confirmed fixed from r7:
- item 1;
- the production side of item 2;
- the r7 nit.

Item 3 is partly confirmed. One should-fix item remains.

- **Item: the Live Preview widget Page key did not assert that the note scrolls.**
  - Headless Chromium does not scroll for a Page key with the focus on such a control (r7 notes). So the
    browser test keeps ArrowUp for the scroll assertion, and PageUp for the caret and the jump (unchanged
    apart from a comment pointing here).
  - The Live Preview Page key is checked in the real app instead (WebKitGTK), with a separate check for
    each of the three: the scroll offset changes, the caret stays, the jump is cleared.
  - The check found no fault, so production code is unchanged.

**How a Live Preview widget gets the focus while a jump stands.** A jump calls `view.focus()`, so a widget
can only take the focus afterwards, and without moving the caret:
- **Tab** does not work: in the editor it indents the line (r7).
- **A press on the Properties heading** does not work either: WebKitGTK moves CodeMirror's caret first,
  which ends the jump (r7).
- **Escape, then Tab** does work. This is CodeMirror 6's tab-focus escape: after Escape, the next Tab within
  two seconds is left to the browser. It moves the focus to the first focusable element in the content, the
  Properties heading, and the caret stays where the jump put it. Nothing in this app takes Escape in a plain
  note.

**How the jump's state is read.**
- **Folding the Properties block:** Space on the focused heading folds it, and the outline keeps that key as
  the control's (r7). The short note `Notes/SB props.md` then has no scroll range, and the outline's
  no-range rule applies: "Last words" is marked if the jump stands, "Opening" if it was cleared.
- **A refresh the jump survives:** the outline recomputes its mark on a scroll event, a jump, an edit or a
  mode change. Folding at scroll offset 0 fires no scroll event (see below), so a click on the header's mode
  button (Reading view) is used. A mode change keeps a standing jump, and that click is outside the note's
  scroller.
- **The caret:** Shift+Tab from the heading gives the editor the focus back without moving the caret. Live
  Preview then shows the heading's `##` with the caret before it.

Real app (dev-URL build on WebKitGTK), private headless sway, real clicks and keys. The two runs differ only
in the PageUp:

| Step | Control run (no PageUp) | Page-key run |
|------|-------------------------|--------------|
| Outline "Last words" (a jump) | view at its end, Properties heading at y=110, caret at "## Last words", "Last words" marked (c-1) | the same (r-1) |
| Escape, Tab | focus on the Properties heading; WebKit scrolls it into view (y 110 -> 138) | the same (r-2) |
| PageUp | none | **scroll offset changes:** the content moves 38px, Properties y 138 -> 176, view at the top (r-3) |
| Space (fold), Shift+Tab | **caret unchanged:** `\|## Last words` (c-3) | **caret unchanged:** `\|## Last words` (r-4) |
| Mode button (refresh) | "Last words" marked: the jump stands (c-4) | **jump cleared:** "Opening" marked (r-5) |

A first pass without the mode-button refresh gave the same frames (m-01 to m-09), but its final "Opening"
could have been a mark that had not been refreshed, so the refresh was added.

**Observed, outside this change: a mark that is not refreshed after a layout change.** Folding or
unfolding the Properties block at scroll offset 0 changes the note's height but fires no scroll event. The
outline then keeps its last mark until the next scroll, caret move, edit or mode change. In m-04, after an
unfold with the view at the top, "Last words" was still marked from the folded, no-range state. This is not
part of the heading-jump keys and is noted here, not changed.

r8 checks: no code changed (one test comment). `node --check` on the test passed. The real-app session ran
through gheavy, and sway, the app and Vite were stopped afterwards.
