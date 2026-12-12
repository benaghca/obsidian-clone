// S1208 SK: fixes from the fifth real-app day (rebuild/S1208_SK_FINDINGS.md).
//
// 1. A note opened in Reading view starts at its top, with its inline title in
//    view. In the app it opened 76px down, the title hidden. WebKitGTK's user
//    agent says "Version/60.5 Safari/605.1.15", so CodeMirror's workaround for
//    Safari 26 ("breaks preventScroll support") turns preventScroll off at
//    load: every focus is plain, CodeMirror restores the scroll at once, and
//    WebKit scrolls the focused content's top edge into view a moment later.
//    This page gets WebKitGTK's user agent and vendor before the app loads, and
//    a focus() that moves focus without preventScroll scrolls the element into
//    view a moment later, as WebKit's does. A focus() on the element that
//    already has focus does nothing, as the HTML focusing steps say.
// 2. Renaming or moving a file points the boards' file cards at its new path,
//    as Obsidian does. They kept the old path and showed "File not found".
//    Checked with the board open (its own model changes and saves) and closed
//    (the file is rewritten), for a note's rename and its folder's rename.
import { withBrowser, sleep } from './browser.mjs';

// navigator.userAgent of the real app (WebKitGTK), read in the S1208 SK day.
const WEBKITGTK_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/60.5 Safari/605.1.15';

