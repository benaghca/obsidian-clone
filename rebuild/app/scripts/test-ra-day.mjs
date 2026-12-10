// S1208 RA: regressions found by walking a working day in the real Tauri app.
// Headless Chromium against the Vite dev server and the mock vault, with real
// pointer and key events.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ run, send, click, check, press }) => {
  const frames = () => run(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  /** Real key presses, one character at a time (as the math typing test sends them). */
  const type = async (text) => {
    for (const ch of text) {
      if (ch === '\n') { await press('Enter'); continue; }
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
  };
  const typeKey = async (ch) => {
    const code = `Key${ch.toUpperCase()}`;
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, code, text: ch, windowsVirtualKeyCode: ch.toUpperCase().charCodeAt(0) });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, code, windowsVirtualKeyCode: ch.toUpperCase().charCodeAt(0) });
  };

  // 1. Reopening a split of [note | canvas] (or [note | base]) with the note's pane active: the
  //    board used to focus itself as it was drawn, which made its pane the active one, so the
  //    keys typed after a restart went nowhere and the backlinks pane showed "No file is open".
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('RA restore.md', 'First line\nSecond line');
    await api.createNote('RA board.canvas', JSON.stringify({ nodes: [{ id: 'a', type: 'text', text: 'A', x: 0, y: 0, width: 250, height: 160 }], edges: [] }));
    await api.createNote('RA table.base', 'views:\n  - type: table\n    name: Table\n');
    await ws.vault.refreshFiles();
  });
  for (const board of ['RA board.canvas', 'RA table.base']) {
    await run(async (board) => {
      ws.closeTabs([...ws.layout.tabs()]);
      await ws.open('RA restore.md');
      ws.split(ws.active, 'right');
      await ws.open(board);
    }, board);
    await sleep(400);
    // Click at the end of the note's first line (the pane on the left).
    const end = await run(() => {
      const view = ws.editors.viewOf(ws.layout.groups()[0]);
      const r = view.coordsAtPos(view.state.doc.line(1).to);
      return { x: r.right + 2, y: (r.top + r.bottom) / 2 };
    });
    await click(end);
    await sleep(100);
    check(await run(() => ws.layout.groups().indexOf(ws.activeGroup)) === 0, `${board}: the note's pane is active before the restart`);
    await run(async () => {
      const saved = JSON.parse(JSON.stringify(ws.saveLayout()));
      await ws.restoreLayout(saved);
    });
    await frames();
    await sleep(300);
    const after = await run(() => ({
      active: ws.layout.groups().indexOf(ws.activeGroup),
      types: ws.layout.groups().map((g) => g.active.type ?? 'note'),
      focusInNote: !!document.activeElement?.closest('.cm-editor') && ws.editors.viewOf(ws.layout.groups()[0]).hasFocus,
    }));
    check(after.types[1] === (board.endsWith('.canvas') ? 'canvas' : 'base'), `${board}: the board is back in the right pane`);
    check(after.active === 0, `${board}: the note's pane is still the active one after the restore (was ${after.active})`);
    check(after.focusInNote, `${board}: the keyboard is in the note after the restore`);
    await typeKey('z');
    await sleep(100);
    const text = await run(() => ws.editors.viewOf(ws.layout.groups()[0]).state.doc.toString());
    check(text.startsWith('First linez'), `${board}: a key typed after the restore lands in the note at its caret (${JSON.stringify(text.slice(0, 14))})`);
    await run(() => {
      const view = ws.editors.viewOf(ws.layout.groups()[0]);
      view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'First line\nSecond line' } });
    });
  }

  // Opening a board in the active pane still gives it the keyboard.
  await run(async () => {
    ws.closeTabs([...ws.layout.tabs()]);
    await ws.open('RA board.canvas');
  });
  await sleep(400);
  check(await run(() => !!document.activeElement?.closest('.canvas-view')), 'a canvas opened in the active pane takes the keyboard');

  // 2. A sync that lands while you type (before the 300 ms save) used to be dropped, and the next
  //    save wrote over it. The page's watcher can be 100 ms or more late, so the save itself must
  //    not replace a file it has not seen: it is refused, merges what it found and writes again.
  //    The mock vault tells this page nothing about the write below, as a late watcher.
  const NOTE = 'RA sync.md';
  const disk = (path) => run(async (path) => { const { api } = await import('/src/api.ts'); return api.readNote(path); }, path);
  const doc = () => run(() => ws.editors.viewOf(ws.activeGroup).state.doc.toString());
  const outside = (path, text) => run(async (path, text) => { const { api } = await import('/src/api.ts'); await api.writeNote(path, text); }, path, text);
  await run(async (path) => {
    const { api } = await import('/src/api.ts');
    await api.createNote(path, '# Day\n\n## Plan\n- one\n\n## Notes\n');
    await ws.vault.refreshFiles();
    ws.closeTabs([...ws.layout.tabs()]);
    await ws.open(path);
    const view = ws.editors.viewOf(ws.activeGroup);
    view.focus();
    view.dispatch({ selection: { anchor: view.state.doc.length } });
  }, NOTE);
  await sleep(200);
  await type('Typing here');
  // The phone's save lands between two keys, inside the save delay.
  await outside(NOTE, '# Day\n\n## Plan\n- one\n- from phone\n\n## Notes\n');
  await type(' and more');
  await sleep(800);
  const both = '# Day\n\n## Plan\n- one\n- from phone\n\n## Notes\nTyping here and more';
  check(await disk(NOTE) === both, `an outside save arrives between two keys and the watcher is late: the file keeps the synced task and the typing (${JSON.stringify(await disk(NOTE))})`);
  check(await doc() === both, 'the editor shows the synced task and the typing');
  // The watcher's event, late: nothing changes and nothing is written again.
  await run((path) => ws.editors.reload(path), NOTE);
  await sleep(400);
  check(await doc() === both && await disk(NOTE) === both, 'the late watcher event changes nothing');

  //    Both sides change the same line: the typing stays, the phone's version is kept as a copy that
  //    the file list shows, and no line is a mix of the two.
  await run(() => { const view = ws.editors.viewOf(ws.activeGroup); view.focus(); view.dispatch({ selection: { anchor: view.state.doc.toString().indexOf('- one') + 5 } }); });
  await type(' and two');
  await outside(NOTE, both.replace('- one', '- one, done'));
  await sleep(800);
  const mine = both.replace('- one', '- one and two');
  check(await disk(NOTE) === mine && await doc() === mine, `the same line changed on both sides keeps the typed line whole (${JSON.stringify(await disk(NOTE))})`);
  const copy = await run(() => ws.vault.files.map((f) => f.path).find((p) => p.startsWith('RA sync (conflicted copy ')));
  check(!!copy && await disk(copy) === both.replace('- one', '- one, done'), `the phone's version is kept as ${copy}`);
  check(await run((copy) => !!document.querySelector(`.nav-files .tree-item-self[data-path=${JSON.stringify(copy)}]`), copy), 'the copy is in the file list');
  check(await run(() => [...document.querySelectorAll('.notice')].some((n) => n.textContent.includes('conflicted copy'))), 'a notice names the copy');

  // 3. $$, Enter, a formula, Enter, $$: the block closes once (no stray $$ opening a second block).
  await run(() => {
    const view = ws.editors.viewOf(ws.activeGroup);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'Sum:\n\n' }, selection: { anchor: 6 } });
    view.focus();
  });
  await sleep(60);
  await type('$$\nx^2\n$$');
  await sleep(60);
  const math = await run(() => {
    const view = ws.editors.viewOf(ws.activeGroup);
    const d = view.state.doc.toString(), h = view.state.selection.main.head;
    return d.slice(0, h) + '|' + d.slice(h);
  });
  check(math === 'Sum:\n\n$$\nx^2\n$$|', `typing $$ to close a block steps onto its closer (${JSON.stringify(math)})`);

  // 4. The day's pointer work, with real pointer events: a control that only shows on hover, a
  //    right-click menu that is there at once, and a card dragged on the canvas.
  const moveTo = (p) => send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p });
  await run(() => {
    const view = ws.editors.viewOf(ws.activeGroup);
    view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '# Day\n\n## Plan\n- one\n- two\n\n## Notes\nText' } });
  });
  await sleep(150);
  const heading = await run(() => {
    const line = [...ws.editors.viewOf(ws.activeGroup).dom.querySelectorAll('.cm-line')].find((l) => l.textContent.includes('Plan'));
    const r = line.getBoundingClientRect();
    return { x: r.left + 40, y: r.top + r.height / 2 };
  });
  const arrowShown = () => run(() => [...ws.editors.viewOf(ws.activeGroup).dom.querySelectorAll('.cm-fold-indicator.mod-hover')].some((el) => !el.hidden));
  await moveTo({ x: heading.x + 400, y: heading.y + 300 });
  await sleep(80);
  check(!await arrowShown(), 'hover: a heading\'s fold arrow is hidden while the pointer is elsewhere');
  await moveTo(heading);
  await sleep(80);
  check(await arrowShown(), 'hover: the fold arrow shows while the pointer is on the heading');
  const arrow = await run(() => {
    const el = [...ws.editors.viewOf(ws.activeGroup).dom.querySelectorAll('.cm-fold-indicator.mod-hover')].find((e) => !e.hidden);
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await click(arrow);
  await sleep(80);
  check(await run(() => !!ws.editors.viewOf(ws.activeGroup).dom.querySelector('.cm-foldPlaceholder')), 'hover: clicking the arrow folds the section');
  await click(arrow);
  await sleep(80);
  check(await run(() => !ws.editors.viewOf(ws.activeGroup).dom.querySelector('.cm-foldPlaceholder')), 'hover: clicking it again unfolds it');

  const row = `.nav-files .tree-item-self[data-path=${JSON.stringify(NOTE)}]`;
  const at = await run((row) => { const r = document.querySelector(row).getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, row);
  await moveTo(at);
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...at, button: 'right', clickCount: 1 });
  // No sleep: the menu is there as soon as the right-click has been handled.
  check(await run(() => document.querySelectorAll('.menu .menu-item').length > 3), 'right-click: the file menu is open at once');
  await press('Escape');
  await sleep(50);
  check(await run(() => !document.querySelector('.menu')), 'right-click: Escape closes the menu');

  await run(async () => { ws.closeTabs([...ws.layout.tabs()]); await ws.open('RA board.canvas'); });
  await sleep(400);
  const card = await run(() => { const r = document.querySelector('.canvas-node').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + 12 }; });
  const before = await run(() => document.querySelector('.canvas-node').getBoundingClientRect().left);
  await moveTo(card);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...card, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 8; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: card.x + 15 * i, y: card.y, buttons: 1 });
    await sleep(16);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: card.x + 120, y: card.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(500);
  const moved = await run(() => document.querySelector('.canvas-node').getBoundingClientRect().left);
  const saved = JSON.parse(await disk('RA board.canvas')).nodes[0].x;
  check(moved - before > 60, `drag: the card follows the pointer (${Math.round(moved - before)} px)`);
  check(saved > 0, `drag: the moved card is saved in the .canvas file (x ${saved})`);
});
