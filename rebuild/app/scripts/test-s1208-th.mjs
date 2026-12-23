// S1208 TH: a real-app day on cf9a999f over tables, callouts, tasks and media, its fixes checked with
// real keys, clicks and right-clicks in headless Chromium against the mock vault.
//  1. In a table cell, Ctrl+L and the palette's line and block commands took the table apart, and Ctrl+D
//     deleted the row's line (a header's: the table was gone).
//  2. A right-click in a cell dropped its selection, so Cut and Copy had nothing, and the menu's Paste put
//     line breaks and pipes into the row.
//  3. "Sort by column" put 100 before 9.
//  4. Ctrl+L took a quoted or numbered task out of its quote or list ("> - [ ] a" became "- [ ] - [ ] a"),
//     and doubled a custom state's box; "- [/] a" was not drawn as a task.
//  5. A folded callout that was opened snapped shut when a task in it was ticked or its text edited, and a click
//     on a nested callout's text put the caret on another line.
//  6. "Insert horizontal rule" under a line made that line a heading; "Insert table" there is no table in Obsidian.
//  7. With a picture, a player or a PDF in the tab, F2 and the current-file commands were missing.
//  8. A rename left the links and embeds in tables ("[[Note\\|alias]]", "![[pic.png\\|40]]") at the old name, and
//     such an embed was drawn as a missing file.
//  9. A recording stopped, and lost its place, when its tab went behind another, or when its embed's line was
//     scrolled out of what is drawn. A picture tab went on showing a picture that had changed or gone on disk.
// And from review r1: a menu paste whose clipboard answers after its cell was left; a drag over a cell's text, and the
// table's "Edit this block" on hover; a nested callout's fold when the text above it changes; one recording embedded twice.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ run, send, open, click: clickAt, move, press, chord, check }) => {
  // With CHECK_SOFT=1 on old code, something to click may not be there: the check after it says so.
  const click = async (target, button) => { if (target) await clickAt(target, button); };
  await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  const typeKeys = async (text) => { for (const ch of text) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); } };
  const editor = () => run(() => { const v = ws.editors.viewOf(ws.activeGroup), s = v.state.selection.main; return { doc: v.state.doc.toString(), from: s.from, to: s.to, cell: document.activeElement?.closest('.cm-table-cell')?.textContent ?? null }; });
  const doc = async () => (await editor()).doc;
  const at = (needle, offset = 0) => run((needle, offset) => {
    const v = ws.editors.viewOf(ws.activeGroup), pos = v.state.doc.toString().indexOf(needle) + offset, c = v.coordsAtPos(pos);
    return { x: c.left + 1, y: (c.top + c.bottom) / 2 };
  }, needle, offset);
  // The middle of the first shown element of `selector` with `text`.
  const point = (selector, text = '') => run((selector, text) => {
    const el = [...document.querySelectorAll(selector)].find((e) => e.textContent.includes(text) && e.getBoundingClientRect().width > 0);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, selector, text);
  // Just right of character `offset` of a drawn text.
  const inText = (selector, text, offset) => run((selector, text, offset) => {
    const root = [...document.querySelectorAll(selector)].find((e) => e.textContent.includes(text));
    if (!root) return null;
    const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const i = walk.currentNode.data.indexOf(text);
      if (i < 0) continue;
      const range = document.createRange();
      range.setStart(walk.currentNode, i + offset);
      range.setEnd(walk.currentNode, i + offset + 1);
      const r = range.getBoundingClientRect();
      return { x: r.left + 1, y: r.top + r.height / 2 };
    }
    return null;
  }, selector, text, offset);
  const double = async (p) => {
    if (!p) return;
    await click(p);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...p, button: 'left', buttons: 1, clickCount: 2 });
    await sleep(100);
  };
  const choose = async (title) => { const p = await point('.menu .menu-item', title); if (p) await click(p); await sleep(200); return !!p; };
  const palette = async (name) => {
    await chord('p');
    await sleep(200);
    await send('Input.insertText', { text: name });
    await sleep(200);
    const listed = await run((name) => [...document.querySelectorAll('.prompt-results > *')].some((e) => e.textContent.includes(name)), name);
    await press(listed ? 'Enter' : 'Escape');
    await sleep(200);
    return listed;
  };

  // ---- 1. Commands on a whole line, from a table cell.
  const TABLE = 'Above\n\n| name | qty |\n| ---- | --- |\n| tea  | 9   |\n| milk | 100 |\n| rice | 10  |\n\nBelow\n';
  await open('TH/Cell.md', TABLE, 400);
  await click(await point('td', 'milk'));
  await chord('l');
  await sleep(150);
  check(await doc() === TABLE, `Ctrl+L in a table cell leaves the table whole (${JSON.stringify(await doc())})`);
  for (const name of ['Set as heading 2', 'Toggle bullet list', 'Insert callout', 'Insert table', 'Insert horizontal rule', 'Insert code block']) {
    const listed = await palette(name);
    check(!listed && await doc() === TABLE, `"${name}" is not offered in a table cell, and the note is as it was`);
  }
  await click(await point('td', 'milk'));
  await chord('d');
  await sleep(200);
  await typeKeys('oat');
  await sleep(200);
  check((await doc()).includes('| tea  | 9   |\n| oat') && (await doc()).includes('| rice | 10  |'), `Ctrl+D clears the cell, and typing goes on in it (${JSON.stringify(await doc())})`);
  await press('Escape');
  await click(await point('th', 'name'));
  await chord('d');
  await sleep(200);
  check(/\n\| +\| qty \|\n\| -+ \| --- \|\n/.test(await doc()), `Ctrl+D in the header clears that cell and keeps the table (${JSON.stringify(await doc())})`);
  await press('Escape');
  await open('TH/Rows.md', TABLE, 400);
  await click(await point('td', 'milk'));
  check(await palette('Move line up') && (await doc()).includes('| ---- | --- |\n| milk | 100 |\n| tea  | 9   |\n'), `"Move line up" in a cell moves its row (${JSON.stringify(await doc())})`);
  await click(await at('Below', 2));
  await chord('l');
  await sleep(100);
  check((await doc()).endsWith('\n\n- [ ] Below\n'), 'outside the table Ctrl+L works as before');

  // ---- 2. A right-click in a cell keeps the selection there, and its Paste stays in the cell.
  await open('TH/Menu.md', TABLE, 400);
  await double(await point('td', 'milk'));
  await click(await point('td', 'milk'), 'right');
  await sleep(100);
  let now = await editor();
  check(now.doc.slice(now.from, now.to) === 'milk', `a right-click on a word selected in a cell keeps it selected (${JSON.stringify(now.doc.slice(now.from, now.to))})`);
  await choose('Cut');
  check(/\| +\| 100 \|/.test(await doc()), `and Cut takes it out (${JSON.stringify(await doc())})`);
  await run(() => navigator.clipboard.writeText('one\ntwo | three'));
  const tea = await inText('td', 'tea', 2);
  await click(tea, 'right');
  await sleep(100);
  now = await editor();
  check(now.from === now.to && now.from === now.doc.indexOf('tea') + 2, `a right-click elsewhere puts the caret where it was pressed (${now.from})`);
  await choose('Paste');
  await sleep(300);
  check((await doc()).includes('| teone<br>two \\| threea'), `the menu's Paste puts lines and pipes into the cell as its text (${JSON.stringify(await doc())})`);
  await click(await point('td', 'rice'), 'right');
  await sleep(100);
  await choose('Select all');
  now = await editor();
  check(now.doc.slice(now.from, now.to) === 'rice', `the cell menu's Select all selects the cell's text (${JSON.stringify(now.doc.slice(now.from, now.to))})`);
  await press('Escape');

  // A paste whose clipboard answers late, its cell left by then: "milk" was selected, and "9" is shorter.
  await run(() => {
    window.__warned = [];
    const warn = console.warn;
    console.warn = (...args) => { __warned.push(args.map(String).join(' ')); warn(...args); };
    navigator.clipboard.readText = () => new Promise((resolve) => { window.__answer = resolve; });
  });
  for (const [where, leave] of [['another cell', () => point('td', '9')], ['the text under the table', () => at('Below', 2)]]) {
    await open(`TH/Late ${where}.md`, TABLE, 400);
    await double(await point('td', 'milk'));
    await click(await point('td', 'milk'), 'right');
    await sleep(100);
    await choose('Paste as plain text');
    await click(await leave());
    await sleep(100);
    const asked = await run(() => { const asked = !!window.__answer; __answer?.('late'); window.__answer = null; return asked; });
    await sleep(200);
    check(asked && await doc() === TABLE && await run(() => !__warned.length), `a paste answered after a click in ${where} changes nothing (${JSON.stringify(await doc())}, ${await run(() => __warned.join())})`);
    await typeKeys('7');
    await sleep(100);
    check(JSON.stringify((await doc()).replace('7', '')) === JSON.stringify(TABLE) || /\| (97|79) +\|/.test(await doc()), `and typing goes on in ${where} (${JSON.stringify(await doc())})`);
  }
  await run(() => { delete navigator.clipboard.readText; });

  // A drag over part of a cell's text, with the button held.
  await open('TH/Drag.md', TABLE.replace('| milk |', '| oat milk |'), 400);
  const [dragFrom, dragTo] = [await inText('td', 'oat milk', 0), await inText('td', 'oat milk', 4)];
  await move(dragFrom);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...dragFrom, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 5; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragFrom.x + (dragTo.x - dragFrom.x) * i / 5, y: dragFrom.y, button: 'left', buttons: 1 });
    await sleep(30);
  }
  now = await editor();
  const held = now.doc.slice(now.from, now.to);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...dragTo, button: 'left', clickCount: 1 });
  await move({ x: dragTo.x + 30, y: dragTo.y });
  now = await editor();
  check(held === 'oat ' && now.doc.slice(now.from, now.to) === 'oat ', `a drag over a cell's text selects it, and the release ends it (${JSON.stringify([held, now.doc.slice(now.from, now.to)])})`);
  const dragged = now.doc;
  await click(await inText('td', 'oat milk', 1), 'right');
  await sleep(100);
  await choose('Cut');
  check(/\| milk +\| 100 \|/.test(await doc()), `a right-click in it and Cut takes it out (${JSON.stringify(await doc())})`);
  await chord('z');
  await sleep(150);
  check(await doc() === dragged, `and one Ctrl+Z puts it back (${JSON.stringify(await doc())})`);
  await press('Escape');

  // The table's "Edit this block" shows on hover only, and works.
  const edit = () => run(() => { const e = document.querySelector('.cm-table-widget > .embed-actions'), r = e?.getBoundingClientRect(); return r && { opacity: getComputedStyle(e).opacity, x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await move(await at('Below', 2));
  await sleep(300);
  const unhovered = await edit();
  await move(await point('td', 'tea'));
  await sleep(300);
  const hovered = await edit();
  check(unhovered?.opacity === '0' && hovered?.opacity === '1', `"Edit this block" shows when the pointer is on the table, and not before (${unhovered?.opacity}, ${hovered?.opacity})`);
  await click(hovered);
  await sleep(200);
  check(await run(() => !document.querySelector('.cm-table-widget') && document.querySelector('.cm-content').textContent.includes('| ---- |')), 'and a click on it shows the source');

  // ---- 3. Sorting a column of numbers.
  await open('TH/Sort.md', TABLE, 400);
  await click(await point('td', '100'), 'right');
  await sleep(100);
  await choose('Sort by column (A to Z)');
  check((await doc()).includes('| tea  | 9   |\n| rice | 10  |\n| milk | 100 |\n'), `A to Z puts 9, 10, 100 in that order (${JSON.stringify(await doc())})`);
  await click(await point('td', '100'), 'right');
  await sleep(100);
  await choose('Sort by column (Z to A)');
  check((await doc()).includes('| milk | 100 |\n| rice | 10  |\n| tea  | 9   |\n'), 'and Z to A the other way');

  // ---- 4. Tasks.
  await open('TH/Tasks.md', 'Top\n\n- [ ] open\n- [x] done\n- [/] half\n1. [ ] numbered\n\n> - [ ] quoted\n', 400);
  const boxes = () => run(() => [...document.querySelectorAll('.cm-content .cm-task-checkbox')].map((b) => ({ checked: b.checked, struck: !!b.closest('.cm-line').querySelector('.cm-task-done') })));
  let drawn = await boxes();
  check(drawn.length === 5 && drawn[2]?.checked && !drawn[2].struck && drawn[1].struck, `a custom state is drawn as a ticked box, its text not struck (${JSON.stringify(drawn)})`);
  await click(await at('Top', 1));
  const half = await run(() => { const r = document.querySelectorAll('.cm-content .cm-task-checkbox')[2]?.getBoundingClientRect(); return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await click(half);
  await sleep(150);
  now = await editor();
  check(now.doc.includes('\n- [ ] half\n') && now.from === 1, `a click unticks it, the caret staying where it was (${JSON.stringify(now)})`);
  await chord('z');
  await sleep(100);
  check((await doc()).includes('\n- [/] half\n'), 'and one Ctrl+Z puts it back');
  for (const [needle, line] of [['half', '- [ ] half'], ['numbered', '1. [x] numbered'], ['quoted', '> - [x] quoted']]) {
    await click(await at(needle, 2));
    await chord('l');
    await sleep(100);
    check((await doc()).split('\n').includes(line), `Ctrl+L on "${needle}" gives "${line}" (${JSON.stringify(await doc())})`);
  }

  // ---- 5. Callouts.
  await open('TH/Callouts.md', 'Top\n\n> [!tip]- Folded\n> Body line\n> - [ ] task\n\n> [!note] Outer\n> outer text\n> > [!info]- Inner\n> > inner text\n> > - [ ] deep\n\nEnd\n', 400);
  await click(await at('Top', 1));
  const shut = () => run(() => [...document.querySelectorAll('.callout')].map((c) => c.classList.contains('is-collapsed')));
  await click(await point('.callout-title-inner', 'Folded'));
  await click(await point('.callout-title-inner', 'Inner'));
  await sleep(100);
  check(JSON.stringify(await shut()) === '[false,false,false]', `a click on a title opens it (${JSON.stringify(await shut())})`);
  for (const i of [0, 1]) {
    await click(await run((i) => { const r = document.querySelectorAll('.callout .cm-task-checkbox')[i]?.getBoundingClientRect(); return r && r.width && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, i));
    await sleep(200);
  }
  check((await doc()).includes('> - [x] task') && (await doc()).includes('> > - [x] deep') && JSON.stringify(await shut()) === '[false,false,false]', `ticking tasks in them leaves both open (${JSON.stringify(await shut())})`);
  await click(await inText('.callout .callout', 'inner text', 6));
  await sleep(150);
  now = await editor();
  check(now.from === now.to && now.from === now.doc.indexOf('inner text') + 6, `a click on a nested callout's text puts the caret there (${now.from}, ${now.doc.indexOf('inner text') + 6})`);
  await typeKeys('new ');
  await click(await at('Top', 1));
  await sleep(150);
  check((await doc()).includes('> > inner new text') && JSON.stringify(await shut()) === '[false,false,false]', `and an edit there leaves it open (${JSON.stringify(await shut())})`);
  await click(await inText('.callout', 'Body line', 5));
  await typeKeys('x');
  await click(await at('Top', 0));
  await press('Enter');
  await sleep(150);
  check((await doc()).includes('> Body xline') && JSON.stringify(await shut()) === '[false,false,false]', `as does an edit in the first, or above them (${JSON.stringify(await shut())})`);
  await click(await point('.callout-title-inner', 'Folded'));
  await sleep(100);
  check(JSON.stringify(await shut()) === '[true,false,false]', 'and a click on the title folds it again');

  // Two in one callout, the text above them edited: each keeps its own.
  await open('TH/Nested.md', 'Top\n\n> [!note] Outer\n> outer text\n>\n> > [!info]- Inner\n> > one\n>\n> > [!tip]- Other\n> > two\n\nEnd\n', 400);
  await click(await at('Top', 1));
  await click(await point('.callout-title-inner', 'Inner'));
  await sleep(100);
  const opened = JSON.stringify(await shut());
  await click(await inText('.callout', 'outer text', 5));
  await typeKeys(' much longer');
  await click(await at('Top', 1));
  await sleep(150);
  check(opened === '[false,false,true]' && (await doc()).includes('> outer much longer text') && JSON.stringify(await shut()) === opened, `text typed in a callout above the ones in it leaves each as it was (${opened}, ${JSON.stringify(await shut())})`);
  await click(await inText('.callout', 'much longer', 5));
  for (let i = 0; i < 5; i++) await press('Backspace');
  await click(await at('Top', 1));
  await sleep(150);
  check((await doc()).includes('> outer longer text') && JSON.stringify(await shut()) === opened, `and so does text deleted there (${JSON.stringify(await doc())}, ${JSON.stringify(await shut())})`);
  await run(() => { const v = ws.view, s = v.state.doc.toString(), from = s.indexOf('> > [!info]'); v.dispatch({ changes: { from, to: s.indexOf('> > [!tip]') } }); });
  await sleep(200);
  check(JSON.stringify(await shut()) === '[false,true]', `the open one deleted, the other stays folded (${JSON.stringify(await shut())})`);

  // ---- 6. Blocks inserted under a line of text.
  for (const [name, want] of [['Insert horizontal rule', 'One\n\n---\n\nTwo\n'], ['Insert table', 'One\n\n|  |  |\n| --- | --- |\n|  |  |\n\nTwo\n']]) {
    await open(`TH/${name}.md`, 'One\nTwo\n', 400);
    await click(await at('One', 2));
    await palette(name);
    await sleep(200);
    check((await doc()) === want && await run(() => !document.querySelector('.cm-content .cm-h')), `"${name}" keeps a blank line from the text around it (${JSON.stringify(await doc())})`);
  }

  // ---- 7. The current-file commands with a picture in the tab.
  await run(async () => {
    const canvas = new OffscreenCanvas(40, 30), g = canvas.getContext('2d');
    g.fillStyle = '#e83'; g.fillRect(0, 0, 40, 30);
    const { api } = await import('/src/api.ts');
    await api.writeFileBytes('TH/pic.png', new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()));
    await ws.vault.refreshFiles();
    await ws.open('TH/pic.png');
  });
  await sleep(400);
  await press('F2');
  await sleep(300);
  check(await run(() => document.activeElement?.closest('.nav-file-title')?.dataset.path === 'TH/pic.png'), 'F2 with a picture in the tab renames it in the file list');
  await chord('a');
  await typeKeys('photo');
  await press('Enter');
  await sleep(500);
  check(await run(() => ws.active.viewFile) === 'TH/photo.png', `and the tab follows (${await run(() => ws.active.viewFile)})`);
  await click('.workspace-tabs.mod-active .view-header [aria-label="More options"]');
  await sleep(100);
  check(await choose('Rename...') && await run(() => document.activeElement?.closest('.nav-file-title')?.dataset.path === 'TH/photo.png'), "the tab's More options has Rename too");
  await press('Escape');
  await run(() => document.activeElement?.blur());

  // ---- 8. A link and a sized embed in a table, whose pipe is escaped.
  await run(() => settings.set('app.json', 'alwaysUpdateLinks', true));
  const linked = 'Refs\n\n| pic | note |\n| --- | --- |\n| ![[photo.png\\|40]] | [[Bread\\|the bread]] |\n';
  await run(async () => { const { api } = await import('/src/api.ts'); await api.createNote('TH/Bread.md', 'Flour\n'); await ws.vault.refreshFiles(); });
  await open('TH/Refs.md', linked, 600);
  const pic = await run(() => { const img = document.querySelector('td .image-embed img'); return img && { w: Math.round(img.getBoundingClientRect().width), missing: document.querySelectorAll('td .mod-empty, td .is-unresolved').length }; });
  check(pic?.w === 40 && pic.missing === 0, `a sized picture and an aliased link in a table are drawn (${JSON.stringify(pic)})`);
  for (const [path, name] of [['TH/Bread.md', 'Loaf'], ['TH/photo.png', 'shot']]) {
    await run((path) => ws.open(path), path);
    await sleep(400);
    await press('F2');
    await sleep(300);
    await chord('a');
    await typeKeys(name);
    await press('Enter');
    await sleep(700);
  }
  const followed = await run(async () => (await ws.editors.text('TH/Refs.md')));
  check(followed.includes('| ![[shot.png\\|40]] | [[Loaf\\|the bread]] |'), `renaming them updates both (${JSON.stringify(followed)})`);
  await run(() => ws.open('TH/shot.png'));
  await sleep(300);
  await run(() => document.activeElement?.blur());
  check(await palette('Make a copy of the current file'), 'and the palette has "Make a copy of the current file"');
  await sleep(600);
  check(await run(() => ws.active.viewFile) === 'TH/shot 1.png', `which copies the picture (${await run(() => ws.active.viewFile)})`);

  // ---- 9. Players and pictures.
  const wav = await run(async () => {
    // Forty seconds of 8 kHz silence: PCM, 8 bit, mono.
    const n = 320000, wav = new DataView(new ArrayBuffer(44 + n)), put = (at, s) => [...s].forEach((c, i) => wav.setUint8(at + i, c.charCodeAt(0)));
    put(0, 'RIFF'); wav.setUint32(4, 36 + n, true); put(8, 'WAVEfmt '); wav.setUint32(16, 16, true); wav.setUint16(20, 1, true); wav.setUint16(22, 1, true);
    wav.setUint32(24, 8000, true); wav.setUint32(28, 8000, true); wav.setUint16(32, 1, true); wav.setUint16(34, 8, true); put(36, 'data'); wav.setUint32(40, n, true);
    new Uint8Array(wav.buffer, 44).fill(128);
    const { api } = await import('/src/api.ts');
    await api.writeFileBytes('TH/Talk.wav', new Uint8Array(wav.buffer));
    await ws.vault.refreshFiles();
    await ws.open('TH/Talk.wav');
    return true;
  });
  await sleep(600);
  const playButton = (selector) => run((selector) => { const r = document.querySelector(selector)?.getBoundingClientRect(); return r && { x: r.x + 28, y: r.y + r.height / 2 }; }, selector);
  await click(await playButton('.media-view audio'));
  await sleep(500);
  await run(() => { window.__player = document.querySelector('.media-view audio'); });
  const player = () => run(() => ({ playing: !__player.paused, at: __player.currentTime, src: !!__player.getAttribute('src') }));
  const started = await player();
  check(wav && started.playing && started.at > 0, `a click on a recording's play button plays it (${JSON.stringify(started)})`);
  await chord('t');
  await sleep(500);
  const behind = await player();
  check(await run(() => ws.active.type !== 'audio') && behind.playing && behind.at > started.at, `it plays on behind another tab (${JSON.stringify(behind)})`);
  await run(() => ws.cycleTab(-1));
  await sleep(300);
  check(await run(() => document.querySelector('.media-view audio') === __player && __player.getBoundingClientRect().height > 0) && (await player()).at > behind.at, 'and is there, at its place, when its tab comes back');
  await chord('w');
  await sleep(300);
  const closed = await player();
  check(!closed.playing && !closed.src, `and stops when its tab is closed (${JSON.stringify(closed)})`);

  await open('TH/Lecture.md', `Notes\n\n![[Talk.wav]]\n\n${'A line of notes.\n\n'.repeat(200)}End\n`, 800);
  await click(await playButton('.cm-content audio'));
  await sleep(400);
  await run(() => { window.__player = document.querySelector('.cm-content audio'); });
  const embedded = await player();
  // Typed above it first: its place moves.
  await click(await at('Notes', 5));
  await typeKeys(' today');
  await run(() => { ws.view.dispatch({ selection: { anchor: ws.view.state.doc.length }, scrollIntoView: true }); });
  await sleep(600);
  const away = await run(() => !document.querySelector('.cm-content audio'));
  const scrolled = await player();
  check(embedded.playing && away && scrolled.playing && scrolled.at > embedded.at, `an embedded recording plays on when its line is scrolled out of the drawn ones (${JSON.stringify({ embedded, away, scrolled })})`);
  await typeKeys('typed');
  await run(() => { ws.view.dispatch({ selection: { anchor: 0 }, scrollIntoView: true }); });
  await sleep(500);
  const again = await run(() => ({ same: document.querySelector('.cm-content audio') === __player, shown: __player.getBoundingClientRect().height > 0, count: document.querySelectorAll('audio').length }));
  check(again.same && again.shown && again.count === 1 && (await player()).playing, `and its controls are there again with it (${JSON.stringify(again)})`);
  await run(() => { ws.view.dispatch({ selection: { anchor: ws.view.state.doc.length }, scrollIntoView: true }); });
  await sleep(400);
  await run(() => { const at = ws.view.state.doc.toString().indexOf('![[Talk'); ws.view.dispatch({ changes: { from: at, to: at + 13, insert: '' } }); });
  await sleep(200);
  check(!(await player()).playing && await run(() => document.querySelectorAll('audio').length === 0), 'and it stops when its embed is taken out');

  // The same recording embedded twice, screens apart: each has its own player.
  const TWICE = `Top\n\n![[Talk.wav]]\n\n${'A line of notes.\n\n'.repeat(80)}Middle\n\n${'A line of notes.\n\n'.repeat(80)}![[Talk.wav]]\n\nEnd\n`;
  const show = async (needle) => { await run((needle) => { const v = ws.view, s = v.state.doc.toString(); v.dispatch({ selection: { anchor: needle === 'End' ? s.lastIndexOf('End') : s.indexOf(needle) }, scrollIntoView: true }); }, needle); await sleep(500); };
  // Each player's state, and whether it is the one drawn in the note now.
  const both = () => run(() => { const drawn = document.querySelector('.cm-content audio'), of = (el) => el && { playing: !el.paused, at: el.currentTime, drawn: el === drawn }; return { first: of(window.__first), second: of(window.__second), drawn: !!drawn, count: document.querySelectorAll('audio').length }; });
  const playTwice = async (name) => {
    await open(name, TWICE, 800);
    await run(() => { window.__first = window.__second = null; });
    await click(await playButton('.cm-content audio'));
    await sleep(300);
    await run(() => { window.__first = document.querySelector('.cm-content audio'); });
  };
  const drop = async (which) => { await run((which) => { const s = ws.view.state.doc.toString(), from = which === 'first' ? s.indexOf('![[Talk') : s.lastIndexOf('![[Talk'); ws.view.dispatch({ changes: { from, to: from + 13 } }); }, which); await sleep(300); };
  for (const [name, way] of [['by way of the middle', ['Middle', 'End']], ['straight', ['End']]]) {
    await playTwice(`TH/Twice ${name}.md`);
    for (const stop of way) await show(stop);
    const there = await both();
    check(there.first.playing && !there.first.drawn && there.drawn && there.count === 2, `${name} to the second embed of a recording: it has its own player, and the first plays on (${JSON.stringify(there)})`);
    for (const stop of [...way].reverse().slice(1)) await show(stop);
    await show('Top');
    const back = await both();
    check(back.first.playing && back.first.drawn && back.first.at > there.first.at && back.count === 1, `and back at the first, its controls are there with it (${JSON.stringify(back)})`);
  }
  await show('End');
  await click(await playButton('.cm-content audio'));
  await sleep(300);
  await run(() => { window.__second = document.querySelector('.cm-content audio'); });
  await show('Top');
  let two = await both();
  check(two.first.playing && two.first.drawn && two.second.playing && !two.second.drawn && two.count === 2, `both can play, each at its own embed (${JSON.stringify(two)})`);
  await drop('first');
  two = await both();
  check(!two.first.playing && two.second.playing && !two.drawn && two.count === 1, `the first taken out stops alone (${JSON.stringify(two)})`);
  await show('End');
  two = await both();
  check(two.second.playing && two.second.drawn && two.count === 1, `and the second is still at its place (${JSON.stringify(two)})`);
  await playTwice('TH/Twice again.md');
  await show('End');
  await drop('second');
  two = await both();
  check(two.first.playing && !two.first.drawn && two.count === 1, `the second taken out leaves the first playing (${JSON.stringify(two)})`);
  await show('Top');
  await drop('first');
  two = await both();
  check(!two.first.playing && two.count === 0, `and then the first stops with its own (${JSON.stringify(two)})`);

  await run(() => ws.open('TH/shot.png'));
  await sleep(300);
  await run(async () => {
    const canvas = new OffscreenCanvas(80, 20), g = canvas.getContext('2d');
    g.fillStyle = '#2c6'; g.fillRect(0, 0, 80, 20);
    const { api } = await import('/src/api.ts');
    await api.replaceFileBytes('TH/shot.png', new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()));
    ws.vault.written?.('TH/shot.png');
  });
  await sleep(800);
  check(await run(() => document.querySelector('.image-container img')?.naturalWidth) === 80, `a picture tab shows the picture as it is on disk now (${await run(() => document.querySelector('.image-container img')?.naturalWidth)})`);
  await run(() => ws.open('TH/Gone.png').catch(() => {}));
  await sleep(400);
  check(await run(() => ws.active.viewFile === 'TH/Gone.png' && /Gone\.png/.test(document.querySelector('.workspace-tabs.mod-active .image-container')?.textContent ?? '')), `a picture tab whose file is gone says so (${await run(() => document.querySelector('.workspace-tabs.mod-active .image-container')?.textContent)})`);
});
