# S1208 SE: Enter on an empty quote or callout line

Branch `rebuild/s1208-se` from local main c8158f5. Finding 3 in SB's fourth real-app day
(`/mnt/build/grove-s1208-sb/rebuild/S1208_SB_FINDINGS.md`).

## The bug

Type `> [!note] Call`, Enter, `Bring the plan.`, Enter. The caret is on an empty `> ` line. Enter
there did not leave the callout. It wrote `>` and started another `> ` line. A third Enter was needed,
and text typed after the second Enter was inside the callout:

```
> [!note] Call
> Bring the plan.
>
> Next
```

The cause is CodeMirror's `insertNewlineContinueMarkup` (bound in `src/editor/config.ts`,
`continueList`). It leaves a quote only on the second empty quote line in a row. When it does, it
clears both lines, so the end result is the quote, a blank line, and the caret below it. It just takes
one Enter too many.

## What Obsidian does (public sources only)

No Obsidian window was opened and no Obsidian code was read. What the public pages say:

- Obsidian 0.13.3 changelog (19 Nov 2021): "Pressing `Enter` when in an empty nested block quote will
  now only exit one level of block quote."
  <https://obsidian.md/changelog/2021-11-19-desktop-v0.13.3/>
- Obsidian 0.13.28 changelog (1 Mar 2022): "`Enter` on empty line now exits blockquotes again".
  `Shift+Enter` was changed at the same time to stay in the list or quote.
  <https://obsidian.md/changelog/2022-03-01-desktop-v0.13.28/>
- Obsidian 0.14.0 changelog (14 Mar 2022, the release that added callouts): "Improved `Enter` handling
  in blockquotes and lists." No details.
  <https://obsidian.md/changelog/2022-03-14-desktop-v0.14.0/>
- Forum feature request (Oct 2022): "if I hit `Enter` on a blank line, the `>` of the
  blockquote/callout just gets removed from that line, thus splitting the blockquote/callout into
  two." So one Enter on an empty quote line, mid-quote too, removes the `>`.
  <https://forum.obsidian.md/t/command-to-insert-newline-without-changing-blockquote-level/45390>
