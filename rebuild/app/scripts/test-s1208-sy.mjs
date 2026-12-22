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
  check((await doc()).includes('| X ') && !(await doc()).includes('\\|'), `Enter in a drawn cell goes to the cell below (${JSON.stringify(await doc())})`);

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
});
