# S1208 TC notes: a real-app day on search, tabs, files and properties

Branch `rebuild/s1208-tc` from main 90adb415. Findings, ranked, with steps: `S1208_TC_FINDINGS.md`.

## How the day was run
- `ROUND=tc PORT=1492 bash scripts/rw-day/session.sh up`, then `… app`: private headless sway, real input through `in.sh`.
- The first part of the day ran on a scratch copy of SZ's debug build (Rust as in 78f0527b), while the gate was busy; File
  recovery and the last checks on this worktree's own debug build with SF's Rust (`/mnt/build/cargo/grove-s1208-tc`, dev URL
  :1492). The frontend was always this worktree's.
- `/tmp/grove-s1208-tc-vault`, with a pristine copy beside it for diffs.

## Changes
| Findings | Files | What |
|---|---|---|
| 1, 2, 5, 11 | `editor/properties.ts`, `noteEditors.ts` | `commitPropertyDraft` before a pane lets go of its note. A block notes where the focus goes when a field is left, and takes it back only when its own redraw removed that place |
| 5, 12 | `editor/frontmatter.ts` | `sameName`; `itemWriter` keeps a list's numbers, dates and booleans |
| 3, 4 | `links/internal.ts`, `editor/livePreview.ts`, `embeds.ts`, `linkAt.ts`, `mock/backend.ts` | `markdownDest`; the link pattern reads `<…>`, one level of parentheses and a title, as the Rust index does |
| 6 | `editor/findMarks.ts` (new), `editor.ts`, `blocks.ts`, `livePreview.ts`, `editor.css` | Focus in the note's find panel opens markup around the current match; drawn blocks are marked with the CSS Custom Highlight API, so `tables.ts` (SY) is untouched |
| 7, 9 | `workspace.ts`, `savedLayout.ts`, `tabs.ts`, `vault.ts` | Closed tabs, history and restored layouts follow or drop view files; `link` is saved |
| 8 | `fileRecovery/modal.ts` | Asks for the open note when the first page of notes does not have it |
| 10 | `editor.ts`, `appCommands.ts` | `openFind`; panel clicks leave the keyboard in the field, and the fields are read on every input |
| 13 | `tabs.css` | The icon row ends before the window buttons |
| 14 | `shell/searchQuery.ts`, `searchView.ts` | A file count when only names or paths matched; a notice for a pattern that is not one |

No new packages or crates, no Rust change. Not touched: `tables.ts`, `format.ts`, `vaultWrite.ts`, `handoffStore.ts`, `sidebar.ts`,
Canvas, Drawing and Graph code.

## Known limits
- A match in text a drawn block does not show (a property's name, a link's target in a cell) outlines its cell, row or block
  when it is the current one, and is otherwise only counted (review r1, below).
- Links with parentheses nested two deep are still missed by a rename.
- One `tsc` was run outside gheavy by mistake early in the round; its output was discarded.

## Tests
All through gheavy.
- **`scripts/test-s1208-tc.mjs`** (new, in `npm test`): real CDP keys and clicks on the mock vault. 39 of 39 pass. With 90adb415's
  sources 29 fail, at least one for each of findings 1-11, 13 and 14. Four checks named after a bug pass there too: the next note
  is not written to, Enter's two focus checks, and "Ctrl+H keeps the pattern" (seen failing in the real app, not in Chromium;
  its neighbour, the toggle taking the keyboard, does fail). "Undo close tab does not open a board that is gone" also passes there.
- **Unit tests:** 150 files, 2342 tests pass. New ones for findings 3, 4, 5, 7, 9, 12 and 14.
- **Changed expectations**, each because the behaviour changed on purpose:
  - `links/update.test.ts`: the hashes of the six moves of "Moved". Old and new output were compared line by line: the only
    differences are 36 links written `Moved/Other%20(x)/…`, which the old code left on the old folder. The other nine are unchanged.
  - `pdfGate.test.ts`, `livePreview.test.ts`: `![x](<c d.pdf>)` is a PDF embed now, so it is drawn and held.
  - `test-calendar.mjs`: it required Local graph to start under the window buttons. All eight icons fit at 300px; the
    scrolling checks run at 240px.
  - `saveBoundary.test.ts`: the stub's closed tab has the `back` and `forward` every saved tab has.
- **Full suite:** all 148 commands of `npm test` and `posttest`, each on its own. 142 passed.
  - `test-r27a`, `test-r27g`, `test-canvas-notes`, `test-math`: fail as on main (known since SK).
  - `test-bases-card-links`: failed once, passed on its rerun (known flaky).
  - `test-s1208-sb`: found a real slip in finding 10's fix (text put in the replace field without a key was not read once a click
    on "Replace all" stopped leaving the field). Fixed; it passes.
  - After that last fix: `tsc`, all unit tests, the TC script and seven neighbouring scripts were run again and pass. The rest of
    the suite was not.
- Rewritten screenshots restored.

