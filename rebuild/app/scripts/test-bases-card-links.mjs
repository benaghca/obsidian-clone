// [[links]] in text and list properties show as links in a Base's cards, list and Kanban views,
// as they do in the table: a click on the link opens the linked note (resolved from the row's
// note), a click elsewhere on the row still opens the row's note, Ctrl+hover shows the page
// preview, Tab and Enter follow the link, and neither the .base file nor the notes change.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

const BASE = `filters:
  and:
    - file.inFolder("Jobs")
views:
  - type: cards
    name: Cards
    order:
      - file.name
      - owner
      - team
      - status
  - type: list
    name: List
    order:
      - file.name
      - owner
      - team
  - type: kanban
    name: Board
    order:
      - file.name
      - owner
      - team
    groupBy:
      property: status
      direction: ASC
`;
const files = {
  'Crew/Ivo Brandt.md': 'Ivo runs the field team.\n',
  'Crew/Ada Park.md': 'Ada keeps the books.\n',
  'Jobs/Alpha.md': '---\nowner: "[[Ivo Brandt]]"\nteam:\n  - "[[Ada Park]]"\n  - plain\nstatus: todo\n---\nAlpha\n',
  'Jobs/Beta.md': '---\nowner: "[[Nobody Yet]]"\nstatus: todo\n---\nBeta\n',
  'Jobs/Gamma.md': '---\nowner: plain words\nstatus: doing\n---\nGamma\n',
  'Jobs/Delta.md': '---\nowner: "Lead [[Ivo Brandt|Ivo]] with [[Ada Park]]"\nstatus: doing\n---\nDelta\n',
  'Jobs.base': BASE,
};

// Where each view draws a property's value, and what stands for a row there.
const VIEWS = {
  Cards: { row: n => `.bases-card[data-path="Jobs/${n}.md"]`, value: (n, p) => `.bases-card[data-path="Jobs/${n}.md"] .bases-card-value[data-property="${p}"]` },
  List: { row: n => `.bases-list-item[data-path="Jobs/${n}.md"]`, value: (n, p) => `.bases-list-item[data-path="Jobs/${n}.md"] .bases-list-prop[data-property="${p}"]` },
  Board: { row: n => `.bases-kanban-card[data-path="Jobs/${n}.md"]`, value: (n, p) => `.bases-kanban-card[data-path="Jobs/${n}.md"] .bases-kanban-value[data-property="${p}"]` },
};