- Forum, Mar and May 2022: text on the line right after a quote is still drawn in the quote ("Text on
  the lines following a quote is treated as a quote until two line returns are entered"; "I must add an
  additional blank line after it to make it end"). The staff answer was that a blank line ends the
  quote. <https://forum.obsidian.md/t/quote-extends-past-quote-markup/33629>,
  <https://forum.obsidian.md/t/hide-blank-line-after-quote-when-in-live-preview-mode/37214>
- The Help pages on callouts and basic formatting say nothing about Enter in a quote.

So these points are settled: one Enter on an empty quote or callout line leaves it, and in a nested
quote it leaves one level. These are not settled: whether the caret stays on the emptied line, and
whether Obsidian ≥ 0.14 adds the blank line. The pages found are from 2021 and 2022, with nothing
newer.

## Behavior chosen, and why

If the caret stayed on the emptied line, the next typed line would directly follow `> Bring the
plan.`. In CommonMark, and in Grove's parser, that line is a lazy continuation of the quote's
paragraph. Grove would draw it inside the callout. The 2022 forum threads describe exactly that as a
complaint. So:

- **Empty quote line, quote text on the line above:** the `> ` is removed, that line stays blank as the
  separator, and the caret goes to a new line below it. The callout ends with one Enter, there is no
  stray `>`, and the next line is its own paragraph. This is the same text CodeMirror leaves after its
  extra Enter, in one press.
- **Nested (`> > `):** steps out one level. The emptied line keeps the outer quote as a bare `>`
  separator, and the caret goes to a new `> ` line. Without the separator, the next line would continue
  the inner quote's paragraph. A further Enter on the empty `> ` line leaves the outer quote the same way.
- **Empty quote line between quote lines:** splits the quote there, as the forum request describes,
  with the caret on its own line between the two quotes.
- **Nothing in the quote above** (`> ` typed and nothing else): the marks go and the caret stays, as
  for an empty list item, because there is no paragraph to continue.
- **Two empty quote lines in a row** (written with Shift+Enter or found in a file): the line above
  becomes the separator and the current one is cleared, so no `>` is left over. Since review r1 this is
  Grove's own rule, wherever the marks sit; before, it was left to CodeMirror (see "Review r1 fixes").
- **Unchanged:** Enter on an empty list item still ends the list without a blank line, also inside a
  quote, where it leaves `> `. A further Enter there leaves the quote. A `> ` inside a fenced or
  indented code block, or in an HTML block, is text: Enter is a plain newline. More than one cursor, a
  selection, or the caret before the `>` falls through to CodeMirror, as before. With Settings →
  Editor → Smart lists off, the quote is not continued at all, as before.

## Change

`src/editor/config.ts` (+120/−3 after review r4, plus `src/editor/editor.ts` +8/−4): `leaveQuote`, run by the Enter binding in
`continueList` ahead of `continueMarkup`. It matches a line of only `>` marks with spaces and tabs,
and checks in the parse tree that every `>` is a `QuoteMark` (not code, HTML or text). Then it makes
one change: the line becomes `outer` (no paragraph above), or `outer` trimmed, a line break, and
`outer`. `outer` is the marks before the last `>`. After an empty quote line of the same depth, that
line is trimmed to its outer marks as well. CodeMirror's command now runs through
`continueMarkupKeepingText` (see "Review r1 fixes"). The parse is
already forced that far by `continueList` for lines starting with `>` or whitespace. No other file
changed. SB, SC, RY, RZ and SD files were not touched.

## Before / after

Headless Chromium against the mock vault, keys typed as native key events (`scripts/test-s1208-se.mjs`):

| Steps | c8158f5 | now |
|---|---|---|
| `> [!note] Call` ⏎ `Bring the plan.` ⏎ ⏎ `Next` | `> [!note] Call\n> Bring the plan.\n>\n> Next` (Next inside the callout) | `> [!note] Call\n> Bring the plan.\n\nNext` (Next below the callout box) |
| `> A quote` ⏎ ⏎ `After` | `> A quote\n>\n> After` | `> A quote\n\nAfter` |
| `> Outer` ⏎ `> Inner` ⏎ ⏎ | `> Outer\n> > Inner\n> >\n> > \|` | `> Outer\n> > Inner\n>\n> \|` |
| `> one\n> \n> two`, ⏎ on line 2 | `> one\n>\n> \|\n> two` | `> one\n\n\|\n> two` |
| `> - a` ⏎ ⏎ ⏎ | `> - a\n>\n> \|` | `> - a\n\n\|` |
| `- a` ⏎ ⏎ | `- a\n\|` | `- a\n\|` (unchanged) |

The real app (debug Tauri build, its Rust identical to c8158f5, frontend from this worktree's Vite),
in a private headless sway (`WLR_BACKENDS=headless`, its own socket under `/tmp/grove-s1208-se-run.*`).
Clicks and keys came through a virtual pointer and keyboard on that socket, on a test vault
`/tmp/grove-s1208-se-vault`. A click on "SE Day" in the file tree, a click in the note, then the
finding's steps typed key by key:

- **c8158f5** (its `config.ts` put back in the working tree for the run): the file read
  `> [!note] Call\n> Bring the plan.\n>\n> Next`. The screenshot shows Next inside the callout, after a
  bare `>` line.
- **Now:** the file read `> [!note] Call\n> Bring the plan.\n\nNext`. The screenshot shows the drawn
  callout box ("Call" / "Bring the plan.") and Next below it as plain text with the caret.
  Then, in the same note: `> Outer` ⏎ `> Inner` ⏎ ⏎ `Back` ⏎ ⏎ wrote
  `> Outer\n> > Inner\n>\n> Back\n\n`. One Ctrl+Z put the empty `> ` line back with the caret on it.

Screenshots: `/tmp/grove-s1208-se-shots/` (before-1, after-1, after-2). They are not committed.

## Tests

- `scripts/test-s1208-se.mjs` (new, in `npm test` after test-s1208-sa): 19 checks. It types the
  finding's callout steps, a plain quote, a nested quote out two levels, a split mid-quote, lists
  (plain and in a quote) and `> ` in a code block. It checks the editor text with the caret, the file
  read back from the backend, the parse tree for the line typed next (a paragraph in no quote, or in
  the outer quote only), and that the drawn callout box does not hold the next line.
  **On c8158f5, 13 of the 19 checks fail** (`CHECK_SOFT=1`). The 6 that pass are the callout's own
  continuation, the nested quote's continuation, and the list and code-block checks that must not
  change. All 19 pass now.
- `src/editor/config.test.ts`: "Enter on an empty quote line leaves the quote, or one level of it, at
  once". It covers the Enter keymap as installed, with the edges that are quicker here: a quote in a
  list item, a quote with nothing above, two empty quote lines in a row, the caret before the `>`,
  fenced code, a non-empty quote line, and an empty list item.
- Full list: see "Full test run" below.

## Net line change

+852/−15 in `rebuild/app` against c8158f5: code +207/−9, tests +644/−5, `package.json` ±1. Review r1
added +96/−18 of it, review r2 +71/−10, review r3 +96/−21, review r4 +164/−43, review r5 +210/−69,
review r6 +185/−69 and review r7 +87/−18.

## Known gaps

- Whether current Obsidian leaves the blank line, or keeps the caret on the emptied line, is not
  settled by public pages (see above). Grove leaves the blank line because otherwise the next line would
  be drawn in the quote.
- Shift+Enter in a quote is unchanged and was not checked here. It has no binding of Grove's in a
  note, so it is CodeMirror's standard newline. Obsidian's continues the quote (0.13.28). That is not
  part of this finding; left for another round.
- Seen in the real app, not changed: in Live Preview a nested quote (`> > Inner`) is drawn with one
  border like its outer quote. That is livePreview.ts and out of scope here.

## Full test run

Every command of `npm test` and `posttest`, plus `tsc --noEmit`, was run one at a time through gheavy
(128 commands). 123 exited 0, including tsc, vitest (141 files, 2205 tests) and test-s1208-se.
The five that did not:

- `test-r27a` ("status bar is a right-hand cluster") and `test-r27g` ("pills are 13px normal
  text…"): fail the same way on b02b993 and since (SB and SD notes).
- `test-canvas-notes` (`Failed to resolve module specifier "@codemirror/state"`) and `test-math`
  ("KaTeX fonts are loaded from the app itself"): this worktree's `node_modules` is a symlink to OB's.
  They failed the same way in SD's worktree on c8158f5's parent.
- `test-bases-card-links`: threw in its own scroll helper under load. Rerun alone it passed all 112
  checks.

Tracked screenshots the run rewrote were restored (`git checkout -- rebuild/round*-shots`).

## Review r1 fixes

Codex review SE r1 of 1351f95 (FAIL). Fixed in 6bbdde3, on `rebuild/s1208-se` only; main (e9cb453) not
integrated.

**Blocker: Enter could delete a nonbreaking space.** The empty-line pattern used JavaScript `\s`,
which takes U+00A0. Markdown treats U+00A0 as text. On `> a` then `> ` + U+00A0, Enter cleared the line
and the character was lost. With a `>` after the U+00A0, that `>` was taken as a nested mark.

- An empty quote line now allows only spaces and tabs besides the marks (`QUOTE_ONLY`). Every `>` on it
  must be a `QuoteMark` in the parse tree (`emptyQuote`), so a `>` that is text, code or HTML never
  counts. The same check is used for the line above.
- The character was also lost without the new rule. CodeMirror's own `insertNewlineContinueMarkup`
  reads blank with `\s` as well: it trims a U+00A0 before the caret, and takes a line of marks plus
  U+00A0 for empty. c8158f5 also gave `> a\n>\n> ` there. So `continueMarkupKeepingText` asks
  CodeMirror about a copy of the caret's line and the one above, with each such character replaced by
  a letter of the same length. CodeMirror's edit then applies to the real text unchanged. Lines
  without such a character go straight to CodeMirror, as before.
- Now: `> a` ⏎, U+00A0, ⏎ gives `> a\n>  \n> ` (kept, the quote continues). U+00A0 then `>`, ⏎
  keeps both. `- ` + U+00A0, ⏎ continues the list.

**Should-fix: two indented empty quote lines.** On `> text\n >\n > `, the two prefixes matched, so the
rule left it to CodeMirror. CodeMirror compares the mark's column (1) with the quote's (0) and went on
quoting. Two empty quote lines in a row of the same depth are now Grove's own: the line above is trimmed
to its outer marks and the current one is cleared, wherever the marks sit. `> text\n >\n > ` ⏎ gives
`> text\n\n ` (the caret keeps the one-space indent, which Markdown ignores). `> > a\n> >\n> > ` ⏎
gives `> > a\n>\n> `, the same as one Enter after text. When the empty line above is deeper, the
paragraph is already closed: the current line is cleared and nothing else changes.

**Nit: test coverage.** `scripts/test-s1208-se.mjs` now checks the file straight after the Enter that
leaves the callout (`> [!note] Call\n> Bring the plan.\n\n`). One Ctrl+Z then brings back
`> [!note] Call\n> Bring the plan.\n> |`. The exit is its own undo step, because the change is
dispatched as `input`, which CodeMirror's history does not merge into the typing before it. Enter
leaves again. New cases: a U+00A0 typed with key events on a quote line (kept by Enter, saved to the
file), U+00A0 then `>`, and the indented empty pair, with the next line checked outside the quote in
the parse tree. Unit cases in `config.test.ts`: U+00A0 (alone, before the caret, after `>` and on an
empty-looking list item), indented, nested and mixed-depth empty pairs, and a `>` in indented code
inside a quote.

**Results:**
- `test-s1208-se.mjs`: 28 checks, all pass. On 1351f95, 5 fail (the three U+00A0 checks, and the
  indented pair with the line after it). On c8158f5, 20 fail.
- tsc and `config.test.ts` pass.
- Real app (private headless sway, same harness and binary as before):
  - The finding's callout steps saved `> [!note] Call\n> Bring the plan.\n\n` right after the Enter.
  - Ctrl+Z restored `> ` on disk.
  - U+00A0 typed with `wtype` on the private socket after `> a` ⏎, then ⏎: the file has
    `> \302\240` and a new `> ` line.
  - "SE Indented" (`> text\n >\n > `), Ctrl+End, ⏎, `Out`: the file is `> text\n\n Out`, drawn as a
    quote and a separate paragraph (screenshot r1-2 in `/tmp/grove-s1208-se-shots/`).
- Full list again: 123 of 128 commands exit 0, including tsc, vitest (141 files, 2205 tests) and
  test-s1208-se. The other five are the same as before: r27a, r27g, canvas-notes and math as listed
  above, and test-bases-card-links. That one failed in the full run on "List embedded: a notice when
  the found note cannot be loaded" and passed all 112 checks rerun alone.

**Integration note (not done now):** `package.json` conflicts with main e9cb453, whose test line has
test-bases-picker-keys and test-s1208-sd. Keep every test command from both sides, with test-s1208-se.

## Review r2 fixes

Codex review SE r2 of 0b493a2 (FAIL). Fixed in 27889a4 and 4927bc2, on `rebuild/s1208-se` only; main
(e9cb453) not integrated.

**Blocker: a nonbreaking space lost at a caret that is not the main one.** The copy CodeMirror reads
covered only the main caret's line and the one above. With carets after the U+00A0 in `> a\n>  `
and after `b` in `\n> b` (the main caret), CodeMirror trimmed the U+00A0 on the real text.
`continueMarkupKeepingText` now checks every caret's line and the line above it. If any holds such a
character, the copy covers the span from the first to the last of those lines. Now
`> a\n>  \n\n> b` with both carets gives `> a\n>  \n> \n\n> b\n> `.

**Should-fix 2: the placeholder made Markdown.** `x` turned `- [U+00A0] text` into a task in the copy,
so CodeMirror wrote `- [ ] `. The placeholder is now `a`: no list, quote or task mark, and no task box,
is made of it. CodeMirror builds what it inserts only from spaces, digits and marks it matched, so the
placeholder never reaches the note. *(Corrected in review r3: the claim first written here, that the
copy's quotes and lists are always the note's own, was too broad. Lezer's HTML-block rules match tag
names and use JavaScript's `\s`, so a letter in place of U+00A0 on a line with other text can make a
different block. See "Review r3 fixes".)*
`- [U+00A0] text` ⏎ now gives a plain `- `.

**Should-fix 3: the default Enter after CodeMirror's command declines.** This is out of scope here and
pre-existing. CodeMirror's `insertNewlineAndIndent` (`@codemirror/commands`) is the default Enter when
the markup command declines: in fenced code, in a plain paragraph, or everywhere with Smart lists
off. It takes `\s` after the caret, and before it when only whitespace is there, so it can drop a
U+00A0 there too, as it did before SE. SE's guarantee is for Enter through the Smart lists binding
in quotes and lists. Covering the default Enter would mean a binding ahead of every other Enter handler
(tables, suggestions, math), which is beyond a quote fix.

**Should-fix 4: keep Enter cheap.**
- Without an odd space on a caret's line or the line above it, Enter goes straight to CodeMirror.
  The check is one regex over two lines per caret.
- With one, the copy is a single change over those lines, not one per character. So the word count
  (`counts.ts`) updates incrementally from the lines around it, as for a typed letter, instead of
  recounting the note.
- Measured on a 5000-line note (2500 paragraphs), parsed, 30 runs each, Enter run through the
  installed keymap (median / max):

  | Enter on | c8158f5 | 0b493a2 (r1) | now |
  |---|---|---|---|
  | a plain line | 0.043 / 0.78 ms | 0.042 / 0.86 ms | 0.033–0.043 / 0.87 ms |
  | a quote line | 0.95 / 3.4 ms | 0.84 / 3.5 ms | 0.83–1.06 / 3.7 ms |
  | a quote line with U+00A0, U+00A0 on the line above | 0.82 / 1.0 ms (the character lost) | 2.37 / 5.1 ms | 1.53 / 3.1 ms |
  | the same, four U+00A0 | 0.94 / 1.3 ms (lost) | 2.27 / 4.8 ms | 1.46 / 3.0 ms |

  The measuring test was temporary and is not committed. test-friction's Enter budgets pass in the full
  run: Enter on a list item painted in 17 ms, and on a plain line in a long note just opened, in 25 ms.
  Ordinary typing does not go through this path.

**Nit:** `config.test.ts` runs the same checks for U+2007, U+202F, U+3000 and U+FEFF: an empty-looking
quote line, the character before the caret, and an empty-looking list item.

**Tests:**
- `config.test.ts`: the `- [U+00A0] text` bullet, the other spaces, and a new test "Enter with
  several carets keeps a nonbreaking space at every one of them". It has three two-caret notes: the
  U+00A0 at the other caret only, U+00A0 at both, and a quote and a list item.
- `scripts/test-s1208-se.mjs`, now 33 checks:
  - The bullet is typed with key events, including the U+00A0.
  - Two carets: a click after the U+00A0, then a real Ctrl+click on `> b`, which becomes the main
    caret (checked). After Enter the editor and the saved file are both `> a\n>  \n> \n\n> b\n> `.
- Results: all 33 pass. On 0b493a2, 3 fail (the bullet and both two-caret checks). On c8158f5, 22
  fail. tsc and vitest pass (141 files, 2206 tests).
- Real app (private headless sway; U+00A0 typed with `wtype` on its socket). For Ctrl+click I added a
  `ctrlclick` command to my copy of the virtual input helper.
  - `- [`, U+00A0, End, ` text`, ⏎, `next` saved `- [\302\240] text\n- next`.
  - In "SE Carets" (`> a\n> \302\240\n\n> b`): a click at the end of line 2, Ctrl+click at the end of
    line 4 (screenshot r2-3: two carets), ⏎. Saved `> a\n> \302\240\n> \n\n> b\n> `.
- Full list: 124 of 128 commands exit 0, including test-s1208-se, test-friction, tsc and vitest. The
  other four are the pre-existing r27a, r27g, canvas-notes and math failures listed above.
  test-bases-card-links passed this time.

**Integration note (not done now):** `package.json` still conflicts with main e9cb453. Keep every test
command from both sides (test-bases-picker-keys, test-s1208-sd and test-s1208-se).

## Review r3 fixes

Codex review SE r3 of 5a8837a (FAIL). Fixed in e2c3551, on `rebuild/s1208-se` only. Main (e9cb453)
is not integrated.

**Blocker: the stand-in letter could make an HTML block.** In r2 the copy CodeMirror reads had every
U+00A0 on the caret lines replaced with `a`. Lezer's HTML-block rules match tag names and treat any
JavaScript `\s` as a separator. So in `< ddress> literal` followed by `> y z`, the copy's
first line read `<address> literal` and opened an HTML block that swallowed the quote below.
CodeMirror then declined, and the default Enter deleted the U+00A0 after the caret. No letter or
other stand-in is safe on a line with text, because any character changes what a tag name or a
paragraph can be.

`continueMarkupKeepingText` now rewrites only lines made of whitespace, `>`, list bullets and ordered
markers (`MARKS_ONLY`). On those lines the structure is provably the same either way: there is no
`<` and no other text, so with `a` the line is one paragraph character. Without it, the line is only
marks, which is what CodeMirror would otherwise misread as blank. Lines with other text are given to
CodeMirror as they are. *(Corrected in review r4: "provably the same" held for
Lezer's own blocks only. Grove's math-block lookahead and frontmatter check read blank with `trim()`,
so a line of only U+00A0 that becomes `a` can change them. See "Review r4 fixes".)*

CodeMirror can still trim a run of whitespace that holds an odd space before a caret on such a line
(`> a ` ⏎). That trim is now caught in its result: for each removed range that is all
whitespace and holds an odd space, the removal is cut back to stop at the last odd space, so the
character stays. The change and the carets are rebuilt on the real note.

- `< ddress> literal` ⏎ `> y z`, with the caret after `y` and then ⏎, now gives
  `< ddress> literal\n> y\n> | z`. On 5a8837a it gave `< ddress> literal\n> y\n|z`.
- Every earlier case is unchanged: `- [ ] text` continues as a plain bullet, an empty quote or
  callout line is left at once with a blank separator, nested quotes step out one level, and empty
  list items behave as before.

**Should-fix 2: carets far apart.** The r2 copy spanned everything from the first caret's lines to the
last. That made the word count recount the whole note, and a frontmatter change in the span did the
same. Now each line is rewritten on its own, and adjacent lines are joined into one range. Lines with
text are not rewritten at all, so the copy touches only marks-only lines next to a caret. This was
measured on a 5000-line note (2500 paragraphs), parsed and counted first, with 30 runs each and
Enter run through the installed keymap (median / max, one gated run):

| Enter on | c8158f5 | 5a8837a (r2) | now |
|---|---|---|---|
| a plain line | 0.057 / 0.74 ms | 0.065 / 0.87 ms | 0.065 / 0.89–0.94 ms |
| a quote line | 0.91 / 3.4 ms | 0.90 / 4.0 ms | 0.91 / 3.3–3.4 ms |
| `> quoted line `, U+00A0 also above | 0.86 / 2.0 ms (lost) | 1.54 / 3.1 ms | 0.88–0.98 / 2.0 ms |
| `>  ` (marks only) | 0.84 / 0.95 ms (lost) | 1.49 / 2.7 ms | 1.51–1.56 / 3.5 ms |
| two carets 4890 lines apart, `> a ` and `> b ` | 1.80 / 3.8 ms (lost) | 19.5 / 23.0 ms | 1.74–1.80 / 3.8 ms |
| the same, `>  ` and `-  ` | 1.86 / 5.6 ms (lost) | 19.9 / 23.1 ms | 3.40–3.48 / 6.0 ms |

The bound is as follows. With carets on text lines, the cost is CodeMirror's own. When two or more
carets each sit next to a marks-only line holding an odd space, the copy has more than one range, and
the word count recounts once (about 1.6 ms on 5000 lines). The measuring test was temporary and is not
committed.

**Nit:**
- `config.test.ts` now has a case with the main caret earlier in the note:
  `> a\n\n> b\n>  ` with carets on lines 1 and 4 and the main one first. The result keeps
  main = 0.
- It also has a same-line pair, `> a b c`, split after each U+00A0, which gives
  `> a \n> b \n> c` with main = 0.
- It has the far-apart pair across 2000 lines.
- Every multi-caret case asserts the main caret's index after Enter.
- The browser test's two-caret check asserts that main is still the Ctrl+clicked caret after Enter.

**Correction.** The r2 note that the copy keeps the note's own quotes and lists is now marked as too
broad, in place.

**Tests:**
- `config.test.ts`: the new test "A letter in place of U+00A0 would make an HTML block: lines with
  other text are read as they are" covers the `<address` case. It also checks that
  `<address x\n> y ` declines, as it does without SE. There are 9 tests, all passing.
- `scripts/test-s1208-se.mjs` has 37 checks. "SE Html" is typed with key events: `<`, U+00A0,
  `ddress> literal`, ⏎, `> y`, U+00A0, `z`, ← ←, ⏎. The test then checks the editor and the saved
  file.
- All 37 pass. On 5a8837a, 2 fail (the two Html checks). On c8158f5, 23 fail. tsc passes.
- Real app, in a private headless sway with U+00A0 typed by `wtype` on its socket: the keystrokes
  above, then `w`, saved `<\302\240ddress> literal\n> y\n> w\302\240z`.
- Full list, one gated run: 122 of 128 commands exit 0, including tsc, test-friction (its Enter
  budgets) and test-s1208-se. Two of the other six passed when rerun alone through the gate:
  - vitest exited 127 in my runner because the bare `vitest` was not on its PATH. Rerun with
    `node_modules/.bin` on PATH: 141 files, 2207 tests passed.
  - test-canvas-cards failed under load and passed alone.
  The remaining four are the pre-existing r27a, r27g, canvas-notes and math failures listed above.
  Screenshots the run rewrote were restored.

**Integration note (not done now):** `package.json` still conflicts with main e9cb453. When
integrating, keep every test command from both sides: test-bases-picker-keys, test-s1208-sd and
test-s1208-se.

## Review r4 fixes

Codex review SE r4 of 1be5f34 (FAIL). Fixed in 3ce6594, on `rebuild/s1208-se` only. Main (e9cb453)
is not integrated.

**Blocker 1: a line of marks rewritten for CodeMirror could still change Grove's own parsers.** Take
`$$`, a line of only U+00A0, `> y` U+00A0 `z` and `> $$`. Grove's math lookahead reads the U+00A0
line as blank (`trim()`), so `$$` never reaches its closer and line 3 is a quote. In the copy, that
line was `a`, the lookahead ran on to `> $$`, and a math block swallowed the quote. CodeMirror then
declined, and the default Enter deleted the U+00A0. The frontmatter check (`trim()` on `---`) can be
changed the same way, for example by `---` U+00A0.

No stand-in character can be blank to `\s` for Grove's parsers and not blank for CodeMirror, because
both read `\s`. So `continueMarkupKeepingText` now checks the copy instead of trusting it. `readAs`
builds the copy and compares its syntax tree with the note's at every caret (the node chain above
the caret: names and starts) and at both ends of every rewritten line. Only if they all match is
the copy used. It tries, in order:
1. the marks-only lines at each caret and the line above it, as before;
2. the carets' own lines only (in the math case with `- ` U+00A0 on line 3, the U+00A0 line above
   is what changed the tree);
3. the note as it is.

Step 3 is reached only if a caret's own marks-only line changes the tree. CodeMirror then reads the
real note. A whitespace trim it makes is still repaired (below), but if it reads such a line as an
empty item and removes it, the line goes as it did before SE. I could not build a note that reaches
this step, so no test covers it.

**Blocker 2: the default Enter after CodeMirror declines.** `keepOddSpaces` now runs on every Enter
edit through `keepingOddSpaces(command)`, which wraps:
- CodeMirror's markup command (Smart lists);
- CodeMirror's `insertNewlineAndIndent`, the default Enter (and Shift+Enter) in the note keymap
  (`editor.ts`).

The command runs as before. Then, for each caret's own change (`iterChanges` with `individual`), if
the change deleted a run of blanks around the caret that holds an odd space, the odd spaces are put
back:
- those before the caret, with any blanks between them, stay at the end of its line;
- those after it start the new line.

The extra insertions are composed onto the command's change, and the carets are mapped through them,
so it is one transaction and one undo step. Enter that deletes no odd space dispatches the command's
own transaction unchanged. Results:
- In a code block, `y|` U+00A0 `z` gives `y`, `|` U+00A0 `z`.
- On a line of only U+00A0, the U+00A0 stays. CodeMirror still copies the line's indent, one column,
  as a space on the new line, as before.
- With `> y|` U+00A0 `z` plus a caret in plain text, CodeMirror's command declines for both carets.
  The default Enter now keeps the U+00A0.
- Ordinary blanks after the caret still go (`y|  z` gives `y`, `|z`).

**Should-fix 3: adjacent changes were merged.** The r3 repair used `iterChanges` without
`individual`. For two carets around one U+00A0 (`> a|` U+00A0 `|b`), it saw the first caret's
insertion and the second's trim as one change and moved both past the U+00A0. Each change is now
matched to its caret: CodeMirror leaves each caret at the end of what it inserted. `> a|` U+00A0 `|b`
gives `> a`, `> |` U+00A0, `> |b`. Both heads and the main index are checked, with the main caret
second and first.

**Nit:** the far-apart two-caret case now asserts both heads and the main index.

**Correction.** The r3 note's "provably the same" (Lezer's blocks only) is marked in place.

