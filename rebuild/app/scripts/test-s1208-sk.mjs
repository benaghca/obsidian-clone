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

await withBrowser(async ({ send, run, key, press, chord, click, double, check }) => {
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
    check(await until(() => run((name) => ws.active.path?.endsWith(`/${name}.md`) || ws.active.path === `${name}.md`, name)), `the quick switcher opens "${name}"`);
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
    check(at.path?.split('/').pop() === `${name}.md`, `"${name}" is the active note (${at.path})`);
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
  const card = async (path, id) => (await cards(path))?.nodes?.find((n) => n.id === id);
  const row = (path) => `.nav-files .tree-item-self[data-path=${JSON.stringify(path)}]`;
  const center = (sel, nth = 0) => run((sel, nth) => {
    const all = [...document.querySelectorAll(sel)].filter((el) => el.getBoundingClientRect().width > 0).sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x);
    const r = all[nth]?.getBoundingClientRect();
    return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
  }, sel, nth);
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
  const palette = async (name) => {
    await chord('p');
    await sleep(150);
    await type(name);
    await sleep(250);
    await press('Enter');
    await sleep(300);
  };
  const boardViews = () => run((BOARD) => ws.groups().filter((g) => g.active.viewFile === BOARD).length, BOARD);
  const shownCard = (id, nth = 0) => run((id, nth) => {
    const views = [...document.querySelectorAll('.canvas-view')].filter((el) => el.getBoundingClientRect().width > 0).sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x);
    return views[nth]?.querySelector(`.canvas-node[data-node-id="${id}"]`)?.textContent.replace(/\s+/g, ' ').trim() ?? '';
  }, id, nth);
  if (!(await run((sel) => !!document.querySelector(sel), row('SK/Ref note.md')))) await click(row('SK'));
  await until(() => run((sel) => !!document.querySelector(sel), row('SK/Ref note.md')));

  // 2a. The board in two splits, with an unsaved edit in the first: a moved card in the left split
  // while the board's saves are held. Renaming the note keeps that edit, and undo/redo still work.
  await run((BOARD) => ws.open(BOARD, { where: 'right' }), BOARD);
  check(await until(() => shownCard('note').then((t) => t.includes('Ship it'))), `the board shows the note's card (${(await shownCard('note')).slice(0, 60)})`);
  await palette('Split right');
  check(await until(async () => (await boardViews()) === 2), `"Split right" from the palette shows the board in two splits (${await boardViews()})`);
  await until(() => shownCard('note', 1).then((t) => t.includes('Ship it')));
  await run((BOARD) => { window.__skHold = (p) => p === BOARD; return import('/src/canvas/pending.ts').then((m) => m.holdCanvases(window.__skHold)); }, BOARD);
  const from = await center('.canvas-node[data-node-id="words"]', 0);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...from });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...from, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 8; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + i * 10, y: from.y + i * 5, button: 'left', buttons: 1 });
    await sleep(16);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: from.x + 80, y: from.y + 40, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(500);
  const pending = await run(() => import('/src/canvas/pending.ts').then((m) => m.canvasesPending()));
  check(pending && (await card(BOARD, 'words'))?.x === 0, `dragging the text card in the left split is an unsaved edit while saves are held (pending ${pending})`);
  await rename('SK/Ref note.md', 'Ref renamed');
  check(await until(() => read('SK/Ref renamed.md').then((t) => t !== null)), 'the note is renamed from its file menu');
  await sleep(300);
  await run(() => import('/src/canvas/pending.ts').then((m) => m.releaseCanvases(window.__skHold)));
  check(await until(async () => { const b = await cards(BOARD); return b?.nodes?.[0]?.file === 'SK/Ref renamed.md' && b.nodes[2].x !== 0; }, 80),
    `two splits: the saved board has the new path and keeps the unsaved move (${JSON.stringify(await card(BOARD, 'note'))?.slice(0, 60)}, words.x ${(await card(BOARD, 'words'))?.x})`);
  const moved = (await card(BOARD, 'words')).x;
  let after = await cards(BOARD);
  check(after.nodes[0].subpath === '#Plan' && after.nodes[1].file === 'Attachments/diagram.png' && after.nodes[2].text === 'See [[Ref note]]' && after.nodes[2].grove === 'kept' && after.edges.length === 1,
    'the card keeps its #Plan, and the other cards, keys and edge are untouched');
  check(await until(() => Promise.all([shownCard('note', 0), shownCard('note', 1)]).then((t) => t.every((x) => x.includes('Ref renamed') && x.includes('Ship it')))), 'both splits show the renamed note on the card');
  // Undo in the left split takes back the move of the text card, not the rename; redo puts it back.
  const blank = await run(() => { const v = [...document.querySelectorAll('.canvas-view')].filter((el) => el.getBoundingClientRect().width > 0).sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)[0].getBoundingClientRect(); return { x: v.x + 30, y: v.y + v.height - 60 }; });
  await click(blank);
  await chord('z');
  check(await until(async () => { const b = await cards(BOARD); return b?.nodes?.[2]?.x === 0 && b.nodes[0].file === 'SK/Ref renamed.md'; }, 80),
    `Ctrl+Z in the left split undoes the card's move and keeps the new path (${JSON.stringify(await card(BOARD, 'note'))?.slice(0, 60)}, words.x ${(await card(BOARD, 'words'))?.x})`);
  await chord('y');
  check(await until(async () => { const b = await cards(BOARD); return b?.nodes?.[2]?.x === moved && b.nodes[0].file === 'SK/Ref renamed.md'; }, 80),
    `Ctrl+Y redoes it, still on the new path (words.x ${(await card(BOARD, 'words'))?.x})`);

  // 2b. A clean open board changed on disk by another program, then a rename before the board
  // took that change: the rename keeps the other program's card.
  await chord('w');
  await until(async () => (await boardViews()) === 1);
  const outside = JSON.parse(await read(BOARD));
  outside.nodes.push({ id: 'outside', type: 'text', text: 'Added elsewhere', x: 400, y: 300, width: 200, height: 80 });
  await run(async (BOARD, text) => { const { api } = await import('/src/api.ts'); await api.writeNote(BOARD, text); }, BOARD, JSON.stringify(outside, null, '\t'));
  const seen = await shownCard('outside');
  await rename('SK/Ref renamed.md', 'Ref third');
  check(await until(async () => { const b = await cards(BOARD); return b?.nodes?.[0]?.file === 'SK/Ref third.md' && b.nodes.some((n) => n.id === 'outside'); }, 80),
    `a change made elsewhere is kept when the open board follows a rename (the board showed it before: ${!!seen}; on disk: ${(await cards(BOARD))?.nodes?.map((n) => n.id).join(',')})`);
  check(await until(() => Promise.all([shownCard('outside'), shownCard('note')]).then(([o, n]) => o.includes('Added elsewhere') && n.includes('Ref third'))), 'the open board shows that card and the renamed note');

  // 2c. Closed board, folder renamed.
  await click('.canvas-view');
  await chord('w');
  check(await until(() => run((BOARD) => !ws.groups().some((g) => g.tabs.some((t) => t.viewFile === BOARD)), BOARD)), 'Ctrl+W closes the board');
  await rename('SK', 'SK moved');
  check(await until(() => read('SK moved/Ref third.md').then((t) => t !== null)), 'the folder is renamed from its file menu');
  check(await until(() => card(BOARD, 'note').then((n) => n?.file === 'SK moved/Ref third.md'), 80),
    `with the board closed, its file card follows the folder to SK moved/Ref third.md (${(await card(BOARD, 'note'))?.file})`);
  const before = await read(BOARD);
  after = await cards(BOARD);
  check(after.nodes[1].file === 'Attachments/diagram.png' && after.nodes[2].grove === 'kept' && after.nodes.some((n) => n.id === 'outside'), 'the other cards are untouched');
  check(before.replace('"file": "SK moved/Ref third.md"', '"file": "SK/Ref third.md"') === JSON.stringify(outside, null, '\t').replace('SK/Ref renamed.md', 'SK/Ref third.md'),
    'only the file path changed: every other byte of the board is as the other program wrote it');

  // 2e. The disk's reply held while the user works on the open board (S1208 SK review r2). Its own
  // note and board, so 2d's names stay as they were.
  const B2 = 'SK2 board.canvas';
  await run(async (B2, text) => {
    const { api } = await import('/src/api.ts');
    await api.createFolder('SK2');
    await api.createNote('SK2/Pin.md', '# Pin\n\nPinned.\n');
    await api.createNote(B2, text);
    await ws.vault.refreshFiles();
  }, B2, JSON.stringify({ nodes: [
    { id: 'pin', type: 'file', file: 'SK2/Pin.md', x: 0, y: 0, width: 300, height: 200 },
    { id: 'words', type: 'text', text: 'Plain words', x: 0, y: 300, width: 260, height: 80 },
    { id: 'extra', type: 'text', text: 'Extra', x: 400, y: 300, width: 200, height: 80 },
  ], edges: [] }, null, '\t'));
  // The next read (note_version) or version-checked write of the board waits until let go.
  const gate = (what) => run((B2, what) => import('/src/api.ts').then(({ api }) => {
    const name = what === 'read' ? 'noteVersion' : 'writeNote';
    const orig = api[name];
    window.__skAsked = 0;
    const gate = new Promise((resolve) => { window.__skOpen = () => { api[name] = orig; resolve(); }; });
    api[name] = async (...args) => {
      const hit = what === 'read' ? args[1] === B2 : args[0] === B2 && (args[2] || args[5] !== undefined);
      if (hit && !window.__skAsked++) await gate;
      return orig.apply(api, args);
    };
  }), B2, what);
  const asked = () => until(() => run(() => window.__skAsked > 0), 100);
  const letGo = () => run(() => window.__skOpen());
  // Another program saves the board; this page is not told yet (the open board is now stale).
  const elsewhere = (id, text) => run(async (B2, id, text) => {
    const { api } = await import('/src/api.ts');
    const board = JSON.parse(await api.readNote(B2));
    board.nodes.push({ id, type: 'text', text, x: 700, y: 0, width: 200, height: 80 });
    await api.writeNote(B2, JSON.stringify(board, null, '\t'));
  }, B2, id, text);
  const drag = async (id, dx = 80, dy = 40) => {
    const at = await center(`.canvas-node[data-node-id="${id}"]`, 0);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 8; i++) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + i * dx / 8, y: at.y + i * dy / 8, button: 'left', buttons: 1 });
      await sleep(16);
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x + dx, y: at.y + dy, button: 'left', buttons: 0, clickCount: 1 });
  };
  const copies = () => run((B2) => import('/src/api.ts').then(async ({ api }) => {
    await ws.vault.refreshFiles();
    const found = ws.vault.files.filter((f) => f.path !== B2 && f.path.startsWith('SK2 board (conflicted copy')).map((f) => f.path);
    return Promise.all(found.map(async (path) => ({ path, board: JSON.parse(await api.readNote(path)) })));
  }), B2);
  const ids = async () => (await cards(B2))?.nodes?.map((n) => n.id).join(',');
  if (!(await run((sel) => !!document.querySelector(sel), row('SK2/Pin.md')))) await click(row('SK2'));
  await until(() => run((sel) => !!document.querySelector(sel), row('SK2/Pin.md')));
  await run((B2) => ws.open(B2), B2);
  check(await until(() => shownCard('pin').then((t) => t.includes('Pinned'))), 'the second board shows its note card');

  // i. The board's read held while the user drags a card on the board as it is on disk: the
  // drag stays, and the board takes the new path.
  await gate('read');
  await rename('SK2/Pin.md', 'Pin 2');
  check(await asked(), 'the move asked the disk for the board, and the reply is held');
  await drag('words');
  await sleep(100);
  await letGo();
  check(await until(async () => { const b = await cards(B2); return b?.nodes?.[0]?.file === 'SK2/Pin 2.md' && b.nodes[1].x !== 0; }, 80),
    `read held, drag meanwhile: the board has the new path and the drag (${JSON.stringify(await card(B2, 'pin'))?.slice(0, 50)}, words.x ${(await card(B2, 'words'))?.x})`);
  check((await copies()).length === 0, 'no conflicted copy for an edit made on the board as it is on disk');

  // ii. Another program saved a card the open board has not heard of, and the user drags a card
  // on that older board while the read is held. The other program's card stays on the board on
  // disk; the user's drag is kept as a conflicted copy, on the new path too.
  await elsewhere('late', 'Saved elsewhere');
  await gate('read');
  await rename('SK2/Pin 2.md', 'Pin 3');
  check(await asked(), 'the second move\'s read is held');
  await drag('extra');
  await sleep(100);
  await letGo();
  check(await until(async () => { const b = await cards(B2); return b?.nodes?.[0]?.file === 'SK2/Pin 3.md' && b.nodes.some((n) => n.id === 'late'); }, 80),
    `read held, drag on an older board: the other program's card stays on disk, on the new path (${await ids()}; ${(await card(B2, 'pin'))?.file})`);
  const kept = await copies();
  check(kept.length === 1 && kept[0].board.nodes.find((n) => n.id === 'extra')?.x !== 400 && kept[0].board.nodes[0].file === 'SK2/Pin 3.md' && !kept[0].board.nodes.some((n) => n.id === 'late'),
    `the drag on the older board is kept as a conflicted copy, on the new path (${kept.map((c) => `${c.path}: extra.x ${c.board.nodes.find((n) => n.id === 'extra')?.x}, ${c.board.nodes[0].file}`).join('; ')})`);
  check(await until(() => shownCard('late').then((t) => t.includes('Saved elsewhere'))), 'the open board shows the other program\'s card');
  await run((paths) => import('/src/api.ts').then(async ({ api }) => { for (const path of paths) await api.deletePath(path); await ws.vault.refreshFiles(); }), kept.map((c) => c.path));

  // iii. Another program saved a card again, and the write is held while the user drags a card.
  // The board showed the version just read before it was written, so the drag is on it: the
  // board on disk keeps the other program's card, the drag and the new path.
  await elsewhere('later', 'Saved elsewhere again');
  const wordsX = (await card(B2, 'words')).x;
  await gate('write');
  await rename('SK2/Pin 3.md', 'Pin 4');
  check(await asked(), 'the third move\'s write of the board is held');
  check(await until(() => shownCard('later').then((t) => t.includes('again'))), 'before the board is written, the open board shows the version that was read');
  await drag('words');
  await sleep(100);
  await letGo();
  check(await until(async () => { const b = await cards(B2); return b?.nodes?.[0]?.file === 'SK2/Pin 4.md' && b.nodes.some((n) => n.id === 'later') && b.nodes[1].x !== wordsX; }, 80),
    `write held, drag meanwhile: the board keeps the other program's card, the drag and the new path (${await ids()}; words.x ${(await card(B2, 'words'))?.x} was ${wordsX}; ${(await card(B2, 'pin'))?.file})`);
  check((await copies()).length === 0, 'no conflicted copy for a drag on the version that was read');

  // iv. Typing in a text card while the move's write of the board is slow: the card editor stays
  // open and every key lands in it (the board is redrawn once the editor closes).
  await double('.canvas-node[data-node-id="words"]');
  check(await until(() => run(() => !!document.activeElement?.closest('.canvas-node[data-node-id="words"]'))), 'double-click edits the text card');
  await run(() => { window.__skEditor = document.activeElement; });
  await press('End');
  await send('Input.insertText', { text: ' one' });
  // The card saves as it is typed; the board is clean again when the move reads it.
  check(await until(async () => (await card(B2, 'words'))?.text === 'Plain words one' && !(await run(() => import('/src/canvas/pending.ts').then((m) => m.canvasesPending()))), 80), `the typing is saved (${JSON.stringify((await card(B2, 'words'))?.text)})`);
  await gate('write');
  await run(() => import('/src/fileOps.ts').then((m) => { void m.renameFile(ws, 'SK2/Pin 4.md', 'Pin 5'); }));
  check(await asked(), 'the fourth move\'s write is held while the card is being edited');
  await send('Input.insertText', { text: ' two' });
  await letGo();
  await until(() => card(B2, 'pin').then((n) => n?.file === 'SK2/Pin 5.md'), 80);
  await sleep(200);
  await send('Input.insertText', { text: ' three' });
  const editing = await run(() => ({ same: document.activeElement === window.__skEditor && window.__skEditor.isConnected, text: document.activeElement?.closest('.canvas-node')?.textContent ?? '' }));
  check(editing.same && editing.text.includes('Plain words one two three'), `the card editor stayed open through the move, with every key in it (${JSON.stringify(editing)})`);
  await press('Escape');
  check(await until(async () => { const b = await cards(B2); return b?.nodes?.[1]?.text === 'Plain words one two three' && b.nodes[0].file === 'SK2/Pin 5.md'; }, 80),
    `the typed text and the new path are both saved (${JSON.stringify((await card(B2, 'words'))?.text)}, ${(await card(B2, 'pin'))?.file})`);

  // v. Undo after a card was deleted and saved, then its note renamed: the card comes back on
  // the new path (the board on disk had nothing to change, and the history still heard the move).
  const blank2 = async () => run(() => { const v = document.querySelector('.canvas-view').getBoundingClientRect(); return { x: v.x + 30, y: v.y + v.height - 60 }; });
  await click('.canvas-node[data-node-id="pin"]');
  await press('Delete');
  check(await until(async () => !(await cards(B2))?.nodes?.some((n) => n.id === 'pin'), 80), 'the note card is deleted and saved');
  await rename('SK2/Pin 5.md', 'Pin 6');
  check(await until(() => read('SK2/Pin 6.md').then((t) => t !== null)), 'the note is renamed');
  await click(await blank2());
  await chord('z');
  check(await until(() => card(B2, 'pin').then((n) => n?.file === 'SK2/Pin 6.md'), 80),
    `Ctrl+Z brings the deleted card back on the new path (${JSON.stringify(await card(B2, 'pin'))?.slice(0, 60)})`);

  // vi. A note made again at the old name and added after the rename keeps that name through undo.
  await rename('SK2/Pin 6.md', 'Pin 7');
  check(await until(() => card(B2, 'pin').then((n) => n?.file === 'SK2/Pin 7.md'), 80), 'the card follows the next rename');
  await run(() => import('/src/api.ts').then(async ({ api }) => { await api.createNote('SK2/Pin 6.md', '# Pin 6 again\n'); await ws.vault.refreshFiles(); }));
  await click('.canvas-card-menu [aria-label="Drag to add note from vault"]');
  check(await until(() => run(() => !!document.querySelector('.prompt'))), 'the board\'s add-note button opens the picker');
  await send('Input.insertText', { text: 'Pin 6' });
  await sleep(250);
  await press('Enter');
  check(await until(async () => (await cards(B2))?.nodes?.some((n) => n.type === 'file' && n.file === 'SK2/Pin 6.md'), 80), 'a card for the new note at the old name is added and saved');
  const again = (await cards(B2)).nodes.find((n) => n.file === 'SK2/Pin 6.md');
  await drag(again.id, 60, 0);
  check(await until(async () => (await card(B2, again.id))?.x !== again.x, 80), 'that card is dragged and saved');
  await click(await blank2());
  await chord('z');
  check(await until(async () => (await card(B2, again.id))?.x === again.x, 80), 'Ctrl+Z takes back the drag');
  check((await card(B2, again.id))?.file === 'SK2/Pin 6.md' && (await card(B2, 'pin'))?.file === 'SK2/Pin 7.md',
    `undo leaves the new card on the old name and the renamed one on its new name (${(await card(B2, again.id))?.file}, ${(await card(B2, 'pin'))?.file})`);
  await chord('w');
  await until(() => run((B2) => !ws.groups().some((g) => g.tabs.some((t) => t.viewFile === B2)), B2));

  // 2d. Many boards and two quick renames: every board ends on the second name, and the rename
  // itself does not wait for them.
  const N = 150;
  await run(async (N) => {
    const { api } = await import('/src/api.ts');
    await api.createFolder('Boards');
    for (let i = 0; i < N; i++) {
      const nodes = [{ id: 'a', type: 'text', text: `Board ${i}`, x: 0, y: 0, width: 200, height: 80 }];
      for (let k = 0; k < 40; k++) nodes.push({ id: `t${k}`, type: 'text', text: `Card ${k} of board ${i}`, x: k * 220, y: 200, width: 200, height: 80 });
      if (i % 10 === 0) nodes.push({ id: 'ref', type: 'file', file: 'SK moved/Ref third.md', x: 0, y: 400, width: 300, height: 200 });
      await api.createNote(`Boards/Board ${i}.canvas`, JSON.stringify({ nodes, edges: [] }, null, '\t'));
    }
    await ws.vault.refreshFiles();
  }, N);
  const refs = Array.from({ length: N / 10 }, (_, k) => `Boards/Board ${k * 10}.canvas`);
  if (!(await run((sel) => !!document.querySelector(sel), row('SK moved/Ref third.md')))) await click(row('SK moved'));
  await until(() => run((sel) => !!document.querySelector(sel), row('SK moved/Ref third.md')));
  await run(() => { window.__skGaps = []; let last = performance.now(); const tick = (t) => { window.__skGaps.push(t - last); last = t; if (!window.__skStop) requestAnimationFrame(tick); }; requestAnimationFrame(tick); });
  const t0 = Date.now();
  await rename('SK moved/Ref third.md', 'Ref A');
  await until(() => run((sel) => !!document.querySelector(sel), row('SK moved/Ref A.md')), 100);
  const firstShown = Date.now() - t0;
  await rename('SK moved/Ref A.md', 'Ref B');
  await until(() => run((sel) => !!document.querySelector(sel), row('SK moved/Ref B.md')), 100);
  const secondShown = Date.now() - t0;
  const allDone = await until(async () => (await Promise.all(refs.map((p) => card(p, 'ref')))).every((n) => n?.file === 'SK moved/Ref B.md'), 400);
  const total = Date.now() - t0;
  const gaps = await run(() => { window.__skStop = true; return window.__skGaps.slice(1); });
  const worst = Math.round(Math.max(...gaps));
  const ends = await Promise.all(refs.map((p) => card(p, 'ref').then((n) => n?.file)));
  check(allDone, `${N} boards, two quick renames: all ${refs.length} boards with the card end on SK moved/Ref B.md (${[...new Set(ends)].join(', ')})`);
  check(firstShown < 3000 && worst < 250, `the renames are not held up by the boards: Ref A shown in ${firstShown} ms, Ref B in ${secondShown} ms, every board updated in ${total} ms; longest frame gap ${worst} ms`);
  const untouched = await read('Boards/Board 1.canvas');
  check(untouched === JSON.stringify({ nodes: [{ id: 'a', type: 'text', text: 'Board 1', x: 0, y: 0, width: 200, height: 80 }, ...Array.from({ length: 40 }, (_, k) => ({ id: `t${k}`, type: 'text', text: `Card ${k} of board 1`, x: k * 220, y: 200, width: 200, height: 80 }))], edges: [] }, null, '\t'),
    'a board without the card is not rewritten');
  // Cost of following a move in a 300-card board text (46 KB): an undo or redo step pays it once
  // for the snapshot it reaches; the 200 are timed together for a path the board does not mention
  // and for one it does.
  const cost = await run(async () => {
    const { retargetFileCards } = await import('/src/canvas/document.ts');
    const nodes = Array.from({ length: 300 }, (_, k) => ({ id: `n${k}`, type: k % 30 ? 'text' : 'file', text: `Card ${k}`, file: 'Notes/Some note.md', x: k, y: k, width: 200, height: 80 }));
    const snaps = Array.from({ length: 200 }, (_, k) => JSON.stringify({ nodes: nodes.map((n) => ({ ...n, x: n.x + k })), edges: [] }, null, '\t'));
    let t = performance.now();
    for (const s of snaps) retargetFileCards(s, 'Elsewhere/Other.md', 'Elsewhere/New.md');
    const miss = performance.now() - t;
    t = performance.now();
    for (const s of snaps) retargetFileCards(s, 'Notes/Some note.md', 'Notes/Renamed.md');
    return { miss: Math.round(miss), hit: Math.round(performance.now() - t), kb: Math.round(snaps[0].length / 1024) };
  });
  check(cost.miss < 50 && cost.hit / 200 < 5, `a 300-card board text (${cost.kb} KB) follows a move in ${(cost.hit / 200).toFixed(2)} ms, ${(cost.miss / 200).toFixed(3)} ms when it does not mention the path (200 of each: ${cost.hit} ms, ${cost.miss} ms)`);
});
