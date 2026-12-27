// S1208 TK: where the merged rounds meet. Real clicks and keys in headless Chromium.
//
// 1. F2 with a folder selected renames that folder. F2 in the open note still renames its title.
//    F2 on a folder also renames it when the active tab is empty (TK r2).
// 2. The properties menu's Paste reads another program's YAML. WebKitGTK refuses the page clipboard.
//    A clipboard that answers after the note changed, or after Reading view, writes nothing (TK r2).
// 3. Enter in Reading view does not split a list or a quote. The caret is in each of those lines.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, click, check }) => {
  const until = async (test, tries = 40) => { for (let i = 0; i < tries; i++) { if (await test()) return true; await sleep(50); } return false; };
  const doc = () => run(() => ws.view.state.doc.toString());
  const make = (files) => run(async (files) => {
    const { api } = await import('/src/api.ts');
    for (const [path, text] of Object.entries(files)) {
      if (text === null) await api.createFolder(path);
      else await api.createNote(path, text);
    }
    await ws.vault.refreshFiles();
  }, files);
  const refuseClipboard = () => run(() => {
    const refuse = () => Promise.reject(new DOMException('The request is not allowed by the user agent or the platform in the current context.', 'NotAllowedError'));
    navigator.clipboard.readText = refuse;
    navigator.clipboard.read = refuse;
  });
  const copied = async (clip) => {
    await refuseClipboard();
    await run(async (clip) => (await import('/src/mock/backend.ts')).setMockSystemClipboard(clip), clip);
  };
  /** The system clipboard answers only when the test releases it, so a note can change in between. */
  const held = async (clip) => {
    await refuseClipboard();
    await run(async (clip) => (await import('/src/mock/backend.ts')).holdMockSystemClipboard(clip), clip);
  };
  const waiting = () => run(async () => (await import('/src/mock/backend.ts')).mockSystemClipboardWaiting() > 0);
  const release = () => run(async () => (await import('/src/mock/backend.ts')).releaseMockSystemClipboard());
  const noteOf = (path) => run((path) => ws.editors.doc(path)?.toString() ?? null, path);
  const paths = () => run(async () => (await (await import('/src/api.ts')).api.listFiles()).map((f) => f.path));
  const pasteProperties = async () => {
    const icon = await run(() => {
      const el = document.querySelector('.properties-rows .property-icon');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    check(!!icon, 'the property icon is there');
    if (!icon) return;
    await click(icon);
    await sleep(150);
    await pick('Paste');
  };
  const pick = async (title) => {
    const at = await run((title) => {
      const item = [...document.querySelectorAll('.menu .menu-item')].find((el) => (el.querySelector('.menu-item-title') ?? el).textContent.trim() === title);
      if (!item) return null;
      const r = item.getBoundingClientRect();
      return { x: r.x + Math.min(24, r.width / 2), y: r.y + r.height / 2 };
    }, title);
    check(!!at, `menu has ${title}`);
    if (at) await click(at);
  };
  const row = (path) => run((path) => {
    const el = document.querySelector(`.nav-files-container [data-path="${path}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + 40, y: r.y + r.height / 2 };
  }, path);

  await make({
    TK: null,
    Box: null,
    'TK/Note.md': '---\ntitle: One\n---\n- item\n\n> a quote\n\nBody\n',
    'TK/A.md': '---\ntitle: A\n---\nKeep A\n',
    'TK/B.md': '---\ntitle: B\n---\nKeep B\n',
  });
  await run(() => ws.open('TK/Note.md'));
  check(await until(() => run(() => ws.active.path === 'TK/Note.md')), 'the note is open');
  await sleep(200);

  const folder = await row('TK');
  check(!!folder, 'the folder is in the file list');
  if (folder) await click(folder);
  await sleep(100);
  await press('F2');
  const renaming = await until(() => run(() => {
    const el = document.activeElement;
    return !!el?.isContentEditable && el.closest('[data-path]')?.dataset.path === 'TK';
  }));
  check(renaming, 'F2 on the folder renames the folder');
  check(await run(() => !document.activeElement?.classList.contains('inline-title')), 'and not the open note\'s title');
  await press('Escape');
  await sleep(100);

  const file = await row('TK/Note.md');
  check(!!file, 'the note is in the file list');
  if (file) await click(file);
  await sleep(200);
  await run(() => ws.view.focus());
  await press('F2');
  check(await until(() => run(() => document.activeElement?.classList.contains('inline-title'))), 'F2 in the note renames its title');
  await press('Escape');

  await run(() => ws.newTab());
  check(await until(() => run(() => !ws.active.path)), 'an empty tab is active');
  const box = await run(() => {
    const el = document.querySelector('.nav-files-container [data-path="Box"]');
    if (!el) return null;
    el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect();
    return { x: r.x + 40, y: r.y + r.height / 2 };
  });
  check(!!box, 'Box is in the file list');
  if (box) await click(box);
  await sleep(100);
  await press('F2');
  check(await until(() => run(() => {
    const el = document.activeElement;
    return !!el?.isContentEditable && el.closest('[data-path]')?.dataset.path === 'Box';
  })), 'F2 on a folder renames it when no file is open');
  await run(() => {
    const el = document.activeElement;
    if (el?.isContentEditable) getSelection()?.selectAllChildren(el);
  });
  await send('Input.insertText', { text: 'Crate' });
  await press('Enter');
  check(await until(async () => {
    const listed = await paths();
    return listed.includes('Crate') && !listed.includes('Box');
  }), `the folder is renamed on disk (${(await paths()).filter((p) => p === 'Box' || p === 'Crate' || p.startsWith('Box/') || p.startsWith('Crate/')).join(', ') || 'neither'})`);

  await run(() => ws.open('TK/Note.md'));
  check(await until(() => run(() => ws.active.path === 'TK/Note.md')), 'the note is open again');
  await sleep(200);
  await copied({ text: 'tags:\n  - a\nstatus: open\n' });
  await pasteProperties();
  await sleep(200);
  const pasted = await doc();
  check(pasted.includes('tags:') && pasted.includes('status: open') && pasted.includes('Body'), `Paste adds the other program's properties (${JSON.stringify(pasted)})`);

  await run(() => ws.open('TK/A.md'));
  check(await until(() => run(() => ws.active.path === 'TK/A.md' && !!document.querySelector('.properties-rows .property-icon'))), 'A is open');
  await sleep(150);
  await held({ text: 'leaked: yes\n' });
  await pasteProperties();
  check(await until(waiting), 'the system clipboard read is waiting');
  await run(() => ws.open('TK/B.md'));
  check(await until(() => run(() => ws.active.path === 'TK/B.md')), 'B is open before the clipboard answers');
  const bBefore = await doc();
  const aBefore = await noteOf('TK/A.md');
  await release();
  await sleep(250);
  check((await doc()) === bBefore && (await noteOf('TK/A.md')) === aBefore, `a late Paste does not change the note now open (${JSON.stringify([await noteOf('TK/A.md'), await doc()])})`);

  await run(() => ws.open('TK/A.md'));
  check(await until(() => run(() => ws.active.path === 'TK/A.md' && ws.active.mode !== 'reading')), 'A is open to edit');
  await sleep(150);
  await held({ text: 'leaked: too\n' });
  await pasteProperties();
  check(await until(waiting), 'the system clipboard read is waiting again');
  const readBefore = await doc();
  await run(() => ws.setMode('reading'));
  check(await until(() => run(() => ws.active.mode === 'reading')), 'Reading view is on before the clipboard answers');
  await release();
  await sleep(250);
  check((await doc()) === readBefore && !(await doc()).includes('leaked:'), `a late Paste does not write a Reading view (${JSON.stringify(await doc())})`);
  await run(() => { ws.setMode('live'); ws.open('TK/Note.md'); });
  check(await until(() => run(() => ws.active.path === 'TK/Note.md' && ws.active.mode === 'live')), 'the note is back in Live Preview');
  await sleep(150);

  await press('e', 2);
  check(await until(() => run(() => ws.active.mode === 'reading')), 'Reading view is on');
  const enterAt = async (snippet) => {
    const point = await run((snippet) => {
      const at = ws.view.state.doc.toString().indexOf(snippet);
      if (at < 0) return null;
      const r = ws.view.coordsAtPos(at + 2);
      return r && { x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2 };
    }, snippet);
    check(!!point, `${snippet} is on screen`);
    if (point) await click(point);
    const placed = await run((snippet) => {
      const at = ws.view.state.doc.toString().indexOf(snippet);
      if (at < 0) return false;
      ws.view.focus();
      ws.view.dispatch({ selection: { anchor: at + snippet.length } });
      return ws.view.state.doc.lineAt(ws.view.state.selection.main.head).text.includes(snippet);
    }, snippet);
    check(placed, `the caret is inside ${snippet}`);
    const before = await doc();
    await press('Enter');
    await sleep(150);
    check((await doc()) === before, `Enter in Reading view leaves ${snippet}`);
  };
  await enterAt('- item');
  await enterAt('> a quote');
});
