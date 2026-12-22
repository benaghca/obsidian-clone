// S1208 ST: a tenth real-app day's fixes, with real keys against the in-memory mock vault.
//
// 1. ArrowUp or ArrowDown onto a list item's line, from the start of the line beside it, put the
//    caret before or inside the item's marker (`-|`, `|1.`, `|- [ ]`), so the next keys broke the
//    item. Obsidian lands after the marker; Grove now does too, also from a wrapped item's next row.
//    Other moves are CodeMirror's own.
// 2. Undo close tab (Ctrl+Shift+T) after closing a split's last tab reopened it as a tab of the
//    remaining pane. It now comes back in a pane of its own on the same side, as in Obsidian, and the
//    pane's other closed tabs come back into that pane (SS item 9).
// 3. Closing a split's last tab with a board or base in the pane beside it left the keyboard on the
//    page, so the board's keys (undo, Delete, arrows) did nothing. The board or base takes it back,
//    as in Obsidian (SS item 8).
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, chord, key }) => {
  // Every check runs and is reported, so a run on the old code shows each part that fails.
  const failed = [];
  const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); if (!ok) failed.push(label); };
  const type = async (text) => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      await sleep(15);
    }
    await sleep(150);
  };
  const text = () => run(() => ws.view.state.doc.toString());

  // ---- 1. Arrows onto a list item's marker
  const LIST = 'intro line\n- short item\n\nplain line\n\n1. numbered item\n\nsecond plain\n\n- [ ] a task item\n\nthird plain\n\n  - nested item\n\nlast plain\n';
  await run(async (LIST) => {
    const { api } = await import('/src/api.ts');
    await api.createNote('List arrows.md', LIST);
    await api.createNote('Wrapped.md', `- ${'A long list item that keeps going so that it wraps onto a second row in the pane. '.repeat(3)}\n\nafter\n`);
    await api.createNote('First item.md', '- first item\n\nnext\n');
    await ws.vault.refreshFiles();
    await ws.open('List arrows.md');
    ws.setMode('live');
  }, LIST);
  await sleep(400);
  // Setup only: the note as it is on disk, and the caret where `at` says. The rest is keys.
  const reset = async (doc, at) => {
    await run((doc, at) => {
      ws.view.dispatch({ changes: { from: 0, to: ws.view.state.doc.length, insert: doc }, selection: { anchor: at }, userEvent: 'external' });
      ws.view.focus();
    }, doc, at);
    await sleep(300);
  };
  const lineStart = (doc, line) => doc.indexOf(`\n${line}\n`) + 1;
  for (const [from, keys, want, what] of [
    ['plain line', ['ArrowUp', 'ArrowUp'], '- Vshort item', 'ArrowUp onto a bullet item'],
    ['second plain', ['ArrowUp', 'ArrowUp'], '1. Vnumbered item', 'ArrowUp onto a numbered item'],
    ['third plain', ['ArrowUp', 'ArrowUp'], '- [ ] Va task item', 'ArrowUp onto a task item'],
    ['last plain', ['ArrowUp', 'ArrowUp'], '  - Vnested item', 'ArrowUp onto a nested item'],
    ['intro line', ['ArrowDown'], '- Vshort item', 'ArrowDown onto a bullet item'],
    ['third plain', ['ArrowDown', 'ArrowDown'], '  - Vnested item', 'ArrowDown onto a nested item'],
  ]) {
    await reset(LIST, lineStart(`\n${LIST}`, from) - 1);
    for (const k of keys) await press(k);
    await type('V');
    const got = await text();
    const line = got.split('\n').find((l) => l.includes('V')) ?? '(none)';
    check(line === want, `${what} from the start of "${from}" lands after its marker, and typing goes into the item (${JSON.stringify(line)})`);
  }
  // A goal column inside the text: CodeMirror's own move, unchanged.
  await reset(LIST, LIST.indexOf('intro line') + 'intro line'.length);
  const native = await run(() => ws.view.moveVertically(ws.view.state.selection.main, true).head);
  await press('ArrowDown');
  const landed = await run(() => ws.view.state.selection.main.head);
  check(landed === native && landed > LIST.indexOf('- short') + 2, `ArrowDown from the end of a line lands where CodeMirror aims, in the item's text (${landed} = ${native})`);
  // Shift+Arrow is not changed: the head may rest at the line's start.
  await reset(LIST, lineStart(`\n${LIST}`, 'plain line') - 1);
  const aim = await run(() => { const v = ws.view; return v.moveVertically(v.moveVertically(v.state.selection.main, false), false).head; });
  await press('ArrowUp', 8); await press('ArrowUp', 8);
  const head = await run(() => ws.view.state.selection.main.head);
  check(head === aim, `Shift+ArrowUp ×2 extends where CodeMirror aims, unchanged (${head} = ${aim})`);

  // A wrapped item: ArrowUp from the start of its second row.
  await run(async () => { await ws.open('Wrapped.md'); ws.setMode('live'); });
  await sleep(400);
  const row2 = await run(() => {
    const v = ws.view, line = v.state.doc.line(1);
    for (let pos = line.from + 3; pos < line.to; pos++) {
      const a = v.coordsAtPos(pos, -1), b = v.coordsAtPos(pos, 1);
      if (a && b && b.top > a.top + 2) return pos;
    }
    return -1;
  });
  await run((at) => { ws.view.dispatch({ selection: { anchor: at, assoc: 1 } }); ws.view.focus(); }, row2);
  await sleep(200);
  await press('ArrowUp');
  await type('V');
  let got = await text();
  check(row2 > 0 && got.startsWith('- VA long'), `ArrowUp from the start of a wrapped item's second row lands after its bullet (${JSON.stringify(got.slice(0, 12))})`);
  // The note's first line: CodeMirror's ArrowUp goes to its start, as before.
  await run(async () => { await ws.open('First item.md'); ws.setMode('live'); });
  await sleep(400);
  await run(() => { ws.view.dispatch({ selection: { anchor: 12 } }); ws.view.focus(); });
  await press('ArrowUp');
  const top = await run(() => ws.view.state.selection.main.head);
  check(top === 0, `ArrowUp on the note's first line still goes to its start (${top})`);

  // Several carets (review r1): one above a drawn note embed, one at the start of the line above a
  // bullet. ArrowDown stops the first on the embed's line and lands the second after the bullet.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('Embedded.md', '# Embedded\n\nOne.\n');
    await api.createNote('Mixed.md', 'top\n');
    await ws.vault.refreshFiles(); await ws.vault.refreshLinks();
    await ws.open('Mixed.md'); ws.setMode('live');
  });
  await sleep(400);
  const MIXED = 'top line\n![[Embedded]]\nmid line\n- item one\n';
  await reset(MIXED, MIXED.length);
  await sleep(500);
  const embedDrawn = await run(() => !!document.querySelector('.cm-content .internal-embed'));
  await run((at) => {
    const ES = ws.view.state.selection.constructor;
    ws.view.dispatch({ selection: ES.create([ES.cursor(0), ES.cursor(at)], 0), userEvent: 'select' });
    ws.view.focus();
  }, MIXED.indexOf('mid line'));
  await sleep(200);
  await press('ArrowDown');
  await type('V');
  got = await text();
  const lines = got.split('\n');
  check(embedDrawn && lines[1].includes('V') && lines[1].replace('V', '') === '![[Embedded]]' && lines[3] === '- Vitem one',
    `with a caret above a drawn embed and another above a bullet, ArrowDown stops the first on the embed's line and lands the second after the bullet (${JSON.stringify(lines.slice(0, 4))})`);

  // ---- 2. Undo close tab brings a closed split back
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('Left.md', 'Left note.\n');
    await api.createNote('Right.md', 'Right note.\n');
    await api.createNote('Right two.md', 'Right two.\n');
    await ws.vault.refreshFiles();
    // A fresh window: one pane with the left note.
    while (ws.layout.groups().length > 1) ws.closeTabs(ws.layout.groups()[1].tabs);
    await ws.open('Left.md');
    ws.closeOthers(ws.active);
  });
  await sleep(300);
  const panes = () => run(() => {
    const rects = ws.layout.rects();
    return ws.layout.groups().map((g) => ({ tabs: g.tabs.map((t) => t.path), active: g.active.path, x: Math.round(rects.get(g)?.x * 100), y: Math.round(rects.get(g)?.y * 100), current: g === ws.activeGroup }));
  });
  for (const [edge, side] of [['right', 'x'], ['bottom', 'y']]) {
    await run(async (edge) => { ws.split(ws.active, edge); await ws.open('Right.md'); }, edge);
    await sleep(400);
    const before = await panes();
    await chord('w');
    await sleep(400);
    const closed = await panes();
    await key('Control', 2); await key('Shift', 10); await press('T', 10); await key('Shift', 2, 'keyUp'); await key('Control', 0, 'keyUp');
    await sleep(600);
    const after = await panes();
    const back = after.find((p) => p.active === 'Right.md');
    check(closed.length === 1 && after.length === 2 && back && back.tabs.length === 1 && back.current && back[side] > after.find((p) => p !== back)[side] && after.find((p) => p !== back).tabs.join() === 'Left.md',
      `Ctrl+Shift+T after closing a split's last tab (split ${edge}) reopens it in its own pane on that side (${JSON.stringify({ before, closed, after })})`);
    await sleep(200);
    await type('Z');
    const typed = await run(() => ws.editors.doc('Right.md')?.toString());
    check(typed?.startsWith('Z') || typed?.includes('Z'), `typing goes into the reopened note (${JSON.stringify(typed)})`);
    await run(() => { ws.view.dispatch({ changes: { from: 0, to: ws.view.state.doc.length, insert: 'Right note.\n' } }); });
    await chord('w');
    await sleep(400);
  }
  // A pane with two tabs closed at once: both come back, into one new pane.
  await run(async () => { ws.split(ws.active, 'right'); await ws.open('Right.md'); await ws.open('Right two.md', { where: 'tab' }); });
  await sleep(400);
  const two = await panes();
  await run(() => ws.closeAll(ws.activeGroup));
  await sleep(400);
  for (let i = 0; i < 2; i++) {
    await key('Control', 2); await key('Shift', 10); await press('T', 10); await key('Shift', 2, 'keyUp'); await key('Control', 0, 'keyUp');
    await sleep(600);
  }
  const both = await panes();
  check(two.find((p) => p.current)?.tabs.length === 2 && both.length === 2 && both.filter((p) => p.tabs.includes('Right.md') || p.tabs.includes('Right two.md')).length === 1 && both.find((p) => p.tabs.includes('Right.md'))?.tabs.length === 2,
    `Ctrl+Shift+T twice after closing a two-tab split brings both back into one pane (${JSON.stringify({ two, both })})`);
  // Its pane still open: the closed tab comes back into it, at its place, as before.
  await run(async () => { await ws.open('Left.md', { where: 'tab' }); });
  await sleep(300);
  const kept = await panes();
  await chord('w');
  await sleep(300);
  await key('Control', 2); await key('Shift', 10); await press('T', 10); await key('Shift', 2, 'keyUp'); await key('Control', 0, 'keyUp');
  await sleep(600);
  const same = await panes();
  check(JSON.stringify(same.map((p) => p.tabs)) === JSON.stringify(kept.map((p) => p.tabs)), `a closed tab whose pane is still open comes back into that pane, at its place (${JSON.stringify({ kept, same })})`);

  // Review r1: three columns A, B, C. Close C, then B, then Ctrl+Shift+T twice: three columns again,
  // in their order (C's neighbour B was itself closed and reopened in between).
  const boxes = () => run(() => {
    const rects = ws.layout.rects();
    return Object.fromEntries(ws.layout.groups().map((g) => {
      const r = rects.get(g);
      return [g.tabs.map((t) => t.path).join('+'), [r.x, r.y, r.w, r.h].map((n) => Math.round(n * 100))];
    }));
  });
  const undoClose = async () => { await key('Control', 2); await key('Shift', 10); await press('T', 10); await key('Shift', 2, 'keyUp'); await key('Control', 0, 'keyUp'); await sleep(600); };
  await run(async () => {
    const { api } = await import('/src/api.ts');
    for (const n of ['A', 'B', 'C']) await api.createNote(`Col ${n}.md`, `Column ${n}.\n`);
    await ws.vault.refreshFiles();
    while (ws.layout.groups().length > 1) ws.closeTabs(ws.layout.groups()[1].tabs);
    await ws.open('Col A.md');
    ws.closeOthers(ws.active);
    ws.split(ws.active, 'right'); await ws.open('Col B.md');
    ws.split(ws.active, 'right'); await ws.open('Col C.md');
  });
  await sleep(500);
  const three = await boxes();
  await chord('w'); await sleep(400);
  await chord('w'); await sleep(400);
  const one = await boxes();
  await undoClose();
  await undoClose();
  const again = await boxes();
  // Review r2: side by side, not stacked: x strictly increasing, full height, and the rectangles
  // they had before the closes.
  const cols = Object.entries(again).sort((a, b) => a[1][0] - b[1][0]);
  const order = cols.map(([k]) => k).join();
  const side = cols.every(([, r], i) => r[1] === 0 && r[3] === 100 && (i === 0 || r[0] > cols[i - 1][1][0]));
  const sameRects = Object.keys(three).every((k) => JSON.stringify(three[k]) === JSON.stringify(again[k])) && Object.keys(again).length === 3;
  check(Object.keys(three).length === 3 && Object.keys(one).join() === 'Col A.md' && order === 'Col A.md,Col B.md,Col C.md' && side && sameRects,
    `close C, close B, then Ctrl+Shift+T twice gives back three columns A, B, C in order (${JSON.stringify({ three, one, again })})`);

  // Review r1: A, then B to its right, then C below B. Close A and undo: A takes the whole left
  // column again, with B over C on the right; and so after the layout is saved and restored.
  await run(async () => {
    while (ws.layout.groups().length > 1) ws.closeTabs(ws.layout.groups()[1].tabs);
    await ws.open('Col A.md');
    ws.closeOthers(ws.active);
    ws.split(ws.active, 'right'); await ws.open('Col B.md');
    ws.split(ws.active, 'bottom'); await ws.open('Col C.md');
  });
  await sleep(500);
  const nested = await boxes();
  await run(() => ws.closeTab(ws.layout.groups().find((g) => g.active.path === 'Col A.md').active));
  await sleep(400);
  await undoClose();
  const back = await boxes();
  await run(async () => { await ws.restoreLayout(JSON.parse(JSON.stringify(ws.saveLayout()))); });
  await sleep(600);
  const restored = await boxes();
  const want = { 'Col A.md': [0, 0, 50, 100], 'Col B.md': [50, 0, 50, 50], 'Col C.md': [50, 50, 50, 50] };
  check(JSON.stringify(nested) === JSON.stringify(want) && JSON.stringify(back) === JSON.stringify(want) && JSON.stringify(restored) === JSON.stringify(want),
    `closing A beside a split of B over C and undoing puts A back as the whole left column, also after a layout save and restore (${JSON.stringify({ nested, back, restored })})`);

  // Review r2: D, A to its right, B below A, C to B's right. Closing A merges B | C into the row with
  // D, which leaves the saved B | C split detached. Undo must bring A back into the visible layout
  // (beside B, the nearest live pane), active, typed into, and kept by a layout save and restore.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('Col D.md', 'Column D.\n');
    await ws.vault.refreshFiles();
    while (ws.layout.groups().length > 1) ws.closeTabs(ws.layout.groups()[1].tabs);
    await ws.open('Col D.md');
    ws.closeOthers(ws.active);
    ws.split(ws.active, 'right'); await ws.open('Col A.md');
    ws.split(ws.active, 'bottom'); await ws.open('Col B.md');
    ws.split(ws.active, 'right'); await ws.open('Col C.md');
  });
  await sleep(500);
  const four = await boxes();
  await run(() => ws.closeTab(ws.layout.groups().find((g) => g.active.path === 'Col A.md').active));
  await sleep(400);
  const merged = await boxes();
  await undoClose();
  const reopened = await boxes();
  const state = await run(() => {
    const tabs = ws.layout.groups().flatMap((g) => g.tabs.map((t) => t.path));
    return { tabs, activeInTree: ws.layout.groups().includes(ws.layout.activeGroup), active: ws.active.path, shown: document.querySelectorAll('.workspace-leaf').length };
  });
  await type('Q');
  await sleep(300);
  const typedA = await run(() => ws.editors.doc('Col A.md')?.toString());
  await run(async () => { await ws.restoreLayout(JSON.parse(JSON.stringify(ws.saveLayout()))); });
  await sleep(600);
  const keptFour = await boxes();
  const wantBack = { 'Col D.md': [0, 0, 50, 100], 'Col A.md': [50, 0, 25, 50], 'Col B.md': [50, 50, 25, 50], 'Col C.md': [75, 0, 25, 100] };
  const sorted = (o) => JSON.stringify(Object.entries(o).sort());
  check(Object.keys(four).length === 4 && Object.keys(merged).length === 3 && state.tabs.filter((p) => p === 'Col A.md').length === 1 && state.tabs.length === 4
    && state.activeInTree && state.active === 'Col A.md' && sorted(reopened) === sorted(wantBack),
    `after D | (A over B | C), closing A and Ctrl+Shift+T brings A back once, in the layout and active, above B (${JSON.stringify({ four, merged, reopened, state })})`);
  check(/Q/.test(typedA ?? '') && !/Q/.test(JSON.stringify(await run(() => ['Col B.md', 'Col C.md', 'Col D.md'].map((p) => ws.editors.doc(p)?.toString())))),
    `typing after that undo goes into A (${JSON.stringify(typedA)})`);
  check(sorted(keptFour) === sorted(wantBack), `a layout save and restore keeps all four panes (${JSON.stringify(keptFour)})`);

  // Review r3: columns A | B | D, B split down to C. Close D, close A (real clicks into each pane, real
  // Ctrl+W), then Ctrl+Shift+T twice: A | (B over C) | D again, D full height, before and after a
  // layout save and restore. Undoing A wraps the root, and D's saved neighbour (the B-over-C column)
  // must follow into the wrapper's inner split.
  const clickPane = async (path) => {
    const at = await run((path) => {
      const g = ws.layout.groups().find((g) => g.active.path === path);
      const r = ws.editors.viewOf(g).dom.getBoundingClientRect();
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    }, path);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at.x, y: at.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at.x, y: at.y, button: 'left', clickCount: 1 });
    await sleep(300);
  };
  await run(async () => {
    while (ws.layout.groups().length > 1) ws.closeTabs(ws.layout.groups()[1].tabs);
    await ws.open('Col A.md');
    ws.closeOthers(ws.active);
    ws.split(ws.active, 'right'); await ws.open('Col B.md');
    ws.split(ws.active, 'right'); await ws.open('Col D.md');
    const b = ws.layout.groups().find((g) => g.active.path === 'Col B.md');
    ws.split(b.active, 'bottom'); await ws.open('Col C.md');
  });
  await sleep(500);
  const middle = await boxes();
  await clickPane('Col D.md'); await chord('w'); await sleep(400);
  await clickPane('Col A.md'); await chord('w'); await sleep(400);
  const column = await boxes();
  await undoClose();
  await undoClose();
  const outer = await boxes();
  await run(async () => { await ws.restoreLayout(JSON.parse(JSON.stringify(ws.saveLayout()))); });
  await sleep(600);
  const outerKept = await boxes();
  const wantMiddle = { 'Col A.md': [0, 0, 33, 100], 'Col B.md': [33, 0, 33, 50], 'Col C.md': [33, 50, 33, 50], 'Col D.md': [67, 0, 33, 100] };
  check(sorted(middle) === sorted(wantMiddle) && Object.keys(column).sort().join() === 'Col B.md,Col C.md' && sorted(outer) === sorted(wantMiddle),
    `A | (B over C) | D: close D, close A, Ctrl+Shift+T twice gives back A | (B over C) | D with D full height (${JSON.stringify({ middle, column, outer })})`);
  check(sorted(outerKept) === sorted(wantMiddle), `and a layout save and restore keeps it (${JSON.stringify(outerKept)})`);

  // ---- 3. A board or base keeps the keyboard when the split beside it closes
  const board = { nodes: [{ id: 'card', type: 'text', text: 'Card', x: 0, y: 0, width: 200, height: 80 }], edges: [] };
  await run(async (board) => {
    const { api } = await import('/src/api.ts');
    await api.createNote('ST board.canvas', board);
    await api.createNote('ST.base', 'views:\n  - type: table\n    name: All\n');
    await ws.vault.refreshFiles();
    while (ws.layout.groups().length > 1) ws.closeTabs(ws.layout.groups()[1].tabs);
    ws.closeOthers(ws.active);
  }, JSON.stringify(board));
  for (const file of ['ST board.canvas', 'ST.base']) {
    await run(async (file) => { await ws.open(file); }, file);
    await sleep(1200);
    await run(() => ws.split(ws.active, 'right'));
    await sleep(1200);
    await chord('w');
    await sleep(600);
    const focus = await run(() => {
      const el = document.activeElement;
      const pane = document.querySelector('.workspace-tabs.mod-active');
      return { body: el === document.body || !el, inPane: !!pane && pane.contains(el), cls: el?.className ?? null };
    });
    check(!focus.body && focus.inPane, `after closing the split beside ${file}, it has the keyboard (${JSON.stringify(focus)})`);
  }
  // The board's own key: undo of a card move, pressed right after the close.
  await run(async () => { await ws.open('ST board.canvas'); });
  await sleep(1200);
  const cardEl = await run(() => { const r = document.querySelector('.workspace-tabs.mod-active .canvas-node')?.getBoundingClientRect(); return r ? { x: r.x + 20, y: r.y + 20 } : null; });
  if (cardEl) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cardEl.x, y: cardEl.y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cardEl.x, y: cardEl.y, button: 'left', clickCount: 1 });
    await sleep(300);
    await press('ArrowDown', 8);
    await sleep(800);
  }
  const moved = await run(async () => { const { api } = await import('/src/api.ts'); return JSON.parse(await api.readNote('ST board.canvas')).nodes[0].y; });
  await run(() => ws.split(ws.active, 'right'));
  await sleep(1200);
  await chord('w');
  await sleep(600);
  await chord('z');
  await sleep(1200);
  const undone = await run(async () => { const { api } = await import('/src/api.ts'); return JSON.parse(await api.readNote('ST board.canvas')).nodes[0].y; });
  check(moved === 100 && undone === 0, `a card move, a split closed beside the board, then Ctrl+Z undoes the move on the board (y ${moved} → ${undone})`);
  if (failed.length) throw new Error(`${failed.length} check(s) failed:\n${failed.join('\n')}`);
});