await withBrowser(async ({ send, run, press, click, move, point, check }) => {
  const wait = async (test, label, ms = 3000) => { for (let t = 0; t < ms; t += 20) { if (await test()) return; await sleep(20); } assert.fail(label); };
  const readFile = path => run(async p => { const { api } = await import('/src/api.ts'); return api.readNote(p); }, path);
  await run(async files => {
    const { api } = await import('/src/api.ts');
    for (const [p, s] of Object.entries(files)) await api.createNote(p, s);
    await ws.vault.refreshFiles(); await ws.vault.refreshLinks();
  }, files);
  const item = title => run(title => { const el = [...document.querySelectorAll('.menu-item')].find(e => e.querySelector('.menu-item-title')?.textContent === title); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, title);
  const show = async name => {
    await run(() => ws.open('Jobs.base'));
    await wait(() => run(() => document.querySelector('.bases-count')?.textContent === '4 results'), 'base rendered', 15000);
    await click('.bases-view-name');
    await wait(async () => !!await item(name), `menu item ${name}`);
    await click(await item(name));
    const kind = { Cards: '.bases-card', List: '.bases-list-item', Board: '.bases-kanban-card' }[name];
    await wait(() => run(kind => document.querySelector('.bases-view')?.getAttribute('aria-busy') !== 'true' && document.querySelectorAll(kind).length === 4, kind), `${name} drawn`, 15000);
    await sleep(400);
  };
  const shown = (view, name, prop = 'owner') => run(sel => { const el = document.querySelector(sel); return { text: el.textContent.trim(), links: [...el.querySelectorAll('a.internal-link')].map(a => [a.textContent, a.dataset.href, a.classList.contains('is-unresolved')]) }; }, VIEWS[view].value(name, prop));
  const active = () => run(() => ws.active.path ?? ws.active.viewFile);

  for (const view of Object.keys(VIEWS)) {
    const v = VIEWS[view];
    await show(view);
    const tag = s => `${view}: ${s}`;

    // ---- drawn as links, not raw text
    assert.deepEqual(await shown(view, 'Alpha'), { text: 'Ivo Brandt', links: [['Ivo Brandt', 'Crew/Ivo Brandt.md', false]] }, tag('Alpha owner'));
    check(true, tag('owner "[[Ivo Brandt]]" shows as the link "Ivo Brandt"'));
    assert.deepEqual(await shown(view, 'Beta'), { text: 'Nobody Yet', links: [['Nobody Yet', 'Nobody Yet', true]] }, tag('Beta owner'));
    check(true, tag('a link to a missing note shows faded (unresolved)'));
    assert.deepEqual(await shown(view, 'Gamma'), { text: 'plain words', links: [] }, tag('Gamma owner'));
    check(true, tag('plain text stays plain'));
    const delta = await shown(view, 'Delta');
    assert.deepEqual(delta, { text: 'Lead Ivo with Ada Park', links: [['Ivo', 'Crew/Ivo Brandt.md', false], ['Ada Park', 'Crew/Ada Park.md', false]] }, tag('Delta owner'));
    check(true, tag('text around links stays, an alias shows as the link text'));
    const team = await shown(view, 'Alpha', 'team');
    assert.ok(team.text.includes('Ada Park') && team.text.includes('plain') && !team.text.includes('[['), tag(`list property ${JSON.stringify(team)}`));
    assert.deepEqual(team.links, [['Ada Park', 'Crew/Ada Park.md', false]], tag('team links'));
    check(true, tag('a list property\'s [[link]] is a link next to its plain item'));
    const heights = await run(sels => sels.map(s => document.querySelector(s).getBoundingClientRect().height), ['Alpha', 'Beta', 'Gamma', 'Delta'].map(v.row));
    assert.ok(heights.every(h => h === heights[0]), tag(`row heights ${heights}`));
    check(true, tag(`links change no row height (${heights[0]}px)`));

    // ---- real hover: the link pointer; Ctrl+hover: the page preview, as editor links do
    const link = `${v.value('Alpha', 'owner')} a.internal-link`;
    const at = await point(link);
    await move(at);
    check(await run(sel => { const el = document.querySelector(sel); return el.matches(':hover') && getComputedStyle(el).cursor === 'pointer'; }, link), tag('hovering the link shows the link pointer'));
    await sleep(450);
    check(await run(() => document.querySelectorAll('.hover-popover').length) === 0, tag('a plain hover opens no preview (as in the editor)'));
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + 1, y: at.y, modifiers: 2 });
    await wait(() => run(() => document.querySelector('.hover-popover')?.textContent.includes('Ivo runs the field team')), tag('Ctrl+hover previews the note'), 2000);
    check(true, tag('Ctrl+hover on the link shows the page preview of Ivo Brandt'));
    await move({ x: 5, y: 900 });
    await wait(() => run(() => !document.querySelector('.hover-popover')), tag('preview closes when the pointer leaves'));

    // ---- real click: the link opens its note; a click elsewhere on the row opens the row's note
    await click(link);
    await wait(async () => await active() === 'Crew/Ivo Brandt.md', tag('click opens the linked note'));
    check(true, tag('clicking the link opens Crew/Ivo Brandt.md, not the row\'s note'));
    await show(view);
    await click(`${v.value('Beta', 'owner')} a.internal-link`);
    await wait(async () => await active() === 'Nobody Yet.md', tag('click on a missing link creates the note'));
    check(true, tag('clicking a link to a missing note creates and opens it, as wikilinks do'));
    await show(view);
    check(await run(() => !document.querySelector('a.internal-link.is-unresolved')), tag('the created note resolves the link'));
    await run(async () => { const { api } = await import('/src/api.ts'); await api.deletePath('Nobody Yet.md', true); await ws.vault.refreshFiles(); await ws.vault.refreshLinks(); });
    const rowBox = await run(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.right - 8, y: r.y + r.height / 2 }; }, v.row('Gamma'));
    await click(rowBox);
    await wait(async () => await active() === 'Jobs/Gamma.md', tag('a click elsewhere opens the row\'s note'));
    check(true, tag('a click elsewhere on the row still opens the row\'s own note'));

    // ---- keyboard: Tab reaches the link, Enter follows it (and does not open the row's note)
    await show(view);
    const start = view === 'List' ? `${v.row('Alpha')} a.bases-list-name` : v.row('Alpha');
    await run(sel => document.querySelector(sel).focus(), start);
    await press('Tab');
    await wait(() => run(link => document.activeElement === document.querySelector(link), link), tag('Tab moves focus onto the link'));
    check(true, tag('Tab from the row reaches the owner link'));
    await press('Enter');
    await wait(async () => await active() === 'Crew/Ivo Brandt.md', tag('Enter on the link opens the linked note'));
    check(true, tag('Enter on the focused link opens Crew/Ivo Brandt.md, not Jobs/Alpha.md'));
  }

  // ---- the files keep Obsidian's formats
  assert.equal(await readFile('Jobs.base'), BASE);
  check(true, 'the .base file is untouched');
  assert.equal(await readFile('Jobs/Alpha.md'), files['Jobs/Alpha.md']);
  assert.equal(await readFile('Jobs/Delta.md'), files['Jobs/Delta.md']);
  check(true, 'the notes\' front matter is untouched');
});
console.log('test-bases-card-links: all passed');
