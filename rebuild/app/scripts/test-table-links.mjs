// Typing [[ in a table cell opens the same link menu as in the note: it opens on the keystroke, the
// arrows, Enter and Tab pick from it, Escape closes it without leaving the cell, and a link with an
// alias is written with its pipe escaped (\|) so the table stays valid. Real pointer and key input
// into the mock vault, in Live Preview.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

const TABLE = '# Plan\n\n| Area | Owner | Notes |\n| --- | --- | --- |\n| Budget | Ada | |\n| Hiring | Ivo | |\n| Ops | Zed | |\n\nAfter the table.\n';

await withBrowser(async ({ send, run, press, click, double, point, check, open }) => {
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
  const lastLine = async () => { await run(() => ws.view.contentDOM.lastElementChild.scrollIntoView({ block: 'center' })); await sleep(300); return run(() => { const r = ws.view.contentDOM.lastElementChild.getBoundingClientRect(); return { x: r.left + 40, y: r.top + r.height / 2 }; }); };
  const wheel = async (deltaX, deltaY, x = 1200, y = 500) => { await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX, deltaY }); await sleep(450); };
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
    // The state is recorded at the keydown itself, not read in a call before it.
    await run(() => { window.escapes = []; window.probeEscape = e => { if (e.key === 'Escape') window.escapes.push({ dimmed: !!document.querySelector('.cm-tooltip.cm-cell-suggest.cm-tooltip-autocomplete-disabled:not([style*="-10000px"])'), inCell: !!document.activeElement?.closest('.cm-table-cell'), cell: document.activeElement?.closest('.cm-table-cell')?.innerText ?? null}); }; window.addEventListener('keydown', window.probeEscape, true); });
    let caught = null;
    for (let attempt = 0; attempt < 12 && !caught; attempt++) {
      await type('B');
      await until(async () => (await menu()).includes('Budget Plan'), 'the menu is back with the notes');
      await type('u');
      // Dimmed AND placed (CodeMirror parks the tooltip for a frame after each key): then Escape, straight away.
      const shown = () => run(() => { const t = document.querySelector('.cm-tooltip.cm-cell-suggest.cm-tooltip-autocomplete-disabled'); return !!t && t.style.top !== '-10000px'; });
      const t0 = Date.now();
      while (Date.now() - t0 < 120 && !(await shown())) { /* poll without sleeping: the window is about 80 ms */ }
      await press('Escape');
      const at = await run(() => window.escapes.at(-1));
      if (at.dimmed) caught = at;
      else { await until(async () => (await tooltips()).length === 0, 'Escape closes the list'); await press('Backspace'); await press('Backspace'); }
    }
    assert.ok(caught, 'Escape reached a dimmed, placed list in one of twelve tries');
    check(caught.inCell, `Escape arrived while the list was dimmed and placed, with the caret in the cell (${JSON.stringify(caught)})`);
    await until(async () => (await tooltips()).length === 0, 'the first Escape closes the dimmed list');
    const dimmedEsc = { inCell: await inCell(), row: await row('Ops') };
    check(dimmedEsc.inCell && dimmedEsc.row.includes('[[Bu]]'), `Escape on the dimmed list closed it, and the cell kept the caret and its text (${JSON.stringify(dimmedEsc)})`);
  } finally {
    await run(() => { window.removeEventListener('keydown', window.probeEscape, true); delete window.probeEscape; delete window.escapes; });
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
  // Not parked, and inside the window both ways.
  const onScreen = t => t.left >= 0 && t.right <= t.width && t.top > -1000 && t.top >= 0 && t.top < t.height;
  const tipLeftRight = () => run(tip => { const r = document.querySelector(tip).getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: innerWidth, height: innerHeight }; }, TIP);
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
  check(onScreen(narrow), `in a ${narrow.width}px window the menu is visible and on screen ${JSON.stringify(narrow)}`);
  // Wider with it open: back at the brackets, now that there is room.
  await resize(1280);
  const wide = await tipLeftRight(), wideAt = await bracketsEnd();
  check(onScreen(wide) && Math.abs(wide.left - wideAt) <= 12, `widened with the menu open it is at the brackets (menu ${wide.left}, brackets ${Math.round(wideAt)})`);
  // Narrower again, still open: on screen, not pushed out by the earlier shift.
  await resize(640);
  const again = await tipLeftRight();
  check(onScreen(again), `narrowed again with the menu open it is visible and on screen ${JSON.stringify(again)}`);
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
    await click(await lastLine());
    await sleep(3200);
    check(!await inCell(), 'the cell was left with the menu open; the late alias answer raised no error (the run fails on any browser exception)');
  } finally {
    await realAliases();
  }

  // The note outside the table still has its own menu.
  await click(await lastLine());
  await sleep(100);
  await type(' [[');
  await until(async () => (await menu('.cm-tooltip.cm-link-suggest:not(.cm-cell-suggest)')).length > 0, 'the menu still opens in the note');
  const NOTE_TIP = '.cm-tooltip.cm-link-suggest:not(.cm-cell-suggest)';
  await until(() => run(tip => document.querySelector(tip).getBoundingClientRect().top > -1000, NOTE_TIP), 'the note\'s menu is placed');
  const noteAt = () => run(tip => { const r = document.querySelector(tip).getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), height: innerHeight, anchor: Math.round(ws.view.coordsAtPos(ws.view.state.selection.main.head).left), width: innerWidth }; }, NOTE_TIP);
  const placed = await noteAt();
  check(Math.abs(placed.left - placed.anchor) <= 12 && placed.right <= placed.width && onScreen(placed), `the note's own menu keeps its place at the brackets ${JSON.stringify(placed)}`);
  await resize(640);
  const squeezed = await noteAt();
  check(onScreen(squeezed), `and stays visible and on screen when the window narrows with it open ${JSON.stringify(squeezed)}`);
  await resize(1280);
  const widened = await noteAt();
  check(onScreen(widened) && Math.abs(widened.left - widened.anchor) <= 12, `and is back at the brackets when the window widens again ${JSON.stringify(widened)}`);
  await press('Escape');

  // A table that scrolls sideways. Its first column is wider than the window, so a cell in the later columns
  // can be scrolled out of sight with its caret still in it.
  await open('Wide.md', `| A | B | C | D | E | F |\n| --- | --- | --- | --- | --- | --- |\n| ${'W'.repeat(150)} | x | | ${'V'.repeat(150)} | | |\n| y | z | | | | |\n| w | v | | | | |\n\nAfter the wide table.\n`, 250);
  await run(() => { ws.setMode('live'); });
  await sleep(300);
  const over = await run(() => { const r = document.querySelector('.cm-table-widget').getBoundingClientRect(); return { x: r.left + 60, y: r.top + r.height / 2 }; });
  // The wheel first; a wheel over a cell being edited is sometimes taken by the cell, and then the scroll box is moved directly (the same scroll event).
  const scrollTable = async x => {
    const was = await run(() => document.querySelector('.cm-table-widget').scrollLeft);
    await wheel(x, 0, over.x, over.y);
    if (await run(() => document.querySelector('.cm-table-widget').scrollLeft) === was) { await run(x => { document.querySelector('.cm-table-widget').scrollLeft += x; }, x); await sleep(300); }
  };
  const tableScroll = () => run(() => document.querySelector('.cm-table-widget').scrollLeft);
  const rightEdge = sel => run(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.right - 3, y: r.top + r.height / 2 }; }, sel);
  const parkedList = () => run(() => [...document.querySelectorAll('.cm-tooltip.cm-cell-suggest')].some(t => t.style.top === '-10000px' && t.querySelector('li')));
  const openInC = async row => {
    // Column C is brought to the middle of the window; the menu opens there, then the table is scrolled so that
    // C is out of sight with the caret still in it.
    await run(sel => { const w = document.querySelector('.cm-table-widget'); w.scrollLeft = 0; w.scrollLeft += document.querySelector(sel).getBoundingClientRect().left - 450; }, cell(row, 3));
    await sleep(300);
    await click(await rightEdge(cell(row, 3)));
    await sleep(150);
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'End', code: 'End', windowsVirtualKeyCode: 35 });
    await type(' [[');
    await until(async () => (await menu()).length > 0, 'the menu opens in the scrolled table');
    await until(() => run(tip => document.querySelector(tip).getBoundingClientRect().top > -1000, TIP), 'the menu is placed');
    await scrollTable(-1500);
    await until(parkedList, 'the list is parked when its cell is scrolled out of sight');
    check(await inCell(), 'the cell keeps the caret, its list parked off screen');
  };
  // A list that is parked takes no keys: Enter goes to the cell below, Tab to the next cell, Escape leaves the
  // cell, as they always do, and the query in the cell is exactly what was typed.
  const wideCell = async row => cells(await run(line => ws.view.state.doc.toString().split('\n')[line], row + 1))[2];
  const at = () => run(() => { const td = document.activeElement?.closest('.cm-table-cell')?.closest('td, th'); return td ? { row: td.parentElement.rowIndex, col: td.cellIndex } : null; });
  await openInC(1);
  await press('Enter');
  check(JSON.stringify(await at()) === '{"row":2,"col":2}', `with a parked list, Enter went to the cell below (${JSON.stringify(await at())})`);
  check(await wideCell(1) === '[[]]', `and the cell it left keeps exactly its query (${await wideCell(1)})`);
  await openInC(2);
  await press('Tab');
  check(JSON.stringify(await at()) === '{"row":2,"col":3}', `with a parked list, Tab went to the next cell (${JSON.stringify(await at())})`);
  check(await wideCell(2) === '[[]]', `and it picked nothing from the invisible list (${await wideCell(2)})`);
  await openInC(3);
  await press('Escape');
  await until(async () => !(await inCell()), 'Escape leaves the cell when the list is parked');
  check(await wideCell(3) === '[[]]', `with a parked list, Escape left the cell and the query stayed exactly as typed (${await wideCell(3)})`);
  await press('Escape');

  // Scrolling the table sideways with the menu open (CodeMirror moves its tooltip on a scroll of its own).
  // The third column is brought to the middle of the window first, so small scrolls keep it in sight.
  // (A wheel past the left edge would ask the browser to go back a page, so the start is set directly.)
  await run(sel => { const w = document.querySelector('.cm-table-widget'); w.scrollLeft = 0; w.scrollLeft += document.querySelector(sel).getBoundingClientRect().left - 450; }, cell(1, 3));
  await click(await rightEdge(cell(1, 3)));
  await sleep(150);
  await type('[[');
  await until(async () => (await menu()).length > 0, 'the menu opens in the scrolled table');
  await until(() => run(tip => document.querySelector(tip).getBoundingClientRect().top > -1000, TIP), 'the menu is placed');
  const expectedLeft = async () => { const at = await bracketsEnd(), t = await tipLeftRight(); return { at, t, want: Math.max(0, Math.min(at, t.width - (t.right - t.left) - 2)) }; };
  const scrolled = await expectedLeft();
  check(onScreen(scrolled.t) && Math.abs(scrolled.t.left - scrolled.want) <= 12 && scrolled.at < 1000, `with the cell in the middle of the window the menu is at the brackets ${JSON.stringify(scrolled)}`);
  let followed = 0, unchangedBase = 0;
  // A placement that leaves CodeMirror's own position alone: a resize event with no size change makes it measure and
  // place the tooltip again (its positioned callback runs), the base `left` comes out the same string, and the anchor
  // must still be exact. At least one such step is required.
  {
    const leftBefore = await run(tip => document.querySelector(tip).style.left, TIP);
    await run(() => window.dispatchEvent(new Event('resize')));
    await sleep(400);
    const same = await run(tip => document.querySelector(tip).style.left, TIP) === leftBefore;
    const got = await expectedLeft();
    check(same && Math.abs(got.t.left - got.want) <= 1.5, `geometry check: after a placement that left CodeMirror's own left unchanged (${leftBefore}) the anchor is still exact (${got.t.left} and ${got.want}); this does not tell which path applied it`);
    unchangedBase++;
  }
  const baseLeft = () => run(tip => document.querySelector(tip)?.style.left ?? null, TIP);
  // The cell is in the middle of the window and the table goes on to its right: these steps keep it in sight, or take it out.
  for (const dx of [-120, 220, -150, 100, 400]) {
    const was = await tableScroll(), baseWas = await baseLeft();
    await scrollTable(dx);
    await sleep(300);
    check(await tableScroll() !== was, `the wheel scrolled the table (${was} to ${await tableScroll()})`);
    if (await parkedList()) { check(true, `scrolled by ${dx} the cell left the window and its list was parked, not left on screen`); continue; }
    const got = await expectedLeft();
    check(onScreen(got.t) && Math.abs(got.t.left - got.want) <= 12, `scrolled sideways by ${dx} with the menu open, it stays on screen and at the brackets ${JSON.stringify(got)}`);
    followed++;
    // A step after which CodeMirror's own `left` is the same string: its placement wrote no new left, so the anchor must
    // have been kept (or re-applied, by the plugin's scroll measure or the positioned callback; this does not say
    // which, and a changed top or other style could also be what moved). The anchor is then checked to the pixel.
    if (await baseLeft() === baseWas) { unchangedBase++; check(Math.abs(got.t.left - got.want) <= 1.5, `with CodeMirror's own left unchanged (${baseWas}) the anchor is still exact (${got.t.left} and ${got.want})`); }
  }
  console.log(`steps where CodeMirror's own left stayed the same: ${unchangedBase}`);
  assert.ok(unchangedBase >= 1, 'at least one step placed the tooltip without CodeMirror rewriting its left');
  check(followed >= 3, `the menu followed the brackets through ${followed} sideways scrolls`);
  await press('Escape');

  // ---- A list clipped away by an ancestor takes no keys either (a table in a Canvas text card).
  // The rule, on boxes built to show each case: a box that clips (overflow) hides what lies wholly outside it,
  // keeps what shows in part, and a fixed box is clipped only from a transformed ancestor outwards.
  const clip = await run(async () => {
    const { shownPart, menuOptionShown } = await import('/src/editor/wikilinkComplete.ts');
    const root = document.createElement('div');
    root.style.cssText = 'position:fixed;left:20px;top:20px;width:300px;height:200px;z-index:-1';
    document.body.append(root);
    const make = (css, inner = '') => { const box = document.createElement('div'); box.style.cssText = css; box.innerHTML = inner; root.append(box); return box; };
    const out = {};
    const tip = (parent, css) => { const t = document.createElement('div'); t.style.cssText = `width:100px;height:100px;${css}`; parent.append(t); return t; };
    // Absolute inside a positioned box that clips: wholly below it, in part, inside.
    const clipper = make('position:relative;overflow:hidden;width:200px;height:100px;margin:0');
    out.absBelow = !!shownPart(tip(clipper, 'position:absolute;left:10px;top:110px'));
    out.absPart = !!shownPart(tip(clipper, 'position:absolute;left:10px;top:60px'));
    out.absInside = !!shownPart(tip(clipper, 'position:absolute;left:10px;top:0'));
    // A transformed, clipping ancestor (the Canvas world): a fixed tip wholly outside its box is hidden.
    const world = make('transform:scale(0.5);transform-origin:0 0;overflow:hidden;width:200px;height:100px');
    out.transformedBelow = !!shownPart(tip(world, 'position:fixed;left:10px;top:130px'));
    // A fixed tip under a clipping box that is not transformed is not clipped by it (it leaves the box).
    const plain = make('overflow:hidden;width:200px;height:100px');
    out.fixedPlain = !!shownPart(tip(plain, 'position:fixed;left:30px;top:150px'));
    // An absolute tip clipped by the box that is not its containing block's ancestor chain is not clipped by it.
    const outer = make('position:relative;width:200px;height:100px');
    const bystander = document.createElement('div'); bystander.style.cssText = 'overflow:hidden;width:50px;height:20px'; outer.append(bystander);
    out.absBystander = !!shownPart(tip(bystander, 'position:absolute;left:0;top:60px'));
    // A menu (three options and a footer) at the top of a clipping box: the options above the box's top, with only the footer in.
    const menuAt = top => {
      const box = make('position:relative;overflow:hidden;width:200px;height:100px');
      const m = document.createElement('div'); m.style.cssText = `position:absolute;left:0;top:${top}px;width:150px`;
      m.innerHTML = '<ul style="margin:0;padding:0;list-style:none"><li style="height:30px">a</li><li style="height:30px">b</li><li style="height:30px">c</li></ul><div style="height:32px">footer</div>';
      box.append(m); return m;
    };
    out.footerOnly = menuOptionShown(menuAt(-90));
    out.optionInPart = menuOptionShown(menuAt(-70));
    out.optionsInside = menuOptionShown(menuAt(0));
    out.belowBox = menuOptionShown(menuAt(105));
    root.remove();
    return out;
  });
  check(clip.absInside && clip.absPart && !clip.absBelow, `an absolute list wholly outside a clipping box is hidden, in part or inside it shows ${JSON.stringify(clip)}`);
  check(!clip.footerOnly && clip.optionInPart && clip.optionsInside && !clip.belowBox, `a menu counts as shown only if an option shows: footer alone no, an option in part yes ${JSON.stringify(clip)}`);
  check(!clip.transformedBelow && clip.fixedPlain && clip.absBystander, `a fixed list is clipped only from a transformed ancestor out, and a box between a list and its containing block does not clip it ${JSON.stringify(clip)}`);

  // A key right after the menu shows acts at once: the default 75 ms wait is off in a cell. The time from the menu's
  // first option appearing in the page to the Enter keydown is recorded; an attempt counts only if both were seen and
  // the gap was under 50 ms (CodeMirror starts its 75 ms when it builds the menu, a little before the option is in the
  // page). The loops are bounded. With the wait restored this fails (checked once, see the notes).
  const spin = async (fn, ms = 3000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await fn()) return true; } return false; };
  let quickGap = null, quickRow = '';
  for (let attempt = 0; attempt < 5 && quickGap === null; attempt++) {
    await open(`Quick${attempt}.md`, '| A | B |\n| --- | --- |\n| x | |\n\nend\n', 250);
    await run(() => { ws.setMode('live'); });
    await sleep(300);
    await click(await run(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.right - 3, y: r.top + r.height / 2 }; }, cell(1, 2)));
    await sleep(150);
    await run(() => {
      window.quick = { open: null, enter: null };
      window.quickWatch = new MutationObserver(() => { if (window.quick.open === null && document.querySelector('.cm-tooltip.cm-cell-suggest li')) window.quick.open = performance.now(); });
      window.quickWatch.observe(document.body, { childList: true, subtree: true });
      window.quickKey = e => { if (e.key === 'Enter' && window.quick.enter === null) window.quick.enter = performance.now(); };
      window.addEventListener('keydown', window.quickKey, true);
    });
    await type('[[');
    assert.ok(await spin(async () => (await menu()).length > 0), 'the menu opened within three seconds');
    assert.ok(await spin(() => run(tip => document.querySelector(tip).getBoundingClientRect().top > -1000, TIP)), 'the menu was placed within three seconds');
    await press('ArrowDown');
    await press('Enter');
    const times = await run(() => { window.quickWatch.disconnect(); window.removeEventListener('keydown', window.quickKey, true); return window.quick; });
    quickRow = (await doc()).split('\n')[2];
    if (times.open === null || times.enter === null) { console.log(`quick-key attempt ${attempt}: a time stamp was missing (${JSON.stringify(times)}), trying again`); continue; }
    const gap = times.enter - times.open;
    if (gap < 50) quickGap = Math.round(gap);
    else console.log(`quick-key attempt ${attempt}: the keys came ${Math.round(gap)} ms after the menu appeared (machine busy), trying again`);
  }
  assert.ok(quickGap !== null, 'the keys reached the menu within 50 ms of it appearing in one of five attempts');
  check(/\[\[[^\]]+\]\]/.test(quickRow) && !quickRow.includes('[[]]') && cells(quickRow).length === 2 && await inCell(), `ArrowDown and Enter ${quickGap} ms after the menu appeared (inside the old 75 ms wait) moved and picked (${quickRow})`);

  // A real pointer click on a completion option picks it into its cell: the press on the list (drawn under the note's
  // editor, outside the table) must not take the cell's editor away before the pick.
  await open('Click.md', '| A | B |\n| --- | --- |\n| x | |\n\nend\n', 250);
  await run(() => { ws.setMode('live'); });
  await sleep(300);
  await click(await run(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.right - 3, y: r.top + r.height / 2 }; }, cell(1, 2)));
  await sleep(150);
  await type('[[');
  assert.ok(await spin(async () => (await menu()).length > 1), 'the menu opened');
  assert.ok(await spin(() => run(tip => document.querySelector(tip).getBoundingClientRect().top > -1000, TIP)), 'the menu was placed');
  const second = await run(tip => { const li = document.querySelectorAll(`${tip} li`)[1]; const r = li.getBoundingClientRect(); return { label: li.querySelector('.cm-completionLabel').textContent, x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, TIP);
  await click({ x: second.x, y: second.y });
  await sleep(300);
  const clicked = (await doc()).split('\n')[2];
  check(clicked.includes(`[[${second.label}]]`) && cells(clicked).length === 2 && await inCell(), `a real click on the second option wrote it into its cell, the table intact, the caret in the cell (${clicked})`);

  // A literal wikilink inside a code span in a cell is text, not a link to complete: no menu opens, and Enter does not
  // replace it. Typed in the note names ([[We) and in the alias ([[Bud matches the note Budget Plan and its alias Bud,
  // so only both guards leave the menu empty). The cell's own editor has no Markdown tree: its text is parsed.
  // A note and an alias whose names hold a backtick: a closing backtick typed at the query's caret still matches them, so
  // only a result that is checked again ends the list (a name without one stops matching, and the list empties anyway).
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('Tick`note.md', 'Tick.\n');
    await api.createNote('Plans.md', '---\naliases:\n  - "Quo`ka"\n---\nPlans.\n');
    await ws.vault.refreshFiles();
  });
  await open('Code.md', '| A | B |\n| --- | --- |\n| `code` | |\n| `more` | |\n| y | |\n| `draft | |\n| `draft2 | |\n| `late | |\n| <div> `span` | |\n| <div> `html | |\n| [[Tick`note]] | |\n| [[Budget Plan\\|Bu`d]] | |\n\nend\n', 250);
  await run(() => { ws.setMode('live'); });
  await sleep(300);
  const clickCell = (r, c) => run(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.right - 3, y: r.top + r.height / 2 }; }, cell(r, c)).then(click);
  const codeRow = async n => (await doc()).split('\n')[n + 1];
  await clickCell(1, 1);
  await sleep(150);
  await press('End');
  await press('ArrowLeft');
  await type('[[We');
  await sleep(700);
  check((await menu()).length === 0 && await run(() => !document.querySelector('.cm-tooltip.cm-cell-suggest li')), 'inside a code span in a cell, [[We opens no menu');
  await press('Enter');
  check(!/\[\[Welcome/.test(await codeRow(1)) && (await codeRow(1)).includes('`code[[We'), `and Enter replaced nothing in the code span (${await codeRow(1)})`);
  // Another cell (the click switches the cell's editor): the alias path, in a second code span.
  await clickCell(2, 1);
  await sleep(150);
  await press('End');
  await press('ArrowLeft');
  await type('[[Bud');
  await sleep(700);
  check((await menu()).length === 0 && await run(() => !document.querySelector('.cm-tooltip.cm-cell-suggest li')), 'inside a code span in a cell, [[Bud (a note and an alias) opens no menu');
  await press('Enter');
  check(!/\[\[Budget Plan/.test(await codeRow(2)) && (await codeRow(2)).includes('`more[[Bud'), `and Enter replaced nothing (${await codeRow(2)})`);
  // A span after an HTML tag at the start of the cell is still a span (the note reads the tag as inline HTML).
  await clickCell(7, 1);
  await sleep(150);
  await press('End');
  await press('ArrowLeft');
  await type('[[We');
  await sleep(700);
  check((await menu()).length === 0 && await run(() => !document.querySelector('.cm-tooltip.cm-cell-suggest li')), 'inside a code span that follows an HTML tag in the cell, [[We opens no menu');
  await press('Enter');
  check(!/\[\[Welcome/.test(await codeRow(7)) && (await codeRow(7)).includes('`span[[We'), `and Enter replaced nothing (${await codeRow(7)})`);
  // Another cell, plain text: the menu opens as usual.
  await clickCell(3, 2);
  await sleep(150);
  await type('[[We');
  await until(async () => (await menu()).length > 0, 'outside the code span the menu opens');
  check(true, 'outside a code span in the same table the menu opens as usual');
  await press('Escape');
  await press('Escape');

  // A menu that is open when typing closes the code span: the brackets are in code now, and the list must go.
  // The cell starts with an unmatched backtick (a literal one: no code yet), the menu opens, the closing backtick is typed
  // at the query's caret.
  for (const [n, query, option] of [[4, 'Tick', 'Tick`note'], [5, 'Quo', 'Quo`ka'], [8, 'Tick', 'Tick`note']]) {
    await clickCell(n, 1);
    await sleep(150);
    await press('End');
    await type(` [[${query}`);
    await until(async () => (await menu()).includes(option), `with an unmatched backtick before it, [[${query} opens a menu with ${option}`);
    await settle();
    await type('`');
    await sleep(400);
    check((await menu()).length === 0 && await run(() => !document.querySelector('.cm-tooltip.cm-cell-suggest li')), `typing the closing backtick put [[${query} in code: the open menu is gone`);
    await press('Enter');
    check(!/\[\[(Tick`note|Plans)/.test(await codeRow(n)) && (await codeRow(n)).includes(`[[${query}`), `and Enter did not rewrite the literal (${await codeRow(n)})`);
  }
  // An earlier link in the cell holds a backtick (in its target, or in its display text after an escaped pipe): it is one
  // node, so the backtick typed in a new query ([[Quo`ka is an alias) pairs with nothing and the menu stays.
  for (const n of [9, 10]) {
    await clickCell(n, 1);
    await sleep(150);
    await press('End');
    await type(' [[Quo');
    await until(async () => (await menu()).includes('Quo`ka'), `after an earlier link with a backtick, [[Quo opens the alias menu (row ${n})`);
    await settle();
    await type('`');
    await sleep(500);
    check((await menu()).includes('Quo`ka'), `a backtick typed in the query is not a code span: the alias menu stays (row ${n})`);
    await press('Enter');
    check((await codeRow(n)).includes('[[Plans\\|Quo`ka]]'), `and Enter picked the alias (${await codeRow(n)})`);
  }
  // Typing that is replayed while the alias source is still working: the answer arrives for a query now in code.
  await run(async () => { const { propertyIndex } = await import('/src/shell/propertyIndex.ts'); const index = propertyIndex(ws); window.realNotes = index.notes; window.aliasState = { started: 0 }; window.aliasHeld = []; index.notes = function () { window.aliasState.started++; return new Promise(resolve => { window.aliasHeld.push(() => resolve(window.realNotes.call(this))); }); }; });
  try {
    await clickCell(6, 1);
    await sleep(150);
    await press('End');
    await type(' [[Quo');
    await sleep(400);
    check(await run(() => window.aliasState.started >= 1 && !document.querySelector('.cm-tooltip.cm-cell-suggest li')), 'the alias query was started, and no list shows yet');
    await type('`');
    await sleep(300);
    await run(() => { for (const release of window.aliasHeld.splice(0)) release(); });
    await sleep(500);
    check(await run(() => !document.querySelector('.cm-tooltip.cm-cell-suggest li')), 'the late alias answer for a query now in code opened no menu');
    await press('Enter');
    check(!/\[\[(Tick`note|Plans)/.test(await codeRow(6)), `and Enter did not rewrite the literal (${await codeRow(6)})`);
  } finally {
    await run(async () => { const { propertyIndex } = await import('/src/shell/propertyIndex.ts'); if (window.realNotes) propertyIndex(ws).notes = window.realNotes; for (const release of (window.aliasHeld ?? []).splice(0)) release(); });
  }
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.deletePath('Tick`note.md', true);
    await api.deletePath('Plans.md', true);
    await ws.vault.refreshFiles();
  });

  // A zoomed editor (the Canvas world is scaled): the menu settles at its anchor and the page is not redrawn for ever.
  await open('Zoom.md', 'some text\n', 250);
  await run(() => { ws.setMode('live'); const box = ws.view.dom.parentElement; box.style.transformOrigin = '0 0'; box.style.transform = 'scale(2)'; });
  await sleep(300);
  await click(await lastLine());
  await press('End');
  await type(' [[');
  await until(async () => (await menu(NOTE_TIP)).length > 0, 'the menu opens in the zoomed editor');
  await until(() => run(tip => document.querySelector(tip).getBoundingClientRect().top > -1000, NOTE_TIP), 'the zoomed menu is placed');
  await sleep(300);
  await run(tip => { window.zoomWrites = 0; window.zoomWatch = new MutationObserver(records => { window.zoomWrites += records.length; }); window.zoomWatch.observe(document.querySelector(tip), { attributes: true, attributeFilter: ['style'] }); }, NOTE_TIP);
  await sleep(700);
  const zoomed = await run(tip => { const r = document.querySelector(tip).getBoundingClientRect(); window.zoomWatch.disconnect(); return { writes: window.zoomWrites, left: Math.round(r.left), anchor: Math.round(ws.view.coordsAtPos(ws.view.state.selection.main.head).left), scale: Math.round(r.width / document.querySelector(tip).offsetWidth * 100) / 100 }; }, NOTE_TIP);
  check(zoomed.scale >= 1.9 && zoomed.writes <= 2 && Math.abs(zoomed.left - zoomed.anchor) <= 12, `at 2x the menu is at its anchor and its style is not rewritten again and again ${JSON.stringify(zoomed)}`);
  await press('Escape');
  await run(() => { const box = ws.view.dom.parentElement; box.style.transform = ''; box.style.transformOrigin = ''; });

  // The same in a Canvas card, with real clicks and keys: a table in a short text card (shorter than the table), the
  // caret in its first body row, the menu below it clipped by the card.
  const CARD = { nodes: [{ id: 't', type: 'text', x: 0, y: 0, width: 260, height: 96, text: '| A | B |\n| --- | --- |\n| x | y |\n| p | |\n' }], edges: [] };
  await open('Card.canvas', CARD, 400);
  await sleep(400);
  await double(await point('.canvas-node'));
  await until(() => run(() => !!document.querySelector('.canvas-node.is-editing .cm-editor')), 'the card opens its editor', 5000);
  await until(() => run(() => !!document.querySelector('.canvas-node.is-editing table tbody tr:last-child')), 'the card draws its table', 5000);
  await sleep(800);
  const card = () => run(() => document.querySelector('.canvas-node.is-editing .cm-content')?.innerText ?? '');
  const editing = () => run(() => !!document.querySelector('.canvas-node.is-editing'));
  // Which options are in view, judged here and not by the code under test: each option's box against the card's
  // scrollport, the list's own scrollport and the window, on both axes.
  const optionBoxes = () => run(() => {
    const port = el => { const r = el.getBoundingClientRect(), sx = el.offsetWidth ? r.width / el.offsetWidth : 1, sy = el.offsetHeight ? r.height / el.offsetHeight : 1; return { left: r.left + el.clientLeft * sx, top: r.top + el.clientTop * sy, right: r.left + (el.clientLeft + el.clientWidth) * sx, bottom: r.top + (el.clientTop + el.clientHeight) * sy }; };
    const meet = (a, b) => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
    const card = port(document.querySelector('.canvas-node.is-editing .canvas-node-content'));
    const win = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    const list = document.querySelector('.cm-tooltip.cm-cell-suggest ul');
    const clipped = document.querySelector('.canvas-card-menus').style.overflow === 'clip'; // clipMenus, below
    const clip = list ? meet(clipped ? meet(card, port(list)) : port(list), win) : meet(card, win);
    return [...document.querySelectorAll('.cm-tooltip.cm-cell-suggest li')].map(li => { const r = meet(li.getBoundingClientRect(), clip); return { label: li.querySelector('.cm-completionLabel')?.textContent, shown: r.right - r.left > 1 && r.bottom - r.top > 1, selected: li.getAttribute('aria-selected') === 'true' }; });
  });
  // The menu is drawn over the board (S1208 TJ), so the card no longer clips it. Something that does: a box on it that ends
  // where the card does.
  const clipMenus = on => run(on => {
    const box = document.querySelector('.canvas-card-menus'), card = document.querySelector('.canvas-node.is-editing').getBoundingClientRect();
    Object.assign(box.style, on ? { overflow: 'clip', transform: 'translate(0)', width: `${card.right}px`, height: `${card.bottom}px` } : { overflow: '', transform: '', width: '', height: '' });
  }, on);
  // Click inside the part of the first body row's second cell that the card shows; entering the cell is required.
  const enterCardCell = async () => {
    await click(await run(() => {
      const cellBox = document.querySelector('.canvas-node.is-editing table tbody tr:first-child > :nth-child(2)').getBoundingClientRect();
      const c = document.querySelector('.canvas-node.is-editing .canvas-node-content'), k = c.getBoundingClientRect(), sx = k.width / c.offsetWidth, sy = k.height / c.offsetHeight;
      const left = Math.max(cellBox.left, k.left + c.clientLeft * sx), right = Math.min(cellBox.right, k.left + (c.clientLeft + c.clientWidth) * sx);
      const top = Math.max(cellBox.top, k.top + c.clientTop * sy), bottom = Math.min(cellBox.bottom, k.top + (c.clientTop + c.clientHeight) * sy);
      return { x: right - 3 > left ? right - 3 : (left + right) / 2, y: (top + bottom) / 2 };
    }));
    await sleep(300);
    assert.ok(await editing() && await run(() => !!document.activeElement?.closest('.cm-table-cell')), 'a click entered the card\'s table cell (the card is still editing)');
  };
  const openCardMenu = async query => {
    await type(`[[${query}`);
    await until(async () => (await menu()).length > 0, 'the menu opens in the card');
    await until(() => run(() => document.querySelector('.cm-tooltip.cm-cell-suggest').getBoundingClientRect().top > -1000), 'the card menu is placed');
    await settle();
  };
  await enterCardCell();
  await openCardMenu('');
  const opts = await optionBoxes();
  console.log('canvas card options', JSON.stringify(opts.slice(0, 5)), `${opts.filter(o => o.shown).length} of ${opts.length} shown`);
  check(opts.some(o => o.shown) && opts.some(o => !o.shown), 'in the card the list shows its first options, the rest below its own edge');
  check(await run(() => { const tip = document.querySelector('.cm-tooltip.cm-cell-suggest').getBoundingClientRect(), card = document.querySelector('.canvas-node.is-editing').getBoundingClientRect(), last = document.elementFromPoint(tip.left + 20, tip.bottom - 8); return tip.bottom > card.bottom && !!last?.closest('.cm-cell-suggest'); }), 'and it is whole, past the card\'s edge');

  // Escape: the first closes the menu, the card stays in editing with the caret in its cell.
  await press('Escape');
  await until(async () => (await menu()).length === 0, 'Escape closes the menu in the card');
  check(await editing() && await run(() => !!document.activeElement?.closest('.cm-table-cell')), 'the first Escape closed the menu and left the card in editing, the caret in its cell');

  // A choice in view is inserted, with Enter and with Tab: the highlight moves to another choice that shows.
  for (const key of ['Enter', 'Tab']) {
    await type(key === 'Enter' ? 'Ca' : '[[Ca');
    await until(async () => (await menu()).length > 1, 'the menu is back with several choices');
    await settle();
    const before = (await optionBoxes()).find(o => o.selected);
    await press('ArrowDown');
    let after = (await optionBoxes()).find(o => o.selected);
    check(before && after && before.label !== after.label, `the highlight moved from ${before?.label} to ${after?.label}`);
    // After the first pick the card has scrolled a little; bring the highlight back to a choice that shows.
    for (let i = 0; i < 4 && after && !after.shown; i++) { await press('ArrowUp'); after = (await optionBoxes()).find(o => o.selected); }
    check(after && after.shown, `the highlighted choice (${after?.label}) is in view`);
    const was = await card();
    await press(key);
    const text = await card();
    check(text.split(`[[${after.label}]]`).length - 1 === was.split(`[[${after.label}]]`).length - 1 + 1, `${key} wrote the highlighted choice (${after.label}) once more into its cell (${JSON.stringify(text.slice(0, 60))})`);
  }

  // A highlighted choice out of view is not inserted: the key keeps its meaning in the cell, and goes where it always
  // goes. At the moment of the key another choice is in view (so the gate that saw an option was not what decided).
  for (const [key, dest] of [['Enter', { row: 2, col: 1 }], ['Tab', { row: 2, col: 0 }]]) {
    await enterCardCell();
    await openCardMenu('');
    await clipMenus(true);
    await settle();
    let hidden = null, otherShown = false;
    for (let i = 0; i < 14 && !hidden; i++) {
      await press('ArrowDown');
      const now = await optionBoxes();
      const sel = now.find(o => o.selected);
      if (sel && !sel.shown) { hidden = sel; otherShown = now.some(o => o.shown && !o.selected); }
    }
    assert.ok(hidden, 'the highlight reached a choice that is clipped away');
    check(otherShown, `at the ${key}, ${hidden.label} is highlighted and out of view while another choice is in view`);
    const before = await card();
    await press(key);
    const after = await card();
    check(!after.includes(`[[${hidden.label}]]`) && after.length <= before.length, `${key} with the highlighted choice (${hidden.label}) out of view inserted nothing`);
    await clipMenus(false);
    check(JSON.stringify(await at()) === JSON.stringify(dest), `and ${key} went where it goes in a cell: ${JSON.stringify(dest)} (${JSON.stringify(await at())})`);
  }

  // The second Escape ends the card's editing: the first closes the menu, the next leaves.
  await enterCardCell();
  await openCardMenu('');
  await press('Escape');
  check(await editing(), 'with a menu open the first Escape left the card in editing');
  await press('Escape');
  await until(async () => !(await editing()), 'the second Escape ends the card editing', 3000);
  check(true, 'the second Escape ended the card editing');

  // A canvas pan with the menu clamped at the window's right edge: the world moves by a transform on an ancestor (no
  // scroll, no resize, no change to the tooltip's own style), and the menu must follow its brackets once they are clear
  // of the edge. The card is moved right with the same kind of write the canvas makes, the menu opened (clamped), and
  // the card moved back in.
  const shiftWorld = dx => run(dx => { const w = document.querySelector('.canvas-world'); const m = new DOMMatrix(getComputedStyle(w).transform); w.style.transform = new DOMMatrix([m.a, m.b, m.c, m.d, m.e + dx, m.f]).toString(); }, dx);
  // A fresh card (the one above holds long links now, and a brackets pair at a wrap point has no single anchor).
  await open('Pan.canvas', CARD, 400);
  await sleep(500);
  await double(await point('.canvas-node'));
  await until(() => run(() => !!document.querySelector('.canvas-node.is-editing table tbody tr:last-child')), 'the card is editing again', 5000);
  await sleep(500);
  await shiftWorld(await run(() => 1000 - document.querySelector('.canvas-node.is-editing table tbody tr:first-child > :nth-child(2)').getBoundingClientRect().left));
  await sleep(300);
  await enterCardCell();
  await openCardMenu('');
  const clamped = { tip: await tipLeftRight(), at: await bracketsEnd() };
  check(Math.abs(clamped.tip.left - clamped.at) > 20, `at the right edge the menu is clamped, away from its brackets (${clamped.tip.left} and ${Math.round(clamped.at)})`);
  await shiftWorld(-450);
  await sleep(400);
  const panned = { tip: await tipLeftRight(), at: await bracketsEnd() };
  check(await inCell() && Math.abs(panned.tip.left - panned.at) <= 1.5, `after the canvas moved in, the menu is at its brackets again (${panned.tip.left} and ${Math.round(panned.at)})`);
  await press('Escape');
  await press('Escape');

  // A plain text card (no table): Escape goes to the menu only while one is on screen. A query that is still pending
  // (no list yet) does not take it: the first Escape ends the card. The card's menu is drawn in the pane, over the board
  // (S1208 TA), not inside the card.
  const PLAIN = { nodes: [{ id: 'p', type: 'text', x: 0, y: 0, width: 260, height: 120, text: 'hello' }], edges: [] };
  await open('Plain.canvas', PLAIN, 400);
  await sleep(400);
  await double(await point('.canvas-node'));
  await until(() => run(() => !!document.querySelector('.canvas-node.is-editing .cm-editor')), 'the plain card opens its editor', 5000);
  await sleep(500);
  await press('End');
  await type(' [[We');
  await until(() => run(() => !!document.querySelector('.canvas-card-menus .cm-tooltip.cm-link-suggest li')), 'the menu opens in the plain card');
  await settle();
  await press('Escape');
  await until(() => run(() => !document.querySelector('.canvas-card-menus .cm-tooltip.cm-link-suggest')), 'the first Escape closes the plain card\'s menu');
  check(await editing(), 'in a plain card a visible menu takes the first Escape: the card stays in editing');
  // The aliases are asked for slowly and the query matches no note name: the status is pending, no list exists.
  await run(async () => { const { propertyIndex } = await import('/src/shell/propertyIndex.ts'); const index = propertyIndex(ws); window.realNotes = index.notes; window.aliasState = { started: 0, done: false }; index.notes = function () { window.aliasState.started++; return new Promise(resolve => setTimeout(() => { window.aliasState.done = true; resolve(window.realNotes.call(this)); }, 8000)); }; });
  try {
    await type(' [[Zq');
    await sleep(400);
    const pendingNow = await run(() => ({ ...window.aliasState, list: !!document.querySelector('.canvas-card-menus .cm-tooltip.cm-link-suggest li') }));
    check(pendingNow.started >= 1 && !pendingNow.done && !pendingNow.list, `the alias query was started and has not answered, and no list shows (${JSON.stringify(pendingNow)})`);
    await press('Escape');
    await until(async () => !(await editing()), 'the first Escape ends the plain card while its query is pending', 3000);
    check(true, 'with no list on screen the first Escape ended the card (it did not stop at the pending query)');
  } finally {
    await run(async () => { const { propertyIndex } = await import('/src/shell/propertyIndex.ts'); if (window.realNotes) propertyIndex(ws).notes = window.realNotes; });
  }
});
console.log('test-table-links: all passed');
