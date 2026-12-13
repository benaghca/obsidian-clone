# S1208 SL: Reading view paging, search Escape, Backlinks for a base, plain unresolved footnotes

These are SK's findings 4–7 (`/mnt/build/grove-s1208-sk/rebuild/S1208_SK_FINDINGS.md`). All four were reproduced in the real app on main 2855d318's code, then fixed and checked again there.

## How the real app was run

**Binary.** The real Tauri app is the debug build from round SJ (`/mnt/build/cargo/grove-s1208-sl/grove-app`, copied from SJ's target).
- `git diff 7527048c 2855d318 -- rebuild/app/src-tauri` is empty, so its Rust is main's.
- I cancelled my own queued rebuild, which would have produced the same binary, to free the shared gate.
- It loads this worktree's front end from Vite on port 1427: 2855d318's front end for "before", SL's for "after".

**Isolation.**
- A private headless sway (`WLR_BACKENDS=headless`), with its own socket under `/tmp/grove-s1208-sl-run.*`.
- `WAYLAND_DISPLAY` set to that socket, `GDK_BACKEND=wayland`, `DISPLAY` unset.
- `HOME=/tmp/grove-s1208-sl-home`.

**Input.**
- Keys through `wtype` and clicks through a virtual pointer, both on that socket.
- State read through SH's probe plugin (SK's copy), with SK's page client, loaded from a scratch Vite config (`/tmp/grove-s1208-sl-tools`). Nothing of it is committed.

**Vault.** `/tmp/grove-s1208-sl-vault`, built by SB's vault script (a scratch copy allowed to write under `/tmp/grove-s1208-sl-*`). 297 files. I added two notes:
- `Notes/Base links.md`, which links and embeds `Projects.base`;
- `Notes/Projects mention.md`, which names "Projects" in plain text.

**Cleanup.** Everything I started was stopped afterwards.

## 1. Page Down / Page Up in Reading view (SK finding 5)

**Before (real app):**
- Steps: Notes/Long reference (117,553 characters), opened from the quick switcher, then Ctrl+E for Reading view. Focus was on the content. The view is 722px tall.
- Page Down moved +377px, then +753px. Page Up moved −117px.
- **Why:** the note scrolls in `.view-content`, the view around the editor, which also holds the inline title. CodeMirror's own scroller does not scroll, so its page command takes the window's height as a page. It moves the hidden caret by that much, then scrolls only enough to show the caret.

**Fix:** `src/editor/readingPage.ts`, added to the Reading-view extensions in `editor.ts`, at the highest priority.
- Page Down and Page Up with no modifier page the scroller that holds the note by `max(0.875 × height, height − 40)`. This is the page step WebKit and Chromium use.
- The scroll glides for 120ms, ease-out, by requestAnimationFrame. WebKitGTK's own `scrollTo({behavior: "smooth"})` stalled after one frame (5–7px) in the app, so I don't use it.
- A press while a glide is running pages on from that glide's target. A held key therefore adds exactly one page per repeat.
- With reduced motion set, the scroll jumps instead of gliding.
- The caret is not moved.
- Live Preview and Source mode are unchanged: CodeMirror's paging and caret motion.

