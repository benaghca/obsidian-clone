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
  check(after.nodes[0].subpath === '#Plan' && after.nodes[1].file === 'Attachments/diagram.png' && after.nodes[2].text === 'See [[Ref renamed]]' && after.nodes[2].grove === 'kept' && after.edges.length === 1,
    'the card keeps its #Plan, the text card link follows the rename, and the other cards, keys and edge are untouched');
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
  check(before.replace('"file": "SK moved/Ref third.md"', '"file": "SK/Ref third.md"') === JSON.stringify(outside, null, '\t').replaceAll('SK/Ref renamed.md', 'SK/Ref third.md').replaceAll('[[Ref renamed]]', '[[Ref third]]'),
    'the file path and the text-card link changed; every other byte is as the other program wrote it');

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
  const gate = (what, board = B2) => run((B2, what) => import('/src/api.ts').then(({ api }) => {
    const name = what === 'read' ? 'noteVersion' : 'writeNote';
    const orig = api[name];
    window.__skAsked = 0;
    const gate = new Promise((resolve) => { window.__skOpen = () => { api[name] = orig; resolve(); }; });
    api[name] = async (...args) => {
      // The board update's write names the version it read; the user's own saves name a base (args[5]).
      const hit = what === 'read' ? args[1] === B2 : args[0] === B2 && !!args[2];
      if (hit && !window.__skAsked++) await gate;
      return orig.apply(api, args);
    };
  }), board, what);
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

  // iii. Another program saved a card again, and the write is held while the user drags a card on
  // the open board, which has not heard of that save. The board on disk keeps the other program's
  // card and takes the new path; the drag, made on the older board, is kept as a conflicted copy
  // (review r3: a canvas save replaces only the board it was based on).
  await elsewhere('later', 'Saved elsewhere again');
  const wordsX = (await card(B2, 'words')).x;
  await gate('write');
  await rename('SK2/Pin 3.md', 'Pin 4');
  check(await asked(), 'the third move\'s write of the board is held');
  await drag('words');
  await sleep(100);
  await letGo();
  check(await until(async () => { const b = await cards(B2); return b?.nodes?.[0]?.file === 'SK2/Pin 4.md' && b.nodes.some((n) => n.id === 'later') && b.nodes[1].x === wordsX; }, 80),
    `write held, drag on an older board: the board keeps the other program's card and takes the new path (${await ids()}; words.x ${(await card(B2, 'words'))?.x} was ${wordsX}; ${(await card(B2, 'pin'))?.file})`);
  await until(async () => (await copies()).length === 1, 80);
  const kept3 = await copies();
  check(kept3.length === 1 && kept3[0].board.nodes.find((n) => n.id === 'words')?.x !== wordsX && kept3[0].board.nodes[0].file === 'SK2/Pin 4.md',
    `the drag is kept as a conflicted copy, on the new path (${kept3.map((c) => `${c.path}: words.x ${c.board.nodes.find((n) => n.id === 'words')?.x}, ${c.board.nodes[0].file}`).join('; ')})`);
  check(await until(() => shownCard('later').then((t) => t.includes('again'))), 'the open board shows the other program\'s second card');
  await run((paths) => import('/src/api.ts').then(async ({ api }) => { for (const path of paths) await api.deletePath(path); await ws.vault.refreshFiles(); }), kept3.map((c) => c.path));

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

  // 2f. Review r3: another writer changes an open board while the user is editing it. Its own board.
  const B3 = 'SK3 board.canvas';
  const b3 = { nodes: [
    { id: 'g', type: 'group', label: 'Team A', x: -40, y: -60, width: 760, height: 520 },
    { id: 'f', type: 'file', file: 'SK3/Card.md', x: 0, y: 0, width: 300, height: 200 },
    { id: 'words', type: 'text', text: 'Some words', x: 0, y: 300, width: 260, height: 80 },
  ], edges: [] };
  await run(async (B3, text) => {
    const { api } = await import('/src/api.ts');
    await api.createFolder('SK3');
    await api.createNote('SK3/Card.md', '# Card\n\nOn the card.\n');
    await api.createNote(B3, text);
    await ws.vault.refreshFiles();
    await ws.open(B3);
  }, B3, JSON.stringify(b3, null, '\t'));
  check(await until(() => shownCard('f').then((t) => t.includes('On the card'))), 'the third board shows its note card');
  // Another program's save, and the change event the app gets for it.
  const outside3 = (edit) => run(async (B3, edit) => {
    const { api } = await import('/src/api.ts');
    let text = await api.readNote(B3);
    // What the other writer does, as data (the page's policy runs no code from strings). Another
    // Grove window updates a board after a move as this one does, changing only the path's bytes.
    if (edit.file) text = (await import('/src/canvas/document.ts')).retargetFileCards(text, edit.file[0], edit.file[1]) ?? text;
    if (edit.width || edit.add || edit.text || edit.label || edit.remove) {
      const board = JSON.parse(text);
      if (edit.width) board.nodes.find((n) => n.id === edit.width[0]).width = edit.width[1];
      if (edit.add) board.nodes.push(edit.add);
      if (edit.text) board.nodes.find((n) => n.id === edit.text[0]).text = edit.text[1];
      if (edit.label) board.nodes.find((n) => n.id === edit.label[0]).label = edit.label[1];
      if (edit.remove) { board.nodes = board.nodes.filter((n) => n.id !== edit.remove); board.edges = board.edges.filter((e) => e.fromNode !== edit.remove && e.toNode !== edit.remove); }
      text = JSON.stringify(board, null, '\t');
    }
    await api.writeNote(B3, text);
    ws.vault.written(B3);
  }, B3, edit);
  const hold3 = () => run((B3) => import('/src/canvas/pending.ts').then((m) => { window.__skHold3 = (p) => p === B3; m.holdCanvases(window.__skHold3); }), B3);
  const release3 = () => run(() => import('/src/canvas/pending.ts').then((m) => m.releaseCanvases(window.__skHold3)));
  const copies3 = () => run((B3) => import('/src/api.ts').then(async ({ api }) => {
    await ws.vault.refreshFiles();
    const found = ws.vault.files.filter((f) => f.path !== B3 && f.path.startsWith('SK3 board (conflicted copy')).map((f) => f.path);
    return Promise.all(found.map(async (path) => ({ path, board: JSON.parse(await api.readNote(path)) })));
  }), B3);
  const dropCopies3 = async () => run((paths) => import('/src/api.ts').then(async ({ api }) => { for (const path of paths) await api.deletePath(path); await ws.vault.refreshFiles(); }), (await copies3()).map((c) => c.path));
  const inEditor = () => run(() => !!document.activeElement?.closest('.canvas-node.is-editing, .canvas-group-label.is-editing'));

  // a. A text card is open for editing while another program resizes it. The next keys save only
  // the text: the card keeps the new size.
  await double('.canvas-node[data-node-id="words"]');
  check(await until(inEditor), 'double-click edits the text card');
  await press('End');
  await outside3({ width: ['words', 520] });
  await sleep(300);
  check(await inEditor(), 'the editor stays open when the board changes on disk');
  await send('Input.insertText', { text: ' more' });
  await press('Escape');
  check(await until(async () => { const w = await card(B3, 'words'); return w?.text === 'Some words more' && w.width === 520; }, 80),
    `the typed text is saved and the other program's size is kept (${JSON.stringify(await card(B3, 'words'))})`);

  // b. A group label is being typed while the board has an unsaved drag and another program saves
  // the board. The drag is kept as a conflicted copy; the label, still being typed, lands on the
  // board from disk when Enter commits it.
  await hold3();
  await drag('words', 0, 60);
  await sleep(150);
  await double('.canvas-group-label');
  check(await until(inEditor), 'double-click edits the group label');
  await chord('a');
  await type('Team B');
  await outside3({ add: { id: 'ext', type: 'text', text: 'Outside card', x: 400, y: 0, width: 200, height: 80 } });
  await sleep(300);
  check(await inEditor(), 'the label editor stays open through the change on disk');
  await press('Enter');
  await release3();
  check(await until(async () => { const b = await cards(B3); return b?.nodes?.some((n) => n.id === 'ext') && b.nodes.find((n) => n.id === 'g')?.label === 'Team B'; }, 80),
    `the label typed during the change is saved onto the board from disk (${JSON.stringify((await cards(B3))?.nodes?.map((n) => n.label ?? n.id))})`);
  let kept3f = await copies3();
  check(kept3f.length === 1 && kept3f[0].board.nodes.find((n) => n.id === 'words').y !== 300 && !kept3f[0].board.nodes.some((n) => n.id === 'ext'),
    `the unsaved drag is kept as a conflicted copy (${kept3f.map((c) => `${c.path}: words.y ${c.board.nodes.find((n) => n.id === 'words').y}`).join('; ')})`);
  check((await card(B3, 'words')).y === 300, 'the board from disk does not have the drag made on the older board');
  await dropCopies3();

  // c. Typing goes on while the conflicted copy's create is held, then the tab closes while the
  // next one's create is held. Nothing typed is lost, and no older text is saved later.
  const holdCreate = () => run(() => import('/src/api.ts').then(({ api }) => {
    const orig = api.createNote;
    window.__skCreates = 0;
    const gate = new Promise((resolve) => { window.__skCreated = () => { api.createNote = orig; resolve(); }; });
    api.createNote = async (...args) => { window.__skCreates++; await gate; return orig.apply(api, args); };
  }));
  await holdCreate();
  await hold3();
  await double('.canvas-node[data-node-id="words"]');
  await until(inEditor);
  await press('End');
  await send('Input.insertText', { text: ' one' });
  await outside3({ add: { id: 'ext2', type: 'text', text: 'Second outside card', x: 400, y: 120, width: 200, height: 80 } });
  check(await until(() => run(() => window.__skCreates > 0)), 'the conflicted copy is being created, and its create is held');
  await send('Input.insertText', { text: ' two' });
  await press('Escape');
  await release3();
  check(await until(async () => { const b = await cards(B3); return b?.nodes?.some((n) => n.id === 'ext2') && b.nodes.find((n) => n.id === 'words')?.text === 'Some words more one two'; }, 80),
    `typing during the copy's create is saved onto the board from disk (${JSON.stringify(await card(B3, 'words'))?.slice(0, 90)})`);
  await run(() => window.__skCreated());
  kept3f = [];
  await until(async () => (kept3f = await copies3()).length === 1, 80);
  check(kept3f.length === 1 && kept3f[0].board.nodes.find((n) => n.id === 'words')?.text === 'Some words more one' && !kept3f[0].board.nodes.some((n) => n.id === 'ext2'),
    `the copy holds what was typed before the change (${kept3f.map((c) => JSON.stringify(c.board.nodes.find((n) => n.id === 'words')?.text)).join('; ')})`);
  await dropCopies3();
  await holdCreate();
  await hold3();
  await drag('words', 0, 60);
  await sleep(150);
  await outside3({ add: { id: 'ext3', type: 'text', text: 'Third outside card', x: 400, y: 240, width: 200, height: 80 } });
  await until(() => run(() => window.__skCreates > 0));
  await click('.canvas-view');
  await chord('w');
  check(await until(() => run((B3) => !ws.groups().some((g) => g.tabs.some((t) => t.viewFile === B3)), B3)), 'the board\'s tab closes while the copy\'s create is held');
  await release3();
  const afterClose = await read(B3);
  await run(() => window.__skCreated());
  kept3f = [];
  await until(async () => (kept3f = await copies3()).length === 1, 80);
  await sleep(800);
  check(kept3f.length === 1 && kept3f[0].board.nodes.find((n) => n.id === 'words').y !== (await card(B3, 'words')).y && (await read(B3)) === afterClose && (await cards(B3)).nodes.some((n) => n.id === 'ext3'),
    `after the close the copy holds the drag, and no older text was saved over the board (${kept3f.map((c) => c.path).join(', ')})`);
  await dropCopies3();

  // d. Another window's side of a rename, in this page: the rename's news (followBoardMove, as
  // main.ts's moved hook) and that window's update of the board on disk, in either order, with an
  // unsaved drag made before. Then the same with a disk board that also changed otherwise.
  await run((B3) => ws.open(B3), B3);
  await until(() => shownCard('f').then((t) => t.length > 0));
  await sleep(600);
  const drawnX = () => run(() => document.querySelector('.canvas-node[data-node-id="words"]')?.style.left);
  const news = (from, to) => run((from, to) => import('/src/fileOps.ts').then((m) => m.followBoardMove(from, to)), from, to);
  const otherWindowWrites = (from, to, add) => outside3({ file: [from, to], add });
  const wordsAt = async () => (await card(B3, 'words')).x;
  for (const [order, from, to] of [['news first', 'SK3/Card.md', 'SK3/Card 2.md'], ['disk first', 'SK3/Card 2.md', 'SK3/Card 3.md']]) {
    const before = await wordsAt();
    await hold3();
    await drag('words', 40, 0);
    await sleep(150);
    if (order === 'news first') { await news(from, to); await otherWindowWrites(from, to); }
    else { await otherWindowWrites(from, to); await sleep(200); await news(from, to); }
    await sleep(300);
    await release3();
    check(await until(async () => (await card(B3, 'f'))?.file === to && (await wordsAt()) !== before, 80),
      `another window's rename, ${order}: the unsaved drag is kept and the card is on ${to} (words.x ${await wordsAt()} was ${before}, drawn at ${await drawnX()}; ${(await card(B3, 'f'))?.file}; ${(await copies3()).length} copies)`);
    check((await copies3()).length === 0, `${order}: no conflicted copy`);
  }
  const before4 = await wordsAt();
  await hold3();
  await drag('words', 40, 0);
  await sleep(150);
  await otherWindowWrites('SK3/Card 3.md', 'SK3/Card 4.md', { id: 'ext4', type: 'text', text: 'Changed too', x: 400, y: 360, width: 200, height: 80 });
  await sleep(200);
  await news('SK3/Card 3.md', 'SK3/Card 4.md');
  await release3();
  await until(async () => (await copies3()).length === 1, 80);
  kept3f = await copies3();
  check((await card(B3, 'f'))?.file === 'SK3/Card 4.md' && (await cards(B3)).nodes.some((n) => n.id === 'ext4') && (await wordsAt()) === before4
    && kept3f.length === 1 && kept3f[0].board.nodes.find((n) => n.id === 'words').x !== before4,
    `a board on disk that also changed otherwise: the board shows it, and the drag is kept as a conflicted copy (${kept3f.map((c) => c.path).join(', ')})`);
  await dropCopies3();
  await click('.canvas-view');
  await chord('w');
  await until(() => run((B3) => !ws.groups().some((g) => g.tabs.some((t) => t.viewFile === B3)), B3));

  // e. A CRLF board: Ctrl+Z while the board's update waits keeps undo and redo on the new path,
  // and after the update the history is still there.
  const B4 = 'SK4 board.canvas';
  await run(async (B4, text) => {
    const { api } = await import('/src/api.ts');
    await api.createFolder('SK4');
    await api.createNote('SK4/Pin.md', '# Pin four\n');
    await api.createNote(B4, text);
    await ws.vault.refreshFiles();
    await ws.open(B4);
  }, B4, JSON.stringify({ nodes: [
    { id: 'p', type: 'file', file: 'SK4/Pin.md', x: 0, y: 0, width: 300, height: 200 },
    { id: 'w', type: 'text', text: 'CRLF words', x: 0, y: 300, width: 260, height: 80 },
  ], edges: [] }, null, '\t').replace(/\n/g, '\r\n'));
  check(await until(() => shownCard('p').then((t) => t.includes('Pin four'))), 'the CRLF board shows its note card');
  const wX = async () => (await card(B4, 'w')).x;
  await drag('w');
  check(await until(async () => (await wX()) !== 0, 80), 'a drag on the CRLF board is saved');
  const dragged = await wX();
  if (!(await run((sel) => !!document.querySelector(sel), row('SK4/Pin.md')))) await click(row('SK4'));
  await until(() => run((sel) => !!document.querySelector(sel), row('SK4/Pin.md')));
  await gate('read', B4);
  await rename('SK4/Pin.md', 'Pin 2');
  check(await asked(), 'the CRLF board\'s read is held');
  const blank4 = await run(() => { const v = document.querySelector('.canvas-view').getBoundingClientRect(); return { x: v.x + 30, y: v.y + v.height - 60 }; });
  await click(blank4);
  await chord('z');
  await sleep(200);
  await letGo();
  check(await until(async () => (await wX()) === 0 && (await card(B4, 'p'))?.file === 'SK4/Pin 2.md', 80),
    `Ctrl+Z while the update waits takes back the drag; the card is on the new path (w.x ${await wX()}, ${(await card(B4, 'p'))?.file})`);
  await click(blank4);
  await chord('y');
  check(await until(async () => (await wX()) === dragged, 80) && (await card(B4, 'p'))?.file === 'SK4/Pin 2.md',
    `Ctrl+Y redoes it on the new path, not the old one (w.x ${await wX()}, ${(await card(B4, 'p'))?.file})`);
  await rename('SK4/Pin 2.md', 'Pin 3');
  check(await until(async () => (await card(B4, 'p'))?.file === 'SK4/Pin 3.md', 80), 'a second rename moves the CRLF board\'s card');
  await click(blank4);
  await chord('z');
  check(await until(async () => (await wX()) === 0, 80) && (await card(B4, 'p'))?.file === 'SK4/Pin 3.md',
    `after the update, Ctrl+Z still has the history, on the new path (w.x ${await wX()}, ${(await card(B4, 'p'))?.file})`);
  await chord('w');
  await until(() => run((B4) => !ws.groups().some((g) => g.tabs.some((t) => t.viewFile === B4)), B4));

  // 2f f. Review r4: another writer changes or removes the very card or label being edited.
  await run((B3) => ws.open(B3), B3);
  await until(() => shownCard('f').then((t) => t.length > 0));
  await sleep(600);
  const wordsText = async () => (await card(B3, 'words'))?.text;
  // Nothing typed yet: the editor closes and the board shows the other writer's text; keys after
  // that change nothing on disk.
  await double('.canvas-node[data-node-id="words"]');
  check(await until(inEditor), 'double-click edits the text card again');
  await outside3({ text: ['words', 'peer two'] });
  check(await until(async () => !(await inEditor()), 80), 'the editor closes when the other writer changes its card\'s text');
  await send('Input.insertText', { text: 'zz' });
  await sleep(700);
  check((await wordsText()) === 'peer two' && (await copies3()).length === 0, `keys after that do not reach the card, and nothing was copied (${await wordsText()})`);
  // Typed and saved, then the other writer changes the same text: the other text stays on the
  // board, and what the user had is kept as a conflicted copy.
  await double('.canvas-node[data-node-id="words"]');
  await until(inEditor);
  await press('End');
  await send('Input.insertText', { text: ' mine' });
  check(await until(async () => (await wordsText()) === 'peer two mine', 80), 'the typed text is saved');
  await outside3({ text: ['words', 'peer edit'] });
  check(await until(async () => !(await inEditor()), 80), 'the editor closes when the other writer replaces the text it edits');
  await send('Input.insertText', { text: ' after' });
  await sleep(700);
  await until(async () => (await copies3()).length === 1, 80);
  kept3f = await copies3();
  check((await wordsText()) === 'peer edit' && kept3f.length === 1 && kept3f[0].board.nodes.find((n) => n.id === 'words')?.text === 'peer two mine',
    `the other writer's text stays, and the user's is kept as a conflicted copy (${await wordsText()}; ${kept3f.map((c) => JSON.stringify(c.board.nodes.find((n) => n.id === 'words')?.text)).join(', ')})`);
  await dropCopies3();
  // A group label typed but not committed, and the other writer renames the group.
  await double('.canvas-group-label');
  check(await until(inEditor), 'double-click edits the group label again');
  await chord('a');
  await type('Team C');
  await outside3({ label: ['g', 'Peer team'] });
  check(await until(async () => !(await inEditor()), 80), 'the label editor closes when the other writer renames the group');
  await until(async () => (await copies3()).length === 1, 80);
  kept3f = await copies3();
  check((await card(B3, 'g'))?.label === 'Peer team' && kept3f.length === 1 && kept3f[0].board.nodes.find((n) => n.id === 'g')?.label === 'Team C',
    `the other writer's label stays, and the typed one is kept as a conflicted copy (${(await card(B3, 'g'))?.label}; ${kept3f.map((c) => c.board.nodes.find((n) => n.id === 'g')?.label).join(', ')})`);
  await dropCopies3();
  // Typed and saved, then the other writer deletes the card: the card stays deleted, and the
  // user's card is kept, with its text, in a conflicted copy.
  await double('.canvas-node[data-node-id="words"]');
  await until(inEditor);
  await press('End');
  await send('Input.insertText', { text: ' kept' });
  check(await until(async () => (await wordsText()) === 'peer edit kept', 80), 'the text typed before the delete is saved');
  await outside3({ remove: 'words' });
  check(await until(async () => !(await inEditor()), 80), 'the editor closes when the other writer deletes its card');
  await send('Input.insertText', { text: ' lost?' });
  await sleep(700);
  await until(async () => (await copies3()).length === 1, 80);
  kept3f = await copies3();
  check(!(await card(B3, 'words')) && kept3f.length === 1 && kept3f[0].board.nodes.find((n) => n.id === 'words')?.text === 'peer edit kept',
    `the card stays deleted, and the user's card is kept in a conflicted copy (${kept3f.map((c) => JSON.stringify(c.board.nodes.find((n) => n.id === 'words')?.text)).join(', ')})`);
  await dropCopies3();
  await click('.canvas-view');
  await chord('w');
  await until(() => run((B3) => !ws.groups().some((g) => g.tabs.some((t) => t.viewFile === B3)), B3));

  // 2f g. Review r5: one board in two splits. Edits in both splits before either is saved, a card
  // typed into in one split after the other removed it, and the other split's save landing while
  // an editor is open on a card it removed.
  const B5 = 'SK5 board.canvas';
  await run(async (B5, text) => {
    const { api } = await import('/src/api.ts');
    await api.createNote(B5, text);
    await ws.vault.refreshFiles();
    await ws.open(B5);
  }, B5, JSON.stringify({ nodes: [
    { id: 'l', type: 'text', text: 'Left card', x: 0, y: 0, width: 240, height: 80 },
    { id: 'r', type: 'text', text: 'Right card', x: 0, y: 160, width: 240, height: 80 },
    { id: 'x', type: 'text', text: 'Shared card', x: 0, y: 320, width: 240, height: 80 },
    { id: 'y', type: 'text', text: 'Other card', x: 0, y: 480, width: 240, height: 80 },
  ], edges: [] }, null, '\t'));
  const views5 = () => run((B5) => ws.groups().filter((g) => g.active.viewFile === B5).length, B5);
  const at5 = (id, nth) => center(`.canvas-node[data-node-id="${id}"]`, nth);
  const shown5 = (id) => run((id) => [...document.querySelectorAll('.canvas-view')].filter((v) => v.getBoundingClientRect().width > 0)
    .sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)
    .map((v) => v.querySelector(`.canvas-node[data-node-id="${id}"]`)?.textContent.replace(/\s+/g, ' ').trim() ?? null), id);
  const blank5 = (nth) => run((nth) => { const v = [...document.querySelectorAll('.canvas-view')].filter((el) => el.getBoundingClientRect().width > 0).sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)[nth].getBoundingClientRect(); return { x: v.x + v.width - 40, y: v.y + v.height - 60 }; }, nth);
  const hold5 = () => run((B5) => import('/src/canvas/pending.ts').then((m) => { window.__skHold5 = (p) => p === B5; m.holdCanvases(window.__skHold5); }), B5);
  const release5 = () => run(() => import('/src/canvas/pending.ts').then((m) => m.releaseCanvases(window.__skHold5)));
  const copies5 = () => run(() => import('/src/api.ts').then(async ({ api }) => {
    await ws.vault.refreshFiles();
    const found = ws.vault.files.filter((f) => f.path.startsWith('SK5 board (conflicted copy')).map((f) => f.path);
    return Promise.all(found.map(async (path) => ({ path, board: JSON.parse(await api.readNote(path)) })));
  }));
  const pending5 = () => run(() => import('/src/canvas/pending.ts').then((m) => m.canvasesPending()));
  check(await until(async () => !!(await at5('x', 0))), 'the fifth board is open');
  await palette('Split right');
  check(await until(async () => (await views5()) === 2 && !!(await at5('r', 1))), `the fifth board is in two splits (${await views5()})`);
  await sleep(500);
  // g1. A drag in the left split and typing in the right one, while saves are held.
  await hold5();
  const lFrom = await at5('l', 0);
  if (lFrom) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...lFrom });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...lFrom, button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 8; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: lFrom.x + i * 10, y: lFrom.y + i * 2, button: 'left', buttons: 1 }); await sleep(16); }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: lFrom.x + 80, y: lFrom.y + 16, button: 'left', buttons: 0, clickCount: 1 });
  } else check(false, 'the left card is on screen to drag');
  await sleep(300);
  const rAt = await at5('r', 1);
  check(!!rAt, 'the right split shows its card to edit');
  if (rAt) await double(rAt);
  check(await until(inEditor), 'double-click edits a card in the right split');
  await press('End');
  await send('Input.insertText', { text: ' typed' });
  await sleep(200);
  await click(await blank5(1));
  await sleep(300);
  check(await pending5() && (await card(B5, 'l'))?.x === 0, `both edits are unsaved while saves are held (pending ${await pending5()})`);
  await release5();
  check(await until(async () => { const b = await cards(B5); return b?.nodes?.find((n) => n.id === 'l')?.x !== 0 && b?.nodes?.find((n) => n.id === 'r')?.text === 'Right card typed'; }, 80),
    `two splits: the saved board has the left split's drag and the right split's typing (l.x ${(await card(B5, 'l'))?.x}, r ${JSON.stringify((await card(B5, 'r'))?.text)})`);
  check(await until(async () => (await shown5('r')).every((t) => t?.includes('Right card typed')), 80), `both splits show the typed text (${JSON.stringify(await shown5('r'))})`);
  // g2. The right split removes a card; the left one, drawn before that, has it, and the user
  // types in it there. The typing is kept in a conflicted copy, and the card stays removed.
  await hold5();
  const xRight = await at5('x', 1);
  if (xRight) { await click(xRight); await press('Backspace'); }
  await sleep(300);
  check((await shown5('x'))[1] === null && (await shown5('x'))[0] !== null, `the right split removed the card; the left one, not saved to, still shows it (${JSON.stringify(await shown5('x'))})`);
  const xLeft = await at5('x', 0);
  if (xLeft) await double(xLeft);
  check(await until(inEditor), 'double-click edits that card in the left split');
  await press('End');
  await send('Input.insertText', { text: ' typed' });
  check(await until(async () => !(await inEditor()), 80), 'the editor closes: the other split removed its card');
  await send('Input.insertText', { text: ' more' });
  await sleep(300);
  await release5();
  await until(async () => (await copies5()).length === 1, 80);
  await until(async () => !(await pending5()) && !(await card(B5, 'x')), 80);
  let kept5 = await copies5();
  check(!(await card(B5, 'x')) && (await card(B5, 'r'))?.text === 'Right card typed' && kept5.length === 1 && kept5[0].board.nodes.find((n) => n.id === 'x')?.text === 'Shared card typed',
    `the card stays removed, the board keeps the earlier edits, and the typing is kept in a conflicted copy (${kept5.map((c) => JSON.stringify(c.board.nodes.find((n) => n.id === 'x')?.text)).join(', ')})`);
  await run((paths) => import('/src/api.ts').then(async ({ api }) => { for (const path of paths) await api.deletePath(path); await ws.vault.refreshFiles(); }), kept5.map((c) => c.path));
  // g3. The right split removes another card, unsaved; the left split opens an editor on it; then
  // the right split's save lands. The editor closes, and later keys go nowhere.
  await sleep(400);
  await hold5();
  const yRight = await at5('y', 1);
  if (yRight) { await click(yRight); await press('Backspace'); }
  await sleep(300);
  const yLeft = await at5('y', 0);
  check(!!yLeft && (await shown5('y'))[1] === null, `the left split still shows the card the right one removed (${JSON.stringify(await shown5('y'))})`);
  if (yLeft) await double(yLeft);
  check(await until(inEditor), 'double-click edits it in the left split');
  await release5();
  check(await until(async () => !(await inEditor()), 80), 'the other split\'s save lands: the editor on the card it removed closes');
  await send('Input.insertText', { text: 'zz' });
  await sleep(700);
  kept5 = await copies5();
  check(!(await card(B5, 'y')) && (await shown5('y')).every((t) => t === null) && kept5.length === 0,
    `the card stays removed in both splits, and nothing typed was copied (${JSON.stringify(await shown5('y'))}, ${kept5.length} copies)`);
  await click(await blank5(1));
  await chord('w');
  await until(async () => (await views5()) === 1);
  // g4. Storage refuses the conflicted copy's record, and its create is held. Review r6: the
  // editor closes at once, as when the copy is journaled, so nothing typed is outside the copy;
  // later keys reach nothing, and a quit's save waits for the copy.
  await run(() => {
    window.__skSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (String(key).startsWith('grove.saveHandoff.') && String(value).includes('conflicted copy')) throw new DOMException('full', 'QuotaExceededError');
      return window.__skSetItem.call(this, key, value);
    };
  });
  await holdCreate();
  const lAt4 = await at5('l', 0);
  if (lAt4) await double(lAt4);
  check(await until(inEditor), 'double-click edits the left card');
  await press('End');
  await send('Input.insertText', { text: ' four' });
  await until(async () => (await card(B5, 'l'))?.text === 'Left card four', 80);
  await run(async (B5) => {
    const { api } = await import('/src/api.ts');
    const board = JSON.parse(await api.readNote(B5));
    board.nodes.find((n) => n.id === 'l').text = 'Peer left';
    await api.writeNote(B5, JSON.stringify(board, null, '\t'));
    ws.vault.written(B5);
  }, B5);
  check(await until(() => run(() => window.__skCreates > 0), 80), 'the copy is being created, and its create is held');
  check(await until(async () => !(await inEditor()), 80), 'with its record refused, the editor still closes at once');
  await send('Input.insertText', { text: ' later' });
  await sleep(300);
  await run(() => { window.__skSaved = 'waiting'; import('/src/canvas/pending.ts').then((m) => m.saveCanvases()).then((ok) => { window.__skSaved = ok; }, () => { window.__skSaved = 'failed'; }); });
  await sleep(500);
  const waited = await run(() => window.__skSaved);
  await run(() => window.__skCreated());
  await until(() => run(() => window.__skSaved !== 'waiting'), 80);
  const saved4 = await run(() => window.__skSaved);
  await run(() => { Storage.prototype.setItem = window.__skSetItem; });
  await until(async () => (await copies5()).length === 1, 80);
  await sleep(300);
  kept5 = await copies5();
  const texts4 = kept5.map((c) => c.board.nodes.find((n) => n.id === 'l')?.text);
  check(waited === 'waiting' && saved4 === true && (await card(B5, 'l'))?.text === 'Peer left' && JSON.stringify(texts4) === JSON.stringify(['Left card four']),
    `the save waits for the copy (${waited}, then ${saved4}); the board keeps the other text, later keys reach nothing, and the copy holds what was typed (${JSON.stringify(texts4)})`);
  await run((paths) => import('/src/api.ts').then(async ({ api }) => { for (const path of paths) await api.deletePath(path); await ws.vault.refreshFiles(); }), kept5.map((c) => c.path));
  await click(await blank5(0));
  await chord('w');
  await until(async () => (await views5()) === 0);

  // 2f h. Review r6: one board in two splits, saves held. Group and edge labels committed in the
  // right split, drawn before the left split removed or relabeled their target; then Undo in a
  // split after its edit was made on the left split's unsaved board.
  const B6 = 'SK6 board.canvas';
  await run(async (B6, text) => {
    const { api } = await import('/src/api.ts');
    await api.createNote(B6, text);
    await ws.vault.refreshFiles();
    await ws.open(B6);
  }, B6, JSON.stringify({ nodes: [
    { id: 'g', type: 'group', label: 'Team', x: -40, y: -60, width: 300, height: 140 },
    { id: 'g2', type: 'group', label: 'Crew', x: 340, y: -60, width: 300, height: 140 },
    { id: 'a', type: 'text', text: 'A card', x: 0, y: 200, width: 200, height: 80 },
    { id: 'b', type: 'text', text: 'B card', x: 0, y: 400, width: 200, height: 80 },
    { id: 'c', type: 'text', text: 'C card', x: 0, y: 600, width: 200, height: 80 },
  ], edges: [
    { id: 'e1', fromNode: 'a', fromSide: 'bottom', toNode: 'b', toSide: 'top', label: 'Link' },
    { id: 'e2', fromNode: 'b', fromSide: 'bottom', toNode: 'c', toSide: 'top', label: 'Other link' },
  ] }, null, '\t'));
  const views6 = () => run((B6) => ws.groups().filter((g) => g.active.viewFile === B6).length, B6);
  // The center of `sel` in split `nth` (0 the left one), or null when that split doesn't show it.
  const inView6 = (sel, nth) => run((sel, nth) => {
    const view = [...document.querySelectorAll('.canvas-view')].filter((el) => el.getBoundingClientRect().width > 0).sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)[nth];
    const r = view?.querySelector(sel)?.getBoundingClientRect();
    return r && r.width > 0 ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
  }, sel, nth);
  const nodeAt6 = (id, nth) => inView6(`.canvas-node[data-node-id="${id}"]`, nth);
  const groupLabel6 = (id, nth) => inView6(`.canvas-node[data-node-id="${id}"] .canvas-group-label`, nth);
  const edgeLabel6 = (id, nth) => inView6(`.canvas-edge-label[data-edge-id="${id}"]`, nth);
  const blank6 = (nth) => run((nth) => { const v = [...document.querySelectorAll('.canvas-view')].filter((el) => el.getBoundingClientRect().width > 0).sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)[nth].getBoundingClientRect(); return { x: v.x + v.width - 40, y: v.y + v.height - 60 }; }, nth);
  const editing6 = () => run(() => !!document.activeElement?.closest('.canvas-node.is-editing, .canvas-group-label.is-editing, .canvas-edge-label.is-editing'));
  const hold6 = () => run((B6) => import('/src/canvas/pending.ts').then((m) => { window.__skHold6 = (p) => p === B6; m.holdCanvases(window.__skHold6); }), B6);
  const release6 = () => run(() => import('/src/canvas/pending.ts').then((m) => m.releaseCanvases(window.__skHold6)));
  const pending6 = () => run(() => import('/src/canvas/pending.ts').then((m) => m.canvasesPending()));
  const copies6 = () => run(() => import('/src/api.ts').then(async ({ api }) => {
    await ws.vault.refreshFiles();
    const found = ws.vault.files.filter((f) => f.path.startsWith('SK6 board (conflicted copy')).map((f) => f.path);
    return Promise.all(found.map(async (path) => ({ path, board: JSON.parse(await api.readNote(path)) })));
  }));
  const dropCopies6 = async () => run((paths) => import('/src/api.ts').then(async ({ api }) => { for (const path of paths) await api.deletePath(path); await ws.vault.refreshFiles(); }), (await copies6()).map((c) => c.path));
  const edge6 = async (id) => (await cards(B6))?.edges?.find((e) => e.id === id);
  // Edit a label in split `nth` and commit it with Enter.
  const relabel6 = async (at, value, what) => {
    check(!!at, `${what} is on screen`);
    if (!at) return;
    await double(at);
    check(await until(editing6), `double-click edits ${what}`);
    await chord('a');
    await type(value);
    await press('Enter');
    await sleep(300);
  };
  const settled6 = async (test) => until(async () => !(await pending6()) && await test(), 80);
  // Which splits show a card or an edge label, left to right.
  const shown6 = (sel) => run((sel) => [...document.querySelectorAll('.canvas-view')].filter((v) => v.getBoundingClientRect().width > 0)
    .sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x).map((v) => !!v.querySelector(sel)), sel);
  // Remove a card or group in the left split from its context menu.
  const remove6 = async (at, sel) => {
    await click(at, 'right');
    await until(() => run(() => [...document.querySelectorAll('.menu-item')].some((e) => e.textContent.trim() === 'Remove')));
    const item = await run(() => { const e = [...document.querySelectorAll('.menu-item')].find((e) => e.textContent.trim() === 'Remove'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    check(!!item, 'right-click offers Remove');
    if (item) await click(item);
    await sleep(300);
    const now = await shown6(sel);
    check(!now[0] && now[1], `the left split removed it, unsaved; the right one, not saved to, still shows it (${JSON.stringify(now)})`);
  };
  check(await until(async () => !!(await nodeAt6('a', 0))), 'the sixth board is open');
  await palette('Split right');
  check(await until(async () => (await views6()) === 2 && !!(await nodeAt6('a', 1))), `the sixth board is in two splits (${await views6()})`);
  await sleep(500);
  // h1. The left split removes a group; the right one, drawn before, relabels it.
  await hold6();
  const gLeft = await nodeAt6('g', 0);
  if (gLeft) await remove6(gLeft, '.canvas-node[data-node-id="g"]');
  await relabel6(await groupLabel6('g', 1), 'Right team', 'the removed group\'s label in the right split');
  check(!(await editing6()), 'Enter closes the label editor');
  await release6();
  await settled6(async () => !(await card(B6, 'g')));
  await until(async () => (await copies6()).length === 1, 80);
  let kept6 = await copies6();
  check(!(await card(B6, 'g')) && kept6.length === 1 && kept6[0].board.nodes.find((n) => n.id === 'g')?.label === 'Right team',
    `the group stays removed, and the label typed for it is kept in a conflicted copy (${kept6.map((c) => c.board.nodes.find((n) => n.id === 'g')?.label).join(', ')})`);
  await dropCopies6();
  // h2. Both splits relabel one group: the left's label is saved first, the right's commit comes later.
  await sleep(300);
  await hold6();
  await relabel6(await groupLabel6('g2', 0), 'Left crew', 'the group label in the left split');
  await relabel6(await groupLabel6('g2', 1), 'Right crew', 'the same group label in the right split');
  await release6();
  await settled6(async () => (await card(B6, 'g2'))?.label === 'Left crew');
  await until(async () => (await copies6()).length === 1, 80);
  kept6 = await copies6();
  check((await card(B6, 'g2'))?.label === 'Left crew' && kept6.length === 1 && kept6[0].board.nodes.find((n) => n.id === 'g2')?.label === 'Right crew',
    `the left split's label stays, and the right split's is kept in a copy (${(await card(B6, 'g2'))?.label}; ${kept6.map((c) => c.board.nodes.find((n) => n.id === 'g2')?.label).join(', ')})`);
  await dropCopies6();
  // h3. The left split removes a card, and its edge with it; the right one relabels that edge.
  await sleep(300);
  await hold6();
  const cLeft = await nodeAt6('c', 0);
  if (cLeft) await remove6(cLeft, '.canvas-node[data-node-id="c"]');
  await relabel6(await edgeLabel6('e2', 1), 'Right link', 'the removed edge\'s label in the right split');
  await release6();
  await settled6(async () => !(await edge6('e2')) && !(await card(B6, 'c')));
  await until(async () => (await copies6()).length === 1, 80);
  kept6 = await copies6();
  const keptEdge = kept6[0]?.board.edges.find((e) => e.id === 'e2');
  check(!(await edge6('e2')) && kept6.length === 1 && keptEdge?.label === 'Right link' && kept6[0].board.nodes.some((n) => n.id === 'c'),
    `the edge stays removed, and its new label is kept in a copy with the card it needs (${JSON.stringify(keptEdge)})`);
  await dropCopies6();
  // h4. Both splits relabel one edge.
  await sleep(300);
  await hold6();
  await relabel6(await edgeLabel6('e1', 0), 'Left link', 'the edge label in the left split');
  await relabel6(await edgeLabel6('e1', 1), 'Right link', 'the same edge label in the right split');
  await release6();
  await settled6(async () => (await edge6('e1'))?.label === 'Left link');
  await until(async () => (await copies6()).length === 1, 80);
  kept6 = await copies6();
  check((await edge6('e1'))?.label === 'Left link' && kept6.length === 1 && kept6[0].board.edges.find((e) => e.id === 'e1')?.label === 'Right link',
    `the left split's edge label stays, and the right split's is kept in a copy (${(await edge6('e1'))?.label}; ${kept6.map((c) => c.board.edges.find((e) => e.id === 'e1')?.label).join(', ')})`);
  await dropCopies6();
  // h5. Typing in one card in the left split, a drag of another card in the right split, then Undo
  // in the right split: the drag is undone, and the left split's typing stays.
  await sleep(300);
  for (const nth of [1, 0]) { await click(await blank6(nth)); await press('Escape'); }
  await hold6();
  const aLeft = await nodeAt6('a', 0);
  if (aLeft) await double(aLeft);
  check(await until(editing6), 'double-click edits a card in the left split');
  await press('End');
  await send('Input.insertText', { text: ' left' });
  await sleep(200);
  await click(await blank6(0));
  await sleep(300);
  const bRight = await nodeAt6('b', 1);
  if (bRight) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...bRight });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...bRight, button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 8; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: bRight.x + i * 10, y: bRight.y, button: 'left', buttons: 1 }); await sleep(16); }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: bRight.x + 80, y: bRight.y, button: 'left', buttons: 0, clickCount: 1 });
  } else check(false, 'the right split shows the card to drag');
  await sleep(300);
  await click(await blank6(1));
  await chord('z');
  await sleep(300);
  await release6();
  await settled6(async () => (await card(B6, 'a'))?.text === 'A card left');
  check((await card(B6, 'a'))?.text === 'A card left' && (await card(B6, 'b'))?.x === 0,
    `Undo in the right split takes back its drag and keeps the left split's typing (a ${JSON.stringify((await card(B6, 'a'))?.text)}, b.x ${(await card(B6, 'b'))?.x})`);
  // h6 (review r7). The layout is put back with both splits on the board, as a restart does: both
  // first reads go out together, and the backend answers them in the order they were sent.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    window.__skRead = api.readNote;
    window.__skReads = 0;
    let last = Promise.resolve();
    api.readNote = (...args) => {
      window.__skReads++;
      const reply = last.then(() => new Promise((resolve) => setTimeout(resolve, 40))).then(() => window.__skRead.apply(api, args));
      last = reply.catch(() => {});
      return reply;
    };
    await ws.restoreLayout(ws.saveLayout());
  });
  const both6 = async () => {
    const shown = await run(() => [...document.querySelectorAll('.canvas-view')].filter((v) => v.getBoundingClientRect().width > 0)
      .map((v) => v.querySelectorAll('.canvas-node[data-node-id]').length));
    return shown.length === 2 && shown.every((n) => n > 0) ? shown : null;
  };
  const restored6 = await until(both6, 60);
  const reads6 = await run(async () => { const { api } = await import('/src/api.ts'); api.readNote = window.__skRead; return window.__skReads; });
  check(!!restored6, `both splits put back by the layout show the board, their first reads answered in order (${JSON.stringify(await both6())} cards, ${reads6} reads)`);
  // h7 (review r8). A mixed selection in a stale split: the right split selects card b and the
  // edge a → b, while the left split's reconnect of that edge to c is unsaved, and removes both.
  // The edge was removed by the user, so it goes, though the board has it on a → c now.
  await run(async (B6, text) => {
    const { api } = await import('/src/api.ts');
    await api.writeNote(B6, text);
    ws.vault.written(B6);
  }, B6, JSON.stringify({ nodes: [
    { id: 'a', type: 'text', text: 'A card', x: 0, y: 0, width: 200, height: 80 },
    { id: 'b', type: 'text', text: 'B card', x: 0, y: 220, width: 200, height: 80 },
    { id: 'c', type: 'text', text: 'C card', x: 320, y: 220, width: 200, height: 80 },
  ], edges: [{ id: 'e7', fromNode: 'a', fromSide: 'bottom', toNode: 'b', toSide: 'top', label: 'Seven' }] }, null, '\t'));
  check(await until(async () => !!(await nodeAt6('c', 0)) && !!(await nodeAt6('c', 1)) && !!(await edgeLabel6('e7', 1))), 'both splits show the reset board');
  await hold6();
  const e7Left = await edgeLabel6('e7', 0);
  if (e7Left) await click(e7Left);
  const end7 = await inView6('.canvas-edge-end[data-edge-id="e7"][data-edge-end="to"]', 0);
  const cTop = await run(() => {
    const view = [...document.querySelectorAll('.canvas-view')].filter((el) => el.getBoundingClientRect().width > 0).sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)[0];
    const r = view.querySelector('.canvas-node[data-node-id="c"]').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.top + 3 };
  });
  check(!!end7, 'the selected edge shows its end handle in the left split');
  if (end7) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...end7 });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...end7, button: 'left', buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 10; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: end7.x + (cTop.x - end7.x) * i / 10, y: end7.y + (cTop.y - end7.y) * i / 10, button: 'left', buttons: 1 }); await sleep(16); }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...cTop, button: 'left', buttons: 0, clickCount: 1 });
  }
  await sleep(300);
  const held7 = await run((B6) => import('/src/canvas/pending.ts').then((m) => m.snapshotCanvases().find((s) => s.path === B6)?.text ?? null), B6);
  check(!!held7 && JSON.parse(held7).edges.find((e) => e.id === 'e7')?.toNode === 'c', `the left split's reconnect to c is unsaved (${held7 && JSON.stringify(JSON.parse(held7).edges)})`);
  // A point on the edge's line in the right split, a quarter of the way along, clear of its label.
  const e7Line = () => run(() => {
    const view = [...document.querySelectorAll('.canvas-view')].filter((el) => el.getBoundingClientRect().width > 0).sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)[1];
    const e = view?.querySelector('path.canvas-edge[data-edge-id="e7"]');
    if (!e) return null;
    const p = e.getPointAtLength(e.getTotalLength() / 4), at = new DOMPoint(p.x, p.y).matrixTransform(e.getScreenCTM());
    return { x: at.x, y: at.y };
  });
  const bRight7 = await nodeAt6('b', 1), e7Right = await e7Line();
  if (bRight7) await click(bRight7);
  if (e7Right) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...e7Right, modifiers: 8 });
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...e7Right, button: 'left', clickCount: 1, modifiers: 8 });
    await sleep(100);
  }
  const chosen7 = await run(() => {
    const view = [...document.querySelectorAll('.canvas-view')].filter((el) => el.getBoundingClientRect().width > 0).sort((a, b) => a.getBoundingClientRect().x - b.getBoundingClientRect().x)[1];
    return { cards: [...view.querySelectorAll('.canvas-node.is-selected')].map((n) => n.dataset.nodeId), edge: !!view.querySelector('path.canvas-edge[data-edge-id="e7"].is-selected') };
  });
  check(JSON.stringify(chosen7) === JSON.stringify({ cards: ['b'], edge: true }), `the right split, drawn before, has card b and the edge selected (${JSON.stringify(chosen7)})`);
  const bAgain7 = await nodeAt6('b', 1);
  if (bAgain7) {
    await click(bAgain7, 'right');
    await until(() => run(() => [...document.querySelectorAll('.menu-item')].some((e) => e.textContent.trim() === 'Remove')));
    const item = await run(() => { const e = [...document.querySelectorAll('.menu-item')].find((e) => e.textContent.trim() === 'Remove'); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    if (item) await click(item);
  }
  await sleep(300);
  await release6();
  await settled6(async () => !(await card(B6, 'b')));
  const board7 = await cards(B6);
  check(!!board7 && !board7.nodes.some((n) => n.id === 'b') && board7.nodes.some((n) => n.id === 'c') && !(board7.edges ?? []).some((e) => e.id === 'e7'),
    `card b and the edge the user removed with it are gone, though the other split had moved the edge to c (${board7 && JSON.stringify(board7.edges)})`);
  await click(await blank6(1));
  await chord('w');
  await until(async () => (await views6()) === 1);
  await click(await blank6(0));
  await chord('w');
  await until(async () => (await views6()) === 0);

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