## Net change
App source without tests: +363 −73 lines over 21 files; no Rust.

## Review r1 fixes

Review of a30e79e3: FAIL with 1 blocker, 4 should-fix, 3 nits. All done.

**1. Blocker: sound and video files.** TB's guard is taken over word for word (`canPlayMedia` and `NO_PLAYER` in `media.ts`, its two
uses in `embeds.ts` and `shell/pane.ts`, its unit test), so the branches merge without a conflict there; TB's third use, a board's
media card, is in TB's own new file. On this machine, which has no `gst-plugins-good`: a note with `![[voz.wav]]`, `![](<voz.wav>)`
and `![x](voz.wav)`, in Live Preview and Reading view, and the file's own tab, show the message; no core dump. This was the note
that crashed the page during the day.

**2. A list's items keep their own types.** `[1, "1", drop]` shows two alike. `withoutItem` and `withItem` (`frontmatter.ts`) remember
which item of the old list each item of the new one is, and `setValue` writes each from its own source. A list that comes
without that record (none does now), or whose note changed since, matches equal texts in order. The record is kept by array, so a
Bases cell gets it too, with `bases/cells.ts` (RY's) untouched.

**3. Back and Forward pass over a file that is gone.** `travel` drops such steps with their carets (`dropStep`, `tabs.ts`), before it
goes and again after a view's code has loaded. A board still on screen is left alone.

**4. Find marks a match by its place in the note, never by searching the drawn text again.** The painter (`render.ts`) already wrote
every run of text as an exact slice of its source; it now remembers where, and `textSpan` gives a run's place in the note through
the same path the PDF gate uses (`sourceSpan`). A property's value is found in its own lines, in order, as a whole value. A match
that no drawn text shows is not guessed at: when it is the current one its cell, property or block is outlined. With
`alpha(?= *[|])|^beta` the marked cell is the one Replace changes, in the browser test and in the real app.

**5. Cost.** Matches and text are paired in one pass over two ordered lists. A step to the next match moves one mark and makes none.
WebKit goes through every mark it holds for each piece of text it draws, so it is only given those on screen and a pane's height
around it, found by binary search and again on scroll.

The dense-table test then showed that none of this helped a step: the table itself was built again twice for each one, and its marks
with it. Main does the same (checked on 90adb415). Live Preview's text span ended exactly where the table starts, so CodeMirror took
the table as changed whenever its viewport moved. The span now stops before that line break (`livePreview.ts`, one line).

With the table left standing, CodeMirror's own scroll won over Find's and left the pane at the table's end, the current match out of
sight. `scrollToFind` now answers CodeMirror's `scrollHandler`, so there is one scroll and it goes to the match. Seen in the real app
first; the test now checks that the match is on screen after each step.

Real app (debug build, software rendering), a table of 10,000 cells that all match, CPU until idle:

| | typing `alpha` | one step |
|---|---|---|
| all marks given to the browser, table redrawn | 3840 ms | 616 ms |
| marks on screen only, table redrawn | 2460 ms | 506 ms |
| **now** | **240-270 ms** | **20-31 ms** |

**6. Nits.** `canUndoClose` asks `savedTarget`, which makes no tab and which `loadTab` uses too. The test tells the callout's mark from
the Properties block's, and clicks each of the eight sidebar icons. Every build, type-check and test of this fix ran through gheavy.

**Also found:** the find panel's options (match case, regular expression, whole word) looked off while on, once the pointer had left
them: a stronger rule reset their background. Fixed in `editor.css`.

**Checks** (all through gheavy, on the final code):

| Check | Result |
|---|---|
| `tsc --noEmit` | passes |
| `vitest run` | 2346 of 2346, in the last four runs; the one before them had 1 failure, below |
| `test-s1208-tc.mjs` | 56 of 56; 10 fail on a30e79e3 |
| `test-calendar.mjs` | passes |
| `audit:offline` | passes |
| all of `npm test`, one by one | 143 of 148 |

- The new unit tests for lists, Back and Forward, the text span and the media guard each fail on a30e79e3.
- Of the 5 in `npm test`, r27a, r27g, canvas-notes and math fail as on main. `test-bases-card-links` is unsteady on main too: 2 of 6
  runs fail there and 2 of 6 here, at the same place (it reads the board right after a tab switch, before it is drawn).
- The one vitest failure was `config.test.ts`, "Enter with several carets" (S1208 SE's, code not touched here), once in five runs of
  the final code. Its cause was not found; it may be CodeMirror's time limit for parsing, as the test has a 2,000-line note.
- Not run: `cargo test` (no Rust changed in this fix), and the real app after the last edit of the test script (no app code changed since).

## Review r2 fixes

Review of 0a967224: 2 should-fix, 3 nits. All five are done.

**1. A property pill is marked at its own value.** r1 looked for each pill's text in the property's lines, so with
`["alpha", alpha]` the match in the second value was marked on the first pill. `shownTexts` (`frontmatter.ts`) now gives each
drawn value the place of its own scalar in the note, and pill i takes value i's place. A value written otherwise than it is shown (an
escape in quotes) has no place, so nothing in it is marked; when it holds the current match its row is outlined. The same goes for text
values, links with an alias, `tags: a, b`, and values shown as YAML. The browser test reads which pill is marked and which one
Replace changes, for the flow and the block form.

**2. A retry stays in its pane.** `travel` takes the pane as an argument and hands it on when it starts over. The tab is the same one
too: the check just before the retry stops if the pane shows another tab. Tested in both directions, with history in both panes and the
focus moved while the view's code loads.

**3. Nits.**
- Forward past a board that went while it was on the forward stack: the next note and its caret, in a unit test and the browser test.
  This is new coverage; the code was right.
- Two edits of a list are tested as two writes with the note read again between them, and the surviving values are compared, not
  counted. The record of which item came from where is not carried over several edits: the Properties block and Bases cells both read
  the note again after each write.
- "This regular expression is not valid." is decided by the rules of the Rust matcher, not by JavaScript's, so `/(?i)alpha/` no longer
  shows it above its results. It covers a class or group left open, a `)` too many, and a repeat of nothing. Other mistakes, such as
  `/[z-a]/`, find nothing and say nothing. The TypeScript and Rust tests hold the same list of patterns.

**Checks** (all through gheavy, on the final code):

| Check | Result |
|---|---|
| `tsc --noEmit` | passes |
| `vitest run` | 2350 of 2350 in the last three runs; the one before them had 1 failure, below |
| `test-s1208-tc.mjs` | 62 of 62; 3 fail on 0a967224 |
| `test-calendar.mjs` | passes |
| `audit:offline` | passes |
| `cargo test --offline` | 435 pass, 8 ignored (one test added, no Rust behaviour changed) |
| all of `npm test`, one by one | 144 of 148 |

- The new unit tests for the two panes and for the regex notice fail on 0a967224.
- The one vitest failure was the speed limit "parses a 5,000-element drawing in under 25 ms": 25.8 ms, in code not touched here.
- The 4 in `npm test` are r27a, r27g, canvas-notes and math, which fail on main too.
- Not run: the real app. These fixes were checked in the browser tests only.

## Main b0678776 merged in

Review r3 of fd9ebfbe passed with two nits, both done here.

- **Merge:** the one conflict was the test list in `package.json`, now main's list plus `test-s1208-tc.mjs`. `embeds.ts`,
  `livePreview.ts`, `livePreview.test.ts`, `render.ts` and `vault.ts` merged on their own; both sides' changes were read and are apart.
  SY's tables keep the cell places (`data-offset`, `data-end`) that Find's outline reads.
- **Nit 1:** `shownTexts` looks once, not once per tag, at whether tags are written as one plain value.
- **Nit 2:** a step of Back or Forward whose pane lost the focus on the way puts the step's own caret back there; only the focus call is
  left out. A unit test (delayed, two panes, both directions) and a browser check with real editors; both fail with the change undone.

**Checks** (all through gheavy, on the final code):

| Check | Result |
|---|---|
| `tsc --noEmit` | passes |
| `vitest run` | 2355 of 2355 in 5 of 7 runs; 1 failure in each of the other two, below |
| `test-s1208-tc.mjs` | 63 of 63 |
| `test-calendar.mjs`, `audit:offline` | pass |
| `test-s1208-sy.mjs`, `-sz`, `-sw` | pass |
| all of `npm test`, one by one | 146 of 150; r27a, r27g, canvas-notes and math fail, as before the merge |

- **`config.test.ts`, "Enter with several carets"** (seen in r1 too): the cause is now known. Enter gives itself 5 ms (`COPY_MS`,
  `config.ts`) and reads the note as it is after that. On main, the same test with a clock that runs past the 5 ms fails with the same
  text. So it fails when the machine is slow. SE's code, left alone; see the findings.
- **`unlinked.test.ts`, "is quick on a long note"**: a time limit, in code this branch does not touch.
- Not run: `cargo test` (the merge and the nits change no Rust), and the real app.

## Main 9b959057 merged in

- **Conflicts:** `package.json` keeps main's test list (with `test-s1208-tb.mjs`) plus `test-s1208-tc.mjs`. In `embeds.ts` it was the
  import lines: this branch's `markdownDest`, which the file now uses, and TB's line for the media guard.
- **The media guard** is the same text in both rounds, and is there once in `media.ts`, `embeds.ts` and `pane.ts`. TB's Canvas media
  card uses it too.
- **Checks** (all through gheavy): `tsc`, `vitest run` (2376 of 2376, twice), `test-s1208-tc.mjs` (63 of 63), `test-calendar.mjs` and
  `audit:offline` pass. All of `npm test`, one by one: 147 of 151, with TB's, SY's and SZ's scripts passing; r27a, r27g,
  canvas-notes and math fail, as before the merge.
- Not run: `cargo test` (the merge changes no Rust), and the real app.
