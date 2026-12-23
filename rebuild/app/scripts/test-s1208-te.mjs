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
    const r = ws.view.coordsAtPos(ws.view.state.doc.line(2).to);
    m?.dropOutside(items, r.left + 40, (r.top + r.bottom) / 2);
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
  // The user goes to another note before it lands: the file is saved, and that is said.
  await outside({ '/home/me/late.png': 'PNG' }, null, 400);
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
  // The first listing takes 600 ms, as a big vault's may, and Ctrl+N comes in the middle of it.
  await run(() => { sessionStorage.setItem('grove-mock-list-wait', '600'); window.__stale = true; });
  await send('Page.reload');
  check(await until(() => run(() => !window.__stale && !!window.ws && !!document.querySelector('.workspace-ribbon')).catch(() => false), 200), 'the page is starting');
  await sleep(150);
  check(await run(() => ws.vault.files.length) === 0, 'and has no file list yet');
  await press('n', 2);
  await sleep(2500);
  await run(() => sessionStorage.removeItem('grove-mock-list-wait'));
  const left = await tabs();
  check(names.every((name) => left.includes(name)), `the saved tabs come back (${JSON.stringify(left)})`);
  check(left.filter((path) => path && /Untitled/.test(path)).length === 1, 'and the note asked for is made, in a tab of its own');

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
});
