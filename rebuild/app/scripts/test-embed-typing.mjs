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
    await api.createNote('Pic.png', 'png 40x30 #3a7'); await api.createNote('Other.md', 'Another note.\n'); await ws.vault.refreshFiles();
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
  // Setup only: the document, as if it had changed on disk, and a caret on the first line. Everything
  // after it is keys.
  const reset = async text => {
    await run(text => {
      ws.view.dispatch({ changes: { from: 0, to: ws.view.state.doc.length, insert: text }, selection: { anchor: 0 }, userEvent: 'external' });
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
  await is('intro\n![[Doc.pdf|]]', 'typing ![[Doc.pdf leaves the caret before the closing ]], which pairing put there (no ] typed)');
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

  // ---- ]] typed by hand. Typing ]] where pairing already put ]] steps over the paired ones; with
  // the paired ]] deleted first, the typed ]] is what makes it an embed. Either way it waits.
  const noFrame = () => run(() => document.querySelectorAll('.pdf-embed iframe').length === 0);
  const boxes = () => run(() => document.querySelectorAll('.pdf-embed .pdf-embed-hold').length);
  const stillTyping = async (want, label, more = steady) => {
    await type(more);
    await sleep(1500);
    await is(want, `${label}: every key lands in the note, in order`);
    check(!(await run(() => window.frameTook)) && await run(() => ws.view.hasFocus), `${label}: nothing took the focus`);
    check(await noFrame(), `${label}: no viewer started`);
  };
  await reset('intro\n');
  await press('ArrowDown');
  await watchFocus();
  await type('![[Broken.pdf]]');
  await is('intro\n![[Broken.pdf]]|', 'typing ]] after the name steps over the paired ]]: one ]], caret after it');
  await stillTyping(`intro\n![[Broken.pdf]]${steady}|`, ']] typed over the paired ]]');
  check(await boxes() === 1, ']] typed over the paired ]]: Broken.pdf waits in its box');
  await reset('intro\n');
  await press('ArrowDown');
  await type('![[Broken.pdf');
  await press('Escape');
  await press('Delete'); await press('Delete');
  await is('intro\n![[Broken.pdf|', 'Delete twice takes the paired ]] away');
  await watchFocus();
  await type(']]');
  await is('intro\n![[Broken.pdf]]|', ']] typed by hand ends the embed');
  await stillTyping(`intro\n![[Broken.pdf]]${steady}|`, ']] typed by hand');
  check(await boxes() === 1, ']] typed by hand: Broken.pdf waits in its box');

  // ---- an embed that a deletion makes: deleting the ` that opens code around it (the deletion
  // leaves no text behind), and deleting a code fence lines above the embed
  await reset('intro\n`![[Broken.pdf]]`\n\nend');
  check(await count('.cm-content .pdf-embed') === 0, '`![[Broken.pdf]]` in code is not an embed');
  await press('End'); await press('ArrowRight');
  await watchFocus();
  await press('Delete');
  await is('intro\n|![[Broken.pdf]]`\n\nend', 'Delete takes the opening ` away');
  await press('End', 2);
  await stillTyping(`intro\n![[Broken.pdf]]\`\n\nend${steady}|`, 'deleting the ` before it');
  check(await boxes() === 1, 'deleting the ` before it: Broken.pdf waits in its box');
  await reset('intro\n```\n\n![[Broken.pdf]]\n\nend');
  check(await count('.cm-content .pdf-embed') === 0, 'an embed after an open code fence is code');
  await press('ArrowDown'); await press('End');
  await watchFocus();
  await press('Backspace'); await press('Backspace'); await press('Backspace');
  await is('intro\n|\n\n![[Broken.pdf]]\n\nend', 'Backspace three times deletes the fence');
  await stillTyping(`intro\n${steady}|\n\n![[Broken.pdf]]\n\nend`, 'deleting a code fence two lines above it');
  check(await boxes() === 1, 'deleting the fence: Broken.pdf waits in its box');
  // Drawn again (Source mode and back), it still waits: the choice is kept with the text.
  await run(() => { ws.setMode('source'); ws.setMode('live'); ws.view.focus(); });
  await sleep(1500);
  check(await boxes() === 1 && await noFrame() && !(await run(() => window.frameTook)), 'drawn again after Source mode, it still waits');

  // ---- typed in Source mode, then back to Live Preview
  await reset('intro\n');
  await run(() => ws.setMode('source'));
  await press('ArrowDown');
  await watchFocus();
  await type('![[Broken.pdf');
  await press('Escape');
  await press('End');
  await type(' in source');
  await run(() => { ws.setMode('live'); ws.view.focus(); });
  await stillTyping(`intro\n![[Broken.pdf]] in source${steady}|`, 'typed in Source mode, then Live Preview');
  check(await boxes() === 1, 'typed in Source mode: Broken.pdf waits in its box in Live Preview');

  // ---- typed in a table cell and in a callout: drawn by the block's painter, it waits all the same
  await reset('intro\n\n| a | b |\n| --- | --- |\n| x | y |\n\nend');
  check(await wait('.cm-content table'), 'the table is drawn');
  await click('.cm-content table tbody td:last-child');
  check(await wait('.cm-content table .cm-table-cell.cm-focused'), 'a click edits the cell');
  await watchFocus();
  await press('End');
  await type(' ![[Broken.pdf');
  // The first Escape closes the [[ menu and keeps the cell; the second leaves it.
  await press('Escape');
  await press('Escape');
  await click('.cm-content .cm-line:last-child');
  await press('End');
  // Leaving the edited cell re-pads the table (S1208 SS), as Tab and Enter do.
  await stillTyping(`intro\n\n| a   | b                 |\n| --- | ----------------- |\n| x   | y ![[Broken.pdf]] |\n\nend${steady}|`, 'typed in a table cell');
  check(await count('.cm-content table .pdf-embed .pdf-embed-hold') === 1, 'typed in a table cell: Broken.pdf waits in its box inside the table');
  await reset('intro\n\n> [!note] Box\n> body\n\nend');
  check(await wait('.cm-content .callout'), 'the callout is drawn');
  await press('ArrowDown'); await press('ArrowDown'); await press('ArrowDown'); await press('End');
  await is('intro\n\n> [!note] Box\n> body|\n\nend', 'the caret at the end of the callout body');
  await watchFocus();
  await type(' ![[Broken.pdf');
  await press('Escape');
  await press('ArrowDown'); await press('ArrowDown'); await press('End');
  await stillTyping(`intro\n\n> [!note] Box\n> body ![[Broken.pdf]]\n\nend${steady}|`, 'typed in a callout');
  check(await count('.cm-content .callout .pdf-embed .pdf-embed-hold') === 1, 'typed in a callout: Broken.pdf waits in its box inside the callout');

  // ---- the box and the frame take the same room, and the box takes Tab and Enter
  const rect = sel => run(sel => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r && { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), r: Math.round(r.right), b: Math.round(r.bottom) }; }, sel);
  for (const [hint, label] of [['|5000', 'wider than the note'], ['|40x30', 'too small for the box']]) {
    await reset('intro\n');
    await press('ArrowDown');
    await type(`![[Doc.pdf${hint}`);
    await press('Escape'); await press('End'); await press('Enter');
    check(await wait('.cm-content .pdf-embed .pdf-embed-hold'), `${hint}: waits in its box`);
    const box = await rect('.cm-content .pdf-embed-hold'), line = await rect('.cm-scroller');
    const name = await rect('.cm-content .pdf-embed-name'), button = await rect('.cm-content .pdf-embed-show');
    const inside = r => r.x >= box.x && r.r <= box.r && r.y >= box.y && r.b <= box.b;
    check(box.w <= line.w && inside(name) && inside(button), `${hint} (${label}): the box fits the note and holds its name and button (${JSON.stringify({ box, line, name, button })})`);
    // Tab in a note indents; in Reading view, where it moves the focus, Tab reaches the button
    await run(() => { ws.setMode('reading'); ws.view.contentDOM.focus(); });
    await sleep(300);
    const shown = await rect('.cm-content .pdf-embed-hold');
    check(!!shown && await noFrame(), `${hint}: in Reading view it still waits`);
    let tabs = 0;
    while (tabs < 4 && !(await run(() => document.activeElement?.classList.contains('pdf-embed-show')))) { await press('Tab'); tabs++; }
    check(await run(() => document.activeElement?.classList.contains('pdf-embed-show')), `${hint}: Tab reaches "Show PDF" (${tabs} presses; focus on ${await run(() => document.activeElement?.outerHTML.slice(0, 80))})`);
    // A whole Enter key, with the character it types, as a keyboard sends it.
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    check(await wait('.cm-content .pdf-embed iframe'), `${hint}: Enter on "Show PDF" loads the viewer`);
    const frame = await rect('.cm-content .pdf-embed iframe');
    check(frame?.w === shown.w && frame?.h === shown.h, `${hint}: the frame has the box's size (${JSON.stringify({ shown, frame })})`);
    check(await doc() === `intro\n![[Doc.pdf${hint}]]\n`, `${hint}: the keys changed nothing in the note`);
    await run(() => ws.setMode('live'));
  }

  // ---- the same note in two panes: typed in one, it waits in both, whatever has the focus, and
  // however long the file takes to read
  await reset('intro\n');
  await run(() => ws.split());
  await sleep(400);
  const panes = () => run(() => [...document.querySelectorAll('.cm-editor')].filter(e => e.closest('.workspace-split.mod-root') && e.getBoundingClientRect().width > 0).map(e => { const r = e.querySelector('.cm-content').getBoundingClientRect(); return { x: r.x + 20, y: r.y + 8 }; }).sort((a, b) => a.x - b.x));
  let [left, right] = await panes();
  check(!!left && !!right, 'two panes show the note');
  await click(left);
  await press('ArrowDown');
  await type('![[Broken.p');
  check(await wait('.cm-tooltip-autocomplete'), 'link completion opens in the left pane');
  await watchFocus();
  await press('Enter');
  await stillTyping(`intro\n![[Broken.pdf]]${steady}|`, 'two panes of the note');
  check(await boxes() === 2, 'two panes of the note: Broken.pdf waits in its box in both');
  // The right pane shows another note; reads take 1.5 s. Completing an embed, clicking into the
  // other pane and back, and typing on: when the bytes come, the embed still waits.
  await click(right);
  await run(() => ws.open('Other.md'));
  await sleep(300);
  [left, right] = await panes();
  await click(left);
  await reset('intro\n');
  await run(async () => { const { api } = await import('/src/api.ts'); window.fastRead ??= api.readFileBytes; window.reads = {}; api.readFileBytes = p => { window.reads[p] = (window.reads[p] ?? 0) + 1; return new Promise(r => setTimeout(r, 1500)).then(() => window.fastRead(p)); }; });
  await press('ArrowDown');
  await type('![[Locked.p');
  check(await wait('.cm-tooltip-autocomplete'), 'link completion opens for Locked.p');
  await watchFocus();
  await press('Enter');
  await click(right);
  check(await run(() => !ws.view.state.doc.toString().includes('Locked')), 'a click moves the focus to the other note');
  await click(left);
  await press('ArrowDown'); await press('End');
  await stillTyping(`intro\n![[Locked.pdf]]${steady}|`, 'a slow read with the focus away and back', steady);
  await sleep(1000);
  check(await boxes() === 1 && await noFrame() && !(await run(() => window.frameTook)), 'a slow read with the focus away and back: Locked.pdf waits in its box, and still nothing took the focus');
  check(await run(() => !window.reads['Locked.pdf']), `while it waits, Locked.pdf is not read at all (${JSON.stringify(await run(() => window.reads))})`);
  await click('.cm-content .pdf-embed .pdf-embed-show');
  check(await wait('.cm-content .pdf-embed iframe', 4000) && await run(() => window.reads['Locked.pdf'] === 1), '"Show PDF" reads it once and starts the viewer');
  await run(async () => { const { api } = await import('/src/api.ts'); api.readFileBytes = window.fastRead; });
  await run(() => { const other = ws.groups().find(g => g.tabs.some(t => t.path === 'Other.md')); if (other) ws.closeTabs(other.tabs); });
  await sleep(300);
  check(await run(() => ws.groups().length === 1 && ws.active.path === 'Typing.md'), 'back to one pane');

  // ---- a split opened after the embed was written: the new pane starts with the note's waiting
  // embeds, so it waits there too (the order the split above did not cover)
  // A real click on an element, scrolled into view first (two 480px boxes can push one off screen).
  const clickOn = async sel => { await run(sel => document.querySelector(sel).scrollIntoView({ block: 'center' }), sel); await sleep(100); await click(sel); };
  // The "Show PDF" of the waiting embed of `name` (inside `within`), by the name its box shows.
  const showOf = async (name, within = '.cm-content') => {
    await run((name, within) => {
      document.querySelectorAll('[data-test-show]').forEach(el => el.removeAttribute('data-test-show'));
      const box = [...document.querySelectorAll(`${within} .pdf-embed-hold`)].find(b => b.querySelector('.pdf-embed-name')?.textContent === name);
      box?.querySelector('.pdf-embed-show')?.setAttribute('data-test-show', '');
    }, name, within);
    return '[data-test-show]';
  };
  const waitsAsBox = name => run(name => [...document.querySelectorAll('.cm-content .pdf-embed-name')].some(n => n.textContent === name), name);
  const closeSplit = async () => {
    await run(() => { const extra = ws.groups().slice(1); for (const g of extra) ws.closeTabs(g.tabs); });
    await sleep(300);
  };
  await reset('intro\n');
  await press('ArrowDown');
  await type('![[Broken.p');
  check(await wait('.cm-tooltip-autocomplete'), 'link completion opens for Broken.p');
  await watchFocus();
  await press('Enter');
  await type(steady);
  check(await wait('.cm-content .pdf-embed .pdf-embed-hold') && await noFrame(), 'Broken.pdf waits in its box in the one pane');
  await run(() => ws.split());
  await sleep(1500);
  check(await boxes() === 2 && await noFrame() && !(await run(() => window.frameTook)), 'a split opened afterwards: Broken.pdf waits in the new pane too, and nothing took the focus');
  [left] = await panes();
  await click(left);
  await press('End', 2);
  await stillTyping(`intro\n![[Broken.pdf]]${steady} more|`, 'typing on after the split', ' more');
  await closeSplit();

  // ---- two embeds pasted together, a readable one and a broken one: showing the first leaves the
  // second waiting, after its source is entered and left, and after Source mode and back
  await reset('intro\n\nend');
  await press('ArrowDown');
  await watchFocus();
  await send('Input.insertText', { text: '![[Doc.pdf]]![[Broken.pdf]]' });
  await press('Escape');
  await press('End', 2);
  check(await wait('.cm-content .pdf-embed .pdf-embed-hold') && await boxes() === 2, 'both pasted embeds wait');
  await clickOn(await showOf('Doc.pdf'));
  check(await wait('.cm-content iframe[title="Doc.pdf"]'), '"Show PDF" on Doc.pdf starts its viewer');
  const brokenWaits = async label => {
    await sleep(1500);
    check(await waitsAsBox('Broken.pdf') && await run(() => !document.querySelector('iframe[title="Broken.pdf"]')) && !(await run(() => window.frameTook)), `${label}: Broken.pdf still waits, and nothing took the focus`);
  };
  await clickOn('.cm-content > .cm-line:last-child');
  await press('ArrowUp'); await press('End'); await press('ArrowLeft');
  check(!(await waitsAsBox('Broken.pdf')) && await run(() => !document.querySelector('iframe[title="Broken.pdf"]')), `the caret in Broken.pdf's source shows the source (${await state()})`);
  await press('ArrowDown');
  await brokenWaits('its source entered and left');
  await run(() => { ws.setMode('source'); ws.setMode('live'); ws.view.focus(); });
  await brokenWaits('Source mode and back');
  check(await wait('.cm-content iframe[title="Doc.pdf"]'), 'Doc.pdf, shown, is drawn in its viewer again');

  // ---- the same for two PDFs typed into one table
  await reset('intro\n\n| a | b |\n| --- | --- |\n| x | y |\n\nend');
  check(await wait('.cm-content table'), 'the table is drawn');
  await click('.cm-content table tbody td:first-child');
  await press('End');
  const cellOf = () => run(() => { const td = document.activeElement?.closest('.cm-table-cell')?.closest('td, th'); return td ? td.cellIndex : -1; });
  await type(' ![[Doc.pdf');
  // Escape closes the [[ menu and keeps the cell (Tab would pick from the menu); Tab then goes to the next cell.
  await press('Escape');
  check(await cellOf() === 0, 'Escape closed the menu and left the caret in the first cell');
  await press('Tab');
  check(await cellOf() === 1, 'Tab then moved to the second cell');
  await press('End');
  await type(' ![[Broken.pdf');
  await press('Escape');
  check(await cellOf() === 1, 'Escape closed the second menu and left the caret in the second cell');
  await press('Escape');
  check(await cellOf() === -1, 'a second Escape left the cell');
  await click('.cm-content > .cm-line:last-child');
  check(await wait('.cm-content table .pdf-embed .pdf-embed-hold') && await count('.cm-content table .pdf-embed .pdf-embed-hold') === 2, 'both PDFs typed into the table wait');
  await clickOn(await showOf('Doc.pdf', '.cm-content table'));
  check(await wait('.cm-content table iframe[title="Doc.pdf"]'), '"Show PDF" on Doc.pdf in the table starts its viewer');
  await click('.cm-content > .cm-line:last-child');
  await run(() => { ws.setMode('source'); ws.setMode('live'); ws.view.focus(); });
  await brokenWaits('the table drawn again');

  // ---- PDFs the user did not write are left alone. Text typed in a table cell beside one (the
  // table draws its other cells again with each key), the table drawn again afterwards, and Enter
  // typed just after one: each is drawn in its viewer, never held
  await reset('intro\n![[Doc.pdf]]\n\n| a | b |\n| --- | --- |\n| ![[Remark.pdf]] | x |\n\nend');
  check(await wait('.cm-content table iframe[title="Remark.pdf"]') && await wait('.cm-content iframe[title="Doc.pdf"]'), 'Doc.pdf and Remark.pdf, in the note already, are in their viewers');
  await clickOn('.cm-content table tbody td:last-child');
  await press('End');
  await type(' more');
  await sleep(1000);
  check(await run(() => !!document.querySelector('.cm-content table iframe[title="Remark.pdf"]')) && await boxes() === 0, 'text typed in the cell beside Remark.pdf: it is drawn in its viewer again with each key, not held');
  await press('Escape');
  await clickOn('.cm-content > .cm-line:last-child');
  await run(() => { ws.setMode('source'); ws.setMode('live'); ws.view.focus(); });
  await sleep(1000);
  check(await wait('.cm-content table iframe[title="Remark.pdf"]') && await boxes() === 0, 'the table drawn again: Remark.pdf is in its viewer, not held');
  await clickOn('.cm-content > .cm-line:first-child');
  // ArrowRight from the end of "intro" onto Doc.pdf's line, and End: ArrowDown passes a line that is
  // only a block-level embed (its widget buffers are hidden, in Live Preview as in Reading view, so
  // the caret has no place beside it on the way).
  await press('End'); await press('ArrowRight'); await press('End');
  await press('Enter');
  await type('after');
  await sleep(1000);
  check((await doc()).startsWith('intro\n![[Doc.pdf]]\nafter') && await run(() => !!document.querySelector('.cm-content iframe[title="Doc.pdf"]')) && await boxes() === 0, `Enter typed just after Doc.pdf: it is drawn in its viewer again, not held (${await state()}; boxes ${await boxes()})`);

  // ---- a Markdown PDF embed with a single-quoted title, ![scan](Broken.pdf 'Scan'): drawn as a PDF,
  // so it waits like any other. Typed into a table cell, and pasted into a callout, with the keys
  // typed straight after it
  await reset('intro\n\n| a | b |\n| --- | --- |\n| x | y |\n\nend');
  check(await wait('.cm-content table'), 'the table is drawn');
  await click('.cm-content table tbody td:last-child');
  check(await wait('.cm-content table .cm-table-cell.cm-focused'), 'a click edits the cell');
  await watchFocus();
  await press('End');
  await type(" ![scan](Broken.pdf 'Scan'");
  await press('Escape');
  await press('End');
  await click('.cm-content > .cm-line:last-child');
  await press('End');
  await stillTyping(`intro\n\n| a   | b                            |\n| --- | ---------------------------- |\n| x   | y ![scan](Broken.pdf 'Scan') |\n\nend${steady}|`, "![scan](Broken.pdf 'Scan') typed in a table cell");
  check(await count('.cm-content table .pdf-embed .pdf-embed-hold') === 1, "![scan](Broken.pdf 'Scan') typed in a table cell: it waits in its box inside the table");
  // Pasted into a cell, then the cell left: the table paints it straight away.
  await reset('intro\n\n| a | b |\n| --- | --- |\n| x | y |\n\nend');
  check(await wait('.cm-content table'), 'the table is drawn');
  await click('.cm-content table tbody td:last-child');
  check(await wait('.cm-content table .cm-table-cell.cm-focused'), 'a click edits the cell');
  await watchFocus();
  await press('End');
  await send('Input.insertText', { text: " ![scan](Broken.pdf 'Scan')" });
  await press('Escape');
  await click('.cm-content > .cm-line:last-child');
  await press('End');
  await stillTyping(`intro\n\n| a   | b                            |\n| --- | ---------------------------- |\n| x   | y ![scan](Broken.pdf 'Scan') |\n\nend${steady}|`, "![scan](Broken.pdf 'Scan') pasted into a table cell");
  check(await count('.cm-content table .pdf-embed .pdf-embed-hold') === 1, "![scan](Broken.pdf 'Scan') pasted into a table cell: it waits in its box inside the table");
  // Pasted at the end of a callout's body with a paragraph after it, the caret ending outside the
  // callout: the callout paints it straight away.
  await reset('intro\n\n> [!note] Box\n> body\n\nend');
  check(await wait('.cm-content .callout'), 'the callout is drawn');
  await press('ArrowDown'); await press('ArrowDown'); await press('ArrowDown'); await press('End');
  await watchFocus();
  await send('Input.insertText', { text: " ![scan](Broken.pdf 'Scan')\n\nafter" });
  await stillTyping(`intro\n\n> [!note] Box\n> body ![scan](Broken.pdf 'Scan')\n\nafter${steady}|\n\nend`, "![scan](Broken.pdf 'Scan') pasted into a callout, with a paragraph after it");
  check(await count('.cm-content .callout .pdf-embed .pdf-embed-hold') === 1, "![scan](Broken.pdf 'Scan') pasted into a callout: it waits in its box inside the callout");

  // ---- a code fence deleted above a table: the PDF it exposes in the table waits
  await reset('intro\n```\n\n| a |\n| --- |\n| ![[Broken.pdf]] |\n\nend');
  check(await count('.cm-content .pdf-embed') === 0 && await count('.cm-content table') === 0, 'a table after an open code fence is code');
  await press('ArrowDown'); await press('End');
  await watchFocus();
  await press('Backspace'); await press('Backspace'); await press('Backspace');
  await stillTyping(`intro\n${steady}|\n\n| a |\n| --- |\n| ![[Broken.pdf]] |\n\nend`, 'deleting a code fence above a table');
  check(await count('.cm-content table .pdf-embed .pdf-embed-hold') === 1, 'deleting a code fence above a table: Broken.pdf waits in its box inside the table');

  // ---- the same source twice in a callout, and once more in code there: the one in the note
  // already is in its viewer, the one written waits; shown, it stays shown when drawn again
  await reset('intro\n\n> [!note] Box\n> `![[Doc.pdf]]` in code\n> ![[Doc.pdf]] saved\n\nend');
  check(await wait('.cm-content .callout iframe[title="Doc.pdf"]'), 'Doc.pdf, in the callout already, is in its viewer');
  for (let i = 0; i < 3; i++) await press('ArrowDown');
  await press('End');
  await send('Input.insertText', { text: '\n> ![[Doc.pdf]]' });
  await press('End', 2);
  await sleep(1000);
  check(await doc() === 'intro\n\n> [!note] Box\n> `![[Doc.pdf]]` in code\n> ![[Doc.pdf]]\n> ![[Doc.pdf]] saved\n\nend', `a second ![[Doc.pdf]] pasted into the callout (${JSON.stringify(await state())})`);
  check(await count('.cm-content .callout iframe[title="Doc.pdf"]') === 1 && await count('.cm-content .callout .pdf-embed-hold') === 1, 'of the two, the one in the note already is in its viewer and the pasted one waits');
  await clickOn(await showOf('Doc.pdf', '.cm-content .callout'));
  check(await wait('.cm-content .callout iframe[title="Doc.pdf"]:nth-of-type(1)') && await count('.cm-content .callout .pdf-embed-hold') === 0, '"Show PDF" starts the pasted one');
  await clickOn('.cm-content > .cm-line:last-child');
  await run(() => { ws.setMode('source'); ws.setMode('live'); ws.view.focus(); });
  await sleep(1500);
  check(await count('.cm-content .callout iframe[title="Doc.pdf"]') === 2 && await count('.cm-content .callout .pdf-embed-hold') === 0, 'drawn again, both are in their viewers: the one shown does not ask again');

  // ---- a PDF in the note already, out of view in a pane until an edit brings it in: drawn there
  // for the first time in that edit, it is in its viewer, not held. A split starts at the top of
  // the note, far above Doc.pdf; text deleted above Doc.pdf in the first pane brings it into the
  // split's view.
  await reset(`intro\n${Array.from({ length: 300 }, (_, i) => `filler ${i}`).join('\n')}\n![[Doc.pdf]]\nend`);
  await press('Home', 2);
  await sleep(300);
  await run(() => ws.split());
  await sleep(1500);
  // Each pane's PDF embeds drawn, left to right.
  const drawnIn = () => run(() => [...document.querySelectorAll('.cm-editor')].filter(e => e.closest('.workspace-split.mod-root') && e.getBoundingClientRect().width > 0).sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x).map(e => [...e.querySelectorAll('.pdf-embed')].map(p => (p.querySelector('iframe') ? 'frame' : p.querySelector('.pdf-embed-hold') ? 'box' : 'none'))));
  check(JSON.stringify((await drawnIn())[1]) === '[]', `a split opened at the top of the note: Doc.pdf, far down, is not drawn there (${JSON.stringify(await drawnIn())})`);
  [left] = await panes();
  await click(left);
  await press('End', 2);
  check(await wait('.cm-content iframe[title="Doc.pdf"]'), 'Ctrl+End in the first pane: Doc.pdf, in the note already, is in its viewer there');
  await press('Home'); await press('ArrowUp');
  await press('Home', 10);
  await press('Backspace');
  await sleep(1500);
  check(await doc() === '![[Doc.pdf]]\nend', `Shift+Ctrl+Home and Backspace delete everything above Doc.pdf (${JSON.stringify(await state()).slice(0, 80)})`);
  check(JSON.stringify(await drawnIn()) === '[["frame"],["frame"]]', `Doc.pdf, brought into the split's view by that edit, is in its viewer there, not held (${JSON.stringify(await drawnIn())})`);
  await closeSplit();

  // ---- a callout whose title opens inline code that its next line closes: the note's parse makes
  // that one code span, while the callout paints its body on its own, where ![[Broken.pdf]] is a PDF.
  // Pasted, with the caret ending after the callout (so the callout paints it straight away), and
  // the keys typed straight after
  await reset('intro\n\n\nend');
  await press('ArrowDown'); await press('ArrowDown');
  await watchFocus();
  await send('Input.insertText', { text: '> [!note] `label\n> ![[Broken.pdf]]`\n\nafter' });
  await stillTyping(`intro\n\n> [!note] \`label\n> ![[Broken.pdf]]\`\n\nafter${steady}|\nend`, 'a callout whose title opens code its next line closes, pasted');
  check(await count('.cm-content .callout .pdf-embed .pdf-embed-hold') === 1, 'Broken.pdf, painted by the callout, waits in its box there');
  await clickOn(await showOf('Broken.pdf', '.cm-content .callout'));
  check(await wait('.cm-content .callout iframe[title="Broken.pdf"]'), '"Show PDF" starts it');
  await sleep(1500);
  await clickOn('.cm-content > .cm-line:last-child');
  await watchFocus();
  await run(() => { ws.setMode('source'); ws.setMode('live'); ws.view.focus(); });
  await sleep(1500);
  check(await count('.cm-content .callout iframe[title="Broken.pdf"]') === 1 && await count('.cm-content .callout .pdf-embed-hold') === 0, 'drawn again, it is in its viewer: once shown it does not ask again');

  // ---- the other way round: a callout line ">     ![[Broken.pdf]]" right under the header. The
  // note's parse sees the paragraph go on, with a PDF in it; the callout paints its body without
  // "> ", where four spaces make code, so it paints no PDF. Delete those spaces, up to the embed
  // (the embed's text is not touched, and to the note's parse nothing changed there), then Live
  // Preview and type on: the callout now paints a PDF, which waits. (Done in Source mode: in Live
  // Preview a saved embed on the caret's line is drawn while the caret is beside it, as in Obsidian,
  // so the caret cannot reach its start without starting it.)
  await reset('intro\n\n> [!note]\n>     ![[Broken.pdf]]\n\nend');
  check(await count('.cm-content .callout') === 1 && await count('.cm-content .callout .pdf-embed') === 0 && await noFrame(), 'saved, the callout paints its indented line as code, with no PDF');
  // Setup: Source mode, the caret just before the embed (as a click there puts it).
  await run(() => { ws.setMode('source'); const d = ws.view.state.doc.toString(); ws.view.dispatch({ selection: { anchor: d.indexOf('![[') } }); ws.view.focus(); });
  await sleep(300);
  for (let i = 0; i < 4; i++) await press('ArrowLeft', 8);
  await press('Backspace');
  await press('ArrowDown'); await press('ArrowDown'); await press('End');
  await is('intro\n\n> [!note]\n> ![[Broken.pdf]]\n\nend|', 'Shift+ArrowLeft four times and Backspace delete the spaces up to the embed');
  await watchFocus();
  await run(() => { ws.setMode('live'); ws.view.focus(); });
  await stillTyping(`intro\n\n> [!note]\n> ![[Broken.pdf]]\n\nend${steady}|`, 'four spaces deleted before an embed in a callout, then Live Preview');
  check(await count('.cm-content .callout .pdf-embed .pdf-embed-hold') === 1, 'Broken.pdf, which the callout now paints, waits in its box there');

  // ---- a PDF waiting in a wide table, scrolled out of sight inside the table (which scrolls
  // sideways), is not on screen: the palette command leaves it until the table is scrolled to it
  // A wide window, so the note (at its readable line length) is narrower than its pane.
  const harnessSize = await run(() => ({ width: innerWidth, height: innerHeight }));
  await send('Emulation.setDeviceMetricsOverride', { width: 2200, height: harnessSize.height, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  const longWord = 'Pneumonoultramicroscopicsilicovolcanoconiosis'.repeat(2);
  await reset('intro\n\n\nend');
  await press('ArrowDown'); await press('ArrowDown');
  await send('Input.insertText', { text: `| a | b |\n| --- | --- |\n| ${longWord} | ![[Broken.pdf]] |\n\nafter` });
  await sleep(1000);
  const tableBox = () => run(() => {
    const box = document.querySelector('.cm-content table .pdf-embed-hold')?.getBoundingClientRect(), table = document.querySelector('.cm-content .cm-table-widget')?.getBoundingClientRect(), note = document.querySelector('.cm-scroller').getBoundingClientRect();
    return box && { box: Math.round(box.left), tableRight: Math.round(table.right), noteRight: Math.round(note.right), win: innerWidth };
  });
  const placed = await tableBox();
  check(!!placed && placed.box > placed.tableRight && placed.box < placed.win, `Broken.pdf waits in the table, scrolled out of the table's sight, inside the window (${JSON.stringify(placed)})`);
  // ---- the keyboard in Live Preview, where Tab indents: the command palette's "Show the waiting
  // PDFs on screen" shows the waiting ones in view at once, as a click on each would; one out of
  // view keeps waiting, and so does one in a folded callout. Not offered in Source mode.
  const palette = async query => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Control', modifiers: 2, windowsVirtualKeyCode: 17 });
    await press('p', 2);
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Control', modifiers: 0, windowsVirtualKeyCode: 17 });
    check(await wait('.mod-command-palette input'), 'Ctrl+P opens the command palette');
    await type(query);
    await sleep(200);
    return run(() => document.querySelector('.mod-command-palette .suggestion-item.is-selected')?.textContent ?? '');
  };
  const COMMAND = 'Show the waiting PDFs on screen';
  // Searched for as "show pdfs" (f4e6181's "Show the PDFs waiting in this note" answers to it too).
  check(!(await palette('show pdfs')).includes(COMMAND), 'with Broken.pdf scrolled away inside the table, the command is not offered');
  await press('Escape');
  const cellAt = await run(() => { const r = document.querySelector('.cm-content .cm-table-widget').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...cellAt, deltaX: 2000, deltaY: 0 });
  await sleep(500);
  check(await run(() => document.querySelector('.cm-content .cm-table-widget').scrollLeft > 0), 'the mouse wheel scrolls the table sideways');
  check((await palette('show pdfs')).includes(COMMAND), 'scrolled into sight, the command is offered for it');
  await press('Escape');
  // Back to the harness's window.
  await send('Emulation.setDeviceMetricsOverride', { ...harnessSize, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  await reset('intro\n');
  await press('ArrowDown');
  await send('Input.insertText', { text: `![[Broken.pdf]]\n${Array.from({ length: 60 }, (_, i) => `filler ${i}`).join('\n')}\n![[Locked.pdf]]` });
  await press('Home', 2);
  await sleep(1000);
  check(await waitsAsBox('Broken.pdf') && await noFrame(), 'pasted Broken.pdf waits at the top, in view');
  await watchFocus();
  check((await palette('show pdfs')).includes(COMMAND), `it offers "${COMMAND}"`);
  await press('Enter');
  check(await wait('.cm-content iframe[title="Broken.pdf"]', 1000), 'Enter runs it: Broken.pdf\'s viewer starts at once');
  await sleep(1500);
  check(await run(() => window.frameTook), 'and Broken.pdf\'s dialog takes the focus, as after a click on "Show PDF" (the user asked for it)');
  await clickOn('.cm-content > .cm-line:first-child');
  await press('End', 2);
  await watchFocus();
  await type(' typed');
  await sleep(1500);
  check(await waitsAsBox('Locked.pdf') && await run(() => !document.querySelector('iframe[title="Locked.pdf"]')) && !(await run(() => window.frameTook)), `Locked.pdf, out of view then, still waits when scrolled to, and nothing took the focus (${JSON.stringify(await run(() => ({ box: [...document.querySelectorAll('.cm-content .pdf-embed-name')].map(n => n.textContent), frames: [...document.querySelectorAll('.cm-content iframe')].map(f => f.title), took: window.frameTook, active: document.activeElement?.tagName })))})`);
  check((await doc()).endsWith('![[Locked.pdf]] typed'), 'keys typed there land in the note');
  await run(() => ws.setMode('source'));
  await sleep(300);
  check(!(await palette('show pdfs')).includes(COMMAND), 'in Source mode it is not offered');
  await press('Escape');
  await run(() => { ws.setMode('live'); ws.view.focus(); });
  await reset('intro\n');
  await press('ArrowDown');
  await send('Input.insertText', { text: '> [!note]- Folded\n> ![[Broken.pdf]]\n\nend' });
  await sleep(1000);
  check(await count('.cm-content .callout.is-collapsed') === 1 && await count('.cm-content .callout .pdf-embed-hold') === 1, 'Broken.pdf pasted into a folded callout waits there, out of sight');
  check(!(await palette('show pdfs')).includes(COMMAND), 'with it folded away, it is not offered');
  await press('Escape');
  await click('.cm-content .callout-title');
  await sleep(500);
  check(await count('.cm-content .callout.is-collapsed') === 0 && await waitsAsBox('Broken.pdf') && await noFrame(), 'unfolded, Broken.pdf still waits in its box');
  // Inside the note's scroller but out of sight in a box that scrolls (a callout made to scroll, as a
  // CSS snippet might), or hidden: not on screen, so not offered.
  await run(() => document.head.append(Object.assign(document.createElement('style'), { id: 'zz-clip', textContent: '.cm-content .callout-content { max-height: 4em; overflow: auto; }' })));
  await reset('intro\n');
  await press('ArrowDown');
  await send('Input.insertText', { text: `> [!note] Long\n${Array.from({ length: 12 }, (_, i) => `> line ${i + 1}\n`).join('')}> ![[Broken.pdf]]\n\nend` });
  await sleep(1000);
  const clipped = await run(() => {
    const box = document.querySelector('.cm-content .callout .pdf-embed-hold')?.getBoundingClientRect(), content = document.querySelector('.cm-content .callout-content').getBoundingClientRect(), note = document.querySelector('.cm-scroller').getBoundingClientRect();
    return box && { top: Math.round(box.top), contentBottom: Math.round(content.bottom), noteBottom: Math.round(note.bottom) };
  });
  check(!!clipped && clipped.top > clipped.contentBottom && clipped.top < clipped.noteBottom, `Broken.pdf waits in a callout that scrolls, below its sight but inside the note's (${JSON.stringify(clipped)})`);
  check(!(await palette('show pdfs')).includes(COMMAND), 'scrolled away inside the callout, it is not offered');
  await press('Escape');
  const calloutAt = await run(() => { const b = document.querySelector('.cm-content .callout-content').getBoundingClientRect(); return { x: Math.round(b.x + 40), y: Math.round(b.y + 10) }; });
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...calloutAt, deltaX: 0, deltaY: 2000 });
  await sleep(500);
  check((await palette('show pdfs')).includes(COMMAND), 'scrolled into sight inside the callout, it is offered');
  await press('Escape');
  await run(() => { document.getElementById('zz-clip').textContent = '.cm-content .callout .pdf-embed { visibility: hidden; }'; ws.view.focus(); });
  await sleep(300);
  check(!(await palette('show pdfs')).includes(COMMAND), 'hidden (visibility: hidden), it is not offered');
  await press('Escape');
  await run(() => { document.getElementById('zz-clip').remove(); ws.view.focus(); });
  await sleep(300);
  check(await waitsAsBox('Broken.pdf') && await noFrame(), 'all the while, Broken.pdf still waits in its box');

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
  const hit = inside && await run(p => { const e = document.elementFromPoint(p.x, p.y); return `${e?.tagName}.${String(e?.className).slice(0, 40)} under ${e?.parentElement?.className?.slice?.(0, 40)}; modals ${document.querySelectorAll('.modal-container, .prompt').length}; vw ${innerWidth}x${innerHeight}`; }, inside);
  await click(inside);
  await sleep(800);
  check(await run(() => document.activeElement?.tagName === 'IFRAME' && !ws.view.hasFocus), `clicking into the PDF just after it loads focuses it, and focus stays there (${JSON.stringify(await run(() => ({ active: document.activeElement?.tagName, cls: document.activeElement?.className?.slice?.(0, 40), editor: ws.view.hasFocus, frames: document.querySelectorAll('.cm-content iframe').length })))}; clicked at ${JSON.stringify(inside)} on ${hit})`);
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

  // ---- a narrow window: the box and the frame stay inside the note, the button inside the box
  await send('Emulation.setDeviceMetricsOverride', { width: 420, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(400);
  await reset('intro\n');
  await press('ArrowDown');
  await type('![[Doc.pdf');
  await press('Escape'); await press('End'); await press('Enter');
  check(await wait('.cm-content .pdf-embed .pdf-embed-hold'), 'narrow: Doc.pdf waits');
  {
    const note = await rect('.cm-content > .cm-line'), box = await rect('.cm-content .pdf-embed-hold'), button = await rect('.cm-content .pdf-embed-show');
    const within = (r, o) => r.x >= o.x - 1 && r.r <= o.r + 1;
    check(note.w < 160, `narrow: the note is narrower than 160px (${note.w})`);
    check(within(box, note) && within(button, box) && button.y >= box.y && button.b <= box.b, `narrow: the box is inside the note and the button inside the box (${JSON.stringify({ note, box, button })})`);
    await click('.cm-content .pdf-embed-show');
    check(await wait('.cm-content iframe[title="Doc.pdf"]'), 'narrow: "Show PDF" starts the viewer');
    const frame = await rect('.cm-content iframe[title="Doc.pdf"]'), after = await rect('.cm-content > .cm-line'), embed = await rect('.cm-content .pdf-embed');
    check(frame.w === box.w && frame.h === box.h, `narrow: in a frame of the box's size (${JSON.stringify({ box, frame, after, embed })})`);
  }
  await send('Emulation.clearDeviceMetricsOverride');
  await sleep(400);

  // ---- typing in a long note: the time each typed key's update takes in the editor (state, the
  // PDF gate, the view), with 20 PDF embeds in the note and with none (".pdx", which the gate does
  // not parse). Reported; the note in paragraphs is checked against a frame.
  const timeTyping = async (text, label) => {
    await reset(text);
    for (let i = 0; i < 40; i++) await press('ArrowDown');
    await press('End');
    await run(() => { window.updateTimes = []; const v = ws.view, u = v.update.bind(v); v.update = (trs) => { const t = performance.now(); u(trs); if (trs.some((tr) => tr.docChanged)) window.updateTimes.push(performance.now() - t); }; });
    await type(' typed into a long note, a key at a time, to time each update');
    const times = await run(() => { const t = window.updateTimes.slice().sort((a, b) => a - b); delete ws.view.update; return t; });
    const at = q => times[Math.min(times.length - 1, Math.floor(q * times.length))].toFixed(2);
    console.log(`INFO ${label}: ${times.length} keys, median ${at(0.5)} ms, 95th percentile ${at(0.95)} ms, slowest ${at(1)} ms`);
    return Number(at(0.5));
  };
  const longNote = (ext, para) => Array.from({ length: 2000 }, (_, i) => (para && i % 5 === 4 ? '' : i % 100 === 51 ? `![[Doc${i}${ext}]]` : `line ${i} with some words`)).join('\n');
  for (const para of [true, false]) {
    const shape = para ? '2000 lines in paragraphs' : 'one 2000-line paragraph';
    const without = await timeTyping(longNote('.pdx', para), `${shape}, no PDF`);
    const withPdf = await timeTyping(longNote('.pdf', para), `${shape}, 20 PDF embeds`);
    // The one-paragraph note is reported only: the editor's own parse of it takes most of a frame already.
    if (para) check(withPdf < 16, `${shape}: a typed key's update with 20 PDF embeds in the note takes under a frame (median ${withPdf} ms, ${without} ms without)`);
  }
});
console.log('test-embed-typing: all passed');
