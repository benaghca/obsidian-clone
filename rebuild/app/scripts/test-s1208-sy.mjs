// S1208 SY: a working day in the real app (rebuild/S1208_SY_FINDINGS.md).
//
// A. Typing a table by hand: the key that made the delimiter row valid drew the table and sent the caret into a
//    header cell, so the rest of the delimiter row went into the header ("| a | b-- \| |"). A table that typing
//    makes around the caret shows its source while the caret stays in it; Enter after a row starts the next line.
// B. A row typed on the line under a drawn table: its first "|" joined the table and sent the caret into a cell,
//    so the rest of the row was escaped into it ("| 3 \| 4 \|"). It goes in as typed.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, click, check }) => {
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
});
