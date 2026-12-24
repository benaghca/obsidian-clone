// S1208 TI: renames and links, changes made outside Grove, properties and find/replace on a real-app day
// (rebuild/S1208_TI_FINDINGS.md). Real keys, clicks and drags in headless Chromium.
//
// 1. A rename or move left links on the wrong file: a note that took another's name took its [[links]], a moved note's
//    own "../" links broke, a table's [[Note\|alias]] kept the old name, and code in lists and quotes was rewritten.
//    A name no link can hold ("Issue #12") broke every link to the note for good.
// 2. A note renamed outside Grove kept its tab on the old name, and the next key wrote a second note there. One deleted
//    outside looked untouched.
// 3. Find read "\theta" as a tab and "heta", and Replace wrote "\nabla" as a line break. Ctrl+Z after Replace all did nothing.
// 4. Properties could not be reordered nor a list's item edited, "Smith, John" became two items, and 1e5 a value Grove can't edit.
//    Moving a property could put a YAML alias before its anchor, or change a text that keeps its blank lines (review r1).
// 5. The quick switcher left out notes that are only linked to, and words in another order. "Move file to..." dropped the focus.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, click, double, move, check }) => {
  const until = async (test, tries = 60) => { for (let i = 0; i < tries; i++) { if (await test()) return true; await sleep(50); } return false; };
  const type = async (text) => {
    for (const c of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c, unmodifiedText: c });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: c });
      await sleep(10);
    }
  };
  const doc = () => run(() => ws.view.state.doc.toString());
  const active = () => run(() => ws.active.path);
  const notices = () => run(() => [...document.querySelectorAll('.notice')].map((n) => n.textContent).join('\n'));
  const read = (path) => run(async (path) => { const { api } = await import('/src/api.ts'); return api.readNote(path).catch(() => null); }, path);
  const files = () => run(async () => (await (await import('/src/api.ts')).api.listFiles()).map((f) => f.path));
  const settled = async (path, text) => { const ok = await until(async () => (await read(path)) === text); return [ok, JSON.stringify(await read(path))]; };
  const open = async (path) => { await run((path) => ws.open(path), path); check(await until(async () => (await active()) === path), `${path} is open`); await sleep(250); };
  const caretAtEnd = () => run(() => { ws.view.focus(); ws.view.dispatch({ selection: { anchor: ws.view.state.doc.length } }); });
  const palette = async (query) => { await press('p', 2); await sleep(150); await type(query); await sleep(100); await press('Enter'); await sleep(200); };
  const rename = async (path, name) => {
    await open(path);
    await run(() => ws.view.focus());
    await press('F2');
    if (!(await until(() => run(() => document.activeElement?.classList.contains('inline-title')), 10))) await click('.workspace-tabs.mod-active .inline-title');
    await press('a', 2);
    await send('Input.insertText', { text: name });
    await press('Enter');
    await sleep(300);
  };

  const make = async (all) => {
    await run(async (all) => {
      const { api } = await import('/src/api.ts');
      const dirs = new Set();
      for (const path of Object.keys(all)) path.split('/').slice(0, -1).forEach((_, i, parts) => dirs.add(parts.slice(0, i + 1).join('/')));
      for (const dir of dirs) await api.createFolder(dir).catch(() => {});
      for (const [path, text] of Object.entries(all)) await api.createNote(path, text);
      await ws.vault.refreshFiles();
      await ws.vault.refreshLinks();
      settings.set('app.json', 'alwaysUpdateLinks', true);
    }, all);
  };
  await make({
    'TI/Work/Orion plan.md': '# Orion\n\n[r](../Ideas/Soil.md) and [[Quiet hours]]\n',
    'TI/Work/Deep/Budget.md': 'Back to [the plan](../Orion%20plan.md#Orion)\n',
    'TI/Ideas/Soil.md': '# Soil\n',
    'TI/Ideas/Quiet hours.md': '# Quiet\n',
    'TI/Draft.md': 'a draft\n',
    'TI/Status.md': '| a | [[Orion plan\\|the plan]] |\n| - | - |\n| b | [[Orion plan#Orion\\|goals]] |\n\n[[Orion plan]] `[[Orion plan]]`\n\n- code\n    ```\n    [[Orion plan]]\n    ```\n\n> ```\n> [[Orion plan]]\n> ```\n',
    'TI/Linker.md': 'See [[Quiet hours]] and [[Rainy day list]].\n',
    'TI/Find.md': 'Greek $\\theta$ here\nfoo1 foo22\n',
    'TI/Props.md': '---\ntitle: One\ncount: 3\npeople:\n  - Ann\n  - Ben\n---\nBody\n',
    'TI/Linked.md': '---\npeople:\n  - "[[Soil]]"\n  - Ann\n---\nBody\n',
    'TI/Yaml.md': '---\nbase: &x hello\ntitle: One\ncopy: *x\n---\nBody\n',
    'TI/Lines.md': 'one\ntwo\nmid\none\ntwo\n',
    'TI/Order/Home.md': '[[Agenda]] and [a](Agenda.md#Top)\n',
    'TI/Order/M/Agenda.md': '# M\n',
    'TI/Order/Z/Agenda.md': '# Z\n',
    'Topic of day.md': 'in the vault folder\n',
    'TI/Sub/Topic of day.md': 'in Sub\n',
    'TI/Sub/Deep/Own.md': '[[../Topic of day]] and [t](../Topic%20of%20day.md#A)\n',
    'TI/Chain.md': 'chain\n',
    'TI/Slow.md': 'slow\n',
    'TI/Both.md': 'top\n\nmiddle\n\nend',
    'TI/Away.md': 'line\n',
    'TI/Gone.md': 'still here\n',
  });

  // --- 1. Links.
  await rename('TI/Work/Orion plan.md', 'Orion map');
  let [ok, got] = await settled('TI/Status.md', '| a | [[Orion map\\|the plan]] |\n| - | - |\n| b | [[Orion map#Orion\\|goals]] |\n\n[[Orion map]] `[[Orion plan]]`\n\n- code\n    ```\n    [[Orion plan]]\n    ```\n\n> ```\n> [[Orion plan]]\n> ```\n');
  check(ok, `a rename updates links in table cells, and no code (${got})`);
  await rename('TI/Draft.md', 'Quiet hours');
  [ok, got] = await settled('TI/Linker.md', 'See [[TI/Ideas/Quiet hours]] and [[Rainy day list]].\n');
  check(ok, `a note taking the name of another leaves that one's links on it (${got})`);
  await open('TI/Work/Orion map.md');
  await run(() => ws.view.focus());
  await palette('move current file');
  await type('TI/Work/Deep');
  await sleep(100);
  await press('Enter');
  check(await until(async () => (await active()) === 'TI/Work/Deep/Orion map.md'), `the note moved (${await active()})`);
  [ok, got] = await settled('TI/Work/Deep/Orion map.md', '# Orion\n\n[r](Soil.md) and [[TI/Ideas/Quiet hours]]\n');
  check(ok, `a moved note's own links still open their files (${got})`);
  check(await run(() => ws.view.hasFocus), 'and the keyboard is back in it');
  await rename('TI/Ideas/Quiet hours.md', 'Issue #12');
  check(await until(async () => /Links will not work.*# \^/s.test(await notices())), `a name no link can hold is warned about (${JSON.stringify(await notices())})`);
  await sleep(300);
  check((await read('TI/Linker.md')).startsWith('See [[TI/Ideas/Quiet hours]]'), 'and the links stay on the old name');
  await rename('TI/Ideas/Issue #12.md', 'Quiet hours');
  check(await run(() => ws.resolve('TI/Ideas/Quiet hours', 'TI/Linker.md')) === 'TI/Ideas/Quiet hours.md', 'so they work again once it is renamed back');

  // A folder that comes ahead of another in the vault's order (review r1), and a link the short form of which opens another note.
  const renamed = (from, name) => run(async (from, name) => { const { renameFile } = await import('/src/fileOps.ts'); await renameFile(ws, from, name); }, from, name);
  const lands = (link, from) => run((link, from) => ws.resolve(link, from), link, from);
  check(await lands('Agenda', 'TI/Order/Home.md') === 'TI/Order/M/Agenda.md', '"Agenda" opens the note in M');
  await renamed('TI/Order/Z', 'A');
  [ok, got] = await settled('TI/Order/Home.md', '[[TI/Order/M/Agenda]] and [a](TI/Order/M/Agenda.md#Top)\n');
  check(ok, `a folder renamed ahead of M does not take its links (${got})`);
  await run(() => settings.set('app.json', 'newLinkFormat', 'relative'));
  await run(async () => { const { moveFile } = await import('/src/fileOps.ts'); await moveFile(ws, 'TI/Sub/Deep/Own.md', 'TI/Sub'); });
  [ok, got] = await settled('TI/Sub/Own.md', '[[./Topic of day]] and [t](./Topic%20of%20day.md#A)\n');
  check(ok, `a moved note's link is not written so that it opens a note in the vault folder (${got})`);
  await run(() => settings.set('app.json', 'newLinkFormat', 'shortest'));

  // --- 2. Changes outside.
  const outside = (kind, from, to) => run(async (kind, from, to) => {
    const { api } = await import('/src/api.ts');
    if (kind === 'rename') await api.renamePath(from, to); else await api.deletePath(from, true);
    ws.vault.onChanged(kind, to ? [from, to] : [from]);
  }, kind, from, to);
  await open('TI/Away.md');
  await caretAtEnd();
  await type('typed ');
  await outside('rename', 'TI/Away.md', 'TI/Ideas/Home.md');
  check(await until(async () => (await active()) === 'TI/Ideas/Home.md'), `the tab follows a rename outside (${await active()})`);
  await type('on');
  [ok, got] = await settled('TI/Ideas/Home.md', 'line\ntyped on');
  check(ok, `the typing goes to the file where it is now (${got})`);
  check(!(await files()).includes('TI/Away.md'), 'and no second note is made under the old name');
  // Renamed twice before Grove looks, with typing that is not saved yet (review r1).
  await open('TI/Chain.md');
  await caretAtEnd();
  await type('kept ');
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.renamePath('TI/Chain.md', 'TI/Chain 2.md');
    await api.renamePath('TI/Chain 2.md', 'TI/Chain 3.md');
    ws.vault.onChanged('rename', ['TI/Chain.md', 'TI/Chain 2.md']);
    ws.vault.onChanged('rename', ['TI/Chain 2.md', 'TI/Chain 3.md']);
  });
  check(await until(async () => (await active()) === 'TI/Chain 3.md'), `the tab follows two renames at once (${await active()})`);
  await type('too');
  [ok, got] = await settled('TI/Chain 3.md', 'chain\nkept too');
  check(ok, `with the typing (${got})`);
  await press('z', 2);
  await sleep(100);
  check((await doc()) !== 'chain\nkept too' && (await doc()).startsWith('chain\n'), `and undo still has it (${JSON.stringify(await doc())})`);
  await press('y', 2);
  check(!(await files()).some((f) => f === 'TI/Chain.md' || f === 'TI/Chain 2.md'), 'and no file is made under an old name');
  // The list read that would show the rename is slow, and is given up for a newer one, while typing goes on and its autosave is due.
  await open('TI/Slow.md');
  await caretAtEnd();
  await run(async () => {
    const { api } = await import('/src/api.ts');
    window.listFiles = api.listFiles;
    window.held = [];
    api.listFiles = () => new Promise((resolve) => held.push(() => listFiles.call(api).then(resolve)));
    await api.renamePath('TI/Slow.md', 'TI/Slower.md');
    ws.vault.onChanged('rename', ['TI/Slow.md', 'TI/Slower.md']);
  });
  check(await until(() => run(() => held.length === 1)), 'the list is being read');
  await run(() => { window.newer = ws.vault.refreshFiles(); held[0](); });
  await type('typed late');
  await sleep(1200);
  check((await read('TI/Slow.md')) === null, 'nothing is saved under the old name meanwhile');
  await run(async () => { const { api } = await import('/src/api.ts'); api.listFiles = listFiles; held[1]?.(); await newer; });
  check(await until(async () => (await active()) === 'TI/Slower.md'), `the tab follows once a list shows the rename (${await active()})`);
  [ok, got] = await settled('TI/Slower.md', 'slow\ntyped late');
  check(ok, `and the typing is saved there (${got})`);
  check((await read('TI/Slow.md')) === null, 'and only there');
  // Another program saves the note while it has typing that is not saved.
  await open('TI/Both.md');
  await caretAtEnd();
  await type(' here');
  await run(async () => { const { api } = await import('/src/api.ts'); await api.writeNote('TI/Both.md', 'top, theirs\n\nmiddle\n\nend'); ws.vault.onChanged('modify', ['TI/Both.md']); });
  [ok, got] = await settled('TI/Both.md', 'top, theirs\n\nmiddle\n\nend here');
  check(ok, `a save by another program and unsaved typing are both kept (${got})`);
  await open('TI/Gone.md');
  await outside('remove', 'TI/Gone.md');
  check(await until(async () => /“Gone” was deleted outside Grove/.test(await notices())), `a note deleted outside says so (${JSON.stringify(await notices())})`);
  check(await doc() === 'still here\n', 'and keeps its text on screen');

  // --- 3. Find and replace.
  await open('TI/Find.md');
  await run(() => ws.view.focus());
  await press('f', 2);
  await sleep(200);
  const count = () => run(() => document.querySelector('.workspace-tabs.mod-active .cm-search-count')?.textContent);
  await type('\\theta');
  check(await until(async () => (await count()) === '1 / 1'), `\\theta is found (${await count()})`);
  await press('a', 2);
  await type('Greek');
  await click('.workspace-tabs.mod-active .cm-search [name=toggle-replace]');
  await click('.workspace-tabs.mod-active .cm-search [name=replace]:is(input)');
  await type('\\nabla');
  await click('.workspace-tabs.mod-active .cm-search button[name=replaceAll]');
  await sleep(150);
  check(await doc() === '\\nabla $\\theta$ here\nfoo1 foo22\n', `a replacement goes in as typed (${JSON.stringify(await doc())})`);
  await press('z', 2);
  await sleep(150);
  check((await doc()).startsWith('Greek '), `one Ctrl+Z in the panel takes it back (${JSON.stringify(await doc())})`);
  await press('y', 2);
  await sleep(150);
  check((await doc()).startsWith('\\nabla '), 'and Ctrl+Y puts it in again');
  await press('Escape');
  // Two selected lines, with the find field left as it is filled in (review r1).
  await open('TI/Lines.md');
  await run(() => { ws.view.focus(); ws.view.dispatch({ selection: { anchor: 0 } }); });
  await press('ArrowDown', 8);
  await press('End', 8);
  await press('f', 2);
  check(await until(async () => (await count()) === '1 / 2'), `two selected lines are found (${await count()})`);
  if (!(await run(() => document.querySelector('.workspace-tabs.mod-active .cm-search').classList.contains('is-replacing')))) await click('.workspace-tabs.mod-active .cm-search [name=toggle-replace]');
  await click('.workspace-tabs.mod-active .cm-search [name=replace]:is(input)');
  await press('a', 2);
  await type('\\nabla');
  await click('.workspace-tabs.mod-active .cm-search button[name=replaceAll]');
  await sleep(150);
  check(await doc() === '\\nabla\nmid\n\\nabla\n', `and replaced as typed (${JSON.stringify(await doc())})`);
  await press('z', 2);
  await sleep(150);
  check(await doc() === 'one\ntwo\nmid\none\ntwo\n', `in one undo step (${JSON.stringify(await doc())})`);
  await press('Escape');

  // --- 4. Properties.
  await open('TI/Props.md');
  const prop = (key, sel = '') => `.workspace-tabs.mod-active .properties .property[data-key="${key}"] ${sel}`;
  const point = (sel) => run((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, sel);
  const mouse = (type, p) => send('Input.dispatchMouseEvent', { type, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, ...p });
  const from = await point(prop('title', '.property-icon')), to = await point(prop('people', '.property-icon'));
  await mouse('mousePressed', from);
  for (let i = 1; i <= 5; i++) await mouse('mouseMoved', { x: from.x, y: from.y + ((to.y - from.y - 6) * i) / 5 });
  check(await run(() => !!document.querySelector('.property.is-drop-before[data-key="people"]')), 'a line shows where a dragged property goes');
  await mouse('mouseReleased', { x: from.x, y: to.y - 6 });
  await sleep(150);
  check((await doc()).startsWith('---\ncount: 3\ntitle: One\npeople:'), `dragging its icon moves a property (${JSON.stringify(await doc())})`);
  check(await run(() => !document.querySelector('.menu')), 'without opening its menu');
  await press('ArrowUp', 1);
  await sleep(150);
  check((await doc()).startsWith('---\ntitle: One\ncount: 3\n'), `Alt+Up moves it back (${JSON.stringify(await doc())})`);
  await run(() => ws.view.focus());
  await press('z', 2);
  await sleep(150);
  check((await doc()).startsWith('---\ncount: 3\ntitle: One\n'), `one Ctrl+Z undoes a move (${JSON.stringify(await doc())})`);
  await press('y', 2);
  await sleep(150);
  check((await doc()).startsWith('---\ntitle: One\ncount: 3\n'), 'and Ctrl+Y does it again');
  const f2 = await point(prop('title', '.property-icon')), t2 = await point(prop('people', '.property-icon'));
  await mouse('mousePressed', f2);
  for (let i = 1; i <= 5; i++) await mouse('mouseMoved', { x: f2.x, y: f2.y + ((t2.y - f2.y - 6) * i) / 5 });
  await press('Escape');
  check(await run(() => !document.querySelector('.is-drop-before, .is-drop-after')), 'Escape calls a drag off');
  await mouse('mouseReleased', { x: f2.x, y: t2.y - 6 });
  await sleep(150);
  check((await doc()).startsWith('---\ntitle: One\ncount: 3\n'), 'and nothing moves');
  await click(prop('title', '.property-icon'));
  check(await until(() => run(() => !!document.querySelector('.menu')), 10), 'a click on the icon opens the menu');
  await press('Escape');
  await double(prop('people', '.property-pill:nth-child(2) > span'));
  await sleep(100);
  await type('Benny');
  await press('Enter');
  await sleep(150);
  check((await doc()).includes('  - Ann\n  - Benny\n'), `a double-click edits an item in place (${JSON.stringify(await doc())})`);
  await click(prop('people', '[data-part=add]'));
  await type('Smith, John');
  await press('Enter');
  await sleep(150);
  check((await doc()).includes('  - Benny\n  - Smith, John\n---'), `an item may hold a comma (${JSON.stringify(await doc())})`);
  await click(prop('count', 'input.property-input'));
  await press('a', 2);
  await type('1e5');
  await press('Enter');
  await sleep(150);
  check((await doc()).includes('\ncount: 100000\n'), `1e5 is written as a plain number (${JSON.stringify(await doc())})`);

  await click(prop('count', 'input.property-input'));
  await press('a', 2);
  await type('1e300');
  await press('Enter');
  await sleep(150);
  check((await doc()).includes('\ncount: 100000\n') && await run((sel) => document.querySelector(sel).value, prop('count', 'input.property-input')) === '100000', 'a number with no plain form is not written, and the field shows the one there is');

  // A linked item: a click on it would open the note, so it is edited from its menu.
  await open('TI/Linked.md');
  await click(prop('people', '.property-pill .property-link, .property-pill a'), 'right');
  const item = () => run(() => { const row = [...document.querySelectorAll('.menu .menu-item')].find((r) => /Edit item/.test(r.textContent)); if (!row) return null; const r = row.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, on: row.matches('.is-selected, .selected, :hover') }; });
  const found = await until(async () => !!(await item()), 10);
  check(found, 'a right-click on a linked item offers "Edit item"');
  if (found) {
    await move(await item());
    check((await item()).on, 'and the pointer picks it out');
    await click(await item());
    await sleep(100);
    await press('a', 2);
    await type('[[Quiet hours]]');
    await press('Enter');
    await sleep(150);
    check((await doc()).startsWith('---\npeople:\n  - "[[Quiet hours]]"\n  - Ann\n---'), `a link is edited in place (${JSON.stringify(await doc())})`);
  }
  await press('Escape');
  // YAML whose order matters.
  await open('TI/Yaml.md');
  const yaml = await doc();
  await run((sel) => document.querySelector(sel).focus(), prop('copy').trim());
  await press('ArrowUp', 1);
  await sleep(150);
  check((await doc()).startsWith('---\nbase: &x hello\ncopy: *x\ntitle: One\n'), `a value read from another property still moves below it (${JSON.stringify(await doc())})`);
  await press('ArrowUp', 1);
  await sleep(150);
  check((await doc()).startsWith('---\nbase: &x hello\ncopy: *x\n') && /share a YAML anchor/.test(await notices()), `but not above it, and a notice says why (${JSON.stringify(await doc())})`);
  await run(() => ws.view.focus());
  await press('z', 2);
  await sleep(150);
  check(await doc() === yaml, 'one undo puts the first move back');

  // --- 5. The quick switcher.
  const rows = async (query) => { await press('o', 2); await sleep(150); await type(query); await sleep(150); return run(() => [...document.querySelectorAll('.prompt .suggestion-item')].map((r) => r.querySelector('.suggestion-title').textContent)); };
  await run(() => ws.view.focus());
  let list = await rows('map orion');
  check(list[0] === 'Orion map', `words match in any order (${JSON.stringify(list)})`);
  await press('Escape');
  list = await rows('o');
  const second = await point('.prompt .suggestion-item:nth-child(2)');
  await move({ x: second.x - 5, y: second.y });
  await move(second);
  check(await run(() => document.querySelector('.prompt .suggestion-item:nth-child(2)').classList.contains('is-selected') && document.querySelectorAll('.prompt .is-selected').length === 1), 'the row under the pointer is the one picked');
  await press('Escape');
  list = await rows('rainy');
  check(list[0] === 'Rainy day list', `a note only linked to is offered (${JSON.stringify(list)})`);
  await press('Enter');
  check(await until(async () => /(^|\/)Rainy day list\.md$/.test((await active()) ?? '')), `and choosing it makes it (${await active()})`);
});
