// S1208 SG: zoom to fit in a split leaves the cards clear of the canvas controls, with real input.
// SB's real-app day (finding 7): Notes/Week board.canvas in the right half of a split put its
// top-right image card under the zoom and undo buttons at the pane's right edge. Opening, the Zoom
// to fit button and Shift+1 now fit the board into the room left of the controls column when the
// cards would reach under it; a narrow split too. The fit stays instant (no glide).
// Review r1: only a card under the column moves the board (not an empty corner of its bounds).
// Review r2: a group's label counts as well as the cards. Where even the minimum zoom leaves the
// board wider than the room beside the column (a 200px pane), the board moves left only as far as
// its left edge stays in the pane: that clears the column when it can (Reach) and otherwise covers
// less than Obsidian's framing, cutting nothing off (Floor).
// Review r3: a card in the strip right of the column never moves under it (Side), and a card that
// is already clear there does not move the board at all (Strip).
// Review r4: the column's edges are read unrounded (Side again in a 200.25px pane); a shift between
// the old two candidates is found where it covers least (Mid); and a label's spaces are collapsed
// as rendered, so a padded label whose box is 2px clear does not move the board (Padded).
// Review r5: no-break spaces are not collapsed; trailing ones that run into the column move the
// board (Nbsp).
import { withBrowser, sleep } from './browser.mjs';

const BOARD = 'Notes/Week board.canvas';
// SB's board, with text cards in place of its files (the fit only reads the card rectangles).
const card = (id, x, y, width, height, text) => ({ id, type: 'text', text, x, y, width, height });
const board = { nodes: [
  card('week', -400, -200, 260, 160, '# This week\n- ship\n- rest'),
  card('launch', -80, -200, 360, 300, 'Grove launch'),
  card('image', 340, -200, 240, 160, 'Image'),
  { id: 'people', type: 'group', x: -420, y: 160, width: 700, height: 220, label: 'People' },
  card('ada', -400, 190, 300, 160, 'Ada Park'),
  card('ask', -60, 200, 300, 100, 'Ask about [[Q1 planning]]'),
], edges: [] };
// One card high on the left, one low on the right: the bounds' top-right corner is empty.
const CORNER = 'Notes/Corner.canvas';
const corner = { nodes: [card('high', 0, 0, 400, 200, 'High left'), card('low', 600, 1000, 400, 200, 'Low right')], edges: [] };
// A card so wide that at the 1/16 minimum zoom it is wider than a 200px pane's room beside the controls.
const FLOOR = 'Notes/Floor.canvas';
const floor = { nodes: [card('wide', 0, 0, 2800, 9000, 'Wide')], edges: [] };
// The reviewer's case: at 1/16 the board is 175px wide, more than the 152px room, but a long card at
// the top ends just under the column and the board has room to move left inside the pane.
const REACH = 'Notes/Reach.canvas';
const reach = { nodes: [card('top', 0, 0, 2370, 200, 'Top'), card('bottom', 2400, 8800, 400, 200, 'Bottom')], edges: [] };
// A group just below the column whose label reaches under it; written once the pane is measured.
const LABEL = 'Notes/Label.canvas';
// The reviewer's r3 case: at 1/16 in a 200px pane, 'near' ends 5px under the column and 'strip' sits
// in the 8px strip right of it. Strip is the same board without 'near': nothing is under the column.
const SIDE = 'Notes/Side.canvas', STRIP = 'Notes/Strip.canvas';
const near = card('near', 2400, 160, 160, 200, 'Near'), strip = card('strip', 3008, 160, 32, 200, 'Strip'), low = card('low', 0, 12600, 400, 200, 'Low');
// The reviewer's r4 case: at 1/16 'a' is 2px and 'b' 1px under the column; a 2px shift clears 'a'.
// The column is 34px wide (its buttons' borders), so 'a' is placed once the column is measured.
const MID = 'Notes/Mid.canvas';
// A group label padded with spaces, its rendered box 2px left of the column; written once measured.
const PADDED = 'Notes/Padded.canvas', NBSP = 'Notes/Nbsp.canvas';

