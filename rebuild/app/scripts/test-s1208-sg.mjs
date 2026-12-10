// S1208 SG: zoom to fit in a split leaves the cards clear of the canvas controls, with real input.
// SB's real-app day (finding 7): Notes/Week board.canvas in the right half of a split put its
// top-right image card under the zoom and undo buttons at the pane's right edge. Opening, the Zoom
// to fit button and Shift+1 now fit the board into the room left of the controls column when the
// cards would reach under it; a narrow split too. The fit stays instant (no glide).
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

await withBrowser(async ({ send, run, click, move, point, check, chord, press }) => {
  const wait = async (fn, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await fn()) return true; await sleep(50); } return false; };
  await run(async (path, source) => {
    const { api } = await import('/src/api.ts');
    await api.createNote(path, source);
    await ws.vault.refreshFiles();
    await ws.open(path);
  }, BOARD, JSON.stringify(board, null, '\t'));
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
  await run(() => {
    const [right] = [...document.querySelectorAll('.canvas-view')].filter(v => v.offsetParent).sort((a, b) => b.getBoundingClientRect().left - a.getBoundingClientRect().left);
    document.querySelectorAll('.sg-right').forEach(v => v.classList.remove('sg-right'));
    right.classList.add('sg-right');
  });
  const layout = () => run(() => {
    const view = document.querySelector('.sg-right'), v = view.getBoundingClientRect(), c = view.querySelector('.canvas-controls').getBoundingClientRect();
    const box = r => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
    const cards = [...view.querySelectorAll('.canvas-node')].map(n => ({ id: n.dataset.nodeId, ...box(n.getBoundingClientRect()) }));
    const under = cards.filter(r => r.right > c.left && r.left < c.right && r.bottom > c.top && r.top < c.bottom).map(r => r.id);
    const outside = cards.filter(r => r.left < v.left || r.right > v.right || r.top < v.top || r.bottom > v.bottom).map(r => r.id);
    return { width: v.width, controls: box(c), under, outside, scale: new DOMMatrix(getComputedStyle(view.querySelector('.canvas-world')).transform).a, transform: view.querySelector('.canvas-world').style.transform };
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
  check(fitted.controls.left - image > 0 && fitted.controls.left - image < 60, `the board still fills the room beside the controls (gap ${Math.round(fitted.controls.left - image)}px)`);

  // Shift+1 on the board.
  await wheelAt(250, 150);
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '!', code: 'Digit1', windowsVirtualKeyCode: 49, modifiers: 8 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: '!', code: 'Digit1', windowsVirtualKeyCode: 49, modifiers: 8 });
  await sleep(60);
  check((await clear('Shift+1')).transform === fitted.transform, 'Shift+1 frames the board as the button does');

  // A narrow split: drag the divider to the right, then Zoom to fit.
  const handle = await run(() => {
    const view = document.querySelector('.sg-right').getBoundingClientRect();
    const h = [...document.querySelectorAll('.workspace-leaf-resize-handle')].map(e => e.getBoundingClientRect()).filter(r => r.height > 100 && Math.abs(r.right - view.left) < 30)[0];
    return h && { x: h.left + h.width / 2, y: h.top + h.height / 2 };
  });
  check(!!handle, 'the divider between the halves is found');
  await move(handle);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...handle, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 8; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handle.x + i * 22, y: handle.y, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: handle.x + 176, y: handle.y, button: 'left', clickCount: 1 });
  await sleep(200);
  const narrow = await layout();
  check(narrow.width < 380, `the right pane is narrow (${narrow.width.toFixed(0)}px)`);
  await click(fitButton);
  await clear('Zoom to fit in the narrow split');
}, { height: 900 });
console.log('test-s1208-sg: all passed');
