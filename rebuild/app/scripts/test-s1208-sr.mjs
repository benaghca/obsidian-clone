// S1208 SR: an eighth real-app day's fixes, with real keys and pointer moves against the in-memory
// mock vault.
//
// 1. End on a line whose embed is drawn after its source (`![[Note]]` with the caret on the line)
//    jumped the caret near the top of the note, and the next keys were typed there. Home and End
//    now stay on the caret's line, and ArrowDown stops on an embed's line instead of skipping it.
//    Only the range the embed throws off changes (review r1): selections, several cursors, folds,
//    wrapped lines and Markdown Home move as before. The arrow lands at the caret's horizontal goal,
//    in pixels, as CodeMirror's own arrows aim (reviews r2 and r3), and blocks.ts keeps its own entry
//    into tables, math and callouts exactly where that entry acts (reviews r2 and r3). At a wrap
//    point the caret keeps the side it was measured on (review r4). A move CodeMirror makes to visible
//    text beside an embed is kept; only a skip past its line or a landing in its drawing is repaired
//    (review r5).
// 2. In Reading view, a link that scrolls under a still pointer (PageDown with the pointer resting
//    over the note) opened its page preview, because the engine sends a move at the same spot after
//    a scroll. Only a real move opens one now.
// 3. An app shortcut (Ctrl+O) pressed with the pointer resting on a link opened that link's preview
//    behind the quick switcher: its Ctrl started the preview, and the shortcut's key, taken and
//    stopped by the window's command handler, never reached the listener that cancels it.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, key, press, chord, check }) => {
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('Other.md', '# Other\n\nOne.\n\nTwo.\n\nThree.\n\nFour.\n');
    const plain = (from, n) => Array.from({ length: n }, (_, i) => `Plain line ${from + i} with nothing to open.`).join('\n\n');
    await api.createNote('Paging.md', `${plain(1, 40)}\n\n[[Other]] is the one link.\n\n${plain(41, 40)}\n`);
    await api.createNote('Embeds.md', 'intro\n');
    await api.createNote('Shortcut.md', 'Rest on [[Other]] here.\n\nThe caret waits on this line.\n');
    await ws.vault.refreshFiles(); await ws.vault.refreshLinks();
  });

  // ---- 1. Home and End on an embed line
  await run(async () => { await ws.open('Embeds.md'); ws.setMode('live'); });
  await sleep(300);
  const state = () => run(() => {
    const d = ws.view.state.doc.toString(), { anchor, head } = ws.view.state.selection.main;
    if (anchor === head) return d.slice(0, head) + '|' + d.slice(head);
    const [a, b] = [Math.min(anchor, head), Math.max(anchor, head)];
    return d.slice(0, a) + '[' + d.slice(a, b) + ']' + d.slice(b);
  });
  // Setup only: the note as if it changed on disk, and the caret where `at` says. The rest is keys.
  const reset = async (text, at) => {
    await run((text, at) => {
      ws.view.dispatch({ changes: { from: 0, to: ws.view.state.doc.length, insert: text }, selection: { anchor: at }, userEvent: 'external' });
      ws.view.focus();
    }, text, at);
    await sleep(400);
  };
  const type = async text => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      await sleep(15);
    }
    await sleep(150);
  };
  const drawn = () => run(() => !!document.querySelector('.cm-content .internal-embed .markdown-embed-content, .cm-content .internal-embed'));

  for (const [where, text] of [['in the middle of the note', 'intro\n![[Other]]\nafter'], ['as the note\'s last line', 'intro\n![[Other]]']]) {
    const end = text.indexOf(']]') + 2, start = text.indexOf('!');
    await reset(text, end);
    const shown = await drawn();
    await press('End');
    await type('X');
    let got = await state();
    check(shown && got === text.slice(0, end) + 'X|' + text.slice(end), `End at the end of an embed line ${where}, with its embed drawn, keeps the caret there, and typing lands at the line's end (${JSON.stringify(got)})`);
    await reset(text, end);
    await press('Home');
    await type('Y');
    got = await state();
    check(got === text.slice(0, start) + 'Y|' + text.slice(start), `Home from the end of that line goes to its start (${JSON.stringify(got)})`);
    await reset(text, start);
    await press('End', 8);
    got = await state();
    check(got === text.slice(0, start) + '[' + text.slice(start, end) + ']' + text.slice(end), `Shift+End from its start selects exactly the line (${JSON.stringify(got)})`);
  }
  // The caret's left edge, and where the main caret now is against a left edge `x`, measured on the
  // drawn text independently of the keymap. The entry row is found from the line itself (its first
  // visual row, or its last for ArrowUp), not from the caret. `nearest`: no caret position on that row,
  // on either side of each offset, is nearer `x` (at a wrap point the two sides are on different rows).
  // `onRow`: the caret, drawn with its own affinity, is on that row. An arrow aims at that horizontal
  // goal, in pixels, as CodeMirror's arrows do (reviews r3 and r4).
  const caretX = () => run(() => { const h = ws.view.state.selection.main; return ws.view.coordsAtPos(h.head, h.assoc || 1).left; });
  const landing = (x, last = false) => run((x, last) => {
    const v = ws.view, { head, assoc } = v.state.selection.main, line = v.state.doc.lineAt(head);
    const row = last ? v.coordsAtPos(line.to, -1) : v.coordsAtPos(line.from, 1);
    const onRowOf = (c) => !!c && Math.abs((c.top + c.bottom) / 2 - (row.top + row.bottom) / 2) < (row.bottom - row.top) / 2;
    let gap = Infinity;
    for (let p = line.from; p <= line.to; p++) for (const side of [1, -1]) {
      const c = v.coordsAtPos(p, side);
      if (onRowOf(c)) gap = Math.min(gap, Math.abs(c.left - x));
    }
    const caret = v.coordsAtPos(head, assoc || 1);
    const rows = Math.round((v.coordsAtPos(line.to, -1).bottom - v.coordsAtPos(line.from, 1).top) / (row.bottom - row.top));
    return { head, assoc, line: [line.from, line.to], rows, onRow: onRowOf(caret), nearest: Math.abs(caret.left - x) - gap < 0.5, off: Math.round(caret.left - x) };
  }, x, last);
  // ArrowDown from the line above stops on the embed's line (its source shows); the next one goes on.
  await reset('intro\n![[Other]]\nafter', 2);
  const introX = await caretX();
  await press('ArrowDown');
  const onEmbedAt = await landing(introX);
  const onEmbed = await state();
  const sourceShown = await run(() => [...document.querySelectorAll('.cm-content .cm-line')].some((l) => l.textContent.includes('![[Other]]')));
  await press('ArrowDown');
  const below = await state();
  check(onEmbedAt.line[0] === 6 && onEmbedAt.nearest && onEmbedAt.onRow && sourceShown && below.startsWith('intro\n![[Other]]\n') && below.includes('|'), `ArrowDown from the line above an embed stops on the embed's line, below the caret, with its source shown, and the next ArrowDown goes on (${JSON.stringify({ onEmbed, onEmbedAt, sourceShown, below })})`);
  // An ordinary line is left to CodeMirror, as before.
  const plainText = 'intro\n![[Other]]\nafter line';
  await reset(plainText, plainText.indexOf('after') + 2);
  await press('End');
  const plainEnd = await state();
  check(plainEnd === plainText + '|', `End on a plain line goes to its end (${JSON.stringify(plainEnd)})`);

  // ---- 1b. Review r1: only the range the embed throws off changes; every other range moves exactly
  // as CodeMirror (or the app's Markdown Home) moves it without the repair. "Alone" below is the same
  // range pressed with no embed range beside it, so this keymap stands aside and the key's own
  // command answers: that answer is what the range must get in the mixed selection too.
  // Each range as [anchor, head, goal column, wrap affinity, bidi level]: matching offsets alone could
  // hide a difference the next key press would show (review r2).
  const ranges = () => run(() => ws.view.state.selection.ranges.map((r) => [r.anchor, r.head, r.goalColumn ?? null, r.assoc, r.bidiLevel ?? null]));
  const select = (list) => run((list) => {
    const ES = ws.view.state.selection.constructor;
    ws.view.dispatch({ selection: ES.create(list.map(([a, h, assoc = 0, goal]) => a === h ? ES.cursor(h, assoc, undefined, goal ?? undefined) : ES.range(a, h, goal ?? undefined, undefined, assoc)), 0), userEvent: 'select' });
    ws.view.focus();
  }, list);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const doc3 = 'intro\n![[Other]]\nafter\nplain one\nplain two';
  const embedFrom = 6, afterFrom = 17, plainFrom = 23;

  // An unmodified arrow collapses a selection to its edge, as CodeMirror does; it does not jump it
  // into the embed.
  await reset(doc3, 0); await select([[0, 2]]);
  await press('ArrowDown');
  let got1 = await ranges();
  check(same(got1.map((r) => r.slice(0, 2)), [[2, 2]]), `ArrowDown with "in" of intro selected collapses to the selection's end, not into the embed (${JSON.stringify(got1)})`);

  // Shift+ArrowDown extends onto the embed's line, to where ArrowDown from the same caret lands (part 1),
  // then on to the next line.
  await reset(doc3, 2);
  await press('ArrowDown', 8);
  const ext1 = await ranges();
  await press('ArrowDown', 8);
  const ext2 = await ranges();
  check(ext1.length === 1 && same(ext1[0].slice(0, 2), [2, onEmbedAt.head]) && ext2[0][0] === 2 && ext2[0][1] >= afterFrom && ext2[0][1] <= afterFrom + 5,
    `Shift+ArrowDown from intro extends onto the embed's line, then to the next line, the anchor staying put (${JSON.stringify({ ext1, ext2 })})`);

  // Mixed: an empty caret above the embed, a selection on an ordinary line, and an empty caret on an
  // ordinary line. Only the first changes; the others match the arrow pressed without it.
  const others = [[plainFrom, plainFrom + 5], [plainFrom + 13, plainFrom + 13]];
  await reset(doc3, 0); await select(others);
  await press('ArrowDown');
  const alone = await ranges();
  await reset(doc3, 0); await select([[2, 2], ...others]);
  await press('ArrowDown');
  const mixed = await ranges();
  check(same(mixed[0].slice(0, 2), [onEmbedAt.head, onEmbedAt.head]) && same(mixed.slice(1), alone),
    `with several cursors, ArrowDown stops only the caret above the embed on its line; a selection on an ordinary line collapses and a plain caret moves as they do alone (${JSON.stringify({ mixed, alone })})`);

  // A folded heading: its visible line runs past the fold's placeholder, and End goes there, as
  // without the repair (no embed on that line).
  const foldDoc = '# Head\nbody one\nbody two\n# Next\ntext';
  await reset(foldDoc, 0);
  const blockTo = await run(async () => {
    const { toggleFoldAt } = await import('/src/editor/fold.ts');
    toggleFoldAt(ws.view, ws.view.state.doc.line(1));
    await new Promise(requestAnimationFrame);
    return ws.view.lineBlockAt(0).to;
  });
  await sleep(200);
  await press('End');
  const folded = await ranges();
  check(blockTo > 6 && folded[0][1] === blockTo, `End on a folded heading goes to the end of its visible line, past the fold (${JSON.stringify({ blockTo, folded })})`);
  await run(async () => { const { unfoldEverything } = await import('/src/editor/fold.ts'); unfoldEverything(ws.view); });

  // A wrapped line beside an embed line: the wrapped caret, already at its first wrap point, goes on
  // as CodeMirror sends it (its retry past a wrap point), while the embed caret stays on its line.
  const long = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');
  // The embed is the last line: there headless Chromium shows End's wrong measurement too.
  const wrapDoc = `${long}\n![[Other]]`;
  const longFrom = 0, embedEnd = wrapDoc.length;
  await reset(wrapDoc, longFrom);
  await press('End');
  const wrapPoint = await run(() => { const r = ws.view.state.selection.main; return [r.anchor, r.head, r.assoc]; });
  await press('End');
  const wrapAlone = await ranges();
  await reset(wrapDoc, 0); await select([wrapPoint, [embedEnd, embedEnd]]);
  await press('End');
  const wrapMixed = await ranges();
  check(wrapPoint[1] > longFrom && wrapPoint[1] < long.length && same(wrapMixed[1].slice(0, 2), [embedEnd, embedEnd]) && same(wrapMixed.slice(0, 1), wrapAlone),
    `End with a caret at an embed line's end and one at a wrapped line's first wrap point: the first stays, the second goes where End sends it alone (${JSON.stringify({ wrapPoint, wrapAlone, wrapMixed })})`);

  // The app's Markdown Home on a list item holding an embed: after the marker, as before.
  const listDoc = 'intro\n- ![[Other]]\nafter';
  await reset(listDoc, listDoc.indexOf(']]') + 2);
  await press('Home');
  const listHome = await state();
  check(listHome === 'intro\n- |![[Other]]\nafter', `Home on a list item holding an embed goes to just after its marker, as Markdown Home does (${JSON.stringify(listHome)})`);

  // ---- 1c. Review r2: the landing column is the caret's column within its visual row, and a block
  // that blocks.ts steps into keeps its own entry.
  const para = Array.from({ length: 40 }, (_, i) => `word${i}`).join(' ');
  const paraDoc = `${para}\n![[Other]]\nafter`;
  const paraEmbed = para.length + 1;
  await reset(paraDoc, 0);
  // Two characters into the paragraph's last visual row.
  const lastRow = await run(() => {
    const ES = ws.view.state.selection.constructor, line = ws.view.state.doc.line(1);
    return ws.view.moveToLineBoundary(ES.cursor(line.to, -1), false).head;
  });
  await select([[lastRow + 2, lastRow + 2]]);
  const rowX = await caretX();
  await press('ArrowDown');
  const fromRow = await ranges();
  const rowAt = await landing(rowX);
  const rowShown = await run(() => [...document.querySelectorAll('.cm-content .cm-line')].some((l) => l.textContent.includes('![[Other]]')));
  await reset(paraDoc, 0); await select([[lastRow + 2, lastRow + 2]]);
  await press('ArrowDown', 8);
  const rowExtend = await ranges();
  check(lastRow > 0 && fromRow.length === 1 && rowAt.line[0] === paraEmbed && rowAt.nearest && rowAt.onRow && rowAt.head < paraEmbed + 6 && rowShown && same(rowExtend[0].slice(0, 2), [lastRow + 2, rowAt.head]),
    `ArrowDown from two characters into a wrapped paragraph's last row lands below the caret on the embed's source (counting from that row, not the line's start), and Shift+ArrowDown extends to the same place (${JSON.stringify({ lastRow, fromRow, rowAt, rowShown, rowExtend })})`);

  // The main caret above a drawn table, another caret above a standalone embed: the table is entered
  // exactly as when its caret is alone (blocks.ts's own entry), not skipped by a raw vertical move.
  const tableDoc = 'above table\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\nabove embed\n![[Other]]\nafter';
  const tableCaret = 5, embedCaret = tableDoc.indexOf('above embed') + 3;
  await reset(tableDoc, 0); await select([[tableCaret, tableCaret]]);
  await press('ArrowDown');
  const tableAlone = await ranges();
  await reset(tableDoc, 0); await select([[tableCaret, tableCaret], [embedCaret, embedCaret]]);
  await press('ArrowDown');
  const tableMixed = await ranges();
  check(tableAlone.length === 1 && tableAlone[0][1] === 'above table\n'.length + tableCaret && same(tableMixed, tableAlone),
    `with the main caret above a drawn table and another above an embed, ArrowDown enters the table as it does with that caret alone (${JSON.stringify({ tableAlone, tableMixed })})`);

  // ---- 1d. Review r3: the arrow keeps CodeMirror's horizontal goal past a short line, and in pixels
  // (the body font is proportional); and blocks.ts stands in only where its entry acts.
  const shortDoc = 'a long plain line of text\nx\n![[Other]]\nmore plain text after';
  const shortEmbed = shortDoc.indexOf('!');
  await reset(shortDoc, 9);
  const longX = await caretX();
  await press('ArrowDown');
  const onShort = (await ranges())[0][1];
  await press('ArrowDown');
  const pastShort = await landing(longX);
  await type('Z');
  const typedPast = await state();
  await reset(shortDoc, 9);
  await press('ArrowDown', 8); await press('ArrowDown', 8);
  const shortExtend = await ranges();
  check(onShort === shortDoc.indexOf('\nx') + 2 && pastShort.line[0] === shortEmbed && pastShort.nearest && pastShort.onRow && pastShort.head > shortEmbed + 1
    && typedPast === shortDoc.slice(0, pastShort.head) + 'Z|' + shortDoc.slice(pastShort.head) && same(shortExtend.map((r) => r.slice(0, 2)), [[9, pastShort.head]]),
    `ArrowDown twice from nine characters into a long line, past a one-character line, lands on the embed's source below the first caret, not one character in; typing lands there, and Shift+ArrowDown twice extends to it (${JSON.stringify({ onShort, pastShort, typedPast, shortExtend })})`);

  const wideDoc = 'WWWWWWWWWW\n![[Other]]\nafter';
  await reset(wideDoc, 4);
  const wideX = await caretX();
  await press('ArrowDown');
  const wideAt = await landing(wideX);
  check(wideAt.line[0] === 11 && wideAt.nearest && wideAt.onRow && wideAt.head > 11 + 4,
    `ArrowDown from four wide letters in lands below them on the embed's narrower source, past its fourth character (${JSON.stringify(wideAt)})`);

  // An embed whose source wraps (a long alias), with the goal at the editor's right edge: the nearest
  // caret is the end of the source's first row, the wrap offset on its earlier side. Typing and
  // Shift+ArrowDown use that offset, and the caret is drawn at the end of the first row (review r4).
  const alias = Array.from({ length: 30 }, (_, i) => `alias${i}`).join(' ');
  const wrapEmbedDoc = `short\n![[Other|${alias}]]\nafter`;
  const wrapEmbedFrom = 6;
  const rightGoal = await run(() => ws.view.contentDOM.getBoundingClientRect().width - 1);
  await reset(wrapEmbedDoc, 0); await select([[3, 3, 0, rightGoal]]);
  const rightX = await run((goal) => ws.view.contentDOM.getBoundingClientRect().left + goal, rightGoal);
  await press('ArrowDown');
  const edgeAt = await landing(rightX);
  const edgeEnd = await run(() => { const { head } = ws.view.state.selection.main; return ws.view.coordsAtPos(head, 1).top > ws.view.coordsAtPos(head, -1).top; });
  await type('Z');
  const edgeTyped = await run(() => ws.view.state.doc.toString());
  await reset(wrapEmbedDoc, 0); await select([[3, 3, 0, rightGoal]]);
  await press('ArrowDown', 8);
  const edgeExtend = await ranges();
  check(edgeAt.line[0] === wrapEmbedFrom && edgeAt.rows > 1 && edgeAt.onRow && edgeAt.nearest && edgeEnd && edgeAt.assoc === -1
    && edgeTyped === wrapEmbedDoc.slice(0, edgeAt.head) + 'Z' + wrapEmbedDoc.slice(edgeAt.head) && same(edgeExtend.map((r) => r.slice(0, 2)), [[3, edgeAt.head]]),
    `ArrowDown with the goal at the right edge onto an embed whose source wraps lands at the end of its first row (the wrap offset, drawn there), and typing and Shift+ArrowDown use that offset (${JSON.stringify({ edgeAt, edgeEnd, edgeTyped: edgeTyped.slice(edgeAt.head - 8, edgeAt.head + 9), edgeExtend })})`);

  // Guards (review r5): a move CodeMirror makes to visible text is kept, even beside an embed nobody
  // is on. From the first visual row of a wrapped paragraph above an embed, ArrowDown and
  // Shift+ArrowDown go to its second row; from the last row of one below an embed, ArrowUp goes to the
  // row above; and from a line above "text before ![[Other]]", ArrowDown lands in that text. Each is
  // compared with CodeMirror's own move for the caret, measured in the page before the key.
  const native = (head, forward) => run((head, forward) => {
    const ES = ws.view.state.selection.constructor;
    return ws.view.moveVertically(ES.cursor(head), forward).head;
  }, head, forward);
  await reset(paraDoc, 2);
  const rowDownNative = await native(2, true);
  await press('ArrowDown');
  const rowDown = (await ranges())[0];
  await reset(paraDoc, 2);
  await press('ArrowDown', 8);
  const rowDownExtend = (await ranges())[0];
  const upDoc = `![[Other]]\n${para}\nafter`;
  const upPara = upDoc.indexOf('word0');
  await reset(upDoc, upPara);
  const upLastRow = await run((from) => {
    const ES = ws.view.state.selection.constructor, line = ws.view.state.doc.lineAt(from);
    return ws.view.moveToLineBoundary(ES.cursor(line.to, -1), false).head;
  }, upPara);
  await select([[upLastRow + 2, upLastRow + 2]]);
  const rowUpNative = await native(upLastRow + 2, false);
  await press('ArrowUp');
  const rowUp = (await ranges())[0];
  const besideDoc = 'intro line here\ntext before ![[Other]]\nafter';
  await reset(besideDoc, 3);
  const besideNative = await native(3, true);
  await press('ArrowDown');
  const beside = (await ranges())[0];
  check(rowDownNative > 2 && rowDownNative < para.length && rowDown[1] === rowDownNative && same(rowDownExtend.slice(0, 2), [2, rowDownNative])
    && rowUpNative > upPara && rowUpNative < upLastRow && rowUp[1] === rowUpNative
    && besideNative > 16 && besideNative < besideDoc.indexOf('!') && beside[1] === besideNative,
    `beside an embed no caret is on, ArrowDown from a wrapped paragraph's first row goes to its second row (Shift too), ArrowUp from its last row goes to the row above, and ArrowDown onto "text before" text lands in that text, as CodeMirror moves them (${JSON.stringify({ rowDownNative, rowDown, rowDownExtend, upLastRow, rowUpNative, rowUp, besideNative, beside })})`);

  // Where blocks.ts's entry does not act (it takes only a plain arrow from an empty main caret), the
  // caret above the embed is still repaired, and the range above the table moves as CodeMirror moves it.
  const embedLine = [tableDoc.indexOf('![['), tableDoc.indexOf(']]\nafter') + 2];
  const onEmbedLine = (r) => r[1] >= embedLine[0] && r[1] <= embedLine[1];
  const nativeDown = (head) => run((head) => ws.view.moveVertically(ws.view.state.selection.constructor.cursor(head), true).head, head);
  await reset(tableDoc, 0); await select([[tableCaret, tableCaret]]);
  await press('ArrowDown', 8);
  const tableShiftAlone = await ranges();
  await reset(tableDoc, 0); await select([[tableCaret, tableCaret], [embedCaret, embedCaret]]);
  await press('ArrowDown', 8);
  const tableShiftMixed = await ranges();
  await reset(tableDoc, 0); await select([[embedCaret, embedCaret], [tableCaret, tableCaret]]);
  const tableNative = await nativeDown(tableCaret);
  await press('ArrowDown');
  const embedMain = await ranges();
  await reset(tableDoc, 0); await select([[3, tableCaret], [embedCaret, embedCaret]]);
  await press('ArrowDown');
  const tableSelMain = await ranges();
  check(tableShiftMixed.length === 2 && same(tableShiftMixed[0], tableShiftAlone[0]) && tableShiftMixed[1][0] === embedCaret && onEmbedLine(tableShiftMixed[1])
    && embedMain.length === 2 && embedMain[0][1] === tableNative && onEmbedLine(embedMain[1])
    && tableSelMain.length === 2 && same(tableSelMain[0].slice(0, 2), [tableCaret, tableCaret]) && onEmbedLine(tableSelMain[1]),
    `with a range above a drawn table that blocks.ts does not enter (Shift+ArrowDown; a secondary caret; a selection), the caret above the embed still stops on its line, and the table's range moves as CodeMirror moves it (${JSON.stringify({ tableShiftAlone, tableShiftMixed, tableNative, embedMain, tableSelMain })})`);

  // ---- 2. Reading view: a link scrolled under a still pointer opens no preview
  await run(async () => { await ws.open('Paging.md'); ws.setMode('reading'); });
  await sleep(500);
  const popovers = () => run(() => document.querySelectorAll('.hover-popover').length);
  const link = () => run(() => {
    const r = document.querySelector('.cm-content [data-href="Other"]')?.getBoundingClientRect();
    return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
  });
  const at = { x: Math.round((await run(() => document.querySelector('.cm-content').getBoundingClientRect().left)) + 12), y: 420 };
  // The pointer rests on plain text: nothing to preview.
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
  await sleep(600);
  const before = await popovers();
  // The note scrolls (as PageDown scrolls it) until the link is under the pointer, which stays still.
  await run(async y => {
    // The element that scrolls the note on screen, found as readingPage.ts finds it.
    let scroller = [...document.querySelectorAll('.cm-content')].find((el) => el.getClientRects().length && el.textContent.includes('Plain line 1 with'));
    while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 1 && /^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
    // Down the note until the link is drawn, then exactly under the pointer.
    for (let i = 0; i < 60; i++) {
      const r = document.querySelector('.cm-content [data-href="Other"]')?.getBoundingClientRect();
      if (r && Math.abs(r.top + r.height / 2 - y) < 2) break;
      scroller.scrollTop += r ? r.top + r.height / 2 - y : 400;
      await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);
    }
  }, at.y);
  await sleep(150);
  const under = await run(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('[data-href="Other"]'), at);
  // The move the engine sends after a scroll, at the same spot (WebKitGTK sends one; the real app
  // opened the preview from it).
  await run(({ x, y }) => {
    const target = document.elementFromPoint(x, y);
    target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, composed: true, clientX: x, clientY: y, pointerType: 'mouse', isPrimary: true }));
  }, at);
  await sleep(700);
  const afterScroll = await popovers();
  check(before === 0 && under && afterScroll === 0, `a link scrolled under a still pointer in Reading view opens no page preview (${JSON.stringify({ before, under, afterScroll, link: await link() })})`);
  // A real move onto the link still opens it.
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + 3, y: at.y });
  await sleep(700);
  const moved = await popovers();
  check(moved === 1, `moving the pointer on that link opens its preview (${moved})`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 990 });
  await press('Escape');
  await sleep(300);

  // ---- 3. A shortcut pressed with the pointer resting on a link
  await run(async () => { await ws.open('Shortcut.md'); ws.setMode('live'); ws.view.dispatch({ selection: { anchor: ws.view.state.doc.length - 2 } }); ws.view.focus(); });
  await sleep(400);
  const onLink = await run(() => {
    const r = document.querySelector('.cm-content .cm-wikilink, .cm-content [data-href="Other"]')?.getBoundingClientRect();
    return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: onLink.x - 2, y: onLink.y });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: onLink.x, y: onLink.y });
  await sleep(600);
  const resting = await popovers();
  await chord('o');
  await sleep(800);
  const withSwitcher = await run(() => ({ switcher: !!document.querySelector('.prompt'), popovers: document.querySelectorAll('.hover-popover').length }));
  check(resting === 0 && withSwitcher.switcher && withSwitcher.popovers === 0, `Ctrl+O with the pointer resting on a link opens the quick switcher and no page preview (${JSON.stringify({ resting, ...withSwitcher })})`);
  await press('Escape');
  await sleep(300);
  // Ctrl alone on a still pointer still previews the link, as before.
  await key('Control', 2);
  await sleep(700);
  const ctrlAlone = await popovers();
  await key('Control', 0, 'keyUp');
  check(ctrlAlone === 1, `Ctrl alone with the pointer resting on the link still opens its preview (${ctrlAlone})`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 990 });
  await press('Escape');
});
