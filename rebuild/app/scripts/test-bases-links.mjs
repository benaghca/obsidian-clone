// A Base table draws [[links]] in text properties as links, as Obsidian does: real hover shows the
// link pointer and Ctrl+hover the page preview, a real click opens the note, a click beside the link
// edits the text as written (typed with keys), and the note and .base files keep Obsidian's formats.
// Links are written in the row's note: a relative one opens, creates and previews from there. A
// dirty cell commits when a link is clicked; right-click follows nothing; Tab and Enter follow one.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

const BASE = `filters:
  and:
    - file.inFolder("Jobs")
views:
  - type: table
    name: Table
    order:
      - file.name
      - owner
    sort:
      - property: file.name
        direction: ASC
`;
const files = {
  'Crew/Ivo Brandt.md': 'Ivo runs the field team.\n',
  'Crew/Ada Park.md': 'Ada keeps the books.\n',
  'Jobs/Alpha.md': '---\nowner: "[[Ivo Brandt]]"\n---\nAlpha\n',
  'Jobs/Beta.md': '---\nowner: "[[Nobody Yet]]"\n---\nBeta\n',
  'Jobs/Gamma.md': '---\nowner: plain words\n---\nGamma\n',
  'Jobs/Delta.md': '---\nowner: "Lead [[Ivo Brandt|Ivo]] with [[Ada Park]]"\n---\nDelta\n',
  'Jobs/Echo.md': '---\nowner: "[[./Owner]]"\n---\nEcho\n',
  'Owner.md': 'Root owner note.\n',
  'Jobs.base': BASE,
};

