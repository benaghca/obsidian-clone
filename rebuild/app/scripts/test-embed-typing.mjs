// Typing inside a rendered embed's source: the caret is in `![[...]]` while the embed is drawn as a
// widget (a missing PDF, a PDF, an image). Keys land where the caret is, in order, including
// `|300`. Native key input into the real editor against the in-memory mock vault.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, click, check, open }) => {
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('Doc.pdf', '%PDF-1.4\n%%EOF\n'); await api.createNote('Pic.png', 'png 40x30 #3a7'); await ws.vault.refreshFiles();
  });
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
  // embed is drawn; the caret is still inside its source
  await reset('intro\n');
  await press('ArrowDown');
  await type('![[Doc.pdf');
  await is('intro\n![[Doc.pdf|]]', 'typing ![[Doc.pdf leaves the caret before the closing ]]');
  await type('|300');
  await is('intro\n![[Doc.pdf|300|]]', 'typing |300 once the name is an existing PDF lands before ]], in order');
  await press('Escape');
  await press('ArrowRight'); await press('ArrowRight');
  check(await wait('.cm-content .pdf-embed iframe'), 'the PDF is drawn once the caret leaves its source');
  check(await run(() => document.querySelector('.cm-content .pdf-embed iframe').style.width === '300px'), 'at the typed width, 300px');

  // ---- accepting the name from the completion list: the caret goes after ]] and the PDF loads.
  // Its viewer takes focus as it loads; keys typed straight on, during that, stay in the note.
  await reset('intro\n');
  await press('ArrowDown');
  await type('![[Doc.p');
  check(await wait('.cm-tooltip-autocomplete'), 'link completion opens');
  await run(() => { window.frameTook = false; window.addEventListener('blur', () => { if (document.activeElement?.tagName === 'IFRAME') window.frameTook = true; }); });
  await press('Enter');
  check(await wait('.cm-content .pdf-embed iframe'), 'the completed PDF embed is drawn');
  // Keys typed in the instant the viewer holds focus go to it (Chromium routes them to the frame
  // until it gives up focus): wait for the frame's load and the note getting focus back, then type.
  let back = false;
  for (let t = 0; t < 4000 && !back; t += 40) { await sleep(40); back = await run(() => window.frameTook && ws.view.hasFocus && document.hasFocus()); }
  check(back, 'the note gets focus back from the loading PDF');
  console.log(`(the PDF frame took focus while it loaded: ${await run(() => window.frameTook)})`);
  const steady = ' and the notes go on';
  await type(steady);
  await is(`intro\n![[Doc.pdf]]${steady}|`, 'keys typed after the PDF loads land in the note, in order');
  check(await run(() => ws.view.hasFocus), 'the note keeps focus');

  // ---- a deliberate click into the just-loaded PDF (well under 2 s after it loaded) keeps its focus
  // there; keys go to the PDF, not the note
  await sleep(300);
  const inside = await run(() => { const r = document.querySelector('.cm-content .pdf-embed iframe').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await click(inside);
  await sleep(600);
  check(await run(() => document.activeElement?.tagName === 'IFRAME' && !ws.view.hasFocus), 'clicking into the loaded PDF focuses it, and focus stays there');
  await type('zz');
  check(await doc() === `intro\n![[Doc.pdf]]${steady}`, 'keys typed then do not land in the note');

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
