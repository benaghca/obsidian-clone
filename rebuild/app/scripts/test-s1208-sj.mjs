// S1208 SJ: Export to PDF offers "<note name>.pdf". Run from the command palette with real keys,
// against the mock vault, where the print is `window.print()` (as on Windows; the Linux app uses
// WebKitGTK's own dialog through `print_pdf`, src/printPdf.test.ts and src-tauri/src/pdf_export.rs).
// - While the print dialog is up the page title is the note's name, which Chromium and WebView2
//   offer as the PDF's file name. It was "<note> - <vault> - Grove", so the file was named that.
// - The note is printed in Reading view in the light scheme, and afterwards the page title, the
//   view (Source) and the dark scheme are as before (RW's fix).
// - A print that throws puts the page back and says so in a notice.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ run, press, chord, check, open, send }) => {
  const type = async text => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      await sleep(15);
    }
    await sleep(150);
  };
  const exportFromPalette = async () => {
    await chord('p');
    await sleep(150);
    await type('export to pdf');
    await press('Enter');
    await sleep(400);
  };
  const state = () => run(() => ({
    title: document.title,
    mode: ws.active.mode,
    dark: document.documentElement.classList.contains('theme-dark'),
    marked: document.querySelectorAll('.is-printing, .print-path, .print-target').length,
  }));

  await open('SJ/Q4 plan – café (draft).md', '# Q4 plan\n\nShip the export.\n', 300);
  await run(() => {
    ws.setMode('source');
    document.documentElement.classList.replace('theme-light', 'theme-dark');
    window.__sj = [];
    window.print = () => window.__sj.push({
      title: document.title,
      mode: ws.active.mode,
      light: document.documentElement.classList.contains('theme-light'),
      targets: document.querySelectorAll('.print-target').length,
    });
  });
  await sleep(200);
  const before = await state();
  check(/^Q4 plan – café \(draft\) - .+ - Grove$/.test(before.title) && before.mode === 'source' && before.dark,
    `set up: a note in Source view, dark scheme (${JSON.stringify(before)})`);

  await exportFromPalette();
  const prints = await run(() => window.__sj);
  check(prints.length === 1, `Export to PDF printed once (${JSON.stringify(prints)})`);
  check(prints[0]?.title === 'Q4 plan – café (draft)', `the print dialog is offered the note's name, for "Q4 plan – café (draft).pdf" (title ${JSON.stringify(prints[0]?.title)})`);
  check(prints[0]?.mode === 'reading' && prints[0]?.light && prints[0]?.targets === 1, `the note is printed in Reading view, light scheme, one pane (${JSON.stringify(prints[0])})`);
  const after = await state();
  check(JSON.stringify(after) === JSON.stringify({ ...before, marked: 0 }), `afterwards title, view and scheme are as before: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);

  // A print that fails.
  await run(() => { window.print = () => { throw new Error('no printer'); }; });
  await exportFromPalette();
  const failed = await state();
  const notice = await run(() => [...document.querySelectorAll('[role=status]')].map((n) => n.textContent).join(' | '));
  check(JSON.stringify(failed) === JSON.stringify({ ...before, marked: 0 }), `after a failed print the page is put back (${JSON.stringify(failed)})`);
  check(/Couldn't export this note to PDF/.test(notice), `a failed print says so (${JSON.stringify(notice)})`);
});