await withBrowser(async ({ send, run, key, press, chord, click, check }) => {
  const until = async (test, tries = 60) => { for (let i = 0; i < tries; i++) { if (await test()) return true; await sleep(50); } return false; };
  const type = async (text) => {
    for (const c of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c, unmodifiedText: c });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: c });
    }
  };

  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    Object.defineProperty(Navigator.prototype, 'userAgent', { get: () => ${JSON.stringify(WEBKITGTK_UA)} });
    Object.defineProperty(Navigator.prototype, 'vendor', { get: () => 'Apple Computer, Inc.' });
    const focus = HTMLElement.prototype.focus;
    HTMLElement.prototype.focus = function (options) {
      if (document.activeElement === this) return;
      const prevent = !!(options && options.preventScroll);
      focus.call(this, { preventScroll: true });
      if (!prevent) setTimeout(() => this.isConnected && this.scrollIntoView({ block: 'nearest' }), 30);
    };
  })();` });
  await run(() => { window.__stale = true; location.reload(); });
  check(await until(() => run(() => !window.__stale && !!window.ws?.active?.path).catch(() => false), 100), 'the app starts with WebKitGTK\'s user agent and focus() behaviour');
  await sleep(300);

  // --- 1. Reading view opens a note at its top ---
  const open = async (name) => {
    await chord('o');
    await sleep(150);
    await type(name);
    await sleep(250);
    await press('Enter');
    await until(() => run((name) => ws.active.path?.endsWith(`/${name}.md`) || ws.active.path === `${name}.md`, name));
    await sleep(400);
  };
  const place = () => run(() => {
    const scroller = [...document.querySelectorAll('.mod-active .view-content')].find((el) => el.getBoundingClientRect().height > 0);
    const title = scroller?.querySelector('.inline-title');
    const s = scroller?.getBoundingClientRect(), t = title?.getBoundingClientRect();
    return { path: ws.active.path, mode: ws.active.mode, top: scroller ? Math.round(scroller.scrollTop) : null, title: t && s ? Math.round(t.top - s.top) : null, focus: document.activeElement?.className ?? '' };
  });
  const notes = await run(() => ws.vault.notes.filter((n) => !n.path.includes('/')).slice(0, 4).map((n) => n.name));
  await open(notes[0]);
  await chord('e');
  check(await until(() => run(() => ws.active.mode === 'reading')), 'Ctrl+E puts the note in Reading view');
  await sleep(300);
  for (const name of notes.slice(1)) {
    await open(name);
    const at = await place();
    check(at.mode === 'reading' && at.top === 0 && at.title !== null && at.title >= 0,
      `"${name}" opened in Reading view starts at its top, its inline title in view (scrolled ${at.top}px, title at ${at.title}px)`);
    check(/cm-content/.test(at.focus), `"${name}" has the keyboard focus (${at.focus})`);
  }
  await chord('e');
  check(await until(() => run(() => ws.active.mode !== 'reading')), 'Ctrl+E goes back to Live Preview');

  // --- 2. File cards follow a rename or move ---
  const BOARD = 'SK board.canvas';
  const board = {
    nodes: [
      { id: 'note', type: 'file', file: 'SK/Ref note.md', subpath: '#Plan', x: 0, y: 0, width: 320, height: 240 },
      { id: 'pic', type: 'file', file: 'Attachments/diagram.png', x: 360, y: 0, width: 200, height: 160 },
      { id: 'words', type: 'text', text: 'See [[Ref note]]', x: 0, y: 300, width: 260, height: 80, grove: 'kept' },
    ],
    edges: [{ id: 'e1', fromNode: 'words', fromSide: 'top', toNode: 'note', toSide: 'bottom' }],
  };
  await run(async (BOARD, text) => {
    const { api } = await import('/src/api.ts');
    const { settings } = await import('/src/settings/store.ts');
    await settings.set('app.json', 'alwaysUpdateLinks', true);
    await api.createFolder('SK');
    await api.createNote('SK/Ref note.md', '# Ref note\n\n## Plan\n\nShip it.\n');
    await api.createNote(BOARD, text);
    await ws.vault.refreshFiles();
  }, BOARD, JSON.stringify(board, null, '\t'));
  const read = (path) => run(async (path) => { const { api } = await import('/src/api.ts'); try { return await api.readNote(path); } catch { return null; } }, path);
  const cards = async (path) => { const text = await read(path); try { return JSON.parse(text); } catch { return null; } };
  const row = (path) => `.nav-files .tree-item-self[data-path=${JSON.stringify(path)}]`;
  const rename = async (path, name) => {
    await run((sel) => document.querySelector(sel)?.scrollIntoView({ block: 'center' }), row(path));
    await sleep(100);
    await click(row(path), 'right');
    check(await until(() => run(() => [...document.querySelectorAll('.menu .menu-item')].some((e) => e.textContent.trim() === 'Rename...'))), `right-click on ${path} shows Rename...`);
    const item = await run(() => { const r = [...document.querySelectorAll('.menu .menu-item')].find((e) => e.textContent.trim() === 'Rename...').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await click(item);
    await until(() => run(() => !!document.activeElement?.closest('.tree-item-inner[contenteditable]')));
    await chord('a');
    await type(name);
    await press('Enter');
  };
  // Show the folder, open the board to the right.
  if (!(await run((sel) => !!document.querySelector(sel), row('SK/Ref note.md')))) await click(row('SK'));
  await until(() => run((sel) => !!document.querySelector(sel), row('SK/Ref note.md')));
  await run((BOARD) => ws.open(BOARD, { where: 'right' }), BOARD);
  const shown = () => run(() => document.querySelector('.canvas-node[data-node-id="note"]')?.textContent.replace(/\s+/g, ' ').trim() ?? '');
  check(await until(() => shown().then((t) => t.includes('Ship it'))), `the board shows the note's card (${(await shown()).slice(0, 80)})`);

  await rename('SK/Ref note.md', 'Ref renamed');
  check(await until(() => read('SK/Ref renamed.md').then((t) => t !== null)), 'the note is renamed from its file menu');
  check(await until(() => cards(BOARD).then((b) => b?.nodes?.[0]?.file === 'SK/Ref renamed.md'), 80),
    `with the board open, its file card points at SK/Ref renamed.md on disk (${(await cards(BOARD))?.nodes?.[0]?.file})`);
  check(await until(() => shown().then((t) => t.includes('Ship it') && !t.includes('File not found'))), `the open board still shows the note (${(await shown()).slice(0, 80)})`);
  let after = await cards(BOARD);
  check(after?.nodes?.[0]?.subpath === '#Plan' && after?.nodes?.[1]?.file === 'Attachments/diagram.png' && after?.nodes?.[2]?.text === 'See [[Ref note]]' && after?.nodes?.[2]?.grove === 'kept' && after?.edges?.length === 1,
    'the card keeps its #Plan, and the other cards, keys and edge are untouched');

  // Close the board (Ctrl+W in its pane), then rename the folder.
  await run((BOARD) => { const g = ws.groups().find((g) => g.active.viewFile === BOARD); ws.focusGroup?.(g); }, BOARD);
  await click('.canvas-view');
  await chord('w');
  check(await until(() => run((BOARD) => !ws.groups().some((g) => g.tabs.some((t) => t.viewFile === BOARD)), BOARD)), 'Ctrl+W closes the board');
  await rename('SK', 'SK moved');
  check(await until(() => read('SK moved/Ref renamed.md').then((t) => t !== null)), 'the folder is renamed from its file menu');
  check(await until(() => cards(BOARD).then((b) => b?.nodes?.[0]?.file === 'SK moved/Ref renamed.md'), 80),
    `with the board closed, its file card follows the folder to SK moved/Ref renamed.md (${(await cards(BOARD))?.nodes?.[0]?.file})`);
  after = await cards(BOARD);
  check(after?.nodes?.[1]?.file === 'Attachments/diagram.png' && after?.nodes?.[2]?.grove === 'kept', 'the other cards are untouched');
  const text = await read(BOARD);
  check(text.startsWith('{\n\t"nodes":[\n\t\t{"id":"note"') && !text.endsWith('\n'), "the board is written in Obsidian's tab-indented JSON");
});
