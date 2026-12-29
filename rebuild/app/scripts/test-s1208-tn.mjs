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
  const rightClickInstant = async (target) => {
    if (!target) return { open: false, instant: false, items: [], enabled: [], ms: Infinity };
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...target });
    await run(() => { window.__tnMenuT0 = performance.now(); });
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...target, button: 'right', clickCount: 1 });
    const state = await run(() => {
      const ms = performance.now() - window.__tnMenuT0;
      const m = document.querySelector('.menu');
      if (!m) return { open: false, instant: false, items: [], enabled: [], ms };
      const cs = getComputedStyle(m);
      const items = [...m.querySelectorAll('.menu-item')];
      return {
        open: true,
        instant: cs.animationName === 'none' && parseFloat(cs.animationDuration) === 0 && parseFloat(cs.transitionDuration) === 0,
        items: items.map((e) => e.textContent?.trim() ?? ''),
        enabled: items.filter((e) => !e.classList.contains('is-disabled')).map((e) => e.textContent?.trim() ?? ''),
        ms,
      };
    });
    return state;
  };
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

  // Title right-click opens menu instantly (no sleep/animation) and puts caret on the title.
  let m = await rightClickInstant(await point('.callout-title-inner', 'Title with'));
  let ed = await editor();
  check(m.open && m.instant && m.items.includes('Paste') && ed.from >= CALLOUT_NOTE.indexOf('Title with') && ed.from <= CALLOUT_NOTE.indexOf('\n> Body'), `right-clicking drawn callout title opens menu instantly on title (${JSON.stringify({ open: m.open, instant: m.instant, ms: Math.round(m.ms), from: ed.from })})`);
  await press('Escape');
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(100);

  // Link in callout title right-click shows link items instantly.
  m = await rightClickInstant(await point('.callout-title-inner [data-href]', 'Welcome'));
  check(m.open && m.instant && m.items.includes('Open in new tab') && m.items.includes('Edit link'), `right-clicking wikilink in callout title shows link items instantly (${JSON.stringify(m.items)})`);
  await press('Escape');
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(100);

  // Body right-click opens menu instantly and Paste inserts into the exact body line.
  await run(() => navigator.clipboard.writeText('PASTED'));
  m = await rightClickInstant(await point('.callout-content .cm-line', 'Body line'));
  check(m.open && m.instant && m.items.includes('Paste'), 'right-clicking drawn callout body opens menu instantly');
  await choose('Paste');
  const pastedLines = (await doc()).split('\n');
  check(
    pastedLines[2] === '> [!note] Title with [[Welcome]]' &&
    pastedLines[3]?.includes('PASTED') &&
    pastedLines[3]?.includes('Body line') &&
    pastedLines[4] === '> - [ ] Unchecked callout task',
    `Paste from callout menu inserts into the exact callout body line (${JSON.stringify(pastedLines.slice(2, 5))})`,
  );
  await chord('z');
  await sleep(120);
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(100);

  // Inline math inside drawn callout shows "Copy as LaTeX" instantly.
  m = await rightClickInstant(await point('.callout-content [data-math]'));
  check(m.open && m.instant && m.items.includes('Copy as LaTeX'), `right-clicking math in drawn callout offers Copy as LaTeX instantly (${JSON.stringify(m.items)})`);
  await press('Escape');
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(100);

  // Right-clicking a task checkbox inside a drawn callout does NOT toggle the task, and opens the menu instantly.
  m = await rightClickInstant(await point('.callout-content input[type="checkbox"]'));
  check(m.open && m.instant && (await doc()).includes('> - [ ] Unchecked callout task'), `right-clicking callout task checkbox opens menu instantly without toggling task (${JSON.stringify({ open: m.open })})`);
  await press('Escape');
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(100);

  // Nested callout right-click places caret inside the inner callout's exact body bounds.
  m = await rightClickInstant(await point('.callout .callout .callout-content .cm-line', 'Inner body words.'));
  ed = await editor();
  const innerStart = CALLOUT_NOTE.indexOf('Inner body words.');
  const innerEnd = innerStart + 'Inner body words.'.length;
  check(m.open && m.instant && ed.from >= innerStart && ed.from <= innerEnd, `right-clicking nested callout body opens menu inside inner callout (${JSON.stringify({ open: m.open, from: ed.from, innerStart, innerEnd })})`);
  await press('Escape');
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(100);

  // Collapsed callout title right-click opens menu instantly and leaving keeps it collapsed.
  m = await rightClickInstant(await point('.callout.is-collapsed .callout-title-inner', 'Folded Tip'));
  check(m.open && m.instant, 'right-clicking collapsed callout title opens menu instantly');
  await press('Escape');
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(120);
  check(await run(() => !!document.querySelector('.callout[data-callout="tip"].is-collapsed')), 'collapsed callout stays collapsed after right-click');

  // Ctrl+A -> right-click callout keeps selection and enables Copy/Cut instantly.
  await chord('a');
  await sleep(100);
  m = await rightClickInstant(await point('.cm-line', 'Body line'));
  ed = await editor();
  check(m.open && m.instant && ed.from === 0 && ed.to === ed.doc.length && m.enabled.includes('Copy') && m.enabled.includes('Cut'), `Ctrl+A then right-clicking callout keeps selection (${JSON.stringify({ from: ed.from, to: ed.to, enabled: m.enabled })})`);
  await press('Escape');
  await click(await point('.cm-line', 'Intro line.'));
  await sleep(100);

  // Reading view: right-clicking callout opens Reading view menu instantly without switching to source.
  await chord('e');
  await sleep(200);
  m = await rightClickInstant(await point('.callout-title-inner [data-href]', 'Welcome'));
  check(m.open && m.instant && m.items.includes('Open in new tab') && !m.items.includes('Paste'), `Reading view right-click on callout link opens Reading menu instantly (${JSON.stringify(m.items)})`);
  await press('Escape');
  await chord('e');
  await sleep(150);

  // ---- 1b. Fix r2 SHOULD-FIX 1: right-clicking an embedded task on a host task line (or a plain task) does not toggle any task
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('TN/SubTask.md', '- [ ] Embedded sub task\n');
    await ws.vault.refreshFiles();
  });
  const HOST_TASK_NOTE = 'Intro.\n\n- [ ] Plain host task\n- [ ] ![[TN/SubTask]]\n\n> [!note] Embedded Box\n> ![[TN/SubTask]]\n';
  await open('TN/HostTask.md', HOST_TASK_NOTE, 400);
  await click(await point('.cm-line', 'Intro.'));
  await sleep(100);

  // Right-click the embedded task checkbox on the host task line: neither host task nor embedded task toggles, and contextmenu bubbles.
  // (Standalone NoteEmbedWidget has no editor context menu of its own, unlike CalloutWidget below.)
  await run(() => {
    window.__tnEmbedCtx = false;
    const emb = document.querySelector('.cm-line .markdown-embed');
    emb?.addEventListener('contextmenu', () => { window.__tnEmbedCtx = true; }, { once: true });
  });
  const embeddedBox = await run(() => {
    const box = document.querySelector('.cm-line .markdown-embed input[type="checkbox"]');
    if (!box) return null;
    const r = box.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await rightClickInstant(embeddedBox);
  const subAfterRight = await run(async () => {
    const { api } = await import('/src/api.ts');
    return api.readNote('TN/SubTask.md');
  });
  const embedCtxReached = await run(() => !!window.__tnEmbedCtx);
  const hostAfterRight = await doc();
  check(
    embedCtxReached && hostAfterRight.includes('- [ ] ![[TN/SubTask]]') && subAfterRight.includes('- [ ] Embedded sub task'),
    `right-clicking embedded task checkbox lets contextmenu through without toggling host or embedded task (${JSON.stringify({ embedCtxReached, host: hostAfterRight, sub: subAfterRight })})`,
  );
  await press('Escape');
  await sleep(80);

  // Right-click an embedded task checkbox inside a drawn callout: opens the callout menu instantly without toggling.
  const calloutEmbedBox = await run(() => {
    const box = document.querySelector('.cm-callout .markdown-embed input[type="checkbox"]');
    if (!box) return null;
    const r = box.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  m = await rightClickInstant(calloutEmbedBox);
  const subAfterCalloutRight = await run(async () => {
    const { api } = await import('/src/api.ts');
    return api.readNote('TN/SubTask.md');
  });
  check(
    m.open && m.instant && (await doc()).includes('- [ ] ![[TN/SubTask]]') && subAfterCalloutRight.includes('- [ ] Embedded sub task'),
    `right-clicking embedded task checkbox in callout opens menu instantly without toggling host or embedded task (${JSON.stringify({ open: m.open, instant: m.instant, sub: subAfterCalloutRight })})`,
  );
  await press('Escape');
  await sleep(80);

  // Right-click the plain host task checkbox: must not toggle it and opens the editor menu instantly.
  const plainBox = await run(() => {
    const line = [...document.querySelectorAll('.cm-line')].find((el) => el.textContent.includes('Plain host task'));
    const box = line?.querySelector('input[type="checkbox"]');
    if (!box) return null;
    const r = box.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  m = await rightClickInstant(plainBox);
  const plainChecked = await run(() => {
    const line = [...document.querySelectorAll('.cm-line')].find((el) => el.textContent.includes('Plain host task'));
    return !!line?.querySelector('input[type="checkbox"]')?.checked;
  });
  check(
    m.open && m.instant && !plainChecked && (await doc()).includes('- [ ] Plain host task'),
    `right-clicking plain task checkbox opens menu instantly without toggling task (${JSON.stringify({ open: m.open, instant: m.instant, plainChecked, doc: await doc() })})`,
  );
  await press('Escape');
  await sleep(80);

  // Left-clicking the embedded task checkbox still toggles only the embedded note (not the host task).
  const embeddedBoxNow = await run(() => {
    const box = document.querySelector('.cm-line .markdown-embed input[type="checkbox"]');
    if (!box) return null;
    const r = box.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await click(embeddedBoxNow);
  await sleep(150);
  const subAfterLeft = await run(async () => {
    const { api } = await import('/src/api.ts');
    await ws.editors.flush();
    return {
      doc: ws.editors.doc('TN/SubTask.md')?.toString() ?? null,
      disk: await api.readNote('TN/SubTask.md'),
      checked: !!document.querySelector('.cm-line .markdown-embed input[type="checkbox"]')?.checked,
    };
  });
  check(
    (await doc()).includes('- [ ] ![[TN/SubTask]]') && subAfterLeft.disk.includes('- [x] Embedded sub task') && subAfterLeft.checked,
    `left-clicking embedded task checkbox still toggles only the embedded note (${JSON.stringify({ host: await doc(), sub: subAfterLeft })})`,
  );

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

  // Verify footnotes, escaped wikilinks, reference-style Markdown links, and context changes inside single-cell repaint.
  await open(
    'TN/CellRich.md',
    'Lead.\n\n| Col | Notes | Ref |\n| --- | ----- | --- |\n| one | [[Welcome\\|Home]] [^f1] | [Ref Label][ref] [draft] |\n\n[ref]: https://example.com\n[^f1]: Note text.\n',
    300,
  );
  await click(await point('td', 'one'));
  await sleep(100);
  await press('Tab');
  await sleep(100);
  await press('Tab');
  await sleep(100);
  await press('Escape');
  await sleep(120);
  const rich = await run(() => {
    const tds = [...document.querySelectorAll('.cm-table-widget td')];
    const notesTd = tds.find((el) => el.textContent.includes('Home'));
    const refTd = tds.find((el) => el.textContent.includes('Ref Label'));
    return {
      link: notesTd?.querySelector('[data-href]')?.textContent ?? null,
      fn: notesTd?.querySelector('.cm-footnote-ref')?.textContent ?? null,
      refLinks: [...(refTd?.querySelectorAll('.cm-link') ?? [])].map((el) => el.textContent),
      draftText: refTd?.textContent ?? null,
    };
  });
  check(
    rich.link === 'Home' && rich.fn === '1' && rich.refLinks.length === 1 && rich.refLinks[0] === 'Ref Label' && rich.draftText?.includes('[draft]'),
    `single-cell repaint preserves aliased wikilinks, footnote refs, and reference-style links (${JSON.stringify(rich)})`,
  );

  // Context change outside the table: adding an earlier footnote renumbers [^f1] from 1 -> 2, and single-cell repaint keeps 2.
  await click(await point('.cm-line', 'Lead.'));
  await press('End');
  await typeKeys(' [^f0]');
  await click(await point('.cm-line', '[^f1]: Note text.'));
  await press('End');
  await press('Enter');
  await typeKeys('[^f0]: Earlier.');
  await sleep(150);
  const fnAfterContext = await run(() => document.querySelector('.cm-table-widget .cm-footnote-ref')?.textContent ?? null);
  await click(await point('td', 'one'));
  await sleep(80);
  await press('Tab');
  await sleep(80);
  await press('Escape');
  await sleep(100);
  const fnAfterSingleRepaint = await run(() => document.querySelector('.cm-table-widget .cm-footnote-ref')?.textContent ?? null);
  check(
    fnAfterContext === '2' && fnAfterSingleRepaint === '2',
    `table footnote ref updates on outside context change and stays accurate after single-cell repaint (${JSON.stringify({ fnAfterContext, fnAfterSingleRepaint })})`,
  );

  // ---- 3b. Fix r2 SHOULD-FIX 2: unchanged table cells update unresolved-link styling on external target create & delete
  await open(
    'TN/TableLinks.md',
    '| Item | Wiki | Markdown |\n| ---- | ---- | -------- |\n| one  | [[TN/LinkTarget]] | [Target](TN/LinkTarget.md) |\n| two  | stay | plain |\n',
    300,
  );
  const linkStates = () => run(() => {
    const links = [...document.querySelectorAll('.cm-table-widget [data-href]')];
    const wiki = links.find((el) => el.getAttribute('data-href') === 'TN/LinkTarget');
    const md = links.find((el) => el.getAttribute('data-href') === 'TN/LinkTarget.md');
    return {
      wikiUnresolved: wiki?.classList.contains('is-unresolved') ?? null,
      mdUnresolved: md?.classList.contains('is-unresolved') ?? null,
    };
  });
  const beforeCreate = await linkStates();
  check(beforeCreate.wikiUnresolved === true && beforeCreate.mdUnresolved === true, `table wikilink and markdown link start unresolved (${JSON.stringify(beforeCreate)})`);
  await run(() => {
    const stayTd = [...document.querySelectorAll('.cm-table-widget td')].find((td) => td.textContent === 'stay');
    window.__tnStayNode = stayTd?.firstChild ?? null;
  });

  // External target creation without touching the link cells.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('TN/LinkTarget.md', '# Link Target\n');
    await ws.vault.refreshFiles();
  });
  await sleep(150);
  const afterCreate = await linkStates();
  // Also edit and navigate through an unrelated cell to ensure untouched link cells stay resolved.
  await click(await point('td', 'one'));
  await sleep(80);
  await typeKeys('X');
  await press('Tab');
  await sleep(80);
  await press('Escape');
  await sleep(100);
  const afterCreateNav = await linkStates();
  const stayIntact = await run(() => !!window.__tnStayNode?.isConnected);
  check(
    afterCreate.wikiUnresolved === false && afterCreate.mdUnresolved === false &&
    afterCreateNav.wikiUnresolved === false && afterCreateNav.mdUnresolved === false && stayIntact,
    `creating link target externally resolves untouched table cells without full unrelated-cell rebuild (${JSON.stringify({ afterCreate, afterCreateNav, stayIntact })})`,
  );

  // External target deletion without touching the link cells.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.deletePath('TN/LinkTarget.md', true);
    await ws.vault.refreshFiles();
  });
  await sleep(150);
  const afterDelete = await linkStates();
  await click(await point('td', 'two'));
  await sleep(80);
  await press('Tab');
  await sleep(80);
  await press('Escape');
  await sleep(100);
  const afterDeleteNav = await linkStates();
  check(
    afterDelete.wikiUnresolved === true && afterDelete.mdUnresolved === true &&
    afterDeleteNav.wikiUnresolved === true && afterDeleteNav.mdUnresolved === true,
    `deleting link target externally restores unresolved styling on untouched table cells (${JSON.stringify({ afterDelete, afterDeleteNav })})`,
  );

  // ---- 4. TH-F + New-3: Selection paint cleared on cell click after Ctrl+A, and Ctrl+A + right-click preserves selection
  const SEL_NOTE = 'Before table\n\n| Name | Value |\n| ---- | ----- |\n| Alpha | 10 |\n| Beta | 20 |\n\nAfter table\n';
  await open('TN/Sel.md', SEL_NOTE, 300);
  await click(await point('.cm-line', 'Before table'));
  await chord('a');
  await sleep(100);

  // New-3: Ctrl+A -> right-click table keeps the whole-note selection and opens menu instantly; Copy works.
  m = await rightClickInstant(await point('td', 'Alpha'));
  ed = await editor();
  check(m.open && m.instant && ed.from === 0 && ed.to === SEL_NOTE.length && m.enabled.includes('Copy') && m.enabled.includes('Cut'), `Ctrl+A then right-clicking table preserves whole-note selection (${JSON.stringify({ from: ed.from, to: ed.to, enabled: m.enabled })})`);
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

  // ---- 5. New-1 & New-2 + Fix r2 NIT 1: Canvas cards with tables (tall + wide + zoomed) and callouts
  const tallRows = ['| H1 | H2 |', '| -- | -- |', ...Array.from({ length: 25 }, (_, i) => `| row${i} | val${i} |`)].join('\n');
  const wideTable = [
    '| Col1 | Col2 | Col3 | Col4 | Col5 | Col6 | Col7 | Col8 |',
    '| ---- | ---- | ---- | ---- | ---- | ---- | ---- | ---- |',
    '| w0a  | w0b  | w0c  | w0d  | w0e  | w0f  | w0g  | w0h  |',
    '| w1a  | w1b  | w1c  | w1d  | w1e  | w1f  | w1g  | w1h  |',
  ].join('\n');
  const CANVAS = {
    nodes: [
      { id: 'tbl', type: 'text', x: 40, y: 40, width: 320, height: 220, text: 'Tall card\n\n' + tallRows },
      { id: 'cal', type: 'text', x: 400, y: 40, width: 320, height: 220, text: '> [!note] Card Callout\n> Body inside card.' },
      { id: 'wide', type: 'text', x: 40, y: 300, width: 320, height: 220, text: 'Wide card\n\n' + wideTable },
    ],
    edges: [],
  };
  await open('TN/Board.canvas', CANVAS, 600);

  // New-2: right-clicking a table or callout on an unedited canvas card opens the canvas card menu instantly.
  const rightClickCanvasMenu = async (target) => {
    if (!target) return { open: false, instant: false };
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...target });
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...target, button: 'right', clickCount: 1 });
    return run(() => {
      const m = document.querySelector('.canvas-context-menu');
      if (!m) return { open: false, instant: false };
      const cs = getComputedStyle(m);
      return { open: true, instant: cs.animationName === 'none' && parseFloat(cs.animationDuration) === 0 && parseFloat(cs.transitionDuration) === 0 };
    });
  };
  const tblCanvasMenu = await rightClickCanvasMenu(await point('[data-node-id="tbl"] td', 'row0'));
  check(tblCanvasMenu.open && tblCanvasMenu.instant, 'right-clicking a table on an unedited canvas card opens the canvas card menu instantly');
  await press('Escape');
  await sleep(100);

  const calCanvasMenu = await rightClickCanvasMenu(await point('[data-node-id="cal"] .callout-title-inner', 'Card Callout'));
  check(calCanvasMenu.open && calCanvasMenu.instant, 'right-clicking a callout on an unedited canvas card opens the canvas card menu instantly');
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
  await sleep(120);

  // Fix r2 NIT 1: tabbing into an off-screen column in a wide table inside a canvas card scrolls horizontally, including at non-default zoom.
  const wideMetrics = () => run(() => {
    const content = document.querySelector('[data-node-id="wide"] > .canvas-node-content');
    const widget = document.querySelector('[data-node-id="wide"] .cm-table-widget');
    const view = document.querySelector('.canvas-view');
    const cell = document.activeElement?.closest('td, th');
    const cr = cell?.getBoundingClientRect(), wr = widget?.getBoundingClientRect(), sr = content?.getBoundingClientRect();
    const scaleX = content && content.offsetWidth ? sr.width / content.offsetWidth : 1;
    const visRight = wr && sr ? Math.min(wr.left + (widget.clientLeft + widget.clientWidth) * scaleX, sr.left + (content.clientLeft + content.clientWidth) * scaleX) : 0;
    const visLeft = wr && sr ? Math.max(wr.left + widget.clientLeft * scaleX, sr.left + content.clientLeft * scaleX) : 0;
    return {
      scaleX: Number(scaleX.toFixed(3)),
      widgetScrollLeft: widget?.scrollLeft ?? -1,
      boardScrollTop: view?.scrollTop ?? -1,
      boardScrollLeft: view?.scrollLeft ?? -1,
      cellText: cell?.textContent?.trim() ?? null,
      inViewX: !!(cr && cr.left >= visLeft - 2 && cr.right <= visRight + 2),
    };
  });
  await double(await point('[data-node-id="wide"] .canvas-node-content'));
  await sleep(300);
  await click(await point('[data-node-id="wide"] td', 'w0a'));
  await sleep(120);
  for (let i = 0; i < 7; i++) await press('Tab');
  await sleep(120);
  const wideAt1 = await wideMetrics();
  check(
    wideAt1.cellText === 'w0h' && wideAt1.inViewX && wideAt1.widgetScrollLeft > 0 && wideAt1.boardScrollLeft === 0 && wideAt1.boardScrollTop === 0,
    `Tab into off-screen column in wide canvas table scrolls horizontally (${JSON.stringify(wideAt1)})`,
  );
  await press('Escape');
  await sleep(120);

  // Zoom canvas out (non-default zoom) and verify wide-table horizontal scroll still keeps off-screen column in view.
  await click(await point('[aria-label="Zoom out"]'));
  await sleep(150);
  await double(await point('[data-node-id="wide"] .canvas-node-content'));
  await sleep(300);
  await click(await point('[data-node-id="wide"] td', 'w0a'));
  await sleep(120);
  for (let i = 0; i < 7; i++) await press('Tab');
  await sleep(120);
  const wideZoomed = await wideMetrics();
  check(
    Math.abs(wideZoomed.scaleX - 1) > 0.1 && wideZoomed.cellText === 'w0h' && wideZoomed.inViewX && wideZoomed.widgetScrollLeft > 0 && wideZoomed.boardScrollLeft === 0 && wideZoomed.boardScrollTop === 0,
    `Tab into off-screen column in wide canvas table scrolls horizontally at non-default zoom (${JSON.stringify(wideZoomed)})`,
  );
  await press('Escape');

  // ---- 6. Fix r3: Tab into an oversized wide cell does not yank its start or neighboring column off-screen
  // Reproduces the test-table-links.mjs:280 race deterministically: after Tab moves into a cell wider than
  // .cm-table-widget (col D), scrolling col C into view before rAF must not be overwritten by cellInView
  // scrolling col D to its right edge (which pushed col C off-screen left so clicking col C missed).
  await open(
    'TN/WideScroll.md',
    `| A | B | C | D | E | F |\n| --- | --- | --- | --- | --- | --- |\n| ${'W'.repeat(150)} | x | [[]] | ${'V'.repeat(150)} | | |\n| y | z | [[]] | | | |\n| w | v | | | | |\n\nAfter.\n`,
    300,
  );
  const wideCellSel = (r, c) => `.cm-content table tbody tr:nth-child(${r}) > :nth-child(${c})`;
  await run((sel) => {
    const w = document.querySelector('.cm-table-widget');
    w.scrollLeft = 0;
    w.scrollLeft += document.querySelector(sel).getBoundingClientRect().left - 450;
  }, wideCellSel(2, 3));
  await sleep(100);
  await click(await point(wideCellSel(2, 3)));
  await sleep(100);
  // Press Tab into oversized col D, then in the same frame (microtask before rAF) position col C at x=450 and wait for rAF.
  await run((sel) => {
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Tab') return;
      queueMicrotask(() => {
        const w = document.querySelector('.cm-table-widget');
        w.scrollLeft = 0;
        w.scrollLeft += document.querySelector(sel).getBoundingClientRect().left - 450;
      });
    }, { capture: true, once: true });
  }, wideCellSel(3, 3));
  await press('Tab');
  await sleep(120);
  const afterTabScroll = await run((sel) => {
    const w = document.querySelector('.cm-table-widget');
    const c3 = document.querySelector(sel).getBoundingClientRect();
    const wr = w.getBoundingClientRect();
    return {
      c3Left: Math.round(c3.left),
      c3Right: Math.round(c3.right),
      wLeft: Math.round(wr.left),
      wRight: Math.round(wr.right),
      inView: c3.left >= wr.left - 2 && c3.right <= wr.right + 2,
    };
  }, wideCellSel(3, 3));
  check(
    afterTabScroll.inView,
    `deferred cellInView after Tab into oversized col D does not yank col C off-screen (${JSON.stringify(afterTabScroll)})`,
  );
  const c3Right = await run((sel) => {
    const r = document.querySelector(sel).getBoundingClientRect();
    return { x: r.right - 3, y: r.top + r.height / 2 };
  }, wideCellSel(3, 3));
  await click(c3Right);
  await sleep(100);
  await typeKeys(' [[');
  await sleep(100);
  await run(() => { document.querySelector('.cm-table-widget').scrollLeft = 0; });
  await sleep(150);
  await press('Escape');
  await sleep(120);
  const row3ColC = (await doc()).split('\n')[4]?.split('|')[3]?.trim() ?? '';
  check(
    row3ColC === '[[]]',
    `clicking col C after Tab into oversized col D writes and preserves [[]] on Escape (${JSON.stringify(row3ColC)})`,
  );
  // Tabbing into an off-screen oversized col D from scrollLeft=0 still brings its start into view.
  await run((sel) => {
    const w = document.querySelector('.cm-table-widget');
    w.scrollLeft = 0;
    w.scrollLeft += document.querySelector(sel).getBoundingClientRect().left - 450;
  }, wideCellSel(3, 3));
  await click(await point(wideCellSel(3, 3)));
  await sleep(80);
  await run(() => { document.querySelector('.cm-table-widget').scrollLeft = 0; });
  await press('Tab');
  await sleep(120);
  const colDStart = await run((sel) => {
    const w = document.querySelector('.cm-table-widget');
    const wr = w.getBoundingClientRect();
    const d3 = document.querySelector(sel).getBoundingClientRect();
    return { dLeft: Math.round(d3.left), wLeft: Math.round(wr.left), wRight: Math.round(wr.right), scrollLeft: Math.round(w.scrollLeft) };
  }, wideCellSel(3, 4));
  check(
    colDStart.scrollLeft > 0 && colDStart.dLeft >= colDStart.wLeft - 2 && colDStart.dLeft < colDStart.wRight - 20,
    `Tab into off-screen oversized col D brings its start into view (${JSON.stringify(colDStart)})`,
  );
});
