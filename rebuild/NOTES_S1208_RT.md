# S1208 RT: narrow tab titles and long search snippets

Branch `rebuild/s1208-rt` from local main `128cd15`, in `/mnt/build/grove-s1208-pl`. This round covers RD's rough spots 3 and 5 (`/mnt/build/grove-s1208-rd/rebuild/S1208_RD_FINDINGS.md`).

## What changed

### 3. A narrow inactive tab's title click closed the tab

- **Confirmed before the change.** In headless Chromium on the round-start code (`git archive 128cd15`), eight tabs, one of them `Projects.base`:
  - At its 53 px minimum, the base tab shows its view icon and a letter or two of title.
  - Hovering the title faded in the × over it, and the point under the title's centre was the × itself.
  - A real click there closed the tab: 8 tabs went to 7.
  - A plain note tab at 70 px also showed the × over its title on hover.
- **Why T2 didn't cover it.** T2 hides the × only below 53 px. View and base tabs never get that narrow: T1 gives a tab with an icon a 53 px minimum. So RD's `[grid] P...` tab kept a hover × covering almost all of its title.
- **Fix, CSS only** (`src/styles/tabs.css`):
  - A second container query, `@container (width < 72px)` (a tab under 78 px), hides the × on inactive, unpinned tabs.
  - It also drops the title's hover fade there, as there is no button for it to fade under.
  - A click on such a tab's title or view icon now selects it. A linked tab's unlink icon still takes its own click (it unlinks).
- **This is RD's suggestion,** at a threshold that covers base and canvas tabs. Below 78 px, the 20 px × covers more than half of a view tab's title room (7 px padding, 16 px icon, 2 px gap, then the title).
- **Closing is kept:**
  - The active tab still shows its × down to 53 px, and clicking it closes the tab.
  - Below 53 px, T2's rule still hides even the active plain tab's ×, because there the × would be most of the tab. That exception is unchanged and kept on purpose (see Review r1).
  - Pinned tabs are unchanged: the pin stays visible.
  - Middle-click and the tab's menu close an inactive tab directly. Ctrl+W closes the active tab only.
  - A linked tab's unlink icon still takes its own click, at every width.
  - Roomy tabs (200 px) still fade in the × on hover.
- **Obsidian comparison: not done, and I can't make it here.** I tried to run the installed Obsidian, only to read its version. The session's permission check denied it, and I did not try another way.
  - **Already on disk:** the Obsidian screenshots from earlier rounds (88 files) include no crowded tab strip. `round20-shots/obsidian-900.png` shows a single tab.
  - **So the choice rests on RD's suggestion.** It also matches what crowded browser tab strips do: only the active tab keeps its close button.

### 5. Search snippets showed whole long paragraphs

- **Confirmed before the change.** I searched for a word that recurs through a long paragraph.
  - The match row showed 745 of the paragraph's 1,861 characters, 296 px tall.
  - `snippetParts` cut 60 characters before the first hit and 60 after the *last*, so everything between the first and last hit stayed.
  - RD's `Part 380` filler repeats its words, so nearly the whole paragraph showed.