**Enter stays instant.** This was measured as in r3: a 5000-line note, 30 runs, median / max. It now
runs the note keymap too, so a plain line goes through the default Enter. That is why these figures
differ from r3's.

| Enter on | e2c3551 (r3) | now (two runs) |
|---|---|---|
| a plain line | 0.87 / 4.8 ms | 0.80–1.04 / 5.1 ms |
| a quote line | 0.85 / 2.5 ms | 0.82–0.97 / 2.8 ms |
| a quote line with U+00A0 in text, U+00A0 above | 0.85 / 2.2 ms | 0.80–0.98 / 2.3 ms |
| `> ` U+00A0 (marks only) | 1.58 / 2.9 ms | 1.45–1.50 / 6.6 ms |
| two carets 4890 lines apart, U+00A0 in text | 1.66 / 5.5 ms | 1.81–1.93 / 4.9 ms |
| the same, lines of marks | 4.18 / 4.6 ms | 3.18–3.20 / 4.4 ms |
| `$$`, U+00A0 line, `- ` U+00A0 (copy retried) | 1.87 / 4.6 ms (U+00A0 lost) | 2.54–2.57 / 5.7 ms |
| code block `y|` U+00A0 `z` (default Enter) | 0.97 / 2.3 ms (lost) | 0.79 / 1.9 ms |

