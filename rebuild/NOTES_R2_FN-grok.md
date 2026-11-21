# NOTES_R2_FN: footnotes in Live Preview and Reading view

Built on `rebuild/r2-fn-grok` from `rebuild/integration` (brief: `R2_FN_TASK.md`). Rendering only. The note's text, Source mode, shortcuts, theme, and the insert-footnote command are unchanged. No Rust, no new packages.

## In plain words

A defined `[^1]` or `[^name]`, and an inline `^[text]`, draw as a superscript number. Reading view hides the definition blocks and lists the cited notes at the end, each with a back-link. Live Preview keeps the definitions where they were typed: the label is dimmed, the body stays editable, and the raw marker comes back when the caret is on it. A reference with no definition stays typed in both views. Source mode stays raw markdown.

Numbers follow citation order. The first time a defined label is cited it takes the next number, and later citations of that label reuse it. Each inline footnote takes the next number. The first definition of a label wins; a later one is a duplicate. A definition nobody cites is not listed.

## What renders where

**Source mode.** No footnote decorations. The parser still marks a definition as a `FootnoteDef` block so Live Preview and Reading view can find it, but Source mode does not use Live Preview.

**Live Preview.** A reference whose selection does not touch it is replaced by the superscript. When the caret or selection touches `[from, to)`, the raw text is shown with `cm-formatting`, the same way other Live Preview markup reveals itself. The definition label (`[^id]:`) is `cm-footnote-def` (faint) unless the caret touches that label, in which case it is `cm-formatting` too. The body is ordinary editable text, including emphasis and links. There is no footnotes section. Definitions stay in place, including unused ones and duplicates.

**Reading view.** Every definition block is replaced away, including unused and duplicate definitions. Cited references are superscripts. At the end of the note, a `Footnotes` section lists each cited note in number order: the body is rendered markdown, and each citation gets its own `↩`. An undefined reference is not a superscript and adds no row. The section is a block widget at `doc.length`.

**Hover.** The existing preview delay (350ms) and modifier apply: Ctrl, or Meta on a Mac, and a plain hover is enough in Reading view. The popover is `.hover-popover.cm-footnote-preview` and shows that note's body, rendered. The body is stored on the superscript when it is drawn, so an embed keeps its own numbers. Links inside the popover still open the usual link preview.

**Click.** In Reading view a superscript scrolls to that number's row (`[data-fn-def]`). In Live Preview it puts the caret at the definition body, or just inside an inline footnote, and focuses the editor. A `↩` scrolls back to that citation (`[data-fn-ref="n:ordinal"]`). The handlers sit on the widget, because a widget that ignores events never reaches the editor's DOM handlers. Links inside a footnote body still reach the editor.

`Insert footnote` is untouched. It still writes `[^n]` at the caret and `[^n]: ` at the end, and leaves the caret after that label. The earlier reference then draws as a superscript, and the new label is faint, because the caret is past it.

## Numbering

- Named refs share `n` in first-citation order. `ordinal` is 0-based, so two citations of the same note get two back-links.
- Inline `^[...]` is one level of brackets, no newline, and not empty. It always gets the next `n`. Its jump target is two characters in, on the body.
- A named ref with no definition has `n` 0 and is not drawn.
- The section order is citation order. Unreferenced definitions are hidden in Reading view and omitted from the list.
- The first definition body wins. A duplicate stays in the text (dim label in Live Preview, hidden in Reading view) and is not a second row.

Markers inside a fenced code block, indented code, a single-line inline code span, a `%%` comment, or YAML frontmatter are not footnotes. `\[^1]` (an odd run of backslashes) is not a reference or a definition. References inside lists, quotes, and table rows are footnotes. A definition is only recognized at the top level, indented by at most three spaces.

A definition body continues onto lines indented by at least two spaces, or a tab. One blank line before such a continuation stays in the block. The scanner also keeps a longer run of blanks when a later line continues; the parser can only peek one line, so it keeps a single blank. A new definition is not a continuation of the previous one.

## How an edit stays cheap

The note's index lives in a state field. A selection-only transaction keeps it. A document edit maps the positions it already found when the inserted and deleted text cannot create, destroy, or renumber a footnote and the edit does not overlap a reference or a definition. Anything else scans the note again: a `[` or `^`, a fence or comment marker, a line break, a `>` typed at the start of a line, or whitespace that changes the indent at the start of a line.

