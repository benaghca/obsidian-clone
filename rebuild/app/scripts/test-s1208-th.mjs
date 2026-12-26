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
// From review r2: a clipboard that answers after the selection moved within its cell; a long table's menu, which waited for
// the whole table to be drawn again; a playing recording whose embed is fenced out.
// From review r4: a clipboard that answers as another cell is right-clicked; the menu of a cell its row is too short for (from r5, in a callout's table too).
// From review r3: a right-click, and a playing recording, in a cell after one that was typed in; the menu of a second table
// while a long one is being edited.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ run: ask, send, open, click: clickAt, move, press, chord, check }) => {
  // With CHECK_SOFT=1 on old code, a step whose thing is not there goes on empty-handed too.
  const run = process.env.CHECK_SOFT ? (...args) => ask(...args).catch(() => ({})) : ask;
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

  // Menu Paste saves through the note even when the original cell editor has gone away.
  const lastBodyCell = () => run(() => { const r = [...document.querySelectorAll('.cm-table-widget tr')][1]?.lastElementChild.getBoundingClientRect(); return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  const unpadded = 'Above\n\n|name|qty|\n|---|---|\n|milk|100|\n\nBelow\n';
  const padded = 'Above\n\n| name | qty |\n| ---- | --- |\n| milk | 100 |\n\nBelow\n';
  const shortRow = 'Above\n\n| a | b | c |\n| --- | --- | --- |\n| one | two |\n| x | y | z |\n\nBelow\n';
  // Review int3. A short row under the selection, Tab adding a row, typing in that short row then Tab,
  // and a collapsed caret in a table with no outer pipes. Review int4: that caret, then a space, then Tab.
  // Review int5: that caret, then two spaces, then Tab.
  const eggs = 'Above\n\n|name|qty|\n|---|---|\n|milk|100|\n|eggs|\n\nBelow\n';
  const eggsPadded = 'Above\n\n| name | qty |\n| ---- | --- |\n| milk | 100 |\n| eggs |     |\n\nBelow\n';
  const rowPadded = 'Above\n\n| name | qty |\n| ---- | --- |\n| milk | 100 |\n|      |     |\n\nBelow\n';
  const bare = 'Above\n\nname|qty\n---|---\nmilk|100\n\nBelow\n';
  const typedRow = 'Above\n\n| a | b | c |\n| --- | --- | --- |\n| one | two |\n\nBelow\n';
  const typedPadded = 'Above\n\n| a   | b   | c   |\n| --- | --- | --- |\n| one | two | q   |\n|     |     |     |\n\nBelow\n';
  for (const kind of ['files', 'image', 'empty', 'async', 'tab', 'short', 'eggs', 'row', 'typed', 'caret', 'space', 'spaces']) {
    const delayed = ['async', 'tab', 'short', 'eggs', 'row', 'typed', 'caret', 'space', 'spaces'].includes(kind);
    const bareCaret = kind === 'caret' || kind === 'space' || kind === 'spaces';
    const initial = kind === 'tab' || kind === 'row' ? unpadded : kind === 'eggs' ? eggs : kind === 'short' ? shortRow : kind === 'typed' ? typedRow : bareCaret ? bare : TABLE;
    const beforePaste = kind === 'tab' || bareCaret ? padded : kind === 'eggs' ? eggsPadded : kind === 'row' ? rowPadded : kind === 'short' ? shortRow.replace('two |', 'two | q |') : kind === 'typed' ? typedPadded : TABLE;
    await open(`TH/Attachment ${kind}.md`, initial, 400);
    if (kind === 'short' || kind === 'typed') await click(await lastBodyCell(), 'right');
    else if (kind === 'row') {
      await double(await point('td', '100'));
      await click(await point('td', '100'), 'right');
    } else if (bareCaret) {
      await click(await point('td', 'milk'));
      await press('Home');
      const atMilk = await run(() => {
        const sel = getSelection(), r = sel?.rangeCount ? sel.getRangeAt(0).getBoundingClientRect() : null;
        return r && r.width >= 0 ? { x: r.left + 1, y: r.top + Math.max(r.height, 2) / 2 } : null;
      });
      await click(atMilk, 'right');
    } else {
      await double(await point('td', 'milk'));
      await click(await point('td', 'milk'), 'right');
    }
    await sleep(100);
    await run(async (kind) => {
      const { setMockClipboardImage, setMockOutside } = await import('/src/mock/backend.ts');
      const exec = document.execCommand.bind(document);
      window.__restorePaste = () => {
        setMockClipboardImage(null);
        setMockOutside({});
        delete document.execCommand;
        delete navigator.clipboard.read;
        delete window.__releaseImage;
        delete window.__restorePaste;
      };
      if (kind === 'files') setMockOutside({
        '/home/me/First.png': 'FIRST', '/home/me/Second.png': 'SECOND',
      });
      if (kind === 'empty') setMockClipboardImage(new TextEncoder().encode('image/png\nempty'));
      if (kind === 'async') navigator.clipboard.read = () => new Promise(resolve => {
        window.__releaseImage = () => resolve([{ types: ['image/png'], getType: async () => new Blob(['async']) }]);
      });
      document.execCommand = (command, ...args) => {
        if (command !== 'paste') return exec(command, ...args);
        if (kind === 'async') return false;
        const data = new DataTransfer();
        if (kind === 'files') data.setData('text/uri-list', '');
        if (kind === 'image') data.items.add(new File(['image'], 'image.png', { type: 'image/png' }));
        document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
        return true;
      };
    }, delayed ? 'async' : kind);
    await choose('Paste');
    if (delayed) {
      if (bareCaret) {
        const placed = await editor();
        check(placed.from === placed.to && placed.from === placed.doc.indexOf('milk'), `the caret is the first character of milk (${placed.from})`);
      }
      if (kind === 'space' || kind === 'spaces') await typeKeys(kind === 'spaces' ? '  ' : ' ');
      if (kind === 'tab' || kind === 'eggs' || kind === 'row' || bareCaret) await press('Tab');
      else if (kind === 'typed') { await typeKeys('q'); await press('Tab'); }
      else if (kind === 'short') await typeKeys('q');
      else await click(await point('td', '9'));
      await sleep(100);
      check(await doc() === beforePaste, `menu ${kind} retains intervening edits before image release`);
      await run(() => window.__releaseImage?.());
    }
    for (let n = 0; n < 60 && await doc() === beforePaste; n++) await sleep(50);
    await run(() => window.__restorePaste());
    const pasted = await editor();
    const names = [...pasted.doc.matchAll(/!\[\[([^\]]+)\]\]/g)].map(m => m[1]);
    const embeds = kind === 'files' ? '![[First.png]]<br>![[Second.png]]' : `![[${names[0]}]]`;
    const expected = kind === 'short' ? beforePaste.replace(' q |', ` ${embeds}q |`)
      : kind === 'typed' ? beforePaste.replace('| q   |', `| ${embeds}q   |`)
      : kind === 'caret' ? beforePaste.replace('| milk |', `| ${embeds}milk |`)
      : kind === 'space' || kind === 'spaces' ? beforePaste.replace('| milk |', `|${embeds} milk |`)
      : kind === 'row' ? beforePaste.replace('100', embeds)
      : beforePaste.replace('milk', embeds);
    check(pasted.doc === expected && (kind === 'files' || /^Pasted image \d{14}(?: \d+)?\.png$/.test(names[0])),
      `menu ${kind} paste lands in the original cell (${JSON.stringify(pasted.doc)})`);
    if (kind === 'tab' || kind === 'eggs' || bareCaret) check(pasted.cell === '100', 'the delayed image leaves the Tab destination focused');
    if (kind === 'async') check(pasted.cell === '9', 'the delayed image leaves the new cell focused');
    if (kind === 'row' || kind === 'typed') {
      const dest = await run(() => {
        const el = document.activeElement?.closest('td');
        const row = el?.parentElement;
        const rows = row ? [...row.parentElement.children] : [];
        return { text: (el?.querySelector('.cm-table-cell')?.textContent ?? '').replace(/\s/g, ''), last: !!row && row === rows.at(-1), col: el?.cellIndex ?? -1 };
      });
      check(dest.last && dest.col === 0 && dest.text === '', `the delayed image leaves the new row focused (${JSON.stringify(dest)})`);
    }
    const bytes = await run(async names => {
      const { api } = await import('/src/api.ts');
      const files = await api.listFiles();
      return Promise.all(names.map(async name => {
        const file = files.find(f => f.path.split('/').pop() === name);
        return file && new TextDecoder().decode(await api.readFileBytes(file.path));
      }));
    }, names);
    check(JSON.stringify(bytes) === JSON.stringify(kind === 'files' ? ['FIRST', 'SECOND'] : [delayed ? 'async' : kind]), `menu ${kind} paste saves the original bytes`);
    await chord('z');
    await sleep(200);
    check(await doc() === beforePaste, `one undo restores the table after menu ${kind} paste`);
  }

  // A paste whose clipboard answers late, its cell left by then: "milk" was selected, and "9" is shorter.
  await run(() => {
    window.__warned = [];
    const warn = console.warn;
    console.warn = (...args) => { __warned.push(args.map(String).join(' ')); warn(...args); };
    navigator.clipboard.readText = () => new Promise((resolve) => { window.__answer = resolve; });
  });
  for (const [where, leave, typed] of [['another cell', () => point('td', '9'), ['| 9   |', '| 97   |']], ['the text under the table', () => at('Below', 2), ['Below', 'Be7low']]]) {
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
    check(await doc() === TABLE.replace(...typed), `and typing goes on in ${where} (${JSON.stringify(await doc())})`);
  }
  // The same, with another word of the cell selected meanwhile; and Cut's own way when the browser's cut is refused.
  const OAT = TABLE.replace('| milk |', '| oat milk |');
  await run(() => {
    navigator.clipboard.writeText = () => new Promise((resolve) => { window.__answer = resolve; });
    const exec = document.execCommand.bind(document);
    document.execCommand = (name, ...rest) => name !== 'cut' && exec(name, ...rest);
  });
  for (const item of ['Paste as plain text', 'Cut']) {
    await open(`TH/Late ${item}.md`, OAT, 400);
    await double(await inText('td', 'oat milk', 1));
    await click(await inText('td', 'oat milk', 1), 'right');
    await sleep(100);
    await choose(item);
    await double(await inText('td', 'oat milk', 6));
    const asked = await run(() => { const asked = !!window.__answer; __answer?.('late'); window.__answer = null; return asked; });
    await sleep(200);
    now = await editor();
    check(asked && now.doc === OAT && now.doc.slice(now.from, now.to) === 'milk', `${item} answered after another word of the cell was selected changes neither (${JSON.stringify([now.doc, now.doc.slice(now.from, now.to)])})`);
    // The same selection, but the cell's text changed (from disk, say).
    await double(await inText('td', 'oat milk', 1));
    await click(await inText('td', 'oat milk', 1), 'right');
    await sleep(100);
    await choose(item);
    await run(() => { const at = ws.view.state.doc.toString().indexOf('milk'); if (at >= 0) ws.view.dispatch({ changes: { from: at, to: at + 4, insert: 'bran' } }); });
    await sleep(100);
    const pending = await run(() => { const asked = !!window.__answer; __answer?.('late'); window.__answer = null; return asked; });
    await sleep(200);
    now = await editor();
    check(pending && now.doc === OAT.replace('milk', 'bran') && now.doc.slice(now.from, now.to) === 'oat', `nor does ${item} answered after the cell's text changed under the same selection (${JSON.stringify([now.doc, now.doc.slice(now.from, now.to)])})`);
  }
  // Answered from the right-click itself, right after the table's own handler: the caret is in the cell clicked, and the
  // cell left is still drawn with its editor, which has no say any more (review r4).
  const PAIR = `${TABLE}\n| p | q |\n| - | - |\n| small | two |\n`;
  for (const item of ['Paste as plain text', 'Cut']) {
    for (const [where, cell] of [['another cell', 'rice'], ['a second table', 'small']]) {
      await open(`TH/Early ${item} ${where}.md`, PAIR, 400);
      await double(await point('td', 'milk'));
      await click(await point('td', 'milk'), 'right');
      await sleep(100);
      await choose(item);
      await run(() => {
        window.__early = null;
        document.addEventListener('contextmenu', (e) => e.target.closest('.cm-table-widget').addEventListener('contextmenu', async () => {
          const s = ws.view.state.selection.main;
          window.__early = { asked: !!window.__answer, old: document.querySelector('.cm-table-cell')?.textContent ?? null, line: ws.view.state.doc.lineAt(s.head).text };
          __answer?.('late');
          window.__answer = null;
          // The promises' own turns, which all come before the next frame.
          for (let i = 0; i < 50; i++) await null;
          const at = ws.view.state.selection.main.head;
          Object.assign(window.__early, { still: document.querySelector('.cm-table-cell')?.textContent ?? null, doc: ws.view.state.doc.toString(), after: ws.view.state.doc.lineAt(at).text });
        }, { once: true }), { capture: true, once: true });
      });
      await click(await point('td', cell), 'right');
      await sleep(200);
      const early = await run(() => window.__early ?? {});
      now = await editor();
      check(early.asked && early.old === 'milk' && early.still === 'milk' && early.line.includes(cell) && early.doc === PAIR && early.after === early.line && now.doc === PAIR && now.cell === cell,
        `${item} answered as ${where} is right-clicked changes nothing, and the caret stays there (${JSON.stringify([early, now.doc === PAIR, now.cell])})`);
      await press('Escape');
      await press('End');
      await typeKeys('7');
      await sleep(100);
      check(await doc() === PAIR.replace(cell, `${cell}7`) || (await doc()).replace(/ +|-+/g, '') === PAIR.replace(cell, `${cell}7`).replace(/ +|-+/g, ''), `and typing goes on in ${where} (${JSON.stringify(await doc())})`);
    }
  }
  await run(() => { delete navigator.clipboard.readText; delete navigator.clipboard.writeText; delete document.execCommand; });

  // A cell its row is too short for: the menu changes nothing, its Paste gives the row that cell, in one step.
  await run(() => { navigator.clipboard.readText = async () => 'ZZ'; });
  for (const [how, head, row, want] of [
    ['without a closing pipe', '| a | b | c |\n| --- | --- | --- |', '| one | two', '| one | two | ZZ |'],
    ['with a closing pipe', '| a | b | c |\n| --- | --- | --- |', '| one | two |', '| one | two | ZZ |'],
    ['two cells short', '| a | b | c | d |\n| --- | --- | --- | --- |', '| one | two |', '| one | two |  | ZZ |'],
    ['with no outer pipes', 'a | b | c\n--- | --- | ---', 'one | two', 'one | two | ZZ |'],
  ]) {
    const SHORT = `Above\n\n${head}\n${row}\n| x | y | z |\n\nBelow\n`;
    const inLast = () => run(() => { const c = document.activeElement?.closest('td'); return !!c && c === [...document.querySelectorAll('.cm-table-widget tr')][1].lastElementChild; });
    await open(`TH/Short ${how}.md`, SHORT, 400);
    await click(await lastBodyCell(), 'right');
    await sleep(150);
    check(await doc() === SHORT && await inLast(), `a right-click in the missing last cell of a row ${how} opens it, the note as it was (${JSON.stringify(await doc())}, ${await inLast()})`);
    await choose('Paste as plain text');
    await sleep(200);
    check(await doc() === SHORT.replace(`${row}\n`, `${want}\n`), `Paste there makes the row ${JSON.stringify(want)} (${JSON.stringify(await doc())})`);
    await chord('z');
    await sleep(200);
    check(await doc() === SHORT && await inLast(), `one Ctrl+Z takes it back, the caret still in that cell (${JSON.stringify(await doc())}, ${await inLast()})`);
    await typeKeys('q ');
    await typeKeys('r');
    await sleep(150);
    check(await doc() === SHORT.replace(`${row}\n`, `${want.replace('ZZ', 'q r')}\n`), `and typing goes on in it (${JSON.stringify(await doc())})`);
  }
  // The same in a callout's table, which is drawn without the quote's prefixes and its title: the paste goes in the clicked
  // cell's place in the quoted line. The title is long, as the table's own offsets counted from the callout's start end in it.
  const TITLE = '[!note] A sufficiently long title to make the misplaced insertion easy to spot';
  const cellPoint = (row, col) => run((row, col) => { const r = [...document.querySelectorAll('.cm-table-widget tr')][row]?.cells[col]?.getBoundingClientRect(); return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, row, col);
  for (const [how, q, row, col, clip, want] of [
    ['a missing cell, no closing pipe', '> ', '| one | two', 2, 'ZZ', '| one | two | ZZ |'],
    ['a missing cell, a closing pipe', '> ', '| one | two |', 2, 'ZZ', '| one | two | ZZ |'],
    ['a missing cell, lines and pipes pasted', '> ', '| one | two', 2, 'x | y\nz', '| one | two | x \\| y<br>z |'],
    ['a missing cell, two short', '> ', '| one |', 2, 'ZZ', '| one |  | ZZ |'],
    ['a missing cell of a nested callout', '> > ', '| one | two', 2, 'ZZ', '| one | two | ZZ |'],
    ['an empty cell', '> ', '| one |  | three |', 1, 'ZZ', '| one | ZZ | three |'],
  ]) {
    const quoted = `Above\n\n${q === '> ' ? '' : '> [!tip] Outer\n'}${q}${TITLE}\n${q}| a | b | c |\n${q}| --- | --- | --- |\n${q}${row}\n${q}| x | y | z |\n\nBelow\n`;
    await run((clip) => { navigator.clipboard.readText = async () => clip; }, clip);
    await open(`TH/Quoted ${how}.md`, quoted, 400);
    await click(await cellPoint(1, col), 'right');
    await sleep(150);
    check(await doc() === quoted, `a right-click in ${how} in a callout leaves the note as it was`);
    await choose('Paste as plain text');
    await sleep(200);
    check(await doc() === quoted.replace(`${q}${row}\n`, `${q}${want}\n`), `Paste in ${how} in a callout makes that row ${JSON.stringify(want)}, the title and prefixes as they were (${JSON.stringify(await doc())})`);
    await chord('z');
    await sleep(200);
    check(await doc() === quoted, `and one Ctrl+Z takes it back (${JSON.stringify(await doc())})`);
  }
  // A cell with text: where the press was in it.
  await run(() => { navigator.clipboard.readText = async () => 'ZZ'; });
  const FULL = `Above\n\n> ${TITLE}\n> | a | b |\n> | --- | --- |\n> | one | milk |\n\nBelow\n`;
  await open('TH/Quoted text.md', FULL, 400);
  await click(await inText('.cm-table-widget td', 'milk', 2), 'right');
  await sleep(150);
  await choose('Paste as plain text');
  await sleep(200);
  check(await doc() === FULL.replace('milk', 'miZZlk'), `Paste in a callout's cell goes to the character right-clicked (${JSON.stringify(await doc())})`);
  // Another file's table, embedded: its rows are not the note's to edit, whatever their text.
  await open('TH/Other table.md', '| a | b | c |\n| --- | --- | --- |\n| one | two\n', 300);
  const HOST = `Above\n\n![[Other table]]\n\n| a | b | c |\n| --- | --- | --- |\n| one | two\n\nBelow\n`;
  await open('TH/Embeds a table.md', HOST, 800);
  const inEmbed = await run(() => !!document.querySelector('.markdown-embed .cm-table-widget'));
  await click(await cellPoint(1, 2), 'right');
  await sleep(150);
  now = await editor();
  check(inEmbed && now.doc === HOST && now.from === HOST.indexOf('![[') && now.to === now.from, `a right-click in an embedded file's table has its place at the embed (${JSON.stringify([inEmbed, now.from, now.to])})`);
  await choose('Paste as plain text');
  await sleep(200);
  const other = await run(async () => (await import('/src/api.ts')).api.readNote('TH/Other table.md'));
  check(await doc() === HOST.replace('![[', 'ZZ![[') && other === '| a | b | c |\n| --- | --- | --- |\n| one | two\n', `and Paste there goes right before the embed, no table changed here or in that file (${JSON.stringify([await doc(), other])})`);
  await press('Escape');
  // The embed ends a note shorter than the other file's table: the cell's place in that file is past this note's end.
  const TINY = 'Above\n\n![[Other table]]\n';
  await open('TH/Ends in an embed.md', TINY, 800);
  await click(await at('Above', 2));
  await run(() => { window.__thrown = []; window.addEventListener('error', (e) => __thrown.push(e.message)); });
  await click(await cellPoint(1, 2), 'right');
  await sleep(150);
  now = await editor();
  const shown = await run(() => ({ menu: !!document.querySelector('.menu .menu-item'), thrown: window.__thrown }));
  check(shown.menu && !shown.thrown?.length && now.doc === TINY && now.from === TINY.indexOf('![[') && now.to === now.from, `a right-click in a table embedded at the end of a short note opens the menu, its place at the embed (${JSON.stringify([shown, now.from, now.to])})`);
  await choose('Paste as plain text');
  await sleep(200);
  const still = await run(async () => (await import('/src/api.ts')).api.readNote('TH/Other table.md'));
  check(await doc() === TINY.replace('![[', 'ZZ![[') && still === '| a | b | c |\n| --- | --- | --- |\n| one | two\n', `and Paste goes right before the embed, that file as it was (${JSON.stringify([await doc(), still])})`);
  await press('Escape');
  // The embed inside a callout: the editor's own place for it is the callout's start, ahead of its ">".
  const OTHER = '| a | b | c |\n| --- | --- | --- |\n| one | two\n';
  // The files between this note and the drawn table, each as it was after a paste.
  const FILES = { 'Other table': OTHER, Middle: '![[Other table]]\n', 'Boxed table': `> [!tip] Theirs\n${OTHER.replace(/^(?=.)/gm, '> ')}` };
  const changed = async (names) => { const bad = []; for (const name of names) if (await run(async (path) => (await import('/src/api.ts')).api.readNote(path), `TH/${name}.md`) !== FILES[name]) bad.push(name); return bad; };
  await open('TH/Middle.md', FILES.Middle, 300);
  await open('TH/Boxed table.md', FILES['Boxed table'], 300);
  for (const [how, embed, host, files] of [
    ['a callout', '![[Other table]]', 'Above\n\n> [!note] Keep\n> ![[Other table]]\n', ['Other table']],
    ['a nested callout', '![[Other table]]', 'Above\n\n> [!note] Keep\n> Words\n>\n> > [!tip] Inner\n> > ![[Other table]]\n', ['Other table']],
    ['an embed of its own in a callout', '![[Middle]]', 'Above\n\n> [!note] Keep\n> ![[Middle]]\n', ['Middle', 'Other table']],
    ["a callout of the other file, that embedded in one here", '![[Boxed table]]', 'Above\n\n> [!note] Keep\n> ![[Boxed table]]\n', ['Boxed table']],
  ]) {
    await open(`TH/Embed in ${how}.md`, host, 900);
    await click(await at('Above', 2));
    await run(() => { window.__thrown = []; });
    await click(await cellPoint(1, 2), 'right');
    await sleep(150);
    now = await editor();
    const seen = await run(() => ({ menu: !!document.querySelector('.menu .menu-item'), thrown: window.__thrown }));
    check(seen.menu && !seen.thrown?.length && now.doc === host && now.from === host.indexOf(embed) && now.to === now.from, `a right-click in a table embedded in ${how} opens the menu, its place at the embed (${JSON.stringify([seen, now.from, now.to, host.indexOf(embed)])})`);
    await choose('Paste as plain text');
    await sleep(200);
    const bad = await changed(files);
    check(await doc() === host.replace(embed, `ZZ${embed}`) && !bad.length, `Paste goes right before the embed in ${how}, ${files.join(' and ')} as before (${JSON.stringify([await doc(), bad])})`);
    await chord('z');
    await sleep(200);
    check(await doc() === host, `and one Ctrl+Z takes it back (${JSON.stringify(await doc())})`);
    await click(await at('Above', 2));
    await sleep(500);
    await click(await cellPoint(1, 2));
    await sleep(150);
    now = await editor();
    check(now.doc === host && now.from === host.indexOf(embed) && now.to === now.from, `a left click there goes to the embed too (${JSON.stringify([now.from, now.to, host.indexOf(embed)])})`);
  }
  // Beside the cells: the strip under the table is the widget's, and no cell is pressed there.
  const strip = (selector) => run((selector) => {
    const w = document.querySelector(selector), last = [...w.querySelectorAll('tr')].at(-1).cells[0].getBoundingClientRect();
    const p = { x: last.x + last.width / 2, y: last.bottom + 8 };
    return { ...p, widget: document.elementFromPoint(p.x, p.y) === w };
  }, selector);
  const QUOTE = `Above\n\n> [!note] Keep\n${OTHER.replace(/^(?=.)/gm, '> ')}\nBelow\n`;
  const NESTED = 'Above\n\n> [!note] Keep\n> | a | b |\n> | --- | --- |\n> | one | two |\n> | three | ![[Other table]] |\n';
  for (const [how, host, want, files] of [
    ['a table embedded in a callout table cell', NESTED, '| three | ‸![[Other table]] |', ['Other table']],
    ['a table embedded in a callout', 'Above\n\n> [!note] Keep\n> ![[Other table]]\n', '> ‸![[Other table]]', ['Other table']],
    ["a callout's own table", QUOTE, '> | ‸a | b | c |', []],
  ]) {
    const plain = want.replace('‸', ''), caret = host.indexOf(plain) + want.indexOf('‸');
    await open(`TH/Beside ${host === NESTED ? 'nested' : files.length ? 'embedded' : 'own'}.md`, host, 900);
    await click(await at('Above', 2));
    await run(() => { window.__thrown = []; });
    const selector = host === NESTED ? '.cm-table-widget td .cm-table-widget' : '.cm-table-widget';
    if (host === NESTED) {
      const left = await strip(selector);
      await click(left);
      await sleep(200);
      now = await editor();
      const errors = await run(() => window.__thrown);
      check(left.widget && !errors.length && now.doc === host && now.from === caret && now.to === caret, `left-click below the inner table places the caret at the embed (${JSON.stringify([left, errors, now.from, caret])})`);
      await click(await at('Above', 2));
      await sleep(500);
      await run(() => { window.__thrown = []; });
    }
    const beside = await strip(selector);
    await click(beside, 'right');
    await sleep(150);
    now = await editor();
    const seen = await run(() => ({ menu: !!document.querySelector('.menu .menu-item'), thrown: window.__thrown }));
    check(beside.widget && seen.menu && !seen.thrown?.length && now.doc === host && now.from === caret && now.to === now.from, `a right-click beside the cells of ${how} opens the menu, its place in ${JSON.stringify(want)} (${JSON.stringify([beside.widget, seen, now.from, now.to, caret])})`);
    await choose('Paste as plain text');
    await sleep(200);
    const bad = await changed(files);
    check(await doc() === host.replace(plain, want.replace('‸', 'ZZ')) && !bad.length, `and Paste goes there, the callout whole (${JSON.stringify([await doc(), bad])})`);
    await chord('z');
    await sleep(200);
    check(await doc() === host, `and one Ctrl+Z takes it back (${JSON.stringify(await doc())})`);
    // "Edit this block" on it (an embed's table shows none): what is typed next stays in the callout too.
    if (files.length) continue;
    await click(await at('Above', 2));
    await sleep(500);
    await move(await cellPoint(1, 0));
    await sleep(200);
    await click(await point('.cm-table-widget > .embed-actions'));
    await sleep(200);
    now = await editor();
    check(now.doc === host && now.from === now.to && now.doc.slice(now.doc.lastIndexOf('\n', now.from - 1) + 1, now.from) === '> ' && now.from === host.indexOf(plain) + 2, `"Edit this block" on ${how} puts the caret after the quote's prefix (${JSON.stringify([now.from, now.to, host.indexOf(plain) + 2])})`);
  }
  await open('TH/Short column.md', 'Above\n\n| a | b | c |\n| --- | --- | --- |\n| one | two\n| x | y | z |\n', 400);
  await click(await run(() => { const r = document.querySelectorAll('.cm-table-widget tr')[1].lastElementChild.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }), 'right');
  await sleep(150);
  await choose('Column');
  await choose('Delete column');
  check(/^\| a +\| b +\|$/m.test(await doc()) && /^\| one \| two \|$/m.test(await doc()), `and "Delete column" there deletes the last column (${JSON.stringify(await doc())})`);
  await run(() => { delete navigator.clipboard.readText; });

  // A right-click in a cell drawn before an earlier one was typed in: the paste goes where the press was.
  await run(() => { navigator.clipboard.readText = async () => 'ZZ'; });
  for (const [how, first, edited, keys] of [['grew', 'tea', 'teaxxxxx', async () => typeKeys('xxxxx')], ['shrank', 'teapots', 't', async () => { for (let i = 0; i < 6; i++) await press('Backspace'); }]]) {
    for (const [where, text, offset, want] of [['a later row', 'milk', 2, 'miZZlk'], ['the same row', '12345', 3, '123ZZ45']]) {
      await open(`TH/Moved ${how} ${where}.md`, `Above\n\n| name | qty |\n| --- | --- |\n| ${first} | 12345 |\n| milk | 100 |\n\nBelow\n`, 400);
      await click(await inText('td', first, 0));
      await press('End');
      await keys();
      await sleep(100);
      const before = await doc();
      const typed = before === `Above\n\n| name | qty |\n| --- | --- |\n| ${edited} | 12345 |\n| milk | 100 |\n\nBelow\n`;
      await click(await inText('td', text, offset), 'right');
      await sleep(100);
      await choose('Paste as plain text');
      check(typed && before !== await doc() && await doc() === before.replace(text, want), `after an earlier cell ${how}, a paste in ${where} goes to the character right-clicked (${JSON.stringify(await doc())})`);
    }
  }
  await run(() => { delete navigator.clipboard.readText; });

  // A long table's menu is on screen before the table is drawn again for the cell clicked.
  const LONG = `Top\n\n| a | b | c | d | e | f |\n| --- | --- | --- | --- | --- | --- |\n${Array.from({ length: 300 }, (_, i) => `| row ${i} | **b** ${i} | [[Link ${i}]] | ${i} | \`x${i}\` | end ${i} |`).join('\n')}\n`;
  await open('TH/Long.md', LONG, 1500);
  await click(await at('Top', 1));
  // Watched from before the press (what the press itself sets off counts too) to the first frame with the menu.
  const menuOn = async (target) => {
    await run(() => {
      window.__menu = null;
      let drawn = 0, from = 0;
      const seen = new MutationObserver((records) => { drawn += records.length; });
      for (const table of document.querySelectorAll('.cm-table-widget table')) seen.observe(table, { childList: true, subtree: true });
      window.addEventListener('mousedown', (e) => { from = e.timeStamp; }, { capture: true, once: true });
      const until = performance.now() + 3000;
      const frame = () => {
        const shown = !!document.querySelector('.menu .menu-item');
        if (!shown && performance.now() < until) return requestAnimationFrame(frame);
        seen.disconnect();
        window.__menu = { ms: Math.round(performance.now() - from), drawn, shown };
      };
      requestAnimationFrame(frame);
    });
    await click(target, 'right');
    await sleep(500);
    return run(() => window.__menu ?? {});
  };
  let menu = await menuOn(await point('td', 'row 3'));
  now = await editor();
  check(menu.shown && !menu.drawn && now.cell === 'row 3', `the menu of a cell in a long table does not wait for the table (${JSON.stringify(menu)}, ${now.cell})`);
  await press('Escape');
  await typeKeys('x');
  await sleep(100);
  menu = await menuOn(await point('td', 'end 5'));
  now = await editor();
  check(menu.shown && !menu.drawn && now.cell === 'end 5' && /^\| r?o?w? ?x[row 3]* \|/m.test(now.doc), `nor that of another cell after typing in one (${JSON.stringify(menu)}, ${now.cell})`);
  // The table is one tall block to CodeMirror: a caret in it must scroll to its cell, not to the table's end.
  await press('Escape');
  const seen = () => run(() => { const c = document.querySelector('.cm-table-cell')?.getBoundingClientRect(); return !!c && c.top >= 0 && c.bottom <= innerHeight; });
  const scrolls = [];
  await click(await point('td', 'row 4'));
  await sleep(250);
  scrolls.push(['click', await seen()]);
  for (const k of ['Tab', 'Enter', 'ArrowUp']) { await press(k); await sleep(250); scrolls.push([k, await seen()]); }
  await typeKeys('q');
  await chord('z');
  await sleep(250);
  scrolls.push(['undo', await seen()]);
  for (let i = 0; i < 40; i++) { await press('Enter'); await sleep(30); }
  await sleep(300);
  scrolls.push(['40 rows down', await seen()]);
  check(scrolls.every(([, ok]) => ok), `the cell being edited stays in view in a table taller than the window (${JSON.stringify(scrolls)})`);
  await open('TH/Long 2.md', LONG, 1500);
  // Chosen at once, it still acts on the cell.
  await click(await point('td', 'end 9'));
  const quick = await point('td', 'row 8');
  for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...quick, button: 'right', clickCount: 1 });
  await run(() => [...document.querySelectorAll('.menu .menu-item')].find((e) => e.textContent.startsWith('Select all'))?.click());
  now = await editor();
  check(now.doc.slice(now.from, now.to) === 'row 8', `and an item chosen at once acts on the cell (${JSON.stringify(now.doc.slice(now.from, now.to).slice(0, 40))})`);

  // The menu of a second table, or of the text, does not wait for the long one being left either: from the press to the
  // first frame with the menu, neither table is drawn again. Leaving re-pads the long one, a step of its own to undo.
  const TWO = `Top\n\n| p | q |\n| --- | --- |\n| small | two |\n\nBetween\n\n${LONG.slice(5)}`;
  for (const [where, target, cell] of [['a second table', () => point('td', 'small'), 'small'], ['the text', () => at('Between', 3), null]]) {
    await open(`TH/Two ${cell}.md`, TWO, 1500);
    await click(await point('td', 'row 3'));
    await press('End');
    await typeKeys(' and a good deal more');
    await sleep(200);
    const typed = await editor();
    menu = await menuOn(await target());
    now = await editor();
    const padded = now.doc !== typed.doc && now.doc.replace(/ +|-+/g, '') === typed.doc.replace(/ +|-+/g, '');
    check(menu.shown && await run(() => document.querySelectorAll('.cm-table-widget').length) === 2 && !menu.drawn && now.cell === cell && padded && await run(() => document.querySelectorAll('.cm-table-cell').length) === (cell ? 1 : 0), `with a long table's cell open, the menu of ${where} does not wait for it (${JSON.stringify(menu)}, ${now.cell}, ${padded})`);
    await press('Escape');
    await chord('z');
    await sleep(200);
    now = await editor();
    check(now.doc === typed.doc && now.from === typed.from && now.cell === typed.cell, `and one undo takes back the re-pad, the caret in its cell (${JSON.stringify([now.doc === typed.doc, now.from, typed.from, now.cell])})`);
  }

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
  await click(await run(() => { const r = __player.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }));
  await sleep(300);
  const sought = await player();
  check(sought.playing && sought.at > 8, `a click on its timeline goes there, and it plays on (${JSON.stringify(sought)})`);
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

  // Fenced out, its embed is one no more, though its text is all there: out of view or not.
  const ONCE = `Top\n\n![[Talk.wav]]\n\n${'A line of notes.\n\n'.repeat(80)}End\n`;
  const fence = () => run(() => { const at = ws.view.state.doc.toString().indexOf('![[Talk'); ws.view.dispatch({ changes: [{ from: at, insert: '```\n' }, { from: at + 13, insert: '\n```' }], userEvent: 'input' }); });
  const played = () => run(() => ({ playing: !__first.paused, count: document.querySelectorAll('audio').length, drawn: document.querySelectorAll('.cm-content audio').length, again: document.querySelector('.cm-content audio')?.paused ?? null }));
  for (const [where, needle] of [['out of view', 'End'], ['in view', 'Top']]) {
    await open(`TH/Fenced ${where}.md`, ONCE, 800);
    await click(await playButton('.cm-content audio'));
    await sleep(300);
    await run(() => { window.__first = document.querySelector('.cm-content audio'); });
    await show(needle);
    const before = await played();
    await fence();
    await sleep(500);
    let after = await played();
    check(before.playing && !after.playing && after.count === 0, `a recording whose embed is fenced ${where} stops (${JSON.stringify([before, after])})`);
    await run(() => ws.view.focus());
    await chord('z');
    await show('Top');
    after = await played();
    check(await doc() === ONCE && !after.playing && after.count === 1 && after.drawn === 1 && after.again === true, `and the fence undone, it has its controls again, not playing (${JSON.stringify(after)})`);
  }
  await open('TH/Left.md', ONCE, 800);
  await click(await playButton('.cm-content audio'));
  await sleep(300);
  await run(() => { window.__first = document.querySelector('.cm-content audio'); });
  const here = await run(() => !__first.paused);
  await show('End');
  await run(() => ws.open('TH/Lecture.md'));
  await sleep(500);
  check(here && await run(() => __first.paused && document.querySelectorAll('audio').length === 0), 'one out of view stops when its note is left');
  // In a callout and in a table it is an embed all the same.
  for (const [name, text] of [['callout', '> [!note] Said\n> ![[Talk.wav]]'], ['table', '| said |\n| --- |\n| ![[Talk.wav]] |']]) {
    await open(`TH/Said in a ${name}.md`, ONCE.replace('![[Talk.wav]]', text), 800);
    await click(await playButton('.cm-content audio'));
    await sleep(300);
    await run(() => { window.__first = document.querySelector('.cm-content audio'); });
    await show('End');
    const off = await played();
    await show('Top');
    const back = await played();
    check(off.playing && !off.drawn && back.playing && back.drawn === 1 && back.count === 1 && await run(() => document.querySelector('.cm-content audio') === __first), `one in a ${name} plays on out of view, and has its controls when back (${JSON.stringify([off, back])})`);
  }
  // With another cell of its table open, its controls take a press all the same.
  await open('TH/Said while editing.md', 'Top\n\n| said |\n| --- |\n| first |\n| ![[Talk.wav]] |\n\nEnd\n', 800);
  await click(await point('td', 'first'));
  await sleep(200);
  await click(await playButton('.cm-content audio'));
  await sleep(300);
  const plays = await run(() => { const a = document.querySelector('.cm-content audio'); return a && !a.paused; });
  check(plays, `a recording plays when pressed while another cell of its table is open (${plays})`);
  // Typing in a cell above it moves it in the note, and draws no other cell again: its controls are still its own.
  for (const [how, edited, keys] of [['longer', 'firstxxxxx', async () => typeKeys('xxxxx')], ['shorter', 'f', async () => { for (let i = 0; i < 4; i++) await press('Backspace'); }]]) {
    await open(`TH/Said above ${how}.md`, 'Top\n\n| said |\n| --- |\n| first |\n| ![[Talk.wav]] |\n| other |\n\nEnd\n', 800);
    await click(await playButton('.cm-content audio'));
    await sleep(300);
    await run(() => { window.__first = document.querySelector('.cm-content audio'); });
    await click(await point('td', 'first'));
    await press('End');
    await sleep(200);
    const drawn = await played();
    // No other cell is drawn again for a key: neither the player's nor one with nothing to do with it.
    await run(() => { window.__other = [...document.querySelectorAll('.cm-table-widget td')].find((td) => td.textContent === 'other'); window.__others = 0; window.__seen = new MutationObserver((records) => { __others += records.length; }); for (const td of document.querySelectorAll('.cm-table-widget td')) if (!td.querySelector('.cm-table-cell')) __seen.observe(td, { childList: true, subtree: true, characterData: true }); });
    await keys();
    await sleep(300);
    const others = await run(() => { __others += __seen.takeRecords().length; __seen.disconnect(); return __others; });
    const text = await doc();
    const typed = await played();
    const own = await run(() => document.querySelector('.cm-content audio') === __first);
    // The cell itself, not one drawn in its place (its row replaced whole would escape the observer).
    const same = await run(() => !!window.__other && __other.isConnected && [...document.querySelectorAll('.cm-table-widget td')].at(-1) === __other && __other.textContent === 'other');
    await click(await playButton('.cm-content audio'));
    await sleep(300);
    const after = await played();
    check(text === `Top\n\n| said |\n| --- |\n| ${edited} |\n| ![[Talk.wav]] |\n| other |\n\nEnd\n` && others === 0 && same && drawn.playing && typed.playing && typed.count === 1 && own && !after.playing && after.count === 1, `a cell above a playing recording made ${how}, its own controls still pause it (${JSON.stringify([text, others, same, drawn, typed, own, after])})`);
  }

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
