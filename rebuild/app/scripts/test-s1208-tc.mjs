// S1208 TC: a real-app day on Properties, find and replace, tabs and restored layouts, with real keys and clicks
// against the in-memory mock vault.
//
// 1. A property still being typed was lost when a key (Ctrl+Tab, Ctrl+W) put another note in the pane. It is now
//    written to its own note first, and never to the note that comes next.
// 2. A property written on leaving its field took the focus back: the quick switcher opened by Ctrl+O got no keys (a
//    number field took them and was blanked), and Tab or a click on the next field bounced back.
// 3. "Status" added beside "status" made a frontmatter Grove cannot edit, so the whole block turned into YAML.
// 4. Ctrl+Z on a property's row did nothing.
// 5. Undo close tab reopened a board that was renamed or deleted as an empty, editable board under its old name.
// 6. "Link with tab..." was lost when the layout was restored.
// 7. Find showed nothing for a match in a table, in Properties, in a callout or in a link's hidden target.
// 8. After a click on the regular expression toggle, Ctrl+H replaced the pattern with the matched text.
// 9. A Markdown link in angle brackets opened an empty new note named "<...>", and a rename missed it, as it missed one
//    to a name with parentheses or one with a title.
// 10. The search view said "0 results" over the files a file: or path: search listed, and "No matches found." for a
//     regular expression that is not one.
// 11. The right sidebar's icons ran under the window's own buttons: minimize lay over Calendar.
// 12. File recovery opened on the first note by path, not the open one, once more than 40 notes had snapshots.
// 13. A sound or video file ended WebKitGTK's page where GStreamer has no audio output; links in angle brackets now
//     reach the same player (review r1). No player is made where the page cannot play WAV.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, chord, click }) => {
  const failed = [];
  const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); if (!ok) failed.push(label); };
  const until = async (test, tries = 60) => { for (let i = 0; i < tries; i++) { if (await test()) return true; await sleep(50); } return false; };
  const type = async (text) => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
    await sleep(150);
  };
  const disk = (path) => run(async (path) => (await import('/src/api.ts')).api.readNote(path), path);
  const saved = async (path, text) => { await until(async () => (await disk(path)).includes(text), 40); return (await disk(path)).split('\n---')[0]; };
  const openNote = async (path, where) => { await run(async (path, where) => { await ws.open(path, where ? { where } : {}); }, path, where ?? null); await sleep(250); };
  const FIELD = (key, part = 'value') => `.cm-editor .properties [data-key="${key}"] [data-part="${part}"]`;
  const focusAt = () => run(() => { const a = document.activeElement; return { key: a?.closest('.property')?.dataset.key ?? null, part: a?.dataset?.part ?? null, prompt: !!a?.closest('.prompt'), tag: a?.tagName ?? null }; });
  // A click in the field, then the whole value typed over.
  const typeOver = async (key, text) => { await click(FIELD(key)); await chord('a'); await type(text); };
  const NOTE = (status, body) => `---\nstatus: ${status}\nrating: 5\ntags:\n  - one\n---\n${body}\n`;
  const reset = async () => {
    await run(async (a, b) => {
      const { api } = await import('/src/api.ts');
      for (const [path, text] of [['TC/A.md', a], ['TC/B.md', b]]) {
        if (ws.vault.hasNote(path)) await api.writeNote(path, text); else await api.createNote(path, text);
      }
      await ws.vault.refreshFiles();
    }, NOTE('todo', 'Note A.'), NOTE('blocked', 'Note B.'));
  };
  await reset();
  // One part that cannot go on (old code) does not stop the ones after it.
  const part = async (name, body) => {
    console.log(`-- ${name}`);
    try { await body(); } catch (err) { check(false, `${name}: could not go on (${String(err?.message ?? err).match(/description\":\"([^\\]*)/)?.[1] ?? err})`); }
    await run(() => document.querySelectorAll('.modal-container').forEach((m) => m.remove()));
  };

  await part('1. a draft goes to its own note', async () => {
    await openNote('TC/B.md');
    await openNote('TC/A.md', 'tab');
    await typeOver('status', 'paused');
    await chord('Tab');
    await until(() => run(() => ws.active.path === 'TC/B.md'));
    let a = await saved('TC/A.md', 'paused'), b = await disk('TC/B.md');
    check(a.includes('status: paused'), `Ctrl+Tab keeps the value being typed (${JSON.stringify(a)})`);
    check(b.includes('status: blocked'), 'and does not write it into the note that comes next');
    await run(() => ws.activate(ws.tabs.find((t) => t.path === 'TC/A.md'))); await sleep(250);
    await click(FIELD('tags', 'add'));
    await type('two');
    await chord('w');
    await until(() => run(() => ws.active.path === 'TC/B.md'));
    a = await saved('TC/A.md', '- two'); b = await disk('TC/B.md');
    check(a.includes('  - one\n  - two') && !b.includes('two'), `Ctrl+W keeps the list item being typed, in its own note (${JSON.stringify(a)})`);
  });

  await part('2. leaving a field leaves the focus where it goes', async () => {
    await openNote('TC/A.md');
    await typeOver('status', 'opened');
    await chord('o');
    await sleep(200);
    await type('zq');
    check((await focusAt()).prompt && await run(() => document.querySelector('.prompt input')?.value === 'zq'), `Ctrl+O from a text value: the switcher has the keys (${JSON.stringify(await focusAt())})`);
    await press('Escape'); await sleep(250);
    check((await saved('TC/A.md', 'opened')).includes('status: opened'), 'and the value is written');
    await run(() => { document.querySelector('.modal-container')?.remove(); });
    await typeOver('rating', '7');
    await chord('o');
    await sleep(200);
    await type('zq');
    check((await focusAt()).prompt, `Ctrl+O from a number: the switcher has the keys (${JSON.stringify(await focusAt())})`);
    await press('Escape'); await sleep(250);
    check((await saved('TC/A.md', 'rating: 7')).includes('rating: 7'), 'and the number is written, not blanked by them');
    await run(() => { document.querySelector('.modal-container')?.remove(); });

    await typeOver('status', 'tabbed');
    await press('Tab');
    await sleep(150);
    check((await focusAt()).key === 'rating', `Tab goes on to the next property (${JSON.stringify(await focusAt())})`);
    await typeOver('status', 'clicked');
    await click(FIELD('rating'));
    await sleep(150);
    check((await focusAt()).key === 'rating' && (await focusAt()).part === 'value', `a click on the next field stays there (${JSON.stringify(await focusAt())})`);
    await typeOver('status', 'entered');
    await press('Enter');
    await sleep(150);
    check((await focusAt()).key === 'status' && (await focusAt()).part === 'row', `Enter goes to the value's row (${JSON.stringify(await focusAt())})`);
  });

  await part('4. undo on the row', async () => {
    await saved('TC/A.md', 'entered');
    await chord('z');
    check((await saved('TC/A.md', 'clicked')).includes('status: clicked'), 'Ctrl+Z on the row undoes the change');

    await typeOver('rating', '9');
    await press('Enter');
    await sleep(150);
    check((await saved('TC/A.md', 'rating: 9')).includes('rating: 9') && (await focusAt()).key === 'rating', `Enter in a number writes it and stays on the property (${JSON.stringify(await focusAt())})`);
  });

  await part('4b. undo after an item\'s x, which leaves the focus in the empty new-item field', async () => {
    const items = await saved('TC/A.md', '- two');
    await click('.cm-editor .properties [data-key="tags"] .property-pill-remove');
    await until(async () => !(await disk('TC/A.md')).includes('- one'), 40);
    const removed = await disk('TC/A.md');
    await chord('z');
    check(!removed.includes('- one') && (await saved('TC/A.md', '- one')) === items, `Ctrl+Z after removing a list item brings it back (${JSON.stringify(await focusAt())})`);
  });

  await part('3. names ignore case', async () => {
    await click('.cm-editor .properties-add');
    await type('Status');
    await press('Enter');
    await sleep(300);
    check(await run(() => document.querySelectorAll('.cm-editor .properties .property').length === 3), 'adding "Status" to a note with "status" keeps the block');
    check((await focusAt()).key === 'status', `and goes to the property there is (${JSON.stringify(await focusAt())})`);
    await press('Escape');
    await click(FIELD('rating', 'key'));
    await chord('a');
    await type('STATUS');
    await press('Enter');
    await sleep(300);
    check(!(await run(() => ws.view.state.doc.toString())).includes('STATUS'), 'nor can another property be renamed to it');
  });

  await part('5. closed boards follow their files', async () => {
    const BOARD = JSON.stringify({ nodes: [{ id: 'n', type: 'text', text: 'Kept card', x: 0, y: 0, width: 200, height: 80 }], edges: [] }, null, '\t');
    await run(async (board) => {
      const { api } = await import('/src/api.ts');
      await api.createNote('TC/Board.canvas', board); await ws.vault.refreshFiles();
      await ws.open('TC/Board.canvas', { where: 'tab' });
    }, BOARD);
    await until(() => run(() => !!document.querySelector('.canvas-node')));
    await run(() => ws.closeTab(ws.active));
    check(await until(() => run(() => !ws.layout.tabs().some((t) => t.type === 'canvas'))), `the board's tab is closed (${await run(() => `${document.activeElement?.className} ${ws.layout.tabs().map((t) => t.viewFile ?? t.path)}`)})`);
    await run(async () => { await (await import('/src/fileOps.ts')).renameFile(ws, 'TC/Board.canvas', 'Moved'); });
    await run(() => ws.undoCloseTab());
    check(await until(() => run(() => ws.active.viewFile === 'TC/Moved.canvas' && document.querySelector('.canvas-node')?.textContent.includes('Kept card'))), `Undo close tab opens the renamed board (${await run(() => ws.active.viewFile ?? ws.active.path)})`);
    check(await run(async () => {
      // Gone from the vault while its tab is closed, as after a delete outside Grove.
      const tab = ws.active, all = ws.vault.files;
      ws.closeTab(tab);
      ws.vault.files = all.filter((f) => f.path !== 'TC/Moved.canvas');
      await ws.undoCloseTab();
      const back = ws.active.viewFile;
      ws.vault.files = all;
      return back !== 'TC/Moved.canvas';
    }), 'Undo close tab does not open a board that is gone');
    await openNote('TC/Moved.canvas');
    await openNote('TC/A.md');
    await run(async () => { await (await import('/src/fileOps.ts')).deleteFile(ws, 'TC/Moved.canvas', { confirmed: true }); });
    await sleep(200);
    check(await run(() => !ws.active.back.some((e) => e.includes('Moved.canvas'))), 'a deleted board leaves the Back history');
    check(await run(() => ws.restoreLayout({ v: 1, active: 0, root: { type: 'group', active: 1, tabs: [
      { path: 'TC/A.md', mode: 'live', pinned: false, back: [], forward: [] },
      { path: null, type: 'canvas', file: 'TC/Moved.canvas', mode: 'live', pinned: false, back: [], forward: [] }] } }).then(() => ws.tabs.length === 1 && ws.active.path === 'TC/A.md')), 'a restored layout drops a board whose file is gone');
  });

  await part('5b. Back and Forward pass over a file taken away outside Grove', async () => {
    const remove = async (path) => { await run(async (path) => { await (await import('/src/api.ts')).api.deletePath(path); await ws.vault.refreshFiles(); }, path); await sleep(150); };
    const here = () => run(() => ws.active.viewFile ?? ws.active.path);
    const caret = (at) => run((at) => ws.view.dispatch({ selection: { anchor: at } }), at);
    await run(async (board) => { const { api } = await import('/src/api.ts'); await api.createNote('TC/Ext.canvas', board); await api.createNote('TC/Ext2.canvas', board);
      for (const n of [1, 2, 3]) await api.createNote(`TC/Step ${n}.md`, `Step number ${n}, with some text.\n`); await ws.vault.refreshFiles(); }, '{"nodes":[],"edges":[]}');
    await run(() => ws.newTab()); await sleep(100);
    await openNote('TC/Step 1.md'); await caret(5);
    await openNote('TC/Ext.canvas'); await openNote('TC/Step 2.md'); await caret(9); await openNote('TC/Step 3.md');
    await remove('TC/Ext.canvas');
    const walked = [];
    for (const dir of [-1, -1, 1, 1]) { await run((dir) => ws.travel(dir), dir); await sleep(200); walked.push(`${await here()}@${await run(() => ws.view.state.selection.main.head)}`); }
    check(walked[0] === 'TC/Step 2.md@9' && walked[1] === 'TC/Step 1.md@5' && walked[2].startsWith('TC/Step 2.md') && walked[3].startsWith('TC/Step 3.md'), `the removed board is passed over both ways, and each note has its own caret (${walked.join(', ')})`);
    // Now one that Back crossed while it was there, and that goes while it is ahead.
    await run(async (board) => { const { api } = await import('/src/api.ts'); await api.createNote('TC/Ext3.canvas', board); await ws.vault.refreshFiles(); }, '{"nodes":[],"edges":[]}');
    await openNote('TC/Ext3.canvas'); await openNote('TC/Step 2.md'); await caret(4);
    const crossed = [];
    for (let i = 0; i < 2; i++) { await run(() => ws.travel(-1)); await sleep(250); crossed.push(await here()); }
    await remove('TC/Ext3.canvas');
    await run(() => ws.travel(1)); await sleep(250);
    check(crossed.join() === 'TC/Ext3.canvas,TC/Step 3.md' && await here() === 'TC/Step 2.md' && await run(() => ws.view.state.selection.main.head) === 4, `a board that goes while it is ahead is passed over by Forward, and the note after it has its caret (${crossed.join(', ')}, ${await here()}@${await run(() => ws.view.state.selection.main.head)})`);
    await openNote('TC/Step 3.md');
    await openNote('TC/Ext2.canvas');
    await remove('TC/Ext2.canvas');
    check(await here() === 'TC/Ext2.canvas', 'a board still on screen when its file goes is left alone');
    await openNote('TC/Step 1.md');
    await run(() => ws.travel(-1)); await sleep(200);
    check(await here() === 'TC/Step 3.md', `and is not gone back to (${await here()})`);
    await run(() => ws.closeTab(ws.active)); await sleep(150);
    // Back in a pane that no longer has the focus (it moved while the step loaded): the step's own caret, not the note's last one.
    await run(() => ws.newTab()); await sleep(100);
    for (const [n, at] of [[1, 5], [2, 0], [1, 12], [2, 0]]) { await openNote(`TC/Step ${n}.md`); await caret(at); }
    for (let i = 0; i < 2; i++) { await run(() => ws.travel(-1)); await sleep(200); }
    await run(() => { window.paneA = ws.activeGroup; ws.split(ws.active, 'right'); }); await sleep(250);
    await openNote('TC/A.md');
    const other = await run(async () => {
      const a = window.paneA, b = ws.activeGroup;
      ws.view.focus();
      await ws.travel(-1, a);
      await new Promise((r) => setTimeout(r, 250));
      const seen = { a: a.active.path, caret: ws.editors.viewOf(a).state.selection.main.head, b: b.active.path, active: ws.activeGroup === b && a !== b, focus: ws.editors.viewOf(b).hasFocus };
      ws.closeTabs([...b.tabs, a.active]);
      return seen;
    });
    await sleep(250);
    check(JSON.stringify(other) === JSON.stringify({ a: 'TC/Step 1.md', caret: 5, b: 'TC/A.md', active: true, focus: true }), `a step in a pane without the focus has its own caret, and the focus stays (${JSON.stringify(other)})`);
  });

  await part('6. linked tabs', async () => {
    await run(async () => { ws.split(ws.active, 'right'); await new Promise((r) => setTimeout(r, 200)); const [l, r] = ws.layout.tabs(); ws.setLink(r, l); });
    await run(async () => { await ws.restoreLayout(JSON.parse(JSON.stringify(ws.saveLayout()))); });
    await openNote('TC/B.md');
    check(await until(() => run(() => ws.layout.tabs().length === 2 && ws.layout.tabs().every((t) => t.path === 'TC/B.md'))), `linked tabs stay linked in a restored layout (${await run(() => ws.layout.tabs().map((t) => t.path).join(', '))})`);
    await run(() => ws.closeTab(ws.active)); await sleep(200);
  });

  await part('7. find shows matches in drawn blocks', async () => {
    const LONG = Array.from({ length: 60 }, (_, i) => `| row ${i} | ${i === 55 ? 'alpha' : 'x'} |`).join('\n');
    await run(async (text) => { const { api } = await import('/src/api.ts'); await api.createNote('TC/Find.md', text); await ws.vault.refreshFiles(); },
      `---\nstatus: alpha\n---\nFirst alpha.\n\n| Name | Value |\n| --- | --- |\n| alpha | one |\n\n> [!note] alpha callout\n> body\n\nSee [[Target alpha|a cousin idea]].\n\n2026-01-02 and 2026-03-04\n\n| N | V |\n| --- | --- |\n${LONG}\n`);
    await openNote('TC/Find.md');
    await run(() => { ws.view.dispatch({ selection: { anchor: ws.view.state.doc.toString().indexOf('First') } }); ws.view.focus(); });
    await chord('f');
    await until(() => run(() => !!document.querySelector('.cm-search [name=search]')));
    await type('alpha');
    const marks = () => run(() => {
      const text = (r) => { const range = document.createRange(); range.setStart(r.startContainer, r.startOffset); range.setEnd(r.endContainer, r.endOffset); return range; };
      const place = (r) => [['td', 'cell'], ['.callout', 'callout'], ['.properties', 'properties']].find(([sel]) => r.startContainer.parentElement.closest(sel))?.[1] ?? '?';
      const at = (name) => [...(CSS.highlights?.get(name) ?? [])].map((r) => `${text(r).toString()} in ${place(r)}`);
      const first = [...(CSS.highlights?.get('grove-find-current') ?? [])][0];
      const now = first && text(first);
      const pane = document.querySelector('.cm-editor').closest('.view-content').getBoundingClientRect(), rect = now?.getBoundingClientRect();
      return { all: at('grove-find'), current: at('grove-find-current'), seen: !!rect && rect.top >= pane.top && rect.bottom <= pane.bottom,
        line: document.querySelector('.cm-searchMatch-selected')?.closest('.cm-line')?.textContent ?? null, count: document.querySelector('.cm-search-count')?.textContent };
    });
    let m = await marks();
    check(m.line === 'First alpha.' && ['cell', 'callout', 'properties'].every((where) => m.all.includes(`alpha in ${where}`)), `matches in the table, callout and Properties are marked (${JSON.stringify(m)})`);
    await press('Enter'); await sleep(200); m = await marks();
    check(m.current.join() === 'alpha in cell', `the table's match is marked as the current one (${JSON.stringify(m)})`);
    await press('Enter'); await sleep(200); m = await marks();
    check(m.line?.includes('alpha callout'), `the callout opens on its match (${JSON.stringify(m)})`);
    await press('Enter'); await sleep(200); m = await marks();
    check(m.line?.includes('Target alpha'), `a link opens on a match in its hidden target (${JSON.stringify(m)})`);
    await press('Enter'); await sleep(500); m = await marks();
    check(m.current.join() === 'alpha in cell' && m.seen, `a match far down a long table is scrolled into view (${JSON.stringify(m)})`);
  });

  // What is marked as current is what Replace edits: its text and its place, or, when the match is in text the block
  // does not show, the cell, property or block that holds it.
  const agrees = () => run(() => {
    const sel = ws.view.state.selection.main, doc = ws.view.state.doc.toString();
    const mark = [...(CSS.highlights?.get('grove-find-current') ?? [])][0], box = document.querySelector('.is-find-current');
    const hit = doc.slice(sel.from, sel.to);
    const holds = (el) => {
      const cell = el.closest('[data-offset]');
      if (cell) { const base = ws.view.posAtDOM(cell.closest('.cm-table-widget')); return base + +cell.dataset.offset <= sel.from && sel.to <= base + +cell.dataset.end; }
      const key = el.closest('.property')?.dataset.key;
      return key ? doc.slice(0, sel.from).split('\n').findLast((l) => /^\S+:/.test(l) || l.startsWith('---')).startsWith(key) || doc.slice(sel.from).startsWith(key) : !!el.closest('.cm-table-widget');
    };
    if (mark) { const range = document.createRange(); range.setStart(mark.startContainer, mark.startOffset); range.setEnd(mark.endContainer, mark.endOffset); return { ok: !box && range.toString() === hit && holds(mark.startContainer.parentElement), how: 'text', hit, shown: range.toString() }; }
    if (box) return { ok: holds(box), how: 'outline', hit, shown: box.textContent };
    const line = document.querySelector('.cm-searchMatch-selected')?.textContent;
    return { ok: line === hit, how: 'line', hit, shown: line ?? null };
  });
  const findIn = async (path, text, pattern, regex = false) => {
    await run(async (path, text) => { const { api } = await import('/src/api.ts'); await api.createNote(path, text); await ws.vault.refreshFiles(); }, path, text);
    await openNote(path);
    await run(() => { ws.view.dispatch({ selection: { anchor: 0 } }); ws.view.focus(); });
    await chord('f');
    await until(() => run(() => !!document.querySelector('.cm-search [name=search]')));
    await chord('a'); await press('Backspace');
    if (await run(() => document.querySelector('.cm-search input[name=re]').checked) !== regex) await click('.cm-search .cm-search-option:nth-of-type(2)');
    await type(pattern);
  };
  const walk = async () => {
    const n = await run(() => +document.querySelector('.cm-search-count').textContent.split(' / ')[1]);
    const seen = [];
    for (let i = 0; i < n; i++) { seen.push(await agrees()); await press('Enter'); await sleep(120); }
    return seen;
  };

  await part('7b. the current match shown is the one Replace edits', async () => {
    await findIn('TC/Look.md', 'Top\n\n| alpha | beta |\n| --- | --- |\n| alpha | beta |\n| beta | alpha x |\n', 'alpha(?= *[|])|^beta', true);
    let seen = await walk();
    check(seen.length === 2 && seen.every((s) => s.ok && s.how === 'text' && s.shown === 'alpha'), `a pattern that reads the pipes marks the cells it matches in the source (${JSON.stringify(seen)})`);
    await press('Enter'); await sleep(120);
    const before = await run(() => { const mark = [...CSS.highlights.get('grove-find-current')][0], td = mark.startContainer.parentElement.closest('td, th'); return [td.parentElement.rowIndex, td.cellIndex]; });
    await chord('h'); await sleep(200); await chord('a'); await type('gamma'); await press('Enter'); await sleep(250);
    const cells = await run(() => [...document.querySelectorAll('.cm-table-widget tr')].map((tr) => [...tr.cells].map((c) => c.textContent)));
    check(cells[before[0]][before[1]] === 'gamma' && cells.flat().filter((c) => c === 'gamma').length === 1, `Replace changes the cell that was marked (${JSON.stringify({ before, cells })})`);
    await press('Escape');

    await findIn('TC/Hidden.md', '---\nalpha: one\nother: alphabet, alpha\nlist:\n  - alphabet\n  - alpha\n---\nTop\n\n| a | b |\n| --- | --- |\n| [[Note alpha\\|alpha]] alpha | **alpha** and al**pha** |\n| \\| alpha | `alpha` |\n', 'alpha');
    seen = await walk();
    check(seen.length === 11 && seen.every((s) => s.ok), `every match in Properties and in cells with links and marks is shown where it is (${JSON.stringify(seen)})`);
    check(seen.some((s) => s.how === 'outline') && seen.filter((s) => s.how === 'text').length >= 8, 'text is marked wherever it is drawn, and only hidden matches outline their place');
    await press('Escape'); await sleep(150);
    check(await run(() => !document.querySelector('.is-find-current')), 'closing the panel takes the outline away');
  });

  await part('7b2. two property values that look alike', async () => {
    const pills = () => run(() => [...document.querySelectorAll('.cm-editor .property[data-key=items] .property-pill')].map((p) => p.textContent));
    const marked = () => run(() => { const all = [...document.querySelectorAll('.cm-editor .property[data-key=items] .property-pill')];
      const at = (name) => [...(CSS.highlights.get(name) ?? [])].map((r) => all.indexOf(r.startContainer.parentElement.closest('.property-pill')));
      return { current: at('grove-find-current'), others: at('grove-find'), row: document.querySelector('.is-find-current')?.dataset.key ?? null, count: document.querySelector('.cm-search-count').textContent }; });
    const replace = async (text) => { await chord('h'); await sleep(200); await chord('a'); await type(text); await press('Enter'); await sleep(300); };
    for (const [form, items] of [['flow', ' ["\\u0061lpha", alpha]'], ['block', '\n  - "\\u0061lpha"\n  - alpha']]) {
      const path = `TC/Alike ${form}.md`;
      await findIn(path, `---\nitems:${items}\n---\nTop\n`, 'alpha');
      const before = await pills(), mark = await marked();
      await replace('gamma');
      const after = await pills();
      check(before.join() === 'alpha,alpha' && mark.current.join() === '1' && !mark.others.length && mark.count === '1 / 1' && after.join() === 'alpha,gamma' && (await run(() => ws.view.state.doc.toString())).includes('"\\u0061lpha"'),
        `${form} list: the second pill is marked, and it is the one Replace changes (${JSON.stringify({ before, mark, after })})`);
      await press('Escape'); await sleep(150);
      // A match in the escaped one's own source has no drawn text: its row is outlined, no pill is marked.
      await findIn(`TC/Alike ${form} 2.md`, `---\nitems:${items}\n---\nTop\n`, '0061lpha');
      const hidden = await marked();
      check(!hidden.current.length && !hidden.others.length && hidden.row === 'items' && hidden.count === '1 / 1', `${form} list: a match in an escaped value marks no pill and outlines the row (${JSON.stringify(hidden)})`);
      await press('Escape'); await sleep(150);
    }
    // Links: an alias, a note, a heading; and a text value with a link in it.
    await findIn('TC/Alike links.md', '---\nitems:\n  - "[[alpha|one]]"\n  - "[[One|alpha]]"\n  - "[[alpha#One]]"\nsaid: go to [[alpha]] or [[Two|alpha]], alpha\ntags: beta alphabet, alpha\n---\nTop\n', 'alpha');
    const seen = await walk(), shown = await run(() => [...(CSS.highlights.get('grove-find') ?? []), ...(CSS.highlights.get('grove-find-current') ?? [])].map((r) => { const g = document.createRange(); g.setStart(r.startContainer, r.startOffset); g.setEnd(r.endContainer, r.endOffset); return g.toString(); }));
    check(seen.length === 8 && seen.every((s) => s.ok) && seen.filter((s) => s.how === 'text').length === 7 && shown.length >= 7 && shown.every((t) => t === 'alpha'), `in links, a text value and plain tags every drawn match is marked, and the one behind an alias outlines its row (${JSON.stringify({ seen, shown })})`);
    await press('Escape'); await sleep(150);
  });

  await part('7c. a dense table', async () => {
    const ROWS = 2000, COLS = 5, row = `|${' alpha |'.repeat(COLS)}`;
    await run(() => {
      const Real = window.StaticRange;
      window.made = 0;
      window.StaticRange = class extends Real { constructor(init) { super(init); window.made++; } };
      const add = Highlight.prototype.add; window.added = 0;
      Highlight.prototype.add = function (r) { window.added++; return add.call(this, r); };
    });
    await findIn('TC/Dense.md', `Top\n\n${row}\n|${' --- |'.repeat(COLS)}\n${Array(ROWS - 1).fill(row).join('\n')}\n`, 'alpha');
    // The browser gets the marks on screen and around it, not the table's 10,000, and more as the pane scrolls.
    const seen = async () => { await sleep(400); return run(() => {
      const pane = document.querySelector('.cm-editor').closest('.view-content').getBoundingClientRect();
      const lit = new Set(['grove-find', 'grove-find-current'].flatMap((n) => [...(CSS.highlights.get(n) ?? [])]).map((r) => r.startContainer.parentElement.closest('td, th')));
      const cells = [...document.querySelectorAll('.cm-table-widget :is(td, th)')].filter((c) => { const r = c.getBoundingClientRect(); return r.bottom > pane.top && r.top < pane.bottom; });
      return { made: window.made, cells: cells.length, unlit: cells.filter((c) => !lit.has(c)).length, given: lit.size, count: document.querySelector('.cm-search-count').textContent };
    }); };
    const paint = [await seen()];
    for (const part of [0.5, 1, 0]) { await run((part) => { const p = document.querySelector('.cm-editor').closest('.view-content'); p.scrollTop = p.scrollHeight * part - (part === 1 ? innerHeight * 1.5 : 0); }, part); paint.push(await seen()); }
    check(paint[0].count === `1 / ${ROWS * COLS}` && paint.every((p) => p.cells > 50 && !p.unlit && p.given < 1500), `every cell on screen is marked, at the top, middle and end (${JSON.stringify(paint)})`);
    const step = await run(async () => {
      const button = document.querySelector('.cm-search [name=next]'); const times = [];
      // The first may scroll back to the match, and lights the rows there.
      button.click(); await new Promise((r) => setTimeout(r, 400));
      window.made = window.added = 0; const table = document.querySelector('.cm-table-widget');
      for (let i = 0; i < 20; i++) { const t = performance.now(); button.click(); await Promise.resolve(); times.push(performance.now() - t); await new Promise((r) => setTimeout(r)); }
      return { made: window.made, added: window.added, redrawn: table !== document.querySelector('.cm-table-widget'), median: times.sort((a, b) => a - b)[10] };
    });
    check(step.made === 0 && step.added <= 200 && !step.redrawn, `20 steps draw no table and make no range again, and move only the current mark (${JSON.stringify(step)})`);
    check((await agrees()).ok, 'and the current mark is on the match');
    // CodeMirror's own scroll goes to the table's end; the steps before this one began at the table's top.
    const onScreen = () => run(() => { const r = [...CSS.highlights.get('grove-find-current')][0].startContainer.parentElement.getBoundingClientRect(), p = document.querySelector('.cm-editor').closest('.view-content').getBoundingClientRect(); return r.top >= p.top && r.bottom <= p.bottom; });
    const shown = [await onScreen()];
    for (const key of ['Enter', 'Enter']) { await press(key); await sleep(300); shown.push(await onScreen()); }
    await run(() => { const p = document.querySelector('.cm-editor').closest('.view-content'); p.scrollTop = p.scrollHeight; }); await sleep(300);
    await press('Enter'); await sleep(300); shown.push(await onScreen());
    check(shown.every(Boolean), `each step leaves the current match on screen, from the table's top and from its end (${shown})`);
    const rebuilt = await run(async () => {
      const { place } = await import('/src/editor/findMarks.ts');
      const matches = [], runs = []; const node = document.createTextNode('alpha');
      for (let i = 0; i < 200000; i++) { matches.push({ from: i * 8, to: i * 8 + 5 }); runs.push({ node, from: i * 8, to: i * 8 + 5 }); }
      const t = performance.now(); const out = place(runs, matches, 0, Infinity);
      return { n: out.length, none: out.filter((r) => !r).length, ms: Math.round(performance.now() - t) };
    });
    check(rebuilt.n === 200000 && !rebuilt.none && rebuilt.ms < 3000, `matches and text are paired in one pass: 200,000 of each (${JSON.stringify(rebuilt)}; pairing them pairwise would be 40 billion steps)`);
    await press('Escape');
  });

  await part('8. the toggle keeps the pattern and the keyboard', async () => {
    await openNote('TC/Find.md');
    await run(() => { ws.view.dispatch({ selection: { anchor: 0 } }); ws.view.focus(); });
    await chord('f'); await sleep(200);
    await chord('a');
    await type('(\\d{4})-(\\d\\d)-(\\d\\d)');
    await click('.cm-search .cm-search-option:nth-of-type(2)');
    check(await run(() => document.activeElement?.getAttribute('name') === 'search'), 'a click on the toggle leaves the keyboard in the field');
    await run(() => document.querySelector('.cm-search input[name=re]').focus());
    await chord('h');
    await sleep(200);
    check(await run(() => document.querySelector('.cm-search [name=search]').value) === '(\\d{4})-(\\d\\d)-(\\d\\d)', 'Ctrl+H keeps the pattern');
    await type('$3.$2.$1');
    await click('.cm-search [name=replaceAll]');
    await sleep(200);
    check((await run(() => ws.view.state.doc.toString())).includes('02.01.2026 and 04.03.2026'), 'Replace all fills in the groups');
    await press('Escape');
    await sleep(200);
    check(await run(() => !document.querySelector('.cm-search') && !(CSS.highlights?.get('grove-find')?.size) && !(CSS.highlights?.get('grove-find-current')?.size)), 'closing the panel clears the marks');
    await chord('z');
    await sleep(200);
    check((await run(() => ws.view.state.doc.toString())).includes('2026-01-02 and 2026-03-04'), 'one Ctrl+Z takes Replace all back');
  });

  await part('9. Markdown links in angle brackets, or to a name with parentheses', async () => {
    await run(async () => {
      const { api } = await import('/src/api.ts');
      settings.set('app.json', 'alwaysUpdateLinks', true);
      await api.createNote('TC/Trip plan (v1).md', 'The trip.\n');
      await api.createNote('TC/Links.md', 'Top\n\n[angle](<Trip plan (v1).md>)\n\n[raw](Trip%20plan%20(v1).md)\n');
      await ws.vault.refreshFiles(); await ws.vault.refreshLinks?.();
    });
    await openNote('TC/Links.md');
    const files = await run(() => ws.vault.files.length);
    await click(await run(() => { const r = [...document.querySelectorAll('.cm-rendered-link')].find((e) => e.textContent === 'angle').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }));
    await sleep(400);
    check(await run((n) => ws.active.path === 'TC/Trip plan (v1).md' && ws.vault.files.length === n, files), `a click on [angle](<Trip plan (v1).md>) opens the note and makes no other (${await run(() => ws.active.path)})`);
    await run(async () => { await (await import('/src/fileOps.ts')).renameFile(ws, 'TC/Trip plan (v1).md', 'Route (v2)'); });
    await until(async () => !(await disk('TC/Links.md')).includes('v1'), 40);
    check((await disk('TC/Links.md')).includes('[angle](<Route (v2).md>)\n\n[raw](Route%20%28v2%29.md)'), `a rename updates both links (${JSON.stringify(await disk('TC/Links.md'))})`);
  });

  await part('10. the search view\'s count and notice', async () => {
    const search = async (query) => { await press('f', 10); await sleep(200); await chord('a'); await type(query); await sleep(500); return run(() => ({ count: document.querySelector('.search-results-count-label').textContent, files: document.querySelectorAll('.search-view .search-result').length, empty: document.querySelector('.search-results .pane-empty')?.textContent ?? null })); };
    let found = await search('file:"Route (v2)"');
    check(found.count === '1 file', `a file: search counts the files it lists (${JSON.stringify(found)})`);
    found = await search('/[/');
    check(found.empty === 'This regular expression is not valid.', `a broken pattern says so (${JSON.stringify(found)})`);
  });

  await part('11. the right sidebar\'s icons keep clear of the window buttons', async () => {
    const icons = await run(async () => {
      const app = document.querySelector('.app-container');
      app.classList.add('is-frameless'); app.classList.remove('is-right-sidebar-collapsed');
      app.style.setProperty('--titlebar-buttons-width', '92px');
      await new Promise((r) => setTimeout(r, 500));
      const dock = document.querySelector('.mod-right-split').getBoundingClientRect();
      return [...document.querySelectorAll('.mod-right-split .workspace-tab-header')].map((e) => { const r = e.getBoundingClientRect(); const x = r.left + r.width / 2;
        return { x, y: r.top + r.height / 2, room: Math.round(dock.right - 92 - r.right), hit: e.contains(document.elementFromPoint(x, r.top + r.height / 2)) }; });
    });
    check(icons.length === 8 && icons.every((i) => i.room >= 0 && i.hit), `all eight are clear of the window buttons (${JSON.stringify(icons)})`);
    const chosen = [];
    for (let i = 0; i < icons.length; i++) {
      await click(icons[i]);
      chosen.push(await run((i) => document.querySelectorAll('.mod-right-split .workspace-tab-header')[i].classList.contains('is-active'), i));
      await sleep(100);
    }
    check(chosen.every(Boolean), `and a click on each opens its view (${chosen.join()})`);
  });

  await part('12. File recovery opens on the open note, however many notes have snapshots', async () => {
    await run(async () => {
      const { api } = await import('/src/api.ts');
      for (let i = 10; i < 56; i++) { const p = `TC/R${i}.md`; await api.createNote(p, 'one\n'); await api.writeNote(p, 'two\n'); }
      await api.createNote('TC/Zz late.md', 'Early text.\n'); await api.writeNote('TC/Zz late.md', 'Late text.\n');
      await ws.vault.refreshFiles();
    });
    await openNote('TC/Zz late.md');
    await run(() => { grove.run('file-recovery:open'); });
    const recovery = () => run(() => ({ note: document.querySelector('.file-recovery-files')?.value ?? null, files: [...document.querySelectorAll('.file-recovery-files option')].map((o) => o.value), snaps: document.querySelectorAll('.file-recovery-snaps button').length, more: document.querySelector('.file-recovery-files + .file-recovery-more')?.hidden === false }));
    await until(async () => (await recovery()).snaps > 0);
    let r = await recovery();
    check(r.note === 'TC/Zz late.md' && r.snaps > 0 && r.more, `File recovery opens on the open note, past the first page of the list (${r.note}, ${r.files.length} listed, ${r.snaps} snapshots)`);
    for (let i = 0; i < 5 && (await recovery()).more; i++) { await click('.file-recovery-files + .file-recovery-more'); await sleep(200); }
    r = await recovery();
    check(!r.more && new Set(r.files).size === r.files.length && Array.from({ length: 46 }, (_, i) => `TC/R${i + 10}.md`).every((p) => r.files.includes(p)), `"Show more files" lists every note once (${r.files.length})`);
    await press('Escape');
  });

  // ---- last: the player check is asked once a page, so this page has none from here on ----
  await part('13. no player where the page says it cannot play WAV', async () => {
    await run(() => {
      HTMLMediaElement.prototype.canPlayType = () => '';
      window.players = 0;
      for (const name of ['load', 'play']) { const real = HTMLMediaElement.prototype[name]; HTMLMediaElement.prototype[name] = function () { window.players++; return real.call(this); }; }
    });
    await run(async () => {
      const { api } = await import('/src/api.ts');
      const wav = new Uint8Array([82, 73, 70, 70, 36, 0, 0, 0, 87, 65, 86, 69, 102, 109, 116, 32]);
      await api.writeFileBytes('TC/voice note.wav', wav);
      await api.createNote('TC/Sound.md', 'Top\n\n![[voice note.wav]]\n\n![](<voice note.wav>)\n\n![x](voice%20note.wav)\n');
      await ws.vault.refreshFiles();
    });
    await openNote('TC/Sound.md');
    await sleep(300);
    for (const mode of ['live', 'reading']) {
      await run((mode) => ws.setMode(mode), mode); await sleep(250);
      const shown = await run(() => ({ notices: [...document.querySelectorAll('.cm-editor .cm-content *')].filter((e) => !e.children.length && e.textContent.includes("can't play here")).length, players: document.querySelectorAll('.cm-editor audio, .cm-editor video').length, loads: window.players }));
      check(shown.notices === 3 && !shown.players && !shown.loads, `![[x.wav]], ![](<x.wav>) and ![x](x.wav) each say so and load nothing, in ${mode} mode (${JSON.stringify(shown)})`);
    }
    await openNote('TC/voice note.wav');
    await sleep(300);
    check(await run(() => !document.querySelector('.workspace-leaf audio, .workspace-tabs audio') && !window.players && document.body.textContent.includes("can't play here")), 'and so does its own tab');
  });

  if (failed.length) throw new Error(`${failed.length} check(s) failed:\n${failed.join('\n')}`);
});
