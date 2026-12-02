// The default ribbon: Obsidian's order and labels, the Create new base button,
// and the right-click ribbon menu that shows or hides each button.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

const ORDER = ['Open quick switcher', 'Open graph view', 'Create new canvas', 'Create new base', "Open today's daily note", 'Insert template', 'Open command palette', 'Create new drawing'];
const BASE = '.side-dock-ribbon-action[aria-label="Create new base"]';

await withBrowser(async ({ run, click, press, check }) => {
  const wait = async (test, label) => { for (let i = 0; i < 150; i++) { if (await test()) return; await sleep(20); } assert.fail(label); };
  const labels = () => run(() => [...document.querySelectorAll('.side-dock-ribbon-action')].map(e => e.getAttribute('aria-label')));
  const shown = () => run(() => [...document.querySelectorAll('.side-dock-ribbon-action')].filter(e => !e.hidden).map(e => e.getAttribute('aria-label')));
  const openMenu = async () => {
    await click(await run(() => { const r = document.querySelector('.workspace-ribbon .side-dock-actions').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.bottom - 4 }; }), 'right');
    await wait(() => run(() => !!document.querySelector('.menu')), 'ribbon menu opens');
  };
  const menuItems = () => run(() => [...document.querySelectorAll('.menu .menu-item')].map(el => ({ title: el.querySelector('.menu-item-title')?.textContent, checked: el.classList.contains('is-checked') })));
  const choose = async title => click(await run(title => {
    const el = [...document.querySelectorAll('.menu .menu-item')].find(el => el.querySelector('.menu-item-title')?.textContent === title);
    const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, title));

  await wait(() => run(() => !!document.querySelector('.workspace-ribbon .side-dock-ribbon-action')), 'ribbon renders');
  assert.deepEqual(await labels(), ORDER);
  assert.deepEqual(await shown(), ORDER);
  check(true, 'Ribbon order: switcher, graph, canvas, base, daily note, template, palette, then drawing');
  check(await run(s => !!document.querySelector(s + ' svg.lucide-table'), BASE), 'Create new base uses the table icon');

  await click(BASE);
  await wait(() => run(() => ws.active.type === 'base' && ws.active.viewFile === 'Untitled.base'), 'ribbon base opens');
  const source = await run(async () => { const { api } = await import('/src/api.ts'); return api.readNote('Untitled.base'); });
  assert.equal(source, 'views:\n  - type: table\n    name: View\n');
  check(true, 'Clicking Create new base makes Untitled.base with one table view and opens it');
  await press('Escape'); await sleep(60);

  await openMenu();
  let items = await menuItems();
  assert.deepEqual(items.map(i => i.title), ORDER);
  check(items.every(i => i.checked), 'Right-click ribbon menu lists every button in order, each checked');
  await choose('Create new base'); await sleep(60);
  check(await run(s => document.querySelector(s).hidden, BASE), 'Unchecking Create new base hides its button');
  assert.deepEqual(await shown(), ORDER.filter(l => l !== 'Create new base'));
  check(await run(() => JSON.parse(localStorage.getItem('grove.ribbon.hidden') ?? '[]').includes('bases:new-file')), 'The hidden button is remembered');
  await openMenu();
  items = await menuItems();
  assert.deepEqual(items.map(i => i.title), ORDER);
  check(items.find(i => i.title === 'Create new base').checked === false && items.filter(i => i.checked).length === ORDER.length - 1, 'The menu still lists Create new base, unchecked');
  await choose('Create new base'); await sleep(60);
  check(await run(s => !document.querySelector(s).hidden, BASE), 'Checking it again shows the button');
  assert.deepEqual(await shown(), ORDER);

  // Bases has no core plugin switch: turning a core plugin off takes only that plugin's button away.
  await run(() => settings.set('core-plugins.json', 'graph', false)); await sleep(60);
  assert.deepEqual(await shown(), ORDER.filter(l => l !== 'Open graph view'));
  await openMenu();
  assert.deepEqual((await menuItems()).map(i => i.title), ORDER.filter(l => l !== 'Open graph view'));
  check(true, 'With Graph view off, Create new base stays in the ribbon and its menu');
  await press('Escape');
  await run(() => settings.set('core-plugins.json', 'graph', true)); await sleep(60);
  assert.deepEqual(await shown(), ORDER);
});
