// S1208 TJ: a real-app day on other programs' clipboards, a note's own windows, canvas and search
// (rebuild/S1208_TJ_FINDINGS.md). Real keys and clicks against the in-memory mock vault.
//
// 1. The menu's Paste and "Paste as plain text", and Ctrl+Shift+V, of what another program copied: WebKitGTK refuses the
//    page's own clipboard read, which the page here refuses in the same way. In notes, on boards and in drawings. Copied
//    files take a paste key, and a slow picture goes where it was pasted.
// 2. Files copied in a file manager, or dropped, on a board and on a drawing.
// 3. A note's own window has the sidebars, so Search and a new folder take the keyboard; closing its last tab closes it;
//    the main window's close takes it along, and the next start brings it back.
// 4. What was just typed is saved as the window loses the keyboard, and other windows have it before the save lands.
// 5. A setting changed in one window applies in the others.
// 6. `[[` in a table cell of a canvas card shows one list, whole.
// 7. A search that could not be read says so and is read again; "Copy search results" of thousands of files.
//
// Each part starts from its own files, so on old code one missing feature fails its own checks only.
import { withBrowser, sleep, frameFixture } from './browser.mjs';

const fixture = await frameFixture();
await withBrowser(async ({ send, evaluate, run, press, click, move, open, double }) => {
  await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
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
  /** Drag data in from another program, with the browser's own drag events. */
  const dragIn = async (items, p) => {
    const data = { items, files: [], dragOperationsMask: 1 };
    for (const type of ['dragEnter', 'dragOver', 'drop']) { await send('Input.dispatchDragEvent', { type, ...p, data }); await sleep(50); }
  };
  const notices = () => run(() => [...document.querySelectorAll('.notice')].map((n) => n.textContent).join('\n'));
  /** Ctrl+V with files copied in a file manager: the real key, and WebKitGTK's paste event for it (a uri-list, unread). */
  const pasteFilesWithKey = async () => {
    await run(() => {
      window.__pressed = (window.__pressed ?? 100) + 1;
      window.dispatchEvent(new CustomEvent('grove-paste', { detail: window.__pressed }));
    });
    await run(() => window.addEventListener('keydown', () => {
      // Not the browser's own paste, of its own clipboard.
      const own = (e) => { if (e.isTrusted) { e.preventDefault(); e.stopImmediatePropagation(); } };
      window.addEventListener('paste', own, true);
      setTimeout(() => window.removeEventListener('paste', own, true), 200);
      // A moment later, when a board has made its hidden field for it.
      setTimeout(() => {
        const data = new DataTransfer();
        data.setData('text/uri-list', '');
        document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
      }, 20);
    }, { once: true, capture: true }));
    await press('v', 2);
    await sleep(300);
  };
  /** Rest the pointer on a button: its name shows. */
  const hovers = async (sel, label) => {
    const at = await run((sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r && r.width ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; }, sel);
    if (!at) return null;
    await move({ x: at.x - 60, y: at.y + 200 });
    await move(at);
    const shown = label === undefined ? await run((sel) => document.querySelector(sel).matches(':hover'), sel)
      : await until(() => run((label) => document.querySelector('.tooltip')?.textContent === label, label), 40);
    return shown ? at : null;
  };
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
    // HTML with no plain text beside it (review r1, 10).
    await copied({ html });
    await fromMenu('Paste as plain text');
    check(await doc() === 'Rich bold text\none\ntwo', `HTML alone is pasted plain without Markdown (${JSON.stringify(await doc())})`);
    await empty();
    await run(() => settings.set('app.json', 'autoConvertHTML', false));
    await fromMenu('Paste');
    check(await doc() === 'Rich bold text\none\ntwo', `and so with "Auto-convert HTML" off (${JSON.stringify(await doc())})`);
    await run(() => settings.set('app.json', 'autoConvertHTML', true));
    await empty();
    // Copied files take a paste key: a click gives the page none (review r1, 1).
    await outside({ '/home/me/Plan.pdf': 'PDF' });
    await copied({ files: true });
    await fromMenu('Paste');
    check(await doc() === '' && /Copied files are pasted with Ctrl \+ V/.test(await notices()), `the menu can't paste copied files, and says what does (${JSON.stringify([await doc(), await notices()])})`);
    check(await run(async () => (await import('/src/mock/backend.ts')).mockPastesAt.length) === 0, 'nor does it ask for them');
    await run(() => document.querySelectorAll('.notice').forEach((n) => n.click()));
    await pasteFilesWithKey();
    check(await until(async () => (await doc()) === '![[Plan.pdf]]'), `Ctrl+V does (${JSON.stringify(await doc())})`);
    const named = await run(async () => (await import('/src/mock/backend.ts')).mockPastesAt.map((id) => id === window.__pressed));
    check(named.length === 1 && named[0], `naming the native paste action (${named})`);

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

  await part('image paste, slowly', async () => {
    await attach();
    const line = 'keep old, then other\n';
    await make({ 'TJ/Slow image.md': line, 'TJ/Next.md': line });
    const start = async () => {
      await run(async (line) => {
        await ws.open('TJ/Slow image.md');
        ws.view.dispatch({ changes: { from: 0, to: ws.view.state.doc.length, insert: line }, selection: { anchor: 5, head: 8 } });
        ws.view.focus();
      }, line);
      await sleep(100);
    };
    const pasteFromMenu = async () => {
      await rightClick(await run(() => { const r = ws.view.coordsAtPos(6); return { x: r.left + 2, y: (r.top + r.bottom) / 2 }; }));
      await run(() => ws.view.dispatch({ selection: { anchor: 5, head: 8 } }));
      await pick('Paste');
    };
    const selectOther = () => run(() => ws.view.dispatch({ selection: { anchor: 15, head: 20 } }));
    // The page's own read, slow twice: to say what there is, and to give the picture.
    const page = (list, bytes) => run((list, bytes, svg) => {
      const wait = (ms, value) => new Promise((resolve) => setTimeout(() => resolve(value), ms));
      navigator.clipboard.readText = () => Promise.resolve('');
      navigator.clipboard.read = () => wait(list, [{ types: ['image/svg+xml'], getType: () => wait(bytes, new Blob([svg], { type: 'image/svg+xml' })) }]);
    }, list, bytes, svg);
    await page(0, 500);
    await start();
    await pasteFromMenu();
    await sleep(100);
    await selectOther();
    check(await until(async () => /^keep !\[\[Pasted image \d+\.svg\]\], then other\n$/.test(await doc())), `a picture that is slow to read goes where it was pasted, not over what is selected since (${JSON.stringify(await doc())})`);
    await page(400, 0);
    await start();
    await pasteFromMenu();
    await selectOther();
    await sleep(800);
    check(await doc() === line, `nor when the clipboard is slow to say what it has (${JSON.stringify(await doc())})`);
    await start();
    await pasteFromMenu();
    await run(() => ws.open('TJ/Next.md'));
    await sleep(100);
    await run(() => ws.view.dispatch({ selection: { anchor: 5, head: 8 } }));
    await sleep(800);
    check(await run(() => ws.active.path) === 'TJ/Next.md' && await doc() === line, `nor over the same words of the next note (${JSON.stringify(await doc())})`);
    // The backend's read, for WebKitGTK.
    await copied({ text: '' });
    await run(async (svg) => (await import('/src/mock/backend.ts')).setMockClipboardImage(new TextEncoder().encode('image/png\n' + svg), 500), svg);
    await start();
    await pasteFromMenu();
    await sleep(150);
    await selectOther();
    check(await until(async () => /^keep !\[\[Pasted image \d+( \d+)?\.png\]\], then other\n$/.test(await doc())), `the same with the backend's (${JSON.stringify(await doc())})`);
    await run(async () => (await import('/src/mock/backend.ts')).setMockClipboardImage(null));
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
    await sleep(400);
    check((await nodes(path)).length === 1 && /Copied files are pasted with Ctrl \+ V/.test(await notices()), `the board's menu says so too (${JSON.stringify(await notices())})`);
    await click({ x: at.x + 300, y: at.y + 150 });
    await pasteFilesWithKey();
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
    // A link from a browser, by the page's own drag events (review r1, 7).
    const links = async () => (await nodes(path)).filter((n) => n.type === 'link').map((n) => n.url);
    await dragIn([{ mimeType: 'text/uri-list', data: `${fixture.url}a` }, { mimeType: 'text/plain', data: `${fixture.url}a` }], { x: at.x - 300, y: at.y + 200 });
    check(await until(async () => (await links()).join() === `${fixture.url}a`), `a web link dragged in is a web page card (${await links()})`);
    // The window's word of the same drop, where both come.
    await dropAt([`${fixture.url}a`], at.x - 300, at.y + 200);
    await sleep(400);
    check((await links()).length === 1, 'one card, also when the window tells of the drop as well');
    await press('z', 2);
    check(await until(async () => (await nodes(path)).length === 1), 'one undo takes it back');
    // As Chromium gives a link on Wayland: its address as text. Other text is a text card.
    await dragIn([{ mimeType: 'text/plain', data: `${fixture.url}w` }, { mimeType: 'text/html', data: `<a href="${fixture.url}w">w</a>` }], { x: at.x - 300, y: at.y + 200 });
    check(await until(async () => (await links()).join() === `${fixture.url}w`), `also when the browser gives it as text (${await links()})`);
    await dragIn([{ mimeType: 'text/plain', data: 'a line from a page' }], { x: at.x + 200, y: at.y + 200 });
    check(await until(async () => (await nodes(path)).some((n) => n.type === 'text' && n.text === 'a line from a page')), 'and text dragged in is a card');
    await press('z', 2);
    await press('z', 2);
    check(await until(async () => (await nodes(path)).length === 1), 'two undos take them back');
    await sleep(1000);
    await outside({ '/home/me/Both.svg': svg });
    await dropAt([`${fixture.url}b`, '/home/me/Both.svg'], at.x - 300, at.y);
    check(await until(async () => (await links()).join() === `${fixture.url}b` && (await nodes(path)).some((n) => n.file === 'TJ/files/Both.svg')), `a drag of a link and a file gives both (${JSON.stringify(await nodes(path))})`);
    for (const order of ['page', 'page-first', 'native-first', 'native']) {
      const path = `TJ/Mixed-${order}.md`, name = `Mixed-${order}.pdf`, url = fixture.url + order;
      await make({ [path]: 'x\n' });
      await run((path) => ws.open(path), path);
      await sleep(400);
      const { x, y } = await run(() => {
        const r = ws.view.coordsAtPos(1);
        return { x: Math.round(r.left + 20), y: Math.round((r.top + r.bottom) / 2) };
      });
      const before = (await files()).filter((p) => p.startsWith('TJ/files/')).length;
      await outside({ [`/home/me/${name}`]: 'PDF' });
      const native = () => dropAt([url, `/home/me/${name}`], x, y);
      if (order === 'native-first' || order === 'native') await native();
      if (order !== 'native') await run((name, url, x, y) => {
        const data = new DataTransfer();
        data.items.add(new File(['PDF'], name, { type: 'application/pdf' }));
        data.setData('text/uri-list', `file:///home/me/${name}\r\n${url}`);
        ws.view.contentDOM.dispatchEvent(new DragEvent('drop', {
          dataTransfer: data, clientX: x, clientY: y, bubbles: true, cancelable: true,
        }));
      }, name, url, x, y);
      if (order === 'page-first') await native();
      const expected = `x${url}![[${name}]]\n`;
      await until(async () => (await doc()) === expected);
      await sleep(400);
      const attachments = (await files()).filter((p) => p.startsWith('TJ/files/'));
      check((await doc()) === expected && attachments.length === before + 1 && attachments.includes(`TJ/files/${name}`),
        `mixed note drop ${order} writes one file, one embed and one URL (${JSON.stringify(await doc())})`);
    }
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
    await sleep(1000);
    await outside({ '/home/me/Mixed.svg': svg });
    await dropAt([`${fixture.url}d`, '/home/me/Mixed.svg'], at.x - 150, at.y + 100);
    check(await until(async () => (await scene()).elements.filter((e) => e.type === 'image').length === 2), 'a picture dragged with a link is taken, without the link');
    // Narrow panes (review r1, 8): every button can be reached, and the zoom works.
    for (const width of [460, 455, 400, 340, 300]) {
      await run((width) => { document.querySelector('.drawing-view').closest('.workspace-leaf').style.width = `${width}px`; }, width);
      await sleep(300);
      const covered = await run(() => [...document.querySelectorAll('.drawing-controls .clickable-icon, .drawing-toolbar .clickable-icon:not(.is-disabled)')].filter((b) => {
        const r = b.getBoundingClientRect(), pane = document.querySelector('.drawing-view').getBoundingClientRect();
        const hit = (x, y) => b.contains(document.elementFromPoint(x, y));
        return r.left < pane.left || r.right > pane.right || !hit(r.left + 3, r.top + 3) || !hit(r.right - 3, r.bottom - 3);
      }).map((b) => b.getAttribute('aria-label')));
      const zoom = () => run(() => new DOMMatrix(getComputedStyle(document.querySelector('.drawing-world')).transform).a);
      const was = await zoom();
      await click(await run(() => { const r = document.querySelector('.drawing-controls .clickable-icon').getBoundingClientRect(); return { x: r.x + 28, y: r.y + 28 }; }));
      await sleep(300);
      check(!covered.length && await zoom() > was, `in a pane ${width}px wide no button is covered, and "+" zooms (${covered.join(', ') || 'none'}; ${was} to ${await zoom()})`);
    }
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
  await part('copying the results of thousands of files', async () => {
    await run(async () => {
      const { api } = await import('/src/api.ts');
      for (let i = 0; i < 2500; i++) await api.createNote(`TJ/Many/Day ${i}.md`, `The gravelwort in bed ${i}.\n`);
      await ws.vault.refreshFiles();
    });
    await coded('F', 'KeyF', 10);
    await press('a', 2);
    await type('gravelwort');
    check(await until(() => run(() => document.querySelector('.search-results-count-label')?.textContent === '2,500 results'), 200), `the search finds them (${await run(() => document.querySelector('.search-results-count-label')?.textContent)})`);
    await click('.search-results-result-count');
    // A note saved meanwhile doesn't take the item away.
    await run(async () => { const { api } = await import('/src/api.ts'); await api.writeNote('TJ/Many/Day 1.md', 'The gravelwort in bed 1, moved.\n'); await ws.vault.onChanged('modify', ['TJ/Many/Day 1.md']); });
    check(await until(() => run(() => !!document.querySelector('.menu-item[aria-disabled="false"]')), 200), '"Copy search results" is ready');
    await pick('Copy search results');
    await sleep(300);
    const text = await run(() => { delete navigator.clipboard.readText; return navigator.clipboard.readText(); }); // (`copied` refuses it)
    check(text.split('\n\n').length === 2500 && text.includes('gravelwort in bed 2499'), `and copies every file (${text.split('\n\n').length})`);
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
  const second = async (query, name) => {
    await send('Runtime.evaluate', { expression: `window.__other = window.open('/?${query}', '${name}', 'width=600,height=500')`, userGesture: true });
    check(await until(() => run(() => !!window.__other?.ws?.active.path && !!window.__other.document.querySelector('.cm-content')), 200), 'a second window is up');
    await sleep(500);
  };
  await part('one note in two windows, the first save slow', async () => {
    await make({ 'TJ/Pair.md': 'top\nzero' });
    await run(() => ws.open('TJ/Pair.md'));
    await until(() => run(() => ws.active.path === 'TJ/Pair.md'));
    await second('note=TJ%2FPair.md&window=t-pair', 'pair');
    await run(() => { window.__mockWriteDelay = 1200; ws.view.focus(); ws.view.dispatch({ selection: { anchor: ws.view.state.doc.length } }); });
    await type(' one');
    await run(() => window.dispatchEvent(new Event('blur')));
    // Typed into the other window's editor as a browser types.
    const typeThere = (text) => run((text) => { const w = window.__other, v = w.ws.view; v.focus(); v.dispatch({ selection: { anchor: v.state.doc.length } }); w.document.execCommand('insertText', false, text); }, text);
    await sleep(60);
    await typeThere(' two');
    const texts = async () => [await doc(), await run(() => window.__other.ws.view.state.doc.toString()), await saved('TJ/Pair.md')];
    check((await texts())[1] === 'top\nzero one two' && (await texts())[2] === 'top\nzero', `typing goes on after the first window's words, before they are saved (${JSON.stringify(await texts())})`);
    const both = 'top\nzero one two';
    check(await until(async () => (await texts()).every((text) => text === both), 80), `both are in the note, in both windows (${JSON.stringify(await texts())})`);
    await sleep(1500);
    check((await texts()).every((text) => text === both) && !(await files()).some((path) => /conflicted copy/.test(path)), `and stay, with no conflicted copy (${JSON.stringify((await files()).filter((path) => /Pair/.test(path)))})`);
    await run(() => { window.__mockWriteDelay = 0; window.__other.close(); });
  });

  // ----- 5 -----
  await part('settings in two windows', async () => {
    await second('note=Ideas.md&window=t-settings', 'settings');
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
        if (JSON.parse(localStorage.getItem('test-refuse') ?? '[]').includes(cmd)) throw 'refused';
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
  await part('a restored search that fails', async () => {
    await go('');
    await coded('F', 'KeyF', 10);
    await press('a', 2);
    await type('the');
    const shown = () => run(() => ({ text: document.querySelector('.search-results')?.textContent.slice(0, 80), count: document.querySelector('.search-results-count-label')?.textContent }));
    check(await until(async () => /^[\d,]+ results$/.test((await shown()).count)), `a search has results (${JSON.stringify(await shown())})`);
    const { count } = await shown();
    await sleep(900);
    await run(() => localStorage.setItem('test-refuse', '["search_notes"]'));
    await go('');
    check(/Could not read search results/.test((await shown()).text), `after a restart it can't be read, and says so (${JSON.stringify(await shown())})`);
    check(!!await hovers('.search-retry'), 'with a button under the pointer');
    await click('.search-retry');
    await sleep(300);
    check(/Could not read search results/.test((await shown()).text), 'which says so again while it still fails');
    await run(() => localStorage.removeItem('test-refuse'));
    await click('.search-retry');
    check(await until(async () => (await shown()).count === count), `and reads the results once it can (${JSON.stringify(await shown())})`);
    // The other way: by showing the view again.
    await run(() => localStorage.setItem('test-refuse', '["search_notes"]'));
    await go('');
    await run(() => localStorage.removeItem('test-refuse'));
    await click('.mod-left-split .workspace-tab-header[aria-label="Files"]');
    await click('.mod-left-split .workspace-tab-header[aria-label="Search"]');
    check(await until(async () => (await shown()).count === count), `leaving the view and coming back reads it too (${JSON.stringify(await shown())})`);
  });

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
    const close = await hovers('.popout-sidebar-close', 'Close sidebar');
    check(!!close, 'the sidebar has a button to close it, named on hover');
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
    const toggle = await hovers('.mod-root .sidebar-toggle-button.mod-right', 'Toggle right sidebar');
    check(!!toggle, 'with the button to close it, named on hover');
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
  await part('a note window kept open with text that can\'t be saved', async () => {
    await go('?note=Ideas.md&window=t-1');
    await run(() => {
      window.__news = [];
      new BroadcastChannel('grove-note-windows').onmessage = ({ data }) => window.__news.push(data.state);
      localStorage.setItem('test-refuse', '["write_note"]');
      // Nor can it be kept for the next start.
      window.__setItem ??= Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) { if (!/^(grove\.noteWindow|test-)/.test(key)) throw new DOMException('full', 'QuotaExceededError'); return window.__setItem.call(this, key, value); };
      ws.view.focus();
    });
    await type('precious ');
    await run(() => { void window.__tell('tauri://close-requested'); });
    check(await until(() => run(() => /Close without saving\?/.test(document.querySelector('.modal')?.textContent ?? '')), 100), 'closing it asks first');
    check((await record())?.closed === false && await run(() => window.__news.join()) === 'closing', `and it isn't closed until that is answered (${await run(() => window.__news.join())})`);
    await click(await run(() => { const r = [...document.querySelectorAll('.modal button')].find((b) => b.textContent === 'Keep open').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }));
    await sleep(200);
    check(await run(() => window.__news.join()) === 'closing,stayed' && (await record())?.closed === false && !(await asked()).some(([what]) => what === 'destroy'), `"Keep open" is told to the main window (${await run(() => window.__news.join())})`);
    await run(() => ws.view.focus());
    await type('words ');
    check(/precious words /.test(await doc()), 'typing goes on');
    await run(() => { localStorage.removeItem('test-refuse'); Storage.prototype.setItem = window.__setItem; void window.__tell('tauri://close-requested'); });
    check(await until(async () => (await asked()).some(([what]) => what === 'destroy'), 100) && (await record())?.closed === true, 'and closed again later, it goes for good');
    check(/precious words /.test(await saved('Ideas.md')), 'with everything saved');
  });
  await part('the main window and its note windows', async () => {
    await run(() => {
      const vault = ws.vault.path, layout = null;
      for (const key of Object.keys(localStorage)) if (key.startsWith('grove.noteWindow:')) localStorage.removeItem(key);
      for (const [id, note, closed] of [['a', 'Ideas.md', false], ['b', 'Welcome.md', true], ['c', 'Gone.md', false]]) localStorage.setItem(`grove.noteWindow:${id}`, JSON.stringify({ vault, note, layout, closed }));
      // Its shown note is gone, another tab's isn't (review r1, 5).
      const tabs = ['Welcome.md', 'Gone.md'].map((path) => ({ path, mode: 'live', pinned: false, back: [], forward: [] }));
      localStorage.setItem('grove.noteWindow:d', JSON.stringify({ vault, note: 'Gone.md', layout: { v: 1, root: { type: 'group', tabs, active: 1 }, active: 0 }, closed: false }));
      sessionStorage.removeItem('grove.noteWindowsOpened');
      sessionStorage.setItem('test-labels', '["main","note-1"]');
    });
    await go('');
    const opened = (await asked()).filter(([what]) => what === 'open_note_window');
    check(JSON.stringify(opened) === '[["open_note_window","Ideas.md","a"],["open_note_window","Welcome.md","d"]]', `a start opens the windows that were open, one with the tab whose note is left: not one that was closed, nor one with no note left (${JSON.stringify(opened)})`);
    await go('');
    check(!(await asked()).some(([what]) => what === 'open_note_window'), 'a page that loads again doesn\'t open them twice');
    // The user keeps the note's window open: the quit is off, and nothing of it is left (review r1, 2).
    const says = (state) => run((state) => new BroadcastChannel('grove-note-windows').postMessage({ label: 'note-1', state }), state);
    await run(() => { window.__tell('tauri://close-requested'); });
    await sleep(300);
    await says('stayed');
    await sleep(300);
    await run(() => { window.__labels = ['main']; });
    await sleep(700);
    check(!(await asked()).some(([what]) => what === 'destroy'), `a quit called off in a note's window doesn't go on when that window is closed later (${JSON.stringify(await asked())})`);
    await run(() => { window.__labels = ['main', 'note-1']; window.__asked.length = 0; });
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
  await part('a window whose shown note is gone', async () => {
    await go('?note=Welcome.md&window=d');
    check(await run(() => ws.tabs.map((t) => t.path).join()) === 'Welcome.md', `opens with the tab that is left (${await run(() => ws.tabs.map((t) => t.path).join())})`);
  });
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });

  if (failed.length) throw new Error(`${failed.length} checks failed`);
}).finally(() => fixture.close());
console.log('test-s1208-tj: all passed');
