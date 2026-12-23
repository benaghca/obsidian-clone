// S1208 SS: fixes from the sixth real-app day (rebuild/S1208_SS_FINDINGS.md).
//
// 1. An undo that takes a table away while one of its cells has the keyboard, or a redo
//    that takes the caret out of the cell, left focus on the page: Ctrl+Shift+Z and the
//    arrows reached nothing. Focus goes back to the note, so the redo works.
// 2. A board drawn while the quick switcher is open (Ctrl+O right after "New canvas")
//    took the keyboard from the switcher: the typed name went to the board. The board
//    takes the keyboard once the switcher is gone.
// 3. A board's file card kept a deleted note's text, even on a board opened afterwards.
//    It says the file could not be found, and shows the note again once it is back.
// 4. "Delete current file", "Move current file to another folder", "Reveal current file"
//    and both "Copy current file path" commands are offered on a board, as in Obsidian.
//    A deleted board's tab reads "New tab", without the board icon.
// 5. A file dropped from the explorer onto an embed drawn in a note inserted its link
//    in front of the embed, on its line. Obsidian takes no drop there; nor does this.
//    (An image embed: a note embed draws its own editor, where no drop was taken already.)
// 6. A base table's columns start wide enough for the first screenful of rows' text,
//    up to 320px, instead of header-sized with names and links cut short.
// 7. A table cell left by Escape or a click re-pads the table's source, as Tab does;
//    Ctrl+Z still undoes the typing.
// Review r1: padding goes around a cell's text (compact and unevenly padded cells keep their
// undo and redo); an edit undone before leaving leaves the table as written; a cell left for
// another pane does not take that pane's activation back.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, key, press, chord, click, point, move, check }) => {
  const until = async (test, tries = 60) => { for (let i = 0; i < tries; i++) { if (await test()) return true; await sleep(50); } return false; };
  const type = async (text) => {
    for (const c of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c, unmodifiedText: c });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: c });
    }
  };
  const redo = async () => {
    await key('Control', 2); await key('Shift', 10);
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Z', code: 'KeyZ', modifiers: 10, windowsVirtualKeyCode: 90 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Z', code: 'KeyZ', modifiers: 10, windowsVirtualKeyCode: 90 });
    await key('Shift', 2, 'keyUp'); await key('Control', 0, 'keyUp');
  };
  const palette = async (name) => {
    await chord('p');
    await sleep(150);
    await type(name);
    await sleep(250);
    await press('Enter');
    await sleep(300);
  };
  const doc = () => run(() => ws.view.state.doc.toString());
  const focus = () => run(() => { const el = document.activeElement; return el === document.body || !el ? 'body' : el === ws.view.contentDOM ? 'note' : el.closest('.cm-table-cell') ? 'cell' : el.className || el.tagName; });
  const readFile = (path) => run(async (path) => { const { api } = await import('/src/api.ts'); try { return await api.readNote(path); } catch { return null; } }, path);

  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createFolder('SS');
    await api.createNote('SS/Table.md', '');
    await api.createNote('SS/Card note.md', '# Card note\n\nKept on the board.\n');
    await api.createNote('SS/pic.png', 'png 240x160 #3366cc');
    await api.createNote('SS/Embeds.md', '# Embeds\n\nA line of text.\n\n![[pic.png]]\n\nAfter the embed.\n');
    await ws.vault.refreshFiles();
  });

  // --- 1. Undo or redo past a table keeps the keyboard in the note ---
  await run(() => ws.open('SS/Table.md'));
  await until(() => run(() => ws.active.path === 'SS/Table.md'));
  await sleep(300);
  await click('.cm-content');
  await palette('Insert table');
  check(await until(async () => /^\| +\| +\|/.test(await doc())), `"Insert table" adds a table (${JSON.stringify(await doc())})`);
  await type('A');
  await press('Tab');
  await type('B');
  await sleep(150);
  check((await doc()).startsWith('| A'), `typing fills the cells (${JSON.stringify(await doc())})`);
  for (let i = 0; i < 3; i++) { await chord('z'); await sleep(150); }
  check(await doc() === '', `three Ctrl+Z take the table away (${JSON.stringify(await doc())})`);
  check(await until(async () => await focus() === 'note', 10), `the note keeps the keyboard once the table is gone (focus: ${await focus()})`);
  await redo();
  await sleep(150);
  check((await doc()).startsWith('| ') && (await doc()).includes('| --- |'), `Ctrl+Shift+Z brings the table back (${JSON.stringify(await doc())})`);
  await redo(); await sleep(150);
  await redo(); await sleep(150);
  check((await doc()).startsWith('| A') && (await doc()).includes('B'), `two more Ctrl+Shift+Z bring the typing back (${JSON.stringify(await doc())})`);
  check(await until(async () => ['note', 'cell'].includes(await focus()), 10), `the keyboard is still in the note after the redos (focus: ${await focus()})`);

  // --- 7. Leaving a cell re-pads the table; Ctrl+Z still undoes the typing ---
  // The redo above leaves the caret after the last row's closing pipe, which is in its last cell (S1208 SU):
  // Escape gives the note the keyboard, so Ctrl+A selects the whole note rather than the cell's text.
  await press('Escape'); await sleep(150);
  await chord('a'); await press('Backspace');
  await palette('Insert table');
  await type('Task'); await press('Tab'); await type('Owner'); await press('Tab');
  await type('Ship notes'); await press('Tab'); await type('Ada'); await press('Tab');
  await type('Ops');
  await sleep(150);
  const typed = await doc();
  await press('Escape');
  await sleep(200);
  const left = (await doc()).trimEnd();
  const rows = left.split('\n');
  const aligned = rows.length === 4 && rows.every((row) => row.length === rows[0].length);
  check(aligned, `Escape from a cell leaves the source aligned (${JSON.stringify(left)}; before Escape ${JSON.stringify(typed)})`);
  check(rows[3]?.startsWith('| Ops ') && rows[2]?.includes('Ship notes') && rows[2]?.includes('Ada'), `the cells keep their text (${JSON.stringify(rows)})`);
  // Ctrl+Z first takes back leaving the cell (the re-pad is an undo step of its own, as Tab's is): the source is
  // exactly as typed, the caret back in the cell. Further Ctrl+Z take the typing away; Ctrl+Shift+Z gives every
  // step back, exactly (S1208 SS review r2).
  // The table ends the note: the re-pad and the line breaks Escape adds under it are one undo step (review r3).
  const afterEscape = await doc();
  await chord('z'); await sleep(150);
  check(await doc() === typed && await focus() === 'cell', `one Ctrl+Z takes back leaving the cell: the source as typed, the caret in the cell (${await focus()}: ${JSON.stringify(await doc())})`);
  let steps = 1;
  while ((await doc()).includes('Ops') && steps < 12) { await chord('z'); await sleep(150); steps++; }
  const undone = await doc();
  check(!undone.includes('Ops') && undone.includes('Ship notes'), `then Ctrl+Z undoes the typing (${steps} steps: ${JSON.stringify(undone)})`);
  for (let i = 0; i < steps; i++) { await redo(); await sleep(150); }
  check(await doc() === afterEscape, `Ctrl+Shift+Z gives back every step, exactly (${JSON.stringify(await doc())})`);
  // A click below the table leaves the cell too.
  const cellAt = await run(() => { const r = [...document.querySelectorAll('.cm-table-widget td')].pop().getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await click(cellAt);
  await sleep(150);
  await type('Ops lead person');
  await sleep(150);
  const below = await run(() => { const r = document.querySelector('.cm-table-widget').getBoundingClientRect(); return { x: r.x + 40, y: r.bottom + 40 }; });
  await click(below);
  await sleep(250);
  const clicked = (await doc()).trimEnd().split('\n');
  check(clicked.length === 4 && clicked.every((row) => row.length === clicked[0].length) && clicked[3].includes('Ops lead person'), `a click out of the cell leaves the source aligned (${JSON.stringify(clicked)})`);
  // A table written by hand, clicked into and left as it was, keeps its source: only an edit re-pads.
  const HAND = '| Habit | Days |\n|---|---|\n| Running | 12 |\n';
  await run((text) => ws.view.dispatch({ changes: { from: 0, to: ws.view.state.doc.length, insert: text }, selection: { anchor: text.length } }), HAND);
  await sleep(200);
  const handCell = await run(() => { const td = [...document.querySelectorAll('.cm-table-widget td')].find((td) => td.textContent.trim() === '12'); const r = td.getBoundingClientRect(); return { x: r.x + r.width - 6, y: r.y + r.height / 2 }; });
  await click(handCell);
  await sleep(150);
  await press('Escape');
  await sleep(200);
  // (Leaving forward from a table that ends the note adds the blank line under it, as before.)
  check((await doc()).startsWith(HAND), `a cell left as it was keeps a hand-written table as written (${JSON.stringify(await doc())})`);

  // --- Review r1: a compact or unevenly padded cell left by Escape or a click is padded around its text, so
  //     Ctrl+Z still takes the typing away and Ctrl+Shift+Z gives it back ---
  const setDoc = (text) => run((text) => ws.view.dispatch({ changes: { from: 0, to: ws.view.state.doc.length, insert: text }, selection: { anchor: text.length } }), text);
  const cellIn = (text, pane = '.workspace-tabs.mod-active') => run(([text, pane]) => {
    const td = [...document.querySelector(pane).querySelectorAll('.cm-table-widget td')].find((td) => td.textContent.trim() === text);
    const r = td.getBoundingClientRect();
    return { x: r.x + r.width - 4, y: r.y + r.height / 2 };
  }, [text, pane]);
  const paraPoint = () => run(() => { const pos = ws.view.state.doc.toString().indexOf('para'); const c = ws.view.coordsAtPos(pos + 2); return { x: c.left, y: (c.top + c.bottom) / 2 }; });
  const tableLines = (text) => text.split('\n').filter((l) => l.includes('|'));
  const cellsOf = (text) => tableLines(text).filter((_, i) => i !== 1).map((l) => l.replace(/^\s*\|/, '').replace(/\|\s*$/, '').split('|').map((c) => c.trim()));
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  for (const [label, text] of [['compact', '|a|b|\n|---|---|\n|x|y|\n\npara\n'], ['unevenly padded', '| a | b |\n|---|---|\n|  x| y |\n\npara\n']]) {
    for (const leaveBy of ['Escape', 'a click below']) {
      await setDoc(text);
      await sleep(600);
      await click(await cellIn('x'));
      await sleep(150);
      await press('End');
      await type('Z');
      await sleep(150);
      const typedDoc = await doc();
      if (leaveBy === 'Escape') await press('Escape'); else await click(await paraPoint());
      await sleep(250);
      const padded = await doc();
      const lines = tableLines(padded);
      check(cellsOf(padded)[1][0] === 'xZ' && lines.every((l) => l.length === lines[0].length), `${label} cell left by ${leaveBy}: the table is padded (${JSON.stringify(padded)})`);
      await chord('z');
      await sleep(200);
      check(await doc() === typedDoc && await focus() === 'cell', `${label} cell left by ${leaveBy}: Ctrl+Z takes back the leaving, exactly, the caret in the cell (${await focus()}: ${JSON.stringify(await doc())})`);
      await chord('z');
      await sleep(200);
      check(await doc() === text, `${label} cell left by ${leaveBy}: Ctrl+Z takes the typed Z away, exactly (${JSON.stringify(await doc())})`);
      await redo(); await sleep(200);
      await redo(); await sleep(200);
      check(await doc() === padded, `${label} cell left by ${leaveBy}: Ctrl+Shift+Z twice gives back the padded table, exactly (${JSON.stringify(await doc())})`);
    }
  }

  // --- Review r2: a table pasted in one edit (no outer pipes), typed in and left; Ctrl+Z takes back the leaving,
  //     the typing and the paste, each exactly, leaving nothing behind; Ctrl+Shift+Z gives each back ---
  const PASTE = 'a | b\n--- | ---\nx | y\n\n';
  for (const leaveBy of ['Escape', 'a click below']) {
    await setDoc('para\n');
    await sleep(600);
    await run(() => { ws.view.dispatch({ selection: { anchor: 0 } }); ws.view.focus(); });
    await run((text) => {
      const data = new DataTransfer();
      data.setData('text/plain', text);
      ws.view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
    }, PASTE);
    await sleep(600);
    const pasted = await doc();
    check(pasted === PASTE + 'para\n', `the pasted rows make a table above the paragraph (${JSON.stringify(pasted)})`);
    await click(await cellIn('x'));
    await sleep(600);
    await press('End');
    await type('Z');
    await sleep(150);
    const typedDoc = await doc();
    if (leaveBy === 'Escape') await press('Escape'); else await click(await paraPoint());
    await sleep(250);
    const padded = await doc();
    check(padded === '| a   | b   |\n| --- | --- |\n| xZ  | y   |\n\npara\n', `pasted table, left by ${leaveBy}: padded with its outer pipes (${JSON.stringify(padded)})`);
    const seen = [];
    for (let i = 0; i < 3; i++) { await chord('z'); await sleep(200); seen.push(await doc()); }
    check(same(seen, [typedDoc, pasted, 'para\n']), `pasted table, left by ${leaveBy}: Ctrl+Z three times gives the typed source, the pasted source, then the note as it was, exactly (${JSON.stringify(seen)})`);
    const again = [];
    for (let i = 0; i < 3; i++) { await redo(); await sleep(200); again.push(await doc()); }
    check(same(again, [pasted, typedDoc, padded]), `pasted table, left by ${leaveBy}: Ctrl+Shift+Z three times gives each back, exactly (${JSON.stringify(again)})`);
  }

  // --- Review r3: leaving an edited table that ends the note (Escape, or an arrow out of its last cell) is one undo
  //     step: the re-pad and the line breaks added under the table go together ---
  for (const [end, label] of [['', 'no final newline'], ['\n', 'one final newline']]) {
    for (const exit of ['Escape', 'ArrowRight']) {
      const text = '|a|b|\n|---|---|\n|x|y|' + end;
      await setDoc(text);
      await sleep(600);
      await click(await cellIn('y'));
      await sleep(150);
      await press('End');
      await type('Z');
      await sleep(150);
      const typedDoc = await doc();
      await press(exit);
      await sleep(250);
      const left = await doc();
      check(left === '| a   | b   |\n| --- | --- |\n| x   | yZ  |\n\n', `table at the end (${label}) left by ${exit}: padded, the line breaks added (${JSON.stringify(left)})`);
      await chord('z');
      await sleep(200);
      check(await doc() === typedDoc && await focus() === 'cell', `table at the end (${label}) left by ${exit}: one Ctrl+Z gives back the source as typed, the caret in the cell (${await focus()}: ${JSON.stringify(await doc())})`);
      await chord('z');
      await sleep(200);
      check(await doc() === text, `table at the end (${label}) left by ${exit}: the next Ctrl+Z takes the typing away, exactly (${JSON.stringify(await doc())})`);
      await redo(); await sleep(200);
      await redo(); await sleep(200);
      check(await doc() === left, `table at the end (${label}) left by ${exit}: two Ctrl+Shift+Z give back the left table, exactly (${JSON.stringify(await doc())})`);
    }
  }

  // --- Review r3: a cell changed from disk while another cell is open (and not typed in) is not an edit to re-pad:
  //     leaving keeps the source as it came from disk, and a redo pending elsewhere in the note survives ---
  {
    const OUT = 'SS/Outside.md';
    const first = 'para one\n\n|a|b|\n|---|---|\n|x|y|\n\nend\n';
    const outside = 'para one\n\n|a|b|\n|---|---|\n|x|w|\n\nend\n';
    await run(async ([path, text]) => { const { api } = await import('/src/api.ts'); await api.createNote(path, text); await ws.vault.refreshFiles(); await ws.open(path); }, [OUT, first]);
    await until(() => run(() => ws.active.path === 'SS/Outside.md' && !!document.querySelector('.workspace-tabs.mod-active .cm-table-widget')));
    await sleep(300);
    const endOfPara = await run(() => { const c = ws.view.coordsAtPos(ws.view.state.doc.toString().indexOf('para one') + 8); return { x: c.right + 2, y: (c.top + c.bottom) / 2 }; });
    await click(endOfPara);
    await sleep(150);
    await type('Q');
    await sleep(150);
    await chord('z');
    await sleep(1500);
    check(await doc() === first, `typed in the paragraph and undone, a redo pending (${JSON.stringify(await doc())})`);
    await click(await cellIn('x'));
    await sleep(300);
    check(await focus() === 'cell', `a click in a cell edits it (${await focus()})`);
    await run(async ([path, text]) => { const { api } = await import('/src/api.ts'); await api.writeNote(path, text); await ws.editors.reload(path); }, [OUT, outside]);
    await until(async () => (await doc()) === outside, 40);
    check(await doc() === outside, `the other cell changes from disk while the cell is open (${JSON.stringify(await doc())})`);
    const endPoint = await run(() => { const c = ws.view.coordsAtPos(ws.view.state.doc.toString().indexOf('end') + 1); return { x: c.left, y: (c.top + c.bottom) / 2 }; });
    await click(endPoint);
    await sleep(300);
    check(await doc() === outside, `leaving the untouched cell keeps the source as it came from disk, not re-padded (${JSON.stringify(await doc())})`);
    await redo();
    await sleep(300);
    check(await doc() === outside.replace('para one', 'para oneQ'), `the redo pending in the paragraph still works (${JSON.stringify(await doc())})`);
    await run(() => ws.open('SS/Table.md'));
    await until(() => run(() => ws.active.path === 'SS/Table.md'));
    await sleep(300);
  }

  // --- Review r3 (partial undo): typing in one cell, then in another of the same table, then undoing the second:
  //     what the undo left is where the visit starts from, so leaving does not re-pad (that would drop the
  //     redo); the first cell's typing stays as typed until the next edit or Tab ---
  {
    const text = '|a|b|\n|---|---|\n|x|y|\n\npara\n';
    await setDoc(text);
    await sleep(600);
    await click(await cellIn('x'));
    await sleep(150);
    await press('End');
    await type('Z');
    await sleep(600);
    await click(await cellIn('y'));
    await sleep(600);
    await press('End');
    await type('W');
    await sleep(150);
    await chord('z');
    await sleep(200);
    const partial = await doc();
    check(partial === '|a|b|\n|---|---|\n|xZ|y|\n\npara\n', `Ctrl+Z takes the second cell's typing away (${JSON.stringify(partial)})`);
    await click(await paraPoint());
    await sleep(300);
    check(await doc() === partial, `leaving after the partial undo keeps the source as the undo left it (${JSON.stringify(await doc())})`);
    await redo();
    await sleep(200);
    check(await doc() === '|a|b|\n|---|---|\n|xZ|yW|\n\npara\n', `and Ctrl+Shift+Z still gives back the second cell's typing (${JSON.stringify(await doc())})`);
  }

  // --- Review r1: an edit undone before leaving leaves the table as written, also after a move to another cell ---
  const HAND2 = '| Habit | Days |\n|---|---|\n| Running | 12 |\n\npara\n';
  for (const via of ['', 'another cell, then ']) {
    await setDoc(HAND2);
    await sleep(600);
    await click(await cellIn('12'));
    await sleep(150);
    await press('End');
    await type('3');
    await sleep(150);
    await chord('z');
    await sleep(200);
    check(await focus() === 'cell' && (await doc()) === HAND2, `Ctrl+Z in the cell undoes the typing and keeps the cell (${await focus()}, ${JSON.stringify(await doc())})`);
    if (via) { await click(await cellIn('Running')); await sleep(150); }
    await click(await paraPoint());
    await sleep(250);
    check(await doc() === HAND2, `typed, undone, then ${via}a click below: the table is as written, byte for byte (${JSON.stringify(await doc())})`);
  }

  // --- 2. A board drawn under the open quick switcher leaves it the keyboard ---
  const BOARD = 'SS/Board.canvas';
  const board = { nodes: [
    { id: 'card', type: 'file', file: 'SS/Card note.md', x: 0, y: 0, width: 320, height: 200 },
    { id: 'words', type: 'text', text: 'Plain words', x: 0, y: 260, width: 260, height: 80 },
  ], edges: [] };
  await run(async (BOARD, text) => {
    const { api } = await import('/src/api.ts');
    await api.createNote(BOARD, text);
    await ws.vault.refreshFiles();
  }, BOARD, JSON.stringify(board, null, '\t'));
  await chord('t');
  await sleep(200);
  await chord('o');
  check(await until(() => run(() => document.activeElement?.matches('.prompt-input'))), 'Ctrl+O opens the quick switcher');
  await run((BOARD) => { void ws.open(BOARD); }, BOARD);
  check(await until(() => run(() => !!document.querySelector('.workspace-tabs.mod-active .canvas-view .canvas-node'))), 'the board is drawn under the switcher');
  await sleep(200);
  check(await run(() => document.activeElement?.matches('.prompt-input')), `the switcher keeps the keyboard while the board is drawn (${await run(() => document.activeElement?.className)})`);
  await type('Card');
  await sleep(200);
  check(await run(() => document.querySelector('.prompt-input')?.value === 'Card'), `the typed name goes to the switcher (${JSON.stringify(await run(() => document.querySelector('.prompt-input')?.value))})`);
  await press('Escape');
  check(await until(() => run(() => !!document.activeElement?.closest('.canvas-view'))), `Escape gives the board the keyboard (${await run(() => document.activeElement?.className)})`);

  // --- 3. A deleted note's file card says it could not be found ---
  const cardText = () => run(() => document.querySelector('.workspace-tabs.mod-active .canvas-node[data-node-id="card"]')?.textContent.replace(/\s+/g, ' ').trim() ?? '');
  check(await until(async () => (await cardText()).includes('Kept on the board')), `the file card shows its note (${await cardText()})`);
  const saved = await readFile('SS/Card note.md');
  await run(async () => { const { deleteFile } = await import('/src/fileOps.ts'); await deleteFile(ws, 'SS/Card note.md', { confirmed: true }); });
  check(await until(async () => (await cardText()).includes('File not found')), `the card of the deleted note says the file is not found (${await cardText()})`);
  await chord('w');
  await sleep(200);
  await run((BOARD) => ws.open(BOARD), BOARD);
  await sleep(300);
  check(await until(async () => (await cardText()).includes('File not found')), `the board opened again still says so (${await cardText()})`);
  await run(async (text) => { const { api } = await import('/src/api.ts'); await api.createNote('SS/Card note.md', text); await ws.vault.refreshFiles(); }, saved);
  check(await until(async () => (await cardText()).includes('Kept on the board'), 100), `the card shows the note again once it is back (${await cardText()})`);

  // --- 4. The file commands on a board ---
  await chord('p');
  await sleep(150);
  await type('current file');
  await sleep(250);
  const offered = await run(() => [...document.querySelectorAll('.suggestion-item')].map((el) => el.textContent.trim()));
  for (const name of ['Delete current file', 'Move current file to another folder', 'Files: Reveal current file in navigation', 'Copy current file path from vault folder', 'Copy current file path from system root']) {
    check(offered.some((item) => item.startsWith(name)), `the palette offers "${name}" on a board (${offered.join(' | ')})`);
  }
  await press('Escape');
  await sleep(150);
  await palette('Move current file to another folder');
  await type('/');
  await sleep(200);
  await press('Enter');
  check(await until(() => run(() => ws.vault.files.some((f) => f.path === 'Board.canvas'))), 'the move command moves the board to the vault root');
  check(await run(() => ws.active.viewFile === 'Board.canvas'), `the tab follows the moved board (${await run(() => ws.active.viewFile)})`);
  await palette('Delete current file');
  // The scratch vault asks first (Settings → Files and links); the dialog's Delete confirms.
  if (await until(() => run(() => !!document.querySelector('.modal-container .modal-button-container button:last-child')), 20)) {
    await click('.modal-container .modal-button-container button:last-child');
  }
  check(await until(() => run(() => !ws.vault.files.some((f) => f.path === 'Board.canvas'))), 'the delete command deletes the board');
  const header = () => run(() => { const tab = document.querySelector('.workspace-tabs.mod-active .workspace-tab-header.is-active'); return { title: tab?.textContent.trim(), icon: !!tab?.querySelector('.workspace-tab-header-inner-icon svg') }; });
  check(await until(async () => (await header()).title === 'New tab'), `the deleted board's tab reads "New tab" (${JSON.stringify(await header())})`);
  check(!(await header()).icon, `the deleted board's tab has no board icon (${JSON.stringify(await header())})`);

  // --- 5. A file dropped on a drawn embed is not glued onto its line ---
  await run(() => ws.open('SS/Embeds.md'));
  await until(() => run(() => ws.active.path === 'SS/Embeds.md'));
  check(await until(() => run(() => (document.querySelector('.workspace-tabs.mod-active .cm-content .internal-embed img')?.getBoundingClientRect().height ?? 0) > 100)), 'the note draws its image embed');
  await sleep(300);
  await run(() => document.querySelector('.nav-files .tree-item-self[data-path="SS"] .collapse-icon.is-collapsed') && document.querySelector('.nav-files .tree-item-self[data-path="SS"]').click());
  await sleep(250);
  const rowSel = '.nav-files .tree-item-self[data-path="SS/Table.md"]';
  await run((sel) => document.querySelector(sel)?.scrollIntoView({ block: 'center' }), rowSel);
  await sleep(100);
  const dragTo = async (end) => {
    const start = await point(rowSel);
    await move(start);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...start, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 10; i++) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x + (end.x - start.x) * i / 10, y: start.y + (end.y - start.y) * i / 10, button: 'left', buttons: 1 });
      await sleep(20);
    }
    await sleep(60);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...end, button: 'left', clickCount: 1 });
    await sleep(250);
  };
  const before = await doc();
  const embed = await run(() => { const r = document.querySelector('.workspace-tabs.mod-active .cm-content .internal-embed').getBoundingClientRect(); return { top: { x: r.x + r.width / 2, y: r.y + r.height / 4 }, bottom: { x: r.x + r.width / 2, y: r.y + r.height * 3 / 4 } }; });
  await dragTo(embed.top);
  await dragTo(embed.bottom);
  check(await doc() === before, `a file dropped on the drawn embed inserts nothing (${JSON.stringify(await doc())})`);
  check(await run(() => ws.vault.files.some((f) => f.path === 'SS/Table.md')), 'and the dragged file is not moved');
  const text = await run(() => { const line = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-line')].find((el) => el.textContent === 'A line of text.'); const r = line.getBoundingClientRect(); return { x: r.x + 60, y: r.y + r.height / 2 }; });
  await dragTo(text);
  check((await doc()).includes('[[Table]]') && /\n!\[\[pic\.png\]\]\n/.test(await doc()), `a drop on a line of text still inserts the link (${JSON.stringify(await doc())})`);

  // --- 6. A base's columns fit the first rows' text, up to 320px ---
  const names = ['Quarterly planning review', 'Garden shed rebuild', 'Hiring loop for platform', 'A very long project name that runs on and on past any sensible column width'];
  await run(async (names) => {
    const { api } = await import('/src/api.ts');
    await api.createFolder('SSBase');
    for (const [i, name] of names.entries()) await api.createNote(`SSBase/${name}.md`, `---\nowner: "[[Person ${i}]]"\nnote: short\n---\n`);
    await api.createNote('SSBase/Projects.base', 'filters: \'file.inFolder("SSBase")\'\nviews:\n  - type: table\n    name: All\n    order:\n      - file.name\n      - owner\n      - note\n');
    await ws.vault.refreshFiles();
    await ws.open('SSBase/Projects.base');
  }, names);
  check(await until(() => run(() => document.querySelector('.bases-view .bases-count span')?.textContent === '4 results'), 100), 'the base shows its rows');
  await sleep(300);
  // A cell is drawn whole when no box in it is narrower than what it holds (an ellipsis cuts it otherwise).
  const whole = (property) => run((property) => [...document.querySelectorAll(`.bases-view td[data-property="${property}"]`)].map((td) => {
    const range = document.createRange(); range.selectNodeContents(td);
    const cut = [td, ...td.querySelectorAll('*')].some((el) => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1);
    return { text: td.textContent.trim(), width: Math.round(td.getBoundingClientRect().width), text_px: Math.round(range.getBoundingClientRect().width), cut };
  }), property);
  const cells = await whole('file.name');
  const fits = cells.filter((c) => c.text.length < 40);
  check(fits.length === 3 && fits.every((c) => !c.cut && c.text_px <= c.width), `file names under the cap are drawn whole (${JSON.stringify(cells)})`);
  const nameWidth = await run(() => Math.round(document.querySelector('.bases-view th[data-property="file.name"]').getBoundingClientRect().width));
  check(nameWidth <= 321, `the long name does not widen the column past 320px (${nameWidth}px)`);
  const owners = await whole('owner');
  check(owners.length === 4 && owners.every((o) => !o.cut && o.text_px <= o.width), `owner links are drawn whole (${JSON.stringify(owners)})`);

  // Opening a large base stays quick: the first screenful is measured, not every row.
  const rowsN = 3000;
  await run(async (n) => {
    const { api } = await import('/src/api.ts');
    await api.createFolder('SSLarge');
    for (let i = 0; i < n; i++) await api.createNote(`SSLarge/Item ${String(i).padStart(4, '0')} with a longer name.md`, `---\nt: row ${i} text\n---\n`);
    await api.createNote('SSLarge.base', 'filters: \'file.inFolder("SSLarge")\'\nviews:\n  - type: table\n    name: Large\n    order:\n      - file.name\n      - t\n');
    await ws.vault.refreshFiles();
  }, rowsN);
  const opened = await run(async (n) => {
    const start = performance.now();
    void ws.open('SSLarge.base');
    for (let i = 0; i < 400; i++) {
      if (document.querySelector('.bases-view .bases-count span')?.textContent === `${n} results` && document.querySelector('.bases-view td[data-property="t"]')) return performance.now() - start;
      await new Promise((r) => setTimeout(r, 10));
    }
    return -1;
  }, rowsN);
  check(opened > 0 && opened < 3000, `a ${rowsN}-row base opens and paints in ${opened.toFixed(0)}ms`);
  const large = await whole('file.name');
  check(large.length > 0 && large.every((c) => !c.cut && c.text_px <= c.width), `its name column fits the first rows (${JSON.stringify(large.slice(0, 2))})`);

  // --- Review r1: leaving a cell for another pane (pressing its tab header) keeps that pane active ---
  await run(() => ws.open('SS/Table.md'));
  await until(() => run(() => ws.active.path === 'SS/Table.md' && !!ws.view));
  await setDoc(HAND2);
  await sleep(300);
  await run(() => ws.split());
  await until(() => run(() => document.querySelectorAll('.workspace-tabs').length === 2));
  await run(() => ws.open('SS/Embeds.md'));
  await sleep(400);
  const panes = await run(() => [...document.querySelectorAll('.workspace-tabs')].map((el) => el.querySelector('.cm-table-widget') ? 'table' : 'other'));
  check(panes.includes('table') && panes.includes('other'), `two panes, one showing the table (${JSON.stringify(panes)})`);
  const paneOf = () => run(() => { const el = document.activeElement?.closest('.workspace-tabs'); const active = document.querySelector('.workspace-tabs.mod-active'); return { focus: el ? (el.querySelector('.cm-table-widget') ? 'table' : 'other') : 'none', active: active?.querySelector('.cm-table-widget') ? 'table' : 'other' }; });
  const tableCell = await run(() => { const pane = [...document.querySelectorAll('.workspace-tabs')].find((el) => el.querySelector('.cm-table-widget')); const td = [...pane.querySelectorAll('.cm-table-widget td')].find((td) => td.textContent.trim() === '12'); const r = td.getBoundingClientRect(); return { x: r.x + r.width - 4, y: r.y + r.height / 2 }; });
  await click(tableCell);
  await sleep(200);
  check(await focus() === 'cell' && (await paneOf()).active === 'table', `a click in the table's cell makes its pane active (${JSON.stringify(await paneOf())})`);
  const otherTab = await run(() => { const pane = [...document.querySelectorAll('.workspace-tabs')].find((el) => !el.querySelector('.cm-table-widget')); const r = pane.querySelector('.workspace-tab-header.is-active').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...otherTab });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...otherTab, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(300);
  const held = await paneOf();
  check(held.active === 'other' && held.focus !== 'table', `pressing the other pane's tab header, held: that pane stays active, the table's note does not take the keyboard back (${JSON.stringify(held)})`);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...otherTab, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(300);
  const released = await paneOf();
  check(released.active === 'other' && released.focus !== 'table', `released: the other pane is still the active one (${JSON.stringify(released)})`);
  check(await run(() => !document.querySelector('.cm-table-widget .cm-table-cell')), 'the table cell was left');
});
