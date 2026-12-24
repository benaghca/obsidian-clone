// S1208 TJ: a real-app day on other programs' clipboards, a note's own windows, canvas and search
// (rebuild/S1208_TJ_FINDINGS.md). Real keys and clicks against the in-memory mock vault.
//
// 1. The menu's Paste and "Paste as plain text", and Ctrl+Shift+V, of what another program copied: WebKitGTK refuses the
//    page's own clipboard read, which the page here refuses in the same way. In notes, on boards and in drawings.
// 2. Files copied in a file manager, or dropped, on a board and on a drawing.
// 3. A note's own window has the sidebars, so Search and a new folder take the keyboard; closing its last tab closes it;
//    the main window's close takes it along, and the next start brings it back.
// 4. What was just typed is saved as the window loses the keyboard, so another window has it.
// 5. A setting changed in one window applies in the others.
// 6. `[[` in a table cell of a canvas card shows one list, whole.
// 7. A search that could not be read says so and is read again; "Copy search results" of thousands of files.
//
// Each part starts from its own files, so on old code one missing feature fails its own checks only.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, evaluate, run, press, click, move, open, double }) => {
  const failed = [];
  const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); if (!ok) failed.push(label); };
  const only = process.env.PART;
  const part = async (name, fn) => { if (only && !name.includes(only)) return; try { await fn(); } catch (err) { check(false, `${name}: ${err?.message ?? JSON.stringify(err)}`); } };
  const until = async (test, tries = 60) => { for (let i = 0; i < tries; i++) { if (await test()) return true; await sleep(50); } return false; };
  const type = async (text) => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
    await sleep(150);
  };
  const coded = async (key, code, modifiers) => { for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, modifiers, windowsVirtualKeyCode: key.toUpperCase().charCodeAt(0) }); await sleep(200); };
  const rightClick = async (p) => { await click(p, 'right'); await sleep(150); };
  const pick = async (title) => {
    const at = await run((title) => {
      const item = [...document.querySelectorAll('.menu .menu-item')].find((i) => (i.querySelector('.menu-item-title') ?? i).textContent.trim() === title);
      if (!item) return null;
      const r = item.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, title);
    if (!at) throw new Error(`no menu item ${title}`);
    await click(at);
  };
  const make = (files) => run(async (files) => {
    const { api } = await import('/src/api.ts');
    for (const [path, text] of Object.entries(files)) await api.createNote(path, text);
    await ws.vault.refreshFiles();
  }, files);
  const saved = (path) => run(async (path) => (await import('/src/api.ts')).api.readNote(path), path);
  const files = () => run(async () => (await (await import('/src/api.ts')).api.listFiles()).map((f) => f.path));
  const doc = () => run(() => ws.view.state.doc.toString());
  const palette = async (name) => { await press('p', 2); await sleep(150); await type(name); await press('Enter'); await sleep(400); };
  /** What another program copied: only the backend can read it, as in WebKitGTK. */
  const copied = (clip, delay = 0) => run(async (clip, delay) => {
    const refuse = () => Promise.reject(new DOMException('The request is not allowed by the user agent or the platform in the current context.', 'NotAllowedError'));
    navigator.clipboard.readText = refuse;
    navigator.clipboard.read = refuse;
    (await import('/src/mock/backend.ts')).setMockSystemClipboard?.(clip, delay);
  }, clip, delay);
  const outside = (files) => run(async (files) => (await import('/src/mock/backend.ts')).setMockOutside(files), files);
  // A picture as text, as the mock's files are.
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><rect width="40" height="30" fill="teal"/></svg>';
  /** Drop files or links on what is at a point, as the window tells the page of it. */
  const dropAt = (paths, x, y) => run(async (paths, x, y) => {
    const m = await import('/src/editor/outsideFiles.ts');
    const handed = (await import('/src/mock/backend.ts')).mockHand(paths);
    m.dropOutside(handed, x, y);
    m.dropReady(handed.grant);
  }, paths, x, y);
  const dragOver = (x, y) => run((x, y) => {
    const data = new DataTransfer();
    data.setData('text/uri-list', '');
    const drag = new DragEvent('dragover', { dataTransfer: data, clientX: x, clientY: y, bubbles: true, cancelable: true });
    document.elementFromPoint(x, y).dispatchEvent(drag);
    return drag.defaultPrevented;
  }, x, y);
  const attach = () => run(() => settings.set('app.json', 'attachmentFolderPath', 'TJ/files'));

  // ----- 1 -----
  const html = '<meta charset="utf-8"><p>Rich <strong>bold</strong> text</p><ul><li>one</li><li>two</li></ul>';
  await part('note paste', async () => {
    await attach();
    await make({ 'TJ/Paste.md': '' });
    await run(() => ws.open('TJ/Paste.md'));
    await until(() => run(() => ws.active.path === 'TJ/Paste.md'));
    const at = () => run(() => { const r = ws.view.contentDOM.querySelector('.cm-line').getBoundingClientRect(); return { x: r.left + 5, y: r.top + r.height / 2 }; });
    const empty = async () => { await run(() => { ws.view.focus(); ws.view.dispatch({ changes: { from: 0, to: ws.view.state.doc.length } }); }); await sleep(50); };
    const fromMenu = async (title) => { await rightClick(await at()); await pick(title); await sleep(300); };
    await copied({ text: 'from another program' });
    await fromMenu('Paste');
    check(await doc() === 'from another program', `the menu's Paste takes another program's text (${JSON.stringify(await doc())})`);
    await empty();
    await fromMenu('Paste as plain text');
    check(await doc() === 'from another program', `so does "Paste as plain text" (${JSON.stringify(await doc())})`);
    await empty();
    await coded('V', 'KeyV', 10);
    check(await doc() === 'from another program', `and Ctrl+Shift+V (${JSON.stringify(await doc())})`);
    await press('z', 2);
    check(await doc() === '', `one undo takes it back (${JSON.stringify(await doc())})`);

    await copied({ text: 'Rich bold text\none\ntwo', html });
    await fromMenu('Paste');
    check(await doc() === 'Rich **bold** text\n\n- one\n- two', `rich text is pasted as Markdown (${JSON.stringify(await doc())})`);
    await empty();
    await fromMenu('Paste as plain text');
    check(await doc() === 'Rich bold text\none\ntwo', `and as its plain text (${JSON.stringify(await doc())})`);
    await empty();
    await outside({ '/home/me/Plan.pdf': 'PDF' });
    await copied({ files: true });
    await fromMenu('Paste');
    check(await until(async () => (await doc()) === '![[Plan.pdf]]'), `files copied in a file manager are embedded (${JSON.stringify(await doc())})`);

    // The program that owns the clipboard answers late, and typing went on: nothing typed is replaced.
    await empty();
    await type('old');
    await run(() => ws.view.dispatch({ selection: { anchor: 0, head: 3 } }));
    await copied({ text: 'LATE' }, 500);
    await coded('V', 'KeyV', 10);
    await type('new');
    await sleep(700);
    check(await doc() === 'new', `a late answer doesn't replace what was typed since (${JSON.stringify(await doc())})`);
    await run(() => ws.saveNow());
  });

  const boardMiddle = (sel) => run((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }; }, sel);
  const nodes = async (path) => JSON.parse(await saved(path)).nodes;
  await part('board paste', async () => {
    await attach();
    const path = 'TJ/Board.canvas';
    await open(path, { nodes: [], edges: [] }, 800);
    const at = await boardMiddle('.canvas-view');
    await copied({ text: 'a card from outside' });
    await rightClick(at);
    await pick('Paste');
    check(await until(async () => (await nodes(path)).length === 1), `the board menu's Paste makes a card of another program's text (${JSON.stringify(await nodes(path))})`);
    check((await nodes(path))[0]?.text === 'a card from outside', 'with that text');
    await outside({ '/home/me/Shot.svg': svg, '/home/me/Report.pdf': 'PDF' });
    await copied({ files: true });
    await rightClick({ x: at.x + 300, y: at.y + 150 });
    await pick('Paste');
    check(await until(async () => (await nodes(path)).length === 3), `copied files are cards (${JSON.stringify(await nodes(path))})`);
    const added = (await nodes(path)).slice(1);
    check(added[0]?.file === 'TJ/files/Shot.svg' && added[0].width === 400 && added[0].height === 300 && added[1]?.file === 'TJ/files/Report.pdf', `under their own names, a picture in its shape (${JSON.stringify(added)})`);
  });
  await part('board drop', async () => {
    await attach();
    const path = 'TJ/Drops.canvas';
    await open(path, { nodes: [], edges: [] }, 800);
    const at = await boardMiddle('.canvas-view');
    check(await dragOver(at.x, at.y), 'a drag of files is accepted over a board');
    await outside({ '/home/me/Dropped.svg': svg });
    await dropAt(['/home/me/Dropped.svg'], at.x - 100, at.y - 100);
    check(await until(async () => (await nodes(path)).some((n) => n.file === 'TJ/files/Dropped.svg')), `a dropped file is a card (${JSON.stringify(await nodes(path))})`);
    const box = await run(() => { const r = document.querySelector('.canvas-node')?.getBoundingClientRect(); return r && { x: Math.round(r.x), y: Math.round(r.y) }; });
    check(box && Math.abs(box.x - (at.x - 100)) <= 2 && Math.abs(box.y - (at.y - 100)) <= 2, `where it was dropped (${JSON.stringify(box)})`);
    await dropAt(['https://example.org/a'], at.x - 300, at.y + 200);
    check(await until(async () => (await nodes(path)).some((n) => n.type === 'link' && n.url === 'https://example.org/a')), 'a web link is a web page card');
    await press('z', 2);
    check(await until(async () => (await nodes(path)).length === 1), 'one undo takes it back');
  });
  await part('drawing', async () => {
    const path = 'TJ/Sketch.excalidraw';
    const empty = { type: 'excalidraw', version: 2, source: 'test', elements: [], appState: {}, files: {} };
    await open(path, empty, 1000);
    const scene = async () => JSON.parse(await saved(path));
    const at = await boardMiddle('.drawing-view');
    await copied({ text: 'words from outside' });
    await rightClick(at);
    await pick('Paste');
    check(await until(async () => (await scene()).elements.some((e) => e.text === 'words from outside')), 'the drawing menu\'s Paste takes another program\'s text');
    await outside({ '/home/me/notes.txt': 'x', '/home/me/Shot.svg': svg });
    check(await dragOver(at.x, at.y), 'a drag of files is accepted over a drawing');
    await dropAt(['/home/me/notes.txt', '/home/me/Shot.svg'], at.x + 150, at.y + 100);
    check(await until(async () => (await scene()).elements.some((e) => e.type === 'image')), 'a dropped picture is in the drawing');
    const s = await scene(), image = s.elements.find((e) => e.type === 'image');
    check(image && s.files[image.fileId]?.mimeType === 'image/svg+xml' && s.files[image.fileId].dataURL.startsWith('data:image/svg+xml;base64,'), `as a picture of its own kind (${JSON.stringify(image && { ...s.files[image.fileId], dataURL: s.files[image.fileId]?.dataURL.slice(0, 30) })})`);
    await run(() => { const leaf = document.querySelector('.drawing-view').closest('.workspace-leaf'); leaf.style.flex = 'none'; leaf.style.width = '460px'; });
    await sleep(300);
    const gap = await run(() => document.querySelector('.drawing-controls').getBoundingClientRect().left - document.querySelector('.drawing-toolbar').getBoundingClientRect().right);
    check(gap >= 0, `in half a window the toolbar is clear of the zoom buttons (${gap}px)`);
    await run(() => { document.querySelector('.drawing-view').closest('.workspace-leaf').style.cssText = ''; });
  });

  // ----- 6 -----
  await part('one list in a card', async () => {
    const path = 'TJ/Table card.canvas';
    await make({ 'TJ/Quillwort one.md': '', 'TJ/Quillwort two.md': '', 'TJ/Quillwort three.md': '' });
    await open(path, { nodes: [{ id: 't', type: 'text', x: 0, y: 0, width: 260, height: 160, text: '| a | b |\n| --- | --- |\n| x | y |\n' }], edges: [] }, 900);
    await double('.canvas-node-text');
    await sleep(400);
    await click('.canvas-node .cm-content td');
    await sleep(200);
    await press('End');
    await type('[[Quillw');
    await sleep(400);
    const lists = () => run(() => [...document.querySelectorAll('.cm-tooltip-autocomplete')].filter((t) => t.querySelector('li')).map((t) => {
      const r = t.getBoundingClientRect(), last = [...t.querySelectorAll('li')].slice(0, 3).at(-1).getBoundingClientRect();
      return { x: Math.round(r.x), y: Math.round(r.y), whole: t.contains(document.elementFromPoint(last.x + last.width / 2, last.y + last.height / 2)) };
    }));
    const shown = await lists();
    check(shown.length === 1, `[[ in a card's table cell shows one list (${JSON.stringify(shown)})`);
    check(shown.every((l) => l.whole), `and the card doesn't cut it off (${JSON.stringify(shown)})`);
    await press('ArrowDown');
    await press('Enter');
    await press('Escape');
    await press('Escape');
    check(await until(async () => /\| x\[\[(TJ\/)?Quillwort \w+\]\]/.test((await nodes(path))[0].text)), `a pick goes into the cell (${JSON.stringify((await nodes(path))[0].text)})`);
    // The card's own text still has its list.
    await double('.canvas-node-text');
    await sleep(400);
    await press('End', 2);
    await type('[[Quillw');
    await sleep(300);
    check((await lists()).length === 1, `outside a table the card has its list (${JSON.stringify(await lists())})`);
    await press('Escape');
    await press('Escape');
  });

  // ----- 7 -----
  await part('search that fails', async () => {
    await make({ 'TJ/Findable.md': 'The gravelwort here.\n' });
    await run(async () => {
      const { api } = await import('/src/api.ts');
      window.__searchNotes ??= api.searchNotes;
      window.__broken = true;
      api.searchNotes = (...args) => (window.__broken ? Promise.reject('no vault open') : window.__searchNotes(...args));
    });
    await run(() => { if (!document.querySelector('.is-left-sidebar-collapsed')) return; return import('/src/commands.ts').then((m) => m.commands.run('app:toggle-left-sidebar')); });
    await click('.mod-left-split .workspace-tab-header[aria-label="Files"]');
    // As a restart leaves it: a query not read yet, in a view not shown.
    await run(async () => {
      const { createSearchView } = await import('/src/shell/searchView.ts');
      window.__search = createSearchView(ws, () => ({}));
      document.body.append(window.__search.el);
      window.__search.el.style.cssText = 'position:fixed;left:0;top:0;width:320px;height:500px;z-index:50;background:#fff';
      window.__search.restore('gravelwort');
      window.__search.setActive(true);
    });
    await sleep(400);
    const shown = () => run(() => ({ text: window.__search.el.querySelector('.search-results').textContent, count: window.__search.el.querySelector('.search-results-count-label').textContent }));
    let s = await shown();
    check(/Could not read search results/.test(s.text), `a restored search that can't be read says so (${JSON.stringify(s)})`);
    await run(() => { window.__broken = false; window.__search.setActive(false); window.__search.setActive(true); });
    check(await until(async () => (await shown()).count === '1 result'), `and is read again when it is shown again (${JSON.stringify(await shown())})`);
    await run(() => { window.__broken = true; window.__search.search('gravelwort'); });
    await sleep(300);
    s = await shown();
    await run(() => { window.__broken = false; });
    const again = await run(() => { const r = window.__search.el.querySelector('.search-retry')?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; });
    check(!!again, `it offers to try again (${JSON.stringify(s)})`);
    if (again) await click(again);
    check(await until(async () => (await shown()).count === '1 result'), `which reads it (${JSON.stringify(await shown())})`);
    await run(() => { window.__search.setActive(false); window.__search.el.remove(); });
  });

  // ----- 4 -----
  await part('saved on leaving', async () => {
    await make({ 'TJ/Both.md': 'start\n' });
    await run(() => ws.open('TJ/Both.md'));
    await until(() => run(() => ws.active.path === 'TJ/Both.md'));
    await run(() => { ws.view.focus(); ws.view.dispatch({ selection: { anchor: 5 } }); });
    await type(' typed');
    check(await saved('TJ/Both.md') === 'start\n', 'typing isn\'t saved at once');
    await run(() => window.dispatchEvent(new Event('blur')));
    await sleep(100);
    check(await saved('TJ/Both.md') === 'start typed\n', `but it is as soon as the window loses the keyboard (${JSON.stringify(await saved('TJ/Both.md'))})`);
  });

  // ----- 5 -----
  await part('settings in two windows', async () => {
    await send('Runtime.evaluate', { expression: `window.__other = window.open('/?note=Ideas.md&window=t-settings', 'other', 'width=600,height=500')`, userGesture: true });
    check(await until(() => run(() => !!window.__other?.ws?.active.path), 200), 'a second window is up');
    const was = await run(() => settings.get('app.json').showLineNumber);
    await run((was) => window.__other.settings.set('app.json', 'showLineNumber', !was), was);
    check(await until(() => run((was) => settings.get('app.json').showLineNumber === !was, was), 20), 'a setting changed there applies here');
    check(await until(() => run((was) => !!document.querySelector('.cm-lineNumbers') === !was, was), 20), 'and shows in the note');
    await run((was) => settings.set('app.json', 'showLineNumber', was), was);
    check(await until(() => run((was) => window.__other.settings.get('app.json').showLineNumber === was, was), 20), 'and the other way');
    await run(() => window.__other.settings.editBookmarks([{ op: 'add', item: { type: 'file', ctime: 1, path: 'Ideas.md' } }]));
    check(await until(() => run(() => settings.bookmarks.filter((b) => b.path === 'Ideas.md').length === 1), 20), 'a bookmark made there is here');
    await run(() => window.__other.settings.setHotkeys('app:toggle-ribbon', [{ modifiers: ['Mod'], key: 'F9' }]));
    check(await until(() => run(() => settings.hotkeys['app:toggle-ribbon']?.[0].key === 'F9'), 20), 'and a hotkey');
    await run(() => window.__other.settings.setHotkeys('app:toggle-ribbon', null));
    check(await until(() => run(() => !settings.hotkeys['app:toggle-ribbon']), 20), 'and one put back');
    check(await run(() => settings.pendingText().every((p) => p.name !== 'hotkeys.json')), 'the window that made a change writes it, not this one');
    await run(() => { window.__other.close(); });
  });

  // ----- 3: as in the desktop app, on a bridge to the mock that notes what the windows are asked. -----
  await send('Page.enable');
  const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    let backend, id = 0;
    const callbacks = {}, heard = {}, label = new URLSearchParams(location.search).get('note') ? 'note-1' : 'main';
    window.__asked = [];
    window.__labels = JSON.parse(sessionStorage.getItem('test-labels') ?? JSON.stringify([label]));
    window.__tell = (event, payload) => Promise.all((heard[event] ?? []).map((handler) => callbacks[handler]({ event, id: 0, payload })));
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label }, currentWebview: { label, windowLabel: label } },
      transformCallback: (callback) => { callbacks[++id] = callback; return id; }, unregisterCallback() {}, convertFileSrc: (path) => path,
      invoke: async (cmd, args, options) => {
        if (cmd === 'plugin:event|listen') { (heard[args.event] ??= []).push(args.handler); return ++id; }
        if (cmd === 'plugin:window|get_all_windows') return window.__labels.slice();
        if (cmd.startsWith('plugin:')) { if (/\\|(close|destroy)$/.test(cmd)) window.__asked.push([cmd.split('|')[1], args?.label]); return null; }
        if (cmd === 'open_note_window') { window.__asked.push([cmd, args.note, args.id]); return null; }
        backend ??= import('/src/mock/backend.ts').then((m) => m.createMockBackend());
        if (cmd === 'write_file_bytes') args = { path: decodeURIComponent(options.headers['x-grove-path']), bytes: args };
        return (await backend).invoke(cmd, args);
      },
    };
  })()` });
  const go = async (query) => {
    await run(() => { window.__stale = true; });
    await send('Page.navigate', { url: `${await evaluate('location.origin')}/${query}` });
    check(await until(() => run(() => !window.__stale && !!window.ws?.active && !document.querySelector('.is-starting') && !!ws.vault.path).catch(() => false), 200), `the page is up (${query || 'main'})`);
    await sleep(900);
  };
  const asked = () => run(() => window.__asked);
  const dock = (side) => run((side) => { const r = document.querySelector(`.mod-${side}-split`).getBoundingClientRect(); return Math.round(r.width); }, side);
  await part('the sidebar of a note window', async () => {
    await go('?note=Ideas.md&window=t-1');
    await run(() => ws.view.focus());
    const before = await doc();
    check(await dock('left') === 0 && await dock('right') === 0, 'a note\'s own window opens without sidebars');
    await coded('F', 'KeyF', 10);
    await sleep(300);
    await type('the');
    check(await doc() === before, 'after Ctrl+Shift+F, typing leaves the note alone');
    const found = await run(() => ({ query: document.querySelector('.search-input')?.value, rows: document.querySelectorAll('.search-result').length }));
    check(await dock('left') > 150 && found.query === 'the' && found.rows > 0, `the search opens with the keyboard, and finds (${JSON.stringify(found)})`);
    const close = await run(() => { const r = document.querySelector('.popout-sidebar-close')?.getBoundingClientRect(); return r && r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; });
    check(!!close, 'the sidebar has a button to close it');
    if (close) await click(close);
    await sleep(300);
    check(await dock('left') === 0, 'which does');
    await run(() => ws.view.focus());
    await palette('Create new folder');
    await type('Harbour');
    await press('Enter');
    await sleep(300);
    check(await doc() === before && (await files()).includes('Harbour'), `a new folder is named in the list, not in the note (${(await files()).filter((f) => /Untitled|Harbour/.test(f))})`);
    await run(() => ws.view.focus());
    await palette('Show outline');
    check(await dock('right') > 150, 'the outline opens on the right');
    const toggle = await run(() => { const r = document.querySelector('.mod-root .sidebar-toggle-button.mod-right')?.getBoundingClientRect(); return r && r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; });
    check(!!toggle, 'with the button to close it');
    if (toggle) await click(toggle);
    await sleep(300);
    check(await dock('right') === 0, 'which does too');
    check(await run(() => !localStorage.getItem(`grove.layout:${ws.vault.path}`)?.includes('"rightOpen":true')), 'and the main window\'s layout is left alone');
  });
  const record = () => run(() => JSON.parse(localStorage.getItem('grove.noteWindow:t-1') ?? 'null'));
  await part('closing a note window', async () => {
    await go('?note=Ideas.md&window=t-1');
    await run(() => ws.open('Welcome.md', { where: 'tab' }));
    await sleep(900);
    const kept = await record();
    check(kept?.closed === false && JSON.stringify(kept.layout).includes('Welcome.md') && JSON.stringify(kept.layout).includes('Ideas.md'), 'a note\'s own window is remembered with its tabs');
    await go('?note=Ideas.md&window=t-1');
    check(await run(() => ws.tabs.map((t) => t.path).join()) === 'Ideas.md,Welcome.md', `and comes back with them (${await run(() => ws.tabs.map((t) => t.path).join())})`);
    await press('w', 2);
    await sleep(200);
    check(!(await asked()).length && await run(() => ws.tabs.length) === 1, 'closing one tab leaves the window');
    await press('w', 2);
    await sleep(300);
    check((await asked()).some(([what, label]) => what === 'close' && label === 'note-1'), `closing the last one closes it (${JSON.stringify(await asked())})`);
    await run(() => window.__tell('tauri://close-requested'));
    await sleep(700);
    check((await record())?.closed === true && (await asked()).some(([what]) => what === 'destroy'), `the window goes, and is not to come back (${JSON.stringify(await record())?.slice(0, 80)})`);
  });
  await part('the main window and its note windows', async () => {
    await run(() => {
      const vault = ws.vault.path, layout = null;
      for (const key of Object.keys(localStorage)) if (key.startsWith('grove.noteWindow:')) localStorage.removeItem(key);
      for (const [id, note, closed] of [['a', 'Ideas.md', false], ['b', 'Welcome.md', true], ['c', 'Gone.md', false]]) localStorage.setItem(`grove.noteWindow:${id}`, JSON.stringify({ vault, note, layout, closed }));
      sessionStorage.removeItem('grove.noteWindowsOpened');
      sessionStorage.setItem('test-labels', '["main","note-1"]');
    });
    await go('');
    const opened = (await asked()).filter(([what]) => what === 'open_note_window');
    check(JSON.stringify(opened) === '[["open_note_window","Ideas.md","a"]]', `a start opens the windows that were open: not one that was closed, nor one whose note is gone (${JSON.stringify(opened)})`);
    await go('');
    check(!(await asked()).some(([what]) => what === 'open_note_window'), 'a page that loads again doesn\'t open them twice');
    // Closing: the note's window first, and the main one only once it is gone.
    await run(() => { window.__tell('tauri://close-requested'); });
    await sleep(600);
    const first = await asked();
    check(first.some(([what, label]) => what === 'close' && label === 'note-1') && !first.some(([what]) => what === 'destroy'), `the main window asks the note's window to close, and waits (${JSON.stringify(first)})`);
    await run(() => {
      // The window goes as one the user closed.
      localStorage.setItem('grove.noteWindow:a', JSON.stringify({ ...JSON.parse(localStorage.getItem('grove.noteWindow:a')), closed: true }));
      window.__labels = ['main'];
    });
    await sleep(700);
    check((await asked()).some(([what, label]) => what === 'destroy' && label === 'main'), `then it goes too (${JSON.stringify(await asked())})`);
    check(await run(() => JSON.parse(localStorage.getItem('grove.noteWindow:a')).closed) === false, 'and the note\'s window is there again at the next start');
  });
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });

  if (failed.length) throw new Error(`${failed.length} checks failed`);
});
console.log('test-s1208-tj: all passed');