**After (real app):**
- Page Down: +682px, +682px. Page Up ×2: back to the exact start.
- Four quick presses: exactly 4 pages, with no frame gap over 50ms (the probe's recorder). The first frame came 10ms after the key.
- 30 presses down, then 30 up: exact.
- Live Preview: Page Down still moves the caret (line 5 to line 100), as on main.

**Seen but not mine:** a note opened straight into Reading view starts 76px down. That is SK's fix 2 (`noteEditors.ts`), not yet on main. Paging is relative, so it works from there.

## 2. Escape in the search pane (SK finding 6)

**Before (real app):** Ctrl+Shift+F, type `habit` (168 results), Escape. The field and the results were empty, and focus stayed in the field. That is WebKit's default for `<input type="search">`.

**Chosen behavior:**
- Escape in the search field keeps the query and its results, and returns focus to the active note. If the active tab is not a note, the field just loses focus.
- The ✕ button still clears the query.
- When a menu is open, Escape is left to the menu.

**Why:**
- A search is often built up over several tries. Losing it to one stray Escape, the key people press to "get out", costs more than the rare wish to clear it, and clearing is one click on ✕ or Ctrl+A, Backspace.
- Escape commonly means "leave this field". Going back to the note lets you keep reading or editing with the results still in view, to click through.

**After (real app):**
- Escape left "habit" and its 168 results in place, and focus went to the note.
- The note's scroll did not move: Reading view, top 2782px before and after.
- Page Down then paged the note (+682px).

**Change:** `shell/searchView.ts`, a keydown handler on the field, +8 lines.

## 3. Backlinks while a base is active (SK finding 7)

**Before (real app):** with Notes/Projects.base open, "Backlinks: Show backlinks" showed "Linked mentions" and "Unlinked mentions" headings with no counts and nothing under them. A note did link to the base.
- **Cause 1:** the pane's file was the active note, or a canvas's file, so a base had none.
- **Cause 2:** the first refresh with no file never drew the "No file is open." line, so the headings stayed bare. A graph tab showed the same.

**Fix:** `shell/backlinksView.ts`.
- The pane follows the file any file view shows: canvas (as before), and now base, drawing, image, audio, video and PDF. Notes link to and embed all of these, and Obsidian's Backlinks pane works for any file.
- The list now draws on its first refresh even when there is no file.

**After (real app):**
- Projects.base active:
  - Linked mentions 2, from "Base links" (`[[Projects.base]]` and `![[Projects.base]]`).
  - Clicking the Unlinked mentions header gave 1: "Projects mention", with "Projects" highlighted.
- Graph view active: "No file is open." under both headings.

## 4. A section embed's unresolved footnote (SK finding 4)

**Before (real app):** in Notes/Weekly digest's `![[Rust ownership#Why it matters]]`, `[^0]` showed with `^0` as a `cm-link`, in link colour, leading nowhere. Its definition is outside the section.

**Fix:** `editor/livePreview.ts` `decorateLink`, +4 lines.
- A `[^label]` with no URL is a footnote reference and never a link.
- A resolved one is still drawn by the footnote code as a superscript.
- One with no definition in the text being drawn is left as text, as Obsidian shows it.
- Only the decoration changes. The text, its positions and "Edit this block" line mapping are untouched.

**After (real app):**
- The embed's line is plain text, `…not days.[^0] #idea`, with no `cm-link` in it, in Live Preview and in Reading view.
- The note's own footnotes 2 and 3 are still superscripts.

**Not changed:** resolving the reference (bringing the source note's definition into the embed). Obsidian does not resolve these either.

## Tests

**`scripts/test-s1208-sl.mjs`:** headless Chromium against the mock vault, with real keys and clicks. 17 checks; it is in `npm test`.

| Item | What it checks | On 2855d318's code |
|---|---|---|
| Paging | Page Down pages by the step; twice; Page Up ×2 back to 0; four quick presses give four pages; stops at the end and the top; Live Preview still moves the caret | **4 fail** (246px, 1126px, back to 85px, 3046px of 3528) |
| Search | Escape keeps the query and its results, and focus goes to the note; ✕ still clears | **2 fail** (value "", 0 results, focus in the field) |
| Backlinks | Base active: Linked mentions 2 (SL Plan, SL Review); Unlinked mentions, opened by a click on its header, 1 (SL Other) | **2 fail** (no count, no files) |
| Footnote | The embed shows `[^0]`, but not as a link; the note's resolved footnote is still a superscript | **1 fails** (`^0` is a link) |

All 17 pass on SL's code.

**Other checks:** tsc is clean; the full run is below.

## Full run

On 102f558, every `test` and `posttest` command was run one at a time through the gate, each continuing past failures: **131/135 exit 0**.
- tsc: 0.
- vitest: 143 files / 2223 tests passed.
- test-s1208-sl: 0.
- The 4 failures are test-r27a, test-r27g, test-canvas-notes and test-math, the ones known on main.
- Tracked screenshots the run rewrote were restored.

## Net line change

In `rebuild/app`, 7 files:
- **Code +80/−5:**
  - `readingPage.ts` +57;
  - `backlinksView.ts` +9/−5;
  - `searchView.ts` +8;
  - `livePreview.ts` +4;
  - `editor.ts` +2.
- **Tests +167:** `test-s1208-sl.mjs`.
- **`package.json`:** ±1.

## Left, with steps

- **Plain `[brackets]` are drawn as a link.** Text like `Plain [brackets] stay.`, with no URL and no reference definition, still gets `cm-link` on "brackets", in a note and in an embed alike (seen in this test). Obsidian shows it as text.
  - The parser makes a Link for any `[text]`. Treating every URL-less `[text]` as text would break reference-style links (`[text]` with a `[text]: url` definition). The fix needs a check against the note's link reference definitions.
  - Not done here; it is outside the four items.
  - Steps: a note with `See [this] now.`, in Reading view.
- **Home / End in Reading view** still go through CodeMirror's caret motion and were not part of this round. Ctrl+Home and Ctrl+End were not checked either.
- **A note opened straight into Reading view starts 76px down.** That is SK fix 2, in SK's open round (`noteEditors.ts`), and I did not touch it.
- **Not built:** S2 waits on the owner. Nothing in SK, SI, RY, SF or RZ files was changed.

## Review r1 fixes

Review: `REVIEW_SL_r1.md` (FAIL: no blocker, 3 should-fix, 2 nits). All 5 items are done.

### Should-fix 1: a glide could scroll the next note in the same pane

- **Cause:** the glide's frames were keyed by the pane's scroller, which outlives the note. A same-pane tab switch swaps the editor's state and restores the incoming note's scroll position, and the next frame then wrote the first note's position over it. A Page Down in the second note also started from the first note's target. A mode switch or closing the pane left the frames running.
- **Fix (`readingPage.ts`):** the glide now belongs to a `ViewPlugin`, which exists only while Reading view's extensions are in the state.
  - These all destroy the plugin and stop the glide:
    - a new note in the pane (`setState`);
    - leaving Reading view (the mode compartment is reconfigured);
    - closing the pane (the view is destroyed).
  - A `wheel`, `pointerdown` (which covers the scrollbar) or `touchstart` on the scroller stops the glide too, so the frame loop no longer fights the user.
  - Held-key repeats still page on from the last target.
  - I first tried stopping when `scrollTop` differs from the last value written. That also stopped on CodeMirror's own small corrections while it measures lines: Page Down stopped short of the end (6380 of 9870). The input events are the precise signal, so I kept those.
- **Real app** (private headless sway, SJ binary, 722px view): note A at 0 and note B at 1500, one pane, both in Reading view. Page Down in A, then Ctrl+Tab straight after (one `wtype` call):

| | B after the switch | B's own Page Down |
|---|---|---|
| 102f558 (r0) | **682** (A's glide wrote over it) | — |
| r1 | **1500**, 3 out of 3 | 2182 (+682), 3 out of 3 |

  - Page Down then Ctrl+E (to Live Preview) at once: the glide stopped at once (A at 65px, mode live).

### Should-fix 2: search Escape during IME composition

- **Fix (`searchView.ts`):** the guard now uses `composing(e)` from `shell/menu.ts` (`isComposing` or key code 229). It used `isComposing` alone.

### Should-fix 3: reference links whose text starts with a caret

- **Fix (`livePreview.ts`):** the guard now skips only a whole node that is exactly `[^label]`, where the label has no spaces or `]` and there is no URL.
  - `[^see docs][manual]` keeps its link styling; it has a LinkLabel and a space.
  - Inline links with a URL and images never reach the check.

### Nits: test additions to `test-s1208-sl.mjs`

17 checks become 31.
- **Paging:**
  - the scroll passes through intermediate positions (7 positions on the way to 882);
  - Page Down held through CDP auto-repeat (5 keydowns, then one keyup) pages 5 times;
  - a wheel turned during the glide stops it;
  - a same-pane tab switch mid-glide leaves the incoming note at its own scroll position (1500) after the animation window. The check also asserts that the glide was in flight at the switch.
  - a Page Down right after the switch pages from that note's own position.
- **Search:**
  - Escape with key code 229 keeps focus in the field;
  - the clear button also empties the results and leaves focus in the field.
- **Backlinks:** four quick note/base switches end on the base's two linked mentions. Then opening a note shows that note's own "No backlinks found."
- **Footnotes:**
  - `[^see docs][manual]` is a link;
  - a callout with an unresolved `[^zz]` shows it as text;
  - "Edit this block" goes from opacity 0 to 1 on a real hover over the callout, and a real click on it puts the caret in the callout's source;
  - a click on the section embed puts the caret in its `![[…]]` line;
  - the note's text is unchanged.

**On 102f558's three files, 5 checks fail:**
- the wheel check;
- the tab switch: the incoming note is at 882, the first note's target, not 1500;
- Page Down after the switch: 1764 instead of 2382;
- IME Escape: focus moved to the note;
- the reference link: no `cm-link`.

### r1 test results

All commands went through the gate, one at a time:
- tsc 0;
- vitest `src/editor` 28 files / 288 tests;
- test-s1208-sl 31/31.

**Full run:** 131/135 exit 0.
- vitest: 143 files / 2223 tests.
- The 4 failures are only test-r27a, test-r27g, test-canvas-notes and test-math, the ones known on main.
- Shots were restored.

**Net r1 change since 607b0fc7:**
- code: `readingPage.ts` +61/−33, `livePreview.ts` ±3, `searchView.ts` ±2;
- tests: `test-s1208-sl.mjs` +113/−2.
