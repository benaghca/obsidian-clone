// PDF frames: the PDF view and PDF embeds in notes. The frame is attached only after the bytes
// load, it shows a blob URL, a bad file never gets a frame, and the embed's hover edit button works.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ run, move, click, press, open, check }) => {
  const until = async (fn, label, tries = 60) => {
    for (let i = 0; i < tries; i++) { const v = await fn(); if (v) return v; await sleep(50); }
    throw new Error(`timed out: ${label}`);
  };
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const bytes = text => new TextEncoder().encode(text);
    await api.writeFileBytes('Doc.pdf', bytes('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'));
    await api.writeFileBytes('Bad.pdf', bytes('this is not a pdf'));
    await ws.vault.refreshFiles();
  });
  const embed = name => `.cm-content .pdf-embed iframe[title="${name}"]`;
  const frameOf = selector => run(selector => {
    const f = document.querySelector(selector);
    return f && { src: f.getAttribute('src'), connected: f.isConnected, sandbox: f.getAttribute('sandbox') };
  }, selector);

  // ----- an embed in a note -----
  await open('Note.md', 'Intro\n\n![[Doc.pdf]]\n\n![[Bad.pdf]]\n\nAfter\n');
  await run(() => { ws.setMode('live'); ws.view.focus(); ws.view.dispatch({ selection: { anchor: 0 } }); });
  const f = await until(() => frameOf(embed('Doc.pdf')), 'the embed shows its PDF');
  check(f.src?.startsWith('blob:'), 'the embed frame shows a blob URL');
  check(f.sandbox === null, 'the PDF frame keeps no sandbox attribute, as before');
  check(await run(() => !!document.querySelector('.cm-content .pdf-embed.is-loaded')), 'the loaded embed is marked loaded');
  check(await run(() => !document.querySelector('.cm-content iframe[title="Bad.pdf"]')) &&
    await until(() => run(() => document.querySelector('.cm-content .pdf-embed')?.parentElement && [...document.querySelectorAll('.cm-content .pdf-embed')].some(e => /can't be shown/.test(e.textContent))), 'a bad PDF says so'),
    'a file that is not a PDF gets no frame, only a message');

  // ----- hover shows the edit button; clicking it selects the embed source -----
  const actions = `.cm-content .pdf-embed.is-loaded .embed-actions`;
  check(await run(selector => getComputedStyle(document.querySelector(selector)).opacity === '0', actions), 'the edit button is hidden until hover');
  // Once the PDF viewer has loaded, the frame takes the pointer and the note stops seeing :hover over it,
  // so aim at the button's own corner, which sits above the frame.
  const corner = () => run(selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, actions);
  await until(async () => { await move(await corner()); return run(selector => getComputedStyle(document.querySelector(selector)).opacity === '1', actions); }, 'hover shows the edit button', 40);
  check(true, 'hovering the embed shows the edit button');
  await click(await corner());
  check(await until(() => run(() => { const s = ws.view.state.selection.main; return ws.view.state.sliceDoc(s.from, s.to) === 'Doc.pdf'; }), 'edit selects the source'), 'clicking the edit button selects the embed source');

  // ----- the PDF view -----
  await run(() => ws.open('Doc.pdf'));
  const v = await until(() => frameOf('.view-content.pdf-view iframe'), 'the PDF view shows its PDF');
  check(v.src?.startsWith('blob:') && v.connected, 'the view frame shows a blob URL');
  check(await run(() => document.querySelector('.view-content.pdf-view iframe').title === 'Doc'  || document.querySelector('.view-content.pdf-view iframe').title === 'Doc.pdf'), 'the view frame is titled with the file');
  await run(() => ws.open('Bad.pdf'));
  await until(() => run(() => /can't be shown/.test(document.querySelector('.view-content.pdf-view')?.textContent ?? '') && !document.querySelector('.view-content.pdf-view iframe')), 'a bad PDF in the view shows a message and no frame');
  check(true, 'a bad PDF in the view gets no frame');
  await run(() => ws.open('Doc.pdf'));
  await until(() => frameOf('.view-content.pdf-view iframe'), 'the view recovers');
  await press('Escape');
  check(await run(() => document.querySelectorAll('iframe').length === document.querySelectorAll('.pdf-view iframe, .pdf-embed iframe').length), 'no frame exists outside the PDF view and embeds');
});