A note that has no footnote marker does not scan again on ordinary typing. The scan walks lines and returns immediately when none of them contain `[^` or `^[`. It does not copy the document into one string. Superscripts are built for the viewport, and the check that skips a reference already drawn inside a table or callout walks only that viewport. Live Preview passes in the line of the table whose source is open, so the footnote module does not import the table editor.

## Inside tables, callouts, and embeds

A table cell and a callout title or body are fragments. When the fragment is a unique slice of the parent note, its references use the parent note's numbers and it does not grow its own footnotes section. An embedded note is its own document: it scans itself and, in Reading view, gets its own section. It does not inherit the parent note's `[^1]`.

The lookup used by the section body and the hover popover does the same. Named refs keep the parent numbers. Inline footnotes inside that body are zipped, in order, with the inline refs the parent found in that span. The popover does not grow a nested section.

## What was left alone

Sync, save, the link index, search, and media viewers. `insertFootnote`. Source mode. Theme tokens already in the editor (`--text-accent`, `--text-faint`, `--background-modifier-border`); the footnote rules sit with the other editor rules and do not change search.

## Tests

`rebuild/app/src/editor/footnotes.test.ts` (12):

- Citation order for a named ref, an inline footnote, and a second citation of the same name.
- A missing definition stays typed. An empty `^[]` is not a note. A duplicate keeps the first body, and the two definition ranges abut.
- A continued body, a ref in a list, a ref in a quote, and an escaped `\[^a]`.
- Frontmatter, a fence, indented code, inline code, and `%%` comments are left alone.
- A one-word definition is a `FootnoteDef`, not a link reference, and its body keeps strong emphasis. A definition after a paragraph is its own block, including one blank line before a continuation.
- Live Preview: superscripts, a dim definition label, raw `cm-formatting` when the caret is on the ref or the label, and no section.
- Reading view: superscripts, hidden definitions (cited and unused), a section widget at the end, and no widget for an undefined ref.
- A table cell and a callout body reuse the parent note's number and have no section. An embed numbers itself and has a section.
- Plain typing maps positions and does not scan. Inserting `[` scans once. The count is read after the transaction's state is materialized, because CodeMirror builds the field when that state is first read.
- An 8000-line note scans in under 80ms, and a following ordinary keystroke only shifts positions.
- An edit beside a footnote maps to the same ranges as a fresh scan.

`syntax.test.ts` (7), `livePreview.test.ts` (6), and `hoverPreview.test.ts` (18) still pass. No Rust changed, so `cargo test` was not run. `flock /tmp/grove-npm-test.lock npm test` in `rebuild/app` exited 0: vitest 112 files / 1706 tests, then the browser scripts and the posttest bases scripts. The graph frame gap stayed the known held gap.

## Limits

- A multi-line inline code span is not masked. A single-line span with equal backtick runs is.
- A `>` typed in the middle of a line does not force a rescan. A `>` at column 0 does.
- The line immediately after a definition is not treated as indented code, even at four spaces. A fence there is still a fence.
- If the same callout text occurs twice in the note, the fragment cannot be tied to one parent span, so it numbers itself.
- A table nested in a callout is not a raw slice of the parent (the `>` prefixes sit in between). Review round 2 still gives it the owning note's numbers through the callout's mapping.
- The parser keeps one blank line inside a definition. A longer blank run is kept by the scan when a continuation follows, and the two agree on the usual one-blank case.

## Review round 1

Codex review 1 failed on eight findings. The fixes stay in the renderer: the note text, Source mode, shortcuts, theme, and `insertFootnote` are unchanged.

**Code and math.** Markers inside fenced code, indented code, and inline code stay as typed, including a code span that crosses lines, a fence whose closer is indented by up to three spaces, a fence nested in another fence, and a fence inside a list item or a blockquote. Those ranges come from the markdown parser (`FencedCode`, `CodeBlock`, `InlineCode`). `$...$`, `$$...$$`, and a `$$` block are math and are skipped the same way. A dollar sign inside code stays code. A definition-shaped line inside math or code stays ordinary text. A continuation of a definition stays part of that definition even at four spaces, so a marker on that line counts. A fence on the following line stays a fence. The scan parses code and math only when the note contains a backtick, a tilde, a dollar, or an indented line. A plain note is walked by line and is left as one document.

