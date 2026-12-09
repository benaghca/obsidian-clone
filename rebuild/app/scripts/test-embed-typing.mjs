// Typing inside a rendered embed's source: the caret is in `![[...]]` while the embed is drawn as a
// widget (a missing PDF, a PDF, an image). Keys land where the caret is, in order, including
// `|300`. Keys typed on straight after a PDF embed is completed stay in the note, whatever the PDF:
// one written while typing waits, in its box, for a click, as its viewer may open a dialog that takes
// the focus. Native key input into the real editor against the in-memory mock vault.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

// A one-page PDF the viewer can read (a catalog, a page, a line of text), and its objects.
const OBJECTS = `1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 47>>stream
BT /F1 36 Tf 20 100 Td (HELLO PDF) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
`;
const hex = '0123456789abcdef'.repeat(4);
const PDFS = {
  'Doc.pdf': `%PDF-1.4\n${OBJECTS}trailer<</Root 1 0 R>>\n%%EOF\n`,
  // Readable and not encrypted, but a comment says /Encrypt.
  'Remark.pdf': `%PDF-1.4\n% this file is not /Encrypt -ed\n${OBJECTS}trailer<</Root 1 0 R>>\n%%EOF\n`,
  // A header and nothing else.
  'Bad.pdf': '%PDF-1.4\n%%EOF\n',
  // A normal header and trailer, and a catalog whose page tree is missing.
  'Broken.pdf': `%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n`,
  // Encrypted, its key spelled with a name escape (/Encr#79pt is /Encrypt); the viewer cannot open it.
  'Locked.pdf': `%PDF-1.4\n${OBJECTS}6 0 obj<</Filter/Standard/V 1/R 2/Length 40/O<${hex}>/U<${hex}>/P -4>>endobj\ntrailer<</Root 1 0 R/Encr#79pt 6 0 R/ID[<${hex.slice(0, 32)}><${hex.slice(0, 32)}>]>>\n%%EOF\n`,
};