- **Fix** (`src/shell/mentions.ts`, `snippetParts`; revised in review r1):
  - Each excerpt runs from about 60 characters before a hit to 60 after it, cut at a word boundary.
  - Excerpts start from the first hit that is *displayed*. A hit inside a list, task or quote marker that the row drops no longer anchors the excerpt.
  - Repeats of a word past its excerpt are left out of the compact row. That is what keeps a long repeating paragraph short.
  - A *different* matched text further along (case counts) gets its own excerpt, after "…".
  - A compact row renders at most 240 UTF-16 units (four windows), "…" marks included.
    - Past that it is cut, inside a long match too. A cut match keeps its whole source range, so clicking it selects the whole match.
    - The rest is one click away.
  - A line whose only hit is in its list/quote marker shows the start of its body, cut the same way.
  - **"Show more context"** (the row's chevron, or the pane-wide option) shows the whole matching line, marker included, with every hit highlighted.
    - It works in Search, in Backlinks and, since r2, in embedded query blocks.
    - So every match, including a repeated word or a second link to the same note, is visible and clickable from its row.
  - A cut with no space nearby moves off the middle of a surrogate pair, so an emoji is never split.
  - Short lines are shown whole, as before, and the note's result count is unchanged.
  - Highlights keep their source columns, so clicking one opens the note at that match.
- **Where it applies.** `snippetParts` is shared, so the Search view, Backlinks/unlinked-mention rows and embedded query blocks all get the shorter rows.
  - In Backlinks only the row's display changed: one argument in `mentionRow`. The pane's refresh code is untouched.
  - **Embedded query rows** (`editor/queryBlock.ts`) get the same hover chevron.
    - It toggles the row between the compact excerpt and the whole line the index sent. The native command caps that at the line's first 240 characters and 16 hits (`clip_embedded` in `search.rs`), so text past the cap is not in the payload.
    - Clicking the row (not the chevron) still opens the note at that line, as before.
    - An expanded row wraps; a compact one stays on one line as before.
    - Since r3 the chevron is a real `<button>` with `aria-expanded`. Tab reaches it, it shows while it has keyboard focus, and Enter or Space toggles the row.
    - Since r3 an expanded row the index probably cut (240 characters, or 16 hits) ends in a faint "… continues in the note".
- **Obsidian comparison: not observed,** for the same reason as item 3. What is on disk:
  - `PROPERTIES_SEARCH_NOTES.md:53` and `CLEANUP2_TASK.md:66` record that Obsidian's search wraps long result lines rather than cutting them to one line. Grove wraps too (`pre-wrap`).
  - `ROUND27N_NOTES.md:37` records Obsidian's hover chevron per row for "Show more context", which Grove has. That chevron is now the way to see a long line whole.
  - The same notes record that Obsidian counts every match ("N results"), which Grove does.
  - No observation on disk shows how Obsidian trims around a match, so the 60-character excerpt is Grove's own choice.

## Before / after (headless Chromium, `scripts/test-s1208-rt.mjs`)

| Check | 128cd15 | Now |
|---|---|---|
| Hover a 53 px inactive base tab's title: no × over it | fails | passes |
| Click that title: tab selected, nothing closed | fails (8 → 7 tabs) | passes |
| Hover a 70 px inactive plain tab's title: no × over it | fails | passes |
| Click that title: selected, nothing closed | passes | passes |
| Active narrow base tab shows its ×, and the × closes it | passes | passes |
| Middle-click closes an inactive narrow tab | passes | passes |
| Roomy (200 px) inactive tab still shows its × on hover | passes | passes |
| Long paragraph's snippet keeps to the words around the match | fails (745 of 1,861 chars, 296 px) | passes (122 chars, 62 px) |
| Ellipsis at both ends, first hit highlighted at its column, short line whole | passes | passes |
| Clicking the highlight opens the note at that match | passes | passes |
| "Show more context" shows the whole line, both matches highlighted; the second one opens the note there | (added in r1) | passes |
| A line matching two words 623 columns apart highlights both, in two excerpts (183 of 1,245 chars) | (added in r1) | passes |
| Backlinks: compact row shows the first link; "Show more context" shows both; clicking the second opens the source at it | (added in r1) | passes |

- **The 128cd15 column** is a run of the same script in an extracted copy of the round-start tree, with `CHECK_SOFT=1`: four checks fail there.
- **Unit test** (`src/shell/mentions.test.ts`): a repeated-word paragraph gives a snippet under 140 characters, cut with "…", with only hits near the first. It fails on 128cd15 and passes now. The existing snippet tests pass unchanged.

## Tests

- `node scripts/test-s1208-rt.mjs`: 41 checks after review r3, added to `npm test` after `test-s1208-pl.mjs`.
- `npx vitest run src/shell/mentions.test.ts src/editor/queryBlock.test.ts`: 32 passed after review r3.
- `node scripts/test-tabs.mjs` passes. Five T1 checks needed an update, and nothing else in it changed.
  - The checks are: linked note, graph and canvas tabs at their minimum width; inactive graph and canvas tabs at 53 px.
  - They measured the gap between an icon and the hover ×. With the × now hidden on those inactive narrow tabs, its empty box read as a negative gap.
  - Each check now passes when the × is either clear of the icon or not shown, and still fails if a visible × overlaps the icon.
  - The click checks after them (unlink, select by icon) are unchanged and pass.
- **Full `npm test`, once:**
  - The chain stopped at `test-r27a` (status bar cluster). I then ran the remaining 74 commands, `posttest` included, one after another in one gated job.
  - 71 passed.
  - `test-r27a`, `test-r27g`, `test-canvas-notes` and `test-math` fail. All four also fail on the round-start tree, 128cd15: these are the known environment failures (pill style, module resolution, KaTeX fonts), not this change.
  - Screenshots the run rewrote were restored.

## Net line change

Against `128cd15`, after review r3:

- **App source: +201 / -32.**
  - `mentions.ts` +91/-20
  - `queryBlock.ts` +41/-3
  - `blocks.css` +34
  - `tabs.css` +16
  - `sideViews.css` +8
  - `searchView.ts` +4/-3
  - `backlinksView.ts` +4/-3
  - `sideView.ts` +3/-3
- **Tests:**
  - `mentions.test.ts` +104
  - `queryBlock.test.ts` +36/-2
  - `test-s1208-rt.mjs` new, 309 lines
  - `test-tabs.mjs` +5/-4
- **`package.json`:** one command added.

## Known gaps

- Obsidian was not observed for either item (see above).
- In a compact row, repeats of a word past its excerpt, and anything past the row's budget, aren't shown. "Show more context" shows them all.
- In an embedded query, "Show more context" can only show what the index sends: the first 240 characters and 16 hits of the line.
  - The "continues in the note" marker is inferred from those caps, because the payload carries no flag. A line of exactly 240 characters, or with exactly 16 hits, gets the marker even when nothing was cut.
  - A flag would need a Rust and IPC change. I left that out as more than this round's display fix needs.
- **Keyboard access was checked in Reading view only.** Whether Tab leaves a Live Preview editor for the chevron was not checked.
- **Pre-existing, not fixed here (logged per review r2):** with no native spans, the fallback highlighter (`spansOf` in `searchQuery.ts`) finds words in the lowercased line and uses those indices as source columns.
  - Lowercasing can change a line's length: `İ` becomes two code units. After such a character, a highlight and its jump land one unit late.
  - This predates RT.
- With the pane-wide "Show more context" on, long lines show whole again, as the option asks.
- An inactive *linked* tab under 78 px keeps its unlink icon, and its 22 px right padding stays reserved for the now-hidden ×.
- An active plain tab under 53 px still has no × (T2). Close it with Ctrl+W, middle-click or its menu.

## Review r1 (Codex, d41f07c: FAIL)

**Blocker: the snippet could show no highlight.**
- The excerpt was anchored on the first raw span, even when it lay inside the list, task or quote marker the row drops.
- **Fixed:** spans inside the marker are clipped or dropped first, and the excerpt anchors on the first displayed hit.
- **Unit test:** `- ` + filler + `needle`, with a span on the dash. It fails on d41f07c (no highlight) and passes now.

**Blocker: later hits were out of reach.**
- **Fixed, in two parts:**
  1. **Distinct words:** each *distinct* matched word gets its own short excerpt, joined by "…". Repeats of a word already shown are left out, so a repeating paragraph stays short.
  2. **"Show more context":** the row's chevron, or the pane-wide option, now shows the whole matching line in Search and Backlinks, every hit highlighted at its column.
  - So a second link to the same note, or any repeat, is visible and clickable.
- **Tests that fail on d41f07c:**
  - Unit: "a different word far along the line gets its own excerpt".
  - Browser, Search: "Show more context" shows the whole line with both matches highlighted (0 on d41f07c), and clicking the second opens the note at it.
  - Browser, Search: a line matching `zircon quasar` 623 columns apart highlights both, in 183 characters (d41f07c: only `zircon`).
  - Browser, Backlinks: after "Show more context", both links to the note are highlighted (0 on d41f07c), and clicking the second opens the source at that link (column 657, link at 644).

**Should-fix: active close button at the smallest widths.** Kept T2's exception on purpose and documented it, in the CSS comment and above.
- An active *plain* tab under 53 px has no ×, because there it would be most of the tab and a click meant to select it would close it. That was T2's bug fix, with its own tests.
- Every tab that can be 53 px or wider keeps its active ×. Base, canvas, graph and linked tabs never go below 53 px.

**Should-fix: a cut could split an emoji.**
- **Fixed:** a cut with no nearby space now moves off a surrogate pair, at either end of an excerpt.
- **Unit test:** 59 CJK characters then an emoji, at both ends. It fails on d41f07c (a lone surrogate) and passes now.

**Should-fix: the Obsidian comparison.** Stated plainly above.
- Obsidian could not be run: the launch was denied by the session's permission check, and I did not work around it.
- I compared against what is on disk: earlier rounds' observations of Obsidian's search (wrapping, the per-row "Show more context" chevron, match counts).
- No on-disk screenshot shows a crowded Obsidian tab strip or how Obsidian trims around a match.

**Should-fix: icon clearance coverage.**
- **Pinned case:** `test-tabs` now requires the pin to be visible *and* clear of the view icon for the pinned graph tab. A hidden pin no longer passes.
- **Active linked tab:** a new check in `test-s1208-rt.mjs` takes an active linked note tab at its 56 px minimum, hovered, and requires its × to be visible and clear of the unlink icon (gap 2 px).
  - I put it there rather than in the T1 loop of `test-tabs`. Activating a linked tab there makes its partner follow to the same note, which changes tabs that T1's later steps use.

**Should-fix: integration guard (package.json).** Noted for the tender.
- This branch adds only `node scripts/test-s1208-rt.mjs` to `test`, right after `test-s1208-pl.mjs`.
- A merge with main must keep it *and* main's newer commands: `test-link-display.mjs`, `test-embed-typing.mjs`, `test-ra-day.mjs`, `test-close-freeze.mjs`, `test-link-switch-guard.mjs`, `test-bases-card-links.mjs`, `test-bases-links.mjs`, `test-relative-links.mjs`.

**Nit: wording.** Corrected in `tabs.css` and above.
- Middle-click and the tab menu close an inactive tab directly. Ctrl+W closes the active tab.
- A linked tab's unlink icon still takes its own click.

**Tests after r1:**
- `tsc --noEmit` passes.
- `mentions.test.ts`: 14 passed.
- `test-s1208-rt.mjs`: 25 checks pass.
- `test-tabs.mjs` passes.
- Whole chain (test + posttest), run once and continuing past failures:
  - 108 of 113 commands pass. Besides the four known environment failures, which also fail on 128cd15 (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`), two failed:
    - `test-tabs`: my first version of the active-linked check broke it (above). That check was moved to `test-s1208-rt.mjs`, and `test-tabs` now passes alone.
    - `test-r27h`: the harness's "scratch mock vault loaded" startup check, under load. It passed when rerun alone.
- Screenshots the run rewrote were restored.

## Review r2 (Codex, 0674d69: FAIL)

**Blocker: embedded queries had no reveal.**
- **Fixed:** each embedded query row has the same hover chevron as Search and Backlinks (`queryBlock.ts`). It toggles the row between the compact excerpt and the whole line the index sent, wrapped, with every hit highlighted.
- **Native caps, accounted for:** `clip_embedded` sends at most the first 240 characters and 16 hits of a line, so that is what the reveal can show. This is documented in Known gaps.
- **Kept:** clicking the row still opens the note at its line. The chevron stops the click, so it doesn't open the note.
- **Tests that fail on 0674d69:**
  - Browser: hovering an embedded row shows "Show more context" (0674d69: no chevron). Clicking it shows the whole line with both `embedneedle` hits and offers "Hide context" (0674d69: one hit).
  - Unit (`queryBlock.test.ts`): the chevron toggles `is-expanded` and its label without calling `open`.
- **Also passing:** the chevron doesn't open the note; clicking the row opens the source at line 3.
- The `queryBlock` unit test's fake DOM gained `createElementNS` and `cloneNode`, so it can build the chevron's icon. No existing assertion changed.

**Blocker: no total budget.**
- **Fixed:** a compact row stops opening new excerpts once it would pass about 240 characters (4 × the 60-character window). The rest waits for "Show more context".
- **Unit test:** thirty `item<N>` matches about 70 characters apart. On 0674d69 they joined into one continuous row; now the row is under 300 characters, and the expanded row has all thirty hits.
- **Browser test:** twelve different words about 70 characters apart, typed as an OR query.
  - The mock sends no regex highlights, so the regex form is covered by the unit test.
  - 0674d69: 859 of 865 characters. Now: 212, and "Show more context" shows all twelve.

**Should-fix: an expanded row dropped hits in the marker.** Fixed: expanded rows keep the whole line, marker included, with every hit at its source columns. Compact rows still drop the marker. Covered by a unit test that fails on 0674d69.

**Should-fix: case-sensitive repeats.** Fixed: a repeat is now identical text, so `Foo` and `foo` each get an excerpt. Covered by a unit test that fails on 0674d69.

**Should-fix: a line whose only hit is in its marker showed the whole body.** Fixed: it shows the start of the body, cut at the same 120-character tail with "…". The expanded row shows the marker hit. Covered by a unit test that fails on 0674d69.

**Should-fix: the Search chevron label.** Fixed: the label and `is-expanded` follow the row's real expansion state, as in Backlinks. Before, they depended on whether neighbouring lines existed. Browser test on a one-line note: "Hide context" after expanding; 0674d69 said "Show more context".

**Should-fix: Unicode case-folding offsets.** Pre-existing (`spansOf` in `searchQuery.ts`); logged under Known gaps and not fixed, as the request says.

**Should-fix: comparison and interaction evidence.**
- Obsidian still cannot be run here; see items 3 and 5.
- **Added a right-click check** on a crowded inactive tab:
  - its menu is up right after the release (opacity 1, with "Close"), checked with no wait;
  - its Close closes that tab.

**Should-fix: integration.** Unchanged and noted for the tender: keep `test-s1208-rt.mjs` together with main's `test-embed-typing.mjs`, `test-bases-links.mjs` and `test-relative-links.mjs`.

**Nits, both fixed:**
- **Notes wording:** a narrow tab is selected by a click on its title or view icon. The unlink icon keeps its own click.
- **Whole-word cut test:** it now checks that the character at the cut in the source line is a space.

**Tests after r2:**
- `tsc --noEmit` passes.
- `npx vitest run`: 2,069 passed.
- `test-s1208-rt.mjs`: 35 checks pass.
- Whole chain (test + posttest), once, continuing past failures:
  - Everything passed except:
    - `vitest`: the `queryBlock` fake DOM had no SVG support. Fixed as above, then the whole vitest suite passed.
    - The four known environment failures that also fail on 128cd15: `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`.
- Screenshots the run rewrote were restored.

## Review r3 (Codex, 96d3037: FAIL)

**Blocker: a long match beat the budget.**
- **Fixed:** after the excerpts are built, `fit()` holds every compact row to 240 rendered UTF-16 units, "…" marks included.
  - This covers the first hit and hits inside a window.
  - Where the room runs out the row is cut: inside a long match too (never inside a surrogate pair), and plain text at a nearby space. The row then ends in "…".
  - A cut match keeps its whole source range, so a click selects the whole match.
- **Expanded rows are untouched** and show the complete match.
- **Unit tests that fail on 96d3037:**
  - one `BEGIN … END` match over 3,000 columns;
  - a short first hit followed by a 3,000-unit span of emoji that starts inside the window.
  - Both now come out at 240 units or fewer, with the hit ranges intact and no lone surrogate.
- **Nit:** the twelve-word and thirty-item checks now assert the 240-unit bound, "…" included, instead of a loose 300.

**Should-fix: expanded Backlinks rows stayed clamped.**
- **Fixed:** an expanded row gets `is-expanded`, and the three-line clamp and hidden overflow are lifted on the row and on its inner text (`sideViews.css`).
- **Browser test** with a source that has lines before and after the link line: the expanded row shows its context, and the second link is the element at its own point once the *pane* is scrolled to it. Clicking it opens the source there (column 671, link at 652).
  - It fails on 96d3037.
  - The test scrolls only the pane, as a user can. `scrollIntoView` had also scrolled the clamped box itself, which hid the bug in a first try.

**Should-fix: the embedded reveal was pointer-only.**
- **Fixed:** the chevron is a `<button type="button">` with `aria-label` and `aria-expanded`.
  - It is laid out but transparent and takes no pointer events until the row is hovered or the button has keyboard focus. With `display: none`, Tab skipped it.
  - The stopped click and the row's line navigation are unchanged.
- **Browser test with real keys, in Reading view:**
  - Tab reaches the button in 8 presses, and it shows while focused.
  - Enter expands the row (2 hits); Space collapses it.
  - The note doesn't open.
  - Fails on 96d3037.
- **Unit test:** the control is a button with `aria-expanded` that follows the toggle.

**Should-fix: native clipping was invisible.** It was cheap to indicate from the known caps, without an IPC change.
- An expanded embedded row whose text reached 240 characters, or whose hits reached 16, ends in a faint "… continues in the note". Clicking the row opens the note at that line.
- The inference and its false positive are in Known gaps.
- **Unit test:** a 240-character line shows the marker when expanded; a short line doesn't. Fails on 96d3037.

**Nit: the fake DOM doesn't bubble events.** Noted, not changed. `queryBlock.test.ts`'s fake `click()` calls only the element's own listeners, so its unchanged `open` count can't tell whether `stopPropagation` ran.
- The real-pointer check in `test-s1208-rt.mjs` covers this: "The chevron does not open the note" and "The keys do not open the note".
- Its `as never` is only the fake event's type.

**Tests after r3:**
- `tsc --noEmit` and the whole `npm test` chain, run once through the gate: 110 of 114 commands pass.
  - The four that fail (`test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`) are the environment failures that also fail on `128cd15`.
  - Screenshots the run rewrote were restored.
- **Integration:** a merge with main must keep `test-s1208-rt.mjs` and all of main's newer commands listed under Tests.
- Unit: 32 passed (mentions + queryBlock).
- `test-s1208-rt.mjs`: 41 checks pass.