The tree check is a few `resolveInner` calls. The retry costs a second copy only when the first one
changes the tree. The measuring test was temporary and is not committed.

**Tests:**
- `config.test.ts` has a new test "Enter keeps a nonbreaking space when Grove's parsers or
  CodeMirror's default Enter would lose it". It runs the note's whole Enter chain: Smart lists, then
  the note keymap. It covers:
  - the math case, with a quote and with a list item;
  - `---` U+00A0 frontmatter;
  - the code block, after the caret, on a U+00A0-only line, and mixed with spaces;
  - ordinary spaces;
  - the declining two-caret case;
  - the two carets around one U+00A0, with either caret main.
  There are 10 tests, all passing.
- `scripts/test-s1208-se.mjs` has 51 checks, all passing:
  - The math note is given, because typed `$$` and Enter open a math block with its closer. The
    caret is moved by keys and Enter is pressed.
  - The code block is typed.
  - The declining case is typed, with its carets placed by a click and a CDP Ctrl+click.
  - The two carets around a U+00A0 are placed the same way.
- On e2c3551 the browser test stops at the math check (36 checks passed before it). The new unit
  test fails on e2c3551; its per-case results are below.
- With `expect.soft` on e2c3551, 8 of the 10 cases fail: both math cases, the three code-block
  cases, the declining two carets, and both carets-around-U+00A0 cases. The two that pass on
  e2c3551 are the frontmatter case and the ordinary blanks. The frontmatter case gives the same
  result on e2c3551. (Corrected in r5: it did not guard the tree check's retry, because the
  frontmatter field is not part of the tree that check compares. See "Review r5 fixes".)
