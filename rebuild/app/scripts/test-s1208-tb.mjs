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
// 10. Cut (review r1): nothing goes before the clipboard has it, nor when what is selected changed meanwhile; an edge
//     selected beside the cut cards stays. Undoing a pasted picture takes its bytes out of the file.
// 11. Players (review r1): a selected card's seek slider is dragged, not the card. A PDF on two cards that changes on
//     disk is read again once per card (it froze the page).
// 12. Enter before the aliases are read (review r2): the first row waits for them; a row gone to or clicked does not.
// 13. A whole drawing pasted into another (review r2): the picture files its live elements don't use stay out. One with
//     nothing live in it pastes nothing (review r3): its JSON was pasted as text, deleted pictures and all.
//
// Each part has its own file and starts from it, so on old code one missing feature fails its own checks only.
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
  // The page's clipboard writes: 'refuse' them, 'hold' them until release(), or leave them be ('').
  const writes = (mode) => run((mode) => {
    const own = Clipboard.prototype.writeText;
    window.tbHeld = [];
    if (!mode) delete navigator.clipboard.writeText;
    else navigator.clipboard.writeText = (text) => mode === 'refuse' ? Promise.reject(new DOMException('refused', 'NotAllowedError'))
      : new Promise((ok, fail) => window.tbHeld.push(() => own.call(navigator.clipboard, text).then(ok, fail)));
  }, mode);
  const release = async () => { await run(() => { for (const go of window.tbHeld.splice(0)) go(); }); await sleep(900); };
  const notices = () => run(() => { const out = [...document.querySelectorAll('.notice')].map((n) => n.textContent); document.querySelectorAll('.notice').forEach((n) => n.click()); return out; });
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

  // ----- 12 -----
  // The properties read is held until letGo(), so what is typed and entered comes first.
  await part('quick switcher before the aliases are read', async () => {
    const title = () => run(() => document.querySelector('.prompt .suggestion-item.is-selected .suggestion-title')?.textContent ?? null);
    const opened = () => run(() => ws.active.path);
    const isOpen = () => run(() => !!document.querySelector('.prompt'));
    const tabs = () => run(() => document.querySelectorAll('.workspace-tab-header').length);
    let round = 0;
    // Each round has notes of its own, so its aliases are never known from the round before.
    const start = async (extra = []) => {
      const word = `Sync${'abcdefghijk'[round++]}`;
      await run(async (word, extra) => {
        const { api } = await import('/src/api.ts');
        await api.createNote(`TB/${word} archive.md`, `---\naliases:\n  - ${word}\n---\nBody\n`);
        for (const name of ['log', ...extra]) await api.createNote(`TB/${word} ${name}.md`.replace(/ \.md$/, '.md'), 'Body\n');
        await ws.vault.refreshFiles();
        await ws.open('TB/Launch list.md');
        const own = window.tbProperties ??= api.properties;
        api.properties = (...args) => new Promise((ok, fail) => { window.tbLetGo = () => { api.properties = own; own(...args).then(ok, fail); }; });
        window.tbLetGo = null;
      }, word, extra);
      await chord('o');
      await until(isOpen);
      await type(word);
      if (!await run(() => !!window.tbLetGo)) throw new Error('the aliases were not asked for');
      return word;
    };
    const letGo = async () => { await run(() => window.tbLetGo()); await sleep(500); };

    let word = await start();
    check(await title() === `${word} log`, `the list is there before the aliases (${await title()})`);
    await press('Enter');
    await letGo();
    check(await opened() === `TB/${word} archive.md` && !await isOpen(), `Enter before the aliases are read opens the note called that (${await opened()})`);

    word = await start();
    const before = await tabs();
    await press('Enter', 2);
    await letGo();
    check(await opened() === `TB/${word} archive.md` && await tabs() === before + 1, `so does Ctrl+Enter, in a new tab (${await opened()}, ${before} -> ${await tabs()} tabs)`);
    // The later parts have the tabs they had.
    if (await tabs() > before) await run(() => ws.closeTab(ws.active));

    word = await start();
    await click('.prompt .suggestion-item');
    await sleep(300);
    check(await opened() === `TB/${word} log.md`, `a click opens the row clicked, at once (${await opened()})`);
    await letGo();
    check(await opened() === `TB/${word} log.md`, 'and the aliases change nothing after it');

    word = await start();
    await press('ArrowDown');
    await press('ArrowUp');
    const gone = await title();
    await press('Enter');
    await sleep(300);
    check(gone === `${word} log` && await opened() === `TB/${word} log.md`, `a row gone to with the arrows opens at once, the first one too (${await opened()})`);
    await letGo();

    word = await start();
    await press('ArrowDown');
    await press('ArrowUp');
    await letGo();
    check(await title() === `${word} log`, `and stays selected when the aliases arrive before Enter (${await title()})`);
    await press('Escape');

    word = await start();
    await press('Enter');
    await press('Escape');
    await letGo();
    check(await opened() === 'TB/Launch list.md' && !await isOpen(), `Escape calls a waiting Enter off (${await opened()})`);

    word = await start();
    await press('Enter');
    await type(' l');
    await letGo();
    check(await opened() === 'TB/Launch list.md' && await title() === `${word} log`, `so does typing on (${await opened()}, ${await title()})`);
    await press('Escape');

    word = await start(['']);
    await press('Enter');
    await sleep(300);
    check(await opened() === `TB/${word}.md`, `a file name typed whole doesn't wait (${await opened()})`);
    await letGo();
  });
  await run(async () => { if (window.tbProperties) (await import('/src/api.ts')).api.properties = window.tbProperties; window.tbLetGo?.(); });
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

  // ----- 10, on a board -----
  const cutBoard = async (name) => {
    const cards = { nodes: [text('a', 0, 0, 'Alpha'), text('b', 400, 0, 'Beta'), text('c', 0, 200, 'Gamma'), text('d', 400, 200, 'Delta')],
      edges: [{ id: 'ab', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left', label: 'keep' }, { id: 'cd', fromNode: 'c', fromSide: 'right', toNode: 'd', toSide: 'left' }] };
    await open(name, cards, 800);
    return async () => { const b = await read(name); return `${b.nodes.map((n) => n.id).sort()} ${b.edges.map((e) => e.id).sort()}`; };
  };
  await part('canvas cut', async () => {
    const ids = await cutBoard('TB/Cut.canvas');
    await run(() => navigator.clipboard.writeText('Before'));
    await click('.canvas-node[data-node-id="c"]');
    await writes('refuse');
    await cut();
    await sleep(700);
    check(await ids() === 'a,b,c,d ab,cd' && await run(() => document.querySelectorAll('.canvas-node').length) === 4, `a cut the clipboard refuses takes no card (${await ids()})`);
    const said = await notices();
    check(said.some((t) => /Nothing was cut/.test(t)), `and says so (${JSON.stringify(said)})`);
    await writes('hold');
    await cut();
    await sleep(700);
    check(await ids() === 'a,b,c,d ab,cd', 'the card is there while the clipboard has not answered');
    await click('.canvas-node[data-node-id="a"]');
    await release();
    check(await ids() === 'a,b,c,d ab,cd', `picking another card meanwhile cuts neither (${await ids()})`);
    check((await notices()).some((t) => /not cut/.test(t)), 'and says so');
    // The board edited meanwhile, with the selection as it was.
    await click('.canvas-node[data-node-id="c"]');
    await cut();
    await press('ArrowRight');
    await sleep(100);
    await release();
    check(await ids() === 'a,b,c,d ab,cd', `nor is a card moved meanwhile cut (${await ids()})`);
    await notices();
  });
  await writes('');
  await part('canvas cut beside an edge', async () => {
    const ids = await cutBoard('TB/Cut edge.canvas');
    // An edge between two other cards, selected with the card.
    const edge = await run(() => { const r = document.querySelector('.canvas-edge-label[data-edge-id="ab"]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await click(edge);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Shift', modifiers: 8, windowsVirtualKeyCode: 16 });
    const c = await point('.canvas-node[data-node-id="c"]');
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...c, button: 'left', clickCount: 1, modifiers: 8 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Shift', windowsVirtualKeyCode: 16 });
    await sleep(150);
    check(await run(() => document.querySelectorAll('.canvas-node.is-selected').length === 1 && !!document.querySelector('.canvas-edge-label.is-selected[data-edge-id="ab"]')), 'a card and an edge elsewhere are selected together');
    await cut();
    await sleep(900);
    check(await ids() === 'a,b,d ab', `the cut takes the card and the edge on it, and leaves the other edge (${await ids()})`);
    await paste();
    await sleep(700);
    const after = await read('TB/Cut edge.canvas');
    check(after.nodes.length === 4 && after.nodes.some((n) => n.text === 'Gamma') && after.edges.length === 1, 'and a paste brings the card back');
  });
  await writes('');

  // ----- 4 -----
  // A drawing of its own for each part: a box with a label, drawn in the file, not by hand.
  let at;
  const sketch = async (name, extra = []) => {
    await run(async () => { const { newElementRecord } = await import('/src/drawing/scene.ts'); window.tbElement = newElementRecord; });
    const elements = await run((extra) => {
      const box = window.tbElement('rectangle', { x: 0, y: 0, width: 140, height: 80, backgroundColor: '#d6e6ff' });
      const label = window.tbElement('text', { x: 50, y: 28, width: 40, height: 25, text: 'Box', originalText: 'Box', containerId: box.id, textAlign: 'center', verticalAlign: 'middle' });
      box.boundElements = [{ id: label.id, type: 'text' }];
      return [box, label, ...extra.map(([type, props]) => window.tbElement(type, props))];
    }, extra);
    await open(name, { type: 'excalidraw', version: 2, source: 'test', elements, appState: { gridSize: null, viewBackgroundColor: '#ffffff' }, files: {} }, 800);
    at = await point('.drawing-view');
    const middle = (id) => run((id) => { const r = document.querySelector(`.drawing-world [data-id="${id}"]`).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, id);
    // Off its label's letters, which are the shape's too.
    const pick = async (i = 0) => { const p = await middle(elements[i].id); await click({ x: p.x - (i ? 0 : 45), y: p.y }); };
    const data = async () => { await sleep(600); return read(name); };
    const live = async () => (await data()).elements.filter((e) => !e.isDeleted);
    return { elements, middle, pick, data, live, boxes: async () => (await live()).filter((e) => e.type === 'rectangle').length };
  };

  await part('drawing copy and paste', async () => {
    const d = await sketch('TB/Copy.excalidraw');
    await d.pick();
    await copy();
    await move({ x: at.x + 100, y: at.y + 200 });
    await paste();
    const els = await d.live();
    const boxes = els.filter((e) => e.type === 'rectangle'), labels = els.filter((e) => e.type === 'text');
    check(boxes.length === 2 && labels.length === 2 && labels[1].containerId === boxes[1].id && labels[1].text === 'Box', `Ctrl+C and Ctrl+V copy a shape with its label (${els.length} elements)`);
    const centre = boxes[1] ? await d.middle(boxes[1].id) : { x: 0, y: 0 };
    check(Math.hypot(centre.x - at.x - 100, centre.y - at.y - 200) < 4, 'the copy lands at the pointer');
    await chord('z');
    check(boxes.length === 2 && await d.boxes() === 1, 'a paste is one undo step');
  });
  await part('drawing duplicate', async () => {
    const d = await sketch('TB/Duplicate.excalidraw');
    await d.pick();
    await edit('d');
    check(await d.boxes() === 2 && (await d.live()).length === 4, 'Ctrl+D duplicates');
  });
  await part('drawing cut', async () => {
    const d = await sketch('TB/Cut.excalidraw');
    await d.pick();
    await cut();
    const left = await d.live();
    check(left.length === 0, `Ctrl+X takes the selection away, label and all (${left.length} left)`);
    await chord('z');
    check(left.length === 0 && (await d.live()).length === 2, 'and undo brings it back');
  });
  await part('drawing text paste', async () => {
    const d = await sketch('TB/Text.excalidraw');
    await click({ x: at.x, y: at.y + 200 });
    await run(() => navigator.clipboard.writeText('Line one\nLine two'));
    await paste();
    check((await d.live()).some((e) => e.type === 'text' && e.text === 'Line one\nLine two' && !e.containerId), 'text pastes as text');
  });
  await part('drawing tool keys', async () => {
    await sketch('TB/Keys.excalidraw');
    await click({ x: at.x, y: at.y + 200 });
    await press('o');
    check(await run(() => document.querySelector('.drawing-view').dataset.tool) === 'ellipse', 'O is the ellipse, as in Excalidraw');
    await press('2');
    check(await run(() => document.querySelector('.drawing-view').dataset.tool) === 'rectangle', '2 is the rectangle, as in Excalidraw');
  });
  await part('drawing menu', async () => {
    const d = await sketch('TB/Menu.excalidraw');
    const p = await d.middle(d.elements[0].id);
    await click({ x: p.x - 45, y: p.y }, 'right');
    check(await run(() => ['Cut', 'Copy', 'Paste', 'Duplicate', 'Delete'].every((t) => [...document.querySelectorAll('.menu-item-title')].some((e) => e.textContent === t))), 'a right-click on an element offers them');
    await press('Escape');
  });

  // ----- 7 -----
  await part('drawing layer', async () => {
    await sketch('TB/Layer.excalidraw');
    const layer = () => run(() => getComputedStyle(document.querySelector('.drawing-world')).willChange);
    await sleep(300);
    check(await layer() === 'auto', 'a drawing at rest is not a layer of its own');
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: 40 });
    const during = await until(async () => await layer() === 'transform', 10);
    await sleep(300);
    check(during && await layer() === 'auto', 'it is one while it pans');
  });

  // ----- 10, on a drawing -----
  await part('drawing cut and the clipboard', async () => {
    const d = await sketch('TB/Cut 2.excalidraw', [['ellipse', { x: 300, y: 0, width: 100, height: 80, backgroundColor: '#ffd6d6' }]]);
    await d.pick();
    await writes('refuse');
    await cut();
    check((await d.live()).length === 3, 'a cut the clipboard refuses takes nothing');
    check((await notices()).some((t) => /Nothing was cut/.test(t)), 'and says so');
    await writes('hold');
    await cut();
    check((await d.live()).length === 3, 'the shape is there while the clipboard has not answered');
    await d.pick(2);
    await release();
    check((await d.live()).length === 3, 'picking another shape meanwhile cuts neither');
    check((await notices()).some((t) => /not cut/.test(t)), 'and says so');
    await d.pick();
    await cut();
    await press('ArrowRight');
    await release();
    check((await d.live()).length === 3, 'nor is a shape moved meanwhile cut');
    await notices();
    await cut();
    await release();
    check((await d.live()).map((e) => e.type).join() === 'ellipse', 'left alone, the cut goes through once the clipboard has it');
  });
  await writes('');
  await part('undoing a pasted picture', async () => {
    const d = await sketch('TB/Picture.excalidraw');
    const url = await run(async () => {
      const c = document.createElement('canvas'); c.width = c.height = 40; c.getContext('2d').fillRect(5, 5, 20, 20);
      const blob = await new Promise((done) => c.toBlob(done, 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      return c.toDataURL();
    });
    // An edit before it: an undo back to the file as it was read saves that file's own text.
    await d.pick();
    await press('ArrowRight');
    await click({ x: at.x, y: at.y + 200 });
    await paste();
    await until(async () => (await d.live()).some((e) => e.type === 'image'), 8);
    let data = await d.data();
    const file = () => Object.values(data.files ?? {});
    check(file().length === 1 && file()[0].dataURL.startsWith('data:image/png') && url.length > 30, 'a picture pastes, with its bytes in the drawing');
    const pasted = file().length === 1;
    await chord('z');
    data = await d.data();
    check(pasted && !JSON.stringify(data).includes('data:image'), 'undo takes its bytes out of the saved drawing');
    await press('Z', 10);
    data = await d.data();
    check(file().length === 1 && await run(() => !!document.querySelector('.drawing-world image[href^="blob:"], .drawing-world image[*|href^="blob:"]')), 'redo puts them back, and the picture shows');
    await chord('z');
    await d.pick();
    await press('ArrowRight');
    data = await d.data();
    check(pasted && data.elements[0].x === 2 && !JSON.stringify(data).includes('data:image'), 'and a later edit saves none of them');
  });

  // ----- 13 -----
  await part('pasting a whole drawing', async () => {
    const d = await sketch('TB/Whole.excalidraw');
    await run(async () => {
      const file = (id) => ({ id, mimeType: 'image/png', dataURL: `data:image/png;base64,${btoa(id)}`, created: 1 });
      const image = (fileId, extra) => window.tbElement('image', { x: 0, y: 0, width: 40, height: 40, fileId, status: 'saved', ...extra });
      const elements = [window.tbElement('ellipse', { x: 60, y: 0, width: 40, height: 40 }), image('live-picture'), { ...image('deleted-picture'), isDeleted: true }];
      await navigator.clipboard.writeText(JSON.stringify({ type: 'excalidraw', version: 2, elements, appState: {}, files: Object.fromEntries(['live-picture', 'deleted-picture', 'unused-picture'].map((id) => [id, file(id)])) }));
    });
    await click({ x: at.x, y: at.y + 200 });
    await paste();
    await until(async () => (await d.live()).some((e) => e.type === 'image'), 8);
    const files = async () => Object.keys((await d.data()).files ?? {}).join();
    check(await files() === 'live-picture', `a whole drawing pastes with only the pictures it shows (${await files()})`);
    await chord('z');
    const undone = await files();
    await press('Z', 10);
    check(undone === '' && await files() === 'live-picture', `and undo and redo bring no other back (${undone} -> ${await files()})`);
  });

  await part('pasting a drawing with only deleted elements', async () => {
    const d = await sketch('TB/Deleted.excalidraw');
    const raw = () => run(async () => (await import('/src/api.ts')).api.readNote('TB/Deleted.excalidraw'));
    const copyOf = (type) => run(async (type) => {
      const gone = { ...window.tbElement('image', { x: 0, y: 0, width: 40, height: 40, fileId: 'deleted-picture', status: 'saved' }), isDeleted: true };
      const text = JSON.stringify({ type, version: 2, elements: [gone], appState: {}, files: { 'deleted-picture': { id: 'deleted-picture', mimeType: 'image/png', dataURL: `data:image/png;base64,${btoa('deleted-picture')}`, created: 1 } } });
      await navigator.clipboard.writeText(text);
      return await navigator.clipboard.readText() === text;
    }, type);
    // An edit first, so that a save writes the drawing out again instead of the text it was read from.
    await d.pick();
    await press('ArrowRight');
    await sleep(600);
    const before = await raw();
    for (const type of ['excalidraw', 'excalidraw/clipboard']) {
      const ready = await copyOf(type);
      await click({ x: at.x, y: at.y + 200 });
      await paste();
      await sleep(900);
      check(ready && await raw() === before, `a drawing with only a deleted picture (${type}) pastes nothing: the file is as it was`);
    }
    // The next edit saves that edit and nothing else.
    await d.pick();
    await press('ArrowRight');
    await sleep(900);
    const after = await raw(), was = JSON.parse(before), now = JSON.parse(after);
    const moved = now.elements[0]?.x === was.elements[0].x + 1;
    for (const data of [was, now]) for (const e of data.elements) for (const key of ['x', 'version', 'versionNonce', 'updated']) delete e[key];
    check(moved && JSON.stringify(now) === JSON.stringify(was) && !/deleted-picture|data:image/.test(after), `and a later edit saves only itself (${now.elements.length} elements)`);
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
    // Nothing selected: a selected card scrolled on a slide before the fix too.
    await press('Escape');
    check(await run(() => !document.querySelector('.canvas-node.is-selected')), 'no card is selected as the show starts');
    const header = () => run(() => [...document.querySelectorAll('.view-header')].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.view-header') === e; }).length);
    check(await header() === 2, `both panes have a header before it (${await header()})`);
    await f5();
    const show = () => run(() => { const v = document.querySelector('.canvas-view.is-presenting'); if (!v) return null; const r = v.getBoundingClientRect(); return { on: document.body.classList.contains('is-canvas-presenting'), slide: v.dataset.slideId, x: r.x, y: r.y, w: r.width, h: r.height, W: innerWidth, H: innerHeight }; });
    let s = await show();
    check(!!s && s.x === 0 && s.y === 0 && s.w === s.W && s.h === s.H, `presenting from a split fills the window (${JSON.stringify(s)})`);
    check(await header() === 0, `no pane header shows in a presentation (${await header()})`);
    check(await until(() => run(() => !!document.querySelector('.canvas-view.is-presenting [data-node-id="pdf"] iframe[src^="blob:"]'))), 'a PDF card shows the PDF');
    await press('ArrowRight');
    await sleep(800);
    const content = '.canvas-view.is-presenting [data-node-id="long"] > .canvas-node-content';
    await until(() => run((c) => document.querySelector(c)?.scrollHeight > document.querySelector(c)?.clientHeight, content));
    const p = await point(content);
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...p, deltaX: 0, deltaY: 240 });
    await sleep(300);
    const top = await run((c) => ({ top: document.querySelector(c).scrollTop, overflow: getComputedStyle(document.querySelector(c)).overflowY }), content);
    check(top.top > 50 && (await show())?.slide === 'two', `the wheel scrolls a long note on its slide (${top.top})`);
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
    check(await header() === 2, `and so are the headers (${await header()})`);
  });
  if (await run(() => document.body.classList.contains('is-canvas-presenting'))) { await press('Escape'); await sleep(300); }
  await run(() => ws.closeTab(ws.active));
  await sleep(300);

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

  // ----- 11 -----
  // A fresh page: part 1 told this one that it can play nothing. Last, since the PDF check can only end by killing a
  // page that froze.
  await send('Page.reload');
  await sleep(500);
  await until(() => run(() => !!window.ws?.active?.path));
  await part('players on cards', async () => {
    const made = await run(async () => {
      const { api } = await import('/src/api.ts');
      // 20 s of silence, 8 kHz mono.
      const n = 160000, wav = new DataView(new ArrayBuffer(44 + n)), put = (at, s) => [...s].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
      put(0, 'RIFF'); wav.setUint32(4, 36 + n, true); put(8, 'WAVEfmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
      wav.setUint32(24, 8000, true); wav.setUint32(28, 8000, true); wav.setUint16(32, 1, true); wav.setUint16(34, 8, true); put(36, 'data'); wav.setUint32(40, n, true);
      new Uint8Array(wav.buffer, 44).fill(128);
      await api.writeFileBytes('TB/Talk.wav', new Uint8Array(wav.buffer));
      // A second of video, from the browser's own recorder.
      const c = document.createElement('canvas'); c.width = 320; c.height = 180;
      const g = c.getContext('2d'), rec = new MediaRecorder(c.captureStream(20), { mimeType: 'video/webm' }), parts = [];
      rec.ondataavailable = (e) => parts.push(e.data);
      const done = new Promise((ok) => { rec.onstop = ok; });
      rec.start();
      for (let i = 0; i < 20; i++) { g.fillStyle = `hsl(${i * 18} 80% 50%)`; g.fillRect(0, 0, 320, 180); await new Promise((ok) => setTimeout(ok, 50)); }
      rec.stop(); await done;
      const webm = new Uint8Array(await new Blob(parts).arrayBuffer());
      await api.writeFileBytes('TB/Clip.webm', webm);
      await ws.vault.refreshFiles();
      return webm.length;
    });
    const board = { nodes: [{ id: 'wav', type: 'file', file: 'TB/Talk.wav', x: 0, y: 0, width: 480, height: 100 }, { id: 'webm', type: 'file', file: 'TB/Clip.webm', x: 0, y: 200, width: 480, height: 270 }], edges: [] };
    await open('TB/Players.canvas', board, 900);
    const box = (id) => run((id) => { const s = document.querySelector(`[data-node-id="${id}"]`).style; return [s.left, s.top, s.width, s.height].join(); }, id);
    for (const [id, tag] of [['wav', 'audio'], ['webm', 'video']]) {
      const player = `[data-node-id="${id}"] ${tag}`;
      check(await until(() => run((s) => document.querySelector(s)?.readyState >= 1, player)), `the ${tag} card has its player (${made} bytes of video)`);
      await click(`[data-node-id="${id}"]`);
      await run((s) => { const p = document.querySelector(s); p.pause(); p.currentTime = 0; window.tbSeeks = 0; p.addEventListener('seeking', () => window.tbSeeks++); }, player);
      await sleep(300);
      const was = await box(id), at = await point(player);
      await move({ x: at.x + 60, y: at.y + 10 });
      await move({ x: at.x + 90, y: at.y + 10 });
      await sleep(150);
      check(await box(id) === was, `a click on the ${tag} card's player ends there: the card does not follow the pointer (${await box(id)})`);
      // The seek slider: right of the time in the audio player's row, along the foot of the video.
      const r = await run((s) => { const r = document.querySelector(s).getBoundingClientRect(); const e = document.querySelector(s); return { x: r.x, y: r.y, w: r.width, h: r.height, k: r.width / e.offsetWidth }; }, player);
      const y = tag === 'audio' ? r.y + r.h / 2 : r.y + r.h - 20 * r.k;
      const from = tag === 'audio' ? 0.45 : 0.2, to = tag === 'audio' ? 0.6 : 0.7;
      await drag({ x: r.x + r.w * from, y }, { x: r.x + r.w * to, y });
      await sleep(500);
      const seeks = await run(() => window.tbSeeks);
      check(seeks > 0, `dragging the ${tag} card's seek slider seeks (${seeks})`);
      const saved = (await read('TB/Players.canvas')).nodes.find((n) => n.id === id);
      check(await box(id) === was && JSON.stringify(saved) === JSON.stringify(board.nodes.find((n) => n.id === id)), `and leaves the card where it is (${was} -> ${await box(id)})`);
      await press('ArrowRight');
      await sleep(500);
      check(await box(id) === was, `an arrow key in the ${tag} player does not move the card`);
    }
    // A box selection that ends over a player.
    await press('Escape');
    const w = await point('[data-node-id="wav"]');
    // From empty board just off the card's corner: not from the explorer, which would drop a note here.
    const from = await run(() => { const r = document.querySelector('[data-node-id="wav"]').getBoundingClientRect(), p = { x: r.x - 14, y: r.y - 14 }, e = document.elementFromPoint(p.x, p.y); return e?.closest('.canvas-view') && !e.closest('.canvas-node, .canvas-controls') ? p : null; });
    if (!from) throw new Error('no empty board beside the audio card');
    await drag(from, w);
    const picked = await run(() => { const all = document.querySelectorAll('.canvas-node.is-selected'); return all.length === 1 && all[0].dataset.nodeId === 'wav' ? 1 : 0; });
    await move({ x: w.x + 100, y: w.y + 200 });
    await sleep(150);
    check(picked === 1 && await run(() => !document.querySelector('.canvas-selection') && document.querySelectorAll('.canvas-node.is-selected').length === 1), 'a box selection that ends over a player ends');
    // A card that isn't selected still drags by its player.
    await press('Escape');
    const was = await box('webm'), p = await point('[data-node-id="webm"]');
    // Empty board, just under the card.
    await click({ x: p.x, y: await run(() => document.querySelector('[data-node-id="webm"]').getBoundingClientRect().bottom + 40) });
    check(await run(() => !document.querySelector('.canvas-node.is-selected, .prompt')), 'a click on the empty board selects nothing');
    await drag(p, { x: p.x + 60, y: p.y });
    check(await box('webm') !== was, 'a card not selected yet is dragged as before');
  });
  await part('a PDF on two cards changes', async () => {
    await run(async (pdf) => {
      const { api } = await import('/src/api.ts');
      await api.writeFileBytes('TB/Twice.pdf', new TextEncoder().encode(pdf));
      await ws.vault.refreshFiles();
    }, pdf);
    const card = (id, x) => ({ id, type: 'file', file: 'TB/Twice.pdf', x, y: 0, width: 400, height: 300 });
    await open('TB/Twice.canvas', { nodes: [card('one', 0), card('two', 450)], edges: [] }, 900);
    const srcs = () => run(() => ['one', 'two'].map((id) => document.querySelector(`[data-node-id="${id}"] iframe`)?.src ?? ''));
    check(await until(async () => (await srcs()).every((s) => s.startsWith('blob:'))), 'both cards show the PDF');
    const before = await srcs();
    const change = run(async (pdf) => {
      const { api } = await import('/src/api.ts');
      window.tbFrames = 0;
      new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) if (n.nodeName === 'IFRAME') window.tbFrames++; }).observe(document.querySelector('.canvas-world'), { childList: true, subtree: true });
      await api.replaceFileBytes('TB/Twice.pdf', new TextEncoder().encode(pdf + '% again\n'));
      await ws.vault.onChanged('modify', ['TB/Twice.pdf']);
      await new Promise((ok) => setTimeout(ok, 800));
      return window.tbFrames;
    }, pdf);
    const frames = await Promise.race([change, sleep(8000).then(() => 'the page froze')]);
    check(frames === 2, `each is read again once (${frames})`);
    if (typeof frames === 'number') {
      const after = await srcs();
      check(after.every((s, i) => s.startsWith('blob:') && s !== before[i]), 'and shows the new one');
    }
  });

  if (failed.length) throw new Error(`${failed.length} check(s) failed`);
});
