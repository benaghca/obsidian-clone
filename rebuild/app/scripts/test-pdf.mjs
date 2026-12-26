// PDF frames: the PDF view and PDF embeds. The frame stays detached while the bytes are read, then
// shows a blob URL of the real file; a bad file never gets a frame; the embed's hover edit button works.
import { withBrowser, sleep } from './browser.mjs';

// A valid one-page PDF: the cross-reference table is computed, so Chromium has no reason to repair it.
const onePagePdf = () => {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << >> >>',
    '<< /Length 0 >>\nstream\n\nendstream',
  ];
  let out = '%PDF-1.4\n';
  const at = objects.map((body, i) => { const start = out.length; out += `${i + 1} 0 obj\n${body}\nendobj\n`; return start; });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${at.map(n => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return out;
};

await withBrowser(async ({ send, run, move, click, open, check }) => {
  const until = async (fn, label, tries = 60) => {
    for (let i = 0; i < tries; i++) { const v = await fn(); if (v) return v; await sleep(50); }
    throw new Error(`timed out: ${label}`);
  };
  await run(async (pdf) => {
    const { api } = await import('/src/api.ts');
    const bytes = text => new TextEncoder().encode(text);
    await api.writeFileBytes('Doc.pdf', bytes(pdf));
    await api.writeFileBytes('View.pdf', bytes(pdf));
    await api.writeFileBytes('Bad.pdf', bytes('this is not a pdf'));
    await ws.vault.refreshFiles();
    // Hold the byte read of Doc.pdf and View.pdf until the test lets it go.
    const read = api.readFileBytes;
    window.gates = {};
    api.readFileBytes = path => {
      if (!(path in window.gates)) return read(path);
      return new Promise(resolve => { window.gates[path] = () => resolve(read(path)); });
    };
    window.gates['Doc.pdf'] = null;
    window.gates['View.pdf'] = null;
    // Keep each blob the app makes, to read what a frame was pointed at.
    const make = URL.createObjectURL.bind(URL);
    window.blobs = new Map();
    URL.createObjectURL = blob => { const url = make(blob); window.blobs.set(url, blob); return url; };
  }, onePagePdf());
  const release = path => run(path => window.gates[path]?.(), path);
  const frameOf = selector => run(selector => {
    const f = document.querySelector(selector);
    return f && { src: f.getAttribute('src'), connected: f.isConnected, sandbox: f.getAttribute('sandbox'), title: f.title };
  }, selector);
  const frames = () => run(() => document.querySelectorAll('iframe').length);
  // What the shown blob URL holds: the PDF file's own bytes.
  const blobHolds = url => run(async url => {
    const blob = window.blobs.get(url.split("#")[0]);
    const text = await blob.text();
    return blob.type === 'application/pdf' && text.startsWith('%PDF') && text.includes('/Type /Page ');
  }, url);

  // ----- an embed in a note: no frame while the bytes are read -----
  const text = 'Intro\n\n![[Doc.pdf]]\n\n![[Bad.pdf]]\n\nAfter\n';
  await open('Note.md', text);
  await run(() => { ws.setMode('live'); ws.view.focus(); ws.view.dispatch({ selection: { anchor: 0 } }); });
  await until(() => run(() => document.querySelector('.cm-content .pdf-embed') && window.gates['Doc.pdf'] !== null), 'the embed asks for the bytes');
  await sleep(300);
  check(await frames() === 0 && await run(() => !document.querySelector('.cm-content .pdf-embed.is-loaded')), 'while the read is pending the embed has no frame');
  await release('Doc.pdf');
  const f = await until(() => frameOf('.cm-content .pdf-embed iframe[title="Doc.pdf"]'), 'the embed shows its PDF after the read');
  check(f.src?.startsWith('blob:') && f.connected, 'the embed frame shows a blob URL once the bytes are in');
  check(await blobHolds(f.src), 'the blob holds the PDF file');
  check(f.sandbox === null, 'the PDF frame keeps no sandbox attribute, as before');
  check(await run(() => !!document.querySelector('.cm-content .pdf-embed.is-loaded')), 'the loaded embed is marked loaded');
  await until(() => run(() => [...document.querySelectorAll('.cm-content .pdf-embed')].some(e => /can't be shown/.test(e.textContent))), 'a bad PDF says so');
  check(await run(() => !document.querySelector('.cm-content iframe[title="Bad.pdf"]')), 'a file that is not a PDF gets no frame, only a message');

  // ----- hover shows the edit button; clicking it selects the embed source -----
  const actions = '.cm-content .pdf-embed.is-loaded .embed-actions';
  check(await run(selector => getComputedStyle(document.querySelector(selector)).opacity === '0', actions), 'the edit button is hidden until hover');
  // Once the PDF viewer has loaded, the frame takes the pointer and the note stops seeing :hover over it,
  // so aim at the button's own corner, which sits above the frame.
  const corner = () => run(selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, actions);
  await until(async () => { await move(await corner()); return run(selector => getComputedStyle(document.querySelector(selector)).opacity === '1', actions); }, 'hover shows the edit button', 40);
  check(true, 'hovering the embed shows the edit button');
  await click(await corner());
  check(await until(() => run(() => { const s = ws.view.state.selection.main; return ws.view.state.sliceDoc(s.from, s.to) === 'Doc.pdf'; }), 'edit selects the source'), 'clicking the edit button selects the embed source');
  // Real typing replaces the selected source: "Doc.pdf" becomes "Other.pdf" (a name that never matches a file
  // part-way, so the embed stays in source mode while typing).
  for (const ch of 'Other.pdf') {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
  }
  check(await until(() => run(() => ws.view.state.doc.toString()).then(doc => doc === text.replace('![[Doc.pdf]]', '![[Other.pdf]]')), 'typing changes only the embed source'), 'typing over the selected source writes ![[Other.pdf]] and touches nothing else');

  // ----- the PDF view: no frame while the bytes are read, then a blob frame -----
  await run(() => ws.open('View.pdf'));
  await until(() => run(() => window.gates['View.pdf'] !== null), 'the view asks for the bytes');
  await sleep(300);
  check(await run(() => !document.querySelector('.view-content.pdf-view iframe')), 'while the read is pending the view has no frame');
  await release('View.pdf');
  const v = await until(() => frameOf('.view-content.pdf-view iframe'), 'the PDF view shows its PDF after the read');
  check(v.src?.startsWith('blob:') && v.connected && await blobHolds(v.src), 'the view frame shows a blob URL of the PDF');
  check(v.title === 'View.pdf' || v.title === 'View', 'the view frame is titled with the file');
  await run(() => ws.open('Bad.pdf'));
  await until(() => run(() => /can't be shown/.test(document.querySelector('.view-content.pdf-view')?.textContent ?? '') && !document.querySelector('.view-content.pdf-view iframe')), 'a bad PDF in the view shows a message and no frame');
  check(true, 'a bad PDF in the view gets no frame');
  check(await run(() => document.querySelectorAll('iframe').length === document.querySelectorAll('.pdf-view iframe, .pdf-embed iframe').length), 'no frame exists outside the PDF view and embeds');
});
