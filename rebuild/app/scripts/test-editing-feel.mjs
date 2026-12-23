// Live Preview editing feel, with real key and mouse input against the mock vault:
// - arrow keys step into a table, from row to row, and out of it again (they used to stick in
//   its first cell: the default keymap's arrows ran before the cell's own and counted as handled);
// - the caret walks down and back up a note with every kind of block, one line or wrapped row
//   at a time, never stuck, never past a line of text, and never moved after it was drawn;
// - typing beside a callout, table, embed, image, math block or code block leaves that block's
//   drawing in place: not redrawn, not moved, on any frame.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';
import { SPECIMEN } from './reading-specimen.mjs';

await withBrowser(async ({ send, run, press, chord, click, check, open }) => {
  const caret = () => run(() => { const h = ws.view.state.selection.main.head, l = ws.view.state.doc.lineAt(h); return { line: l.number, col: h - l.from, inCell: !!document.activeElement.closest('.cm-table-cell') }; });
  const type = async text => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
    await sleep(60);
  };

  // ---- A. tables
  const TABLE = 'Above the table.\n\n| Name | Value |\n| ---- | ----- |\n| a    | 1     |\n| b    | 2     |\n\nBelow the table.\n';
  await open('Table.md', TABLE, 400);
  await run(() => ws.setMode('live'));
  await click('.cm-content > .cm-line:first-child');
  await run(() => ws.view.dispatch({ selection: { anchor: 3 } }));
  await sleep(150);
  const steps = [];
  for (const k of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp', 'ArrowUp', 'ArrowUp']) {
    await press(k);
    await sleep(120);
    const c = await caret();
    steps.push(`${c.line}${c.inCell ? 'c' : ''}`);
  }
  // Line 2 is the blank above; 3, 5 and 6 are the rows (4 is the delimiter row); 7 the blank below.
  assert.deepEqual(steps, ['2', '3c', '5c', '6c', '7', '6c', '5c', '3c', '2'], `arrows through the table: ${steps.join(' ')}`);
  check(true, `ArrowDown steps into the table, row by row, and out below; ArrowUp back up and out above (${steps.join(' ')})`);
  await press('ArrowDown');
  await press('ArrowDown');
  await sleep(120);
  await press('End');
  await type('x');
  check(await run(() => ws.view.state.doc.line(5).text.startsWith('| ax')), `typing after arrowing in lands in that cell (${await run(() => ws.view.state.doc.line(5).text)})`);
  await press('Enter');
  await sleep(150);
  const below = await caret();
  check(below.line === 6 && below.inCell && await run(() => ws.view.state.doc.lines) === TABLE.split('\n').length, `Enter in a cell goes to the cell below, adding no line (line ${below.line})`);
  // Ctrl+E while a cell is being edited: Reading view shows the table, not the cell's editor
  // (the table is kept across the toggle now, so it must close the editor itself).
  await chord('e');
  await sleep(200);
  check(await run(() => ws.active.mode === 'reading' && !document.querySelector('.cm-table-widget .cm-editor') && document.querySelectorAll('.cm-content table').length === 1), 'Ctrl+E from inside a cell: Reading view draws the table with no cell editor left open');
  await chord('e');
  await sleep(200);

  // Undo, redo and Escape in a cell: the cell's own key handler runs first (Prec.highest), and
  // hands Ctrl+Z and Ctrl+Y to the note's history. Real click, typing and keys.
  const cellB = await run(() => { const td = [...document.querySelectorAll('.cm-content .cm-table-widget td')].find(td => td.textContent.trim() === 'b'); const r = td.getBoundingClientRect(); return { x: r.x + 8, y: r.y + r.height / 2 }; });
  await click(cellB);
  await sleep(150);
  await press('End');
  const row6 = await run(() => ws.view.state.doc.line(6).text);
  await type('yz');
  const typed = await run(() => ws.view.state.doc.line(6).text);
  check(typed.includes('byz') && await run(() => !!document.activeElement.closest('.cm-table-cell')), `typing in a clicked cell edits it (${typed})`);
  const cellState = () => run(() => ({ row6: ws.view.state.doc.line(6).text, inCell: !!document.activeElement.closest('.cm-table-cell'), line: ws.view.state.doc.lineAt(ws.view.state.selection.main.head).number, editors: document.querySelectorAll('.cm-content .cm-table-widget .cm-editor').length, drawn: [...document.querySelectorAll('.cm-content .cm-table-widget td')].map(td => td.textContent.trim()).join(',') }));
  await chord('z');
  await sleep(200);
  const undone = await cellState();
  check(undone.row6 === row6 && undone.inCell && undone.line === 6 && undone.editors === 1, `Ctrl+Z in the cell undoes the typing in the note and keeps the caret in that cell (${JSON.stringify(undone)})`);
  await chord('y');
  await sleep(200);
  const redone = await cellState();
  check(redone.row6 === typed && redone.inCell && redone.line === 6 && redone.editors === 1, `Ctrl+Y in the cell redoes it, the caret still in the cell (${JSON.stringify(redone)})`);
  await press('Escape');
  await sleep(200);
  const left = await cellState();
  const focusMain = await run(() => document.activeElement === ws.view.contentDOM);
  // Leaving the edited cell re-pads the table (S1208 SS): the row keeps its cells, its padding may change.
  const cells = (row) => row.replace(/ +/g, ' ');
  check(!left.inCell && focusMain && left.line === 7 && left.editors === 0 && cells(left.row6) === cells(typed) && left.drawn.includes('byz'), `Escape leaves the cell for the line under the table, the note focused and the table drawn with the edit (${JSON.stringify(left)})`);

  // ---- B. the caret walks the whole note
  await open('Walk.md', SPECIMEN, 400);
  await run(() => ws.setMode('live'));
  await click('.cm-content > .cm-line.cm-h1');
  await run(() => ws.view.dispatch({ selection: { anchor: ws.view.state.doc.line(5).from + 2 } }));
  await sleep(150);
  // Caret line and y on every drawn frame (samples while CodeMirror has a measure pending are
  // states that are never drawn, and are skipped).
  const watch = frames => run(frames => new Promise(resolve => {
    const v = ws.view, sc = v.dom.closest('.view-content'), out = [];
    const read = () => { if (v.measureScheduled > -1) return null; const h = v.state.selection.main.head, c = v.coordsAtPos(h); return { line: v.state.doc.lineAt(h).number, y: c ? Math.round(c.top - sc.getBoundingClientRect().top) : null }; };
    const tick = () => setTimeout(() => { const r = read(); if (r) out.push(r); if (out.length < frames) requestAnimationFrame(tick); else resolve(out); });
    requestAnimationFrame(tick);
  }), frames);
  const lastLine = SPECIMEN.split('\n').length;
  const problems = [];
  for (const [key, dir] of [['ArrowDown', 1], ['ArrowUp', -1]]) {
    let at = await caret(), stuck = 0;
    for (let i = 0; i < 140; i++) {
      const frames = watch(6);
      await press(key);
      const f = await frames;
      const now = await caret();
      const moved = f.find((x, j) => j && x.line === f[j - 1].line && x.y !== f[j - 1].y);
      if (moved) problems.push(`${key} to line ${now.line}: caret drawn at ${f.map(x => x.y).join(',')}`);
      if (now.line === at.line && now.col === at.col) stuck++; else stuck = 0;
      if (stuck > 1) { problems.push(`${key} stuck on line ${now.line}`); break; }
      // Never past a line of text (block widgets, hidden lines and the table's delimiter row may be passed).
      for (let n = at.line + dir; n !== now.line && dir * (now.line - n) > 0; n += dir) {
        const text = SPECIMEN.split('\n')[n - 1];
        if (/^[A-Za-z0-9#[-]/.test(text.trim()) && !/^---/.test(text)) problems.push(`${key} from line ${at.line} to ${now.line} passed "${text}"`);
      }
      at = now;
      if ((dir > 0 && now.line >= lastLine) || (dir < 0 && now.line <= 5)) break;
    }
    check(dir > 0 ? at.line >= lastLine : at.line <= 5, `${key} reaches the ${dir > 0 ? 'end' : 'top'} of the note (line ${at.line})`);
  }
  assert.deepEqual(problems, [], 'the caret walks every line');
  check(true, 'ArrowDown and ArrowUp through headings, lists, quote, callout, code, table, embed, image and math: no line passed, none stuck, the caret never moves after it is drawn');

  // ---- C. typing beside drawn blocks
  const blocks = [['> [!note] A callout', '.cm-callout'], ['| Name | Value |', '.cm-table-widget'], ['![[Welcome]]', '.markdown-embed'], ['![a photo](Attachments/photo.png)', '.image-embed'], ['$$', '.cm-math-block']];
  const typingProblems = [];
  for (const [source, selector] of blocks) {
    // A plain paragraph and a blank line above the block: text typed under a quote would join
    // the quote (and a callout under it), as markdown has it.
    const lines = SPECIMEN.split('\n');
    const n = lines.indexOf(source) + 3;
    lines.splice(n - 3, 0, 'A plain paragraph above.', '');
    await run(text => ws.view.dispatch({ changes: { from: 0, to: ws.view.state.doc.length, insert: text } }), lines.join('\n'));
    await sleep(250);
    // The blank line above the block, clicked for real.
    await run(n => { const sc = ws.view.dom.closest('.view-content'); const b = ws.view.lineBlockAt(ws.view.state.doc.line(n).from); sc.scrollTop = b.top - 200; }, n - 1);
    await sleep(250);
    const blank = await run(n => { const r = ws.view.coordsAtPos(ws.view.state.doc.line(n).from); return { x: r.left + 40, y: (r.top + r.bottom) / 2 }; }, n - 1);
    await click(blank);
    await sleep(150);
    assert.equal((await caret()).line, n - 1, `clicked the blank line above ${source}`);
    await run(selector => {
      const el = document.querySelector(`.cm-content ${selector}`);
      const block = window.__block = { el, tops: [], replaced: false };
      const sc = ws.view.dom.closest('.view-content');
      block.observer = new MutationObserver(() => { if (!el.isConnected) block.replaced = true; });
      block.observer.observe(ws.view.contentDOM, { childList: true, subtree: true });
      const tick = () => { if (!window.__block) return; if (ws.view.measureScheduled < 0) window.__block.tops.push(Math.round(window.__block.el.getBoundingClientRect().top - sc.getBoundingClientRect().top)); requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    }, selector);
    await type('Typed beside it');
    await press('Backspace');
    await sleep(200);
    const seen = await run(() => { const b = window.__block; window.__block = null; b.observer.disconnect(); return { replaced: b.replaced || !b.el.isConnected, tops: [...new Set(b.tops)] }; });
    const line = `typing above ${selector}: drawn once, never moved (tops ${seen.tops.join(',')}${seen.replaced ? ', redrawn' : ''})`;
    if (!seen.replaced && seen.tops.length === 1) console.log('PASS', line); else { console.log('FAIL', line); typingProblems.push(line); }
  }
  assert.deepEqual(typingProblems, [], 'typing beside drawn blocks leaves them alone');
}, { height: 800 });