await withBrowser(async ({ send, run, click, move, point, check, chord, press }) => {
  const wait = async (fn, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await fn()) return true; await sleep(50); } return false; };
  await run(async (path, files) => {
    const { api } = await import('/src/api.ts');
    for (const [p, text] of files) await api.createNote(p, text);
    await ws.vault.refreshFiles();
    await ws.open(path);
  }, BOARD, [[BOARD, board], [CORNER, corner], [FLOOR, floor], [REACH, reach], [SIDE, { nodes: [near, strip, low], edges: [] }], [STRIP, { nodes: [strip, low], edges: [] }]].map(([p, b]) => [p, JSON.stringify(b, null, '\t')]));
  check(await wait(() => run(() => document.querySelectorAll('.canvas-view .canvas-node').length === 6)), 'the board is open');

  // Split right from the command palette, as on SB's day.
  await chord('p');
  check(await wait(() => run(() => !!document.querySelector('.prompt-input'))), 'the command palette is open');
  await send('Input.insertText', { text: 'Split right' });
  await sleep(150);
  await press('Enter');
  const views = () => run(() => [...document.querySelectorAll('.canvas-view')].filter(v => v.offsetParent).length);
  check(await wait(async () => await views() === 2), 'the board shows in both halves of the split');
  await sleep(200);

  // The right pane: its cards, its controls column and its zoom.
  const RIGHT = '.sg-right';
  const markRight = () => run(() => {
    const [right] = [...document.querySelectorAll('.canvas-view')].filter(v => v.offsetParent).sort((a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left);
    document.querySelectorAll('.sg-right').forEach(v => v.classList.remove('sg-right'));
    right.classList.add('sg-right');
  });
  await markRight();
  const layout = () => run(() => {
    const view = document.querySelector('.sg-right'), v = view.getBoundingClientRect(), c = view.querySelector('.canvas-controls').getBoundingClientRect();
    const box = r => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
    const cards = [...view.querySelectorAll('.canvas-node')].map(n => ({ id: n.dataset.nodeId, ...box(n.getBoundingClientRect()) }));
    const under = cards.filter(r => r.right > c.left && r.left < c.right && r.bottom > c.top && r.top < c.bottom).map(r => r.id);
    const outside = cards.filter(r => r.left < v.left || r.right > v.right || r.top < v.top || r.bottom > v.bottom).map(r => r.id);
    // Obsidian's framing of these cards in this pane: the bounds with 5% room on each side.
    const W = v.width, H = v.height, ns = [...view.querySelectorAll('.canvas-node')].map(n => ({ x: parseFloat(n.style.left), y: parseFloat(n.style.top), w: parseFloat(n.style.width), h: parseFloat(n.style.height) }));
    const bw = Math.max(...ns.map(n => n.x + n.w)) - Math.min(...ns.map(n => n.x)), bh = Math.max(...ns.map(n => n.y + n.h)) - Math.min(...ns.map(n => n.y));
    const ps = Math.max(1 / 16, Math.min(1, W / (bw * 1.1), H / (bh * 1.1)));
    const plain = { scale: ps, left: v.left + (W - bw * ps) / 2, top: v.top + (H - bh * ps) / 2, right: v.left + (W + bw * ps) / 2 };
    const minX = Math.min(...ns.map(n => n.x)), minY = Math.min(...ns.map(n => n.y));
    const plainCards = ns.map((n, i) => ({ id: cards[i].id, left: plain.left + (n.x - minX) * ps, right: plain.left + (n.x + n.w - minX) * ps, top: plain.top + (n.y - minY) * ps, bottom: plain.top + (n.y + n.h - minY) * ps }));
    const plainUnder = plainCards.filter(r => r.right > c.left && r.left < c.right && r.bottom > c.top && r.top < c.bottom).map(r => r.id);
    const left = Math.min(...cards.map(r => r.left)), top = Math.min(...cards.map(r => r.top)), scale = new DOMMatrix(getComputedStyle(view.querySelector('.canvas-world')).transform).a;
    const isPlain = Math.abs(left - plain.left) < 1 && Math.abs(top - plain.top) < 1 && Math.abs(scale / ps - 1) < 1e-3;
    const label = view.querySelector('.canvas-group-label:not(:empty)')?.getBoundingClientRect();
    return { width: v.width, view: box(v), controls: box(c), cards, plainCards, plainUnder, under, outside, plain, isPlain, left, top, scale, label: label && box(label), transform: view.querySelector('.canvas-world').style.transform };
  });
  const clear = async (label) => {
    const l = await layout();
    check(l.under.length === 0, `${label}: no card is under the controls column (${l.width.toFixed(0)}px pane; under: ${l.under.join(', ') || 'none'})`);
    check(l.outside.length === 0, `${label}: every card is inside the pane (outside: ${l.outside.join(', ') || 'none'})`);
    return l;
  };
  const opened = await clear('opening the board in the split');

  // Pan the board away, then a real click on Zoom to fit in the right pane.
  const wheelAt = async (dx, dy) => { const c = await layout(); const p = { x: c.controls.left - 120, y: c.controls.bottom + 60 }; await move(p); await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...p, deltaX: dx, deltaY: dy }); await sleep(150); };
  const fitButton = `${RIGHT} .canvas-controls [aria-label^="Zoom to fit"]`;
  await wheelAt(-300, -200);
  check((await layout()).transform !== opened.transform, 'a wheel pans the board away');
  await click(fitButton);
  const fitted = await clear('Zoom to fit');
  check(fitted.transform === opened.transform, 'Zoom to fit frames the board as opening did');
  await sleep(300);
  check((await layout()).transform === fitted.transform, 'the fit is instant: the board does not move after the click');
  // The image card is beside the controls, not far from them: the fit uses the room it has.
  const image = await run(() => document.querySelector('.sg-right [data-node-id="image"]').getBoundingClientRect().right);
  check(fitted.controls.left - image >= 8 && fitted.controls.left - image < 60, `the image card is at least 8px clear of the controls and the board still fills the room beside them (gap ${Math.round(fitted.controls.left - image)}px)`);
  check(!fitted.isPlain && fitted.plain.right > fitted.controls.left, 'Obsidian\'s framing would have put the image card under the column, so the board was moved');

  // Shift+1 on the board.
  await wheelAt(250, 150);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '!', code: 'Digit1', windowsVirtualKeyCode: 49, modifiers: 8 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: '!', code: 'Digit1', windowsVirtualKeyCode: 49, modifiers: 8 });
  await sleep(60);
  check((await clear('Shift+1')).transform === fitted.transform, 'Shift+1 frames the board as the button does');

  const fitKey = async () => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '!', code: 'Digit1', windowsVirtualKeyCode: 49, modifiers: 8 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: '!', code: 'Digit1', windowsVirtualKeyCode: 49, modifiers: 8 });
    await sleep(60);
  };
  // Open another board in the right half (the half the last click was in).
  const openRight = async (path, count) => {
    await run(path => ws.open(path), path);
    await markRight();
    check(await wait(() => run((path, count) => document.querySelectorAll('.sg-right .canvas-node').length === count && document.querySelectorAll('.canvas-view').length === 2 && ws.active.viewFile === path, path, count)), `${path} is open in the right half`);
    await sleep(150);
  };

  // Review r2: a group whose label, not the group, is level with the column. At 100% the label is
  // 30.5px tall, 3px above the group; the group's top is put 16px below the column's bottom, so the
  // label overlaps the column's last 17.5px and its text runs past the group's right edge.
  const pane = await run(() => { const v = document.querySelector('.sg-right'), c = v.querySelector('.canvas-controls'); return { height: v.clientHeight, bottom: c.offsetTop + c.offsetHeight }; });
  const tall = pane.height - 2 * (pane.bottom + 16);
  check(tall >= 40 && tall * 1.1 <= pane.height, `the label board fits at 100% (${tall}px tall card)`);
  await run(async (path, text) => { const { api } = await import('/src/api.ts'); await api.createNote(path, text); await ws.vault.refreshFiles(); }, LABEL, JSON.stringify({ nodes: [
    card('left', 0, 0, 100, tall, 'Left'),
    { id: 'group', type: 'group', x: 200, y: 0, width: 50, height: 40, label: 'Weekly review' },
  ], edges: [] }, null, '\t'));
  await openRight(LABEL, 2);
  const labelled = async how => {
    const l = await layout();
    check(l.under.length === 0 && l.outside.length === 0, `${how}: no card is under the column and every card is inside the pane`);
    check(l.controls.left - l.label.right >= 8, `${how}: the group's label is at least 8px clear of the controls (gap ${(l.controls.left - l.label.right).toFixed(1)}px)`);
    return l;
  };
  const labelOpen = await labelled('opening the label board');
  // Obsidian's framing has the same 100% zoom here; only the position differs.
  const dx = labelOpen.plain.left - labelOpen.left, dy = labelOpen.plain.top - labelOpen.top;
  check(Math.abs(labelOpen.scale - 1) < 1e-3 && labelOpen.plain.scale === 1, 'the label board is at 100%, as in Obsidian\'s framing');
  check(labelOpen.label.right + dx > labelOpen.controls.left && labelOpen.label.top + dy < labelOpen.controls.bottom && labelOpen.label.bottom + dy > labelOpen.controls.top, 'in Obsidian\'s framing the label would be under the column');
  check(labelOpen.cards.every(r => r.right + dx <= labelOpen.controls.left || r.top + dy >= labelOpen.controls.bottom), 'in Obsidian\'s framing no card would be under it: the label alone moves the board');
  await wheelAt(-200, -150);
  await click(fitButton);
  check((await labelled('Zoom to fit on the label board')).transform === labelOpen.transform, 'Zoom to fit frames the label board as opening did');
  await wheelAt(200, 150);
  await fitKey();
  check((await labelled('Shift+1 on the label board')).transform === labelOpen.transform, 'Shift+1 frames the label board as opening did');

  // Review r4: the same label padded with spaces, which nowrap collapses and drops at both ends. The
  // group is placed so that, at 100%, the rendered label ends 2px left of the column.
  const labelWidth = labelOpen.label.right - labelOpen.label.left, columnAt = labelOpen.controls.left - labelOpen.view.left;
  const gx = 2 * (columnAt - 2 - labelWidth + 25 - labelOpen.width / 2);
  check(gx > 60 && (gx + 50) * 1.1 <= labelOpen.width, `the padded board fits at 100% (group at x ${gx.toFixed(2)})`);
  await run(async (path, text) => { const { api } = await import('/src/api.ts'); await api.createNote(path, text); await ws.vault.refreshFiles(); }, PADDED, JSON.stringify({ nodes: [
    card('left', 0, 0, 100, tall, 'Left'),
    { id: 'group', type: 'group', x: gx, y: 0, width: 50, height: 40, label: '   Weekly   review   ' },
  ], edges: [] }, null, '\t'));
  await openRight(PADDED, 2);
  const padOpen = await layout();
  check(Math.abs(padOpen.controls.left - padOpen.label.right - 2) < 0.5 && padOpen.label.top < padOpen.controls.bottom && padOpen.label.right - padOpen.label.left === labelWidth, `the padded label renders as "Weekly review", ${(padOpen.controls.left - padOpen.label.right).toFixed(2)}px left of the column and level with it`);
  for (const [how, act] of [['opening', null], ['Zoom to fit', () => click(fitButton)], ['Shift+1', fitKey]]) {
    if (act) { await wheelAt(-200, -150); await act(); }
    const l = await layout();
    check(l.isPlain && l.under.length === 0 && l.label.right <= l.controls.left, `${how} on the padded board: Obsidian's framing, the label clear of the column (gap ${(l.controls.left - l.label.right).toFixed(2)}px)`);
  }

  // Review r5: the same label with three trailing no-break spaces, which render, so the label now
  // runs about 16px into the column; the board moves until it is 8px clear.
  await run(async (path, text) => { const { api } = await import('/src/api.ts'); await api.createNote(path, text); await ws.vault.refreshFiles(); }, NBSP, JSON.stringify({ nodes: [
    card('left', 0, 0, 100, tall, 'Left'),
    { id: 'group', type: 'group', x: gx, y: 0, width: 50, height: 40, label: 'Weekly review\u00a0\u00a0\u00a0' },
  ], edges: [] }, null, '\t'));
  await openRight(NBSP, 2);
  const nbspOpen = await labelled('opening the no-break-space board');
  const ndx = nbspOpen.plain.left - nbspOpen.left;
  check(nbspOpen.label.right - nbspOpen.label.left > labelWidth + 10 && nbspOpen.label.right + ndx > nbspOpen.controls.left + 10 && nbspOpen.cards.every(r => r.right + ndx <= nbspOpen.controls.left), `the no-break spaces render (label ${(nbspOpen.label.right - nbspOpen.label.left).toFixed(2)}px against ${labelWidth.toFixed(2)}px), so in Obsidian's framing the label alone would be under the column`);
  await wheelAt(-200, -150);
  await click(fitButton);
  await labelled('Zoom to fit on the no-break-space board');
  await wheelAt(200, 150);
  await fitKey();
  await labelled('Shift+1 on the no-break-space board');

  // Review r1: an empty corner of the bounds under the column keeps Obsidian's framing.
  await openRight(CORNER, 2);
  const cornerOpen = await layout();
  check(cornerOpen.plain.right > cornerOpen.controls.left && cornerOpen.plain.top < cornerOpen.controls.bottom, 'the corner board\'s bounds reach under the column in Obsidian\'s framing');
  check(cornerOpen.under.length === 0 && cornerOpen.isPlain, 'opening it: no card is under the column, so the framing is Obsidian\'s');
  await wheelAt(-200, -150);
  await click(fitButton);
  const cornerFit = await layout();
  check(cornerFit.under.length === 0 && cornerFit.isPlain && cornerFit.transform === cornerOpen.transform, 'Zoom to fit keeps that framing');
  await wheelAt(200, 150);
  await fitKey();
  const cornerKey = await layout();
  check(cornerKey.under.length === 0 && cornerKey.isPlain && cornerKey.transform === cornerOpen.transform, 'Shift+1 keeps that framing');

  // A narrow split: the Week board again, drag the divider to the right, then Zoom to fit.
  await openRight(BOARD, 6);
  const handleAt = () => run(() => {
    const view = document.querySelector('.sg-right').getBoundingClientRect();
    const h = [...document.querySelectorAll('.workspace-leaf-resize-handle')].map(e => e.getBoundingClientRect()).filter(r => r.height > 100 && Math.abs(r.right - view.left) < 30)[0];
    return h && { x: h.left + h.width / 2, y: h.top + h.height / 2 };
  });
  const dragDivider = async dx => {
    const handle = await handleAt();
    check(!!handle, 'the divider between the halves is found');
    await move(handle);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...handle, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 8; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handle.x + i * dx / 8, y: handle.y, button: 'left', buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: handle.x + dx, y: handle.y, button: 'left', clickCount: 1 });
    await sleep(200);
  };
  await dragDivider(176);
  const narrow = await layout();
  check(narrow.width < 380, `the right pane is narrow (${narrow.width.toFixed(0)}px)`);
  await click(fitButton);
  await clear('Zoom to fit in the narrow split');

  // Review r1/r2: the narrowest pane (200px) and a board that even at the minimum zoom is wider than
  // the room beside the column. The board cannot clear the column; it moves left until its left edge
  // meets the pane's, which covers less than Obsidian's framing and cuts nothing off.
  await openRight(FLOOR, 1);
  await dragDivider(600);
  const tight = await layout();
  check(tight.width <= 210, `the right pane is at its minimum width (${tight.width.toFixed(0)}px)`);
  const fits = [['Zoom to fit', () => click(fitButton)], ['Shift+1', fitKey]];
  for (const [how, act] of fits) {
    await wheelAt(-150, -100);
    await act();
    const l = await layout();
    check(l.outside.length === 0, `${how} at the minimum zoom's limit: the card is inside the pane, not cut off on the left (outside: ${l.outside.join(', ') || 'none'})`);
    check(Math.abs(l.left - l.view.left) < 1 && Math.abs(l.scale - 1 / 16) < 1e-6, `${how}: at 1/16 the card's left edge is at the pane's (card left ${l.left.toFixed(1)}, pane ${l.view.left.toFixed(1)})`);
    check(l.cards[0].right < l.plain.right - 10, `${how}: the card reaches less far under the column than in Obsidian's framing (right ${l.cards[0].right.toFixed(1)} against ${l.plain.right.toFixed(1)})`);
  }

  // Review r2: the reviewer's case in the same 200px pane. Moving left inside the pane clears the column.
  await openRight(REACH, 2);
  const reachOpen = await layout();
  check(reachOpen.plain.left + 2370 * reachOpen.plain.scale > reachOpen.controls.left, 'in Obsidian\'s framing the top card would end under the column');
  for (const [how, act] of fits) {
    await wheelAt(-150, -100);
    await act();
    const l = await clear(`${how} on the reviewer's board`);
    const top = l.cards.find(r => r.id === 'top');
    check(l.controls.left - top.right >= 8 && Math.abs(l.scale - 1 / 16) < 1e-6, `${how}: at 1/16 the top card is at least 8px clear of the controls (gap ${(l.controls.left - top.right).toFixed(1)}px)`);
  }

  // Review r3, the reviewer's case in the same 200px pane: moving left far enough to clear 'near'
  // would put 'strip' under the column. The board moves only as far as 'strip' stays clear of it.
  await openRight(SIDE, 3);
  const side = await layout();
  const sidePlain = id => side.plainCards.find(r => r.id === id);
  check(side.plain.scale === 1 / 16 && side.plainUnder.join() === 'near' && sidePlain('strip').left >= side.controls.right && sidePlain('strip').top < side.controls.bottom && sidePlain('strip').bottom > side.controls.top, `in Obsidian's framing at 1/16 'near' is under the column and 'strip' is level with it, clear on its right (under: ${side.plainUnder.join(', ') || 'none'})`);
  for (const [how, act] of fits) {
    await wheelAt(-150, -100);
    await act();
    const l = await layout(), at = id => l.cards.find(r => r.id === id);
    check(!l.under.includes('strip') && l.under.every(id => id === 'near') && l.outside.length === 0, `${how} on the side board: 'strip' is not moved under the column and every card is inside (under: ${l.under.join(', ') || 'none'})`);
    check(at('near').right < sidePlain('near').right - 0.5 && at('strip').left >= l.controls.right, `${how}: 'near' is less under the column than in Obsidian's framing (right ${at('near').right.toFixed(1)} against ${sidePlain('near').right.toFixed(1)}), 'strip' still right of it`);
  }
  // Without 'near', nothing is under the column: Obsidian's framing stays.
  await openRight(STRIP, 2);
  const stripOpen = await layout();
  check(stripOpen.plainUnder.length === 0 && stripOpen.plainCards.find(r => r.id === 'strip').left >= stripOpen.controls.right, 'in Obsidian\'s framing the strip board has nothing under the column');
  for (const [how, act] of fits) {
    await wheelAt(-150, -100);
    await act();
    const l = await layout();
    check(l.isPlain && l.under.length === 0 && l.outside.length === 0, `${how} on the strip board: the framing is Obsidian's and nothing is under the column (under: ${l.under.join(', ') || 'none'})`);
  }

  // Review r4, the reviewer's middle case in the 200px pane: shifting the whole way (5px) covers more
  // than Obsidian's framing, but a 2px shift clears 'a' and covers less in all.
  const cover = l => l.cards.reduce((sum, r) => sum + Math.max(0, Math.min(r.right, l.controls.right) - Math.max(r.left, l.controls.left)) * Math.max(0, Math.min(r.bottom, l.controls.bottom) - Math.max(r.top, l.controls.top)), 0);
  // At 1/16 the board (x 0–3040) is 190px wide and centred: x on screen = width/2 + (x - 1520)/16.
  const m = await layout(), aRight = (m.controls.left - m.view.left + 2 - m.width / 2) * 16 + 1520;
  await run(async (path, text) => { const { api } = await import('/src/api.ts'); await api.createNote(path, text); await ws.vault.refreshFiles(); }, MID, JSON.stringify({ nodes: [
    card('a', aRight - 160, 160, 160, 160, 'A'), card('b', 2976, 160, 64, 128, 'B'), low,
  ], edges: [] }, null, '\t'));
  await openRight(MID, 3);
  const midOpen = await layout(), midPlain = cover({ cards: midOpen.plainCards, controls: midOpen.controls });
  check(midOpen.plain.scale === 1 / 16 && midOpen.plainUnder.join() === 'a,b', `in Obsidian's framing at 1/16 'a' and 'b' are under the column (${midPlain.toFixed(1)}px²)`);
  for (const [how, act] of fits) {
    await wheelAt(-150, -100);
    await act();
    const l = await layout();
    check(!l.under.includes('a') && !l.under.includes('low') && l.outside.length === 0 && cover(l) < midPlain - 1, `${how} on the middle board: 'a' is clear, every card inside, and the column covers less than in Obsidian's framing (${cover(l).toFixed(1)} against ${midPlain.toFixed(1)}px²)`);
  }

  // Review r4: a pane 200.25px wide, so the column's edges are not whole pixels. Side again: 'strip'
  // must not slip under the real column's right edge.
  await openRight(SIDE, 3);
  await dragDivider(-0.25);
  const frac = await layout();
  const local = x => x - frac.view.left;
  check(Math.abs(frac.width - Math.round(frac.width)) > 0.1 && Math.abs(local(frac.controls.right) - Math.round(local(frac.controls.right))) > 0.1, `the right pane is a fractional width (${frac.width}px; the column at x ${local(frac.controls.left)}–${local(frac.controls.right)} in it)`);
  check(frac.plainCards.find(r => r.id === 'strip').left >= frac.controls.right && frac.plainUnder.join() === 'near', `in Obsidian's framing 'strip' is right of the column there (left ${frac.plainCards.find(r => r.id === 'strip').left} against ${frac.controls.right})`);
  for (const [how, act] of fits) {
    await wheelAt(-150, -100);
    await act();
    const l = await layout(), at = id => l.cards.find(r => r.id === id);
    check(!l.under.includes('strip') && at('strip').left >= l.controls.right && l.outside.length === 0, `${how} in the ${l.width}px pane: 'strip' is not under the column (left ${at('strip').left} against ${l.controls.right}; under: ${l.under.join(', ') || 'none'})`);
    check(at('near').right < frac.plainCards.find(r => r.id === 'near').right - 0.5, `${how}: 'near' is less under the column than in Obsidian's framing`);
  }
}, { height: 900 });
console.log('test-s1208-sg: all passed');