- Real app, in a private headless sway, on the private socket only (`wtype`, a virtual pointer for
  the clicks, files read from disk):
  - `SE Math`: the note is given, the caret is moved by keys, then ⏎ and `w`. Saved
    `$$\n\302\240\n> y\n> w\302\240z\n> $$`.
  - `SE Fence` (given): ⏎ after `y`, then `w`. Saved `` ```\ny\nw\302\240z\n``` ``.
  - `SE Decline`: typed `> y`, U+00A0, `z`, ⏎ ⏎, `play text`. Then a click at the end of line 1,
    ← ←, a Ctrl+click at the end of line 3, ⏎ and `w`. Saved `> y\nw\302\240z\n\nplay text\nw`.
  - The sway, app and vite I started were stopped afterwards; port 1421 is free.
- Full list, one gated run: 124 of 128 commands exit 0, including tsc, vitest (141 files, 2208
  tests), test-friction and test-s1208-se. The other four are the pre-existing r27a, r27g,
  canvas-notes and math failures listed above. Screenshots the run rewrote were restored.

**Integration note (not done now):** `package.json` still conflicts with main e9cb453. When
integrating, keep every test command from both sides: test-bases-picker-keys, test-s1208-sd and
test-s1208-se.

## Review r5 fixes

Codex review SE r5 of d198c2e (FAIL). Fixed in e05a22b, on `rebuild/s1208-se` only. Main (e9cb453)
is not integrated.

**Blocker 1: a copy rejected for one caret made another caret lose its item.** In r4 one copy served
every caret. Take `> *` U+00A0 `*|`, a blank line and `- ` U+00A0 `|`. Read as `*a*`, line 1 becomes
emphasis, so the copy was rejected and both carets read the note as it is. There CodeMirror took
`- ` U+00A0 for an empty item and removed it, U+00A0 and all. My repair only puts back blanks
around a caret, so that loss went through.

Now each caret's Enter is worked out on its own (`keepingOddSpaces`):
- its own copy (`readForMarkup`: its line and the one above, else its line, else the note);
- its own run of the command, on a state with only that caret;
- its own edit, kept only if every odd space it deletes is one of the blanks around the caret, or
  one the user selected.

The edits are merged with `changeByRange`, as CodeMirror merges carets, in one transaction and one
undo step. If any caret's edit would delete an odd space along with other text (a cleared item),
the markup command steps aside and the default Enter runs, which keeps it. So a rejected copy can
cost a caret its list continuation, never text. In the example, the quote caret reads the note as it
is and continues the quote, and the item caret reads its own copy and continues the list:
`> *` U+00A0 `*`, `> |`, blank, `- ` U+00A0, `- |`. Both orders of the main caret are tested.

**Blocker 2: a selected odd space came back.** The repair now leaves alone odd spaces inside any
selection, so they are replaced like any selected text. `x[` U+00A0 `]y` and `x]` U+00A0 `[y` give
`x`, `|y`. An unselected U+00A0 next to the selection still stays: `x[` U+00A0 `]` U+00A0 `y` gives
`x`, `|` U+00A0 `y`.

**Should-fix 3: overlapping blanks.** For `y|` U+00A0 `|` U+00A0 `z`, both carets' default Enter
deletes the blanks to the end of the run, and CodeMirror merges the two deletions. r4 repaired the
merged change, so both U+00A0s went after the first caret: `y`, `|` U+00A0 U+00A0, `|z`.
Re-inserting per caret before the merge is not enough either, because each caret then puts back the
whole run: my first try gave three U+00A0s. The repair no longer deletes and re-inserts. It shrinks
each caret's change so the odd spaces are never deleted:
- for blanks before the caret, it deletes only the plain spaces after the last odd space;
- for blanks after the caret, it deletes only the plain spaces before the first odd space.

Each caret's own change is fixed before the merge. A U+00A0 between two carets is either kept by the
first or not touched by it, so nothing is counted twice. The result is `y`, `|` U+00A0, `|` U+00A0
`z`, with both heads and the main index checked (main second and main first).

**Should-fix 4: frontmatter.** The copy no longer rewrites a `---` line (any line whose trim is
`---`) or a line inside the frontmatter. So `---` U+00A0 stays as it is, and the frontmatter field of
the copy is the same object as the note's (asserted with `toBe`). The copy is one contiguous change
at the caret's lines, so the counts field updates it incrementally rather than recounting.

Why this could not change Enter even before: CodeMirror's markup command reads only the document and
`syntaxTree`, never Grove's frontmatter or count fields. The copy is only read by that command and is
never dispatched, and the edit applies to the real note. The new test is still meaningful: it fails if
the copy rewrites the delimiter or a frontmatter line. The r4 note that the frontmatter case "guards
the tree check's retry" was wrong and is corrected in place.

**Should-fix 5: parsed coverage and bounded work.**
- A copy is used only if the tree CodeMirror reads is parsed past the caret's lines, on both the
  note and the copy. That means `syntaxTreeAvailable`, and also `syntaxTree(state).length`, because
  a parse can be advanced (for example by `ensureSyntaxTree`) before the state's tree is updated.
  Otherwise the caret reads the note as it is.
- The tree comparison now checks each node's end as well as its name and start.
- One Enter builds at most 8 copies, at most two per caret. Carets past that read the note as it
  is. Smart lists force the parse (100 ms cap) up to the farthest caret when any caret is on a
  markup line. r4 did this only for the main caret.
- Tests:
  - A 400-paragraph note, not parsed past 3000 characters, gets no copy.
  - The same note, parsed but with the tree not yet handed to the state, gets no copy.
  - Once the tree is handed to the state, the copy is used.
  - Eight `- ` U+00A0 carets all continue their lists.
  - With nine, the last caret reads the note as it is. Its item would be cleared, so the default Enter
    runs and keeps all nine U+00A0s.

**Nit:** the frontmatter claim above is corrected.

**Enter stays instant.** This is the same measurement as r4: a 5000-line note, 30 runs, median / max,
through the whole Enter chain. "now" is two runs, before and after 3ce6594's run.

| Enter on | 3ce6594 (r4) | now (two runs) |
|---|---|---|
| a plain line | 0.85 / 5.1 ms | 0.85–0.89 / 5.1 ms |
| a quote line | 0.83 / 2.5 ms | 0.81–0.83 / 2.6 ms |
| a quote line with U+00A0 in text, U+00A0 above | 0.80 / 1.9 ms | 0.84–1.00 / 2.5 ms |
| `> ` U+00A0 (marks only) | 1.47 / 2.6 ms | 1.50–1.81 / 3.0 ms |
| two carets 4890 lines apart, U+00A0 in text | 1.77 / 3.9 ms | 1.67–1.84 / 2.7 ms |
| the same, lines of marks | 3.27 / 8.3 ms | 3.80–3.93 / 9.0 ms |
| `$$`, U+00A0 line, `- ` U+00A0 (copy retried) | 2.22 / 3.8 ms | 2.29–2.53 / 5.3 ms |
| code block `y|` U+00A0 `z` (default Enter) | 0.84 / 1.2 ms | 0.86–0.96 / 2.3 ms |
| `> *` U+00A0 `*` and `- ` U+00A0 (copy rejected) | 5.49 / 8.6 ms (item lost) | 4.01–4.39 / 7.1 ms |
| nine `- ` U+00A0 carets | 4.42 / 6.3 ms | 8.91–9.01 / 11.7 ms |
| `y|` U+00A0 `|` U+00A0 `z` | 0.95 / 1.9 ms (both U+00A0s after the first caret) | 1.84–2.06 / 5.6 ms |

