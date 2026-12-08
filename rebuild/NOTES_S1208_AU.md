# S1208 AU notes: offline audit passes

## What changed
- New `app/src/pdfFrame.ts` (next to `media.ts`): `createPdfFrame(title)` is the one place a PDF iframe is made. `showPdf(frame, url)` sets `src` only for a `blob:` URL and throws otherwise.
- `editor/embeds.ts` (PDF embed) and `shell/pane.ts` (PDF view) call it. Their order is unchanged: the frame is attached only after the bytes load, a failed read never gets a frame, and the frame is cleared and the blob released on close or vault change. No sandbox attribute, as before.
- `scripts/audit-offline.mjs` allows exactly `src/pdfFrame.ts` besides `src/editor/webEmbed.ts`. Nothing else is loosened (CSP, closed rules and the web frame's sandbox checks are untouched).
- `scripts/audit-frames.mjs`: the stray-frame check and the PDF module check (`pdfFrameProblems`), split out so a test can call them. Because the stray scan exempts `pdfFrame.ts`, the module is held to an allowlist instead of a list of forbidden mutators (which compound writes like `+=`/`||=`/`??=`/`&&=`, `cloneNode` or an aliased method get around): its lines must be exactly the audited statements in `PDF_FRAME_LINES`, one per line, in order, with nothing stripped out of the middle of a line (a comment marker inside a string, template or regex literal can't hide code). Only a line that is entirely a `//` comment or a single-line `/* … */` comment is skipped, and lines split at every JavaScript line terminator, including U+2028/U+2029: the factory with its single `createElement("iframe")`, then `showPdf` with `if (!url.startsWith("blob:")) throw …;` followed by `frame.src = url;`. Any other or extra line, including one smuggled onto the same line, fails.

## Tests
- `scripts/test-audit-frames.mjs` (node:test, in `npm test`, 39 cases): both makers pass, the real sources have no stray frame, and a third file making an iframe (createElement, template string, markup, `h()`) fails. The real PDF module passes its check. Extra code in it fails: a second frame via createElement, markup or `h()`; src/srcdoc/allow writes by property, bracket, computed key, `setAttribute*` in any case, `Object.assign`; compound writes (`+=`, `||=`, `??=`, `&&=`); `cloneNode`; a bound, destructured or `Reflect` alias of a mutator; a second assignment; an import. Each in-body case is tried on its own line and on the guarded assignment's line. A comment line mentioning them does not fail. Comment markers inside literals do not hide code: `blob:/**/`, `blob:/*` and `blob://` in the prefix check, code between two literals holding `/*` and `*/` (strings, templates, regexes, multi-line and same-line), code after a block comment, a trailing comment, a multi-line block comment, and code after U+2028/U+2029 in a `//` comment all fail. Removing the blob check or its throw, assigning a literal, or assigning a different variable fails.
- `scripts/test-pdf.mjs` (headless Chromium, mock vault, real mouse; in `npm test`): uses a valid one-page PDF (computed xref). The byte read is held pending: while it is pending the embed and the view have no frame; after release each shows a `blob:` URL whose recorded blob is `application/pdf` with the page tree. The embed's edit button is clicked and real keystrokes (`Input.dispatchKeyEvent` with text) replace the selected source with `Other.pdf`; the note's Markdown must equal the original with only that embed changed. A non-PDF gets a message and no frame; the edit button is hidden, appears on hover and selects the embed source on click; the PDF view frame has a blob URL and a title; a bad PDF in the view shows no frame; no iframe exists outside the PDF view and embeds.
- No PDF browser tests existed before this round, so there was no old test to keep running; `test-pdf.mjs` covers both.
- A real run of `audit-offline.mjs` with a temporary `src/strayFrame.ts` creating an iframe failed as expected (file removed afterwards).
- Pinned revision: `npm run audit:offline` and `node scripts/test-pdf.mjs` both passed through the gate on commit `ef5e669` (clean tree). The only later commit changes this notes file. Earlier audit passes (after rounds 1 to 3) were on earlier commits and are not the claim.
- Full `npm test` chain (through the gate, run once before the review fixes, not rerun after them; the fixes touch only audit/test scripts): everything passes except `test-r27a.mjs` (status bar is a right-hand cluster) and `test-r27g.mjs` (pill styling), which fail the same way on main's source (180a5b8). They stop the `&&` chain, so I ran the remaining scripts one at a time through the gate. All of them passed.

## Measurements
No timing or feel change: the same elements are created at the same moments. Before: audit failed with 2 findings. After: 0.

## Net line change
Final app diff vs main: see `git diff --numstat 180a5b8 -- rebuild/app`. Production source is unchanged since round 1: embeds.ts +3/-3, pane.ts +3/-2, new pdfFrame.ts +16 (net +17). The rest is the audit change (audit-frames.mjs, audit-offline.mjs, package.json) and tests (test-audit-frames.mjs, test-pdf.mjs).

## Known gaps
- Once Chromium's PDF viewer has loaded in a frame, the frame takes the pointer and the note no longer sees `:hover` over it, so the embed's hover edit button doesn't appear when the pointer is over the PDF body. It does appear and work when the pointer is on the button's corner, which is what `test-pdf.mjs` does. This is unchanged from main and was not fixed (no behavior change this round). Worth checking in WebKitGTK.
- `test-r27a.mjs` and `test-r27g.mjs` fail on main in this environment. Not touched.
- The real Tauri app was not run in a headless compositor; the change is front-end only.

## Review round 1 (FAIL) fixes
- Blocker: the PDF module's frame check now covers all three creation forms and ties the `src` write to the value that passed the `blob:` check (above), with negative tests.
- Should-fix: `test-pdf.mjs` now uses a valid PDF and asserts the frame is absent while a controlled read is pending, then present with a blob URL after release.

## Review round 2 (FAIL) fixes
- Blocker: the PDF module check counts every src-like write in any case or form (above); 10 new negative cases (`SRC`, `SrcDoc`, `ALLOW`, computed `setAttribute` name, `setAttributeNS`, `frame["src"]`, `frame['srcdoc']`, computed-key write, `.allow =`, `Object.assign`).
- Should-fix: `test-pdf.mjs` types with real key events after the edit-button click and checks the resulting Markdown.
- Nit: net line counts updated.

## Found while writing the typing check (not fixed, not from this change)
In live preview, with the caret inside an embed's `![[...]]` range while the embed is rendered as a widget, typed text lands in the wrong place and in reverse order. Repro (on this branch, with a missing file, so the PDF frame code is not involved; I did not run it against main): put the caret before the `]]` of `![[Nope.pdf]]` with End and ArrowLeft, then type `|3`: the text lands after the line, in the wrong order (`![[Nope.pdf]]` followed by a newline and `3|`). The same happens after the edit button + ArrowRight on a PDF embed (`![[Doc.pdf]]3|`), and when a typed name completes into an existing file and more is typed (`Doc.pdf` then `|300`). Plain `[[links]]` type correctly, and typing over the selected source works, which is what the test does. Worth its own round: text typed into an embed's source (for example `|300` for a width) can be misplaced.

## Review round 3 (FAIL) fixes
- Blocker: the PDF module check is now an allowlist of its exact statements (above) instead of a growing list of forbidden mutators, so compound writes, `cloneNode` and aliased mutators all fail. Negative cases added for each.
- Should-fix: the passing revision is named above (`81a39e7`).
- Not in scope, still open: the caret-inside-a-rendered-embed typing bug (see above) is a candidate for its own round.

## Review round 4 (FAIL) fix
- Blocker: the PDF module check no longer strips comments with a regex that ignores literals. It compares the module's lines as they are, skipping only whole-line comments, so `blob:/**/` in the guard or code between literals holding comment markers cannot be reduced to an allowed statement. Negative cases added (above).
- Passing revision: `ef5e669` (audit and PDF test through the gate).
- Not in scope, still open: the caret-inside-a-rendered-embed typing bug (see above).
