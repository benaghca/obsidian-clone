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