The nine-caret case is the largest measured case: 8 copies and nine command runs, about 9 ms. (r6 adds
larger ones below.)
The measuring test was temporary and is not committed. Vitest's 5 s per-test limit stopped it after
its last case had been written, which does not affect the figures.

**Tests:**
- `config.test.ts`:
  - The r4 test's helper now builds the note's own state with `createNoteState`, so it has the
    production frontmatter and count fields and the keymap.
  - New: "Each caret's Enter is its own: a rejected copy, a selection, overlapping blanks". It covers
    the emphasis case (main caret either way), nine and eight items, both selection directions, the
    selection with a U+00A0 after it, and the overlap (main caret either way).
  - New: "The copy CodeMirror reads leaves frontmatter alone and needs a parsed tree".
  - 12 tests, all passing.
- `scripts/test-s1208-se.mjs`: 63 checks, all passing. New:
  - `SE Emph`: carets placed by a click and a CDP Ctrl+click, then Enter. Checks the state and the
    saved file.
  - `SE Select Left` and `SE Select Right`: typed `x` U+00A0 `y`, the U+00A0 selected with
    Shift+←/→ (selection checked), then Enter. Checks the state and the file.
  - `SE Overlap`: typed `y` U+00A0 U+00A0 `z`, two clicked carets, then Enter. Checks the state and
    the file.
- On 3ce6594's code, the browser test stops at `SE Emph` (49 checks passed before it). With
  `expect.soft`, 7 of the 9 r5 cases fail:
  - emphasis, either main: the item is lost;
  - select right: gives `x` U+00A0, `|y`;
  - select left: gives `x`, `|` U+00A0 `y`;
  - selection with a U+00A0 after it: gives `x` U+00A0, `|` U+00A0 `y`;
  - overlap, either main: gives `y`, `|` U+00A0 U+00A0, `|z`.
  Eight items and the frontmatter Enter pass on both.
- Real app, in a private headless sway, on the private socket only (`wtype` and a virtual pointer;
  files read from disk):
  - `SE Emph` (given): a click past the end of line 3 and a Ctrl+click past the end of line 1, then ⏎
    and `w`. Saved `> *\302\240*\n> w\n\n- \302\240\n- w`.
  - `SE SelL`: typed `x`, U+00A0, `y`, then ←, Shift+←, ⏎ and `w`. Saved `x\nwy`.
  - `SE SelR`: typed the same, then ← ←, Shift+→, ⏎ and `w`. Saved `x\nwy`.
  - My first Emph attempt used Ctrl+End for the first caret. It did not move the caret there, so I
    redid it with clicks; the result above is from the redo. The overlap case was not tried in the
    app, because it needs two carets one character apart. The browser test covers it with real
    clicks.
  - The sway, app and vite I started were stopped afterwards; port 1421 is free.
- Full list, one gated run on e05a22b: 123 of 128 commands exit 0, including tsc, vitest (141 files,
  2210 tests) and test-s1208-se. Of the five that fail, r27a, r27g, canvas-notes and math are the
  pre-existing failures listed above. canvas-cards failed on "Six on-screen link cards load a frame",
  a timing check. Run again alone through the gate, it exits 0. The run rewrote no tracked
  screenshots.

**Integration note (not done now):** `package.json` still conflicts with main e9cb453. When
integrating, keep every test command from both sides: test-bases-picker-keys, test-s1208-sd and
test-s1208-se.

## Review r6 fixes

Codex review SE r6 of 4c56fb3 (FAIL). Fixed in 8265429, on `rebuild/s1208-se` only. Main (c4f2f6d)
is not integrated.

**Blocker 1: a U+00A0 after a selected emoji was lost.** The repair found deleted odd spaces by
index into `[...gone]`, which counts code points. CodeMirror positions count UTF-16 units, so after
a selected emoji (two units) the index was one short, and the U+00A0 after the selection counted as
selected. The repair now works only with document positions:
- it tests the deleted text before the caret's range (`fromA` to `range.from`) and after it
  (`range.to` to `toA`) for odd spaces;
- the range itself is what the user selected, and is replaced.

The scan of other carets' selections is gone. A U+00A0 that one caret's blanks reach inside another
caret's selection is left in place by the first caret and replaced by the second, because each
caret's change is shrunk before the merge. `x[`😀`]` U+00A0 `y` and `x]`😀`[` U+00A0 `y` give `x`,
`|` U+00A0 `y`, by Enter and by Shift+Enter. On 4c56fb3 all four gave `x`, `|y`.

**Blocker 2: one caret's markup edit could change another caret's marker.** CodeMirror's own
multi-caret markup Enter does this, and per-caret runs merged with the same API kept it. Two cases:
- `1. a|`, `2. b|`, `3. c|`: the first two carets' commands both renumber `3.` to `4.`. On 4c56fb3
  this gave `1. a`, `2. |`, `3. b`, `3. |`, `44. c`, `4. |`.
- `> a`, `> |`, `> |`: the second caret's paired empty-quote exit clears the `>` on the line
  above, where the first caret is. On 4c56fb3 this gave `> a`, blank, `> |`, `|`.

With several carets, the markup command now always runs once per caret, even with no odd space
near. Then `crosses` checks every caret's edit. If any part of one caret's edit meets any of these,
Smart lists steps aside:
- another caret's position or selection;
- another caret's edit;
- another caret's line, when the edit is not on its own caret's line.

The default Enter then runs for all carets. It inserts a newline (and indent) at each caret and
trims only blanks around it, so every caret's text and marker stays. One undo step, as before.
Results:
- `1. a|`, `2. b|`, `3. c|` gives `1. a`, `|`, `2. b`, `|`, `3. c`, `|`. With a U+00A0 after `a`, it
  stays.
- `> a`, `> |`, `> |` gives `> a`, `> `, `|`, `> `, `|`.
- Carets whose edits stay on their own lines go on as before:
  - `- a|`, `- b|` gives two new items;
  - two separate ordered lists each get a `2.`;
  - a single caret still renumbers the items below it.
- Carets on one line, each editing at its own spot (`> a|` U+00A0 `|b`), go on as before.

I chose this fallback over renumbering across carets, which would mean running the carets one after
another on intermediate parsed states. That is more synchronous parse work on Enter, which should-fix
2 asks to bound. The cost is that several carets in one ordered list, or on adjacent empty quote
lines, get plain new lines instead of continued markup. No text or marker changes.

**Should-fix 1: the above-only copy's coverage.** A copy now needs both trees parsed through the
caret's own line, not only through the rewritten lines. The new test publishes a parse that
CodeMirror reports as covering the start of the caret's line only (`syntaxTreeAvailable` is true
there and false at its end). There, a copy that rewrites only the line above (`> ` U+00A0 above
`> x|`) is no longer used. Parsed through, it is. 4c56fb3 used the copy at the boundary.

In practice this is a guard more than a fix. Lezer's Markdown parser finishes the line it stops in,
so the tree itself reached the caret's line end. CodeMirror does not report that, so it is no
longer relied on.

**Should-fix 2: bounded work on Enter.**
- The forced parse goes only to the farthest caret on a markup line. r5 went to the farthest caret
  of all, so a plain-text caret near the end of a note just opened cost a parse of the whole note:
  20.5 ms on 4c56fb3, 2.1 ms now.
- Copies stop when 5 ms have passed since Enter began, as well as at 8. Later carets read the note
  as it is, which keeps their text, as in r5.
- The odd-space check reads only a range's own lines and the line above, not the middle of a large
  selection.
- The per-caret commands' transactions are never dispatched, and this code reads only their
  changes and selection, not their `state`. The copies are the temporary states that update the
  note's fields. Each is one contiguous change, so counts update incrementally.

The time limit for copies is checked before each one starts. A single copy's parse runs under
CodeMirror's own 20 ms slice, but it is an incremental reparse of one or two lines in a tree
already parsed through the caret, so it measures well under 1 ms.

