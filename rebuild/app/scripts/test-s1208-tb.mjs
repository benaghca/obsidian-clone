// S1208 TB: a fourteenth real-app day's fixes, with real keys, clicks and wheel against the in-memory mock vault.
//
// 1. Audio and video on a machine without GStreamer's audio output: no player is made (it aborted the page).
// 2. Quick switcher: aliases and folders find a note, instead of offering to make a second one.
// 3. Canvas: Ctrl+C, X and V copy cards and the edges between them; text from elsewhere pastes as a card.
// 4. Drawing: copy, cut, paste and duplicate elements; text pastes as text; Excalidraw's other tool keys.
// 5. Canvas PDF cards show the PDF.
// 6. Presentation: fills the window from a split, with no pane header; goes on when the board changes on disk; a long
//    note scrolls under the wheel.
// 7. A drawing is its own layer only while it moves (WebKitGTK blurs a scaled layer).
// 8. Graph: a new group with no query colours nothing.
// 9. Canvas: a small card shows both of its lines; a double-click on its bottom edge fits it; a selected edge's menu
//    leaves the cards it joins in view.
import { withBrowser, sleep } from './browser.mjs';

const pdf = '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n';

await withBrowser(async ({ send, run, press, chord, click, double, move, open, point }) => {
  const failed = [];
  const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); if (!ok) failed.push(label); };
  // A part that throws on old code (a missing element, a timeout) is one failure, not the end of the run.
  const part = async (name, fn) => { try { await fn(); } catch (err) { check(false, `${name}: ${err?.message ?? JSON.stringify(err)}`); } };
  const until = async (test, tries = 60) => { for (let i = 0; i < tries; i++) { if (await test()) return true; await sleep(50); } return false; };
  const type = async (text) => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
    await sleep(150);
  };
  // A Ctrl chord as the browser's own editing command too, as a real key is.
  const edit = async (key, command) => {
    const base = { key, code: `Key${key.toUpperCase()}`, modifiers: 2, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) };
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, commands: command ? [command] : [] });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await sleep(400);
  };
  const copy = () => edit('c', 'copy'), cut = () => edit('x', 'cut'), paste = () => edit('v', 'paste');
  const read = (path) => run(async (path) => JSON.parse(await (await import('/src/api.ts')).api.readNote(path)), path);
  const f5 = async () => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'F5', code: 'F5', windowsVirtualKeyCode: 116 }); await sleep(700); };
  const drag = async (a, b) => {
    await move(a);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...a, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 6; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + (b.x - a.x) * i / 6, y: a.y + (b.y - a.y) * i / 6, button: 'left', buttons: 1 }); await sleep(20); }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...b, button: 'left', clickCount: 1 });
    await sleep(200);
  };
  const text = (id, x, y, value, extra = {}) => ({ id, type: 'text', x, y, width: 250, height: 60, text: value, ...extra });
  await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });

  // ----- 1 -----
  await part('no audio output', async () => {
    await run(async () => {
      const { api } = await import('/src/api.ts');
      await api.writeFileBytes('TB/tone.wav', new TextEncoder().encode('RIFF\0\0\0\0WAVEfmt '));
      // What WebKitGTK answers without gst-plugins-good. Every media element made is counted.
      const can = HTMLMediaElement.prototype.canPlayType;
      window.tbCan = can; window.tbLoads = 0;
      HTMLMediaElement.prototype.canPlayType = () => '';
      const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src');
      window.tbSrc = src;
      Object.defineProperty(HTMLMediaElement.prototype, 'src', { ...src, set(v) { window.tbLoads++; src.set.call(this, v); } });
      await ws.vault.refreshFiles();
    });
    await open('TB/Audio.md', 'Before\n\n![[TB/tone.wav]]\n\nAfter\n', 800);
    check(await run(() => /gst-plugins-good/.test(document.querySelector('.cm-content')?.textContent ?? '')), 'an audio embed says what is missing');
    await run(() => ws.open('TB/tone.wav'));
    await sleep(500);
    check(await run(() => /gst-plugins-good/.test(document.querySelector('.media-view')?.textContent ?? '')), 'an audio file in a tab says what is missing');
    check(await run(() => window.tbLoads) === 0, `no player is given a file (${await run(() => window.tbLoads)})`);
  });
  await run(() => { HTMLMediaElement.prototype.canPlayType = window.tbCan; Object.defineProperty(HTMLMediaElement.prototype, 'src', window.tbSrc); });

  // ----- 2 -----
  await part('quick switcher', async () => {
    await run(async () => {
      const { api } = await import('/src/api.ts');
      await api.createNote('TB/Meetings/Grove sync 90.md', 'Sync.\n');
      await api.createNote('TB/Launch list.md', '---\naliases:\n  - Kick-off checklist\n---\nBody\n');
      await ws.vault.refreshFiles();
    });
    const rows = () => run(() => [...document.querySelectorAll('.prompt .suggestion-item')].map((r) => ({ title: r.querySelector('.suggestion-title')?.textContent, note: r.querySelector('.suggestion-note')?.textContent ?? '', create: /Enter to create/.test(r.textContent) })));
    const ask = async (query) => { await chord('o'); await until(() => run(() => !!document.querySelector('.prompt-input'))); await sleep(200); await type(query); return rows(); };
    let list = await ask('kick-off');
    check(list[0]?.title === 'Kick-off checklist' && list[0].note === 'TB/Launch list' && !list.some((r) => r.create), `an alias finds its note (${JSON.stringify(list.slice(0, 2))})`);
    await press('Enter');
    await sleep(500);
    check(await run(() => ws.active.path) === 'TB/Launch list.md', 'Enter opens the note the alias names');
    list = await ask('TB/Meetings/Grove sync 90');
    check(list[0]?.title === 'Grove sync 90' && !list.some((r) => r.create), `a path finds its note (${JSON.stringify(list.slice(0, 2))})`);
    await press('Escape');
    list = await ask('meetings sync 90');
    check(list[0]?.title === 'Grove sync 90', `folder and name together find the note (${JSON.stringify(list.slice(0, 2))})`);
    await press('Escape');
    await sleep(200);
  });
  if (await run(() => !!document.querySelector('.prompt'))) await press('Escape');

  // ----- 3 -----
  await part('canvas clipboard', async () => {
    await open('TB/Clip.canvas', { nodes: [text('a', 0, 0, 'Alpha', { color: '4' }), text('b', 400, 0, 'Beta')], edges: [{ id: 'e', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left', label: 'then' }] }, 800);
    await click('.canvas-node[data-node-id="a"]');
    await chord('a');
    await copy();
    await paste();
    await sleep(700);
    let board = await read('TB/Clip.canvas');
    const copies = board.nodes.filter((n) => !['a', 'b'].includes(n.id));
    check(copies.length === 2 && copies.some((n) => n.text === 'Alpha' && n.color === '4') && copies.some((n) => n.text === 'Beta'), `Ctrl+C and Ctrl+V copy the cards (${board.nodes.length} cards)`);
    const edge = board.edges.find((e) => e.id !== 'e');
    check(!!edge && edge.label === 'then' && copies.some((n) => n.id === edge.fromNode) && copies.some((n) => n.id === edge.toNode), 'the edge between them is copied, between the copies');
    check(await run(() => document.querySelectorAll('.canvas-node.is-selected').length) === 2, 'the copies are selected');
    await cut();
    await sleep(600);
    board = await read('TB/Clip.canvas');
    check(board.nodes.map((n) => n.id).sort().join() === 'a,b' && board.edges.length === 1, 'Ctrl+X takes the selected cards and their edge away');
    await chord('z');
    await sleep(700);
    check((await read('TB/Clip.canvas')).nodes.length === 4, 'undo brings them back');
    await run(() => navigator.clipboard.writeText('Copied elsewhere'));
    await paste();
    await sleep(700);
    check((await read('TB/Clip.canvas')).nodes.some((n) => n.type === 'text' && n.text === 'Copied elsewhere'), 'text copied elsewhere pastes as a card');
  });

  // ----- 4 -----
  await part('drawing clipboard', async () => {
    await open('TB/Sketch.excalidraw', { type: 'excalidraw', version: 2, source: 'test', elements: [], appState: { gridSize: null, viewBackgroundColor: '#ffffff' }, files: {} }, 800);
    const at = await point('.drawing-view');
    await click(at);
    await press('r');
    await drag({ x: at.x - 200, y: at.y - 120 }, { x: at.x - 60, y: at.y - 40 });
    await press('Enter');
    await sleep(100);
    await type('Box');
    await press('Escape');
    await sleep(200);
    const live = async () => { await sleep(600); return (await read('TB/Sketch.excalidraw')).elements.filter((e) => !e.isDeleted); };
    await copy();
    await move({ x: at.x + 100, y: at.y + 100 });
    await paste();
    let els = await live();
    const boxes = els.filter((e) => e.type === 'rectangle'), labels = els.filter((e) => e.type === 'text');
    check(boxes.length === 2 && labels.length === 2 && labels[1].containerId === boxes[1].id && labels[1].text === 'Box', `Ctrl+C and Ctrl+V copy a shape with its label (${els.length} elements)`);
    const centre = await run((id) => { const r = document.querySelector(`.drawing-world [data-id="${id}"]`).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, boxes[1]?.id ?? '');
    check(Math.hypot(centre.x - at.x - 100, centre.y - at.y - 100) < 4, 'the copy lands at the pointer');
    await edit('d');
    els = await live();
    check(els.filter((e) => e.type === 'rectangle').length === 3, 'Ctrl+D duplicates');
    await cut();
    els = await live();
    check(els.filter((e) => e.type === 'rectangle').length === 2 && els.length === 4, 'Ctrl+X takes the selection away, label and all');
    await run(() => navigator.clipboard.writeText('Line one\nLine two'));
    await paste();
    els = await live();
    check(els.some((e) => e.type === 'text' && e.text === 'Line one\nLine two' && !e.containerId), 'text pastes as text');
    for (let i = 0; i < 4; i++) await chord('z');
    check((await live()).length === 2, 'each of them is one undo step');
    await press('o');
    check(await run(() => document.querySelector('.drawing-view').dataset.tool) === 'ellipse', 'O is the ellipse, as in Excalidraw');
    await press('2');
    check(await run(() => document.querySelector('.drawing-view').dataset.tool) === 'rectangle', '2 is the rectangle, as in Excalidraw');
    await press('Escape');
    await click({ x: at.x - 200, y: at.y - 80 }, 'right');
    check(await run(() => ['Cut', 'Copy', 'Paste', 'Duplicate', 'Delete'].every((t) => [...document.querySelectorAll('.menu-item-title')].some((e) => e.textContent === t))), 'a right-click on an element offers them');
    await press('Escape');

    // 7: a layer only while it moves.
    const layer = () => run(() => getComputedStyle(document.querySelector('.drawing-world')).willChange);
    check(await layer() === 'auto', 'a drawing at rest is not a layer of its own');
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: 40 });
    const during = await until(async () => await layer() === 'transform', 10);
    await sleep(300);
    check(during && await layer() === 'auto', 'it is one while it pans');
  });

  // ----- 5, 6 -----
  await part('canvas PDF card and presentation', async () => {
    await run(async (pdf) => {
      const { api } = await import('/src/api.ts');
      await api.writeFileBytes('TB/Doc.pdf', new TextEncoder().encode(pdf));
      await api.createNote('TB/Long.md', Array.from({ length: 120 }, (_, i) => `Line ${i}\n`).join('\n'));
      await ws.vault.refreshFiles();
    }, pdf);
    const group = (id, x) => ({ id, type: 'group', x, y: 0, width: 560, height: 400, label: id });
    const deck = { nodes: [group('one', 0), { id: 'pdf', type: 'file', file: 'TB/Doc.pdf', x: 40, y: 40, width: 480, height: 320 }, group('two', 700), { id: 'long', type: 'file', file: 'TB/Long.md', x: 740, y: 40, width: 480, height: 320 }, group('three', 1400), text('t3', 1440, 40, 'Third')], edges: [] };
    await open('TB/Deck.canvas', deck, 800);
    await run(() => { ws.split(ws.active, 'right'); });
    await sleep(900);
    await click('.mod-active .canvas-view, .workspace-leaf:last-child .canvas-view');
    await f5();
    const show = () => run(() => { const v = document.querySelector('.canvas-view.is-presenting'); if (!v) return null; const r = v.getBoundingClientRect(); return { on: document.body.classList.contains('is-canvas-presenting'), slide: v.dataset.slideId, x: r.x, y: r.y, w: r.width, h: r.height, W: innerWidth, H: innerHeight }; });
    let s = await show();
    check(!!s && s.x === 0 && s.y === 0 && s.w === s.W && s.h === s.H, `presenting from a split fills the window (${JSON.stringify(s)})`);
    check(await until(() => run(() => !!document.querySelector('.canvas-view.is-presenting [data-node-id="pdf"] iframe[src^="blob:"]'))), 'a PDF card shows the PDF');
    await press('ArrowRight');
    await sleep(800);
    const content = '.canvas-view.is-presenting [data-node-id="long"] > .canvas-node-content';
    await until(() => run((c) => document.querySelector(c)?.scrollHeight > document.querySelector(c)?.clientHeight, content));
    const p = await point(content);
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...p, deltaX: 0, deltaY: 240 });
    await sleep(300);
    const top = await run((c) => ({ top: document.querySelector(c).scrollTop, overflow: getComputedStyle(document.querySelector(c)).overflowY }), content);
    check(top.top > 50 && (await show()).slide === 'two', `the wheel scrolls a long note on its slide (${top.top})`);
    check(top.overflow === 'hidden', 'without a scroller layer, which WebKitGTK would blur');
    // Another program (a sync) changes the board.
    deck.nodes[5].text = 'Third, synced';
    await run(async (body) => { const { api } = await import('/src/api.ts'); await api.writeNote('TB/Deck.canvas', body); }, JSON.stringify(deck));
    await run(async () => { const { checkBoard } = await import('/src/canvas/pending.ts'); checkBoard('TB/Deck.canvas'); });
    await sleep(900);
    s = await show();
    check(!!s?.on && s.slide === 'two', `the show goes on at its slide when the board changes on disk (${JSON.stringify(s)})`);
    await press('ArrowRight');
    await sleep(800);
    check(await run(() => /Third, synced/.test(document.querySelector('.canvas-view.is-presenting [data-node-id="t3"]')?.textContent ?? '')), 'with the board as it is now');
    await press('Escape');
    await sleep(300);
    check(!(await run(() => document.body.classList.contains('is-canvas-presenting') || document.querySelector('.is-presenting-pane'))), 'Escape ends it, and the pane is back in its split');
    await run(() => ws.closeTab(ws.active));
    await sleep(300);
  });
  if (await run(() => document.body.classList.contains('is-canvas-presenting'))) { await press('Escape'); await sleep(300); }

  // ----- 8 -----
  await part('graph groups', async () => {
    const groups = await run(async () => {
      const { createGraphSource } = await import('/src/graph/source.ts');
      const { settings } = await import('/src/settings/store.ts');
      const cfg = structuredClone(settings.get('graph.json'));
      cfg.colorGroups = [{ query: ' ', color: { a: 1, rgb: 1 } }, { query: 'path:TB', color: { a: 1, rgb: 2 } }];
      return createGraphSource(ws, false).build(cfg, null, null, null).groups.map((g) => g.rgb);
    });
    check(JSON.stringify(groups) === '[2]', `a group with no query colours nothing (${JSON.stringify(groups)})`);
  });

  // ----- 9 -----
  await part('small cards and the edge menu', async () => {
    await open('TB/Small.canvas', { nodes: [text('two', 0, 0, 'First line\nsecond line'), text('below', 0, 120, 'Under it'), text('four', 400, 0, 'One\ntwo\nthree\nfour')], edges: [{ id: 'e', fromNode: 'two', fromSide: 'bottom', toNode: 'below', toSide: 'top' }] }, 900);
    const fit = await run(() => {
      const c = document.querySelector('[data-node-id="two"] > .canvas-node-content');
      const range = document.createRange(); range.selectNodeContents(c);
      const scale = c.getBoundingClientRect().height / c.offsetHeight, box = c.getBoundingClientRect(), rects = [...range.getClientRects()];
      return { above: (Math.min(...rects.map((r) => r.top)) - box.top) / scale, below: (box.bottom - Math.max(...rects.map((r) => r.bottom))) / scale };
    });
    check(fit.above >= 0 && fit.below >= 0, `both lines of a new card's size show whole (${JSON.stringify(fit)})`);
    const line = await run(() => { const r = document.querySelector('[data-node-id="two"]').getBoundingClientRect(), b = document.querySelector('[data-node-id="below"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: (r.bottom + b.top) / 2 }; });
    await click(line);
    await sleep(200);
    const covered = await run(() => {
      const m = document.querySelector('.canvas-selection-menu:not([hidden])').getBoundingClientRect();
      return ['two', 'below'].filter((id) => { const r = document.querySelector(`[data-node-id="${id}"]`).getBoundingClientRect(); return Math.min(m.right, r.right) - Math.max(m.left, r.left) > 1 && Math.min(m.bottom, r.bottom) - Math.max(m.top, r.top) > 1; });
    });
    check(covered.length === 0, `a selected edge's menu covers neither card it joins (${covered})`);
    // Off the middle of the edge, and then on its connection dot.
    await click('[data-node-id="four"]');
    await sleep(600);
    const edge = await run(() => { const r = document.querySelector('[data-node-id="four"]').getBoundingClientRect(); return { x: r.x + r.width / 4, y: r.bottom - 1, mid: r.x + r.width / 2 }; });
    await double({ x: edge.x, y: edge.y });
    await sleep(900);
    let board = await read('TB/Small.canvas');
    const height = board.nodes.find((n) => n.id === 'four').height;
    check(height > 100 && height < 160 && board.nodes.length === 3, `a double-click on a card's bottom edge fits its text (${height}px, ${board.nodes.length} cards)`);
    await chord('z');
    await sleep(700);
    await click('[data-node-id="four"]');
    await sleep(600);
    await double({ x: edge.mid, y: edge.y });
    await sleep(900);
    board = await read('TB/Small.canvas');
    check(board.nodes.length === 3 && board.nodes.find((n) => n.id === 'four').height === height, `so does one on its dot, and no card is added on top (${board.nodes.length} cards)`);
  });

  if (failed.length) throw new Error(`${failed.length} check(s) failed`);
});
