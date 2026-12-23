// S1208 TE: vaults, attachments, previews and the status bar on a real-app day (rebuild/S1208_TE_FINDINGS.md).
//
// 1. Files copied in a file manager and pasted, or dropped on a note, did nothing: WebKitGTK gives the page only a
//    `text/uri-list` type for them. A paste of one now asks the backend for the files, a drag of one is accepted, and
//    what the window says was dropped is embedded where the pointer is. (The paste event here is made as WebKitGTK
//    makes it; the real one, and the real drag, are in the findings: Chromium has no such clipboard.)
//    An image copied from a web page (an image with an HTML <img>) pasted nothing either.
// 2. A file over 20 MB was skipped without a word.
// 3. Text typed over the selection while a pasted file was still being read was replaced by its embed.
// 4. A vault on the list whose folder is gone could not be taken off it, and two vaults of one name looked the same.
// 5. The status bar ignored the selection.
// 6. The wheel over a page preview's title or padding did not scroll it.
// 7. Ctrl+N pressed while the app was starting lost every saved tab: the note made then had the vault's first file
//    listing dropped as older, and the layout found none of its notes. Commands wait until the app is up.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, key, press, click, move, check }) => {
  const until = async (test, tries = 60) => { for (let i = 0; i < tries; i++) { if (await test()) return true; await sleep(50); } return false; };
  const type = async (text) => {
    for (const c of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c, unmodifiedText: c });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: c });
      await sleep(15);
    }
  };
  const doc = () => run(() => ws.view.state.doc.toString());
  const head = () => run(() => ws.view.state.selection.main.head);
  const notices = () => run(() => [...document.querySelectorAll('.notice')].map((n) => n.textContent).join('\n'));
  const files = () => run(async () => (await (await import('/src/api.ts')).api.listFiles()).map((f) => f.path));
  const create = async (path, content) => {
    await run(async (path, content) => {
      const { api } = await import('/src/api.ts');
      await api.createNote(path, content); await ws.vault.refreshFiles(); await ws.open(path);
    }, path, content);
    check(await until(() => run((path) => ws.active.path === path, path)), `${path} is open`);
    await sleep(300);
  };
  const select = async (from, to = from) => {
    await run((from, to) => { ws.view.focus(); ws.view.dispatch({ selection: { anchor: from, head: to } }); }, from, to);
    await sleep(100);
  };
  const outside = (files, copied, delay = 0) => run(async (files, copied, delay) => (await import('/src/mock/backend.ts')).setMockOutside(files, copied ?? undefined, delay), files, copied ?? null, delay);
  /** WebKitGTK's paste of copied files: a uri-list the page can't read, no files, no text. */
  const pasteFiles = () => run(() => {
    const data = new DataTransfer();
    data.setData('text/uri-list', '');
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });

  await run(async () => { const { api } = await import('/src/api.ts'); await api.createFolder('TE'); settings.set('app.json', 'attachmentFolderPath', 'TE/files'); });

  // --- 1. Copied files, pasted.
  await create('TE/Paste.md', 'before \nafter\n');
  await select(7);
  await outside({ '/home/me/My shot.png': 'PNG', '/home/me/report.pdf': 'PDF' });
  await pasteFiles();
  const pasted = 'before ![[My shot.png]]\n![[report.pdf]]';
  check(await until(async () => (await doc()) === `${pasted}\nafter\n`), `two copied files are pasted as embeds, under their own names (${JSON.stringify(await doc())})`);
  check(await head() === pasted.length, 'the caret is after them');
  check((await files()).includes('TE/files/My shot.png') && (await files()).includes('TE/files/report.pdf'), 'and saved in the attachment folder');
  await press('z', 2);
  await sleep(200);
  check(await doc() === 'before \nafter\n', `one undo takes the paste back (${JSON.stringify(await doc())})`);

  // "Copy image" in a browser: the image, and HTML that is only its <img>.
  await select(7);
  const pasteImage = (html) => run((html) => {
    const data = new DataTransfer();
    data.items.add(new File(['PNG'], 'image.png', { type: 'image/png' }));
    data.setData('text/html', html);
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, html);
  await pasteImage('<meta charset="utf-8"><img src="https://example.org/pic.png" alt="A pic"/>');
  check(await until(async () => /^before !\[\[Pasted image \d{14}\.png\]\]\nafter\n$/.test(await doc())), `an image copied from a web page is pasted (${JSON.stringify(await doc())})`);
  await run(() => ws.view.focus());
  await press('z', 2);
  await sleep(200);

  // Dropped files.
  const accepted = () => run(() => {
    const data = new DataTransfer();
    data.setData('text/uri-list', '');
    const drag = new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true });
    ws.view.contentDOM.querySelector('.cm-line').dispatchEvent(drag);
    return drag.defaultPrevented;
  });
  check(await accepted(), 'a drag of files from a file manager is accepted over a note');
  await outside({ '/home/me/dropped.png': 'PNG' });
  const drop = (items) => run(async (items) => {
    const m = await import('/src/editor/outsideFiles.ts').catch(() => null);
    const handed = (await import('/src/mock/backend.ts')).mockHand(items);
    const r = ws.view.coordsAtPos(ws.view.state.doc.line(2).to);
    m?.dropOutside(handed, r.left + 40, (r.top + r.bottom) / 2);
    m?.dropReady(handed.grant);
  }, items);
  await drop(['/home/me/dropped.png']);
  check(await until(async () => (await doc()) === 'before \nafter![[dropped.png]]\n'), `a dropped file is embedded on the line under the pointer (${JSON.stringify(await doc())})`);
  await press('z', 2);
  await sleep(200);
  await drop(['https://example.org/a']);
  check(await until(async () => (await doc()) === 'before \nafterhttps://example.org/a\n'), `a link dragged from a browser goes in as text (${JSON.stringify(await doc())})`);

  // --- 2. What is not added is named, and the rest goes in.
  await create('TE/Large.md', '\n');
  await outside({ '/home/me/film.mp4': { error: 'it is larger than 20 MB' }, '/home/me/ok.png': 'PNG' });
  await pasteFiles();
  check(await until(async () => (await doc()) === '![[ok.png]]\n'), `the file that fits is pasted (${JSON.stringify(await doc())})`);
  check(/“film\.mp4” was not added: it is larger than 20 MB\./.test(await notices()), `the one that does not is named, with why (${JSON.stringify(await notices())})`);
  await run(() => { document.querySelectorAll('.notice').forEach((n) => n.click()); ws.view.focus(); });
  await run(async () => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array(20 * 1024 * 1024 + 1)], 'huge.zip', { type: 'application/zip' }));
    ws.view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  check(await until(async () => /“huge\.zip” was not added/.test(await notices())), `a pasted file over the limit is named too (${JSON.stringify(await notices())})`);
  await run(() => document.querySelectorAll('.notice').forEach((n) => n.click()));

  // --- 3. Typing goes on while the file is read.
  await create('TE/Typing.md', 'keep old end\n');
  await select(5, 8);
  await outside({ '/home/me/slow.png': 'PNG' }, null, 400);
  await pasteFiles();
  await type('NEW');
  check(await until(async () => (await doc()).includes('slow.png')), 'the slow file lands');
  check(await doc() === 'keep ![[slow.png]]NEW end\n', `what was typed over the selection meanwhile is kept (${JSON.stringify(await doc())})`);
  await type('!');
  check(await doc() === 'keep ![[slow.png]]NEW! end\n', `and typing goes on where it was (${JSON.stringify(await doc())})`);
  // The selection is left by its start, and something typed there: only the selection is replaced (review r1).
  await create('TE/Start.md', 'keep old end\n');
  await select(5, 8);
  await pasteFiles();
  await press('ArrowLeft');
  await type('NEW');
  check(await until(async () => (await doc()).includes('slow')), 'the slow file lands again');
  check(await doc() === 'keep NEW![[slow 1.png]] end\n', `text typed at the start of the selection is kept (${JSON.stringify(await doc())})`);
  // A drop while a paste is still being read: both get all their files.
  await create('TE/Overlap.md', 'top\nend\n');
  await select(3);
  await outside({ '/home/me/A.png': 'A', '/home/me/B.png': 'B', '/home/me/C.png': 'C' }, ['/home/me/A.png', '/home/me/B.png'], 300);
  await pasteFiles();
  await sleep(450); // the list is in, A is being read
  await drop(['/home/me/C.png']);
  check(await until(async () => /A\.png.*B\.png.*C\.png/s.test(await doc())), `a drop does not stop a paste still being read (${JSON.stringify([await doc(), await notices()])})`);
  // More than fits in one batch, each file within the limit: all go in, in order, as one paste (review r2).
  await create('TE/Big.md', 'x\n');
  await select(1);
  await run(async () => (await import('/src/mock/backend.ts')).setMockOutside(Object.fromEntries([1, 2, 3, 4, 5].map((n) => [`/home/me/big ${n}.jpg`, String(n).repeat(18 * 1024 * 1024)]))));
  await pasteFiles();
  const big = [1, 2, 3, 4, 5].map((n) => `![[big ${n}.jpg]]`).join('\n');
  check(await until(async () => (await doc()) === `x${big}\n`, 200), `90 MB of files are pasted in order (${JSON.stringify([await doc(), await notices()])})`);
  await press('z', 2);
  await sleep(200);
  check(await doc() === 'x\n', `and one undo takes them back (${JSON.stringify(await doc())})`);
  // A name a link cannot hold is saved as one it can, and the embed shows the file.
  await create('TE/Names.md', '\n');
  await outside({ '/home/me/Plan #2.png': 'PNG', '/home/me/a|b.png': 'PNG', '/home/me/c]d.png': 'PNG' });
  await pasteFiles();
  check(await until(async () => (await doc()) === '![[Plan 2.png]]\n![[a b.png]]\n![[c d.png]]\n'), `files are embedded under names a link can hold (${JSON.stringify(await doc())})`);
  const found = await run(() => ['Plan 2.png', 'a b.png', 'c d.png'].map((name) => ws.resolve(name)));
  check(found.every((path, i) => path === `TE/files/${['Plan 2.png', 'a b.png', 'c d.png'][i]}`), `and those embeds find the saved files (${JSON.stringify(found)})`);

  // The user goes to another note before it lands: the file is saved, and that is said.
  await run(() => ws.open('TE/Typing.md'));
  await sleep(300);
  await outside({ '/home/me/late.png': 'PNG' }, null, 400);
  await run(() => ws.view.focus());
  await pasteFiles();
  await run(() => ws.open('TE/Paste.md'));
  check(await until(async () => /Saved “late\.png”, but “Typing” was left/.test(await notices())), `a link that has no place any more is not lost silently (${JSON.stringify(await notices())})`);
  check(!(await doc()).includes('late.png'), 'and does not land in the other note');
  await run(() => document.querySelectorAll('.notice').forEach((n) => n.click()));

  // --- 5. The selection's counts.
  const counts = () => run(() => document.querySelector('.plugin-word-count').textContent);
  await create('TE/Counts.md', 'one two three four');
  check(await counts() === '4 words18 characters', `the note's counts (${await counts()})`);
  await select(18);
  for (let i = 0; i < 10; i++) await press('ArrowLeft', 8);
  check(await until(async () => (await counts()) === '2 words10 characters'), `the selection's, with one (${await counts()})`);
  await press('ArrowRight');
  check(await until(async () => (await counts()) === '4 words18 characters'), `and the note's again without (${await counts()})`);

  // --- 6. The wheel over a preview's title.
  await create('TE/Long.md', Array.from({ length: 60 }, (_, i) => `Line ${i}`).join('\n\n'));
  await create('TE/Link.md', 'See [[Long]] here.\n\nEnd');
  await select(22);
  const link = await run(() => { const r = ws.view.contentDOM.querySelector('[data-href]').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await key('Control', 2);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...link, modifiers: 2 });
  check(await until(() => run(() => (document.querySelector('.hover-popover .markdown-embed-content')?.scrollHeight ?? 0) > 1000)), 'the preview opens');
  await key('Control', 0, 'keyUp');
  const title = await run(() => { const r = document.querySelector('.hover-popover .markdown-embed-title').getBoundingClientRect(); return { x: r.x + 20, y: r.y + r.height / 2 }; });
  await move(title);
  const top = () => run(() => document.querySelector('.hover-popover .markdown-embed-content')?.scrollTop ?? null);
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...title, deltaX: 0, deltaY: 200 });
  check(await until(async () => (await top()) >= 150), `a wheel over its title scrolls the preview (${await top()})`);
  await press('Escape');

  // --- 7. Ctrl+N pressed while the app starts.
  const tabs = () => run(() => ws.tabs.map((t) => t.path));
  const names = await run(() => ws.vault.notes.map((n) => n.path).filter((p) => !p.startsWith('TE/')).slice(0, 3));
  for (const name of names) await run((name) => ws.open(name, { where: 'tab' }), name);
  await sleep(900); // the layout is saved a moment after it changes
  // The first listing takes 600 ms, as a big vault's may, and a new note is asked for in the middle of it.
  const startSlowly = async (ask) => {
    await run(() => { sessionStorage.setItem('grove-mock-list-wait', '600'); window.__stale = true; });
    await send('Page.reload');
    check(await until(() => run(() => !window.__stale && !!window.ws && !!document.querySelector('.workspace-ribbon')).catch(() => false), 200), 'the page is starting');
    await ask();
    await sleep(2500);
    await run(() => sessionStorage.removeItem('grove-mock-list-wait'));
    const left = await tabs();
    check(names.every((name) => left.includes(name)), `the saved tabs come back (${JSON.stringify(left)})`);
    return left;
  };
  let left = await startSlowly(async () => {
    await sleep(150);
    check(await run(() => ws.vault.files.length) === 0, 'and has no file list yet');
    await press('n', 2);
  });
  check(left.filter((path) => path && /Untitled/.test(path)).length === 1, 'and the note asked for is made, in a tab of its own');
  // The same from the blank explorer's menu, which means the vault's folder whatever new notes' folder is (review r1).
  await run(() => { settings.set('app.json', 'newFileLocation', 'folder'); settings.set('app.json', 'newFileFolderPath', 'TE'); });
  await sleep(900);
  left = await startSlowly(async () => {
    const blank = await run(() => { const r = document.querySelector('.nav-files-container').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.bottom - 30 }; });
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...blank, button: 'right', clickCount: 1 });
    const item = await run(() => { const r = [...document.querySelectorAll('.menu-item')].find((el) => el.textContent === 'New note')?.getBoundingClientRect(); return r ? { x: r.x + 20, y: r.y + r.height / 2 } : null; });
    check(item, 'the explorer has its menu');
    check(await run(() => ws.vault.files.length) === 0, 'before the file list is in');
    if (item) await click(item);
  });
  check(left.filter((path) => path && /^Untitled( \d+)?\.md$/.test(path)).length === 1 && !left.some((path) => path && path.startsWith('TE/Untitled')), `the menu's note is made in the vault's folder (${JSON.stringify(left)})`);

  // --- 4. The vault list.
  const items = () => run(() => [...document.querySelectorAll('.menu-item')].map((el) => el.textContent));
  const pick = async (text) => {
    const at = await run((text) => { const el = [...document.querySelectorAll('.menu-item')].find((el) => el.textContent.startsWith(text)); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + 20, y: r.y + r.height / 2 }; }, text);
    check(at, `the menu has ${text}`);
    if (at) await click(at);
    await sleep(150);
  };
  await run(async () => {
    const { rememberVault } = await import('/src/shell/recentVaults.ts');
    for (const path of ['/srv/old/Work', '/home/me/Notes', '/media/usb/Notes', '/media/usb/Gone']) rememberVault({ path, name: path.split('/').pop() });
    (await import('/src/mock/backend.ts')).mockRemoveFolder('/media/usb/Gone');
  });
  await click('.vault-switcher');
  let list = await items();
  check(list.includes('Notes/home/me') && list.includes('Notes/media/usb') && list.includes('Work'), `vaults of one name show where they are, others just their name (${JSON.stringify(list)})`);
  await pick('Gone');
  check(await until(async () => /not a folder: \/media\/usb\/Gone/.test(await notices())), `a vault that is gone says so (${JSON.stringify(await notices())})`);
  const button = await run(() => { const r = document.querySelector('.notice-action')?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; });
  check(button, 'and offers to take it off the list');
  if (button) await click(button);
  await click('.vault-switcher');
  list = await items();
  check(!list.includes('Gone') && list.includes('Work'), `it is off the list (${JSON.stringify(list)})`);
  await pick('Manage vaults');
  const more = await run(() => { const r = [...document.querySelectorAll('.menu-item')].find((el) => el.textContent === 'Remove from list')?.getBoundingClientRect(); return r ? { x: r.x + 20, y: r.y + r.height / 2 } : null; });
  check(more, 'Manage vaults can take any vault off the list');
  if (more) await click(more);
  await pick('Work');
  await click('.vault-switcher');
  list = await items();
  check(!list.includes('Work') && list.includes('Notes/home/me'), `only that one goes (${JSON.stringify(list)})`);
  await press('Escape');

  // --- 8. A start in the desktop app whose last vault is gone, with another known (review r1). The page runs as in
  // Tauri, on a bridge to the mock that has no last vault, and refuses the folder that is gone.
  await run(() => localStorage.setItem('grove.recent-vaults', JSON.stringify([{ path: '/media/usb/Gone', name: 'Gone' }, { path: '/home/me/Notes', name: 'Notes' }])));
  await send('Page.enable');
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(() => {
    let backend, id = 0;
    const callbacks = {}, heard = {};
    window.__opened = [];
    /** What the backend tells the window. */
    window.__tell = (event, payload) => heard[event].forEach((handler) => callbacks[handler]({ event, id: 0, payload }));
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main', windowLabel: 'main' } },
      transformCallback: (callback) => { callbacks[++id] = callback; return id; }, unregisterCallback() {}, convertFileSrc: (path) => path,
      invoke: async (cmd, args, options) => {
        if (cmd === 'plugin:event|listen') (heard[args.event] ??= []).push(args.handler);
        if (cmd.startsWith('plugin:')) return cmd === 'plugin:event|listen' ? ++id : null;
        if (cmd === 'last_vault') return null;
        if (cmd === 'open_vault') { window.__opened.push(args.path); if (args.path === '/media/usb/Gone') throw 'not a folder: /media/usb/Gone'; }
        backend ??= import('/src/mock/backend.ts').then((m) => m.createMockBackend());
        // The app sends a file's bytes as they are, with its path beside them.
        if (cmd === 'write_file_bytes') args = { path: decodeURIComponent(options.headers['x-grove-path']), bytes: args };
        return (await backend).invoke(cmd, args);
      },
    };
  })()` });
  const prompt = () => run(() => ({
    value: document.querySelector('.prompt-input')?.value ?? null,
    rows: [...document.querySelectorAll('.prompt .suggestion-item')].map((el) => el.textContent),
    footer: document.querySelector('.workspace-drawer-vault-name')?.textContent, opened: window.__opened,
  }));
  const startWithoutVault = async () => {
    await run(() => { window.__stale = true; });
    await send('Page.reload');
    await until(() => run(() => !window.__stale && !!document.querySelector('.prompt-input')).catch(() => false), 200);
    const s = await prompt();
    check(s.value === '/media/usb/Gone' && s.rows.length === 2 && /not a folder/.test(s.rows[0]) && s.rows[1] === '/home/me/Notes', `the prompt has the missing vault, why, and the other one (${JSON.stringify(s)})`);
  };
  for (const how of ['button', 'keyboard']) {
    await startWithoutVault();
    if (how === 'button') await click('.prompt .search-input-clear-button');
    else { await press('a', 2); await press('Backspace'); }
    let s = await prompt();
    check(s.value === '' && !s.rows.some((row) => row.includes('/')), `cleared by ${how}, it offers no vault (${JSON.stringify(s)})`);
    await press('Enter');
    check(await until(async () => (await prompt()).footer === 'Open a vault'), `Enter starts without one, and the footer offers to open one (${JSON.stringify(await prompt())})`);
    s = await prompt();
    check(s.value === null && s.opened.length === 1 && await run(() => ws.vault.path) === '', `no vault was opened (${JSON.stringify(s.opened)})`);
    await press('n', 2);
    check(await until(async () => /No vault is open, so there is nowhere to put a new file\./.test(await notices())), `a new note says why there is none (${JSON.stringify(await notices())})`);
    await run(() => document.querySelectorAll('.notice').forEach((n) => n.click()));
    await until(async () => !(await notices()));
    await click('[aria-label="New folder"]');
    check(await until(async () => /No vault is open/.test(await notices())), `and so does a new folder (${JSON.stringify(await notices())})`);
  }
  await startWithoutVault();
  await press('ArrowDown');
  await press('Enter');
  check(await until(async () => (await prompt()).opened.at(-1) === '/home/me/Notes'), 'the other vault opens from the prompt');
  check(await until(async () => { const { footer } = await prompt(); return footer && footer !== 'Open a vault'; }), 'and the footer names a vault');

  // --- 9. Drops whose files take a while to be looked at: the backend names a drop at once, and says later that its
  // files may be read (review r3). Each goes where it was dropped, or nowhere.
  await run(async () => { const { api } = await import('/src/api.ts'); await api.createFolder('TE'); settings.set('app.json', 'attachmentFolderPath', 'TE/files'); });
  /** Drag files over the end of a line and drop them there; the grant's number. */
  const dropAt = (line, path) => run(async (line, path) => {
    const { mockHand } = await import('/src/mock/backend.ts');
    const r = ws.view.coordsAtPos(ws.view.state.doc.line(line).to), x = r.left + 40, y = (r.top + r.bottom) / 2;
    const data = new DataTransfer();
    data.setData('text/uri-list', '');
    document.elementFromPoint(x, y).dispatchEvent(new DragEvent('dragover', { dataTransfer: data, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    const handed = mockHand([path]);
    window.__tell('outside-drop', [handed, 0, 0]);
    return handed.grant;
  }, line, path);
  const ready = (grant) => run((grant) => window.__tell('outside-drop-ready', grant), grant);
  const open = async (path) => {
    await run((path) => ws.open(path), path);
    check(await until(() => run((path) => ws.active.path === path, path)), `${path} is open`);
    await sleep(200);
  };
  const text = (path) => run(async (path) => (await import('/src/api.ts')).api.readNote(path), path);
  await outside({ '/home/me/one.png': '1', '/home/me/two.png': '2', '/home/me/three.png': '3', '/home/me/four.png': '4', '/home/me/five.png': '5' });
  // Another note is in the pane by the time the files may be read.
  await create('TE/DropB.md', 'b one\nb two\n');
  await create('TE/DropA.md', 'a one\na two\n');
  let grant = await dropAt(1, '/home/me/one.png');
  await sleep(100);
  check(await doc() === 'a one\na two\n' && !(await files()).includes('TE/files/one.png'), 'nothing is read before the backend says so');
  await open('TE/DropB.md');
  await ready(grant);
  check(await until(async () => /Saved “one\.png”, but “DropA” was left/.test(await notices())), `a drop on a note that was left says where its file is (${JSON.stringify(await notices())})`);
  check(await doc() === 'b one\nb two\n' && await text('TE/DropB.md') === 'b one\nb two\n', `and the note opened meanwhile gets nothing (${JSON.stringify(await doc())})`);
  check(await text('TE/DropA.md') === 'a one\na two\n' && (await files()).includes('TE/files/one.png'), 'the file is in the vault');
  await run(() => document.querySelectorAll('.notice').forEach((n) => n.click()));
  // Back on the note it was dropped on, it goes in there.
  await open('TE/DropA.md');
  grant = await dropAt(2, '/home/me/two.png');
  await open('TE/DropB.md');
  await open('TE/DropA.md');
  await ready(grant);
  check(await until(async () => (await doc()) === 'a one\na two![[two.png]]\n'), `back on its note, the drop goes in where it was made (${JSON.stringify([await doc(), await notices()])})`);
  // Two drops, the second ready first, with a line typed above both meanwhile.
  await create('TE/DropTwo.md', 'first\nmiddle\nlast\n');
  const slow = await dropAt(1, '/home/me/three.png'), quick = await dropAt(3, '/home/me/four.png');
  check(slow !== quick, 'each drop has its own number');
  await select(0);
  await type('X');
  await ready(quick);
  check(await until(async () => (await doc()) === 'Xfirst\nmiddle\nlast![[four.png]]\n'), `the second drop goes in where it was made (${JSON.stringify(await doc())})`);
  await ready(slow);
  check(await until(async () => (await doc()) === 'Xfirst![[three.png]]\nmiddle\nlast![[four.png]]\n'), `and so does the first, after it (${JSON.stringify(await doc())})`);
  // The same with each on a note of its own.
  await create('TE/DropC.md', 'c\n');
  const onC = await dropAt(1, '/home/me/five.png');
  await open('TE/DropB.md');
  const onB = await dropAt(2, '/home/me/two.png');
  await ready(onB);
  check(await until(async () => (await doc()) === 'b one\nb two![[two 1.png]]\n'), `a drop on the second note goes in there (${JSON.stringify(await doc())})`);
  await open('TE/DropC.md');
  await ready(onC);
  check(await until(async () => (await doc()) === 'c![[five.png]]\n'), `and the first note gets its own (${JSON.stringify(await doc())})`);
});
