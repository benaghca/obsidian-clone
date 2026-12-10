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
- **Two empty quote lines in a row** (written with Shift+Enter or found in a file): left to CodeMirror,
  which clears both and gives the same result.
- **Unchanged:** Enter on an empty list item still ends the list without a blank line, also inside a
  quote, where it leaves `> `. A further Enter there leaves the quote. A `> ` inside a fenced or
  indented code block, or in an HTML block, is text: Enter is a plain newline. More than one cursor, a
  selection, or the caret before the `>` falls through to CodeMirror, as before. With Settings →
  Editor → Smart lists off, the quote is not continued at all, as before.

## Change

`src/editor/config.ts` (+27/−2): `leaveQuote`, run by the Enter binding in `continueList` ahead of
`continueMarkup`. It matches a line of only `>` marks, checks the parse tree that the mark is a
`Blockquote` (not code or HTML), and makes one change: the line becomes `outer` (no paragraph above),
or `outer` trimmed, a line break, and `outer`. `outer` is the marks before the last `>`. The parse is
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

+179/−3 in `rebuild/app` against c8158f5: code +27/−2, tests +151, `package.json` ±1.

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