**Edits.** The index keeps the masked marker candidates, so deleting a fence (or a comment, or frontmatter) around a marker scans again instead of leaving the index empty. An edit that touches a reference, a definition, or a masked marker includes the edges: `:` typed immediately after `[^a]`, or `\` typed immediately before it, matches a fresh parse. `:` is not structural on its own; it rescans when the line before or after the edit is a definition. `$` and `\` are structural, because they can open math or escape a marker. An ordinary character strictly inside one definition body, or inside one inline footnote, rereads that body and does not scan the rest of the note. `footnoteScans` still counts only full scans.

**Navigation.** In the main editor, a superscript and a back-link scroll with `EditorView.scrollIntoView` to the definition or the citation's document position. Reading view does not move the caret. A row that is already mounted is scrolled into view after that, and a row inside `.markdown-embed` is not used for the note on screen. An embedded note sets `embedded` on its superscripts and its list, and those clicks stay inside that embed. A callout or a table uses the parent note's positions.

**Embed painting.** A block range that ends at the next line's start resumes on that line, so the line after a hidden definition stays visible. A range that ends on a line's last character still covers that line (callouts and tables). The footnote list at `doc.length` is painted on its own, including when a definition's range consumed the final empty line.

**Inline footnotes.** The closing `]` is the one that balances unescaped brackets. A backslash escapes the next character, so `^[foo \]` bar]` includes the escaped bracket. A code span inside the footnote is part of the body, so a `]` in that span does not end it. An empty `^[]` is still not a note.

**Callouts and tables.** Each block remembers where it sits and a key of the footnote numbers, ordinals, and preview bodies in that span. The widget is drawn again when the key changes, even if the callout or table text did not. The origin is not part of widget equality, so a block with no footnotes is not redrawn merely because text was inserted before it. Two copies of the same callout take their citation ordinals from those positions. A table nested in a callout is still not a contiguous slice of the parent, so it still numbers itself.

**Cost.** The decoration pass reads `notes[n - 1]` and a signature stored on the index. Refs are queried by position. The label map and the refs inside each note body are cached on the index, and the Reading-view list builds that cache once. Typing inside a definition on a long note does not increment `footnoteScans` and matches a fresh parse. Opening Reading view on a note of 400 footnotes stays under half a second.

**Label.** The Live Preview mark for a definition label is `[^id]:`, colon included, both when it is dimmed and when the caret reveals it.

The limits above that say a multi-line inline code span is not masked, and that a repeated callout numbers itself, are superseded by this round. The other limits still hold.

## Review round 2

Codex review 2 failed on seven findings. The fixes stay in the renderer.

**Hostile lines.** A line of unclosed `^[` or `[^` openers is paired in one pass. A named label stops at a space, a tab, or the end of the line, and once that search reaches the end no later opener on the line searches again. Brackets inside an inline footnote are matched once, escapes included, and a protected span stays body text. The same pass records masked markers, including an escaped `\^[` or `\[^`, so deleting the backslash scans again.

**Protection.** Code spans and math spans stay in separate lists and are merged after the math pass. Each line looks only at the code spans that overlap it. Frontmatter and `%%` comments are decided before math, in source order, so a `$$` inside either of them does not mask the rest of the note. Inline `%%...%%` is skipped while pairing dollars on that line.

**Incremental index.** A cold note still scans when the edit creates or straddles `[^` or `^[`, including deleting the `x` in `^x[body]` or the backslash in `\^[body]`. A one-line edit that changes whether the line is a standalone `$$` scans too, because that math range is not stored on the index. Each of those cases is compared with a fresh parse of the whole index.

**Embeds.** A callout drawn inside an embed keeps that embed's document, so its title and body use the embed's numbers and not the host's. A table drawn in an embed, or inside a callout, keeps a mapping back to the owning note, including a table nested under a callout. Superscripts in that fragment are marked as embedded. A DOM lookup accepts a match only when the nearest `.markdown-embed` is the embed that owns the click, so a nested embed with the same number does not steal it.

**Back-links.** Reading view builds `↩` from citations that are actually drawn: one in the note, or one inside the body of a cited definition (drawn in the footer). A citation inside an uncited or duplicate definition has no back-link. In Reading view the back-link scrolls to that superscript, including one that lives in the footer, rather than to the hidden source.

**Offscreen work.** A viewport and a block fragment binary-search references and definition labels. A callout maps a citation through its line segments with a binary search. A body edit splices that note's signature instead of copying every body. A keystroke rebuilds the footnote key of a callout or table only when the signature changed or the edit landed in that block. Typing at the end of a note of 200 callouts and tables does not scan again.

The limit that said a table nested in a callout numbers itself is superseded by this round. The other limits still hold.

`heavy flock /tmp/grove-npm-test.lock npm test` in `rebuild/app` exited 0 after these fixes. No Rust changed.
