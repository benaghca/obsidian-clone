# S1208 AU notes: offline audit passes

## What changed
- New `app/src/pdfFrame.ts` (next to `media.ts`): `createPdfFrame(title)` is the one place a PDF iframe is made. `showPdf(frame, url)` sets `src` only for a `blob:` URL and throws otherwise.
- `editor/embeds.ts` (PDF embed) and `shell/pane.ts` (PDF view) call it. Their order is unchanged: the frame is attached only after the bytes load, a failed read never gets a frame, and the frame is cleared and the blob released on close or vault change. No sandbox attribute, as before.
- `scripts/audit-offline.mjs` allows exactly `src/pdfFrame.ts` besides `src/editor/webEmbed.ts`. For the PDF module it also checks: one iframe creation, one `src =` assignment that follows a `blob:` check that throws, no `allow`, `srcdoc` or `setAttribute("src")`. Nothing else is loosened (CSP, closed rules and the web frame's sandbox checks are untouched).
- `scripts/audit-frames.mjs`: the stray-frame check, split out so a test can call it.

## Tests
- `scripts/test-audit-frames.mjs` (node:test, in `npm test`): both makers pass, the real sources have no stray frame, and a third file making an iframe (createElement, template string, markup, `h()`) fails.
- `scripts/test-pdf.mjs` (headless Chromium, mock vault, real mouse; in `npm test`): embed frame has a blob URL and is attached only after loading; a non-PDF gets a message and no frame; the edit button is hidden, appears on hover and selects the embed source on click; the PDF view frame has a blob URL and a title; a bad PDF in the view shows no frame; no iframe exists outside the PDF view and embeds.
- No PDF browser tests existed before this round, so there was no old test to keep running; `test-pdf.mjs` covers both.
- A real run of `audit-offline.mjs` with a temporary `src/strayFrame.ts` creating an iframe failed as expected (file removed afterwards).
- `npm run audit:offline` passes through the gate.
- Full `npm test` chain (through the gate): everything passes except `test-r27a.mjs` (status bar is a right-hand cluster) and `test-r27g.mjs` (pill styling), which fail the same way on main's source (180a5b8). They stop the `&&` chain, so I ran the remaining scripts one at a time through the gate. All of them passed.

## Measurements
No timing or feel change: the same elements are created at the same moments. Before: audit failed with 2 findings. After: 0.

## Net line change
Source: embeds.ts +3/-3, pane.ts +3/-2, new pdfFrame.ts +16. Audit scripts +43/-12 (audit-frames.mjs +13). Tests +86. Total vs main, excluding the task file: +141/-17 in `app/`.

## Known gaps
- Once Chromium's PDF viewer has loaded in a frame, the frame takes the pointer and the note no longer sees `:hover` over it, so the embed's hover edit button doesn't appear when the pointer is over the PDF body. It does appear and work when the pointer is on the button's corner, which is what `test-pdf.mjs` does. This is unchanged from main and was not fixed (no behavior change this round). Worth checking in WebKitGTK.
- `test-r27a.mjs` and `test-r27g.mjs` fail on main in this environment. Not touched.
- The real Tauri app was not run in a headless compositor; the change is front-end only.
