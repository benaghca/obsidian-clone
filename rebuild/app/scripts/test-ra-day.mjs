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
  //    save wrote over it. Now both are kept.
  const NOTE = 'RA sync.md';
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
  // The phone adds a task while the typing above waits for its save.
  await run(async (path) => {
    const { api } = await import('/src/api.ts');
    await api.writeNote(path, '# Day\n\n## Plan\n- one\n- from phone\n\n## Notes\n');
    await ws.editors.reload(path);
  }, NOTE);
  await type(' and more');
  await sleep(800);
  const synced = await run(async (path) => {
    const { api } = await import('/src/api.ts');
    return { disk: await api.readNote(path), doc: ws.editors.viewOf(ws.activeGroup).state.doc.toString() };
  }, NOTE);
  const both = '# Day\n\n## Plan\n- one\n- from phone\n\n## Notes\nTyping here and more';
  check(synced.doc === both, `the editor shows the synced task and the typing (${JSON.stringify(synced.doc)})`);
  check(synced.disk === both, 'the save on disk keeps the synced task and the typing');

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
});
