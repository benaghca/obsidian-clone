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
// Review r1:
// - "Insert template" right after Ctrl+End into a table that ends the note wrote after the closing pipe (an
//   extra, invisible field): it goes into the last cell the caret is shown in.
// - Template text in a cell is escaped together with the cell's text around it (a backslash before the caret,
//   an escaped pipe after it), and a trailing backslash does not escape the cell's closing pipe.
// - A selection ending after a closing pipe (the whole table) or several cursors stay the note's: no cell opens.
// - Ctrl+End and Ctrl+Home from a cell go to the note's end or start past another table.
// - Source mode inserts a template as written, even over a table.
// - A right-click below a table that ends the note leaves the note alone.
// Review r2:
// - After Ctrl+End into a table with no body rows, "Insert template" wrote after the delimiter row; into a short
//   row, it wrote raw lines after it. It goes into the cell the caret is shown in (the header's last cell; the
//   cell the short row lacks, written with the text).
// - A table in a quote is not drawn with cells: a template goes into its source as written, and a click below it
//   at the note's end adds no lines. A top-level table beside it, and one shown by its "Edit this block" button,
//   behave as before.
// Review r4: undoing a word typed after a pause (a separate undo step) found the cell again in the drawing,
// which trims a typed trailing space ("New " → "New", so "Jersey" made "NewJersey") and, after a typed trailing
// backslash, took the next cell into the open one ("C:\|keep"), so select-all and typing replaced both.
// Review r5: "Insert template" from the palette parsed the cell again from the row, so after the same steps it
// put "Jersey" before the typed space ("NewJersey ") and replaced a selected "C:\" as "X\|keep" (the next
// cell pulled in). It uses the bounds the cell editor had.
// Review r6: undoing a template that also added properties found the cell again in the drawing, so after
// "C:\" the open cell held "C:\|keep" and the next replacement took "keep" with it. The cell keeps the bounds it
// had in that note text.
// Review r7: a typed trailing backslash escaped the closing pipe in the Markdown itself ("|C:\|keep|" is one cell),
// so the drawing, Tab, Escape's re-pad and an undo after the r6 history ran out all read one cell. A cell ending in
// a backslash keeps a space before its closing pipe ("|C:\ |keep|"); the r6 note-text history is gone.
// Review r8: an outside change taking that space away again ("|C:\|keep|", one cell) left the open cell as "C:\"
// with the caret clamped there, so X split the value ("|C:\X|keep|"); the cell is found again when its closing pipe
// is escaped. Undoing a word after a typed "\ " dropped the space ("|C:\from|keep|"); it stays.
// Review r9: an undo or redo writing the backslash and a typed or pasted space together (an undo of a whole-cell
// replacement, a redo of a paste) still dropped the space. Guard spaces are on record with the history instead.
// Review r10: "\" and Space typed together (one undo step), undone and redone, still dropped the space: the joined
// history event flipped a stale guard back on. The record's undo now follows what each change did to it.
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
    // A table with no body rows has header cells only (review r3).
    check(await until(() => run((path) => ws.active.path === path && !!document.querySelector('.workspace-tabs.mod-active .cm-table-widget th'), path)), `${path} is open with its table drawn`);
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
  // --- Review r1
  const redo = async () => {
    await key('Control', 2); await key('Shift', 10);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Z', code: 'KeyZ', modifiers: 10, windowsVirtualKeyCode: 90 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Z', code: 'KeyZ', modifiers: 10, windowsVirtualKeyCode: 90 });
    await key('Shift', 2, 'keyUp'); await key('Control', 0, 'keyUp'); await sleep(250);
  };
  const command = async (name) => {
    await chord('p');
    await until(() => run(() => !!document.querySelector('.prompt-input')));
    await send('Input.insertText', { text: name }); await sleep(150);
    await until(() => run((name) => document.querySelector('.suggestion-item.is-selected')?.textContent.includes(name), name));
    await press('Enter'); await sleep(400);
    if (await run(() => !!document.querySelector('.prompt-input'))) { await press('Escape'); await sleep(200); }
  };
  const lineAt = (text, dx = 10) => run((text, dx) => {
    const l = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-line')].find((l) => l.textContent === text);
    if (!l) return null;
    const r = l.getBoundingClientRect();
    return { x: Math.round(dx < 0 ? r.x + Math.min(r.width - 4, 400) : r.x + dx), y: Math.round(r.y + r.height / 2) };
  }, text, dx);
  const cellTexts = () => run(() => [...document.querySelectorAll('.workspace-tabs.mod-active .cm-table-widget tr')].map((tr) => [...tr.cells].map((c) => c.textContent)));
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('Templates/Abc body.md', 'ABC');
    await api.createNote('Templates/Xonly.md', 'X');
    await api.createNote('Templates/Win path.md', 'C:\\dir\\');
    await api.createNote('Templates/New table.md', '|c|d|\n|---|---|\n|z|w|');
    await ws.vault.refreshFiles();
  });

  // Ctrl+End into a table that ends the note, then a template straight away: into the last cell.
  await open('SU/R1 ctrl end template.md', 'para\n\n' + table);
  await click(await lineAt('para')); await sleep(200);
  await ctrl('End');
  await insert('Abc body');
  const abc = 'para\n\n|a|b|\n|---|---|\n|x|yABC|';
  check(await doc() === abc, `Ctrl+End, then a template: it goes into the last cell, not after the closing pipe (${JSON.stringify(await doc())})`);
  await undo();
  check(await doc() === 'para\n\n' + table, `one Ctrl+Z takes it back (${JSON.stringify(await doc())})`);
  await redo();
  check(await doc() === abc, `Ctrl+Shift+Z puts it back (${JSON.stringify(await doc())})`);

  // Between a backslash and the pipe it escapes: the pipe stays escaped, the row keeps two cells.
  await open('SU/R1 escaped.md', 'p\n\n|a|b|\n|---|---|\n|a\\|b|y|\n\nafter\n');
  await click(await cell('a|b')); await sleep(300);
  await press('Home'); await press('ArrowRight'); await press('ArrowRight'); await sleep(150);
  await insert('Xonly');
  check(await doc() === 'p\n\n|a|b|\n|---|---|\n|a\\X\\|b|y|\n\nafter\n', `a template between "\\" and "|" keeps the pipe escaped (${JSON.stringify(await doc())})`);
  await press('Escape'); await sleep(300);
  const escapedRows = await cellTexts();
  check(JSON.stringify(escapedRows[1]) === JSON.stringify(['a\\X|b', 'y']), `the row still has two cells, reading "a\\X|b" and "y" (${JSON.stringify(escapedRows)})`);

  // A template ending in a backslash, at the end of a cell: the closing pipe is not escaped.
  await open('SU/R1 path.md', table + '\n\nafter\n');
  await click(await cell('y')); await sleep(300);
  await press('End'); await sleep(150);
  await insert('Win path');
  check(await doc() === '|a|b|\n|---|---|\n|x|yC:\\dir\\ |\n\nafter\n', `a trailing backslash is kept off the closing pipe (${JSON.stringify(await doc())})`);
  const pathRows = await cellTexts();
  check(JSON.stringify(pathRows[1]?.[0]) === '"x"' && pathRows[1]?.length === 2, `the row keeps its two cells (${JSON.stringify(pathRows)})`);
  await undo();
  check(await doc() === table + '\n\nafter\n', `one Ctrl+Z takes it back (${JSON.stringify(await doc())})`);

  // The whole table selected (forward, the head after the closing pipe): no cell opens, Backspace deletes it all.
  await open('SU/R1 whole.md', table);
  await command('Toggle Live Preview/Source mode');
  await click(await lineAt('|a|b|')); await sleep(200);
  await chord('a'); await sleep(150);
  await command('Toggle Live Preview/Source mode');
  await sleep(300);
  const whole = await run(() => ({ mode: ws.active.mode, from: ws.view.state.selection.main.from, to: ws.view.state.selection.main.to, cells: document.querySelectorAll('.workspace-tabs.mod-active .cm-table-cell').length }));
  check(whole.mode === 'live' && whole.from === 0 && whole.to === table.length && whole.cells === 0 && await focus() === 'note', `the whole table selected stays the note's selection: no cell opens (${JSON.stringify(whole)}, ${await focus()})`);
  await press('Backspace'); await sleep(200);
  check(await doc() === '', `Backspace deletes the whole selection (${JSON.stringify(await doc())})`);

  // Two cursors, the main one after the last row's closing pipe: they stay the note's.
  await open('SU/R1 cursors.md', 'para line\n\n' + table);
  await command('Toggle Live Preview/Source mode');
  await click(await lineAt('|---|---|', -1)); await sleep(200);
  await press('End'); await sleep(100);
  await command('Add cursor below');
  await command('Toggle Live Preview/Source mode');
  await sleep(300);
  const cursors = await run(() => ({ mode: ws.active.mode, ranges: ws.view.state.selection.ranges.length, cells: document.querySelectorAll('.workspace-tabs.mod-active .cm-table-cell').length }));
  check(cursors.mode === 'live' && cursors.ranges === 2 && cursors.cells === 0 && await focus() === 'note', `two cursors stay the note's: no cell opens (${JSON.stringify(cursors)}, ${await focus()})`);

  // Ctrl+End and Ctrl+Home from a cell, past another table.
  const two = '|a|b|\n|---|---|\n|x|y|\n\nmiddle one\n\nmiddle two\n\n|c|d|\n|---|---|\n|z|w|';
  await open('SU/R1 two tables.md', two);
  await click(await cell('y')); await sleep(300);
  await press('End'); await type('1'); await ctrl('End'); await type('Q'); await sleep(300);
  check(await doc() === '| a   | b   |\n| --- | --- |\n| x   | y1  |\n\nmiddle one\n\nmiddle two\n\n|c|d|\n|---|---|\n|z|wQ|',
    `Ctrl+End from the first table: re-padded, and typing goes at the note's end, in the last table's last cell (${JSON.stringify(await doc())})`);
  for (let i = 0; i < 4 && await doc() !== two; i++) await undo();
  check(await doc() === two, `undo gives back the note exactly (${JSON.stringify(await doc())})`);
  await open('SU/R1 two tables up.md', two);
  await click(await cell('w')); await sleep(300);
  await press('End'); await type('2'); await ctrl('Home'); await type('H'); await sleep(300);
  check(await doc() === '|Ha|b|\n|---|---|\n|x|y|\n\nmiddle one\n\nmiddle two\n\n| c   | d   |\n| --- | --- |\n| z   | w2  |',
    `Ctrl+Home from the second table: re-padded, and typing goes at the note's start, in the first table's first cell (${JSON.stringify(await doc())})`);

  // Source mode: a template over a selected table goes in as written.
  const swap = 'para\n\n|a|b|\n|---|---|\n|x|y|\n\nafter\n';
  await open('SU/R1 source.md', swap);
  await command('Toggle Live Preview/Source mode');
  await click(await lineAt('|a|b|')); await sleep(200);
  await press('Home'); await press('ArrowDown', 8); await press('ArrowDown', 8); await press('End', 8); await sleep(150);
  check(await run(() => { const s = ws.view.state.selection.main; return ws.view.state.sliceDoc(s.from, s.to); }) === table, 'Source mode: the table is selected');
  await insert('New table');
  check(await doc() === 'para\n\n|c|d|\n|---|---|\n|z|w|\n\nafter\n', `Source mode: the template replaces the table as written (${JSON.stringify(await doc())})`);
  await command('Toggle Live Preview/Source mode');

  // A right-click below a table that ends the note: in the pane's margin (where a left click starts the line
  // below it), and on the editor's empty space below it, which opens the editor's menu.
  await open('SU/R1 right click.md', table);
  const spots = await run(() => {
    const t = document.querySelector('.workspace-tabs.mod-active .cm-table-widget').getBoundingClientRect();
    const box = document.querySelector('.workspace-tabs.mod-active .view-content').getBoundingClientRect();
    const y = Math.round(t.bottom + 80);
    const margin = { x: Math.round(box.x + 12), y };
    const hit = document.elementFromPoint(margin.x, margin.y);
    return { margin, below: { x: Math.round(t.x + 40), y }, hit: hit?.className ?? null };
  });
  check(/view-content|markdown-sizer/.test(spots.hit ?? ''), `the margin spot is the pane's margin (${spots.hit})`);
  await click(spots.margin, 'right'); await sleep(300);
  await press('Escape'); await sleep(150);
  check(await doc() === table, `a right-click in the margin below the table leaves the note alone (${JSON.stringify(await doc())})`);
  await click(spots.below, 'right'); await sleep(300);
  const menu = await run(() => !!document.querySelector('.menu'));
  await press('Escape'); await sleep(150);
  check(menu && await doc() === table, `a right-click on the space below opens the menu and leaves the note alone (menu ${menu}, ${JSON.stringify(await doc())})`);
  await click(spots.margin); await sleep(200);
  await type('k'); await sleep(200);
  check(await doc() === table + '\n\nk', `a left click in the same margin still starts the line below the table (${JSON.stringify(await doc())})`);
  // --- Review r2
  const drawn = () => run(() => [...document.querySelectorAll('.workspace-tabs.mod-active .cm-table-widget tr')].map((tr) => [...tr.cells].map((c) => c.textContent)));

  // A table with no body rows, ending the note: Ctrl+End, then a template, into the header's last cell.
  const headerOnly = 'para\n\n|a|b|\n|---|---|';
  await open('SU/R2 header only.md', headerOnly);
  await click(await lineAt('para')); await sleep(200);
  await ctrl('End');
  await insert('Abc body');
  check(await doc() === 'para\n\n|a|bABC|\n|---|---|', `Ctrl+End to a table with no body rows, then a template: into the header's last cell (${JSON.stringify(await doc())})`);
  check(JSON.stringify(await drawn()) === JSON.stringify([['a', 'bABC']]), `the drawn header reads a, bABC (${JSON.stringify(await drawn())})`);
  await undo();
  check(await doc() === headerOnly, `one Ctrl+Z takes it back (${JSON.stringify(await doc())})`);
  await redo();
  check(await doc() === 'para\n\n|a|bABC|\n|---|---|', `Ctrl+Shift+Z puts it back (${JSON.stringify(await doc())})`);

  // A short last row: the caret is shown in the cell it lacks, and the template is written as that cell.
  const shortRow = 'para\n\n|a|b|\n|---|---|\n|x|';
  const shortDone = 'para\n\n|a|b|\n|---|---|\n|x| Line one<br>Line \\| two<br> |';
  await open('SU/R2 short row.md', shortRow);
  await click(await lineAt('para')); await sleep(200);
  await ctrl('End');
  await insert('Cell lines');
  check(await doc() === shortDone, `Ctrl+End to a short row, then a two-line template: written as the cell it lacks (${JSON.stringify(await doc())})`);
  const shortRows = await drawn();
  check(shortRows.length === 2 && shortRows[1].length === 2 && shortRows[1][0] === 'x' && /^Line one(<br>)?Line (\\)?\| two/.test(shortRows[1][1]), `the row still draws two cells, x and the template's lines (the open cell shows its source) (${JSON.stringify(shortRows)})`);
  await undo();
  check(await doc() === shortRow, `one Ctrl+Z takes it back (${JSON.stringify(await doc())})`);
  await redo();
  check(await doc() === shortDone, `Ctrl+Shift+Z puts it back (${JSON.stringify(await doc())})`);
  // The cell redo wrote is the one being edited, without its padding or closing pipe; typing goes into it (review r3).
  const redone = await run(() => document.querySelector('.workspace-tabs.mod-active .cm-table-cell .cm-content')?.textContent ?? null);
  check(await focus() === 'cell' && /^Line one<br>Line \\?\| two<br>$/.test(redone ?? ''), `after the redo the new cell is open with its own text (${await focus()}, ${JSON.stringify(redone)})`);
  await type('K'); await sleep(300);
  check(await doc() === shortDone.replace('two<br> |', 'two<br>K |'), `K typed there ends the row in "two<br>K |" (${JSON.stringify(await doc())})`);
  await undo();
  check(await doc() === shortDone, `Ctrl+Z takes back the K (${JSON.stringify(await doc())})`);
  await undo();
  check(await doc() === shortRow, `a second Ctrl+Z takes back the template (${JSON.stringify(await doc())})`);

  // A table in a quote, ending the note, below a top-level table.
  const quoted = '|c|d|\n|---|---|\n|z|w|\n\n> |a|b|\n> |---|---|\n> |x|y|';
  await open('SU/R2 quoted.md', quoted);
  const underQuote = await run(() => {
    const lines = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-line')];
    const last = lines[lines.length - 1].getBoundingClientRect();
    const s = ws.view.scrollDOM.getBoundingClientRect();
    return { x: Math.round(last.x + 40), y: Math.round(Math.min(last.bottom + 60, s.bottom - 10)) };
  });
  await click(underQuote); await sleep(300);
  check(await doc() === quoted && await run(() => ws.view.state.selection.main.head) === quoted.length, `a click below a quoted table at the note's end puts the caret there and adds no lines (${JSON.stringify(await doc())})`);
  await insert('Cell lines');
  check(await doc() === quoted + 'Line one\nLine | two\n', `a template at the end of a quoted table's source goes in as written (${JSON.stringify(await doc())})`);
  await undo();
  check(await doc() === quoted, `one Ctrl+Z takes it back (${JSON.stringify(await doc())})`);
  // The same caret reached by keyboard (a click on the row's text, then End), not by the click below, in a note
  // the click below never touched.
  await open('SU/R2 quoted keys.md', quoted);
  await click(await run(() => {
    const lines = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-line')];
    const r = lines[lines.length - 1].getBoundingClientRect();
    return { x: Math.round(r.x + 12), y: Math.round(r.y + r.height / 2) };
  })); await sleep(200);
  await press('End'); await sleep(150);
  check(await run(() => ws.view.state.selection.main.head) === quoted.length, 'End puts the caret after the quoted row');
  await insert('Cell lines');
  check(await doc() === quoted + 'Line one\nLine | two\n', `a template at a caret moved there by keyboard goes in as written (${JSON.stringify(await doc())})`);
  await undo();
  check(await doc() === quoted, `one Ctrl+Z takes it back (${JSON.stringify(await doc())})`);
  await click(await cell('w')); await sleep(300);
  await press('End'); await sleep(150);
  await insert('Cell lines');
  check(await doc() === '|c|d|\n|---|---|\n|z|wLine one<br>Line \\| two<br>|\n\n> |a|b|\n> |---|---|\n> |x|y|', `the top-level table beside it still takes the template into its cell (${JSON.stringify(await doc())})`);

  // A table shown as source by its "Edit this block" button: the template goes in as written.
  await open('SU/R2 source button.md', 'para\n\n' + table + '\n\nafter\n');
  const box = await run(() => { const r = document.querySelector('.workspace-tabs.mod-active .cm-table-widget').getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y }); await sleep(300);
  const button = await run(() => {
    const b = document.querySelector('.workspace-tabs.mod-active .cm-table-widget .embed-actions .embed-action');
    if (!b || getComputedStyle(b.parentElement).opacity === '0') return null;
    const r = b.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  });
  check(!!button, 'hovering the table shows its "Edit this block" button');
  if (button) {
    await click(button); await sleep(300);
    check(await run(() => !document.querySelector('.workspace-tabs.mod-active .cm-table-widget')), 'the table shows its source');
    await press('ArrowDown'); await press('ArrowDown'); await press('End'); await sleep(150);
    check(await run(() => ws.view.state.selection.main.head) === 'para\n\n|a|b|\n|---|---|\n|x|y|'.length, 'the caret is after the last row');
    await insert('Cell lines');
    check(await doc() === 'para\n\n' + table + 'Line one\nLine | two\n\n\nafter\n', `a template in the table's source goes in as written (${JSON.stringify(await doc())})`);
  }
  // --- Review r4
  const cellText = () => run(() => document.querySelector('.workspace-tabs.mod-active .cm-table-cell .cm-content')?.textContent ?? null);
  // A space, a pause (its own undo step), a word, then undo: the caret stays after the space.
  await open('SU/R4 space.md', 'para\n\n|a|b|\n|---|---|\n|New|y|\n\nafter\n');
  await click(await cell('New')); await sleep(300);
  await press('End'); await type(' '); await sleep(800); await type('York'); await sleep(200);
  await undo();
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|New |y|\n\nafter\n' && await focus() === 'cell' && await cellText() === 'New ', `undoing the word keeps the typed space in the open cell (${JSON.stringify(await doc())}, ${await focus()}, ${JSON.stringify(await cellText())})`);
  await type('Jersey'); await press('Escape'); await sleep(300);
  check(await doc() === 'para\n\n| a          | b   |\n| ---------- | --- |\n| New Jersey | y   |\n\nafter\n', `typing on gives "New Jersey" (${JSON.stringify(await doc())})`);

  // A backslash, a pause, a word, then undo: the open cell stays "C:\", and replacing it leaves the next cell.
  await open('SU/R4 path.md', 'para\n\n|a|b|\n|---|---|\n|C:|keep|\n\nafter\n');
  await click(await cell('C:')); await sleep(300);
  await press('End'); await type('\\'); await sleep(800); await type('dir'); await sleep(200);
  await undo();
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|C:\\ |keep|\n\nafter\n' && await focus() === 'cell' && await cellText() === 'C:\\', `undoing the word leaves the open cell as "C:\\", not "C:\\|keep" (${JSON.stringify(await doc())}, ${await focus()}, ${JSON.stringify(await cellText())})`);
  await chord('a'); await type('X'); await press('Escape'); await sleep(300);
  check(await doc() === 'para\n\n| a   | b    |\n| --- | ---- |\n| X   | keep |\n\nafter\n', `select-all and X replace the path only; "keep" stays (${JSON.stringify(await doc())})`);
  // --- Review r5: the same steps, then a template from the palette
  await run(async () => { const { api } = await import('/src/api.ts'); await api.createNote('Templates/Jersey.md', 'Jersey'); await ws.vault.refreshFiles(); });
  const pathRow = 'para\n\n|a|b|\n|---|---|\n|C:|keep|\n\nafter\n';
  for (const [name, pause] of [['after an undo', true], ['straight away', false]]) {
    await open(`SU/R5 path ${pause ? 'undo' : 'now'}.md`, pathRow);
    await click(await cell('C:')); await sleep(300);
    await press('End'); await type('\\');
    if (pause) { await sleep(800); await type('dir'); await sleep(200); await undo(); }
    await sleep(200);
    await chord('a'); await sleep(150);
    await insert('Xonly');
    check(await doc() === 'para\n\n|a|b|\n|---|---|\n|X|keep|\n\nafter\n', `"C:\\" selected ${name}, the Xonly template: "|X|keep|" (${JSON.stringify(await doc())})`);
    await undo();
    check(await doc() === 'para\n\n|a|b|\n|---|---|\n|C:\\ |keep|\n\nafter\n', `one Ctrl+Z takes it back (${JSON.stringify(await doc())})`);
  }
  await open('SU/R5 space.md', 'para\n\n|a|b|\n|---|---|\n|New|y|\n\nafter\n');
  await click(await cell('New')); await sleep(300);
  await press('End'); await type(' '); await sleep(800); await type('York'); await sleep(200);
  await undo();
  await insert('Jersey');
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|New Jersey|y|\n\nafter\n', `after undoing "York", the Jersey template goes after the space: "|New Jersey|y|" (${JSON.stringify(await doc())})`);
  await undo();
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|New |y|\n\nafter\n', `one Ctrl+Z takes it back (${JSON.stringify(await doc())})`);
  // --- Review r6: a template that also adds properties, then undo
  const slashRow = 'para\n\n|a|b|\n|---|---|\n|C:\\ |keep|\n\nafter\n';
  for (const [name, next] of [['typing X', 'type'], ['the Xonly template', 'template']]) {
    const path = `SU/R6 path ${next}.md`;
    await open(path, pathRow);
    await click(await cell('C:')); await sleep(300);
    await press('End'); await type('\\'); await sleep(200);
    await chord('a'); await sleep(150);
    await insert('Cell meeting');
    const title = path.slice(3, -3);
    check(await doc() === `---\ntype: meeting\n---\npara\n\n|a|b|\n|---|---|\n|## ${title}<br>- [ ] |keep|\n\nafter\n`, `"C:\\" selected, the Cell meeting template: properties added, its body in the cell (${JSON.stringify(await doc())})`);
    await undo();
    check(await doc() === slashRow && await focus() === 'cell' && await cellText() === 'C:\\', `one Ctrl+Z restores the note and the open cell is "C:\\", not "C:\\|keep" (${JSON.stringify(await doc())}, ${await focus()}, ${JSON.stringify(await cellText())})`);
    if (next === 'type') {
      await chord('a'); await type('X'); await press('Escape'); await sleep(300);
      check(await doc() === 'para\n\n| a   | b    |\n| --- | ---- |\n| X   | keep |\n\nafter\n', `then ${name} replaces the path only; "keep" stays (${JSON.stringify(await doc())})`);
    } else {
      await insert('Xonly');
      check(await doc() === 'para\n\n|a|b|\n|---|---|\n|X|keep|\n\nafter\n', `then ${name} replaces the path only: "|X|keep|" (${JSON.stringify(await doc())})`);
      await undo();
      check(await doc() === slashRow, `one Ctrl+Z takes it back (${JSON.stringify(await doc())})`);
    }
  }
  // --- Review r7: the Markdown keeps the typed backslash apart from the closing pipe
  const keptRow = 'para\n\n|a|b|\n|---|---|\n|C:\\ |keep|\n\nafter\n';
  const replaced = 'para\n\n| a   | b    |\n| --- | ---- |\n| X   | keep |\n\nafter\n';
  const typeSlash = async (path, lead = false) => {
    await open(path, pathRow);
    await click(await cell('C:')); await sleep(300);
    if (lead) { await press('Home'); await type(' '); }
    await press('End'); await type('\\'); await sleep(200);
  };
  await typeSlash('SU/R7 drawn.md');
  check(await doc() === keptRow && await cellText() === 'C:\\', `a backslash typed at the end of a cell keeps a space before its closing pipe (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())})`);
  check(JSON.stringify((await drawn())[1]) === '["C:\\\\","keep"]', `the row still draws two cells, C:\\ and keep (${JSON.stringify(await drawn())})`);
  await press('Escape'); await sleep(300);
  check(await doc() === 'para\n\n| a   | b    |\n| --- | ---- |\n| C:\\ | keep |\n\nafter\n', `Escape re-pads two cells, "C:\\" and "keep" (${JSON.stringify(await doc())})`);
  // Grouped typing after the template (one undo step), undone, then the template undone: no history to run out of.
  await typeSlash('SU/R7 grouped.md');
  await chord('a'); await sleep(150);
  await insert('Cell meeting');
  const grouped = await doc();
  check(grouped === '---\ntype: meeting\n---\npara\n\n|a|b|\n|---|---|\n|## R7 grouped<br>- [ ] |keep|\n\nafter\n', `"C:\\" selected, the Cell meeting template replaces it and the space before the pipe (${JSON.stringify(grouped)})`);
  await sleep(800);
  await type('abcdefghijklmnopqrstuvwxyz'.repeat(5).slice(0, 110)); await sleep(300);
  for (let i = 0; i < 6 && await doc() !== grouped; i++) await undo();
  check(await doc() === grouped, 'Ctrl+Z takes back the 110 typed letters');
  await undo();
  check(await doc() === keptRow && await focus() === 'cell' && await cellText() === 'C:\\', `one more Ctrl+Z restores the note and the open cell is "C:\\" (${JSON.stringify(await doc())}, ${await focus()}, ${JSON.stringify(await cellText())})`);
  await chord('a'); await type('X'); await press('Escape'); await sleep(300);
  check(await doc() === replaced, `then select-all and X replace the path only; "keep" stays (${JSON.stringify(await doc())})`);
  // A leading space typed first (Home, Space, End).
  await typeSlash('SU/R7 lead.md', true);
  await chord('a'); await sleep(150);
  await insert('Cell meeting');
  await undo();
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n| C:\\ |keep|\n\nafter\n' && await cellText() === ' C:\\', `with a typed leading space, Ctrl+Z gives back " C:\\" in the open cell (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())})`);
  await chord('a'); await type('X'); await press('Escape'); await sleep(300);
  check(await doc() === replaced, `then select-all and X replace the path only (${JSON.stringify(await doc())})`);
  // The r6 steps, then Tab: the table has two cells, and Tab goes to keep.
  await typeSlash('SU/R7 tab.md');
  await chord('a'); await sleep(150);
  await insert('Cell meeting');
  await undo();
  check(JSON.stringify((await drawn())[1]) === '["C:\\\\","keep"]', `after the undo the row draws C:\\ and keep (${JSON.stringify(await drawn())})`);
  await press('Tab'); await sleep(300);
  check(await doc() === 'para\n\n| a   | b    |\n| --- | ---- |\n| C:\\ | keep |\n\nafter\n' && await cellText() === 'keep', `Tab re-pads two cells and opens keep (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())})`);
  check(JSON.stringify((await drawn())[1]) === '["C:\\\\","keep"]', `the drawing still reads C:\\ and keep (${JSON.stringify(await drawn())})`);
  // Redo of the backslash: the space is the pipe's; typing goes right after the backslash. A space typed after one stays.
  await typeSlash('SU/R7 redo.md');
  await sleep(600); await undo(); await redo();
  check(await doc() === keptRow && await cellText() === 'C:\\', `Ctrl+Shift+Z puts back "C:\\ |" with "C:\\" in the open cell (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())})`);
  await type('d'); await sleep(200);
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|C:\\d|keep|\n\nafter\n', `d typed then goes after the backslash (${JSON.stringify(await doc())})`);
  await press('Backspace'); await sleep(200);
  check(await doc() === keptRow && await cellText() === 'C:\\', `Backspace gives back "C:\\ |" (${JSON.stringify(await doc())})`);
  await type(' to'); await sleep(200);
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|C:\\ to|keep|\n\nafter\n' && await cellText() === 'C:\\ to', `a space typed after the backslash stays in the cell (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())})`);
  // An outside change away from the typed text and back, the caret put in keep: keep's cell opens.
  await typeSlash('SU/R7 outside.md');
  await run(() => ws.view.dispatch({ changes: { from: 0, insert: 'z' } })); await sleep(200);
  await run(() => { const d = ws.view.state.doc.toString(); ws.view.dispatch({ changes: { from: 0, to: 1 }, selection: { anchor: d.indexOf('keep') + 1 } }); });
  await sleep(300);
  check(await doc() === keptRow && await cellText() === 'keep', `an outside change back to the same text with the caret in keep opens keep (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())})`);
  // --- Review r8
  const innerCaret = () => run(() => { const c = document.querySelector('.workspace-tabs.mod-active .cm-table-cell .cm-content'); const v = c?.cmTile?.root?.view ?? c?.cmView?.view; return v ? v.state.selection.main.head : null; });
  const genuine = 'para\n\n|a|b|\n|---|---|\n|C:\\|keep|\n\nafter\n';
  // An outside change takes the space away again with the caret put in keep: the cell is the row's one cell again.
  const spaceAway = async (name) => {
    await run(() => { const d = ws.view.state.doc.toString(); const at = d.indexOf('\\ |keep') + 1; ws.view.dispatch({ changes: { from: at, to: at + 1 }, selection: { anchor: d.indexOf('keep') + 1 } }); });
    await sleep(300);
    check(await doc() === genuine && await cellText() === 'C:\\|keep' && await innerCaret() === 6, `${name}: taken away again with the caret in keep, the open cell is "C:\\|keep", caret in keep (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())}, ${await innerCaret()})`);
    check(JSON.stringify((await drawn())[1]) === '["C:\\\\|keep",""]', `${name}: the row draws one cell (${JSON.stringify(await drawn())})`);
    await type('X'); await sleep(200);
    check(await doc() === 'para\n\n|a|b|\n|---|---|\n|C:\\|keXep|\n\nafter\n', `${name}: X goes into keep, in the same cell (${JSON.stringify(await doc())})`);
  };
  await open('SU/R8 genuine.md', genuine);
  await click(await run(() => { const r = document.querySelector('.workspace-tabs.mod-active .cm-table-widget td').getBoundingClientRect(); return { x: Math.round(r.x + 8), y: Math.round(r.y + r.height / 2) }; }));
  await sleep(300);
  check(await cellText() === 'C:\\|keep', `the file's own "|C:\\|keep|" opens as one cell (${JSON.stringify(await cellText())})`);
  await run(() => { const d = ws.view.state.doc.toString(); const at = d.indexOf('\\|keep') + 1; ws.view.dispatch({ changes: { from: at, insert: ' ' }, selection: { anchor: at - 1 } }); });
  await sleep(300);
  check(await doc() === keptRow && await cellText() === 'C:\\', `an outside change adding a space before the pipe makes it two cells, "C:\\" open (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())})`);
  await spaceAway('the file\'s own escaped pipe');
  await typeSlash('SU/R8 typed.md');
  await spaceAway('a typed backslash');
  // Backslash, space, a pause, a word, then undo: the typed space stays, and the next word goes after it.
  await typeSlash('SU/R8 space.md');
  await type(' '); await sleep(800); await type('to'); await sleep(200);
  await undo();
  check(await doc() === keptRow && await cellText() === 'C:\\ ' && await innerCaret() === 4, `undoing "to" keeps the typed space in the open cell, caret after it (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())}, ${await innerCaret()})`);
  await type('from'); await sleep(200);
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|C:\\ from|keep|\n\nafter\n', `"from" then gives "|C:\\ from|keep|" (${JSON.stringify(await doc())})`);
  // Undoing a letter typed after the backslash: the space is the pipe's again. Undoing and redoing a typed space.
  await typeSlash('SU/R8 undo d.md');
  await sleep(800); await type('d'); await sleep(800);
  await undo();
  check(await doc() === keptRow && await cellText() === 'C:\\', `undoing d gives back "C:\\ |" with "C:\\" open (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())})`);
  await type('e'); await sleep(200);
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|C:\\e|keep|\n\nafter\n', `e then goes right after the backslash (${JSON.stringify(await doc())})`);
  await press('Backspace'); await sleep(800);
  await type(' '); await sleep(800);
  await undo();
  check(await doc() === keptRow && await cellText() === 'C:\\', `undoing a typed space after the backslash gives "C:\\" (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())})`);
  await redo();
  check(await doc() === keptRow && await cellText() === 'C:\\ ', `redoing it gives "C:\\ " (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())})`);
  await type('x'); await sleep(200);
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|C:\\ x|keep|\n\nafter\n', `x then goes after the space (${JSON.stringify(await doc())})`);
  // --- Review r9
  const innerSel = () => run(() => { const c = document.querySelector('.workspace-tabs.mod-active .cm-table-cell .cm-content'); const v = c?.cmTile?.root?.view ?? c?.cmView?.view; return v ? [v.state.selection.main.anchor, v.state.selection.main.head] : null; });
  const pasteCell = (text) => run((text) => {
    const c = document.querySelector('.workspace-tabs.mod-active .cm-table-cell .cm-content');
    const data = new DataTransfer(); data.setData('text/plain', text);
    c.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
  const spaced = 'para\n\n|a|b|\n|---|---|\n|C:\\ from|keep|\n\nafter\n';
  // A typed "\ ", the whole cell replaced by X, then undo: the restored selection is all of "C:\ ".
  await typeSlash('SU/R9 whole.md');
  await type(' '); await sleep(800);
  await chord('a'); await type('X'); await sleep(800);
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|X|keep|\n\nafter\n', `select-all and X replace "C:\\ " (${JSON.stringify(await doc())})`);
  await undo();
  check(await doc() === keptRow && await cellText() === 'C:\\ ' && JSON.stringify(await innerSel()) === '[0,4]', `undo gives back "C:\\ " in the open cell, all of it selected (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())}, ${JSON.stringify(await innerSel())})`);
  await press('End'); await type('from'); await sleep(200);
  check(await doc() === spaced, `End and "from" then give "|C:\\ from|keep|" (${JSON.stringify(await doc())})`);
  // "\ " pasted in one go, undone and redone: the space is the paste's.
  await open('SU/R9 paste.md', pathRow);
  await click(await cell('C:')); await sleep(300);
  await press('End'); await pasteCell('\\ '); await sleep(800);
  check(await doc() === keptRow && await cellText() === 'C:\\ ', `a pasted "\\ " stays in the cell (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())})`);
  await undo(); await redo();
  check(await doc() === keptRow && await cellText() === 'C:\\ ' && JSON.stringify(await innerSel()) === '[4,4]', `undone and redone, the open cell is "C:\\ ", caret after the space (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())}, ${JSON.stringify(await innerSel())})`);
  await type('from'); await sleep(200);
  check(await doc() === spaced, `"from" then gives "|C:\\ from|keep|" (${JSON.stringify(await doc())})`);
  // A bare backslash pasted, undone and redone: its space is the pipe's.
  await open('SU/R9 paste bare.md', pathRow);
  await click(await cell('C:')); await sleep(300);
  await press('End'); await pasteCell('\\'); await sleep(800);
  await undo(); await redo();
  check(await doc() === keptRow && await cellText() === 'C:\\' && JSON.stringify(await innerSel()) === '[3,3]', `a pasted bare backslash undone and redone: "C:\\", caret after it (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())}, ${JSON.stringify(await innerSel())})`);
  await type('from'); await sleep(200);
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|C:\\from|keep|\n\nafter\n', `"from" then goes right after the backslash (${JSON.stringify(await doc())})`);
  // A template ending in a backslash, undone and redone: its space is the pipe's too.
  await open('SU/R9 template.md', pathRow);
  await click(await cell('C:')); await sleep(300);
  await chord('a'); await sleep(150);
  await insert('Win path');
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|C:\\dir\\ |keep|\n\nafter\n' && await cellText() === 'C:\\dir\\', `the Win path template over "C:": "|C:\\dir\\ |keep|", "C:\\dir\\" open (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())})`);
  await undo(); await redo();
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|C:\\dir\\ |keep|\n\nafter\n' && await cellText() === 'C:\\dir\\', `undone and redone, the open cell is "C:\\dir\\" (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())})`);
  // --- Review r10: keys typed together are one undo step
  // "\" and Space within 500 ms, then a pause: one undo takes both, one redo gives both back, and the space is the user's.
  await open('SU/R10 grouped.md', pathRow);
  await click(await cell('C:')); await sleep(300);
  await press('End'); await type('\\ '); await sleep(800);
  check(await doc() === keptRow && await cellText() === 'C:\\ ' && JSON.stringify(await innerSel()) === '[4,4]', `"\\" and Space typed together: "C:\\ ", caret 4 (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())}, ${JSON.stringify(await innerSel())})`);
  await undo();
  check(await doc() === pathRow && await cellText() === 'C:', `one undo takes both keys away (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())})`);
  await redo();
  check(await doc() === keptRow && await cellText() === 'C:\\ ' && JSON.stringify(await innerSel()) === '[4,4]', `one redo gives "C:\\ " back, caret 4 (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())}, ${JSON.stringify(await innerSel())})`);
  await type('from'); await sleep(300);
  check(await doc() === spaced, `"from" then gives "|C:\\ from|keep|" (${JSON.stringify(await doc())})`);
  // "\" and d together, undone and redone: no space; x goes after the d.
  await open('SU/R10 grouped d.md', pathRow);
  await click(await cell('C:')); await sleep(300);
  await press('End'); await type('\\d'); await sleep(800);
  await undo();
  check(await doc() === pathRow, `one undo takes "\\d" away (${JSON.stringify(await doc())})`);
  await redo(); await type('x'); await sleep(300);
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|C:\\dx|keep|\n\nafter\n', `redone and x: "|C:\\dx|keep|" (${JSON.stringify(await doc())})`);
  // Letters and "\" together, undone and redone: the space is the pipe's again.
  await open('SU/R10 grouped bare.md', pathRow);
  await click(await cell('C:')); await sleep(300);
  await press('End'); await type('ab\\'); await sleep(800);
  await undo();
  check(await doc() === pathRow, `one undo takes "ab\\" away (${JSON.stringify(await doc())})`);
  await redo();
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|C:ab\\ |keep|\n\nafter\n' && await cellText() === 'C:ab\\' && JSON.stringify(await innerSel()) === '[5,5]', `redone: "C:ab\\", caret 5 (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())}, ${JSON.stringify(await innerSel())})`);
  await type('from'); await sleep(300);
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|C:ab\\from|keep|\n\nafter\n', `"from" then goes right after the backslash (${JSON.stringify(await doc())})`);
  // A typed "\" (pause), then Space and Backspace together: undone and redone, the guard is still the pipe's.
  await typeSlash('SU/R10 space back.md'); await sleep(600);
  await type(' '); await press('Backspace'); await sleep(800);
  check(await doc() === keptRow && await cellText() === 'C:\\', `Space then Backspace after "\\": "C:\\" (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())})`);
  await undo();
  // One undo takes Space and Backspace together: had it taken only the Backspace, the cell would be "C:\ " (4).
  check(await doc() === keptRow && await cellText() === 'C:\\' && JSON.stringify(await innerSel()) === '[3,3]', `one undo takes Space and Backspace together: "C:\\", caret 3 (${JSON.stringify(await doc())}, ${JSON.stringify(await cellText())}, ${JSON.stringify(await innerSel())})`);
  await redo(); await type('x'); await sleep(300);
  check(await doc() === 'para\n\n|a|b|\n|---|---|\n|C:\\x|keep|\n\nafter\n', `undone, redone and x: "|C:\\x|keep|" (${JSON.stringify(await doc())})`);
});