The one Enter cost still over a frame is the forced parse on a list line in a long note just opened
(`cold_list` below: 16.5 ms in this run, the same on 4c56fb3). That forced parse comes from F1 on
main (`forceParsing`, 100 ms cap), so a list continues in a long note opened a moment ago. It runs
only when Enter lands on a markup line before the editor's background parser has reached it. I left
its cap alone: lowering it would bring back the F1 bug, where Enter on a list item in a long note
ends the list.

**Should-fix 3: Shift+Enter and undo.** The unit helper now presses Shift+Enter through the keymap
as well as Enter. It undoes once after every r5 and r6 case and checks that the note is back. The
browser test checks:
- one Ctrl+Z after the emphasis case, the selections, the overlap, the ordered list and the quote
  pair;
- Shift+Enter for both selection directions, U+00A0 and emoji;
- Shift+Enter for the overlap, after its undo restores both carets.

**Nit:** the r5 overlap is now described one way (both U+00A0s after the first caret), and the
nine-caret case is called the largest measured case.

**Enter stays instant.** This is the same measurement as before, now on the note's own state
(`createNoteState`): a 5000-line note, 30 runs, median / max. The machine was loaded during this
run: a plain line took 2.0 ms here and 0.85 ms in r5. Old and new ran back to back.

| Enter on | 4c56fb3 (r5) | now (two runs) |
|---|---|---|
| a plain line | 2.04 / 6.3 ms | 2.06–2.08 / 6.5 ms |
| `> ` U+00A0 (marks only) | 3.98 / 9.8 ms | 3.77–3.89 / 9.8 ms |
| two carets 4890 lines apart, lines of marks | 6.57 / 9.1 ms | 6.45–6.51 / 10.5 ms |
| `> *` U+00A0 `*` and `- ` U+00A0 | 5.39 / 6.8 ms | 5.51–5.89 / 10.3 ms |
| nine `- ` U+00A0 carets | 11.05 / 20.5 ms | 8.20 / 12.5 ms |
| note just opened, list line at 4501 (forced parse) | 16.63 / 19.3 ms | 16.54 / 17.4 ms |
| note just opened, plain line | 1.20 / 1.8 ms | 1.19–1.20 / 1.6 ms |
| just opened, `- ` U+00A0 at line 10 and a plain caret at 4900 | 20.46 / 24.9 ms | 2.15–2.17 / 3.2 ms |
| just opened, list carets at lines 10 and 4900 | 20.52 / 22.0 ms | 20.22–20.68 / 25.0 ms |
| the whole note selected, U+00A0 at both ends | 5.69 / 12.5 ms | 3.04–3.06 / 4.5 ms |
| `1. a|`, `2. b|`, `3. c|` | 2.90 / 4.0 ms (`44.`) | 2.98–3.01 / 4.8 ms |
| 200 carets on `- a` items | 10.53 / 17.3 ms | 12.06–12.49 / 21.9 ms |
| 200 carets before a U+00A0 in text | 9.69 / 11.3 ms | 9.20–9.45 / 17.5 ms |

The 200-caret markup case costs about 2 ms more than before, because every caret's command now runs
on its own. The measuring test was temporary and is not committed.

**Tests:**
- `config.test.ts`:
  - The r5 helper is now shared. It presses Enter or Shift+Enter through the note's keymap and undoes
    once.
  - New: "Enter and Shift+Enter keep what lies past a wide character, and no caret edits another's
    marker".
  - New: "A copy that rewrites only the line above needs the caret's own line parsed".
  - 14 tests, all passing.
- `scripts/test-s1208-se.mjs`: 102 checks, all passing. `caretsAt` takes any number of spots
  (one click, then Ctrl+clicks). New:
  - `SE Select` (U+00A0 and emoji, left and right, Enter and Shift+Enter): the selection checked,
    then the result, the saved file and one Ctrl+Z.
  - Ctrl+Z after `SE Emph` and `SE Overlap`, then Shift+Enter on the overlap.
  - `SE Ordered`: three clicked carets, Enter, the markers, the file and one Ctrl+Z.
  - `SE Quote Pair`: two clicked carets, Enter, both `>` marks, the file and one Ctrl+Z.
- On 4c56fb3's code, the browser test stops at the first emoji selection (69 checks passed before
  it). With `expect.soft`, 8 of the r6 checks fail:
  - the four emoji cases;
  - both ordered-list cases;
  - the quote pair;
  - the above-only copy at the parse boundary.

  These pass on both: a U+00A0 selected by Shift+Enter, the overlap by Shift+Enter, two bullet
  carets, and two separate lists.
- Real app, in a private headless sway, on the private socket only (`wtype` and a virtual pointer;
  files read from disk):
  - `SE EmojiL`: typed `x`, 😀, U+00A0, `y`, then ← ←, Shift+←, Shift+⏎. Saved `x\n\302\240y`.
    One Ctrl+Z saved `x😀\302\240y`.
  - `SE EmojiR`: typed the same, then ← ← ←, Shift+→, ⏎. Saved `x\n\302\240y`; one Ctrl+Z put it
    back.
  - `SE Ordered` (given `1. a\n2. b\n3. c`): a click past the end of line 3, Ctrl+clicks past the
    ends of lines 1 and 2, then ⏎. Saved `1. a\n\n2. b\n\n3. c\n`; one Ctrl+Z saved the original.
  - `SE QuotePair` (given `> a\n> \n> `): a click past line 3, a Ctrl+click past line 2, then ⏎.
    Saved `> a\n> \n\n> \n`; one Ctrl+Z saved the original.
  - The sway, app and vite I started were stopped afterwards; port 1421 is free.
- Full list on 8265429: 123 of 128 commands exit 0, including tsc, vitest (141 files, 2212 tests)
  and test-s1208-se. Four of the five failures are the known r27a, r27g, canvas-notes and math. The
  fifth is test-bases-card-links, at "List embedded: a notice when the found note cannot be loaded".
  It failed the same way in two runs alone, so I ran a copy with logging, with this branch's editor
  files and with c8158f5's.
  - The List view's row of properties is wider than the 1280 px window and scrolls sideways.
  - Some runs leave that row scrolled by 378 px after the earlier clicks and some don't. When it
    isn't scrolled, the `./Vanish` link is at x = 1461, off screen, and the click hits nothing.
  - With c8158f5's editor files it passed once and failed once at that step (link at x = 1461).
  - With this branch's files it passed that step once (row scrolled, link at x = 1083) and then threw
    in the test's own `scrollTo` helper. That is the failure noted in r1.
  - So the failure comes from the test's layout and timing, not from SE. I left it alone, because it
    belongs to the Bases tests.

**Integration note (not done now):** `package.json` conflicts with main c4f2f6d. When integrating,
keep every test command from both sides: test-bases-picker-keys, test-s1208-sd and test-s1208-se.

## Review r7 fixes

Codex review SE r7 of db376df (FAIL). Fixed in fecd2d6, on `rebuild/s1208-se` only; main was not
merged. `test-bases-card-links` was left alone, as asked.

**Blocker: carets on one line lost their quote or list continuation.** In `> a| |b`, the first
caret's markup edit inserts a new line at offset 3. The second caret's edit replaces the space at
3–4, the blank that markup Enter trims. The r6 check treated touching spans as a collision, so both
carets fell back to plain Enter and lost both `> ` prefixes. 4c56fb3 continued both.

The check (`crosses` in `config.ts`) now tells two kinds of edit apart:
- An edit that removes text other than blanks (a marker being renumbered or cleared, or what a
  caret selected) still may not touch another caret or another caret's edit, even end to end. This
  is what catches `44. c` and the paired quote exit.
- Edits that only insert, or remove only blanks, may meet or overlap. Every insertion stays and only
  blanks go, as in CodeMirror's own multi-caret Enter. Odd spaces have already been taken out of
  these trims by `keepOddSpaces`, so a U+00A0 is never among the blanks removed.
- An edit off its own caret's lines still may not touch another caret's lines (the quote-pair case).

