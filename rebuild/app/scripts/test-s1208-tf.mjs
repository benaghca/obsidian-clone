// S1208 TF: a real-app day's fixes, with real keys, clicks, drags and wheel against the in-memory mock vault.
//
// 1. Panes: closing a tab in another pane leaves the pane being typed in active, and the keyboard and the active pane
//    never part.
// 2. A crowded tab strip keeps the active tab in view, and scrolls under the wheel.
// 3. Search: every match of a note can be reached; results follow the notes as they change, in place; "Collapse results"
//    lets a file be opened; Ctrl+click, middle click, right-click, arrow keys; "Copy search results" copies them all.
// 4. Search: `[priority:>2]` and `[due:<2027-01-01]` compare.
// 5. A restart brings back the left sidebar, the query, its options, and a canvas's and a drawing's place and zoom.
// 6. Graph: canvases and bases are drawn without Attachments, with a canvas's links.
// 7. Canvas: Ctrl+drag and Alt+drag copy cards; "Convert to file..." makes a card into a note.
// 8. Drawing: the fitted drawing is clear of the style panel; bring to front, forward, backward, to back.
//
// Each part has its own files and starts from them, so on old code one missing feature fails its own checks only.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, evaluate, run, press, chord, click, move, open, point }) => {
  const failed = [];
  const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); if (!ok) failed.push(label); };
  const part = async (name, fn) => { try { await fn(); } catch (err) { check(false, `${name}: ${err?.message ?? JSON.stringify(err)}`); } };
  const until = async (test, tries = 60) => { for (let i = 0; i < tries; i++) { if (await test()) return true; await sleep(50); } return false; };
  const type = async (text) => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
    await sleep(150);
  };
  const coded = async (key, code, modifiers) => { for (const type of ['rawKeyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code, modifiers, windowsVirtualKeyCode: 0 }); await sleep(120); };
  const clickWith = async (p, { button = 'left', modifiers = 0 } = {}) => {
    if (typeof p === 'string') p = await point(p);
    await move(p);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...p, button, modifiers, clickCount: 1 });
    await sleep(300);
  };
  const drag = async (a, b, { modifiers = 0, drop = true, during } = {}) => {
    await move(a);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...a, button: 'left', modifiers, clickCount: 1 });
    for (let i = 1; i <= 6; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: a.x + (b.x - a.x) * i / 6, y: a.y + (b.y - a.y) * i / 6, button: 'left', buttons: 1, modifiers }); await sleep(20); }
    const seen = await during?.();
    if (!drop) await press('Escape');
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...b, button: 'left', modifiers, clickCount: 1 });
    await sleep(300);
    return seen;
  };
  const wheel = async (p, deltaY) => { await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...p, deltaX: 0, deltaY }); await sleep(150); };
  const make = (files) => run(async (files) => {
    const { api } = await import('/src/api.ts');
    for (const [path, text] of Object.entries(files)) await api.createNote(path, text);
    await ws.vault.refreshFiles();
  }, files);
  const readText = (path) => run(async (path) => (await import('/src/api.ts')).api.readNote(path), path);
  // Another program changed a file.
  const outside = (path, text) => run(async (path, text) => {
    const { api } = await import('/src/api.ts');
    await api.writeNote(path, text);
    await ws.vault.onChanged('modify', [path]);
  }, path, text);
  const menuItems = () => run(() => [...document.querySelectorAll('.menu .menu-item')].map((i) => i.textContent.trim()));
  const pick = async (title) => {
    const at = await run((title) => {
      const item = [...document.querySelectorAll('.menu .menu-item')].find((i) => i.textContent.trim().startsWith(title));
      if (!item) return null;
      const r = item.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, title);
    if (!at) throw new Error(`no menu item ${title} (${await menuItems()})`);
    await click(at);
    await sleep(300);
  };
  const oneTab = async (path) => {
    await run(async (path) => { for (const g of ws.groups().slice(1)) ws.closeTabs(g.tabs); ws.closeTabs(ws.activeGroup.tabs.slice(1)); if (path) await ws.open(path); }, path);
    await sleep(300);
  };
  await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });

  // ----- 1 -----
  await part('panes', async () => {
    await make({ 'TF/One.md': 'one\n', 'TF/Two.md': 'two\n', 'TF/Three.md': 'three\n', 'TF/Board.canvas': '{"nodes":[],"edges":[]}' });
    const split = async (paths, right) => {
      await oneTab();
      await run(async (paths, right) => {
        await ws.open(paths[0]);
        for (const path of paths.slice(1)) await ws.open(path, { where: 'tab' });
        await ws.open(right, { where: 'right' });
      }, paths, right);
      await sleep(500);
      await click('.workspace-tabs.mod-active .cm-content');
    };
    const state = () => run(() => ({
      active: ws.active.path ?? ws.active.viewFile,
      left: ws.groups()[0].tabs.map((t) => t.path ?? t.viewFile),
      // The pane whose element has the keyboard.
      typing: (() => { const at = document.activeElement?.closest('.workspace-tabs'); return at ? [...document.querySelectorAll('.workspace-tabs')].indexOf(at) : null; })(),
    }));
    const tab = (name) => run((name) => {
      const el = [...document.querySelectorAll('.mod-root .workspace-tab-header')].find((t) => t.textContent.includes(name));
      const r = el.getBoundingClientRect(), x = el.querySelector('.workspace-tab-header-inner-close-button').getBoundingClientRect();
      return { at: { x: r.x + 20, y: r.y + r.height / 2 }, close: { x: x.x + x.width / 2, y: x.y + x.height / 2 } };
    }, name);

    await split(['TF/One.md', 'TF/Two.md'], 'TF/Three.md');
    await clickWith((await tab('One')).close);
    let s = await state();
    check(s.active === 'TF/Three.md' && s.typing === 1 && !s.left.includes('TF/One.md'), `closing a tab in the other pane leaves this one active, with the keyboard (${JSON.stringify(s)})`);
    await type('Q');
    check((await run(() => ws.editors.doc('TF/Three.md').toString())).includes('Q') && await run(() => ws.active.path) === 'TF/Three.md', 'and what is typed goes into the active note');

    await split(['TF/One.md', 'TF/Two.md'], 'TF/Three.md');
    await clickWith((await tab('One')).at, { button: 'middle' });
    s = await state();
    check(s.active === 'TF/Three.md' && s.typing === 1 && !s.left.includes('TF/One.md'), `so does a middle click (${JSON.stringify(s)})`);

    await split(['TF/One.md', 'TF/Two.md'], 'TF/Three.md');
    const { at } = await tab('One');
    // Dragged over its own pane and dropped where it changes nothing.
    await drag(at, { x: at.x + 9, y: at.y + 2 });
    s = await state();
    check(s.active === 'TF/Two.md' && s.typing !== 1, `a tab pressed and let go where it was: the keyboard is not left in the other pane (${JSON.stringify(s)})`);

    await split(['TF/One.md', 'TF/Board.canvas'], 'TF/Three.md');
    await clickWith((await tab('Board')).at);
    await type('Z');
    s = await state();
    check(s.active === 'TF/Board.canvas' && !(await run(() => ws.editors.doc('TF/Three.md').toString())).includes('Z'), `a canvas chosen in the other pane: typing no longer reaches the note left behind (${JSON.stringify(s)})`);
  });

  // ----- 2 -----
  await part('a crowded tab strip', async () => {
    await oneTab();
    const names = Array.from({ length: 40 }, (_, i) => `TF/Tabs/Crowd ${i + 1}.md`);
    await make(Object.fromEntries(names.map((n) => [n, 'x\n'])));
    await run(async (names) => { for (const n of names) await ws.open(n, { where: 'tab' }); }, names);
    await sleep(700);
    const seen = () => run(() => {
      const row = document.querySelector('.mod-root .workspace-tab-header-container-inner').getBoundingClientRect(), t = document.querySelector('.mod-root .workspace-tab-header.is-active').getBoundingClientRect();
      return { name: ws.active.path, inside: t.left >= row.left - 1 && t.right <= row.right + 1 };
    });
    let s = await seen();
    check(s.name === names[39] && s.inside, `the 40th tab, just opened, is in view (${JSON.stringify(s)})`);
    await run(() => ws.gotoTab(1));
    await sleep(300);
    s = await seen();
    check(s.inside, 'so is the first, gone to by its number');
    const left = () => run(() => document.querySelector('.mod-root .workspace-tab-header-container-inner').scrollLeft);
    const before = await left();
    await wheel(await point('.mod-root .workspace-tab-header.is-active'), 300);
    check(await left() > before, `the wheel scrolls the tabs (${before} -> ${await left()})`);
    await run(() => ws.closeAll());
    await sleep(500);
  });

  // ----- 3 -----
  const field = '.search-view .search-input';
  const ask = async (query) => {
    await run(() => document.querySelector('.mod-left-split .workspace-tab-header[aria-label="Search"]').click());
    await sleep(100);
    await run((sel) => { const i = document.querySelector(sel); i.focus(); i.select(); }, field);
    await press('Backspace');
    await type(query);
    await sleep(400);
  };
  const results = () => run(() => ({
    count: document.querySelector('.search-results-count-label').textContent,
    files: [...document.querySelectorAll('.search-view .search-result')].map((g) => ({
      name: g.querySelector('.search-result-file-name').textContent,
      open: !g.querySelector('.search-result-file-matches')?.hidden,
      rows: g.querySelectorAll('.search-result-file-match').length,
      more: [...g.querySelectorAll('.search-result-more')].filter((m) => !m.hidden).map((m) => m.textContent)[0] ?? null,
    })),
    top: document.querySelector('.search-results').scrollTop,
  }));
  /** The stop the arrow keys are on, and whether it can be seen: the ring around it, and in the list's view. */
  const marked = () => run(() => {
    const all = [...document.querySelectorAll('.search-view :is(.search-result.has-focus > .search-result-file-title, .search-result-file-match.is-selected, .search-result-more.is-selected)')];
    if (!all.length) return { count: 0, text: '' };
    const r = all[0].getBoundingClientRect(), box = document.querySelector('.search-results').getBoundingClientRect();
    return { count: all.length, text: all[0].textContent, ring: r.height > 0 && getComputedStyle(all[0]).boxShadow.includes('inset'), inView: r.top >= box.top - 1 && r.bottom <= box.bottom + 1 };
  });
  const option = async (name) => {
    if (await run(() => document.querySelector('.search-settings').hidden)) await click('.search-view [aria-label="Search settings"]');
    await run((name) => { const row = [...document.querySelectorAll('.search-settings-row')].find((r) => r.textContent.includes(name)); row.querySelector('.checkbox-container').click(); }, name);
    await sleep(500);
  };
  const rowAt = (n, sel = '.search-result-file-match') => run((n, sel) => { const r = [...document.querySelectorAll(`.search-view ${sel}`)][n].getBoundingClientRect(); return { x: r.x + 40, y: r.y + r.height / 2 }; }, n, sel);
  const log = (n) => `# Log\n\n${Array.from({ length: n }, (_, i) => `Entry ${i + 1}: the quillwort in tray ${i + 1}.`).join('\n\n')}\n`;
  await part('search: every match', async () => {
    await oneTab();
    await make({ 'TF/Search/Log.md': log(300), 'TF/Search/Other.md': 'One quillwort.\n\nBefore it\nA quillwort here\nAfter it\n' });
    await ask('quillwort');
    let r = await results();
    check(r.count === '302 results' && r.files[0].rows === 5 && r.files[0].more === 'Show 295 more', `a note's first matches, and how many more there are (${JSON.stringify(r)})`);
    await click('.search-view .search-result-file-matches .search-result-more');
    await sleep(400);
    r = await results();
    check(r.files[0].rows === 205 && r.files[0].more === 'Show 95 more', `a click shows the next 200 (${r.files[0].rows} rows, ${r.files[0].more})`);
    await click('.search-view .search-results-result-count');
    await sleep(500);
    await pick('Copy search results');
    const copied = await run(() => navigator.clipboard.readText());
    check(copied.includes('Entry 300:') && copied.includes('A quillwort here'), `"Copy search results" copies all of them (${copied.split('\n').length} lines)`);
  });

  await part('search: follows the notes', async () => {
    await run(() => { document.querySelector('.search-results').scrollTop = 5000; });
    await sleep(100);
    const place = () => run(() => { const top = document.querySelector('.search-results').getBoundingClientRect().top; const row = [...document.querySelectorAll('.search-view .search-result-file-match')].find((m) => m.getBoundingClientRect().bottom > top); return row.textContent; });
    const before = await place();
    await outside('TF/Search/Other.md', 'One quillwort.\n\nBefore it\nA quillwort here\nAfter it\n\nAnother quillwort.\n');
    check(await until(async () => (await results()).count === '303 results', 80), `a note changed on disk is counted (${(await results()).count})`);
    const r = await results();
    check(await place() === before && r.files[0].rows === 205 && r.top > 1000, `the list keeps its place and what was opened (${before} / ${await place()}, ${r.files[0].rows} rows)`);
    // Typed in the editor, and saved.
    await run(() => ws.open('TF/Search/Other.md'));
    await sleep(300);
    await run(() => ws.view.dispatch({ selection: { anchor: 0 } }));
    await type('quillwort ');
    check(await until(async () => (await results()).count === '304 results', 100), `so is what is typed in a note (${(await results()).count})`);
    check(await run(() => ws.view.hasFocus), 'and the keyboard stays in the note');
    // Hidden, the search does nothing; shown again, it is right.
    await run(() => document.querySelector('.mod-left-split .workspace-tab-header[aria-label="Files"]').click());
    await outside('TF/Search/Log.md', log(300).replaceAll('quillwort', 'lichen'));
    await sleep(1500);
    await run(() => document.querySelector('.mod-left-split .workspace-tab-header[aria-label="Search"]').click());
    check(await until(async () => (await results()).files.length === 1, 60), `a search hidden meanwhile is read again when shown (${(await results()).count})`);
    await outside('TF/Search/Log.md', log(300));
    await until(async () => (await results()).files.length === 2, 80);
  });

  await part('search: context, folds and clicks', async () => {
    await ask('quillwort');
    await click('.search-view .search-result-file-matches .search-result-more');
    await sleep(400);
    await run(() => { document.querySelector('.search-results').scrollTop = 4000; });
    await sleep(100);
    const top = (await results()).top;
    const at = await run(() => { const box = document.querySelector('.search-results').getBoundingClientRect(); const row = [...document.querySelectorAll('.search-view .search-result-file-match')].find((m) => m.getBoundingClientRect().top > box.top + 100).getBoundingClientRect(); return { x: row.x + 40, y: row.y + row.height / 2 }; });
    const shown = () => run(() => [...document.querySelectorAll('.search-view .backlink-context-toggle')].filter((c) => c.offsetParent && getComputedStyle(c).visibility === 'visible' && +getComputedStyle(c).opacity > 0).length);
    await move({ x: 700, y: 990 });
    await sleep(100);
    const resting = await shown();
    await move(at);
    await sleep(100);
    check(resting === 0 && await shown() === 1, `the row under the pointer, and no other, shows its context button (${resting} -> ${await shown()})`);
    const chevron = await run(({ x, y }) => { const row = document.elementFromPoint(x, y).closest('.search-result-file-match'); const r = row.querySelector('.backlink-context-toggle').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, at);
    await click(chevron);
    await sleep(400);
    check(Math.abs((await results()).top - top) < 3 && await run(() => document.querySelectorAll('.search-view .backlink-context-toggle.is-expanded').length) === 1, `"Show more context" on a row opens that row, and the list stays where it is (${top} -> ${(await results()).top})`);

    await run(() => { document.querySelector('.search-results').scrollTop = 0; });
    await option('Collapse results');
    let r = await results();
    check(r.files.every((f) => !f.open), 'Collapse results folds every file');
    await click('.search-view .search-result:nth-child(2) .collapse-icon');
    await outside('TF/Search/Other.md', 'One quillwort.\n\nBefore it\nA quillwort here\nAfter it\n');
    await until(async () => (await results()).count === '302 results', 80);
    r = await results();
    check(r.count === '302 results' && r.files.at(-1).open && !r.files[0].open, `one opened since stays open when the results are read again (${JSON.stringify(r.files)})`);
    await option('Collapse results');

    await ask('quillwort'); // the first five of each again
    await oneTab('TF/One.md');
    const other = 5; // Other.md's first row, after Log's five
    await clickWith(await rowAt(other), { modifiers: 2 });
    let tabs = await run(() => ws.activeGroup.tabs.map((t) => t.path));
    check(tabs.length === 2 && tabs[0] === 'TF/One.md' && tabs.includes('TF/Search/Other.md'), `Ctrl+click on a match opens a new tab (${tabs})`);
    await oneTab('TF/One.md');
    await clickWith(await rowAt(1, '.search-result-file-title'), { button: 'middle' });
    tabs = await run(() => ws.activeGroup.tabs.map((t) => t.path));
    check(tabs.length === 2 && tabs.includes('TF/Search/Other.md'), `so does a middle click (${tabs})`);
    await oneTab('TF/One.md');
    await clickWith(await rowAt(other), { button: 'right' });
    let items = await menuItems();
    check(items.some((i) => i.startsWith('Open in new tab')) && items.some((i) => i.startsWith('Rename')) && !items.some((i) => i.startsWith('Delete')), `a right-click on a match gives the note's menu (${items})`);
    await press('Escape');
    await clickWith(await rowAt(1, '.search-result-file-title'), { button: 'right' });
    items = await menuItems();
    check(items.some((i) => i.startsWith('Delete')), 'on the file itself, with Delete');
    await press('Escape');
    // The one clicked is where the arrow keys go on from.
    await clickWith(await rowAt(other));
    await run((sel) => document.querySelector(sel).focus(), field);
    await press('ArrowDown');
    await press('Enter');
    await sleep(500);
    const line = await run(() => ({ path: ws.active.path, line: ws.view.state.doc.lineAt(ws.view.state.selection.main.head).text }));
    check(line.path === 'TF/Search/Other.md' && line.line === 'A quillwort here', `Down and Enter open the match after the one clicked (${JSON.stringify(line)})`);
    // The keyboard reaches "Show N more", and goes on in what it brings.
    await ask('quillwort');
    for (let i = 0; i < 7; i++) await press('ArrowDown');
    let stop = await marked();
    check(stop.text === 'Show 295 more' && stop.ring && stop.count === 1, `the arrow keys show where they are on "Show 295 more" (${JSON.stringify(stop)})`);
    await outside('TF/Search/Log.md', log(301));
    await until(async () => (await marked()).text !== 'Show 295 more', 40);
    stop = await marked();
    check(stop.text === 'Show 296 more' && stop.ring && stop.count === 1, `and still do when the results are read again (${JSON.stringify(stop)})`);
    await press('Enter');
    await sleep(400);
    check(await run(() => document.querySelector('.search-view .search-result-file-match.is-selected')?.textContent ?? '') .then((t) => t.startsWith('Entry 6:')), 'Enter on "Show 296 more" goes to the first match it brings');
    // Nothing left behind that row: the last match before it.
    await ask('quillwort');
    for (let i = 0; i < 7; i++) await press('ArrowDown');
    await outside('TF/Search/Log.md', log(4));
    await until(async () => (await results()).files[0].rows === 4, 80);
    stop = await marked();
    check(stop.text.startsWith('Entry 4:') && stop.ring && stop.count === 1, `when that row goes, the last match takes its place (${JSON.stringify(stop)})`);
    await outside('TF/Search/Log.md', log(300));
    // The row for more files, under the first fifty.
    const many = Array.from({ length: 60 }, (_, i) => `TF/Many/File ${String(i + 1).padStart(2, '0')}.md`);
    await make(Object.fromEntries(many.map((path) => [path, 'one saltmarsh\n'])));
    await ask('saltmarsh');
    await until(async () => (await results()).files.length === 50);
    await press('ArrowUp'); // from the field: the last stop
    stop = await marked();
    check(stop.text === 'Show 10 more' && stop.ring && stop.inView && stop.count === 1, `the same on the row for more files (${JSON.stringify(stop)})`);
    await outside('TF/Many/File 01.md', 'two saltmarsh, saltmarsh\n');
    await until(async () => (await results()).count === '61 results', 80);
    stop = await marked();
    check((await results()).count === '61 results' && stop.text === 'Show 10 more' && stop.ring && stop.count === 1, `also when a file changes (${(await results()).count}, ${JSON.stringify(stop)})`);
    await press('Enter');
    await until(async () => (await results()).files.length === 60);
    stop = await marked();
    check((await results()).files.length === 60 && stop.text.startsWith('File 51') && stop.inView, `and Enter goes to the first file it brings, in view (${JSON.stringify(stop)})`);
  });

  // ----- 4 -----
  await part('search: comparisons', async () => {
    await make({
      'TF/Compare/Low.md': '---\npriority: 2\ndue: 2026-12-30\n---\nbody\n',
      'TF/Compare/High.md': '---\npriority: 10\ndue: 2027-01-04\n---\nbody\n',
      'TF/Compare/Word.md': '---\npriority: high\n---\nbody\n',
    });
    const names = async (query) => { await ask(query); return (await results()).files.map((f) => f.name).join(); };
    check(await names('path:Compare [priority:>2]') === 'High', `[priority:>2] (${await names('path:Compare [priority:>2]')})`);
    check(await names('path:Compare [due:<2027-01-01]') === 'Low', '[due:<2027-01-01]');
    check(await names('path:Compare [priority:high]') === 'Word', 'a word is still looked for as text');
    await make({ 'TF/Compare/Quoted.md': '---\npriority: ">2"\n---\nbody\n' });
    check(await names('path:Compare [priority:">2"]') === 'Quoted', `[priority:">2"] looks for that text (${await names('path:Compare [priority:">2"]')})`);
    check(await names('path:Compare [priority:>2]') === 'High', 'and [priority:>2] does not find it');
  });

  // ----- 7 (before the restart, which empties the mock vault) -----
  const text = (id, x, y, value) => ({ id, type: 'text', x, y, width: 250, height: 60, text: value });
  const board = async (path) => JSON.parse(await readText(path));
  const card = (id) => run((id) => { const r = document.querySelector(`[data-node-id="${id}"]`).getBoundingClientRect(); return { x: r.x + 60, y: r.y + 14 }; }, id);
  await part('canvas: copies', async () => {
    await oneTab();
    const start = { nodes: [text('a', 0, 0, 'First'), text('b', 0, 120, 'Second')], edges: [{ id: 'e', fromNode: 'a', fromSide: 'bottom', toNode: 'b', toSide: 'top' }] };
    for (const [name, modifiers] of [['Ctrl', 2], ['Alt', 1]]) {
      const path = `TF/Copies ${name}.canvas`;
      await open(path, start, 900);
      const from = await card('a');
      const seen = await drag(from, { x: from.x + 300, y: from.y }, { modifiers, during: () => run(() => ({ copies: document.querySelectorAll('.canvas-node.is-copy').length, still: document.querySelector('[data-node-id="a"]').style.left })) });
      check(seen?.copies === 1 && seen.still === '0px', `${name}+drag: a copy moves and the card stays (${JSON.stringify(seen)})`);
      await sleep(1200);
      const saved = await board(path);
      const copy = saved.nodes.find((n) => n.id !== 'a' && n.id !== 'b');
      check(saved.nodes.length === 3 && saved.nodes[0].x === 0 && copy?.text === 'First' && copy.x > 100 && saved.edges.length === 1, `${name}+drag saves one card more (${JSON.stringify(saved.nodes.map((n) => [n.text, n.x]))})`);
      check(await run(() => document.querySelectorAll('.canvas-node.is-selected').length) === 1 && await run((id) => document.querySelector('.canvas-node.is-selected')?.dataset.nodeId === id, copy?.id), 'the copy is selected, and not opened for typing');
      await chord('z');
      await sleep(1200);
      check((await board(path)).nodes.length === 2, 'one undo takes it away');
    }
    // Both cards with the edge between them; Escape drops nothing.
    await open('TF/Copies both.canvas', start, 900);
    await chord('a');
    const from = await card('a');
    await drag(from, { x: from.x + 300, y: from.y }, { modifiers: 2, drop: false });
    check(await run(() => document.querySelectorAll('.canvas-node').length) === 2 && !await run(() => document.querySelector('.is-copy')), 'Escape during the drag leaves the board as it was');
    await chord('a');
    await drag(from, { x: from.x + 300, y: from.y }, { modifiers: 2 });
    await sleep(1200);
    const saved = await board('TF/Copies both.canvas');
    const ids = new Set(saved.nodes.map((n) => n.id)), fresh = saved.edges.find((e) => e.id !== 'e');
    check(saved.nodes.length === 4 && saved.edges.length === 2 && ids.has(fresh?.fromNode) && fresh.fromNode !== 'a' && fresh.toNode !== 'b', `two cards are copied with their edge (${saved.nodes.length} cards, ${saved.edges.length} edges)`);
    // Without a modifier a drag still moves.
    await open('TF/Copies none.canvas', start, 900);
    const plain = await card('b');
    await drag(plain, { x: plain.x + 300, y: plain.y });
    await sleep(1200);
    const moved = await board('TF/Copies none.canvas');
    check(moved.nodes.length === 2 && moved.nodes[1].x > 100, 'a plain drag still moves the card');
  });

  await part('canvas: Convert to file', async () => {
    const start = { nodes: [text('a', 0, 0, '# Launch: day one\n\nBody of the card.'), text('b', 0, 160, 'Second')], edges: [{ id: 'e', fromNode: 'a', toNode: 'b' }] };
    start.nodes[0].height = 120; start.nodes[0].custom = 'kept';
    await open('TF/Convert.canvas', start, 900);
    await clickWith(await card('a'), { button: 'right' });
    await pick('Convert to file');
    const box = () => run(() => ({ value: document.querySelector('.modal input')?.value ?? null, error: document.querySelector('.canvas-file-error')?.textContent ?? null }));
    check((await box()).value === 'Launch day one', `the name offered is the card's heading (${JSON.stringify(await box())})`);
    await run(() => document.querySelector('.modal input').select());
    await type('a/b');
    await press('Enter');
    await sleep(200);
    check((await box()).value === 'a/b' && /cannot contain/.test((await box()).error ?? ''), `a name that can't be used says so, and the dialog stays (${JSON.stringify(await box())})`);
    await run(() => document.querySelector('.modal input').select());
    await type('Launch day one');
    await press('Enter');
    await sleep(1500);
    const saved = await board('TF/Convert.canvas'), node = saved.nodes[0];
    check(node.type === 'file' && /(^|\/)Launch day one\.md$/.test(node.file ?? '') && !('text' in node) && node.id === 'a' && node.custom === 'kept' && node.height === 120 && saved.edges.length === 1, `the card shows the note, in its place (${JSON.stringify(node)})`);
    check(node.file && await readText(node.file) === '# Launch: day one\n\nBody of the card.', 'the note has the card\'s text');
    await chord('z');
    await sleep(1200);
    check((await board('TF/Convert.canvas')).nodes[0].text?.startsWith('# Launch'), 'undo brings the text card back');
    await clickWith(await card('a'), { button: 'right' });
    await pick('Convert to file');
    check((await box()).value === 'Launch day one 1', `a name already taken gets a number (${(await box()).value})`);
    await press('Escape');
    await sleep(400);
    check((await board('TF/Convert.canvas')).nodes[0].type === 'text', 'Escape leaves the card');
  });

  // ----- 6 -----
  await part('graph', async () => {
    await oneTab();
    await make({
      'TF/Graph/Alpha.md': 'See [[Plan.canvas]].\n', 'TF/Graph/Beta.md': 'beta\n', 'TF/Graph/Table.base': 'views:\n  - type: table\n    name: View\n', 'TF/Graph/Pic.svg': '<svg xmlns="http://www.w3.org/2000/svg"/>',
      'TF/Graph/Plan.canvas': JSON.stringify({ nodes: [{ id: 'f', type: 'file', file: 'TF/Graph/Alpha.md', x: 0, y: 0, width: 200, height: 200 }, text('t', 300, 0, 'To [[Beta]] and [[Nowhere at all]]')], edges: [] }),
    });
    const model = () => run(async () => {
      const { createGraphSource } = await import('/src/graph/source.ts');
      const { settings } = await import('/src/settings/store.ts');
      const source = createGraphSource(ws, false);
      const { model } = source.build({ ...settings.get('graph.json'), search: 'path:TF/Graph', showAttachments: false, hideUnresolved: false, showOrphans: true, showTags: false }, null, null, null);
      const of = (i) => model.nodes[i].label;
      return { nodes: model.nodes.map((n) => `${n.label}:${n.kind}`), links: model.links.map((l) => `${of(l.source)}>${of(l.target)}${l.both ? '<' : ''}`).sort() };
    });
    await run(async () => { await ws.vault.refreshLinks(); ws.openView('graph'); });
    await sleep(1500);
    let g = await model();
    const drawn = () => run(() => window.__graphProbe?.()?.links ?? null); // in the graph on screen
    const lines = await drawn();
    check(g.nodes.includes('Plan.canvas:note') && g.nodes.includes('Table.base:note') && !g.nodes.some((n) => n.startsWith('Pic')), `canvases and bases are drawn without Attachments, a picture is not (${g.nodes})`);
    check(JSON.stringify(g.links) === JSON.stringify(['Alpha>Plan.canvas<', 'Plan.canvas>Beta', 'Plan.canvas>Nowhere at all']), `a canvas's cards and text link (${g.links})`);
    await outside('TF/Graph/Plan.canvas', JSON.stringify({ nodes: [text('t', 300, 0, 'To [[Beta]]')], edges: [] }));
    check(await until(async () => (g = await model()).links.join() === 'Alpha>Plan.canvas,Plan.canvas>Beta', 80), `and follow the board as it changes (${g.links})`);
    check(await until(async () => await drawn() === lines - 1, 80), `so does the graph on screen (${lines} lines -> ${await drawn()})`);
  });

  // ----- 8 -----
  const shape = (id, type, x, y, extra = {}) => ({ id, type, x, y, width: 300, height: 200, angle: 0, strokeColor: '#1e1e1e', backgroundColor: '#ffc9c9', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 0, opacity: 100, groupIds: [], frameId: null, roundness: null, seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false, ...extra });
  const label = (id, containerId, x, y) => ({ ...shape(id, 'text', x, y), width: 60, height: 25, text: 'Label', originalText: 'Label', fontSize: 20, fontFamily: 1, textAlign: 'center', verticalAlign: 'middle', containerId, autoResize: true, lineHeight: 1.25 });
  await part('drawing', async () => {
    await oneTab();
    const source = JSON.stringify({ type: 'excalidraw', version: 2, source: 'https://excalidraw.com', elements: [
      shape('red', 'rectangle', 0, 0, { index: 'a0' }), shape('green', 'rectangle', 150, 100, { index: 'a1', backgroundColor: '#b2f2bb', boundElements: [{ id: 'tag', type: 'text' }] }),
      { ...label('tag', 'green', 270, 187), index: 'a2' }, shape('gone', 'rectangle', 0, 0, { index: 'a3', isDeleted: true }), shape('blue', 'ellipse', 300, 200, { index: 'a4', backgroundColor: '#a5d8ff' }), shape('far', 'rectangle', 1500, 0, { index: 'a5' }),
    ], appState: { gridSize: null, viewBackgroundColor: '#ffffff' }, files: {} }, null, 2);
    await open('TF/Order.excalidraw', source, 1200);
    const red = await run(() => { const v = document.querySelector('.drawing-view').getBoundingClientRect(), r = document.querySelector('.drawing-world [data-id="red"]').getBoundingClientRect(); return { left: r.left - v.left, x: r.x + 20, y: r.y + 12 }; });
    check(red.left >= 220, `the drawing is fitted beside the style panel (its left edge is at ${Math.round(red.left)}px)`);
    await click(red);
    const covered = await run(() => { const p = document.querySelector('.drawing-style').getBoundingClientRect(), r = document.querySelector('.drawing-world [data-id="red"]').getBoundingClientRect(); return !document.querySelector('.drawing-style').hidden && p.right > r.left; });
    check(!covered, 'the panel does not cover the shape selected');
    const drawn = () => run(() => [...document.querySelectorAll('.drawing-world svg > [data-id]')].map((n) => n.dataset.id).join());
    const saved = async () => { await sleep(1300); return JSON.parse(await readText('TF/Order.excalidraw')).elements; };
    const order = async (want, what) => {
      const list = await saved(), ids = list.map((e) => e.id).join(), shown = await drawn();
      check(ids === want && shown === want.replace('gone,', '').replace(',gone', ''), `${what} (file ${ids}, drawn ${shown})`);
      return list;
    };
    await coded(']', 'BracketRight', 2);
    await order('green,tag,red,gone,blue,far', 'Ctrl+] passes the next shape and its label');
    await coded('}', 'BracketRight', 10);
    const list = await order('green,tag,gone,blue,far,red', 'Ctrl+Shift+] brings it to the front');
    check(!('index' in list.at(-1)) && list.at(-1).version > 1 && list[0].index === 'a1' && list[0].version === 1, 'the moved record drops its old place, the others are as they were');
    await coded('[', 'BracketLeft', 2);
    await order('green,tag,gone,blue,red,far', 'Ctrl+[ sends it backward');
    await clickWith({ x: red.x, y: red.y }, { button: 'right' });
    await pick('Send to back');
    await order('red,green,tag,gone,blue,far', 'the menu sends it to the back');
    for (let i = 0; i < 4; i++) await chord('z');
    await sleep(1300);
    check(await readText('TF/Order.excalidraw') === source, 'undoing all of it gives the file back as it was read');
    check(await drawn() === 'red,green,tag,blue,far', `and draws it so (${await drawn()})`);
  });

  // ----- 5 -----
  // Where the keyboard is, what a key typed there does, and whether the opening dock was scrolled sideways.
  const keyboard = () => run((sel) => ({ search: document.activeElement === document.querySelector(sel), query: document.querySelector(sel).value, note: ws.view.state.doc.toString(), scrolled: document.querySelector('.mod-left-split').scrollLeft }), field);
  const typedInSearch = async (label) => {
    const from = await keyboard();
    check(from.search && from.scrolled === 0, `${label}, the keyboard is in the search field (${JSON.stringify({ ...from, note: undefined })})`);
    await type('q');
    const to = await keyboard();
    check(to.query.length === from.query.length + 1 && to.query.replace('q', '') === from.query.replace('q', '') && to.note === from.note, `and a key typed changes the query, not the note (${from.query} / ${to.query}, note ${to.note === from.note ? 'unchanged' : 'changed'})`);
  };
  const toggleLeft = async () => { await run(async () => (await import('/src/commands.ts')).commands.run('app:toggle-left-sidebar')); await sleep(400); };
  const reload = async () => {
    await run(() => { window.tfStale = true; });
    await send('Page.reload');
    for (let i = 0; i < 100 && !(await evaluate('!window.tfStale && !!window.ws?.vault?.path').catch(() => false)); i++) await sleep(50);
    await sleep(1500);
  };
  const closed = () => run(() => document.querySelector('.is-left-sidebar-collapsed') !== null);
  await part('a search from a closed sidebar', async () => {
    await oneTab();
    await open('TF/Keys.md', 'First line.\n\nA word about halyards, filed under #tfkeys here.\n');
    await ask('halyards');
    await toggleLeft();
    await run(() => ws.view.focus());
    check(await closed() && await run(() => ws.view.hasFocus), 'the sidebar is closed and the keyboard is in the note');
    await press('F', 10); // Ctrl+Shift
    check(!(await closed()), 'Ctrl+Shift+F opens it');
    await typedInSearch('Ctrl+Shift+F with the sidebar closed');
    await ask('halyards');
    await toggleLeft();
    await run(() => ws.view.focus());
    const asked = await run(() => Number(sessionStorage.getItem('grove.searchRequest')));
    await click('.cm-content .cm-tag');
    await sleep(500);
    const tag = await results();
    check(!(await closed()) && (await keyboard()).query === 'tag:#tfkeys' && tag.files.some((f) => f.name === 'Keys'), `a click on a tag opens it with the tag's notes (${JSON.stringify(tag.files.map((f) => f.name))})`);
    const now = await run(() => Number(sessionStorage.getItem('grove.searchRequest')));
    check(now === asked + 1, `in one search, the last query not run again (${asked} / ${now})`);
    await typedInSearch('and');
  });
  await part('a restart', async () => {
    // A word every mock vault has, whatever was made in this one.
    await oneTab();
    const { note, word } = await run(async () => {
      const { api } = await import('/src/api.ts');
      const note = ws.vault.notes.find((n) => !n.path.startsWith('TF/')).path;
      return { note, word: (await api.readNote(note)).match(/[a-z]{6,}/)[0] };
    });
    await run((note) => ws.open(note), note);
    await ask(word);
    await option('Show more context');
    const before = (await results()).count;
    await sleep(700);
    await reload();
    check(await until(() => run(() => document.querySelector('.search-view')?.offsetParent != null)), 'the search is still the view shown');
    await until(async () => (await results()).files.length > 0);
    const after = await run((sel) => ({ query: document.querySelector(sel).value, open: document.querySelectorAll('.search-view .backlink-context-toggle.is-expanded').length, typing: ws.view.hasFocus }), field);
    check(after.query === word && (await results()).count !== '' && after.open > 0, `with its query, results and options (${JSON.stringify(after)}, ${before} / ${(await results()).count})`);
    check(after.typing, 'and the keyboard is in the note');
    await chord('['); // nothing: the sidebar is closed by its command below
    await run(async () => (await import('/src/commands.ts')).commands.run('app:toggle-left-sidebar'));
    await sleep(700);
    const asked = await run(() => sessionStorage.getItem('grove.searchRequest'));
    await reload();
    check(await run(() => document.querySelector('.is-left-sidebar-collapsed') !== null), 'a left sidebar closed stays closed');
    // The number of the last search asked for is kept over a reload (searchRead.ts).
    const now = await run((sel) => ({ asked: sessionStorage.getItem('grove.searchRequest'), query: document.querySelector(sel).value, rows: document.querySelector('.search-results').childElementCount }), field);
    check(asked && now.asked === asked && now.query === word && now.rows === 0, `and its search is not run while it is closed (${asked} / ${JSON.stringify(now)})`);
    await run(async () => (await import('/src/commands.ts')).commands.run('app:toggle-left-sidebar'));
    await sleep(400);
    check(await until(async () => (await results()).files.length > 0), 'opened, it shows the results');
    check((await results()).count === before, `all of them (${(await results()).count} / ${before})`);
    check(await run(() => ws.view.hasFocus), 'and the keyboard is still in the note');

    // Search asked for while the app starts, its file list slow (S1208 TE holds commands until then): the layout comes back
    // first, a closed sidebar too, and the search opens it.
    await run(async () => (await import('/src/commands.ts')).commands.run('app:toggle-left-sidebar'));
    await sleep(700);
    const tabsBefore = await run(() => ws.tabs.map((t) => t.path));
    await run(() => { sessionStorage.setItem('grove-mock-list-wait', '600'); window.tfStale = true; });
    await send('Page.reload');
    check(await until(() => evaluate("!window.tfStale && !!window.ws && !!document.querySelector('.workspace-ribbon')").catch(() => false)), 'the page is starting');
    await sleep(150);
    check(await run(() => ws.vault.files.length) === 0, 'and has no file list yet');
    await press('F', 10); // Ctrl+Shift
    await sleep(2500);
    await run(() => sessionStorage.removeItem('grove-mock-list-wait'));
    const started = await run((sel) => ({ closed: document.querySelector('.is-left-sidebar-collapsed') !== null, query: document.querySelector(sel).value, tabs: ws.tabs.map((t) => t.path) }), field);
    // The count is there before the rows are read: a row with the word, on screen.
    check(await until(() => run((word) => [...document.querySelectorAll('.search-view .search-result-file-match')].some((el) => {
      const r = el.getBoundingClientRect(), box = document.querySelector('.search-results').getBoundingClientRect();
      return r.height > 0 && r.width > 0 && r.top >= box.top && r.bottom <= box.bottom && el.textContent.toLowerCase().includes(word);
    }), word)), 'a result with the word can be seen');
    check(!started.closed && started.query === word && (await results()).count === before, `Ctrl+Shift+F pressed then opens the search with its results (${JSON.stringify(started)}, ${(await results()).count})`);
    check(JSON.stringify(started.tabs) === JSON.stringify(tabsBefore), `and the tabs are back (${JSON.stringify(tabsBefore)})`);
    await typedInSearch('after such a start');

    // The place and zoom of a canvas and a drawing go with the tab, in the saved layout (the mock vault's files do not
    // outlive the page, so the tab is saved and loaded here).
    for (const [name, content, view] of [['Place.canvas', { nodes: [text('a', 0, 0, 'x'), text('b', 900, 700, 'y')], edges: [] }, '.canvas-view'], ['Place.excalidraw', { type: 'excalidraw', version: 2, elements: [shape('s', 'rectangle', 0, 0)], appState: {}, files: {} }, '.drawing-view']]) {
      await open(`TF/${name}`, content, 900);
      const at = await point(view);
      await wheel(at, 240);
      await sleep(300);
      const world = () => run((view) => document.querySelector(`${view} > :is(.canvas-world, .drawing-world)`).style.transform, view);
      const left = await world();
      const saved = await run(() => JSON.parse(JSON.stringify(ws.saveLayout())));
      await run(async (saved) => { ws.closeTabs(ws.layout.tabs()); await ws.restoreLayout(saved); }, saved);
      await sleep(1200);
      check(await world() === left, `${name} is where it was left (${left} / ${await world()})`);
    }
  });

  // Commands that put the keyboard in the file list: it has to be on screen first (review int2).
  const FILES = '.nav-files-container:not(.bookmarks-list)';
  const naming = () => run((files) => {
    const at = document.activeElement, r = at.getBoundingClientRect(), dock = document.querySelector('.mod-left-split').getBoundingClientRect();
    const seen = getComputedStyle(at).visibility === 'visible' && r.width > 0 && r.left >= dock.left && r.right <= dock.right + 1 && r.top >= dock.top && r.bottom <= dock.bottom;
    return { field: at.matches(`${files} .tree-item-inner[contenteditable="plaintext-only"]`) && seen, list: at.matches(files) && seen, text: at.matches('.tree-item-inner') ? at.textContent : null, view: ws.active.type ?? 'note', scrolled: document.querySelector('.mod-left-split').scrollLeft };
  }, FILES);
  const entryAt = (path) => run((path) => ws.vault.entry(path)?.is_dir ?? null, path);
  const noteText = () => run(() => ws.view.state.doc.toString());
  const palette = async (name) => {
    await chord('p');
    if (!(await until(() => run(() => document.activeElement?.classList.contains('prompt-input'))))) throw new Error('the command palette did not open');
    await type(name);
    await press('Enter');
    await sleep(500);
  };
  const named = async (label, was, name, path) => {
    const at = await naming();
    check(at.field && at.text === was && at.scrolled === 0 && !(await closed()), `${label}, the file list is shown and the keyboard is in the name (${JSON.stringify(at)})`);
    const before = await noteText();
    await type(name);
    await press('Enter');
    await sleep(500);
    const note = await noteText();
    check(await entryAt(path) !== null && note === before, `and the name typed goes to ${path}, not into the note (${await entryAt(path) !== null ? 'there' : 'missing'}, note ${note === before ? 'unchanged' : 'changed'})`);
  };
  await part('the file list from a closed sidebar', async () => {
    await oneTab();
    const first = await run(() => ws.vault.notes.find((n) => !n.path.startsWith('TF/')).path);
    await run((path) => ws.open(path), first);
    await sleep(900);
    if (await closed()) await toggleLeft();
    await click('.mod-left-split .workspace-tab-header[aria-label="Search"]');
    await toggleLeft();
    await run(() => ws.view.focus());
    await sleep(700); // the layout is saved a moment after it changes
    await reload();
    const restored = await run(() => ({ search: !!document.querySelector('.search-view'), files: !!document.querySelector('.nav-files-container'), note: ws.view.hasFocus, path: ws.active.path }));
    check(await closed() && restored.search && !restored.files && restored.note && restored.path === first, `a restart has the sidebar closed, on Search, and the keyboard in the note (${JSON.stringify(restored)})`);
    await palette('Create new folder');
    await named('"Files: Create new folder"', 'Untitled', 'Harbour', 'Harbour');
    check(await entryAt('Untitled') === null, 'and no "Untitled" is left');

    // The same item in the file list's own menu, chosen while the app starts: it is held until the sidebar is back,
    // closed and on Search. (A bookmarked folder had it too, until S1208 TG gave bookmarks their own menu.)
    await click('.mod-left-split .workspace-tab-header[aria-label="Search"]');
    await toggleLeft();
    await sleep(700);
    await run(() => { sessionStorage.setItem('grove-mock-list-wait', '1500'); window.tfStale = true; });
    await send('Page.reload');
    await until(() => evaluate("!window.tfStale && !!window.ws && !!document.querySelector('.workspace-ribbon')").catch(() => false));
    await sleep(150);
    await clickWith(FILES, { button: 'right' });
    await pick('New folder');
    check(await run(() => ws.vault.files.length) === 0, 'New folder is chosen before the file list is in');
    await sleep(3000);
    await run(() => sessionStorage.removeItem('grove-mock-list-wait'));
    await named('"New folder" chosen while the app starts', 'Untitled', 'Inner', 'Inner');

    // Two that did this already.
    await click('.mod-left-split .workspace-tab-header[aria-label="Search"]');
    await toggleLeft();
    await run(() => ws.view.focus());
    await palette('Show file explorer');
    const list = await naming();
    check(list.list && list.scrolled === 0 && !(await closed()), `"Files: Show file explorer" opens the list with the keyboard in it (${JSON.stringify(list)})`);
    await open('TF/Rename me.canvas', { nodes: [], edges: [] }, 900);
    await click('.mod-left-split .workspace-tab-header[aria-label="Search"]');
    await toggleLeft();
    await run(() => document.querySelector('.canvas-view').focus());
    await press('F2');
    await sleep(500);
    await named('F2 on a canvas', 'Rename me', 'Renamed', 'TF/Renamed.canvas');
  });

  if (failed.length) throw new Error(`${failed.length} check(s) failed`);
});
