// S1208 SU: table editing left over after SS (rebuild/S1208_SU_FINDINGS.md).
//
// 1. A click below a table that ends the note put the caret at the end of the table's source, under its
//    drawing: typed keys went nowhere, or above the table. As in Obsidian, the click starts a line under
//    the table (after a blank line, since a line right under a table is one of its rows).
// 2. A caret after a row's closing pipe (Ctrl+End into a table that ends the note, a note reopened there)
//    opened no cell, and typed keys went nowhere. It is in the row's last cell.
// 3. A click in a cell that already had the keyboard moved the page's selection out of the cell, after
//    the drawn table (the click reached the note as a pointer selection). WebKit then dropped typed keys.
// 4. A template inserted with the caret in a table cell put its lines into the note, breaking the table.
//    Its body goes into the cell, line breaks as <br> and pipes escaped; its properties still merge.
// 5. Ctrl+End and Ctrl+Home in a cell went to the cell's end or start. As in Obsidian, they leave the table
//    (re-padded) for the note's end or start; under a table that ends the note, Ctrl+End stops on the line
//    Escape makes.
// 6. A backslash escape showed its backslash: a pipe typed in a cell read `\|` in the drawn table. It shows
//    only its character until the caret touches it, as in Obsidian.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, key, press, chord, click, check }) => {
  const until = async (test, tries = 60) => { for (let i = 0; i < tries; i++) { if (await test()) return true; await sleep(50); } return false; };
  const type = async (text) => {
    for (const c of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c, unmodifiedText: c });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: c });
    }
  };
  const doc = () => run(() => ws.view.state.doc.toString());
  const focus = () => run(() => { const el = document.activeElement; return el === document.body || !el ? 'body' : el === ws.view.contentDOM ? 'note' : el.closest('.cm-table-cell') ? 'cell' : el.className || el.tagName; });
  const open = async (path, content) => {
    await run(async (path, content) => {
      const { api } = await import('/src/api.ts');
      await api.createNote(path, content); await ws.vault.refreshFiles(); await ws.open(path);
    }, path, content);
    await until(() => run((path) => ws.active.path === path && !!document.querySelector('.workspace-tabs.mod-active .cm-table-widget td'), path));
    await sleep(300);
  };
  const cell = (text) => run((text) => {
    const td = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-table-widget td')].find((td) => td.textContent.trim() === text);
    if (!td) return null;
    const r = td.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  }, text);
  const undo = async () => { await chord('z'); await sleep(250); };
  const table = '|a|b|\n|---|---|\n|x|y|';

  await run(async () => {
    const { api } = await import('/src/api.ts');
    const { settings } = await import('/src/settings/store.ts');
    await api.createFolder('SU');
    await api.createNote('Templates/Cell meeting.md', '---\ntype: meeting\n---\n## {{title}}\n- [ ] ');
    await api.createNote('Templates/Cell lines.md', 'Line one\nLine | two\n');
    settings.set('templates.json', 'folder', 'Templates');
    await ws.vault.refreshFiles();
  });

  // --- 1. A click below a table that ends the note
  for (const [name, before, after] of [
    ['no final newline', table, '\n\n'],
    ['a paragraph above, no final newline', 'para\n\n' + table, '\n\n'],
    ['one final newline', table + '\n', '\n'],
  ]) {
    const path = `SU/Below ${name}.md`;
    await open(path, before);
    const below = await run(() => {
      const t = document.querySelector('.workspace-tabs.mod-active .cm-table-widget').getBoundingClientRect();
      const s = ws.view.scrollDOM.getBoundingClientRect();
      return { x: Math.round(t.x + 40), y: Math.round(Math.min(t.bottom + 80, s.bottom - 10)) };
    });
    await click(below); await sleep(300);
    const clicked = await run(() => ({ doc: ws.view.state.doc.toString(), head: ws.view.state.selection.main.head }));
    check(clicked.doc === before + after && clicked.head === clicked.doc.length,
      `${name}: a click below the table starts a line under it, after a blank line (${JSON.stringify(clicked)})`);
    check(await focus() === 'note', `${name}: the note has the keyboard (${await focus()})`);
    await type('3'); await sleep(300);
    check(await doc() === before + after + '3', `${name}: typing goes on that line, under the table (${JSON.stringify(await doc())})`);
    check(await run(() => document.querySelectorAll('.workspace-tabs.mod-active .cm-table-widget tr').length) === 2,
      `${name}: the typing is not a row of the table`);
    for (let i = 0; i < 3 && await doc() !== before; i++) await undo();
    check(await doc() === before, `${name}: undo gives back the note exactly (${JSON.stringify(await doc())})`);
  }

  // --- 2. Ctrl+End into a table that ends the note: the last cell
  await open('SU/Ctrl End.md', 'para\n\n' + table);
  await click(await run(() => { const r = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-line')].find((l) => l.textContent === 'para').getBoundingClientRect(); return { x: Math.round(r.x + 10), y: Math.round(r.y + r.height / 2) }; }));
  await sleep(200);
  await key('Control', 2); await press('End', 2); await key('Control', 0, 'keyUp'); await sleep(400);
  check(await focus() === 'cell', `Ctrl+End: the last cell has the keyboard (${await focus()})`);
  await type('K'); await sleep(300);
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|x|yK|', `Ctrl+End: typing goes into the last cell (${JSON.stringify(await doc())})`);

  // --- 3. A click in a cell that already has the keyboard keeps the page's selection in it
  const inCell = () => run(() => { const s = document.getSelection(); const n = s?.anchorNode; return !!(n && (n.nodeType === 1 ? n : n.parentElement)?.closest('.cm-table-cell')); });
  await open('SU/Reclick.md', 'para\n\n' + table);
  await click(await cell('y')); await sleep(300);
  await press('End'); await type('k'); await sleep(200);
  await press('Escape'); await sleep(400);
  // The exit at the end of the note is one undo step (SS review r3): one Ctrl+Z puts the caret back in the cell.
  await undo();
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|x|yk|' && await focus() === 'cell', `undo puts the caret back in the cell (${JSON.stringify(await doc())}, ${await focus()})`);
  await click(await cell('yk')); await sleep(300);
  check(await inCell(), 'a click in the cell undo reopened keeps the page\'s selection in the cell');
  await press('End'); await type('4'); await sleep(300);
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|x|yk4|', `typing after that click goes into the cell (${JSON.stringify(await doc())})`);
  await click(await cell('yk4')); await sleep(300);
  check(await inCell(), 'a second click in the same cell keeps the page\'s selection in the cell');
  await press('End'); await type('5'); await sleep(300);
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|x|yk45|', `typing after the second click goes into the cell (${JSON.stringify(await doc())})`);

  // --- 4. A template inserted with the caret in a table cell
  const insert = async (name) => {
    await chord('p');
    await until(() => run(() => !!document.querySelector('.prompt-input')));
    await send('Input.insertText', { text: 'Insert template' }); await sleep(100);
    await until(() => run(() => document.querySelector('.suggestion-item.is-selected')?.textContent.includes('Templates: Insert template')));
    await press('Enter');
    await until(() => run(() => document.querySelector('.prompt-input')?.placeholder === 'Type to search templates...'));
    await send('Input.insertText', { text: name }); await sleep(100);
    await until(() => run((name) => document.querySelector('.suggestion-item.is-selected')?.textContent === name, name));
    await press('Enter');
    await until(() => run(() => !document.querySelector('.prompt-input')));
    // A prompt left open (the command or template not found) would take the next checks' clicks.
    if (await run(() => !!document.querySelector('.prompt-input'))) { await press('Escape'); await sleep(200); }
    await sleep(300);
  };
  for (const [name, path, expected] of [
    ['Cell meeting', 'SU/Meeting cell.md', '---\ntype: meeting\n---\n# Table day\n\n|a|b|\n|---|---|\n|x|y## Meeting cell<br>- [ ] |\n\nafter\n'],
    ['Cell lines', 'SU/Lines cell.md', '# Table day\n\n|a|b|\n|---|---|\n|x|yLine one<br>Line \\| two<br>|\n\nafter\n'],
  ]) {
    const before = '# Table day\n\n|a|b|\n|---|---|\n|x|y|\n\nafter\n';
    await open(path, before);
    await click(await cell('y')); await sleep(300);
    await press('End'); await sleep(300);
    const at = await run(() => ws.view.state.selection.main.head);
    check(await focus() === 'cell' && at === before.indexOf('y|') + 1, `${name}: the caret is at the end of cell y before the insert (${await focus()}, ${at})`);
    await insert(name);
    check(await doc() === expected, `${name}: the template's body goes into the cell, its lines as <br> (${JSON.stringify(await doc())})`);
    check(await run(() => document.querySelectorAll('.workspace-tabs.mod-active .cm-table-widget tr').length) === 2, `${name}: the table stays whole (two rows)`);
    await undo();
    check(await doc() === before, `${name}: one Ctrl+Z takes the whole insert back (${JSON.stringify(await doc())})`);
  }

  // --- 5. Ctrl+End and Ctrl+Home in a cell
  const ctrl = async (k) => { await key('Control', 2); await press(k, 2); await key('Control', 0, 'keyUp'); await sleep(400); };
  await open('SU/Ctrl keys.md', 'para\n\n|a|b|\n|---|---|\n|x|y|\n\nend line\n');
  await click(await cell('y')); await sleep(300);
  await type('2'); await ctrl('End'); await type('Q'); await sleep(300);
  check(await doc() === 'para\n\n| a   | b   |\n| --- | --- |\n| x   | y2  |\n\nend line\nQ', `Ctrl+End in a cell: the table is left re-padded, typing goes at the note's end (${JSON.stringify(await doc())})`);
  await open('SU/Ctrl home.md', 'para\n\n|a|b|\n|---|---|\n|x|y|\n\nend line\n');
  await click(await cell('y')); await sleep(300);
  await ctrl('Home'); await type('H'); await sleep(300);
  check((await doc()).startsWith('Hpara\n'), `Ctrl+Home in a cell: typing goes at the note's start (${JSON.stringify(await doc())})`);
  await open('SU/Ctrl end last.md', table);
  await click(await cell('x')); await sleep(300);
  await type('1'); await ctrl('End'); await type('Q'); await sleep(300);
  check(await doc() === '| a   | b   |\n| --- | --- |\n| x1  | y   |\n\nQ', `Ctrl+End in a table that ends the note: typing goes on a line under it (${JSON.stringify(await doc())})`);

  // --- 6. Backslash escapes show their character
  await open('SU/Escapes.md', 'para with a \\| b and \\*stars\\*\n\n|a|b|\n|---|---|\n|Review \\| merge|y|\n\nend line\n');
  await click(await run(() => { const r = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-line')].find((l) => l.textContent === 'end line').getBoundingClientRect(); return { x: Math.round(r.x + 10), y: Math.round(r.y + r.height / 2) }; }));
  await sleep(300);
  const shown = await run(() => [...document.querySelectorAll('.workspace-tabs.mod-active .cm-line, .workspace-tabs.mod-active td')].map((el) => el.textContent));
  check(shown.includes('para with a | b and *stars*'), `a paragraph's escapes show their character only (${JSON.stringify(shown)})`);
  check(shown.includes('Review | merge'), `an escaped pipe in a drawn cell reads "|" (${JSON.stringify(shown)})`);
  await click(await run(() => { const r = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-line')].find((l) => l.textContent.startsWith('para with')).getBoundingClientRect(); return { x: Math.round(r.x + 30), y: Math.round(r.y + r.height / 2) }; }));
  await press('End'); await sleep(300);
  const line = await run(() => [...document.querySelectorAll('.workspace-tabs.mod-active .cm-line')].find((l) => l.textContent.startsWith('para with')).textContent);
  check(line === 'para with a | b and *stars\\*', `the caret at the line's end shows the escape it touches, the others stay hidden (${JSON.stringify(line)})`);
});
