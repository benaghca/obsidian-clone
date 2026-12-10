// S1208 SA: the caret's place beside a block embed (RU `caretEmbeds`) is kept only where the caret is
// shown, in the focused Live Preview editor, with native pointer and key input against the mock vault.
// - The caret beside a PDF in Live Preview opens one line of room there, and typed keys land there.
// - Focus moved out of the editor (a click in the file tree): that room closes, as the caret is gone.
// - Reading view, switched to with the caret there or opened on a note that starts with a PDF: no
//   room beside the PDF.
// - Back in Live Preview the room comes back where the caret is.
// - Scrolled far away and back (the embed's line drawn again): the room and the typed key are still
//   at the caret, on the embed element now in the page.
import { withBrowser, sleep } from './browser.mjs';

const OBJECTS = `1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 47>>stream
BT /F1 36 Tf 20 100 Td (HELLO PDF) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
`;
const PDF = `%PDF-1.4\n${OBJECTS}trailer<</Root 1 0 R>>\n%%EOF\n`;

await withBrowser(async ({ send, run, press, chord, click, move, check, open }) => {
  const wait = async (fn, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await fn()) return true; await sleep(50); } return false; };
  const type = async text => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      await sleep(15);
    }
    await sleep(150);
  };
  const doc = () => run(() => ws.view.state.doc.toString());
  // The PDF's line: which widget buffers beside the embed take room, the line's height, and whether
  // the embed carries a caret class.
  const pdfLine = () => run(() => {
    const embed = document.querySelector('.cm-content .pdf-embed');
    const el = embed?.closest('.cm-line');
    if (!el) return null;
    const kids = [...el.querySelectorAll(':scope > *, :scope > .cm-reading-text > *')].filter(k => !k.matches('.cm-reading-text'));
    const shown = kids.flatMap((k, i) => k.matches('.cm-widgetBuffer') && getComputedStyle(k).display !== 'none' ? [i] : []);
    const content = document.querySelector('.cm-content').getBoundingClientRect();
    return {
      shown, height: Math.round(el.getBoundingClientRect().height), marked: [...document.querySelectorAll('.cm-content .block-embed')].filter(e => e.matches('.is-caret-before, .is-caret-after')).length,
      top: Math.round(embed.getBoundingClientRect().top - content.top), head: ws.view.state.selection.main.head, focused: ws.view.hasFocus, mode: ws.active.mode,
    };
  });

  await run(async pdf => {
    const { api } = await import('/src/api.ts');
    await api.createNote('Doc.pdf', pdf); await ws.vault.refreshFiles();
  }, PDF);
  await open('One PDF.md', 'intro\n![[Doc.pdf]]\nafter', 250);
  await run(() => ws.setMode('live'));
  check(await wait(() => run(() => !!document.querySelector('.cm-content .pdf-embed iframe'))), 'the PDF is drawn in its viewer');
  const rest = await pdfLine();
  check(rest.shown.length === 0, `with the caret on another line, no buffer beside the PDF takes room (${JSON.stringify(rest)})`);

  // Focused Live Preview: the caret's place beside the embed (RU) is still there.
  await click('.cm-content > .cm-line:first-child');
  await press('End'); await press('ArrowRight'); await sleep(150);
  let at = await pdfLine();
  check(at.focused && at.head === 6 && at.shown.length === 1 && at.height > rest.height && at.height - rest.height <= 40, `the caret before the PDF in focused Live Preview has one line of room there (${JSON.stringify(at)})`);
  const room = at.height;

  // Focus moves to the file tree: the caret is not shown, so its room closes.
  await click('.nav-files-container');
  await sleep(200);
  at = await pdfLine();
  check(!at.focused && at.head === 6, `a click in the file tree takes the focus out of the editor, the selection stays (${JSON.stringify(at)})`);
  check(at.shown.length === 0 && at.marked === 0 && at.height === rest.height, `unfocused, no buffer beside the PDF takes room, as with the caret elsewhere (${JSON.stringify(at)})`);

  // A click back in puts the caret beside the PDF again; then Reading view.
  await click('.cm-content > .cm-line:first-child');
  await press('End'); await press('ArrowRight'); await sleep(150);
  at = await pdfLine();
  check(at.focused && at.shown.length === 1 && at.height === room, `back in the editor, the caret before the PDF has its room again (${JSON.stringify(at)})`);
  await chord('e');
  check(await wait(() => run(() => ws.active.mode === 'reading')), 'Ctrl+E switches to Reading view');
  await sleep(250);
  at = await pdfLine();
  check(at.mode === 'reading' && at.shown.length === 0 && at.marked === 0, `Reading view, switched to with the caret beside the PDF: no buffer takes room (${JSON.stringify(at)})`);
  const readingRest = at;

  // Back to Live Preview (the editor takes the focus, with the caret where it was).
  await chord('e');
  check(await wait(() => run(() => ws.active.mode === 'live')), 'Ctrl+E switches back to Live Preview');
  await sleep(250);
  at = await pdfLine();
  check(at.focused && at.head === 6 && at.shown.length === 1 && at.height === room, `back in Live Preview, focused, the caret before the PDF has its room (${JSON.stringify(at)})`);
  await type('K');
  check(await doc() === 'intro\nK![[Doc.pdf]]\nafter', `and a typed key lands there (${JSON.stringify(await doc())})`);
  await chord('z'); await sleep(150);
  check(await doc() === 'intro\n![[Doc.pdf]]\nafter', 'Ctrl+Z takes it out again');

  // Reading view opened on a note that starts with a PDF (its selection is at 0, the PDF's start).
  await run(() => ws.setMode('reading'));
  await open('Lead PDF.md', '![[Doc.pdf]]\nafter', 250);
  check(await wait(() => run(() => ws.active.path === 'Lead PDF.md' && ws.active.mode === 'reading' && !!document.querySelector('.cm-content .pdf-embed'))), 'a note starting with a PDF opens in Reading view');
  await sleep(250);
  at = await pdfLine();
  check(at.head === 0 && at.shown.length === 0 && at.marked === 0 && at.top <= readingRest.top, `Reading view on a note that starts with a PDF: no room above it (${JSON.stringify(at)})`);
  await run(() => ws.setMode('live'));

  // Scrolled far away from the caret and back: the embed line is drawn again, and the caret's room
  // and typed keys are still beside the embed now in the page.
  const filler = Array.from({ length: 400 }, (_, i) => `Line ${i + 1} of the filler.`).join('\n');
  await open('Far PDF.md', `intro\n![[Doc.pdf]]\n${filler}\nend`, 250);
  await run(() => ws.setMode('live'));
  check(await wait(() => run(() => !!document.querySelector('.cm-content .pdf-embed iframe'))), 'the PDF at the top of a long note is drawn');
  await click('.cm-content > .cm-line:first-child');
  await press('End'); await press('ArrowRight'); await sleep(150);
  at = await pdfLine();
  check(at.focused && at.head === 6 && at.shown.length === 1, `the caret before the PDF of the long note has its room (${JSON.stringify(at)})`);
  await run(() => {
    window.farEmbed = document.querySelector('.cm-content .pdf-embed');
    // At each DOM change (after CodeMirror has drawn and put the caret in), the embed beside the
    // caret in the page should carry its class: count the times it didn't.
    window.unmarked = [];
    window.caretWatch = new MutationObserver(() => {
      const e = document.querySelector('.cm-content .pdf-embed');
      if (e && ws.view.hasFocus && ws.view.state.selection.main.head === 6 && !e.classList.contains('is-caret-before')) window.unmarked.push(e === window.farEmbed ? 'old' : 'new');
    });
    window.caretWatch.observe(document.querySelector('.cm-content'), { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    let el = document.querySelector('.cm-content');
    while (el && !(el.scrollHeight > el.clientHeight + 10 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
    window.noteScroller = el;
  });
  // Over the filler text below the PDF (a wheel over the PDF scrolls its viewer).
  const middle = await run(() => { const r = document.querySelector('.cm-scroller').getBoundingClientRect(); return { x: r.x + r.width / 2, y: Math.min(r.bottom, innerHeight) - 40 }; });
  await move(middle);
  for (let i = 0; i < 30; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...middle, deltaX: 0, deltaY: 600 }); await sleep(30); }
  await sleep(300);
  const away = await run(() => ({ top: Math.round(window.noteScroller.scrollTop), scroller: window.noteScroller.className, drawn: document.querySelector('.cm-content .pdf-embed') === window.farEmbed }));
  check(away.top > 5000, `wheeled far down the note (${JSON.stringify(away)})`);
  for (let i = 0; i < 40; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...middle, deltaX: 0, deltaY: -600 }); await sleep(30); }
  await sleep(400);
  at = await pdfLine();
  const redrawn = await run(() => document.querySelector('.cm-content .pdf-embed') !== window.farEmbed);
  const unmarked = await run(() => { window.caretWatch.disconnect(); return window.unmarked; });
  check(unmarked.length === 0, `at no DOM change on the way did the embed beside the caret lack its class (${JSON.stringify(unmarked)})`);
  console.log(`(scrolled back: embed element ${redrawn ? 'drawn again' : 'kept'})`);
  check(at.focused && at.head === 6 && at.shown.length === 1 && at.marked === 1, `scrolled back to the top, the caret before the PDF still has its room, on the embed in the page (${JSON.stringify(at)})`);
  await type('Q');
  check((await doc()).startsWith('intro\nQ![[Doc.pdf]]\n'), `and a typed key lands there (${JSON.stringify((await doc()).slice(0, 30))})`);
  await chord('z'); await sleep(150);
});