await withBrowser(async ({ send, run, press, click, move, point, check }) => {
  const wait = async (test, label, ms = 3000) => { for (let t = 0; t < ms; t += 20) { if (await test()) return; await sleep(20); } assert.fail(label); };
  const readFile = path => run(async p => { const { api } = await import('/src/api.ts'); return api.readNote(p); }, path);
  await run(async files => {
    const { api } = await import('/src/api.ts');
    for (const [p, s] of Object.entries(files)) await api.createNote(p, s);
    await ws.vault.refreshFiles(); await ws.vault.refreshLinks();
  }, files);
  const openBase = async () => {
    await run(() => ws.open('Jobs.base'));
    await wait(() => run(() => /^[56] results$/.test(document.querySelector('.bases-count')?.textContent ?? '') && !!document.querySelector('.bases-table tr[data-path="Jobs/Alpha.md"]')), `base rendered (${JSON.stringify(await run(() => [ws.active.path, document.querySelector('.bases-count')?.textContent, document.querySelector('.bases-notice')?.textContent]))})`, 15000);
  };
  await openBase();
  check(await run(() => document.querySelector('.bases-count').textContent === '5 results'), 'the base lists the five jobs');
  const key = async ch => { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); };
  const typeKeys = async text => { for (const ch of text) await key(ch); await sleep(40); };
  const cell = name => `.bases-table tr[data-path="Jobs/${name}.md"] td[data-property="owner"]`;
  const shown = name => run(sel => { const td = document.querySelector(sel); const seen = [...td.querySelectorAll('.bases-link-text, .property-text')].filter(e => getComputedStyle(e).display !== 'none' && getComputedStyle(e).opacity !== '0' && e.getBoundingClientRect().width > 0); return { text: seen.map(e => e.innerText).join('').trim(), links: [...td.querySelectorAll('.internal-link')].map(a => [a.textContent, a.dataset.href, a.classList.contains('is-unresolved')]) }; }, cell(name));

  // ---- drawn as links, not raw text
  let alpha = await shown('Alpha');
  assert.deepEqual(alpha, { text: 'Ivo Brandt', links: [['Ivo Brandt', 'Ivo Brandt', false]] }, JSON.stringify(alpha));
  check(true, 'owner "[[Ivo Brandt]]" shows as the link "Ivo Brandt"');
  assert.deepEqual(await shown('Beta'), { text: 'Nobody Yet', links: [['Nobody Yet', 'Nobody Yet', true]] });
  check(true, 'a link to a missing note shows faded (unresolved)');
  assert.deepEqual(await shown('Gamma'), { text: 'plain words', links: [] });
  check(true, 'plain text stays plain');
  assert.deepEqual(await shown('Delta'), { text: 'Lead Ivo with Ada Park', links: [['Ivo', 'Ivo Brandt', false], ['Ada Park', 'Ada Park', false]] });
  check(true, 'text around links stays, an alias shows as the link text');
  check(await run(() => [...document.querySelectorAll('.bases-table tbody tr[data-path]')].every(tr => tr.getBoundingClientRect().height === 30)), 'rows keep their 30px height');

  // ---- real hover: the link pointer; Ctrl+hover: the page preview, as editor links do
  const link = `${cell('Alpha')} .internal-link`;
  const at = await point(link);
  await move(at);
  check(await run(sel => { const el = document.querySelector(sel); return el.matches(':hover') && getComputedStyle(el).cursor === 'pointer'; }, link), 'hovering the link shows the link pointer');
  await sleep(450);
  check(await run(() => document.querySelectorAll('.hover-popover').length) === 0, 'a plain hover opens no preview (as in the editor)');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + 1, y: at.y, modifiers: 2 });
  await wait(() => run(() => document.querySelector('.hover-popover')?.textContent.includes('Ivo runs the field team')), 'Ctrl+hover previews the note', 2000);
  check(true, 'Ctrl+hover on the link shows the page preview of Ivo Brandt');
  await move({ x: 5, y: 900 });
  await wait(() => run(() => !document.querySelector('.hover-popover')), 'preview closes when the pointer leaves');

  // ---- real click opens the note
  await click(link);
  await wait(() => run(() => ws.active.path === 'Crew/Ivo Brandt.md'), 'click opens the linked note');
  check(true, 'clicking the link opens Crew/Ivo Brandt.md');
  await openBase();
  await click(`${cell('Beta')} .internal-link`);
  await wait(() => run(() => ws.active.path === 'Nobody Yet.md'), 'click on a missing link creates the note');
  check(true, 'clicking a link to a missing note creates and opens it, as wikilinks do');
  await openBase();
  check(await run(sel => !document.querySelector(sel + ' .internal-link.is-unresolved'), cell('Beta')), 'the created note resolves the link');

  // ---- a click beside the link edits the text as written; typed keys change it
  const box = await run(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.right - 6, y: r.y + r.height / 2 }; }, cell('Alpha'));
  await click(box);
  await sleep(80);
  check(await run(sel => { const f = document.querySelector(sel + ' .property-text'); return document.activeElement === f && f.getBoundingClientRect().width > 20 && f.textContent === '[[Ivo Brandt]]'; }, cell('Alpha')), 'a click beside the link edits the raw text [[Ivo Brandt]]');
  check(await run(sel => getComputedStyle(document.querySelector(sel + ' .bases-link-text')).display === 'none', cell('Alpha')), 'only the raw text shows while editing');
  for (const ch of ' x') { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); }
  await press('Enter');
  await wait(async () => (await readFile('Jobs/Alpha.md')).includes('[[Ivo Brandt]] x'), 'typed text is saved');
  assert.equal(await readFile('Jobs/Alpha.md'), '---\nowner: "[[Ivo Brandt]] x"\n---\nAlpha\n');
  check(true, 'typing " x" + Enter writes owner: "[[Ivo Brandt]] x" (Markdown link syntax, quoted YAML)');
  await wait(async () => (await shown('Alpha')).text === 'Ivo Brandt x', 'cell redrawn');
  assert.deepEqual((await shown('Alpha')).links, [['Ivo Brandt', 'Ivo Brandt', false]]);
  check(true, 'after editing, the cell shows the link again with the typed text');
  const blank = name => run(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.right - 6, y: r.y + r.height / 2 }; }, cell(name));
  const ctrlHover = async p => { await move({ x: 5, y: 900 }); await sleep(250); await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p, modifiers: 2 }); await sleep(700); };

  // ---- a relative link is written in the row's note (Jobs/Echo.md), not the base at the vault root
  const echo = `${cell('Echo')} .internal-link`;
  assert.deepEqual(await shown('Echo'), { text: './Owner', links: [['./Owner', './Owner', true]] });
  check(true, '[[./Owner]] in Jobs/Echo.md is faded: Jobs/Owner.md is missing (Owner.md at the root does not count)');
  await ctrlHover(await point(echo));
  check(await run(() => ![...document.querySelectorAll('.hover-popover')].some(p => p.textContent.includes('Root owner note'))), 'Ctrl+hover on it does not preview the root Owner.md');
  await move({ x: 5, y: 900 });
  await click(echo);
  await wait(() => run(() => ws.active.path === 'Jobs/Owner.md'), `click creates Jobs/Owner.md beside the row's note (opened ${await run(() => ws.active.path)})`);
  check(await run(() => ws.vault.notes.some(n => n.path === 'Jobs/Owner.md')), 'clicking it creates and opens Jobs/Owner.md, beside the row note');
  assert.equal(await readFile('Owner.md'), 'Root owner note.\n');
  check(true, 'the root Owner.md is not opened or changed');
  await sleep(150);
  await typeKeys('Owner beside the jobs.');
  await wait(async () => (await readFile('Jobs/Owner.md')).includes('Owner beside the jobs.'), 'typed text saved in Jobs/Owner.md', 5000);
  await openBase();
  assert.deepEqual((await shown('Echo')).links, [['./Owner', './Owner', false]]);
  check(true, 'the link now resolves');
  await ctrlHover(await point(echo));
  await wait(() => run(() => document.querySelector('.hover-popover')?.textContent.includes('Owner beside the jobs')), 'Ctrl+hover previews Jobs/Owner.md', 2000);
  check(await run(() => !document.querySelector('.hover-popover').textContent.includes('Root owner note')), 'Ctrl+hover previews Jobs/Owner.md, the note beside the row');
  await move({ x: 5, y: 900 });
  await wait(() => run(() => !document.querySelector('.hover-popover')), 'preview closes');

  // ---- a dirty cell, then a click on a link in another row: the edit is written, the link followed
  await click(await blank('Gamma'));
  await sleep(60);
  check(await run(sel => document.activeElement === document.querySelector(sel + ' .property-text'), cell('Gamma')), 'a click in the plain cell edits it');
  await typeKeys(' edited');
  await click(link);
  await wait(() => run(() => ws.active.path === 'Crew/Ivo Brandt.md'), 'click from a dirty cell follows the link');
  await wait(async () => (await readFile('Jobs/Gamma.md')).includes('owner: plain words edited'), 'the dirty cell is written');
  assert.equal(await readFile('Jobs/Gamma.md'), '---\nowner: plain words edited\n---\nGamma\n');
  check(true, 'a link clicked while another cell is dirty writes that cell and opens the note');

  // ---- right-click: on a link, follows nothing and edits nothing (a dirty cell is still written);
  // beside a link, does not start editing
  await openBase();
  await click(await blank('Gamma'));
  await typeKeys(' 2');
  const rightClick = async p => { await move(p); for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...p, button: 'right', clickCount: 1 }); await sleep(150); await press('Escape'); await sleep(60); };
  await rightClick(await point(link));
  check(await run(() => ws.active.type === 'base'), 'right-clicking a link does not follow it');
  await wait(async () => (await readFile('Jobs/Gamma.md')).includes('plain words edited 2'), 'right-click elsewhere writes the dirty cell');
  check(true, 'right-clicking a link while a cell is dirty writes that cell');
  await rightClick(await blank('Alpha'));
  check(await run(sel => !document.querySelector(sel + ' .property-value').classList.contains('is-editing') && document.activeElement !== document.querySelector(sel + ' .property-text'), cell('Alpha')), 'right-clicking beside a link does not start editing');
  check(await run(sel => getComputedStyle(document.querySelector(sel + ' .bases-link-text')).display !== 'none', cell('Alpha')), 'and the links stay drawn');

  // ---- the cell's own background, outside its value: only a primary press edits. The value fills
  // the cell in this layout; narrowed here, the cell shows beside it, as it does when a value is
  // narrower than its cell. Each check is made right after the press, before anything else.
  await openBase();
  const background = () => run(sel => {
    const td = document.querySelector(sel), r = td.getBoundingClientRect();
    td.querySelector('.property-value').style.width = '60%';
    for (let dx = 1; dx < 12; dx++) for (const [x, y] of [[r.right - dx, r.top + r.height / 2], [r.left + dx, r.top + r.height / 2]])
      if (document.elementFromPoint(x, y) === td) return { x, y };
    return null;
  }, cell('Alpha'));
  const notEditing = () => run(sel => !document.querySelector(sel + ' .property-value').classList.contains('is-editing') && document.activeElement !== document.querySelector(sel + ' .property-text'), cell('Alpha'));
  for (const button of ['right', 'middle']) {
    const spot = await background();
    check(!!spot, `the Alpha cell shows its own background (${JSON.stringify(spot)})`);
    await move(spot);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...spot, button, clickCount: 1 });
    await sleep(150);
    check(await notEditing(), `${button}-clicking the cell background does not start editing`);
    check(await run(() => ws.active.type === 'base'), 'and opens nothing');
    await press('Escape');
    await sleep(100);
  }
  const spot = await background();
  await click(spot);
  await sleep(80);
  check(await run(sel => document.activeElement === document.querySelector(sel + ' .property-text'), cell('Alpha')), 'a primary click on the cell background edits the text');
  await press('Escape');
  await run(sel => document.querySelector(sel + ' .property-value')?.style.removeProperty('width'), cell('Alpha'));

  // ---- keyboard: from the Base view's own focus stop, Tab walks into the rows and reaches the
  // link, which is drawn while it has focus; Enter follows it
  await openBase();
  await run(() => document.querySelector('.bases-view').focus());
  let reached = false, seen = [];
  for (let i = 0; i < 30 && !reached; i++) {
    await press('Tab');
    await sleep(40);
    const at = await run(sel => { const a = document.activeElement; return { link: a === document.querySelector(sel), what: a ? `${a.tagName}.${a.className}` : 'none' }; }, link);
    reached = at.link; seen.push(at.what);
  }
  check(reached, `Tab reaches the link (${seen.length} presses: ${seen.join(' > ')})`);
  check(await run(sel => { const a = document.querySelector(sel); return a.getBoundingClientRect().width > 0 && getComputedStyle(a.parentElement).display !== 'none' && a.matches(':focus-visible') && getComputedStyle(a).outlineStyle === 'solid'; }, link), 'the focused link is drawn, with a focus ring');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await wait(() => run(() => ws.active.path === 'Crew/Ivo Brandt.md'), 'Enter on the focused link opens the note');
  check(true, 'Enter on the focused link opens Crew/Ivo Brandt.md');

  assert.equal(await readFile('Jobs.base'), BASE);
  check(true, 'the .base file is untouched');
});
console.log('test-bases-links: all passed');
