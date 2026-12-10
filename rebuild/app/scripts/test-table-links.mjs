// Typing [[ in a table cell opens the same link menu as in the note: it opens on the keystroke, the
// arrows, Enter and Tab pick from it, Escape closes it without leaving the cell, and a link with an
// alias is written with its pipe escaped (\|) so the table stays valid. Real pointer and key input
// into the mock vault, in Live Preview.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

const TABLE = '# Plan\n\n| Area | Owner | Notes |\n| --- | --- | --- |\n| Budget | Ada | |\n| Hiring | Ivo | |\n| Ops | Zed | |\n\nAfter the table.\n';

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
  // Body rows: 1 is Budget, 2 is Hiring.
  const cell = (r, c) => `.cm-content table tbody tr:nth-child(${r}) > :nth-child(${c})`;
  const type = async text => { for (const ch of text) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); } };
  // The cell's menu has its own tooltip class; the note's menu is the one without it.
  const TIP = '.cm-tooltip.cm-link-suggest.cm-cell-suggest';
  const menu = (tip = TIP) => run(tip => [...document.querySelectorAll(`${tip} .cm-completionLabel`)].map(e => e.textContent), tip);
  const selected = () => run(tip => document.querySelector(`${tip} [aria-selected="true"] .cm-completionLabel`)?.textContent ?? null, TIP);
  const inCell = () => run(() => !!document.activeElement?.closest('.cm-table-cell'));
  // The menu ignores Enter, Tab and the arrows for 75 ms after it last changed (a person types slower).
  const settle = () => sleep(140);
  const until = async (fn, label, ms = 3000) => { for (let t = 0; t < ms; t += 20) { const v = await fn(); if (v) return v; await sleep(20); } assert.fail(label); };

  // The menu opens as the second bracket is typed: no lazy load, no animation.
  await click(cell(1, 3));
  await sleep(150);
  await type('[');
  const t0 = Date.now();
  await type('[');
  const first = await until(async () => (await menu()).length > 0 && (await menu()), 'the menu opens in a table cell');
  const took = Date.now() - t0;
  check(first.includes('Budget Plan') && first.includes('Hiring Plan'), `[[ in a cell lists the notes (${first.join(', ')})`);
  check(took < 400, `the menu was up ${took} ms after the second bracket`);
  await until(() => run(tip => document.querySelector(tip).getBoundingClientRect().top > -1000, TIP), 'the menu is placed');
  const where = await run(() => { const tip = document.querySelector('.cm-tooltip.cm-link-suggest.cm-cell-suggest').getBoundingClientRect(), c = document.activeElement.closest('.cm-table-cell').getBoundingClientRect(); return { tip: [tip.left, tip.top, tip.right, tip.bottom].map(Math.round), cell: [c.left, c.top, c.right, c.bottom].map(Math.round), width: innerWidth, height: innerHeight }; });
  check(where.tip[1] >= where.cell[3] - 2 && where.tip[0] >= where.cell[0] - 2 && where.tip[0] < where.cell[2] + 40 && where.tip[2] <= where.width, `the menu sits under the cell, on screen ${JSON.stringify(where)}`);
  // Anchored at the brackets: the menu's left edge is where `[[` ends, not just somewhere in the cell.
  const anchor = await run(() => { const line = document.activeElement.closest('.cm-table-cell').querySelector('.cm-line'); const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT); for (let n = walker.nextNode(); n; n = walker.nextNode()) { const at = n.data.indexOf('[['); if (at >= 0) { const r = document.createRange(); r.setStart(n, at); r.setEnd(n, at + 2); return r.getBoundingClientRect().right; } } return null; });
  check(anchor != null && Math.abs(where.tip[0] - anchor) <= 12, `the menu starts where the brackets end (menu ${where.tip[0]}, brackets ${Math.round(anchor)})`);
  check(await run(tip => !!document.querySelector(`${tip} .cm-link-suggest-footer`), TIP), 'with the same footer hint as in the note');
  check(await run(() => [...document.querySelectorAll('.cm-tooltip.cm-link-suggest')].filter(t => t.getBoundingClientRect().top > -1000).length) === 1, 'one menu is showing, not two');
  check(await inCell(), 'the caret is in the cell');

  // Escape closes the menu and keeps the cell open; typing goes on in the cell.
  await settle();
  await press('Escape');
  await until(async () => (await menu()).length === 0, 'Escape closes the menu');
  const afterEsc = { inCell: await inCell(), row: await row('Budget'), active: await run(() => document.activeElement?.className) };
  check(afterEsc.inCell && afterEsc.row.includes('[[]]'), `Escape closed ${JSON.stringify(afterEsc)}: it closed the menu and left the cell as it was ([[]])`);
  await type('Plan');
  await until(async () => { const m = await menu(); return m.includes('Hiring Plan') && m.includes('Budget Plan') && m; }, 'typing in the brackets reopens the menu with several choices');
  check(await inCell(), 'the cell still has the caret after Escape and more typing');

  // The arrows move the highlight (they act on the menu, not on the cell); Enter picks the one reached.
  await settle();
  const before = await selected();
  await press('ArrowDown');
  await settle();
  const after = await selected();
  check(before && after && before !== after, `ArrowDown moves the highlight (${before} to ${after})`);
  for (let i = 0; i < 8 && await selected() !== 'Hiring Plan'; i++) { await press('ArrowDown'); await settle(); }
  assert.equal(await selected(), 'Hiring Plan');
  await press('Enter');
  await until(async () => (await row('Budget'))?.includes('[[Hiring Plan]]'), 'Enter inserts the link');
  const line = await row('Budget');
  assert.equal(cells(line).length, 3, line);
  assert.equal(cells(line)[2], '[[Hiring Plan]]', line);
  check(await inCell() && (await menu()).length === 0, 'Enter picked the note: the link is in the cell, the menu closed, the caret stayed');

  // A real click on the next cell, then Tab picks (and does not move on to another cell).
  await click(cell(2, 3));
  await sleep(150);
  await type('[[Ada');
  await until(async () => (await selected()) === 'Ada Park', 'Ada Park is offered');
  await settle();
  await press('Tab');
  await until(async () => (await row('Hiring'))?.includes('[[Ada Park]]'), 'Tab inserts the link');
  check(await inCell() && cells(await row('Hiring'))[2] === '[[Ada Park]]', 'Tab picked the note and stayed in the cell');

  // An alias has a pipe: written as \| so the table keeps its columns.
  // Beside the link (clicking the link itself follows it): the cell's right edge.
  await click(await run(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.right - 3, y: r.top + r.height / 2 }; }, cell(1, 3)));
  await sleep(150);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
  await type(' [[Bu');
  await until(async () => (await menu()).includes('Bud'), 'the alias is offered');
  await settle();
  await press('ArrowDown');
  await settle();
  assert.equal(await selected(), 'Bud');
  await press('Enter');
  await until(async () => (await row('Budget'))?.includes('Bud]]'), 'the alias is inserted');
  const aliased = await row('Budget');
  assert.ok(aliased.includes('[[Budget Plan\\|Bud]]'), aliased);
  assert.equal(cells(aliased).length, 3, aliased);
  check(true, `an alias is written [[Budget Plan\\|Bud]] and the row keeps its 3 cells (${aliased})`);

  // The menu is on screen while the alias source is still working: its keys are still the menu's.
  await run(async () => { const { propertyIndex } = await import('/src/shell/propertyIndex.ts'); const index = propertyIndex(ws); window.realNotes = index.notes; index.notes = function () { return new Promise(resolve => setTimeout(() => resolve(window.realNotes.call(this)), 2500)); }; });
  await click(cell(3, 3));
  await sleep(150);
  await type('[[');
  await until(async () => (await menu()).includes('Budget Plan'), 'the note names show while the aliases are pending');
  await settle();
  await press('Escape');
  await until(async () => (await menu()).length === 0, 'Escape closes the menu while another source is pending');
  const pendingEsc = { inCell: await inCell(), row: await row('Ops') };
  check(pendingEsc.inCell && pendingEsc.row.includes('[[]]'), `Escape with the aliases pending closed the menu and kept the cell (${JSON.stringify(pendingEsc)})`);
  await run(async () => { const { propertyIndex } = await import('/src/shell/propertyIndex.ts'); propertyIndex(ws).notes = window.realNotes; });

  // Modified keys keep their meaning in the cell: Shift+Enter is a line break, not a pick.
  await type('Bu');
  await until(async () => (await menu()).includes('Budget Plan'), 'the menu is back');
  await settle();
  await press('Enter', 8);
  await until(async () => (await row('Ops'))?.includes('<br>'), 'Shift+Enter breaks the line');
  const broken = await row('Ops');
  check(!broken.includes('[[Budget Plan]]') && cells(broken).length === 3, `Shift+Enter with a menu open made a <br>, not a pick (${broken})`);
  await press('Escape');
  await press('Escape');

  // Near the right edge of the window the menu stays on screen.
  await send('Emulation.setDeviceMetricsOverride', { width: 640, height: 1000, deviceScaleFactor: 1, mobile: false });
  await sleep(300);
  // The Budget cell holds links now; click beside them, at its right edge.
  await click(await run(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.right - 3, y: r.top + r.height / 2 }; }, cell(1, 3)));
  await sleep(150);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
  await type(' [[');
  await until(async () => (await menu()).length > 0, 'the menu opens in a narrow window');
  await until(() => run(tip => document.querySelector(tip).getBoundingClientRect().top > -1000, TIP), 'the menu is placed');
  const narrow = await run(tip => { const r = document.querySelector(tip).getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), width: innerWidth }; }, TIP);
  check(narrow.left >= 0 && narrow.right <= narrow.width, `in a ${narrow.width}px window the menu stays on screen (${narrow.left} to ${narrow.right})`);
  await press('Escape');
  await press('Escape');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 1000, deviceScaleFactor: 1, mobile: false });
  await sleep(200);

  // The note outside the table still has its own menu.
  await click(await run(() => { const r = ws.view.contentDOM.lastElementChild.getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; }));
  await sleep(100);
  await type(' [[');
  await until(async () => (await menu('.cm-tooltip.cm-link-suggest:not(.cm-cell-suggest)')).length > 0, 'the menu still opens in the note');
  check(true, 'the note\'s own [[ menu still opens');
  await press('Escape');
});
console.log('test-table-links: all passed');
