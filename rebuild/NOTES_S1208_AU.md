# S1208 AU notes: offline audit passes

## What changed
- New `app/src/pdfFrame.ts` (next to `media.ts`): `createPdfFrame(title)` is the one place a PDF iframe is made. `showPdf(frame, url)` sets `src` only for a `blob:` URL and throws otherwise.
- `editor/embeds.ts` (PDF embed) and `shell/pane.ts` (PDF view) call it. Their order is unchanged: the frame is attached only after the bytes load, a failed read never gets a frame, and the frame is cleared and the blob released on close or vault change. No sandbox attribute, as before.
- `scripts/audit-offline.mjs` allows exactly `src/pdfFrame.ts` besides `src/editor/webEmbed.ts`. Nothing else is loosened (CSP, closed rules and the web frame's sandbox checks are untouched).
- `scripts/audit-frames.mjs`: the stray-frame check and the PDF module check (`pdfFrameProblems`), split out so a test can call them. Because the stray scan exempts `pdfFrame.ts`, its own check (comments stripped) requires: exactly one iframe creation across all three forms (`createElement`, `<iframe` markup, `h("iframe"`), and that one is `createElement`; exactly one src-like write (`.src =`, `srcdoc`, `setAttribute("src")`, `innerHTML` and similar, `allow`); and that write is `if (!x.startsWith("blob:")) throw …; frame.src = x;` with the same variable `x`.

## Tests
- `scripts/test-audit-frames.mjs` (node:test, in `npm test`, 15 cases): both makers pass, the real sources have no stray frame, and a third file making an iframe (createElement, template string, markup, `h()`) fails. The real PDF module passes its check; an extra frame inside it via a second createElement, iframe markup or `h()`, a second `src` write, `setAttribute("src")`, or `srcdoc` fails; a comment mentioning them does not; removing the blob check or its throw, assigning a literal, or assigning a different variable than the one checked fails.
- `scripts/test-pdf.mjs` (headless Chromium, mock vault, real mouse; in `npm test`): uses a valid one-page PDF (computed xref). The byte read is held pending: while it is pending the embed and the view have no frame; after release each shows a `blob:` URL whose recorded blob is `application/pdf` with the page tree. A non-PDF gets a message and no frame; the edit button is hidden, appears on hover and selects the embed source on click; the PDF view frame has a blob URL and a title; a bad PDF in the view shows no frame; no iframe exists outside the PDF view and embeds.
- No PDF browser tests existed before this round, so there was no old test to keep running; `test-pdf.mjs` covers both.
- A real run of `audit-offline.mjs` with a temporary `src/strayFrame.ts` creating an iframe failed as expected (file removed afterwards).
- `npm run audit:offline` passes through the gate (rerun after the review fixes).
- Full `npm test` chain (through the gate): everything passes except `test-r27a.mjs` (status bar is a right-hand cluster) and `test-r27g.mjs` (pill styling), which fail the same way on main's source (180a5b8). They stop the `&&` chain, so I ran the remaining scripts one at a time through the gate. All of them passed.

## Measurements
No timing or feel change: the same elements are created at the same moments. Before: audit failed with 2 findings. After: 0.

## Net line change
Source: embeds.ts +3/-3, pane.ts +3/-2, new pdfFrame.ts +16. Audit scripts +43/-12 (audit-frames.mjs +13). Tests +86. Total vs main, excluding the task file: +141/-17 in `app/`.

## Known gaps
- Once Chromium's PDF viewer has loaded in a frame, the frame takes the pointer and the note no longer sees `:hover` over it, so the embed's hover edit button doesn't appear when the pointer is over the PDF body. It does appear and work when the pointer is on the button's corner, which is what `test-pdf.mjs` does. This is unchanged from main and was not fixed (no behavior change this round). Worth checking in WebKitGTK.
- `test-r27a.mjs` and `test-r27g.mjs` fail on main in this environment. Not touched.
- The real Tauri app was not run in a headless compositor; the change is front-end only.

## Review round 1 (FAIL) fixes
- Blocker: the PDF module's frame check now covers all three creation forms and ties the `src` write to the value that passed the `blob:` check (above), with negative tests.
- Should-fix: `test-pdf.mjs` now uses a valid PDF and asserts the frame is absent while a controlled read is pending, then present with a blob URL after release.
