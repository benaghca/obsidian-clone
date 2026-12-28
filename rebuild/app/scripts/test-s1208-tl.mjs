// S1208 TL: a rename updates wikilinks in a canvas text card and a drawing text element.
// Real keys and clicks in headless Chromium. A fenced link stays. Declining leaves the
// wikilinks and still retargets a file card. Accepting updates an open card, and undo of
// the typing does not put the old link back.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, chord, click, double, check }) => {
  const until = async (test, tries = 80) => { for (let i = 0; i < tries; i++) { if (await test()) return true; await sleep(50); } return false; };
  const type = async (text) => {
    for (const c of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c, unmodifiedText: c });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: c });
      await sleep(15);
    }
  };
  const read = (path) => run(async (path) => { const { api } = await import('/src/api.ts'); return api.readNote(path).catch(() => null); }, path);
  const board = async (path) => JSON.parse(await read(path));
  const row = (path) => run((path) => {
    const el = document.querySelector(`.nav-files-container [data-path="${path}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + 30, y: r.y + r.height / 2 };
  }, path);
  const menu = async (title) => {
    const at = await run((title) => {
      const item = [...document.querySelectorAll('.menu .menu-item')].find((el) => (el.querySelector('.menu-item-title') ?? el).textContent.trim() === title);
      if (!item) return null;
      const r = item.getBoundingClientRect();
      return { x: r.x + Math.min(24, r.width / 2), y: r.y + r.height / 2 };
    }, title);
    check(!!at, `menu has ${title}`);
    if (at) await click(at);
  };
  const button = async (title) => {
    const at = await run((title) => {
      const item = [...document.querySelectorAll('.modal button')].find((el) => el.textContent.trim() === title);
      if (!item) return null;
      const r = item.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, title);
    check(!!at, `dialog has ${title}`);
    if (at) await click(at);
  };

  const card = 'Hello\nsee [[Old]]\n- item\nlazy\n    ```\n    [[Old]]\n    ```\nout [[Old]]';
  const canvas = JSON.stringify({
    nodes: [
      { id: 'g', type: 'group', label: '[[Old]]', x: 0, y: 0, width: 720, height: 400 },
      { id: 't', type: 'text', text: card, x: 40, y: 48, width: 340, height: 240 },
      { id: 'f', type: 'file', file: 'TL/Old.md', x: 420, y: 48, width: 240, height: 90 },
    ],
    edges: [{ id: 'e', fromNode: 't', fromSide: 'right', toNode: 'f', toSide: 'left', label: '[[Old]]' }],
  });
  const drawing = JSON.stringify({
    type: 'excalidraw', version: 2, source: 'grove',
    elements: [
      { id: 't', type: 'text', x: 10, y: 10, width: 140, height: 28, text: '[[Old]]', originalText: 'see [[Old]]', fontSize: 20, fontFamily: 1 },
      { id: 'r', type: 'rectangle', x: 10, y: 60, width: 40, height: 40, text: '[[Old]]' },
    ],
    appState: { viewBackgroundColor: '#ffffff' }, files: {},
  }, null, 2).replaceAll('\n', '\r\n');
  const other = JSON.stringify({
    nodes: [
      { id: 't', type: 'text', text: '[[Keep]]', x: 20, y: 20, width: 200, height: 80 },
      { id: 'f', type: 'file', file: 'TL/Keep.md', x: 260, y: 20, width: 200, height: 80 },
    ],
    edges: [],
  });

  await run(async (files) => {
    const { api } = await import('/src/api.ts');
    await api.createFolder('TL');
    for (const [path, text] of Object.entries(files)) await api.createNote(path, text);
    // Tauri returns LF from note_version, restores the file's CRLF on write and reads it back raw.
    const version = api.noteVersion, write = api.writeNote;
    window.restoreDrawingIO = () => { api.noteVersion = version; api.writeNote = write; };
    api.noteVersion = async (vault, path) => {
      const disk = await version(vault, path);
      return path === 'TL/Sketch.excalidraw' && disk?.text ? { ...disk, text: disk.text.replaceAll('\r\n', '\n') } : disk;
    };
    api.writeNote = (path, text, ...args) => write(path,
      path === 'TL/Sketch.excalidraw' ? text.replace(/\r?\n/g, '\r\n') : text, ...args);
    await ws.vault.refreshFiles();
    await ws.vault.refreshLinks();
    settings.set('app.json', 'alwaysUpdateLinks', false);
    settings.set('app.json', 'newLinkFormat', 'shortest');
  }, {
    'TL/Keep.md': '# Keep\n',
    'TL/Old.md': '# Old\n',
    'TL/Source.md': '[[Old]]\n',
    'TL/Other.canvas': other,
    'TL/Board.canvas': canvas,
    'TL/Sketch.excalidraw': drawing,
  });

  // Decline: the wikilink stays, the file card still follows.
  const folder = await row('TL');
  check(!!folder, 'the TL folder is in the file list');
  if (folder) await click(folder);
  await sleep(150);
  let at = await row('TL/Keep.md');
  check(!!at, 'Keep is in the file list');
  if (at) await click(at, 'right');
  await sleep(80);
  await menu('Rename...');
  check(await until(() => run(() => document.activeElement?.isContentEditable === true)), 'the file name is ready to edit');
  await chord('a');
  await type('Kept');
  await press('Enter');
  check(await until(() => run(() => document.querySelector('.modal-content')?.textContent?.includes('Update 1 link in 1 file'))), `declining asks about the one card (${await run(() => document.querySelector('.modal-content')?.textContent ?? '')})`);
  await button("Don't update");
  check(await until(async () => {
    const text = await read('TL/Other.canvas');
    return text?.includes('[[Keep]]') && text.includes('"file":"TL/Kept.md"') && !text.includes('[[Kept]]');
  }), `declining leaves the wikilink and retargets the file card (${await read('TL/Other.canvas')})`);

  // Accept, with the board open and a typed suffix that undo must be able to remove.
  await run(() => ws.open('TL/Sketch.excalidraw'));
  check(await until(() => run(() => !!document.querySelector('.drawing-view'))), 'the drawing is open');
  // A second tab in the same pane would close the drawing. Keep it open beside the board.
  await run(() => ws.open('TL/Board.canvas', { where: 'right' }));
  check(await until(() => run(() => !!document.querySelector('[data-node-id="t"] .canvas-node-content'))), 'the text card is drawn');
  await sleep(200);
  await run(() => {
    const log = [];
    window.__tl = log;
    const view = document.querySelector('.canvas-view');
    for (const type of ['pointerdown', 'click', 'dblclick']) view.addEventListener(type, (e) => {
      const hit = e.target;
      log.push({ t: type, trusted: e.isTrusted, prevented: e.defaultPrevented, id: hit.closest?.('[data-node-id]')?.dataset.nodeId ?? null, cls: String(hit.className ?? '').slice(0, 60), zoom: document.querySelector('.canvas-world')?.classList.contains('is-zoomed-out') === true });
    }, true);
  });
  // A zoomed-out board uses the first double-click to frame the card. The point stays off links
  // and off the top and bottom edges, which fit the card instead of editing it.
  const aim = () => run(() => {
    const card = document.querySelector('[data-node-id="t"]');
    const r = card.getBoundingClientRect();
    const spots = [[r.width / 2, 40], [48, 40], [r.width / 2, r.height / 2]];
    for (const [dx, dy] of spots) {
      const x = r.x + dx, y = r.y + dy;
      if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) continue;
      const hit = document.elementFromPoint(x, y);
      if (hit?.closest('[data-node-id="t"]') && !hit.closest('a, [data-href], .canvas-node-resizer, .canvas-node-connection-point, .canvas-selection-menu')) return { x, y };
    }
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await double(await aim());
  await sleep(200);
  if (!await run(() => !!document.querySelector('[data-node-id="t"].is-editing .cm-content'))) await double(await aim());
  const opened = await until(() => run(() => !!document.querySelector('[data-node-id="t"].is-editing .cm-content')));
  check(opened, opened ? 'the card editor is open' : `the card editor is open (${JSON.stringify(await run(() => window.__tl))})`);
  await press('End');
  await type('QQ');
  check(await until(async () => (await read('TL/Board.canvas'))?.includes('QQ')), 'the typed suffix is saved');

  at = await row('TL/Old.md');
  check(!!at, 'Old is in the file list');
  if (at) await click(at, 'right');
  await sleep(80);
  await menu('Rename...');
  check(await until(() => run(() => document.activeElement?.isContentEditable === true)), 'Old is ready to rename');
  await chord('a');
  await type('Renamed');
  await press('Enter');
  const asked = await until(() => run(() => document.querySelector('.modal-content')?.textContent?.includes('Update ')));
  const question = await run(() => document.querySelector('.modal-content')?.textContent ?? '');
  check(asked && question.includes('Update 5 links in 3 files'), `the card, the note and the drawing are counted (${question})`);
  await button('Update');
  check(await until(async () => {
    const text = await read('TL/Board.canvas');
    if (!text) return false;
    const data = JSON.parse(text);
    const body = data.nodes.find((n) => n.id === 't').text;
    return body.startsWith('HelloQQ\n') && body.includes('see [[Renamed]]') && body.includes('```\n    [[Old]]\n    ```') && body.endsWith('out [[Renamed]]')
      && data.nodes.find((n) => n.id === 'f').file === 'TL/Renamed.md'
      && data.nodes.find((n) => n.id === 'g').label === '[[Old]]'
      && data.edges[0].label === '[[Old]]';
  }, 100), `the open board follows the rename and keeps the fenced link (${await read('TL/Board.canvas')})`);
  const drawn = JSON.parse(await read('TL/Sketch.excalidraw'));
  const textEl = drawn.elements.find((el) => el.id === 't');
  const shape = drawn.elements.find((el) => el.id === 'r');
  check(textEl.text === '[[Renamed]]' && textEl.originalText === 'see [[Renamed]]' && shape.text === '[[Old]]', `the drawing text follows and the shape does not (${JSON.stringify(textEl)} ${shape.text})`);
  check((await read('TL/Source.md')) === '[[Renamed]]\n', `the note follows too (${await read('TL/Source.md')})`);
  const drawingText = () => run(() => [...document.querySelectorAll('.drawing-view text')].map((el) => el.textContent).join('|'));
  check(await until(async () => (await drawingText()).includes('[[Renamed]]')), `the open drawing shows the new link (${await drawingText()})`);

  // The rename click already left the card. A press on empty board focuses it, then undo drops the
  // typing. The link update is not an undo step, so the new name stays.
  const blank = await run(() => {
    const view = document.querySelector('.canvas-view');
    const r = view.getBoundingClientRect();
    for (let y = r.bottom - 20; y > r.top + 20; y -= 16) {
      for (let x = r.left + 16; x < r.right - 48; x += 28) {
        const hit = document.elementFromPoint(x, y);
        if (hit?.closest('.canvas-view') && !hit.closest('.canvas-controls, .canvas-card-menu, .canvas-selection-menu, .canvas-node, [data-edge-id], button, a')) return { x, y };
      }
    }
    return { x: r.left + 12, y: r.bottom - 12 };
  });
  await click(blank);
  await chord('z');
  check(await until(async () => {
    const body = (await board('TL/Board.canvas')).nodes.find((n) => n.id === 't').text;
    return body.startsWith('Hello\n') && body.includes('out [[Renamed]]') && !body.includes('QQ') && body.includes('```\n    [[Old]]\n    ```');
  }), `undo removes the typing and keeps the new link (${(await board('TL/Board.canvas')).nodes.find((n) => n.id === 't').text})`);

  // Leave one undo step in the drawing. At depth zero the save uses the original source bytes.
  const focusDrawing = () => run(() => document.querySelector('.drawing-view').focus());
  await focusDrawing();
  await chord('a');
  await press('ArrowRight');
  check(await until(async () => (await board('TL/Sketch.excalidraw')).elements[0].x === 11), 'the drawing nudge is saved before the rename');

  // A rename that does not click the board leaves the card editor open. The open text follows.
  await double(await aim());
  await sleep(200);
  if (!await run(() => !!document.querySelector('[data-node-id="t"].is-editing .cm-content'))) await double(await aim());
  check(await until(() => run(() => !!document.querySelector('[data-node-id="t"].is-editing .cm-content'))), 'the card editor is open again');
  await press('Home');
  await type('ZZ');
  check(await until(async () => (await read('TL/Board.canvas'))?.includes('ZZHello')), 'the open card saved the extra typing');
  await run(() => settings.set('app.json', 'alwaysUpdateLinks', true));
  await run(async () => {
    const { renameFile } = await import('/src/fileOps.ts');
    await renameFile(ws, 'TL/Renamed.md', 'Later');
  });
  // The editor draws a wikilink as its name, and the source stays in the card. Both have to move together.
  const shown = () => run(() => document.querySelector('[data-node-id="t"].is-editing .cm-content')?.innerText ?? '');
  check(await until(async () => {
    const text = await shown();
    const file = await read('TL/Board.canvas');
    if (!file) return false;
    const body = JSON.parse(file).nodes.find((n) => n.id === 't').text;
    return text.startsWith('ZZHello') && text.includes('see Later') && text.includes('[[Old]]') && text.includes('out Later') && !text.includes('Renamed')
      && body.startsWith('ZZHello\n') && body.includes('see [[Later]]') && body.includes('```\n    [[Old]]\n    ```') && body.endsWith('out [[Later]]');
  }), `the open editor takes the new link and keeps what was typed (${await shown()} | ${await read('TL/Board.canvas')})`);
  await chord('z');
  check(await until(async () => {
    const text = await shown();
    const body = (await board('TL/Board.canvas')).nodes.find((n) => n.id === 't').text;
    return text.startsWith('Hello') && text.includes('see Later') && body.startsWith('Hello\n')
      && body.includes('see [[Later]]') && body.endsWith('out [[Later]]') && body.includes('    [[Old]]');
  }), 'Ctrl+Z inside the card removes ZZ and keeps both renamed targets in the editor and on disk');
  // A single replacement back to the last drawn text is a real edit.
  const paste = async () => {
    await chord('a');
    await send('Input.insertText', { text: 'Paste [[Kept]]' });
  };
  const pasted = async () => (await board('TL/Board.canvas')).nodes.find(n => n.id === 't').text;
  await paste();
  check(await until(async () => await pasted() === 'Paste [[Kept]]'), 'the pre-rename text is saved');
  await run(async () => {
    const { renameFile } = await import('/src/fileOps.ts');
    await renameFile(ws, 'TL/Kept.md', 'Again');
  });
  check(await until(async () => await pasted() === 'Paste [[Again]]' && (await shown()).includes('Again')),
    'the open card takes the second rename');
  await paste();
  await press('Escape');
  check(await until(async () => await pasted() === 'Paste [[Kept]]'), 'one paste restoring the pre-rename text survives redraw');
  await focusDrawing();
  await chord('z');
  const restored = drawing.replace('[[Old]]', '[[Later]]').replace('see [[Old]]', 'see [[Later]]');
  check(await until(async () => (await read('TL/Sketch.excalidraw')) === restored),
    'undo to drawing depth zero restores the original CRLF bytes with both links renamed');

  // The scene has history and a saved edit. A watcher has not delivered the outside edit yet.
  await run(() => window.restoreDrawingIO());
  await chord('a');
  await press('ArrowRight');
  check(await until(async () => (await board('TL/Sketch.excalidraw')).elements[0].x === 11), 'another drawing step is saved');
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const { renameFile } = await import('/src/fileOps.ts');
    const path = 'TL/Sketch.excalidraw';
    const data = JSON.parse(await api.readNote(path));
    Object.assign(data.elements[0], { x: 80, text: 'outside [[Later]]' });
    await api.writeNote(path, JSON.stringify(data, null, 2));
    await renameFile(ws, 'TL/Later.md', 'Final');
  });
  check(await until(async () => (await drawingText()).includes('outside [[Final]]')), `the open scene takes the external text and the rename (${await drawingText()} / ${JSON.stringify((await board('TL/Sketch.excalidraw')).elements[0])})`);
  await sleep(450);
  check((await board('TL/Sketch.excalidraw')).elements[0].x === 80, 'the previous drawing step does not re-arm a stale save');
  await focusDrawing();
  await chord('a');
  await press('ArrowRight');
  check(await until(async () => {
    const t = (await board('TL/Sketch.excalidraw')).elements[0];
    return t.x === 81 && t.text === 'outside [[Final]]';
  }), 'a new local drawing save keeps the external edit');

  // Only the second split reads the outside edit before the rename. Edit in the first split.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('TL/Splits.canvas', JSON.stringify({
      nodes: [{ id: 'split', type: 'text', text: 'first [[Final]]', x: 0, y: 0, width: 180, height: 100 }], edges: [],
    }));
    await ws.vault.refreshFiles();
    await ws.open('TL/Splits.canvas');
  });
  const splits = () => run(() => [...document.querySelectorAll('[data-node-id="split"]')].map(el => el.textContent));
  check(await until(async () => (await splits())[0]?.includes('first')), 'the first split has the original card');
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const path = 'TL/Splits.canvas';
    await api.writeNote(path, (await api.readNote(path)).replace('first', 'outside'));
    ws.split();
  });
  check(await until(async () => (await splits())[1]?.includes('outside')), 'the second split reads the newer disk content');
  await run(async () => {
    const { renameFile } = await import('/src/fileOps.ts');
    await renameFile(ws, 'TL/Final.md', 'Both');
  });
  check(await until(async () => {
    const texts = await splits();
    return texts.length === 2 && texts.every(t => t.includes('outside') && t.includes('Both'));
  }), `both splits show the outside edit and renamed link (${await splits()})`);
  const start = await run(() => {
    const r = document.querySelector('[data-node-id="split"]').getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, button: 'left', buttons: 1, clickCount: 1 });
  for (let dx = 10; dx <= 50; dx += 10) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...start, x: start.x + dx, button: 'left', buttons: 1 });
    await sleep(16);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...start, x: start.x + 50, button: 'left', buttons: 0, clickCount: 1 });
  check(await until(async () => {
    const card = (await board('TL/Splits.canvas')).nodes[0];
    return card.x !== 0 && card.text === 'outside [[Both]]';
  }), `dragging in the first split saves over the reconciled board (${await read('TL/Splits.canvas')})`);

  // A transient failure in one split must not turn it into an empty,
  // writable canvas even though a sibling already owns the file.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const read = api.readNote;
    api.readNote = path => path === 'TL/Splits.canvas' ? Promise.reject(new Error('busy')) : read(path);
    window.resumeReads = () => { api.readNote = read; };
    ws.split(ws.active, 'bottom');
  });
  check(await until(() => run(() => !!document.querySelector('.canvas-view[inert] [role=alert]'))),
    'a split that failed to read is inert and shows the error');
  await run(async () => {
    window.resumeReads();
    const { checkBoard } = await import('/src/canvas/pending.ts');
    checkBoard('TL/Splits.canvas');
  });
  check(await until(async () => (await splits()).filter(s => s.includes('outside')).length === 3 &&
    await run(() => !document.querySelector('.canvas-view[inert], .canvas-view [role=alert]'))),
    'an unchanged watcher read clears the failed split without another edit');
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const { checkBoard } = await import('/src/canvas/pending.ts');
    const path = 'TL/Splits.canvas';
    await api.writeNote(path, (await api.readNote(path)).replace('outside', 'recovered'));
    checkBoard(path);
  });
  check(await until(async () => (await splits()).filter(s => s.includes('recovered')).length === 3),
    'a successful watcher read recovers the failed split with the real cards');

  // Split A has a pending nudge. Split B still has a live text box on the
  // older scene when another writer saves. Both branches need a copy.
  await run(async (text) => {
    const { api } = await import('/src/api.ts');
    const data = JSON.parse(text);
    data.elements.length = 1;
    await api.createNote('TL/Branches.excalidraw', JSON.stringify(data));
    await ws.vault.refreshFiles();
    await ws.open('TL/Branches.excalidraw');
    ws.split(ws.active, 'bottom');
  }, drawing);
  check(await until(() => run(() => [...document.querySelectorAll('.drawing-view text')].filter(t => t.textContent.includes('Old')).length === 2)),
    'both drawing splits loaded');
  await run(async () => {
    const { holdDrawings, releaseDrawings } = await import('/src/drawing/pending.ts');
    const under = p => p === 'TL/Branches.excalidraw';
    holdDrawings(under);
    window.releaseBranches = () => releaseDrawings(under);
    [...document.querySelectorAll('.drawing-view')].at(-2).focus();
  });
  await chord('a');
  await press('ArrowRight');
  await run(() => [...document.querySelectorAll('.drawing-view')].at(-1).focus());
  await chord('a');
  await press('Enter');
  check(await until(() => run(() => document.activeElement?.classList.contains('drawing-text-editor'))), 'the second split is typing');
  await type('Sibling');
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const { checkDrawing } = await import('/src/drawing/pending.ts');
    const path = 'TL/Branches.excalidraw';
    const data = JSON.parse(await api.readNote(path));
    data.elements[0].x = 90;
    await api.writeNote(path, JSON.stringify(data));
    checkDrawing(path);
  });
  check(await until(() => run(async () => {
    const { api } = await import('/src/api.ts');
    const paths = ws.vault.files.filter(f => f.path.startsWith('TL/Branches (conflicted copy'));
    const copies = await Promise.all(paths.map(async f => JSON.parse(await api.readNote(f.path)).elements[0]));
    return copies.some(t => t.x === 11) && copies.some(t => t.text.includes('Sibling'));
  })), 'both the unsaved nudge and live typing survive in separate drawings');
  await run(() => window.releaseBranches());
  check((await board('TL/Branches.excalidraw')).elements[0].x === 90, 'the outside drawing survives');

  // The only link is in a live textarea. It has no shared snapshot yet.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('TL/Typing.md', '# Typing');
    await ws.vault.refreshFiles();
    [...document.querySelectorAll('.drawing-view')].at(-1).focus();
  });
  await chord('a');
  await press('Enter');
  check(await until(() => run(() => document.activeElement?.classList.contains('drawing-text-editor'))), 'a fresh drawing textbox is active');
  await send('Input.insertText', { text: ' [[Typing]]' });
  await run(async () => {
    const { renameFile } = await import('/src/fileOps.ts');
    await renameFile(ws, 'TL/Typing.md', 'Typed');
  });
  check(await until(() => run(() => document.activeElement?.value?.includes('[[Typed]]'))),
    'the only link follows the rename without closing the drawing textbox');
  await press('Escape');
  check(await until(async () => (await board('TL/Branches.excalidraw')).elements[0].originalText.includes('[[Typed]]')),
    'the live link saves under the new name');
  await chord('a');
  await press('Enter');
  check(await until(() => run(() => document.activeElement?.classList.contains('drawing-text-editor'))), 'the drawing textbox reopens');
  await send('Input.insertText', { text: '[[Typed]] [[Typed]] tail' });
  await run(() => {
    const area = document.activeElement;
    area.setSelectionRange(area.value.length - 4, area.value.length, 'backward');
  });
  await run(async () => {
    const { renameFile } = await import('/src/fileOps.ts');
    await renameFile(ws, 'TL/Typed.md', 'TypedLonger');
  });
  check(await until(() => run(() => document.activeElement?.value?.endsWith('[[TypedLonger]] [[TypedLonger]] tail'))),
    'both links grow around the live drawing selection');
  check(await run(() => {
    const area = document.activeElement;
    return area.selectionDirection === 'backward' && area.value.slice(area.selectionStart, area.selectionEnd) === 'tail';
  }), 'the backward selection stays on the same word after both links grow');
  await type('more');
  check(await run(() => document.activeElement.value.endsWith('[[TypedLonger]] [[TypedLonger]] more')),
    'typing after the rename replaces the selected word');
  await press('Escape');
  check(await until(async () => (await board('TL/Branches.excalidraw')).elements[0].originalText.includes('[[TypedLonger]] [[TypedLonger]] more')),
    'the live link saves under the new name');
});

// A separate module graph runs the rename. Only the backend and window
// bus are shared. Deliver the pop-out's batched watcher after completion.
await withBrowser(async ({ run, send, on, press, chord, double, check }) => {
  const until = async test => {
    for (let i = 0; i < 60; i++) { if (await test()) return true; await sleep(50); }
    return false;
  };
  let contextId;
  const stop = on('Runtime.executionContextCreated', ({ context }) => {
    if (context.auxData?.isDefault) contextId = context.id;
  });
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const { localSaveBus } = await import('/src/vaultSwitch.ts');
    const { installPathBarrier } = await import('/src/pathBarrier.ts');
    const links = await import('/src/links/update.ts');
    const { sourceVault } = await import('/src/vaultRoot.ts');
    const bus = localSaveBus();
    await installPathBarrier({ surfaces: () => links.boardSnapshots(ws), links: request => links.peerBoardLinks(ws, request) }, { bus, self: 'peer' });
    window.peer = { api, bus, vault: sourceVault(), update: links.updateLinks };
    await api.createNote('Old.md', '# Old');
    await api.createNote('Peer.canvas', JSON.stringify({ nodes: [
      { id: 't', type: 'text', text: 'Hello [[Old]]', x: 0, y: 0, width: 320, height: 160 },
    ], edges: [] }));
    await api.createNote('Peer.excalidraw', JSON.stringify({ type: 'excalidraw', version: 2, elements: [
      { id: 't', type: 'text', x: 10, y: 10, width: 140, height: 28, text: '[[Old]]', originalText: '[[Old]]', fontSize: 20, fontFamily: 1 },
    ], appState: {}, files: {} }));
    await ws.vault.refreshFiles();
    await ws.open('Peer.excalidraw');
    await ws.open('Peer.canvas', { where: 'right' });
    const frame = document.createElement('iframe');
    frame.hidden = true;
    document.body.append(frame);
  });
  stop();
  const disk = path => run(async path => JSON.parse(await peer.api.readNote(path)), path);
  const element = async () => (await disk('Peer.excalidraw')).elements[0];
  const card = async () => (await disk('Peer.canvas')).nodes[0];
  const focus = selector => run(s => document.querySelector(s).focus(), selector);
  check(await until(() => run(() => document.querySelector('.drawing-view text') && !!document.querySelector('[data-node-id="t"]'))), 'peer views mount');
  await focus('.drawing-view');
  await chord('a');
  await press('ArrowRight');
  check(await until(async () => (await element()).x === 11), 'peer nudge saves');
  await double('[data-node-id="t"]');
  check(await until(() => run(() => !!document.querySelector('.is-editing .cm-content'))), 'peer card editor opens');
  await press('Home', 2);
  await send('Input.insertText', { text: 'Saved ' });
  check(await until(async () => (await card()).text === 'Saved Hello [[Old]]'), 'peer typing saves');
  const rename = async () => {
    const backend = parent.peer;
    const load = path => import(parent.location.origin + '/src/' + path + '.ts');
    const { api } = await load('api');
    const { setBackendRoot, setPageVault } = await load('vaultRoot');
    const { usePathPeers } = await load('pathBarrier');
    const { updateLinks } = await load('links/update');
    if (updateLinks === backend.update) throw Error('shared modules');
    setBackendRoot(backend.vault);
    setPageVault(backend.vault);
    usePathPeers({ bus: backend.bus, self: 'main', others: ['peer'] });
    for (const key of ['readNote', 'writeNote', 'noteVersion', 'listFiles']) api[key] = backend.api[key];
    const ref = path => ({ path, name: path.replace(/\.md$/, '') });
    const before = ['Old.md', 'Peer.canvas', 'Peer.excalidraw'].map(ref);
    await backend.api.renamePath('Old.md', 'New.md');
    const files = [ref('New.md'), ...before.slice(1)];
    const ws = { vault: { notes: [files[0]], fileRefs: () => files, written() {} },
      editors: { text: path => api.readNote(path) }, onMove: () => () => {} };
    const failed = [];
    const count = await updateLinks(ws, 'Old.md', 'New.md', before, [], { format: 'shortest', wikilinks: true },
      async () => true, paths => failed.push(...paths));
    return { count, failed };
  };
  const result = await send('Runtime.evaluate', { contextId, expression: '(' + rename + ')()', awaitPromise: true, returnByValue: true });
  check(result.result.value?.count === 3 && !result.result.value.failed.length, 'main updates both files ' + JSON.stringify(result));
  await run(() => {
    ws.vault.written('Peer.canvas');
    ws.vault.written('Peer.excalidraw');
  });
  check(await until(() => run(() => document.querySelector('.drawing-view text')?.textContent === '[[New]]')), 'peer displays renamed drawing');
  await sleep(350);
  check(await run(async () => !(await peer.api.listFiles()).some(f => f.path.startsWith('Peer (conflicted copy'))), 'delayed watcher creates no stale copy');
  check(await run(() => document.querySelector('.is-editing .cm-content')?.textContent.includes('New')), 'peer card stays open with renamed link');
  await press('Escape');
  await focus('.canvas-view');
  await chord('z');
  check(await until(async () => (await card()).text === 'Hello [[New]]'), 'peer board undo removes typing and keeps rename');
  await focus('.drawing-view');
  await chord('z');
  check(await until(async () => (await element()).x === 10 && (await element()).originalText === '[[New]]'), 'peer drawing undo removes nudge and keeps rename');
});