await withBrowser(async ({ send, run, press, click, check, open }) => {
  await run(async pdfs => {
    const { api } = await import('/src/api.ts');
    for (const [path, text] of Object.entries(pdfs)) await api.createNote(path, text);
    await api.createNote('Pic.png', 'png 40x30 #3a7'); await ws.vault.refreshFiles();
  }, PDFS);
  await open('Typing.md', 'intro\n', 250);
  await run(() => { ws.setMode('live'); });
  await click('.cm-line:first-child');
  await sleep(150);

  const doc = () => run(() => ws.view.state.doc.toString());
  const state = async () => {
    const [d, h] = await run(() => [ws.view.state.doc.toString(), ws.view.state.selection.main.head]);
    return d.slice(0, h) + '|' + d.slice(h);
  };
  // Setup only: the document and a caret on the first line. Everything after it is keys.
  const reset = async text => {
    await run(text => {
      ws.view.dispatch({ changes: { from: 0, to: ws.view.state.doc.length, insert: text }, selection: { anchor: 0 } });
      ws.view.focus();
    }, text);
    await sleep(120);
    assert.ok(await run(() => ws.view.hasFocus), `editor has focus (active: ${await run(() => document.activeElement?.outerHTML.slice(0, 120))})`);
  };
  const type = async text => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      await sleep(15);
    }
    await sleep(120);
  };
  // Keys only: the last line's start, then back over its line break.
  const toEmbedEnd = async () => { await press('End', 2); await press('Home'); await press('ArrowLeft'); await sleep(60); };
  const count = sel => run(sel => document.querySelectorAll(sel).length, sel);
  const wait = async (sel, ms = 3000) => { for (let t = 0; t < ms; t += 40) { if (await count(sel)) return true; await sleep(40); } return false; };
  const is = async (want, message) => {
    const got = await state();
    assert.equal(got, want, `${message} (got ${JSON.stringify(got)})`);
    console.log('PASS', message);
  };

  // ---- a missing PDF: End, ArrowLeft x2 puts the caret before `]]`
  await reset('intro\n![[Nope.pdf]]\nafter');
  check(await wait('.cm-content .internal-embed.mod-empty'), 'a missing PDF embed is drawn as its box');
  await toEmbedEnd();
  await is('intro\n![[Nope.pdf]]|\nafter', 'Ctrl+End, Home, ArrowLeft put the caret at the end of the embed line');
  await press('ArrowLeft'); await press('ArrowLeft');
  await is('intro\n![[Nope.pdf|]]\nafter', 'two ArrowLefts put the caret before ]]');
  await type('|3');
  await is('intro\n![[Nope.pdf|3|]]\nafter', 'typing |3 before ]] of a missing PDF embed lands there, in order');
  check(await count('.cm-content .internal-embed') === 0, 'the source shows while the caret is in it');
  await press('ArrowDown');
  check(await wait('.cm-content .internal-embed.mod-empty'), 'the embed is drawn again once the caret leaves');

  // ---- a PDF: the edit button selects the name, ArrowRight goes to its end
  await reset('intro\n![[Doc.pdf]]\nafter');
  check(await wait('.cm-content .pdf-embed iframe'), 'a PDF embed is drawn with its frame');
  const button = '.cm-content .pdf-embed .embed-action[aria-label="Edit this block"]';
  const opacity = () => run(sel => Number(getComputedStyle(document.querySelector(sel).closest('.embed-actions')).opacity), button);
  const editAt = await run(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, button);
  // The edit button is hidden until the pointer is over it (top right of the embed).
  check(await opacity() === 0, 'the PDF edit button is hidden before hover');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...editAt });
  await sleep(250);
  check(await opacity() === 1, 'hovering the PDF shows its edit button');
  await click(editAt);
  await sleep(120);
  check((await run(() => { const s = ws.view.state.selection.main; return ws.view.state.sliceDoc(s.from, s.to); })) === 'Doc.pdf', 'the edit button selects the embed name');
  await press('Escape');
  await is('intro\n![[Doc.pdf]]|\nafter', 'Esc after the edit button puts the caret just past the embed');
  check(await wait('.cm-content .pdf-embed iframe'), 'and the PDF is drawn again');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...editAt });
  await sleep(250);
  await click(editAt);
  await sleep(120);
  await press('ArrowRight');
  await is('intro\n![[Doc.pdf|]]\nafter', 'edit button, then ArrowRight puts the caret at the end of the name');
  await type('|300');
  await is('intro\n![[Doc.pdf|300|]]\nafter', 'typing |300 after the edit button lands before ]], in order');

  // ---- typing a new embed: `[[` closes itself, and once the typed name is an existing PDF the
  // embed is drawn; the caret is still inside its source. Written while typing, it waits in its box
  await reset('intro\n');
  await press('ArrowDown');
  await type('![[Doc.pdf');
  await is('intro\n![[Doc.pdf|]]', 'typing ![[Doc.pdf leaves the caret before the closing ]]');
  await type('|300');
  await is('intro\n![[Doc.pdf|300|]]', 'typing |300 once the name is an existing PDF lands before ]], in order');
  await press('Escape');
  await press('ArrowRight'); await press('ArrowRight');
  const box = sel => run(sel => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r ? [Math.round(r.width), Math.round(r.height)] : null; }, sel);
  check(await wait('.cm-content .pdf-embed .pdf-embed-hold') && await count('.cm-content .pdf-embed iframe') === 0, 'the typed PDF is drawn once the caret leaves its source, as a box: no viewer yet');
  const held = await box('.cm-content .pdf-embed .pdf-embed-hold');
  check(held?.[0] === 300 && held?.[1] === 480, `the box is the frame's size: the typed 300px wide, 480px high (${held})`);
  await click('.cm-content .pdf-embed .pdf-embed-show');
  check(await wait('.cm-content .pdf-embed iframe'), 'clicking "Show PDF" loads it in the viewer');
  const framed = await box('.cm-content .pdf-embed iframe');
  check(framed?.[0] === 300 && framed?.[1] === 480, `in a frame of the same size (${framed})`);

  // ---- accepting the name from the completion list: the caret goes after ]]. Keys typed straight
  // on, without waiting for anything, all land in the note, and nothing takes the focus, whatever
  // the PDF: a readable one, a header only, a catalog whose page tree is missing, an encrypted one
  // whose /Encrypt key is spelled with a name escape. Each waits in its box; "Show PDF" loads it,
  // and for the last three the viewer then opens its dialog, which takes the focus (the check that
  // these files are ones the box has to keep out of the typing).
  const watchFocus = () => run(() => { window.frameTook = false; window.onblur = () => { if (document.activeElement?.tagName === 'IFRAME') window.frameTook = true; }; });
  const steady = ' and the notes go on while it loads';
  for (const [stem, name, dialog] of [['Doc.p', 'Doc.pdf', false], ['Bad.p', 'Bad.pdf', true], ['Broken.p', 'Broken.pdf', true], ['Locked.p', 'Locked.pdf', true]]) {
    await reset('intro\n');
    await press('ArrowDown');
    await type(`![[${stem}`);
    check(await wait('.cm-tooltip-autocomplete'), `link completion opens for ${stem}`);
    await watchFocus();
    await press('Enter');
    await type(steady);
    await sleep(1500);
    await is(`intro\n![[${name}]]${steady}|`, `keys typed straight after completing ![[${name}]] all land in the note, in order`);
    check(!(await run(() => window.frameTook)) && await run(() => ws.view.hasFocus), `nothing took the focus (${name})`);
    check(await count('.cm-content .pdf-embed iframe') === 0 && await run(n => document.querySelector('.cm-content .pdf-embed .pdf-embed-hold')?.textContent.includes(n), name), `${name}, written while typing, waits in its box: no viewer yet`);
    await click('.cm-content .pdf-embed .pdf-embed-show');
    check(await wait('.cm-content .pdf-embed iframe'), `"Show PDF" loads ${name} in the viewer`);
    await sleep(1500);
    check(await run(() => window.frameTook) === dialog, dialog ? `(fixture check) ${name} in the viewer opens its dialog, which takes the focus` : `${name} in the viewer leaves the focus alone`);
    check(await doc() === `intro\n![[${name}]]${steady}`, 'the note is as typed');
  }

  // ---- a PDF already in a note (not written while typing) is drawn at once, whatever its bytes say
  await reset('intro\n![[Remark.pdf]]\n');
  check(await wait('.cm-content .pdf-embed iframe'), 'Remark.pdf (readable, a comment says /Encrypt) is drawn in its frame at once');

  // ---- a click into a PDF just after its frame loads (a fraction of a second: while da0ae36's
  // guard still took focus back) keeps the focus there; keys then go to the PDF, not the note
  await run(() => { window.loadedFrames = new WeakSet(); document.addEventListener('load', e => { if (e.target.tagName === 'IFRAME') window.loadedFrames.add(e.target); }, true); });
  await reset('intro\n![[Doc.pdf]]\n');
  let inside = null;
  for (let t = 0; t < 3000 && !inside; t += 5) {
    inside = await run(() => { const f = document.querySelector('.cm-content .pdf-embed iframe'); if (!f || !window.loadedFrames.has(f)) return null; const r = f.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    if (!inside) await sleep(5);
  }
  check(!!inside, 'the PDF frame loads');
  await click(inside);
  await sleep(800);
  check(await run(() => document.activeElement?.tagName === 'IFRAME' && !ws.view.hasFocus), 'clicking into the PDF just after it loads focuses it, and focus stays there');
  await type('zz');
  check(await doc() === 'intro\n![[Doc.pdf]]\n', 'keys typed then do not land in the note');

  // ---- an image: End, ArrowLeft x2, then the width
  await reset('intro\n![[Pic.png]]\nafter');
  check(await wait('.cm-content .image-embed img, .cm-content img'), 'an image embed is drawn');
  await toEmbedEnd();
  await press('ArrowLeft'); await press('ArrowLeft');
  await is('intro\n![[Pic.png|]]\nafter', 'caret before ]] of an image embed');
  await type('|120');
  await is('intro\n![[Pic.png|120|]]\nafter', 'typing |120 before ]] of an image embed lands there, in order');
  for (let i = 0; i < 3; i++) await press('ArrowRight');
  await is('intro\n![[Pic.png|120]]\n|after', 'ArrowRight leaves the source');
  let width = 0;
  for (let t = 0; t < 3000 && Math.round(width) !== 120; t += 40) { await sleep(40); width = await run(() => document.querySelector('.cm-content .image-embed img')?.getBoundingClientRect().width ?? 0); }
  check(Math.round(width) === 120, `the image is drawn again at the typed width (${width})`);

  // ---- plain links type as before
  await reset('intro\n[[Some note]]\nafter');
  await toEmbedEnd();
  await press('ArrowLeft'); await press('ArrowLeft');
  await type('|x');
  await is('intro\n[[Some note|x|]]\nafter', 'a plain [[link]] still types in place');
  assert.ok((await doc()).includes('[[Some note|x]]'));
});
console.log('test-embed-typing: all passed');
