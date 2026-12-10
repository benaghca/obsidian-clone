// Typing [[ in a table cell opens the same link menu as in the note: it opens on the keystroke, the
// arrows, Enter and Tab pick from it, Escape closes it without leaving the cell, and a link with an
// alias is written with its pipe escaped (\|) so the table stays valid. Real pointer and key input
// into the mock vault, in Live Preview.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

const TABLE = '# Plan\n\n| Area | Owner | Notes |\n| --- | --- | --- |\n| Budget | Ada | |\n| Hiring | Ivo | |\n\nAfter the table.\n';

await withBrowser(async ({ send, run, press, click, point, check, open }) => {
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('Budget Plan.md', '---\naliases:\n  - Bud\n---\n# Budget Plan\n\n## Q1\n\nNumbers.\n');
    await api.createNote('Hiring Plan.md', 'Hiring.\n');
    await api.createNote('Ada Park.md', 'Ada.\n');
    await ws.vault.refreshFiles();
  });
  await open('Plan.md', TABLE, 250);
  await run(() => { ws.setMode('live'); });
  await sleep(300);

  const doc = () => run(() => ws.view.state.doc.toString());
  const row = async n => (await doc()).split('\n').find(l => l.startsWith(`| ${n} `));
  // Cells of a row, split at pipes that are not escaped.
  const cells = line => line.replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim());
  const cell = (r, c) => `.cm-content table tr:nth-child(${r}) > :nth-child(${c})`;
  const type = async text => { for (const ch of text) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); } };
  const menu = () => run(() => [...document.querySelectorAll('.cm-tooltip.cm-link-suggest .cm-completionLabel')].map(e => e.textContent));
  const selected = () => run(() => document.querySelector('.cm-tooltip.cm-link-suggest [aria-selected="true"] .cm-completionLabel')?.textContent ?? null);
  const inCell = () => run(() => !!document.activeElement?.closest('.cm-table-cell'));
  const until = async (fn, label, ms = 3000) => { for (let t = 0; t < ms; t += 20) { const v = await fn(); if (v) return v; await sleep(20); } assert.fail(label); };

  // The menu opens as the second bracket is typed: no lazy load, no animation.
  await click(cell(2, 3));
  await sleep(150);
  await type('[');
  const t0 = Date.now();
  await type('[');
  const first = await until(async () => (await menu()).length > 0 && (await menu()), 'the menu opens in a table cell');
  const took = Date.now() - t0;
  check(first.includes('Budget Plan') && first.includes('Hiring Plan'), `[[ in a cell lists the notes (${first.join(', ')})`);
  check(took < 400, `the menu was up ${took} ms after the second bracket`);
  check(await run(() => { const tip = document.querySelector('.cm-tooltip.cm-link-suggest'); const r = tip.getBoundingClientRect(), c = document.querySelector('.cm-table-cell').getBoundingClientRect(); return r.top >= c.bottom - 2 && r.left >= c.left - 2 && r.left < c.right + 40 && r.right <= innerWidth; }), 'the menu sits under the cell, on screen');
  check(await run(() => !!document.querySelector('.cm-tooltip.cm-link-suggest .cm-link-suggest-footer')), 'with the same footer hint as in the note');
  check(await inCell(), 'the caret is in the cell');

  // Escape closes the menu and keeps the cell open; typing goes on in the cell.
  await press('Escape');
  await until(async () => (await menu()).length === 0, 'Escape closes the menu');
  check(await inCell() && (await row('Budget')).includes('[[]]'), 'Escape closed the menu and left the cell as it was ([[]])');
  await type('Hir');
  await until(async () => (await menu()).includes('Hiring Plan'), 'typing in the brackets reopens the menu');
  check(await inCell(), 'the cell still has the caret after Escape and more typing');

  // The arrows move, Enter picks; the row keeps its three cells.
  await press('ArrowDown');
  await press('ArrowUp');
  check(await selected() === 'Hiring Plan', 'the arrows move the selection (back on Hiring Plan)');
  await press('Enter');
  await until(async () => (await row('Budget'))?.includes('[[Hiring Plan]]'), 'Enter inserts the link');
  const line = await row('Budget');
  assert.equal(cells(line).length, 3, line);
  assert.equal(cells(line)[2], '[[Hiring Plan]]', line);
  check(await inCell() && (await menu()).length === 0, 'Enter picked the note: the link is in the cell, the menu closed, the caret stayed');

  // A real click on the next cell, then Tab picks (and does not move on to another cell).
  await click(cell(3, 3));
  await sleep(150);
  await type('[[Ada');
  await until(async () => (await selected()) === 'Ada Park', 'Ada Park is offered');
  await press('Tab');
  await until(async () => (await row('Hiring'))?.includes('[[Ada Park]]'), 'Tab inserts the link');
  check(await inCell() && cells(await row('Hiring'))[2] === '[[Ada Park]]', 'Tab picked the note and stayed in the cell');

  // An alias has a pipe: written as \| so the table keeps its columns.
  await click(cell(2, 3));
  await sleep(150);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
  await type(' [[Bu');
  await until(async () => (await menu()).includes('Bud'), 'the alias is offered');
  await press('ArrowDown');
  assert.equal(await selected(), 'Bud');
  await press('Enter');
  await until(async () => (await row('Budget'))?.includes('Bud]]'), 'the alias is inserted');
  const aliased = await row('Budget');
  assert.ok(aliased.includes('[[Budget Plan\\|Bud]]'), aliased);
  assert.equal(cells(aliased).length, 3, aliased);
  check(true, `an alias is written [[Budget Plan\\|Bud]] and the row keeps its 3 cells (${aliased})`);

  // The note outside the table still has its own menu.
  await click('.cm-line:last-child');
  await sleep(100);
  await type(' [[');
  await until(async () => (await menu()).length > 0, 'the menu still opens in the note');
  check(true, 'the note\'s own [[ menu still opens');
  await press('Escape');
});
console.log('test-table-links: all passed');
