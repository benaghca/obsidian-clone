// S1208 SY: a working day in the real app (rebuild/S1208_SY_FINDINGS.md).
//
// A. Typing a table by hand: the key that made the delimiter row valid drew the table and sent the caret into a
//    header cell, so the rest of the delimiter row went into the header ("| a | b-- \| |"). A table that typing
//    makes around the caret shows its source while the caret stays in it; Enter after a row starts the next line.
// B. A row typed on the line under a drawn table: its first "|" joined the table and sent the caret into a cell,
//    so the rest of the row was escaped into it ("| 3 \| 4 \|"). It goes in as typed.
// SW 8. Emptying the first cell of a table written without outer pipes left " | 2", which is one cell "2" (an outer
//    pipe is optional), so the row moved left under the wrong headers. The table's lines get their leading pipe.
// C. A click in a cell of a table drawn in a callout put the caret on the callout's first line, so typed keys went
//    into its title. It goes to the cell's text in the quoted lines.
// Review r1:
// - A first cell left holding only spaces moved the row left just as an empty one did ("  | 2").
// - A click in a cell that a callout table's short row lacks put the caret in the cell before it ("Qtwo"). The row
//   gets the missing cells, after its quote prefix.
// Review r2: Tab or Enter after such a click rewrote the quoted lines as a top-level table, out of the callout. They
//   move between the cells of the quoted source (a new row after the last one) and rewrite nothing.
// Review r3: they went by the cells written, not the drawn columns. Enter above a cell a short row lacks selected its
//   neighbour, Tab passed the blank over, and Enter from a cell past the header's columns put the caret outside the
//   new row (outside the note at its end).
// Review r4: with more than one space between nested quote marks (">  > | a |") the inner ">" was read as a cell. The
//   R2 and R3 cases run with that prefix too.
// Review r5: Enter on a selection from the callout's title into the table's header went to a body cell, so typing
//   replaced text outside the selection. The keys move only from a caret or a selection inside one cell.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, chord, click, check }) => {
  const until = async (test, tries = 60) => { for (let i = 0; i < tries; i++) { if (await test()) return true; await sleep(50); } return false; };
  const type = async (text) => {
    for (const c of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c, unmodifiedText: c });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: c });
      await sleep(15);
    }
  };
  const doc = () => run(() => ws.view.state.doc.toString());
  const drawn = () => run(() => [...document.querySelectorAll('.workspace-tabs.mod-active .cm-table-widget tr')].map((tr) => [...tr.cells].map((c) => c.textContent.trim())));
  const open = async (path, content) => {
    await run(async (path, content) => {
      const { api } = await import('/src/api.ts');
      await api.createNote(path, content); await ws.vault.refreshFiles(); await ws.open(path);
    }, path, content);
    check(await until(() => run((path) => ws.active.path === path && !!ws.view, path)), `${path} is open`);
    await sleep(300);
  };
  const caretAtEnd = async () => {
    await run(() => { ws.view.focus(); ws.view.dispatch({ selection: { anchor: ws.view.state.doc.length } }); });
    await sleep(150);
  };
  const clickText = (text) => run((text) => {
    const line = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-line')].find((l) => l.textContent.trim() === text);
    const r = line.getBoundingClientRect();
    return { x: Math.round(r.x + 30), y: Math.round(r.y + r.height / 2) };
  }, text);

  await run(async () => { const { api } = await import('/src/api.ts'); await api.createFolder('SY'); });

  // --- A. A table typed by hand, key by key.
  await open('SY/Typed.md', 'Plan:\n\n\n\nAfter\n');
  await run(() => { ws.view.focus(); ws.view.dispatch({ selection: { anchor: 'Plan:\n\n'.length } }); });
  await sleep(150);
  await type('| Task | Owner |'); await press('Enter');
  await type('| --- | --- |'); await press('Enter');
  await type('| Ship | Ada |');
  await sleep(300);
  const typed = '| Task | Owner |\n| --- | --- |\n| Ship | Ada |';
  check(await doc() === `Plan:\n\n${typed}\n\nAfter\n`, `the table goes in as typed (${JSON.stringify(await doc())})`);
  check(await run(() => !document.querySelector('.workspace-tabs.mod-active .cm-table-widget')), 'it shows its source while the caret is in it');
  await click(await clickText('After')); await sleep(400);
  check(JSON.stringify(await drawn()) === JSON.stringify([['Task', 'Owner'], ['Ship', 'Ada']]), `leaving it draws the table (${JSON.stringify(await drawn())})`);

  // --- B. A row typed on the line under a drawn table.
  await open('SY/Row below.md', '| a | b |\n| --- | --- |\n| 1 | 2 |\n');
  check(await until(async () => (await drawn()).length === 2), 'the table is drawn');
  await caretAtEnd();
  await type('| 3 | 4 |');
  await sleep(300);
  check(await doc() === '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |', `the row goes in as typed (${JSON.stringify(await doc())})`);
  await press('Enter'); await press('Enter'); await type('After'); await sleep(400);
  check(await doc() === '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n\nAfter', `Enter after it starts the next line (${JSON.stringify(await doc())})`);
  check(JSON.stringify(await drawn()) === JSON.stringify([['a', 'b'], ['1', '2'], ['3', '4']]), `and the table draws with the new row (${JSON.stringify(await drawn())})`);

  // A drawn cell still takes Enter to the cell below (as before).
  const one = await run(() => { const td = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-table-widget td')].find((td) => td.textContent.trim() === '1'); const r = td.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; });
  await click(one); await sleep(300);
  await press('Enter'); await sleep(200); await type('X'); await press('Escape'); await sleep(400);
  check(await doc() === '| a   | b   |\n| --- | --- |\n| 1   | 2   |\n| X   | 4   |\n\nAfter', `Enter in a drawn cell goes to the cell below (${JSON.stringify(await doc())})`);

  // --- SW 8. The first cell of a table without outer pipes, emptied.
  const cellAt = (text) => run((text) => {
    const td = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-table-widget td, .workspace-tabs.mod-active .cm-table-widget th')].find((td) => td.textContent.trim() === text);
    if (!td) return null;
    const r = td.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  }, text);
  const pipeless = 'a | b\n--- | ---\n1 | 2\n3 | 4';
  await open('SY/Pipeless.md', `${pipeless}\n\nAfter\n`);
  check(await until(async () => (await drawn()).length === 3), 'the pipe-less table is drawn');
  await click(await cellAt('1')); await sleep(300);
  await press('End'); await press('Backspace'); await sleep(300);
  check(await doc() === '|a | b\n|--- | ---\n| | 2\n|3 | 4\n\nAfter\n', `emptying a row's first cell gives the table's lines their leading pipe (${JSON.stringify(await doc())})`);
  await type('9'); await sleep(300);
  check(/^\| *9 *\| 2$/m.test(await doc()) && (await doc()).startsWith('|a | b\n|--- | ---\n|'), `typing on fills that cell (${JSON.stringify(await doc())})`);
  await press('Backspace'); await sleep(200);
  await click(await clickText('After')); await sleep(400);
  check(JSON.stringify(await drawn()) === JSON.stringify([['a', 'b'], ['', '2'], ['3', '4']]), `the emptied cell stays under "a" and 2 under "b" (${JSON.stringify(await drawn())})`);
  await chord('z'); await sleep(300); await chord('z'); await sleep(300); await chord('z'); await sleep(300);
  check((await doc()).startsWith(pipeless), `undo gives the table back as written (${JSON.stringify(await doc())})`);
  // Only spaces left in the cell (review r1): typed over the text, or left when the last letter goes.
  for (const [name, keys] of [
    ['a space typed over it', async () => { await chord('a'); await type(' '); }],
    ['its letter deleted before a typed space', async () => { await press('End'); await type(' '); await press('Home'); await press('Delete'); }],
  ]) {
    const path = `SY/Pipeless ${name}.md`;
    await open(path, `${pipeless}\n\nAfter\n`);
    check(await until(async () => (await drawn()).length === 3), `${name}: the pipe-less table is drawn`);
    await click(await cellAt('1')); await sleep(300);
    await keys(); await sleep(300);
    const spaced = await run(() => ({ doc: ws.view.state.doc.toString(), head: ws.view.state.selection.main.head, inCell: !!document.activeElement?.closest('.cm-table-cell') }));
    check(/^\|a \| b\n\|--- \| ---\n\| {2}\| 2\n\|3 \| 4\n\nAfter\n$/.test(spaced.doc) && spaced.inCell, `${name}: the lines get their leading pipe, the space after the row's own (${JSON.stringify(spaced)})`);
    const rowAt = spaced.doc.indexOf('|  | 2');
    check(spaced.head > rowAt && spaced.head <= rowAt + 2, `${name}: the caret stays in the cell (${spaced.head - rowAt})`);
    await click(await clickText('After')); await sleep(400);
    check(JSON.stringify(await drawn()) === JSON.stringify([['a', 'b'], ['', '2'], ['3', '4']]), `${name}: 2 stays under "b" after leaving (${JSON.stringify(await drawn())})`);
    for (let i = 0; i < 6 && await doc() !== `${pipeless}\n\nAfter\n`; i++) { await chord('z'); await sleep(250); }
    check(await doc() === `${pipeless}\n\nAfter\n`, `${name}: undo gives the source back as written (${JSON.stringify(await doc())})`);
  }
  // The header's first cell: the table stays a table.
  await open('SY/Pipeless header.md', `${pipeless}\n\nAfter\n`);
  check(await until(async () => (await drawn()).length === 3), 'the pipe-less table is drawn');
  await click(await cellAt('a')); await sleep(300);
  await press('End'); await press('Backspace'); await sleep(300);
  await click(await clickText('After')); await sleep(400);
  check(JSON.stringify(await drawn()) === JSON.stringify([['', 'b'], ['1', '2'], ['3', '4']]), `emptying the header's first cell keeps the table (${JSON.stringify(await drawn())}, ${JSON.stringify(await doc())})`);

  // --- C. A cell of a table in a callout.
  const callout = '# Mixed\n\n> [!note] Table inside\n> Some body text here.\n> | a | b |\n> | --- | --- |\n> | 1 | 2 |\n\nend\n';
  await open('SY/Callout table.md', callout);
  const calloutCell = (text) => run((text) => {
    const td = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-callout td')].find((td) => td.textContent.trim() === text);
    if (!td) return null;
    const r = td.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  }, text);
  check(await until(async () => !!(await calloutCell('2'))), 'the table in the callout is drawn');
  await click(await calloutCell('2')); await sleep(300);
  check(await run(() => ws.view.state.selection.main.head) === callout.indexOf('2 |'), `a click in its cell "2" puts the caret at that cell's text (${await run(() => ws.view.state.selection.main.head)})`);
  await type('Q'); await sleep(200);
  check(await doc() === callout.replace('| 2 |', '| Q2 |'), `typing goes into that cell (${JSON.stringify(await doc())})`);

  // A cell the row lacks (review r1), with and without a closing pipe, one or two columns short, in a nested quote.
  for (const [name, quote, header, row, col, after] of [
    ['one column short', '> ', '| a | b | c |', '| 1 | two', 2, '| 1 | two | Q |'],
    ['one short, closed', '> ', '| a | b | c |', '| 1 | two |', 2, '| 1 | two | Q |'],
    ['two short', '> ', '| a | b | c | d |', '| 1 | two', 3, '| 1 | two |  | Q |'],
    ['no outer pipes', '> ', 'a | b | c', '1 | two', 2, '1 | two | Q |'],
    ['an escaped pipe at its end', '> ', '| a | b | c |', '| 1 | two\\|', 2, '| 1 | two\\| | Q |'],
    ['a nested callout', '> > ', '| a | b | c |', '| 1 | two', 2, '| 1 | two | Q |'],
  ]) {
    const delimiter = header.replace(/[a-d]/g, '---');
    const note = (r) => `# Mixed\n\n${quote === '> ' ? '' : '> [!note] Outer\n'}${quote}[!note] Short\n${quote}${header}\n${quote}${delimiter}\n${quote}${r}\n${quote}${header.replace(/[a-d]/g, '9')}\n\nend\n`;
    await open(`SY/Short ${name}.md`, note(row));
    const at = () => run((col) => {
      const td = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-callout tr')][1]?.cells[col];
      if (!td) return null;
      const r = td.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    }, col);
    check(await until(async () => !!(await at())), `${name}: the callout's table is drawn`);
    await click(await at()); await sleep(300);
    await type('Q'); await sleep(200);
    check(await doc() === note(after), `${name}: Q goes into the clicked blank cell (${JSON.stringify(await doc())})`);
  }

  // --- R2. Tab, Shift+Tab and Enter after a click in a callout table's cell.
  for (const [kind, quote, head] of [['callout', '> ', '> [!note] T\n>\n'], ['nested callout', '> > ', '> [!note] Outer\n> > [!note] T\n> >\n'], ['indented nested callout', '>  > ', '> [!note] Outer\n>  > [!note] T\n>  >\n']]) {
    const note = (...rows) => `Top\n\n${head}${['| a | b | c |', '| --- | --- | --- |', ...rows].map((r) => quote + r).join('\n')}\n\nend\n`;
    const before = note('| 1 | 2 | 3 |', '| 4 | 5', '| 7 | 8 | 9 |');
    let n = 0;
    // `row` counts the drawn rows, the header first; `keys` is what is pressed after the click.
    for (const [name, row, col, keys, after] of [
      ['Tab from a populated cell', 1, 1, ['Q', 'Tab', 'X'], note('| 1 | Q2 | X |', '| 4 | 5', '| 7 | 8 | 9 |')],
      ['Shift+Tab from a populated cell', 1, 1, ['Q', 'Shift+Tab', 'X'], note('| X | Q2 | 3 |', '| 4 | 5', '| 7 | 8 | 9 |')],
      ['Enter from a populated cell', 1, 1, ['Q', 'Enter', 'X'], note('| 1 | Q2 | 3 |', '| 4 | X', '| 7 | 8 | 9 |')],
      ['Tab from the header', 0, 2, ['Q', 'Tab', 'X'], note('| X | 2 | 3 |', '| 4 | 5', '| 7 | 8 | 9 |').replace('| c |', '| Qc |')],
      ['Tab from an added cell', 2, 2, ['Q', 'Tab', 'X'], note('| 1 | 2 | 3 |', '| 4 | 5 | Q |', '| X | 8 | 9 |')],
      ['Tab from an added cell left blank', 2, 2, ['Tab', 'X'], note('| 1 | 2 | 3 |', '| 4 | 5 |  |', '| X | 8 | 9 |')],
      ['Shift+Tab back to an added cell', 2, 2, ['Tab', 'Shift+Tab', 'X'], note('| 1 | 2 | 3 |', '| 4 | 5 | X |', '| 7 | 8 | 9 |')],
      ['Enter from an added cell', 2, 2, ['Q', 'Enter', 'X'], note('| 1 | 2 | 3 |', '| 4 | 5 | Q |', '| 7 | 8 | X |')],
      ['Tab from the last cell', 3, 2, ['Q', 'Tab', 'X', 'Tab', 'Y'], note('| 1 | 2 | 3 |', '| 4 | 5', '| 7 | 8 | Q9 |', '| X | Y |  |')],
      ['Enter from the last row', 3, 1, ['Q', 'Enter', 'X'], note('| 1 | 2 | 3 |', '| 4 | 5', '| 7 | Q8 | 9 |', '|  | X |  |')],
      ['Enter after the last closing pipe', 3, 1, ['End', 'Enter', '|'], note('| 1 | 2 | 3 |', '| 4 | 5', '| 7 | 8 | 9 |', '|')],
    ]) {
      await open(`SY/Keys ${kind} ${++n}.md`, before);
      const at = () => run((row, col) => {
        const td = document.querySelectorAll('.workspace-tabs.mod-active .cm-callout tr')[row]?.cells[col];
        if (!td) return null;
        const r = td.getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
      }, row, col);
      check(await until(async () => !!(await at())), `${kind}, ${name}: the table is drawn`);
      await click(await at()); await sleep(300);
      for (const k of keys) {
        if (k === 'Shift+Tab') await press('Tab', 8);
        else if (k.length > 1) await press(k);
        else await type(k);
        await sleep(120);
      }
      check(await doc() === after, `${kind}, ${name}: only the typed cells change (${JSON.stringify(await doc())})`);
      for (let i = 0; i < 8 && await doc() !== before; i++) { await chord('z'); await sleep(150); }
      check(await doc() === before, `${kind}, ${name}: undo gives the note back (${JSON.stringify(await doc())})`);
    }
  }

  // --- R3. Cells a short row lacks, and cells past the header's columns.
  const keysIn = async (label, before, row, col, keys, after) => {
    await open(`SY/${label.replace(':', '')}.md`, before);
    const at = () => run((row, col) => {
      const td = document.querySelectorAll('.workspace-tabs.mod-active .cm-callout tr')[row]?.cells[col];
      if (!td) return null;
      const r = td.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    }, row, col);
    check(await until(async () => !!(await at())), `${label}: the table is drawn`);
    await click(await at()); await sleep(300);
    for (const k of keys) {
      if (k === 'Shift+Tab') await press('Tab', 8);
      else if (k.length > 1) await press(k);
      else await type(k);
      await sleep(120);
    }
    // The last key typed is a letter used once: the caret is right after it.
    const now = await run(() => ({ doc: ws.view.state.doc.toString(), head: ws.view.state.selection.main.head }));
    check(now.doc === after, `${label}: only the typed cells change (${JSON.stringify(now.doc)})`);
    check(now.head === after.indexOf(keys.at(-1)) + 1, `${label}: the caret is after the typed letter (${now.head})`);
    for (let i = 0; i < 10 && await doc() !== before; i++) { await chord('z'); await sleep(150); }
    check(await doc() === before, `${label}: undo gives the note back (${JSON.stringify(await doc())})`);
  };
  for (const [kind, quote, head] of [['callout', '> ', '> [!note] T\n>\n'], ['nested callout', '> > ', '> [!note] Outer\n> > [!note] T\n> >\n'], ['indented nested callout', '>  > ', '> [!note] Outer\n>  > [!note] T\n>  >\n']]) {
    const lines = (rows, end) => `Top\n\n${head}${rows.map((r) => quote + r).join('\n')}${end}`;
    const short = (...rows) => lines(['| a | b | c | d |', '| --- | --- | --- | --- |', ...rows], '\n\nend\n');
    const before = short('| 1 | 2 | 3 | 4 |', '| 5 | 6', '| 7 | 8 | 9 | 0 |');
    for (const [name, row, col, keys, after] of [
      ['Enter into a missing cell', 1, 2, ['Q', 'Enter', 'X'], short('| 1 | 2 | Q3 | 4 |', '| 5 | 6 | X |', '| 7 | 8 | 9 | 0 |')],
      ['Enter into the second missing cell', 1, 3, ['Q', 'Enter', 'X'], short('| 1 | 2 | 3 | Q4 |', '| 5 | 6 |  | X |', '| 7 | 8 | 9 | 0 |')],
      ['Tab across missing cells', 2, 1, ['Q', 'Tab', 'X', 'Tab', 'Y', 'Tab', 'Z'], short('| 1 | 2 | 3 | 4 |', '| 5 | Q6 | X | Y |', '| Z | 8 | 9 | 0 |')],
      ['Shift+Tab into a missing cell', 3, 0, ['Q', 'Shift+Tab', 'X'], short('| 1 | 2 | 3 | 4 |', '| 5 | 6 |  | X |', '| Q7 | 8 | 9 | 0 |')],
      ['Enter at the end of a row with no closing pipe', 1, 1, ['Enter', 'X', 'Enter', 'Y'], short('| 1 | 2 | 3 | 4 |', '| 5 | X', '| 7 | Y | 9 | 0 |')],
    ]) await keysIn(`${kind}, ${name}`, before, row, col, keys, after);
    // Review r4's table: from the last of three columns, where the inner ">" read as a cell put Enter on the 5.
    const three = (...rows) => lines(rows, '\n\nend\n'), rule = '| --- | --- | --- |';
    const r4 = three('| a | b | c |', rule, '| 1 | 2 | 3 |', '| 4 | 5');
    for (const [name, row, col, keys, after] of [
      ['Three columns: Enter into the missing last cell', 1, 2, ['Q', 'Enter', 'X'], three('| a | b | c |', rule, '| 1 | 2 | Q3 |', '| 4 | 5 | X |')],
      ['Three columns: Tab from the header', 0, 2, ['Q', 'Tab', 'X'], three('| a | b | Qc |', rule, '| X | 2 | 3 |', '| 4 | 5')],
      ['Three columns: Enter twice adds a row', 1, 2, ['Enter', 'Q', 'Enter', 'X'], three('| a | b | c |', rule, '| 1 | 2 | 3 |', '| 4 | 5 | Q |', '|  |  | X |')],
    ]) await keysIn(`${kind}, ${name}`, r4, row, col, keys, after);
    for (const [where, end] of [['at the note end', ''], ['above a paragraph', '\n\nend\n']]) {
      const long = (...rows) => lines(['| a | b |', '| --- | --- |', ...rows], end);
      const one = long('| 1 | 2 | 3 |'), two = long('| 1 | 2 | 3 |', '| 4 | 5 |');
      for (const [name, before, col, keys, after] of [
        ['Tab then Enter', one, 1, ['Tab', 'Enter', 'X'], long('| 1 | 2 | 3 |', '|  |  |', '| X |  |')],
        ['Tab passes the extra cell', two, 1, ['Q', 'Tab', 'X'], long('| 1 | Q2 | 3 |', '| X | 5 |')],
        ['Enter in the extra cell', one, 1, ['End', 'ArrowLeft', 'ArrowLeft', 'Enter', 'X'], long('| 1 | 2 | 3 |', '|  | X |')],
        ['Enter in the extra cell above a row', two, 1, ['End', 'ArrowLeft', 'ArrowLeft', 'Enter', 'X'], long('| 1 | 2 | 3 |', '| 4 | X |')],
        ['Tab in the extra cell', one, 1, ['End', 'ArrowLeft', 'ArrowLeft', 'Tab', 'X'], long('| 1 | 2 | 3 |', '| X |  |')],
        ['Shift+Tab in the extra cell', one, 1, ['End', 'ArrowLeft', 'ArrowLeft', 'Shift+Tab', 'X'], long('| 1 | X | 3 |')],
      ]) await keysIn(`${kind}, extra column ${where}, ${name}`, before, 1, col, keys, after);
    }
  }

  // --- R5. Selections wider than a cell are the editor's: Enter replaces them, Tab indents their lines.
  {
    const before = 'Top\n\n> [!note] Title\n>\n> | a | b |\n> | --- | --- |\n> | keep | 2 |\n> | low | 4 |\n\nend\n';
    const span = (a, b) => [before.indexOf(a), before.indexOf(b) + b.length];
    let n = 0;
    const select = async (from, to) => {
      await open(`SY/Select ${++n}.md`, before);
      await run((from, to) => { ws.view.focus(); ws.view.dispatch({ selection: { anchor: from, head: to } }); }, from, to);
      await sleep(250);
    };
    const back = async (label) => {
      for (let i = 0; i < 8 && await doc() !== before; i++) { await chord('z'); await sleep(150); }
      check(await doc() === before, `${label}: undo gives the note back (${JSON.stringify(await doc())})`);
    };
    for (const [name, [from, to]] of [
      ['the title to the header', span('Title', '| a')],
      ['the header to a body row', span('a | b', 'keep')],
      ['a body row to the next', span('keep', 'low')],
      ['two cells of a row', span('keep', '2')],
    ]) for (const [way, a, b] of [['forward', from, to], ['backward', to, from]]) {
      const label = `selected ${way}, ${name}`;
      await select(a, b);
      await press('Enter'); await type('X'); await sleep(150);
      const now = await doc(), head = before.slice(0, from).trimEnd(), tail = before.slice(to).trimStart();
      check(now.startsWith(head) && now.endsWith(tail) && /^\s*\n[ >]*X\s*$/.test(now.slice(head.length, now.length - tail.length)), `${label}, Enter: X replaces the selection and nothing else (${JSON.stringify(now)})`);
      await back(`${label}, Enter`);
      await select(a, b);
      await press('Tab'); await sleep(150);
      const lines = (await doc()).split('\n'), first = before.slice(0, from).split('\n').length - 1, last = before.slice(0, to).split('\n').length - 1;
      check(lines.length === before.split('\n').length && before.split('\n').every((l, i) => (i < first || i > last ? lines[i] === l : /^(\t| +)/.test(lines[i]) && lines[i].trimStart() === l)), `${label}, Tab: only the selected lines are indented (${JSON.stringify(lines)})`);
      await back(`${label}, Tab`);
    }
    // Part of one cell selected: the keys still move from it.
    const [from, to] = span('ee', 'ee');
    for (const [way, a, b] of [['forward', from, to], ['backward', to, from]]) for (const [key, mods, after] of [
      ['Enter', 0, before.replace('low', 'X')], ['Tab', 0, before.replace('| 2 |', '| X |')], ['Tab', 8, before.replace('| b |', '| X |')],
    ]) {
      const label = `part of a cell selected ${way}, ${mods ? 'Shift+' : ''}${key}`;
      await select(a, b);
      await press(key, mods); await type('X'); await sleep(150);
      check(await doc() === after, `${label}: X goes into the cell it moves to (${JSON.stringify(await doc())})`);
      await back(label);
    }
  }

  // The right-click menu's table actions rewrite the same way: not offered in a callout, still there at top level.
  for (const [name, text, offered] of [['callout', 'Top\n\n> [!note] T\n>\n> | a | b |\n> | --- | --- |\n> | 1 | 2 |\n\nend\n', false], ['top level', '| a | b |\n| --- | --- |\n| 1 | 2 |\n\nend\n', true]]) {
    await open(`SY/Menu ${name}.md`, text);
    const two = () => run(() => { const td = [...document.querySelectorAll('.workspace-tabs.mod-active td')].find((td) => td.textContent.trim() === '2'); if (!td) return null; const r = td.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; });
    check(await until(async () => !!(await two())), `${name}: the table is drawn`);
    await click(await two()); await sleep(300);
    const caret = offered ? await two() : await run(() => { const r = ws.view.coordsAtPos(ws.view.state.selection.main.head); return { x: Math.round(r.left + 2), y: Math.round((r.top + r.bottom) / 2) }; });
    await click(caret, 'right'); await sleep(300);
    const items = await run(() => [...document.querySelectorAll('.menu .menu-item')].map((i) => i.textContent.trim()));
    check(items.length > 0 && items.includes('Row') === offered, `${name}: the menu ${offered ? 'has' : 'leaves out'} the table's Row actions (${JSON.stringify(items)})`);
    await press('Escape'); await sleep(200);
  }
});
