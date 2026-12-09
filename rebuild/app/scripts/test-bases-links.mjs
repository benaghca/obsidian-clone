// A Base table draws [[links]] in text properties as links, as Obsidian does: real hover shows the
// link pointer and Ctrl+hover the page preview, a real click opens the note, a click beside the link
// edits the text as written (typed with keys), and the note and .base files keep Obsidian's formats.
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
    await wait(() => run(() => document.querySelector('.bases-count')?.textContent === '4 results'), `base rendered (${JSON.stringify(await run(() => [ws.active.path, document.querySelector('.bases-count')?.textContent, document.querySelector('.bases-notice')?.textContent]))})`, 15000);
  };
  await openBase();
  const cell = name => `.bases-table tr[data-path="Jobs/${name}.md"] td[data-property="owner"]`;
  const shown = name => run(sel => { const td = document.querySelector(sel); const seen = [...td.querySelectorAll('.bases-link-text, .property-text')].filter(e => getComputedStyle(e).display !== 'none' && getComputedStyle(e).opacity !== '0' && e.getBoundingClientRect().width > 0); return { text: seen.map(e => e.innerText).join('').trim(), links: [...td.querySelectorAll('.internal-link')].map(a => [a.textContent, a.dataset.href, a.classList.contains('is-unresolved')]) }; }, cell(name));

  // ---- drawn as links, not raw text
  let alpha = await shown('Alpha');
  assert.deepEqual(alpha, { text: 'Ivo Brandt', links: [['Ivo Brandt', 'Crew/Ivo Brandt.md', false]] }, JSON.stringify(alpha));
  check(true, 'owner "[[Ivo Brandt]]" shows as the link "Ivo Brandt"');
  assert.deepEqual(await shown('Beta'), { text: 'Nobody Yet', links: [['Nobody Yet', 'Nobody Yet', true]] });
  check(true, 'a link to a missing note shows faded (unresolved)');
  assert.deepEqual(await shown('Gamma'), { text: 'plain words', links: [] });
  check(true, 'plain text stays plain');
  assert.deepEqual(await shown('Delta'), { text: 'Lead Ivo with Ada Park', links: [['Ivo', 'Crew/Ivo Brandt.md', false], ['Ada Park', 'Crew/Ada Park.md', false]] });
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
  check(await run(() => !document.querySelector('.bases-table .internal-link.is-unresolved')), 'the created note resolves the link');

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
  assert.deepEqual((await shown('Alpha')).links, [['Ivo Brandt', 'Crew/Ivo Brandt.md', false]]);
  check(true, 'after editing, the cell shows the link again with the typed text');
  assert.equal(await readFile('Jobs.base'), BASE);
  check(true, 'the .base file is untouched');
});
console.log('test-bases-links: all passed');
