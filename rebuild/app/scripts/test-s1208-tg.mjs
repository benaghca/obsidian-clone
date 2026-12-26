// S1208 TG: a real-app day on daily notes and templates, bookmarks and the explorer, PDFs, math, code and folding,
// with real keys, clicks and drags against the in-memory mock vault.
//
// 1. A fence typed right under a line of text, or in a list, left a stray backtick and was never closed.
// 2. Enter under a line of code indented with spaces indented with a tab.
// 3. Bookmarks listed notes and folders only: Obsidian's groups, titles, headings and searches did not show, and
//    nothing could be put in order, grouped or renamed. A right-click there offered to delete the note.
// 4. "#page=5" after a PDF's name was ignored in links and embeds, and "&height=" in embeds.
// 5. With the keyboard in a PDF no hotkey worked (the page's half; the viewer's is in the app only).
// 6. Folds were gone after a restart, "Fold all" folded the outermost heading only, and "…" sat in a white box.
// 7. A $$ formula under a list item was never drawn.
// 8. A daily note whose template is missing was made blank, without a word.
// 9. The calendar went on marking yesterday after midnight.
// 10. Sorted by modified time, the explorer did not follow a save.
//
// Added after review r1: bookmark groups Grove can't fill or shows as empty, the fold arrow under the pointer, the
// script Grove puts in WebKit's PDF viewer (run here in a stand-in for it), and the calendar over New Year.
// With S1208 TE and TF merged in: a bookmark group asked for while the app starts, with the sidebar left closed on
// another view; and the Bookmarks view, a bookmarked search and "Bookmark current search" with TF's saved sidebar.
// After integration review int1: "Bookmark heading under cursor" and a click on what it made end at the same heading.
// After int2: headings alike but for a #, those that begin with a ^, and links, embeds and block ids beside them.
// After int3: a heading on the first line that reads as a block id, and the block that has it, in another case too (int4), or beside a property that holds it (int5).
import { readFile } from 'node:fs/promises';
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, on, run, press, chord, move, click }) => {
  const failed = [];
  const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); if (!ok) failed.push(label); };
  const until = async (test, tries = 60) => { for (let i = 0; i < tries; i++) { if (await test()) return true; await sleep(50); } return false; };
  const type = async (text) => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
    await sleep(120);
  };
  const doc = () => run(() => ws.view.state.doc.toString());
  const note = async (path, text) => {
    await run(async (path, text) => {
      const { api } = await import('/src/api.ts');
      await api.createNote(path, text); await ws.vault.refreshFiles(); await ws.open(path);
    }, path, text);
    await sleep(250);
  };
  const boxOf = (selector, text) => run((selector, text) => {
    const el = [...document.querySelectorAll(selector)].find((e) => !text || e.textContent.trim() === text);
    const r = el?.getBoundingClientRect();
    return r && { x: r.x + r.width / 2, y: r.y + r.height / 2, top: r.top, bottom: r.bottom, left: r.left };
  }, selector, text ?? null);
  const clickText = async (selector, text, button) => { const p = await boxOf(selector, text); if (!p) throw new Error(`no ${selector} "${text}"`); await click({ x: p.x, y: p.y }, button); await sleep(150); };
  const mouse = (type, x, y, more = {}) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...more });
  const drag = async (from, to, end = true) => {
    await move({ x: from.x, y: from.y });
    await mouse('mousePressed', from.x, from.y);
    for (let i = 1; i <= 6; i++) { await mouse('mouseMoved', from.x + ((to.x - from.x) * i) / 6, from.y + ((to.y - from.y) * i) / 6); await sleep(30); }
    if (end) { await mouse('mouseReleased', to.x, to.y); await sleep(150); }
  };
  const part = async (name, body) => {
    console.log(`-- ${name}`);
    try { await body(); } catch (err) { check(false, `${name}: could not go on (${String(err?.message ?? err).slice(0, 200)})`); }
    await press('Escape');
    await run(() => document.querySelectorAll('.modal-container, .prompt, .menu').forEach((m) => m.remove()));
  };

  await part('1. a fence under text', async () => {
    await note('TG/Fence.md', '');
    await click('.cm-content');
    await type('Example:'); await press('Enter'); await type('```js');
    check(await doc() === 'Example:\n```js', `three backticks under a line of text are three (${JSON.stringify(await doc())})`);
    await press('Enter'); await type('let a;');
    check(await doc() === 'Example:\n```js\nlet a;\n```', `and Enter closes the fence (${JSON.stringify(await doc())})`);
    await note('TG/Fence list.md', '- item\n  ');
    await run(() => { ws.view.focus(); ws.view.dispatch({ selection: { anchor: ws.view.state.doc.length } }); });
    await type('```'); await press('Enter'); await type('x');
    check(await doc() === '- item\n  ```\n  x\n  ```', `the same under a list item (${JSON.stringify(await doc())})`);
    await note('TG/Tick.md', '');
    await click('.cm-content');
    await type('a `');
    check(await doc() === 'a ``', 'a backtick inside a line is still paired');
  });

  await part('2. Enter in code', async () => {
    await note('TG/Python.md', '');
    await click('.cm-content');
    await type('```python'); await press('Enter'); await type('def f(x):'); await press('Enter'); await type('    return x'); await press('Enter'); await type('y');
    check(await doc() === '```python\ndef f(x):\n    return x\n    y\n```', `Enter keeps an indent of spaces (${JSON.stringify(await doc())})`);
  });

  const BM = '.bookmarks-list .bookmark';
  const rows = () => run((sel) => [...document.querySelectorAll(sel)].map((e) => `${'  '.repeat(Number(e.style.getPropertyValue('--depth')) || 0)}${e.textContent.trim()}`), BM);
  await part('3. bookmarks', async () => {
    for (const [path, text] of [['TG/One.md', '# One\n\n## Tasks\n\nx\n'], ['TG/Two.md', '# Two\n'], ['TG/Three.md', '# Three\n']]) await note(path, text);
    await run(() => {
      const { settings } = window;
      settings.editBookmarks([
        { op: 'insert', into: null, item: { type: 'file', ctime: 1, path: 'TG/One.md', title: 'First' } },
        { op: 'insert', into: null, item: { type: 'group', ctime: 2, title: 'Work', items: [{ type: 'file', ctime: 3, path: 'TG/One.md', subpath: '#Tasks' }, { type: 'file', ctime: 4, path: 'TG/Two.md' }] } },
        { op: 'insert', into: null, item: { type: 'search', ctime: 5, query: 'tag:#none' } },
        { op: 'insert', into: null, item: { type: 'file', ctime: 6, path: 'TG/Three.md' } },
      ]);
      grove.run('bookmarks:open');
    });
    await sleep(200);
    check(JSON.stringify(await rows()) === JSON.stringify(['First', 'Work', '  One#Tasks', '  Two', 'tag:#none', 'Three']), `groups, titles, headings and searches show (${JSON.stringify(await rows())})`);
    await clickText(BM, 'One#Tasks'); await sleep(200);
    check(await run(() => ws.active.path === 'TG/One.md' && ws.view.state.doc.lineAt(ws.view.state.selection.main.head).text === '## Tasks'), 'a heading bookmark opens the note at the heading');
    await clickText(BM, 'tag:#none');
    check(await run(() => document.querySelector('.search-view input')?.value === 'tag:#none' && !!document.querySelector('.search-view')?.offsetParent), 'a search bookmark runs the search');
    await run(() => grove.run('bookmarks:open')); await sleep(100);

    let to = await boxOf(BM, 'Work');
    await drag(await boxOf(BM, 'Three'), { x: to.x, y: to.y });
    check(JSON.stringify(await rows()) === JSON.stringify(['First', 'Work', '  One#Tasks', '  Two', '  Three', 'tag:#none']), `a drag onto a group puts it in (${JSON.stringify(await rows())})`);
    to = await boxOf(BM, 'First');
    await drag(await boxOf(BM, 'Two'), { x: to.x, y: to.top + 3 });
    check(JSON.stringify(await rows()) === JSON.stringify(['Two', 'First', 'Work', '  One#Tasks', '  Three', 'tag:#none']), `a drag above a row puts it there, out of its group (${JSON.stringify(await rows())})`);
    check(await run(() => ws.active.path === 'TG/One.md'), 'and the drag opens nothing');
    to = await boxOf(BM, 'Two');
    await drag(await boxOf(BM, 'Work'), { x: to.x, y: to.top + 2 }, false);
    await press('Escape'); await mouse('mouseReleased', to.x, to.top + 2); await sleep(100);
    check((await rows())[0] === 'Two' && !await run(() => document.querySelector('.drag-ghost, .bookmark-drop-line')), 'Escape calls a drag off');

    await clickText(BM, 'Three', 'right');
    const items = await run(() => [...document.querySelectorAll('.menu .menu-item')].map((e) => e.textContent.trim()));
    check(items.includes('Remove') && items.includes('Rename...') && !items.includes('Delete'), `its menu is the bookmark's, not the file's (${items.join(', ')})`);
    await clickText('.menu .menu-item', 'Rename...');
    await type('Third'); await press('Enter'); await sleep(200);
    check((await rows()).includes('  Third') && await run(() => ws.vault.hasNote('TG/Three.md')), 'Rename titles the bookmark and leaves the note');
    await clickText(BM, 'Third', 'right'); await clickText('.menu .menu-item', 'Remove');
    check(!(await rows()).some((r) => r.includes('Third')) && await run(() => ws.vault.hasNote('TG/Three.md')), 'Remove takes the bookmark, not the note');
    await click('.nav-files [aria-label="New bookmark group"]'); await sleep(100);
    await type('Later'); await press('Enter'); await sleep(200);
    check((await rows()).at(-1) === 'Later', 'New group is named as it is made');
    await clickText(BM, 'Work');
    check(!(await rows()).some((r) => r.includes('One#Tasks')), 'a click on a group folds it');
    await run(async () => { await ws.open('TG/Two.md'); grove.run('bookmarks:bookmark-current-heading'); }); await sleep(200);
    check((await rows()).at(-1) === 'Two#Two', 'the heading at the caret can be bookmarked');
    const saved = await run(() => window.settings.bookmarks.map((i) => [i.type, i.title ?? i.path ?? i.query]));
    check(JSON.stringify(saved) === JSON.stringify([['file', 'TG/Two.md'], ['file', 'First'], ['group', 'Work'], ['search', 'tag:#none'], ['group', 'Later'], ['file', 'TG/Two.md']]), `all of it in Obsidian's form (${JSON.stringify(saved)})`);
  });

  await part('3b. groups that hold more than they show, or nothing Grove can read', async () => {
    const raw = () => run(() => window.settings.bookmarks);
    // As if bookmarks.json had been read with these. The replay base has to match, or the next edit rebuilds the list from load.
    const reset = (items) => run((items) => {
      const { settings } = window;
      settings.bookmarkList = items;
      settings.bookmarkBase = structuredClone(items);
      settings.bookmarkBatches = [];
      settings.seenBatch.clear();
      settings.changed('bookmarks.json', 'items');
      grove.run('bookmarks:open');
    }, items);
    const full = { type: 'group', ctime: 11, title: 'Full', items: [{ type: 'file', ctime: 12, path: 'TG/Two.md' }, { type: 'plugin-thing', ctime: 13, data: 1 }] };
    for (const [name, bare, want] of [
      ['without a list', { type: 'group', ctime: 14, title: 'Bare' }, [{ type: 'group', ctime: 14, title: 'Bare', items: [full] }]],
      ['with a list Grove can\'t read', { type: 'group', ctime: 14, title: 'Bare', items: 'text' }, [full, { type: 'group', ctime: 14, title: 'Bare', items: 'text' }]],
    ]) {
      await reset([full, bare]); await sleep(100);
      const to = await boxOf(BM, 'Bare');
      await drag(await boxOf(BM, 'Full'), { x: to.x, y: to.y });
      check(JSON.stringify(await raw()) === JSON.stringify(want), `a full group dropped on one ${name} is still there (${JSON.stringify(await raw())})`);
    }
    const dialog = () => run(() => document.querySelector('.mod-confirm .modal-content')?.textContent ?? null);
    const remove = async (name) => { await clickText(BM, name, 'right'); await clickText('.menu .menu-item', 'Remove'); };
    const hidden = { type: 'group', ctime: 15, title: 'Hidden', items: [{ type: 'file', ctime: 16, path: 'Gone.md' }, { type: 'plugin-thing', ctime: 17 }] };
    await reset([hidden]); await sleep(100);
    await remove('Hidden');
    check(/2 of them are not shown/.test(await dialog() ?? ''), `Remove asks first about a group whose entries are not shown (${await dialog()})`);
    await clickText('.mod-confirm button', 'Cancel'); await sleep(250);
    check(JSON.stringify(await raw()) === JSON.stringify([hidden]), 'and Cancel keeps it as it was');
    await remove('Hidden');
    await run(() => {
      // Another window adds to it while the question is up. The replay base moves with the list, or Remove rebuilds the group from before this.
      const { settings } = window;
      const items = settings.bookmarks.map((g) => ({ ...g, items: [...g.items, { type: 'file', ctime: 18, path: 'TG/One.md' }] }));
      settings.bookmarkList = items;
      settings.bookmarkBase = structuredClone(items);
      settings.bookmarkBatches = [];
      settings.seenBatch.clear();
      settings.changed('bookmarks.json', 'items');
    });
    await clickText('.mod-confirm button', 'Remove'); await sleep(250);
    check((await raw())[0]?.items.length === 3 && await run(() => /was not removed/.test(document.querySelector('.notice-container')?.textContent ?? '')), `what came in meanwhile is not removed unasked, and a notice says so (${JSON.stringify(await raw())})`);
    await remove('Hidden'); await clickText('.mod-confirm button', 'Remove'); await sleep(250);
    check((await raw()).length === 0, 'asked again, it goes');

    // Two that are alike in everything, as a copy made outside Grove leaves them.
    const twin = { type: 'file', ctime: 21, path: 'TG/One.md' };
    await reset([twin, { type: 'file', ctime: 22, path: 'TG/Two.md' }, twin, { type: 'file', ctime: 23, path: 'TG/Three.md' }]); await sleep(100);
    for (const want of [['Two', 'One', 'Three', 'One'], ['Two', 'Three', 'One', 'One']]) {
      const end = await run((sel) => { const r = [...document.querySelectorAll(sel)].at(-1).getBoundingClientRect(); return { x: r.left + 60, y: r.bottom - 3 }; }, BM);
      await drag(await boxOf(BM, 'One'), end);
      check(JSON.stringify(await rows()) === JSON.stringify(want), `of two alike, the one that is dragged moves (${JSON.stringify(await rows())})`);
    }

    // Two groups an import gave one creation time.
    const born = (title, path) => ({ type: 'group', ctime: 24, title, items: [{ type: 'file', ctime: 25, path }] });
    await reset([born('East', 'TG/Two.md'), born('West', 'TG/Three.md')]); await sleep(100);
    await clickText(BM, 'East');
    check(JSON.stringify(await rows()) === JSON.stringify(['East', 'West', '  Three']), `one of them folds alone (${JSON.stringify(await rows())})`);
    await clickText(BM, 'West'); await clickText(BM, 'East');
    check(JSON.stringify(await rows()) === JSON.stringify(['East', '  Two', 'West']), `and opens alone (${JSON.stringify(await rows())})`);

    await reset([{ type: 'file', ctime: 19, path: 'TG/One.md' }, { type: 'file', ctime: 20, path: 'TG/One.md', subpath: '#Tasks' }]); await sleep(100);
    const menu = async (name) => { await clickText(BM, name, 'right'); const items = await run(() => [...document.querySelectorAll('.menu .menu-item')].map((e) => e.textContent.trim())); await press('Escape'); return items; };
    const [whole, heading] = [await menu('One'), await menu('One#Tasks')];
    check(whole.includes('Open in new window') && !heading.includes('Open in new window') && heading.includes('Open in new tab'), `a new window, which opens a note at its start, is offered for whole notes only (${heading.join(', ')})`);
  });

  await part('4 and 5. PDF pages and keys', async () => {
    await run(async () => {
      const { api } = await import('/src/api.ts');
      const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>', '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> >>'];
      let out = '%PDF-1.4\n';
      const at = objects.map((b, i) => { const s = out.length; out += `${i + 1} 0 obj\n${b}\nendobj\n`; return s; });
      const xref = out.length;
      out += `xref\n0 4\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
      await api.writeFileBytes('TG/Manual.pdf', new TextEncoder().encode(out));
      await ws.vault.refreshFiles();
    });
    await note('TG/PDFs.md', 'Top\n\n![[Manual.pdf#page=5&height=300]]\n\n![[Manual.pdf]]\n\n[[Manual.pdf#page=7]] end\n');
    await until(() => run(() => document.querySelectorAll('.pdf-embed iframe[src]').length === 2));
    const embeds = await run(() => [...document.querySelectorAll('.pdf-embed iframe')].map((f) => [f.getAttribute('src').replace(/^blob:[^#]*/, 'blob'), f.style.height]));
    check(JSON.stringify(embeds) === JSON.stringify([['blob#page=5', '300px'], ['blob#page=1', '']]), `an embed opens at its page (the first without one), at its height (${JSON.stringify(embeds)})`);
    await run(() => ws.openLink('TG/Manual.pdf#page=7'));
    await until(() => run(() => !!document.querySelector('.pdf-view iframe[src]')));
    check(await run(() => document.querySelector('.pdf-view iframe')?.src.endsWith('#page=7')), 'a link opens the PDF at its page');
    await run(async () => { await ws.open('TG/One.md', { where: 'tab' }); }); await sleep(150);
    await run(() => ws.activate(ws.tabs.find((t) => t.type === 'pdf')));
    await until(() => run(() => !!document.querySelector('.pdf-view iframe[src]')));
    check(await run(() => !document.querySelector('.pdf-view iframe').src.includes('#')), "coming back to its tab leaves the place to the viewer, which remembers it");

    const tell = (from) => run((from) => {
      const frame = document.querySelector('.pdf-view iframe');
      window.dispatchEvent(new MessageEvent('message', { data: { groveKey: { key: 'o', code: 'KeyO', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false } }, source: from === 'pdf' ? frame.contentWindow : window }));
    }, from);
    await tell('page'); await sleep(150);
    check(await run(() => !document.querySelector('.prompt')), 'a key said to come from anywhere but a PDF is not taken');
    await tell('pdf'); await sleep(200);
    check(await run(() => document.activeElement?.closest('.prompt') !== null), 'Ctrl+O handed on by a PDF opens the switcher, with the keyboard in it');
  });

  await part('5b. the script in WebKit\'s PDF viewer', async () => {
    // Chromium has another viewer, so a stand-in for WebKit's: a frame in a frame at a blob, with a find field. The
    // script is the backend's own text, told that it is in that viewer; the page it talks to is the app.
    const rust = await readFile(new URL('../src-tauri/src/lockdown.rs', import.meta.url), 'utf8');
    const script = /const PDF_FRAME_SCRIPT: &str = r#"([\s\S]*?)"#;/.exec(rust)?.[1];
    check(!!script, 'the script is there');
    const contexts = [];
    const off = on('Runtime.executionContextCreated', ({ context }) => contexts.push(context.id));
    const make = (loaded) => run(async (loaded) => {
      document.querySelector('#stand-in')?.remove();
      const outer = document.createElement('iframe');
      outer.id = 'stand-in';
      outer.style.cssText = 'position:fixed;right:0;bottom:0;width:300px;height:200px;z-index:9999';
      outer.src = `${URL.createObjectURL(new Blob(['<body></body>'], { type: 'text/html' }))}#page=5`;
      document.body.append(outer);
      await new Promise((r) => outer.addEventListener('load', r, { once: true }));
      const inner = outer.contentDocument.createElement('iframe');
      outer.contentDocument.body.append(inner);
      const win = inner.contentWindow, field = win.document.createElement('input');
      field.hidden = true;
      win.document.body.append(field);
      win.standIn = true;
      window.viewer = { win, field, went: [], app: { initialBookmark: null, findBar: { open() { field.hidden = false; field.focus(); } }, pdfViewer: { pagesCount: loaded ? 9 : 0 }, pdfLinkService: { setHash: (h) => window.viewer.went.push(h) } } };
      window.told = [];
      window.addEventListener('message', (e) => { if (e.source === win) window.told.push(e.data); });
      if (loaded) win.PDFViewerApplication = window.viewer.app;
    }, loaded);
    const inViewer = async (expression) => {
      for (const contextId of [...contexts].reverse()) {
        const own = await send('Runtime.evaluate', { expression: 'window.standIn === true', contextId, returnByValue: true }).catch(() => null);
        if (own?.result?.value) return send('Runtime.evaluate', { expression, contextId, returnByValue: true });
      }
      throw new Error('no stand-in');
    };
    const start = () => inViewer(`((location) => { ${script} })({ protocol: 'webkit-pdfjs-viewer:' })`);
    const press2 = async (key, code, vk, modifiers = 0, text) => {
      await send('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, text });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
      await sleep(60);
    };
    await make(false); await start(); await sleep(60);
    await run(() => { window.viewer.win.PDFViewerApplication = window.viewer.app; }); await sleep(100);
    check(await run(() => window.viewer.app.initialBookmark === 'page=5' && !window.viewer.went.length), 'the viewer asks the app where to open, and is told before it has read the file');
    await inViewer(`postMessage({ grovePlace: 'page=9' }, '*')`); await sleep(100);
    check(await run(() => window.viewer.app.initialBookmark === 'page=5'), 'and is told by nobody else');
    await make(true); await start(); await sleep(100);
    check(JSON.stringify(await run(() => window.viewer.went)) === '["page=5"]', 'a viewer that had read the file already goes to the page');

    await run(() => { window.told = []; window.viewer.win.focus(); });
    await press2('f', 'KeyF', 70, 2);
    check(await run(() => !window.viewer.field.hidden && window.viewer.win.document.activeElement === window.viewer.field), 'Ctrl+F opens the find field, with the keyboard in it');
    for (const ch of 'abc') await press2(ch, `Key${ch.toUpperCase()}`, ch.toUpperCase().charCodeAt(0), 0, ch);
    await press2('a', 'KeyA', 65, 2); await press2('Backspace', 'Backspace', 8, 2); await press2('ArrowLeft', 'ArrowLeft', 37, 2);
    check(await run(() => window.viewer.field.value !== undefined && !window.told.length && !document.querySelector('.prompt')), `what is typed and edited there stays there (${JSON.stringify(await run(() => window.told))})`);
    await run(() => { window.viewer.field.value = ''; });
    for (const ch of 'xy') await press2(ch, `Key${ch.toUpperCase()}`, ch.toUpperCase().charCodeAt(0), 0, ch);
    check(await run(() => window.viewer.field.value) === 'xy', 'letters go into the field');
    await press2('o', 'KeyO', 79, 2); await sleep(150);
    check(await run(() => window.told.length === 1 && window.told[0].groveKey?.key === 'o' && document.activeElement?.closest('.prompt') !== null), 'Ctrl+O there opens the switcher, with the keyboard in it');
    off();
    await run(() => { document.querySelector('#stand-in').remove(); delete window.viewer; });
  });

  await part('6. folds', async () => {
    const FOLDS = '# A\n\nintro\n\n## B\n\n- x\n  - y\n\n### B1\n\ntext\n\n## C\n\nmore\n';
    const lines = () => run(() => [...document.querySelectorAll('.workspace-tabs.mod-active .cm-content .cm-line')].map((l) => l.textContent.replace(/^#+ /, '').trim()).filter(Boolean));
    await note('TG/Folds.md', FOLDS);
    await run(() => grove.run('editor:fold-all')); await sleep(200);
    check(JSON.stringify(await lines()) === JSON.stringify(['A…']), `Fold all folds the title's section (${JSON.stringify(await lines())})`);
    const mark = await run(() => { const s = getComputedStyle(document.querySelector('.cm-foldPlaceholder')); const n = s.backgroundColor.match(/[\d.]+/g).map(Number); return n.length === 4 ? n[3] < 0.5 : Math.max(...n.slice(0, 3)) < 128; });
    check(mark, 'the … is in the theme\'s colours');
    await click('.cm-foldPlaceholder'); await sleep(150);
    check(JSON.stringify(await lines()) === JSON.stringify(['A', 'intro', 'B…', 'C…']), `and the headings in it, which show folded when it is opened (${JSON.stringify(await lines())})`);
    // The arrow in the margin: there only while the pointer is on the line, and it works.
    await run(() => grove.run('editor:unfold-all')); await sleep(150);
    const arrow = () => run(() => {
      const el = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-fold-indicator')].find((e) => e.getClientRects().length && e.getBoundingClientRect().width + e.firstElementChild.getBoundingClientRect().width > 0);
      const r = el?.querySelector('.svg-icon').getBoundingClientRect();
      return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2, folded: el.classList.contains('is-collapsed') } : null;
    });
    const lineAt = (text) => boxOf('.workspace-tabs.mod-active .cm-content .cm-line', text);
    const away = await run(() => { const r = document.querySelector('.workspace-tabs.mod-active .cm-content').getBoundingClientRect(); return { x: r.x + r.width / 2, y: innerHeight - 40 }; });
    await move(away); await sleep(120);
    check(await arrow() === null, 'no fold arrow shows until the pointer is on a line that folds');
    const plain = await lineAt('intro');
    await move({ x: plain.x, y: plain.y }); await sleep(120);
    check(await arrow() === null, 'nor on one that does not');
    const heading = await run(() => { const el = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-content .cm-line')].find((e) => /^(## )?B$/.test(e.textContent.trim())); const r = el.getBoundingClientRect(); return { x: r.x + 20, y: r.y + r.height / 2 }; });
    await move(heading); await sleep(120);
    const at = await arrow();
    check(at !== null && !at.folded, 'on a heading it does');
    for (let i = 1; i <= 5; i++) await move({ x: heading.x + ((at.x - heading.x) * i) / 5, y: heading.y + ((at.y - heading.y) * i) / 5 });
    await sleep(120);
    check((await arrow()) !== null, 'and it stays while the pointer goes to it');
    await click({ x: at.x, y: at.y }); await sleep(200);
    check(JSON.stringify(await lines()) === JSON.stringify(['A', 'intro', 'B…', 'C', 'more']), `a click on it folds the section (${JSON.stringify(await lines())})`);
    await move(away); await sleep(120);
    const kept = await arrow();
    check(kept?.folded === true, 'a folded heading keeps its arrow');
    await click({ x: kept.x, y: kept.y }); await sleep(200);
    check((await lines()).includes('B1') && !(await lines()).some((l) => l.includes('…')), 'and a click on that opens it');
    // The mock's own note, there again after a reload.
    await run(async () => { await ws.open('Welcome.md'); grove.run('editor:fold-all'); }); await sleep(700);
    const before = await lines();
    await run(() => { grove.run('file-explorer:open'); });
    await click('.nav-files [aria-label="Auto-reveal current file"]');
    await run(() => { window.__stale = true; });
    await send('Page.reload');
    await until(() => run(() => !window.__stale && !!window.ws?.active?.path).catch(() => false), 200);
    check(await run(() => document.querySelector('.nav-files [aria-label="Auto-reveal current file"]')?.classList.contains('is-active')), 'Auto-reveal stays on after a restart');
    await click('.nav-files [aria-label="Auto-reveal current file"]');
    await run(() => ws.open('Welcome.md')); await sleep(400);
    check(before.some((l) => l.endsWith('…')) && JSON.stringify(await lines()) === JSON.stringify(before), `a note is folded as it was left after a restart (${JSON.stringify(before)}, ${JSON.stringify((await lines()).slice(0, 4))})`);
  });

  await part('7. a formula under a list item', async () => {
    await note('TG/Math.md', 'Top\n\n- item\n  $$\n  x = y\n  $$\n- next\n\nEnd\n');
    await until(() => run(() => !!document.querySelector('.cm-math-block .katex')));
    check(await run(() => !!document.querySelector('.cm-math-block .katex') && !ws.view.contentDOM.textContent.includes('$$')), 'it is drawn');
    await click('.cm-math-block'); await sleep(150);
    check(await run(() => ws.view.contentDOM.textContent.includes('$$') && !!document.querySelector('.cm-math-block.is-preview .katex')), 'a click shows its source, with the drawing under it');
    await run(() => ws.setMode('reading')); await sleep(200);
    check(await run(() => !!document.querySelector('.cm-math-block .katex') && !ws.view.contentDOM.textContent.includes('$$')), 'and Reading view draws it');
    await run(() => ws.setMode('live'));
  });

  await part('8. a daily note without its template', async () => {
    const made = await run(async () => {
      const { openDailyNote } = await import('/src/editorHost.ts');
      settings.set('daily-notes.json', 'folder', 'TG daily'); settings.set('daily-notes.json', 'template', 'Templates/Gone');
      await openDailyNote(ws, new Date(2026, 1, 3));
      return { notes: ws.vault.notes.filter((n) => n.path.startsWith('TG daily/')).length, said: document.querySelector('.bases-notices')?.textContent ?? '' };
    });
    check(made.notes === 0 && made.said.includes('Templates/Gone'), `none is made, and a notice says why (${JSON.stringify(made)})`);
    const again = await run(async () => {
      const { openDailyNote } = await import('/src/editorHost.ts');
      settings.set('daily-notes.json', 'template', '');
      await openDailyNote(ws, new Date(2026, 1, 3));
      return ws.active.path;
    });
    check(again === 'TG daily/2026-02-03.md', 'with the template put right the day is made');
  });

  // A clock that can be set, and timers that can be hurried; both are the window's own again whatever happens.
  const withClock = async (body) => {
    await run(() => {
      const Real = Date;
      window.realClock = { Date: Real, setInterval: window.setInterval };
      window.clockOffset = 0;
      window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + window.clockOffset); } static now() { return Real.now() + window.clockOffset; } };
    });
    try { await body(); } finally { await run(() => { Object.assign(window, window.realClock); delete window.realClock; delete window.clockOffset; }); }
  };
  await part('8b. a daily note whose name is another day\'s too', () => withClock(async () => {
    const clock = (...at) => run((at) => { window.clockOffset = new window.realClock.Date(...at).getTime() - window.realClock.Date.now(); }, at);
    await run(() => { settings.set('daily-notes.json', 'folder', 'TG daily'); settings.set('daily-notes.json', 'format', 'YYYY-DDDHmm'); });
    await note('TG daily/2026-12134.md', 'the 12th, 1:34\n');
    await run(() => ws.open('Welcome.md'));
    await clock(2026, 0, 12, 21, 34, 5);
    await run(() => grove.run('daily-notes:open-calendar'));
    await click('.calendar-head [aria-label="Today"]'); await sleep(100);
    const pick = async (day) => {
      const over = await run((day) => { const c = document.querySelector(`.calendar-day[data-day="${day}"]`), r = c.getBoundingClientRect(), e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return c.contains(e) ? null : e?.className ?? 'nothing'; }, day);
      check(!over, `${day} is under the pointer (${over ?? 'the day'})`);
      await click(`.calendar-day[data-day="${day}"]`); await sleep(300);
      return run(() => ({ active: ws.active.path, notes: ws.vault.notes.map((n) => n.path).filter((p) => p.startsWith('TG daily/2026-1')), said: document.querySelector('.notice-container')?.textContent ?? '' }));
    };
    const first = await pick('2026-01-01');
    check(first.active === 'Welcome.md' && first.notes.length === 1 && first.said.includes('2026-12134.md') && first.said.includes('12 January 2026'), `a click on the 1st at 21:34 opens and makes nothing, and says why (${JSON.stringify(first)})`);
    // It lies over the calendar, as every notice does; a click closes it.
    await click('.notice'); await sleep(100);
    check(await run(() => !document.querySelector('.notice') && ws.active.path === 'Welcome.md'), 'a click closes the notice, and nothing else');
    await clock(2026, 0, 12, 9, 35, 5);
    const own = await pick('2026-01-01');
    check(own.active === 'TG daily/2026-1935.md', `at 9:35 the 1st gets a note of its own (${JSON.stringify(own.active)})`);
    await clock(2026, 0, 12, 21, 34, 5);
    await run(() => ws.open('Welcome.md'));
    const again = await pick('2026-01-01');
    check(again.active === 'TG daily/2026-1935.md', `which opens at 21:34 as well (${JSON.stringify(again.active)})`);
    await run(() => { settings.set('daily-notes.json', 'format', 'YYYY-MM-DD'); grove.run('outline:open'); });
  }));
  await part('9. the calendar past midnight', () => withClock(async () => {
    const today = await run(async () => {
      const every = window.setInterval;
      window.setInterval = (fn, ms, ...a) => every.call(window, fn, ms === 30000 ? 50 : ms, ...a);
      grove.run('daily-notes:open-calendar');
      await new Promise((r) => setTimeout(r, 300));
      return document.querySelector('.calendar-day.is-today')?.dataset.day;
    });
    const next = await run(async () => {
      window.clockOffset = 86400000;
      const want = new Date();
      await new Promise((r) => setTimeout(r, 400));
      const shown = [...document.querySelectorAll('.calendar-day.is-today')].map((d) => d.dataset.day);
      return { want: `${want.getFullYear()}-${String(want.getMonth() + 1).padStart(2, '0')}-${String(want.getDate()).padStart(2, '0')}`, shown };
    });
    check(!!today && next.shown.length === 1 && next.shown[0] === next.want, `today moves on by itself (${today} -> ${JSON.stringify(next)})`);
    // The hurried timer goes with this showing of the calendar.
    await run(() => { grove.run('outline:open'); });
  }));
  await part('9b. the calendar over New Year', () => withClock(async () => {
    const clock = (...at) => run((at) => { window.clockOffset = new window.realClock.Date(...at).getTime() - window.realClock.Date.now(); }, at);
    const eve = () => clock(2026, 11, 31, 23, 59, 50), newYear = () => clock(2027, 0, 1, 0, 0, 10);
    const shown = () => run(() => [document.querySelector('.calendar-title').textContent, document.querySelector('.calendar-day.is-today')?.dataset.day ?? null].join(' '));
    const button = async (label) => { await click(`.calendar-head [aria-label="${label}"]`); await sleep(60); };
    let turn = 0;
    const switchNote = async () => { const path = ['Welcome.md', 'TG/Math.md'][turn++ % 2]; await run((path) => ws.open(path), path); await sleep(150); if (!await run((path) => ws.active.path === path, path)) throw new Error(`${path} did not open`); };
    const evening = async () => { await eve(); await run(() => grove.run('daily-notes:open-calendar')); await button('Today'); };

    await evening();
    check(await shown() === 'December 2026 2026-12-31', `the evening before (${await shown()})`);
    await newYear(); await switchNote();
    check(await shown() === 'January 2027 2027-01-01', `another note opened after midnight, before the calendar looked at the clock: it goes on to January (${await shown()})`);

    await evening(); await button('Previous month'); await newYear(); await switchNote();
    check((await shown()).startsWith('November 2026'), `a month someone went to stays (${await shown()})`);

    await evening(); await button('Next month'); await newYear(); await button('Previous month');
    check((await shown()).startsWith('December 2026'), `December asked for after midnight is December (${await shown()})`);
    await switchNote();
    check((await shown()).startsWith('December 2026'), `and stays (${await shown()})`);

    for (const stale of [true, false]) {
      await evening(); await run(() => { grove.run('outline:open'); });
      if (stale) await switchNote();
      await newYear(); await run(() => { grove.run('daily-notes:open-calendar'); }); await sleep(100);
      check(await shown() === 'January 2027 2027-01-01', `hidden over midnight${stale ? ', with notes opened meanwhile' : ''}, it comes back at January (${await shown()})`);
    }
  }));

  await part('10. the explorer by modified time', async () => {
    for (const name of ['P', 'Q', 'R']) { await note(`TG sort/${name}.md`, name); await sleep(20); }
    await run(() => { grove.run('file-explorer:open'); });
    await click('.nav-files [aria-label="Change sort order"]'); await clickText('.menu .menu-item', 'Modified time (new to old)');
    await run(() => ws.open('TG sort/P.md')); await sleep(200);
    await run(() => grove.run('file-explorer:reveal-active-file')); await sleep(200);
    const order = () => run(() => [...document.querySelectorAll('.nav-files-container [data-path^="TG sort/"]')].map((e) => e.dataset.path.slice(8, 9)).join(''));
    const was = await order();
    await click('.cm-content'); await press('End'); await type(' more');
    await until(async () => (await order())[0] === 'P');
    check(was === 'RQP' && await order() === 'PRQ', `a note goes to the top when it is saved (${was} -> ${await order()})`);
    await click('.nav-files [aria-label="Change sort order"]'); await clickText('.menu .menu-item', 'File name (A to Z)');
  });

  await part('11. a bookmark group asked for while the app starts', async () => {
    await run(() => { settings.editBookmarks([{ op: 'insert', into: null, item: { type: 'group', ctime: 90, title: 'Kept', items: [] } }]); });
    await sleep(1000); // saved a moment after
    const saved = () => run(async () => JSON.parse(await (await import('/src/api.ts')).api.readConfig('bookmarks.json')).items.map((i) => i.title).filter((t) => t === 'Kept' || t === 'Early'));
    check(JSON.stringify(await saved()) === '["Kept"]', `a group is in the vault's bookmarks (${JSON.stringify(await saved())})`);
    // The sidebar was left closed, on Files: that is what the start puts back before the group is made (S1208 TF).
    await run(() => { grove.run('file-explorer:open'); grove.run('app:toggle-left-sidebar'); }); await sleep(700);
    // The first listing takes longer than a changed setting waits to be written.
    await run(() => { sessionStorage.setItem('grove-mock-list-wait', '2000'); window.__stale = true; });
    await send('Page.reload');
    check(await until(() => run(() => !window.__stale && !!window.ws && !!document.querySelector('.workspace-ribbon')).catch(() => false), 200), 'the page is starting');
    await sleep(150);
    await click('[aria-label="Bookmarks"]'); await click('.nav-files [aria-label="New bookmark group"]');
    check(await run(() => ws.vault.files.length) === 0, 'and has no file list yet');
    await sleep(3500);
    await run(() => sessionStorage.removeItem('grove-mock-list-wait'));
    const naming = await run(() => {
      const at = document.activeElement, dock = document.querySelector('.mod-left-split'), r = at.getBoundingClientRect(), d = dock.getBoundingClientRect();
      return { group: at.matches('.bookmarks-list .tree-item-inner') && at.isContentEditable, seen: r.width > 0 && r.left >= d.left && r.right <= d.right + 1, scrolled: dock.scrollLeft, closed: !!document.querySelector('.is-left-sidebar-collapsed') };
    });
    check(JSON.stringify(naming) === '{"group":true,"seen":true,"scrolled":0,"closed":false}', `the sidebar opens on Bookmarks with the keyboard in the group's name (${JSON.stringify(naming)})`);
    const text = () => run(() => ws.view.state.doc.toString()), note = await text();
    await type('Early'); await press('Enter'); await sleep(1000);
    const shown = (await rows()).filter((r) => r === 'Kept' || r === 'Early');
    check(JSON.stringify([shown, await saved()]) === '[["Kept","Early"],["Kept","Early"]]', `the new group is made beside the vault's own, and named (${JSON.stringify([shown, await saved()])})`);
    check(await text() === note, 'and the note is as it was');
  });

  await part('12. bookmarks and the saved sidebar', async () => {
    const state = () => run(() => ({ view: document.querySelector('.mod-left-split .workspace-tab-header.is-active').getAttribute('aria-label'), query: document.querySelector('.search-view input')?.value, typing: !!document.activeElement?.matches('.search-view input'), results: document.querySelectorAll('.search-view .search-result').length }));
    const reload = async () => {
      await sleep(700); // the layout is saved a moment after it changes
      await run(() => { window.__stale = true; });
      await send('Page.reload');
      await until(() => run(() => !window.__stale && !!window.ws?.vault.files.length && !!document.querySelector('.workspace-ribbon')).catch(() => false), 200);
      await sleep(1500);
    };
    const word = await run(() => /[a-z]{5,}/.exec(ws.view.state.doc.toString().toLowerCase())[0]);
    await run((query) => { settings.editBookmarks([{ op: 'insert', into: null, item: { type: 'search', ctime: 91, query } }]); }, word);
    await click('[aria-label="Bookmarks"]'); await sleep(200);
    await clickText('.bookmarks-list .tree-item-inner', word);
    await until(async () => (await state()).results > 0);
    const opened = await state();
    check(opened.view === 'Search' && opened.query === word && opened.typing && opened.results > 0, `a bookmarked search shows its results, with the keyboard in the field (${JSON.stringify(opened)})`);
    await press('End'); await type('s'); // a search that is not a bookmark yet

    await run(() => { settings.editBookmarks([{ op: 'insert', into: null, item: { type: 'group', ctime: 92, title: 'Shut', items: [{ type: 'search', ctime: 93, query: 'inside' }] } }]); });
    await click('[aria-label="Bookmarks"]'); await sleep(200);
    await clickText('.bookmarks-list .tree-item-inner', 'Shut'); await sleep(200);
    await reload();
    const back = await rows();
    check(await run(() => !!document.querySelector('.bookmarks-list')?.offsetParent) && back.includes('Shut') && !back.some((r) => r.trim() === 'inside'), `after a restart the sidebar is on Bookmarks, and the closed group is closed (${JSON.stringify(back)})`);
    await clickText('.bookmarks-list .tree-item-inner', 'Shut'); await sleep(200);
    check((await rows()).includes('  inside'), `and opened, it still has what was in it (${JSON.stringify(await rows())})`);

    const searches = () => run(() => settings.bookmarks.filter((i) => i.type === 'search').map((i) => i.query));
    const before = await searches();
    await run(() => { grove.run('bookmarks:bookmark-current-search'); });
    check(JSON.stringify(await searches()) === JSON.stringify([...before, `${word}s`]), `"Bookmark current search" has the search that came back with the sidebar (${JSON.stringify([before, await searches()])})`);
  });

  await part('13. a heading bookmarked, and gone back to', async () => {
    // [what, the note, the text of the heading's line, what the bookmark says]
    const cases = [
      ['an underlined heading, with a "## " of the same text further down', 'Start.\n\nBudget\n------\n\nHERE\n\n## Budget\n\nLater.\n', 'Budget', 'Budget'],
      ['one underlined with "="', 'Start.\n\nPlan\n===\n\nHERE\n', 'Plan', 'Plan'],
      ['an underlined one of two lines', 'Start.\n\nCosts and\nincome\n---\n\nHERE\n', 'Costs and', 'Costs and income'],
      ['one below code with the same line in it', 'Start.\n\n```sh\n# Setup\n```\n\n# Setup\n\nHERE\n', '# Setup', 'Setup', 7],
      ['an indented one', 'Start.\n\n  ## Inset\n\nHERE\n', '  ## Inset', 'Inset'],
      ['one with a # in it', 'Start.\n\n## C# notes\n\nHERE\n', '## C# notes', 'C notes'],
      ['the second of two alike but for a #', '## C# notes\n\nSharp.\n\n## C notes\n\nHERE\n', '## C notes', 'C notes'],
      ['the same the other way round', '## C notes\n\nPlain.\n\n## C# notes\n\nHERE\n', '## C# notes', 'C# notes'],
      ['an underlined one after its like with a #', '## C# notes\n\nSharp.\n\nC notes\n---\n\nHERE\n', 'C notes', 'C notes'],
      ['an underlined one that begins with a ^', 'Intro.\n\n^start pattern\n---\n\nHERE\n', '^start pattern', 'start pattern'],
      ['one that reads as a block id', 'Intro.\n\n^abc\n---\n\nHERE\n', '^abc', 'abc'],
    ];
    await run(() => { grove.run('bookmarks:open'); });
    for (const [n, [what, text, line, label, number]] of cases.entries()) {
      const name = `Head ${n}`;
      await note(`TG/${name}.md`, text);
      const caret = () => run(() => { const at = ws.view.state.doc.lineAt(ws.view.state.selection.main.head); return { path: ws.active.path, line: at.number, text: at.text }; });
      const want = number ?? text.split('\n').indexOf(line) + 1;
      await run((at) => { ws.view.dispatch({ selection: { anchor: at } }); grove.run('bookmarks:bookmark-current-heading'); }, text.indexOf('HERE'));
      await sleep(150);
      const made = (await rows()).at(-1);
      await run(() => ws.view.dispatch({ selection: { anchor: 0 } }));
      await run((sel) => { [...document.querySelectorAll(sel)].at(-1).scrollIntoView({ block: 'nearest' }); }, BM);
      await clickText(BM, made); await sleep(400);
      const at = await caret();
      check(made === `${name}#${label}` && at.path === `TG/${name}.md` && at.line === want && at.text === line, `${what}: a click on its bookmark goes to it (${made}, line ${at.line} of ${want}: ${JSON.stringify(at.text)})`);
    }
    // Links and embeds that were there before go where they went.
    const lineAt = () => run(() => { const { state } = ws.view; return `${ws.active.path} ${state.doc.lineAt(state.selection.main.head).number}`; });
    for (const [name, target, line, shown] of [['Head 6', 'C notes', 5, 'HERE'], ['Head 7', 'C notes', 1, 'Plain.'], ['Head 8', 'C notes', 5, 'HERE'], ['Head 9', '^start pattern', 3, 'HERE']]) {
      await note(`TG/To ${name}.md`, `First line.\n\n![[${name}#${target}]]\n`);
      const text = () => run(() => document.querySelector('.cm-content .markdown-embed, .cm-content .internal-embed')?.textContent ?? '');
      await until(async () => (await text()).includes(shown));
      const got = await text();
      check(got.includes(shown) && !['Sharp.', 'Plain.', 'Intro.', 'HERE'].some((other) => other !== shown && got.includes(other)), `![[${name}#${target}]] shows that section (${JSON.stringify(got.slice(0, 80))})`);
      await run((target) => ws.openLink(target), `${name}#${target}`); await sleep(300);
      check(await lineAt() === `TG/${name}.md ${line}`, `and [[${name}#${target}]] goes to line ${line} (${await lineAt()})`);
    }
    await note('TG/Head ids.md', 'First line.\n\n^start pattern\n---\n\nA block. ^abc\n\nAnother.\n\n^def\n');
    for (const [id, line] of [['^abc', 6], ['^def', 8]]) {
      await run((target) => ws.openLink(target), `Head ids#${id}`); await sleep(300);
      check(await lineAt() === `TG/Head ids.md ${line}`, `a block's id still goes to its block (${id}: ${await lineAt()})`);
    }
    // No target tells these from another heading, or from a block.
    for (const [what, name, text, label] of [
      ['the second of two headings with one text', 'Head twice', '## Tasks\n\nOne.\n\n## Tasks\n\nHERE\n', 'Tasks'],
      ['a heading on the first line that reads as a block id, with another of the name', 'Head first', '^abc\n---\n\nHERE\n\n## abc\n\nReal block. ^abc\n', '^abc'],
    ]) {
      await note(`TG/${name}.md`, text);
      const kept = await run(() => JSON.stringify(settings.bookmarks));
      await run((at) => { document.querySelectorAll('.notice').forEach((n) => n.click()); ws.view.dispatch({ selection: { anchor: at } }); grove.run('bookmarks:bookmark-current-heading'); }, text.indexOf('HERE'));
      await sleep(150);
      const said = await run(() => [...document.querySelectorAll('.notice')].map((n) => n.textContent).join(' '));
      check(await run(() => JSON.stringify(settings.bookmarks)) === kept && said.includes(`“${label}” was not bookmarked`), `${what} is not bookmarked, and that is said (${JSON.stringify([(await rows()).at(-1), said])})`);
    }
    // And the block of that id is still reached past the heading.
    const property = '---\ndescription: See ^abc\n---\n', under = '^abc\n---\n\nHERE\n\n## abc\n\nReal block.';
    for (const [name, text, line] of [['Head first', null, 8], ['Head case', `${under} ^AbC\n`, 8], ['Head case alone', `${under}\n\n^AbC\n`, 8],
      ['Head property', `${property}${under} ^AbC\n`, 11], ['Head property alone', `${property}${under}\n\n^AbC\n`, 11]]) {
      if (text) await note(`TG/${name}.md`, text);
      await run((target) => ws.openLink(target), `${name}#^abc`); await sleep(300);
      check(await lineAt() === `TG/${name}.md ${line}`, `[[${name}#^abc]] goes to the block, not the heading (${await lineAt()})`);
      await note(`TG/To ${name}.md`, `First line.\n\n![[${name}#^abc]]\n`);
      const block = () => run(() => document.querySelector('.cm-content .markdown-embed-content')?.textContent ?? '');
      await until(async () => (await block()).includes('Real block.'));
      check(await block() === 'Real block.', `and its embed shows the block (${JSON.stringify(await block())})`);
    }
    // The line that ends the properties underlines the one above it, but that is no heading.
    await note('TG/Head props.md', '---\ntitle: x\n---\n\nHERE\n');
    const before = (await rows()).length;
    await run(() => { ws.view.dispatch({ selection: { anchor: ws.view.state.doc.length } }); grove.run('bookmarks:bookmark-current-heading'); });
    await sleep(150);
    check((await rows()).length === before, `with no heading above, the properties are not taken for one (${(await rows()).at(-1)})`);
  });

  if (failed.length) throw new Error(`${failed.length} check(s) failed:\n${failed.join('\n')}`);
});
