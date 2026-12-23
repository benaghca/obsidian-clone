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
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, chord, move, click }) => {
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

  await part('9. the calendar past midnight', async () => {
    const today = await run(async () => {
      const every = window.setInterval;
      window.setInterval = (fn, ms, ...a) => every.call(window, fn, ms === 30000 ? 50 : ms, ...a);
      grove.run('daily-notes:open-calendar');
      await new Promise((r) => setTimeout(r, 300));
      return document.querySelector('.calendar-day.is-today')?.dataset.day;
    });
    const next = await run(async () => {
      const Real = Date, day = 86400000;
      window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(Real.now() + day); } static now() { return Real.now() + day; } };
      const want = new Date();
      await new Promise((r) => setTimeout(r, 400));
      const shown = [...document.querySelectorAll('.calendar-day.is-today')].map((d) => d.dataset.day);
      window.Date = Real;
      return { want: `${want.getFullYear()}-${String(want.getMonth() + 1).padStart(2, '0')}-${String(want.getDate()).padStart(2, '0')}`, shown };
    });
    check(!!today && next.shown.length === 1 && next.shown[0] === next.want, `today moves on by itself (${today} -> ${JSON.stringify(next)})`);
  });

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

  if (failed.length) throw new Error(`${failed.length} check(s) failed:\n${failed.join('\n')}`);
});