| Enter with carets at | 4c56fb3 (r5) | 8265429 (r6) | now |
|---|---|---|---|
| `> a\| \|b` | `> a\n> \|\n> \|b` | `> a\n\|\n\|b` | `> a\n> \|\n> \|b` |
| `- a\| \|b` | `- a\n- \|\n- \|b` | `- a\n\|\n\|b` | `- a\n- \|\n- \|b` |
| `1. a\| \|b` | `1. a\n2. \|\n2. \|b` | `1. a\n\|\n\|b` | `1. a\n2. \|\n2. \|b` |
| `> a\|  \|b` (two spaces) | continues | plain | continues |
| `- a \|  \|b` (one trim holds the other caret) | continues | plain | continues |
| `> a\| \|b\| \|c` | continues at all four | plain | continues at all four |
| `- a\|`, `- b\| \|c` | continues at all three | plain | continues at all three |
| `1. a\| \|b`, `2. c` below | `33. c` | plain | plain (both renumber `2.`) |
| `> a\|`U+00A0`\|b` (r5 case) | `> a\n> \|`U+00A0`\n> \|b` | same | same |

Both choices of main caret give the same text. One Ctrl+Z restores the note in every case.

**Should-fix 1: synchronous work on Enter.**
- The check is now a sweep over the carets and edit spans, sorted by position. Each item is compared
  only with the items it touches, rather than every caret with every other caret's edits. Edits off
  their caret's lines are looked up against the carets' lines by binary search. In practice it was
  never the main cost: 200 carets on one line measured 9.6 ms with the r6 pairwise check and 9.5 ms
  with the sweep.
- I did not find a small, safe way to cut the cold cost:
  - The forced parse is the whole of it (`cold_list` 16.6–16.9 ms, `cold_far_list` 20.5–21.1 ms
    median, up to 24.7 ms max). It is the same on 4c56fb3, 8265429 and now.
  - That parse is F1's on main. Markup Enter needs the tree up to the caret, and lowering the 100 ms
    cap would end lists in a long note just opened. I left it as it is.
  - It is paid only when Enter lands on a list or quote line that the background parser has not
    reached yet, in practice right after opening a long note. Plain lines in a note just opened
    stay cheap (`cold_plain` 1.2 ms, `cold_far_plain` 2.2 ms).
- Copies: the 5 ms limit is checked before each copy starts. A copy is only made where both trees
  are already parsed through the caret's line, so the copy's own parse is incremental. It runs under
  CodeMirror's 20 ms slice, but the copy cases measure 3.5–8.3 ms in total (`nbsp_marks`,
  `far_marks`, `emph_reject`, `nine_items`).
- Many carets: 200 carets cost 9.5–12.4 ms median and up to 23 ms max under load (table below).
  That is 1.5–2 ms more than CodeMirror's own multi-caret command (4c56fb3, no odd spaces), because
  each caret's command runs on its own state so its edit can be checked.
- So the claim is now this. Warm Enter is about 2–4 ms for one or a few carets, 8 ms for nine
  U+00A0 items, and 10–12 ms for 200 carets. The one case over a frame is a list or quote caret
  before the note is parsed that far (17–21 ms). That is F1's parse, unchanged by SE.

| Enter on (5000-line note, 30 runs, median / max) | 4c56fb3 (r5) | 8265429 (r6) | now (two runs) |
|---|---|---|---|
| a plain line | 2.09 / 6.3 | 2.07 / 6.4 | 2.06–2.07 / 6.5 |
| `> ` U+00A0 (marks only) | 3.55 / 4.9 | 3.95 / 5.0 | 3.52–3.88 / 9.3 |
| nine `- ` U+00A0 carets | 11.20 / 17.4 | 8.05 / 10.5 | 8.07–8.26 / 13.0 |
| note just opened, list line at 4501 | 16.95 / 23.3 | 17.20 / 18.0 | 16.64–16.86 / 21.9 |
| note just opened, plain line | 1.20 / 1.8 | 1.18 / 2.1 | 1.20 / 1.3 |
| just opened, `- ` U+00A0 at line 10, plain caret at 4900 | 20.77 / 28.4 | 2.14 / 2.6 | 2.17–2.24 / 4.1 |
| just opened, list carets at lines 10 and 4900 | 20.85 / 22.5 | 21.38 / 24.7 | 20.54–21.06 / 24.7 |
| the whole note selected | 5.71 / 8.0 | 3.00 / 4.2 | 2.98–3.35 / 5.4 |
| 200 carets on `- a` items | 10.65 / 35.8 | 12.39 / 23.2 | 11.87–12.34 / 19.5 |
| 200 carets on one quote line, either side of 100 spaces (new) | 8.10 / 10.9 | 9.61 / 15.2 | 9.52–9.54 / 16.0 |
| 200 carets before a U+00A0 in text | 10.40 / 15.1 | 10.11 / 15.7 | 10.09–10.34 / 16.1 |

All times are in ms. The machine was lightly loaded (load average about 1), and the runs went back
to back. The measuring test is temporary and is not committed.

**Should-fix 2: the copy-count test no longer depends on time.** The nine- and eight-item
assertions run with `performance.now` held still (`vi.spyOn`), so only the count of copies decides.
Two items with a still clock both continue. Expiry has its own check, where every reading of the
clock is 3 ms later than the one before. The second caret's copy would start past the 5 ms limit,
so that caret reads the note as it is, and the default Enter keeps both items. Nothing else on the
Enter path reads `performance.now`; CodeMirror's parser uses `Date.now`.

**Tests:**
- `config.test.ts`:
  - Next to the same-line U+00A0 case, the same with an ordinary space (`> a| |b`), for both
    choices of main caret.
  - New: "Carets on one line each continue the list or quote, when their edits only insert and trim
    blanks". It covers the table above, including the ordered list whose shared renumbering still
    falls back.
  - The clock-controlled count and expiry checks.
  - 15 tests, all passing. On 8265429's `config.ts`, the r4 test (with the new ordinary-space case)
    and the new r7 test fail. The clock checks pass on both, because they test the test, not a bug.
- `test-s1208-se.mjs`: "SE Same Line" (`> a b`) and "SE Same Item" (`- a b`). Each places one
  click and one Ctrl+click either side of the space, then checks:
  - Enter continues at both carets: the state, the carets and the saved file;
  - one Ctrl+Z restores the note and both carets;
  - Enter again, then typing `x`, gives `x` on both new lines.
  
  114 checks, all passing.
- Real app (private headless sway, private socket only; files read from disk):
  - `SE SameItem` (`- a b`): a click past the end, ←, then a Ctrl+click in the right half of `a`.
    A typed `Q` (then undone) showed the carets at `- aQ Qb`. ⏎ saved `- a\n- \n- b`, one Ctrl+Z
    saved `- a b`, and ⏎ then `x` saved `- a\n- x\n- xb`.
  - `SE SameLine` (`> a b`): plain clicks land where expected. A click at x = 486 gives `> aQ b`,
    and one at 492 gives `> a Qb`. With Ctrl held, though, the click landed inside the hidden `> `
    mark. The run saved `>\n>  a\n> b`, which fits carets at offsets 1 and 4. All the text was kept,
    and one Ctrl+Z restored it. So the exact quote input was not produced by pointer in the real
    app. The browser test covers it with real clicks and keys.
  - Where a Ctrl+click lands on a hidden quote mark is pointer handling, not Enter, so it is outside
    SE. I note it here only.
  - The sway, app and vite I started were stopped afterwards.
- Full list on fecd2d6: 123 of 128 commands exit 0, including tsc, vitest (141 files, 2213 tests)
  and test-s1208-se. The five failures are the known r27a, r27g, canvas-notes and math, and
  test-bases-card-links. That one passed 107 checks, then threw in its own `scrollTo` helper, the
  r6 failure explained above. I left it alone, as the review asked.

**Integration note (not done now):** `package.json` conflicts with main c4f2f6d. When integrating,
keep every test command from both sides: test-bases-picker-keys, test-s1208-sd and test-s1208-se.
