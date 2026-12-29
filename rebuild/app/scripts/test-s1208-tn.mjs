// S1208 TN: smoother tables and callouts in the editor, plus real-app working-day fixes.
//  1. TH-J: right-clicking a drawn callout's title, body, link, inline math, nested callout,
//     collapsed callout, or Reading view callout opens the editor menu at the clicked place;
//     right-clicking while selected keeps the selection; right-clicking a task checkbox in a
//     callout does not toggle the task.
//  2. TH-E: typing immediately after a table command (Add column, Add row, Tab adding a row,
//     Ctrl+D clear cell, Insert table) is its own undo step, and redo restores both in order.
//  3. TH-D: Tab in a 300-row table repaints only the cell left (untouched cells keep their DOM
//     text nodes intact) and stays fast; single-cell repaint keeps markdown, links, footnotes
//     and block-looking cell text ("# not heading", "- [ ] not task") accurate.
//  4. TH-F: Ctrl+A -> click table cell clears DOM selection before editing, swaps the active
//     cell element (dropping stale WebKitGTK RenderTableCell selection paint) while leaving
//     untouched cells' DOM nodes intact, and Escape -> outside click leaves the table clean.
//  5. Real-app day: Ctrl+A -> right-click a table preserves the selection (Cut/Copy enabled).
//  6. Real-app day: right-clicking a table or callout on an unedited canvas card opens the
//     canvas card context menu instead of swallowing the event.
//  7. Real-app day: clicking or pressing Tab in a tall table inside a canvas card keeps the
//     active cell in view inside the card without scrolling to the table's last row or
//     shifting the board.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ run: ask, send, open, click: clickAt, double, press, chord, check }) => {
  const run = process.env.CHECK_SOFT ? (...args) => ask(...args).catch(() => ({})) : ask;
  const click = async (target, button) => { if (target) await clickAt(target, button); };
  await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });

  const typeKeys = async (text) => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
  };
  const editor = () => run(() => {
    const v = ws.editors.viewOf(ws.activeGroup), s = v.state.selection.main;
    return {
      doc: v.state.doc.toString(),
      from: s.from,
      to: s.to,
      cell: document.activeElement?.closest('.cm-table-cell')?.textContent ?? null,
    };
  });
  const doc = async () => (await editor()).doc;
  const point = (selector, text = '') => run((selector, text) => {
    const el = [...document.querySelectorAll(selector)].find((e) => e.textContent.includes(text) && e.getBoundingClientRect().width > 0);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, selector, text);
  const menuState = () => run(() => {
    const m = document.querySelector('.menu');
    if (!m) return { open: false, items: [], enabled: [] };
    const items = [...m.querySelectorAll('.menu-item')];
    return {
      open: true,
      items: items.map((e) => e.textContent?.trim() ?? ''),
      enabled: items.filter((e) => !e.classList.contains('is-disabled')).map((e) => e.textContent?.trim() ?? ''),
    };
  });
  const choose = async (title) => {
    const p = await point('.menu .menu-item', title);
    if (p) await click(p);
    await sleep(150);
    return !!p;
  };
  const palette = async (name) => {
    await chord('p');
    await sleep(180);
    await send('Input.insertText', { text: name });
    await sleep(180);
    const listed = await run((name) => [...document.querySelectorAll('.prompt-results > *')].some((e) => e.textContent.includes(name)), name);
    await press(listed ? 'Enter' : 'Escape');
    await sleep(150);
    return listed;
  };

  // ---- 1. TH-J + New-4: Callout right-click menu (Live Preview, links, math, nested, collapsed, Reading view, task checkbox)
  const CALLOUT_NOTE = [
    'Intro line.',
    '',
    '> [!note] Title with [[Welcome]]',
    '> Body line with $E=mc^2$ here.',
    '> - [ ] Unchecked callout task',
    '',
    '> [!tip]- Folded Tip',
    '> Hidden inside tip.',
    '',
    '> [!info]+ Outer Box',
    '> Outer line.',
    '> > [!example] Inner Box',
    '> > Inner body words.',
    '',
    'Outro line.',
    '',
  ].join('\n');
  await open('TN/Callout.md', CALLOUT_NOTE, 350);
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(100);

  // Title right-click opens menu and puts caret on the title.
  await click(await point('.callout-title-inner', 'Title with'), 'right');
  await sleep(150);
  let m = await menuState();
  let ed = await editor();
  check(m.open && m.items.includes('Paste') && ed.from >= CALLOUT_NOTE.indexOf('Title with') && ed.from <= CALLOUT_NOTE.indexOf('\n> Body'), `right-clicking drawn callout title opens menu on title (${JSON.stringify({ open: m.open, from: ed.from })})`);
  await press('Escape');
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(100);

  // Link in callout title right-click shows link items.
  await click(await point('.callout-title-inner [data-href]', 'Welcome'), 'right');
  await sleep(150);
  m = await menuState();
  check(m.open && m.items.includes('Open in new tab') && m.items.includes('Edit link'), `right-clicking wikilink in callout title shows link items (${JSON.stringify(m.items)})`);
  await press('Escape');
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(100);

  // Body right-click opens menu and Paste inserts into the callout body.
  await run(() => navigator.clipboard.writeText('PASTED'));
  await click(await point('.callout-content .cm-line', 'Body line'), 'right');
  await sleep(150);
  m = await menuState();
  check(m.open && m.items.includes('Paste'), 'right-clicking drawn callout body opens menu');
  await choose('Paste');
  check((await doc()).includes('PASTED') && (await doc()).startsWith('Intro line.\n\n> [!note]'), `Paste from callout menu inserts into callout body (${JSON.stringify(await doc())})`);
  await chord('z');
  await sleep(120);
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(100);

  // Inline math inside drawn callout shows "Copy as LaTeX".
  await click(await point('.callout-content [data-math]'), 'right');
  await sleep(150);
  m = await menuState();
  check(m.open && m.items.includes('Copy as LaTeX'), `right-clicking math in drawn callout offers Copy as LaTeX (${JSON.stringify(m.items)})`);
  await press('Escape');
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(100);

  // Right-clicking a task checkbox inside a drawn callout does NOT toggle the task, and opens the menu.
  await click(await point('.callout-content input[type="checkbox"]'), 'right');
  await sleep(150);
  m = await menuState();
  check(m.open && (await doc()).includes('> - [ ] Unchecked callout task'), `right-clicking callout task checkbox opens menu without toggling task (${JSON.stringify({ open: m.open })})`);
  await press('Escape');
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(100);

  // Nested callout right-click places caret inside the inner callout.
  await click(await point('.callout .callout .callout-content .cm-line', 'Inner body words.'), 'right');
  await sleep(150);
  m = await menuState();
  ed = await editor();
  check(m.open && ed.from >= CALLOUT_NOTE.indexOf('Inner body words.'), `right-clicking nested callout body opens menu inside inner callout (${JSON.stringify({ open: m.open, from: ed.from })})`);
  await press('Escape');
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(100);

  // Collapsed callout title right-click opens menu and leaving keeps it collapsed.
  await click(await point('.callout.is-collapsed .callout-title-inner', 'Folded Tip'), 'right');
  await sleep(150);
  m = await menuState();
  check(m.open, 'right-clicking collapsed callout title opens menu');
  await press('Escape');
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(120);
  check(await run(() => !!document.querySelector('.callout[data-callout="tip"].is-collapsed')), 'collapsed callout stays collapsed after right-click');

  // Ctrl+A -> right-click callout keeps selection and enables Copy/Cut.
  await chord('a');
  await sleep(100);
  await click(await point('.cm-line', 'Body line'), 'right');
  await sleep(150);
  m = await menuState();
  ed = await editor();
  check(m.open && ed.from === 0 && ed.to === ed.doc.length && m.enabled.includes('Copy') && m.enabled.includes('Cut'), `Ctrl+A then right-clicking callout keeps selection (${JSON.stringify({ from: ed.from, to: ed.to, enabled: m.enabled })})`);
  await press('Escape');
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(100);

  // Reading view: right-clicking callout opens Reading view menu without switching to source.
  await chord('e');
  await sleep(200);
  await click(await point('.callout-title-inner [data-href]', 'Welcome'), 'right');
  await sleep(150);
  m = await menuState();
  check(m.open && m.items.includes('Open in new tab') && !m.items.includes('Paste'), `Reading view right-click on callout link opens Reading menu (${JSON.stringify(m.items)})`);
  await press('Escape');
  await chord('e');
  await sleep(150);

  // ---- 2. TH-E: Typing immediately after table commands & Insert table is its own undo step
  const UNDO_TABLE = '| A | B |\n| - | - |\n| 1 | 2 |\n';
  await open('TN/Undo.md', UNDO_TABLE, 300);
  await click(await point('td', '1'), 'right');
  await sleep(120);
  await choose('Column');
  await choose('Add column to the right');
  await typeKeys('xyz');
  await sleep(80);
  const afterColAndType = await doc();
  await chord('z');
  await sleep(100);
  const afterUndo1 = await doc();
  await chord('z');
  await sleep(100);
  const afterUndo2 = await doc();
  check(
    afterColAndType.includes('xyz') && !afterUndo1.includes('xyz') && afterUndo1.includes('| A   |     | B   |') && afterUndo2 === UNDO_TABLE,
    `Add column + immediate typing undoes typing first, then column (${JSON.stringify({ afterUndo1, afterUndo2 })})`,
  );

  // Tab past last cell adds a row; immediate typing undoes separately.
  await click(await point('td', '2'));
  await sleep(80);
  await press('Tab');
  await typeKeys('newrow');
  await sleep(80);
  await chord('z');
  await sleep(100);
  const afterRowUndo1 = await doc();
  await chord('z');
  await sleep(100);
  const afterRowUndo2 = await doc();
  check(
    !afterRowUndo1.includes('newrow') && afterRowUndo1.trim().split('\n').length === 4 && afterRowUndo2 === UNDO_TABLE,
    `Tab adding a row + immediate typing undoes typing first, then new row (${JSON.stringify({ afterRowUndo1, afterRowUndo2 })})`,
  );

  // Ctrl+D clears cell; immediate typing undoes separately.
  await click(await point('td', '1'));
  await sleep(80);
  await chord('d');
  await typeKeys('fresh');
  await sleep(80);
  await chord('z');
  await sleep(100);
  const afterClearUndo1 = await doc();
  await chord('z');
  await sleep(100);
  const afterClearUndo2 = await doc();
  check(
    !afterClearUndo1.includes('fresh') && !afterClearUndo1.includes('| 1') && afterClearUndo2 === UNDO_TABLE,
    `Ctrl+D + immediate typing undoes typing first, then clear (${JSON.stringify({ afterClearUndo1, afterClearUndo2 })})`,
  );

  // Command palette "Insert table" + immediate typing undoes separately.
  await open('TN/Insert.md', 'Heading\n\n', 250);
  await click(await point('.cm-line', 'Heading'));
  await press('End');
  await palette('Insert table');
  await typeKeys('ColA');
  await sleep(80);
  await chord('z');
  await sleep(100);
  const afterInsUndo1 = await doc();
  await chord('z');
  await sleep(100);
  const afterInsUndo2 = await doc();
  check(
    !afterInsUndo1.includes('ColA') && afterInsUndo1.includes('| --- | --- |') && afterInsUndo2 === 'Heading\n\n',
    `Insert table + immediate typing undoes typing first, then inserted table (${JSON.stringify({ afterInsUndo1, afterInsUndo2 })})`,
  );

  // ---- 3. TH-D: 300-row table incremental repaint + single-cell accuracy + Tab speed
  const header = '| C1 | C2 | C3 | C4 | C5 | C6 |\n| -- | -- | -- | -- | -- | -- |';
  const bigRows = Array.from({ length: 300 }, (_, i) => `| r${i}a | r${i}b | r${i}c | r${i}d | r${i}e | r${i}f |`).join('\n');
  await open('TN/Big.md', `Before\n\n${header}\n${bigRows}\n\nAfter\n`, 500);
  await click(await point('td', 'r0a'));
  await sleep(150);
  // Capture DOM identity of untouched cells far down the table before Tabbing & editing.
  await run(() => {
    const tds = [...document.querySelectorAll('.cm-table-widget td')];
    const pick = (t) => tds.find((td) => td.textContent === t);
    window.__tnNodes = [pick('r5a')?.firstChild, pick('r100c')?.firstChild, pick('r299f')?.firstChild];
  });
  const syncMs = [];
  for (let i = 0; i < 6; i++) {
    await run(() => { window.__tnT0 = performance.now(); });
    await press('Tab');
    const dt = await run(() => performance.now() - window.__tnT0);
    syncMs.push(Math.round(dt));
  }
  // Type into a cell and Tab (triggers re-pad across rows, yet untouched cells must keep their DOM nodes).
  await typeKeys('# not heading');
  await press('Tab');
  await sleep(100);
  const kept = await run(() => ({
    connected: window.__tnNodes.every((n) => n && n.isConnected),
    notHeading: !document.querySelector('.cm-table-widget .cm-header-1') && [...document.querySelectorAll('.cm-table-widget td')].some((td) => td.textContent === '# not heading'),
  }));
  const sortedMs = [...syncMs].sort((a, b) => a - b);
  const medianMs = sortedMs[Math.floor(sortedMs.length / 2)];
  check(kept.connected, `Tab and cell edit in 300-row table preserve untouched cell DOM nodes without full repaint`);
  check(kept.notHeading, `single-cell repaint keeps "# not heading" as plain cell text, not a heading`);
  check(medianMs < 30, `Tab in 300-row table stays fast (median ${medianMs} ms, runs: ${JSON.stringify(syncMs)})`);

  // Verify footnotes & escaped wikilinks inside a single-cell repaint render properly after leaving cell.
  await open('TN/CellRich.md', '| Col | Notes |\n| --- | ----- |\n| one | [[Welcome\\|Home]] [^f1] |\n\n[^f1]: Note text.\n', 300);
  await click(await point('td', 'one'));
  await sleep(100);
  await press('Tab');
  await sleep(100);
  await press('Escape');
  await sleep(120);
  const rich = await run(() => {
    const td = [...document.querySelectorAll('.cm-table-widget td')].find((el) => el.textContent.includes('Home'));
    return {
      link: td?.querySelector('[data-href]')?.textContent ?? null,
      fn: td?.querySelector('.cm-footnote-ref')?.textContent ?? null,
    };
  });
  check(rich.link === 'Home' && rich.fn === '1', `single-cell repaint preserves aliased wikilinks and footnote refs (${JSON.stringify(rich)})`);

  // ---- 4. TH-F + New-3: Selection paint cleared on cell click after Ctrl+A, and Ctrl+A + right-click preserves selection
  const SEL_NOTE = 'Before table\n\n| Name | Value |\n| ---- | ----- |\n| Alpha | 10 |\n| Beta | 20 |\n\nAfter table\n';
  await open('TN/Sel.md', SEL_NOTE, 300);
  await click(await point('.cm-line', 'Before table'));
  await chord('a');
  await sleep(100);

  // New-3: Ctrl+A -> right-click table keeps the whole-note selection and Copy works.
  await click(await point('td', 'Alpha'), 'right');
  await sleep(150);
  m = await menuState();
  ed = await editor();
  check(m.open && ed.from === 0 && ed.to === SEL_NOTE.length && m.enabled.includes('Copy') && m.enabled.includes('Cut'), `Ctrl+A then right-clicking table preserves whole-note selection (${JSON.stringify({ from: ed.from, to: ed.to, enabled: m.enabled })})`);
  await choose('Copy');
  const copiedAll = await run(() => navigator.clipboard.readText());
  check(copiedAll === SEL_NOTE, 'Copy from table menu after Ctrl+A copies the entire note');

  // TH-F: Ctrl+A -> click Alpha cell swaps the active <td> (clearing WebKitGTK stale selection state)
  // while keeping untouched cells intact; Escape -> click outside leaves selection collapsed and cell repainted.
  await click(await point('.cm-line', 'Before table'));
  await chord('a');
  await sleep(100);
  await run(() => {
    const tds = [...document.querySelectorAll('.cm-table-widget td')];
    window.__tnAlphaTd = tds.find((td) => td.textContent === 'Alpha');
    window.__tnBetaText = tds.find((td) => td.textContent === 'Beta')?.firstChild;
  });
  await click(await point('td', 'Alpha'));
  await sleep(120);
  const afterClick = await run(() => {
    const s = window.getSelection();
    return {
      alphaSwapped: !window.__tnAlphaTd.isConnected,
      betaIntact: !!window.__tnBetaText?.isConnected,
      domCollapsed: !!s?.isCollapsed,
      inCell: !!document.activeElement?.closest('.cm-table-cell'),
    };
  });
  check(afterClick.alphaSwapped && afterClick.betaIntact && afterClick.domCollapsed && afterClick.inCell, `Ctrl+A -> click cell swaps active td and keeps untouched cells intact (${JSON.stringify(afterClick)})`);
  await press('Escape');
  await sleep(100);
  await click(await point('.cm-line', 'After table'));
  await sleep(100);
  const afterOutside = await run(() => ({
    alphaText: [...document.querySelectorAll('.cm-table-widget td')].some((td) => td.textContent === 'Alpha'),
    domCollapsed: !!window.getSelection()?.isCollapsed,
    inCell: !!document.activeElement?.closest('.cm-table-cell'),
  }));
  check(afterOutside.alphaText && afterOutside.domCollapsed && !afterOutside.inCell, `Escape -> outside click leaves table clean and repainted (${JSON.stringify(afterOutside)})`);

  // ---- 5. New-1 & New-2: Canvas cards with tables and callouts
  const tallRows = ['| H1 | H2 |', '| -- | -- |', ...Array.from({ length: 25 }, (_, i) => `| row${i} | val${i} |`)].join('\n');
  const CANVAS = {
    nodes: [
      { id: 'tbl', type: 'text', x: 40, y: 40, width: 320, height: 220, text: 'Tall card\n\n' + tallRows },
      { id: 'cal', type: 'text', x: 400, y: 40, width: 320, height: 220, text: '> [!note] Card Callout\n> Body inside card.' },
    ],
    edges: [],
  };
  await open('TN/Board.canvas', CANVAS, 600);

  // New-2: right-clicking a table or callout on an unedited canvas card opens the canvas card menu.
  await click(await point('[data-node-id="tbl"] td', 'row0'), 'right');
  await sleep(150);
  const tblCanvasMenu = await run(() => !!document.querySelector('.canvas-context-menu'));
  check(tblCanvasMenu, 'right-clicking a table on an unedited canvas card opens the canvas card menu');
  await press('Escape');
  await sleep(100);

  await click(await point('[data-node-id="cal"] .callout-title-inner', 'Card Callout'), 'right');
  await sleep(150);
  const calCanvasMenu = await run(() => !!document.querySelector('.canvas-context-menu'));
  check(calCanvasMenu, 'right-clicking a callout on an unedited canvas card opens the canvas card menu');
  await press('Escape');
  await sleep(100);

  // New-1: double-clicking the tall table card, clicking row0, and pressing Tab keeps row0/val0 in view (does NOT jump to row24).
  await double(await point('[data-node-id="tbl"] .canvas-node-content'));
  await sleep(300);
  await click(await point('[data-node-id="tbl"] td', 'row0'));
  await sleep(150);
  await press('Tab');
  await sleep(150);
  const tallScroll = await run(() => {
    const content = document.querySelector('[data-node-id="tbl"] > .canvas-node-content');
    const view = document.querySelector('.canvas-view');
    const cell = document.activeElement?.closest('td');
    const cr = cell?.getBoundingClientRect(), sr = content?.getBoundingClientRect();
    return {
      scrollTop: content?.scrollTop ?? -1,
      boardScrollTop: view?.scrollTop ?? -1,
      boardScrollLeft: view?.scrollLeft ?? -1,
      cellText: cell?.textContent?.trim() ?? null,
      inView: !!(cr && sr && cr.top >= sr.top - 2 && cr.bottom <= sr.bottom + 2),
    };
  });
  check(
    tallScroll.cellText === 'val0' && tallScroll.inView && tallScroll.scrollTop < 80 && tallScroll.boardScrollTop === 0 && tallScroll.boardScrollLeft === 0,
    `Tab in a tall table inside a canvas card keeps the active cell in view (${JSON.stringify(tallScroll)})`,
  );
  await press('Escape');
});
