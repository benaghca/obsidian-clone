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
  const slowAliases = () => run(async () => { const { propertyIndex } = await import('/src/shell/propertyIndex.ts'); const index = propertyIndex(ws); window.realNotes = index.notes; index.notes = function () { return new Promise(resolve => setTimeout(() => resolve(window.realNotes.call(this)), 2500)); }; });
  const realAliases = () => run(async () => { const { propertyIndex } = await import('/src/shell/propertyIndex.ts'); if (window.realNotes) propertyIndex(ws).notes = window.realNotes; });
  const tooltips = () => run(() => [...document.querySelectorAll('.cm-tooltip.cm-cell-suggest')].map(t => t.className));
  await slowAliases();
  try {
    await click(cell(3, 3));
    await sleep(150);
    await type('[[');
    await until(async () => (await menu()).includes('Budget Plan'), 'the note names show while the aliases are pending');
    await settle();
    await press('Escape');
    await until(async () => (await menu()).length === 0, 'Escape closes the menu while another source is pending');
    const pendingEsc = { inCell: await inCell(), row: await row('Ops') };
    check(pendingEsc.inCell && pendingEsc.row.includes('[[]]'), `Escape with the aliases pending closed the menu and kept the cell (${JSON.stringify(pendingEsc)})`);

    // A longer query before the aliases arrive: for a moment (CodeMirror's updateSyncTime, 100 ms) it keeps
    // the old list on screen, dimmed, and reports no completions. The keys still belong to what is on screen,
    // so Escape goes straight after the list is seen dimmed.
    await type('B');
    await until(async () => (await menu()).includes('Budget Plan'), 'the menu is back with the notes');
    await type('u');
    await until(async () => (await tooltips()).some(c => c.includes('cm-tooltip-autocomplete-disabled')), 'the list is kept, dimmed, for the longer query', 2000);
    await press('Escape');
    await until(async () => (await tooltips()).length === 0, 'the first Escape closes the list');
    const dimmedEsc = { inCell: await inCell(), row: await row('Ops') };
    check(dimmedEsc.inCell && dimmedEsc.row.includes('[[Bu]]'), `Escape on the dimmed list closed it, and the cell kept the caret and its text (${JSON.stringify(dimmedEsc)})`);
  } finally {
    await realAliases();
  }

  // Modified keys keep their meaning in the cell: Shift+Enter is a line break, not a pick.
  await type('d');
  await until(async () => (await menu()).includes('Budget Plan'), 'the menu is back');
  await settle();
  await press('Enter', 8);
  await until(async () => (await row('Ops'))?.includes('<br>'), 'Shift+Enter breaks the line');
  const broken = await row('Ops');
  check(!broken.includes('[[Budget Plan]]') && cells(broken).length === 3, `Shift+Enter with a menu open made a <br>, not a pick (${broken})`);
  await press('Escape');
  await press('Escape');

  // The menu stays on screen near the right edge, and keeps its place when the window changes with it open.
  const resize = async width => { await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false }); await sleep(400); };
  const tipLeftRight = () => run(tip => { const r = document.querySelector(tip).getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), width: innerWidth }; }, TIP);
  const bracketsEnd = () => run(() => { const line = document.activeElement.closest('.cm-table-cell').querySelector('.cm-line'); const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT); let last = null; for (let n = walker.nextNode(); n; n = walker.nextNode()) { const at = n.data.lastIndexOf('[['); if (at >= 0) { const r = document.createRange(); r.setStart(n, at); r.setEnd(n, at + 2); last = r.getBoundingClientRect().right; } } return last; });
  await resize(640);
  // The Budget cell holds links now; click beside them, at its right edge.
  await click(await run(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.right - 3, y: r.top + r.height / 2 }; }, cell(1, 3)));
  await sleep(150);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
  await type(' [[');
  await until(async () => (await menu()).length > 0, 'the menu opens in a narrow window');
  await until(() => run(tip => document.querySelector(tip).getBoundingClientRect().top > -1000, TIP), 'the menu is placed');
  const narrow = await tipLeftRight();
  check(narrow.left >= 0 && narrow.right <= narrow.width, `in a ${narrow.width}px window the menu stays on screen (${narrow.left} to ${narrow.right})`);
  // Wider with it open: back at the brackets, now that there is room.
  await resize(1280);
  const wide = await tipLeftRight(), wideAt = await bracketsEnd();
  check(wide.right <= wide.width && Math.abs(wide.left - wideAt) <= 12, `widened with the menu open it is at the brackets (menu ${wide.left}, brackets ${Math.round(wideAt)})`);
  // Narrower again, still open: on screen, not pushed out by the earlier shift.
  await resize(640);
  const again = await tipLeftRight();
  check(again.left >= 0 && again.right <= again.width, `narrowed again with the menu open it stays on screen (${again.left} to ${again.right})`);
  await press('Escape');
  await press('Escape');
  await resize(1280);

  // A menu update that arrives after the cell was left (the alias source answering late) is harmless.
  await slowAliases();
  try {
    await click(await run(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.right - 3, y: r.top + r.height / 2 }; }, cell(2, 3)));
    await sleep(150);
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
    await type(' [[');
    await until(async () => (await menu()).length > 0, 'the menu is open with the aliases pending');
    await click(await run(() => { const r = ws.view.contentDOM.lastElementChild.getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; }));
    await sleep(3200);
    check(!await inCell(), 'the cell was left with the menu open; the late alias answer raised no error (the run fails on any browser exception)');
  } finally {
    await realAliases();
  }

  // The note outside the table still has its own menu.
  await click(await run(() => { const r = ws.view.contentDOM.lastElementChild.getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; }));
  await sleep(100);
  await type(' [[');
  await until(async () => (await menu('.cm-tooltip.cm-link-suggest:not(.cm-cell-suggest)')).length > 0, 'the menu still opens in the note');
  const NOTE_TIP = '.cm-tooltip.cm-link-suggest:not(.cm-cell-suggest)';
  await until(() => run(tip => document.querySelector(tip).getBoundingClientRect().top > -1000, NOTE_TIP), 'the note\'s menu is placed');
  const noteAt = () => run(tip => { const r = document.querySelector(tip).getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), anchor: Math.round(ws.view.coordsAtPos(ws.view.state.selection.main.head).left), width: innerWidth }; }, NOTE_TIP);
  const placed = await noteAt();
  check(Math.abs(placed.left - placed.anchor) <= 12 && placed.right <= placed.width, `the note's own menu keeps its place at the brackets ${JSON.stringify(placed)}`);
  await resize(640);
  const squeezed = await noteAt();
  check(squeezed.left >= 0 && squeezed.right <= squeezed.width, `and stays on screen when the window narrows with it open ${JSON.stringify(squeezed)}`);
  await resize(1280);
  await press('Escape');
});
console.log('test-table-links: all passed');
