// S1208 PL: two polish items from the RA day pass, driven with real keys and pointer.
// 1. A note switch is settled on its first painted frame: the new note is at full
//    opacity there, with no fade-in tail (it eased from 0.6 over 100ms before).
// 2. A canvas edge label sits above the cards it labels, so the whole label shows,
//    takes the hover and the click, and can be edited by typing, even on a short edge.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ run, send, open, read, move, click, double, press, chord, check: strict }) => {
  // PL_SURVEY=1 logs failures and goes on (to see every failure on old code at once).
  let failed = 0;
  const check = (value, message) => { if (value || !process.env.PL_SURVEY) return strict(value, message); failed++; console.log('FAIL', message); };
  const typeText = async text => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      await sleep(15);
    }
  };

  // ---- 1. Note switch ----
  const body = name => `${name} body text.\n\n` + Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1} of ${name}, long enough to wrap across the column once or twice.`).join('\n\n');
  await open('PL Alpha.md', body('Alpha'));
  await open('PL Beta.md', body('Beta'));
  await run(() => ws.open('PL Alpha.md'));
  await sleep(300);

  // From the keydown that switches, record each frame until 24 frames have run:
  // whether the target note is on screen, and the opacity it is drawn at (its title
  // and text, times every ancestor's opacity).
  const arm = name => run(name => {
    window.__switch = null;
    const opacity = el => { let o = 1; for (let e = el; e; e = e.parentElement) o *= +getComputedStyle(e).opacity; return o; };
    const onKey = event => {
      if (event.key !== 'Enter' && !(event.key === 'ArrowLeft' && event.ctrlKey && event.altKey)) return;
      removeEventListener('keydown', onKey, true);
      const t0 = performance.now(), frames = [];
      window.__switch = { t0, frames, done: false };
      const tick = () => {
        const title = [...document.querySelectorAll('.inline-title')].find(e => e.textContent === name && e.offsetParent);
        const text = title?.closest('.markdown-sizer')?.querySelector('.cm-content');
        const shown = !!title && !!text?.textContent.includes(`${name.slice(3)} body text`);
        frames.push({ t: performance.now() - t0, shown, opacity: shown ? Math.min(opacity(title), opacity(text)) : 0 });
        if (frames.length < 24) requestAnimationFrame(tick); else window.__switch.done = true;
      };
      requestAnimationFrame(tick);
    };
    addEventListener('keydown', onKey, true);
  }, name);
  const result = async () => {
    for (let i = 0; i < 100 && !(await run(() => window.__switch?.done)); i++) await sleep(20);
    const { frames } = await run(() => window.__switch);
    const first = frames.findIndex(f => f.shown), settled = frames.findIndex(f => f.shown && f.opacity === 1);
    return { first, settled, firstMs: first < 0 ? -1 : Math.round(frames[first].t), settledMs: settled < 0 ? -1 : Math.round(frames[settled].t), opacities: frames.filter(f => f.shown).slice(0, 6).map(f => +f.opacity.toFixed(2)) };
  };
  const viaSwitcher = async name => {
    await chord('o'); await sleep(150);
    await typeText(name); await sleep(250);
    check(await run(() => document.querySelector('.prompt-results .suggestion-item .suggestion-title')?.textContent) === name, `Switcher shows "${name}" on top`);
    await arm(name); await press('Enter');
    return result();
  };
  const timings = [];
  for (const name of ['PL Beta', 'PL Alpha', 'PL Beta', 'PL Alpha']) {
    const r = await viaSwitcher(name);
    timings.push(r);
    check(r.first >= 0, `Switch to ${name}: the note is on screen (first frame ${r.firstMs}ms after Enter)`);
    check(r.settled === r.first, `Switch to ${name}: drawn at full opacity on its first frame (opacities ${r.opacities.join(', ')}; settled ${r.settledMs}ms)`);
  }
  // Back, from the keyboard (Ctrl+Alt+Left).
  await arm('PL Beta');
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'ArrowLeft', code: 'ArrowLeft', modifiers: 3, windowsVirtualKeyCode: 37 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'ArrowLeft', code: 'ArrowLeft', modifiers: 3, windowsVirtualKeyCode: 37 });
  const back = await result();
  timings.push(back);
  check(back.first >= 0 && back.settled === back.first, `Back to PL Beta: drawn at full opacity on its first frame (opacities ${back.opacities.join(', ')})`);
  console.log('SWITCH', JSON.stringify(timings.map(({ firstMs, settledMs }) => ({ firstMs, settledMs }))));

  // Typing still lands in the switched-to note.
  await click('.workspace-tabs.mod-active .markdown-sizer .cm-line'); await chord('End');
  await typeText(' Typed after switch.');
  const noteText = () => run(async () => (await import('/src/api.ts')).api.readNote('PL Beta.md'));
  for (let i = 0; i < 30 && !(await noteText()).includes('Typed after switch.'); i++) await sleep(100);
  check((await noteText()).endsWith('twice. Typed after switch.'), 'Typing after a switch edits the note that was switched to');

  // ---- 2. Canvas edge labels ----
  // The RA fixture: two cards 40px apart, "follow up" on the edge between them, plus a
  // short vertical edge (20px), a label over a group, and a long edge in open space.
  const fixture = {
    nodes: [
      { id: 'g', type: 'group', label: 'Group', x: 380, y: -60, width: 420, height: 420 },
      { id: 'n4', type: 'text', text: 'Ada Park', x: -400, y: 190, width: 300, height: 160 },
      { id: 'n5', type: 'text', text: 'Ask about Q1 planning', x: -60, y: 200, width: 300, height: 100, color: '4' },
      { id: 'top', type: 'text', text: 'Top', x: 420, y: 0, width: 300, height: 100 },
      { id: 'bottom', type: 'text', text: 'Bottom', x: 420, y: 120, width: 300, height: 100 },
      { id: 'far', type: 'text', text: 'Far', x: -400, y: 700, width: 300, height: 100 },
    ],
    edges: [
      { id: 'e2', fromNode: 'n4', fromSide: 'right', toNode: 'n5', toSide: 'left', label: 'follow up' },
      { id: 'short', fromNode: 'top', fromSide: 'bottom', toNode: 'bottom', toSide: 'top', label: 'then the next step' },
      { id: 'long', fromNode: 'n4', fromSide: 'bottom', toNode: 'far', toSide: 'top', label: 'later' },
    ],
  };
  await open('PL Labels.canvas', fixture, 600);
  const source = await read();
  // Nine points across each label (corners inset 2px, edge midpoints, centre): the
  // label must be the element there, so no card or group covers any part of it.
  const covered = () => run(() => [...document.querySelectorAll('.canvas-edge-label')].map(label => {
    const r = label.getBoundingClientRect(), xs = [r.left + 2, r.left + r.width / 2, r.right - 2], ys = [r.top + 2, r.top + r.height / 2, r.bottom - 2];
    const hidden = xs.flatMap(x => ys.map(y => [x, y])).filter(([x, y]) => !label.contains(document.elementFromPoint(x, y)));
    return { id: label.dataset.edgeId, text: label.textContent, shown: getComputedStyle(label).display !== 'none' && r.width > 0, hidden: hidden.length };
  }));
  for (const l of await covered()) check(l.shown && l.hidden === 0, `Label "${l.text}" is fully visible (${l.hidden} of 9 points covered)`);
  check((await covered()).length === 3, 'All three labels are drawn');

  // The part of "follow up" that lies over the Ada Park card: hover and click reach the label.
  const overCard = await run(() => {
    const r = document.querySelector('.canvas-edge-label[data-edge-id="e2"]').getBoundingClientRect(), c = document.querySelector('[data-node-id="n4"]').getBoundingClientRect();
    return { x: (r.left + Math.min(r.right, c.right)) / 2, y: r.top + r.height / 2, inside: r.left < c.right };
  });
  check(overCard.inside, '"follow up" overlaps the Ada Park card (the case that hid it)');
  await move(overCard);
  check(await run(() => document.querySelector('.canvas-edge-label[data-edge-id="e2"]').matches(':hover') && !document.querySelector('[data-node-id="n4"]').matches(':hover')), 'Hovering the label over the card hovers the label, not the card');
  await click(overCard); await sleep(150);
  check(await run(() => document.querySelector('.canvas-edge-label[data-edge-id="e2"]').classList.contains('is-selected') && !document.querySelector('[data-node-id="n4"]').classList.contains('is-selected')), 'Clicking the label over the card selects the edge');
  check(await run(() => !!document.querySelector('.canvas-selection-menu:not([hidden]) [aria-label="Edit label"]')), 'The edge toolbar opens for it');
  await press('Escape'); await sleep(100);

  // Double-click it there and type: the label editor opens on top and keeps the text.
  await double(overCard); await sleep(100);
  check(await run(() => document.activeElement?.matches('.canvas-edge-label.is-editing[data-edge-id="e2"]')), 'Double-clicking the label over the card opens its editor');
  await chord('End'); await press('End');
  await typeText(' soon');
  check((await covered()).find(l => l.id === 'e2').hidden === 0, 'The label being edited stays fully visible');
  await press('Enter'); await sleep(400);
  const saved = JSON.parse(await read()), before = JSON.parse(source);
  check(saved.edges.find(e => e.id === 'e2').label === 'follow up soon', 'Typed label text is saved');
  before.edges.find(e => e.id === 'e2').label = 'follow up soon';
  check(JSON.stringify(saved) === JSON.stringify(before), 'The .canvas file is unchanged apart from the label (JSON Canvas)');
  check((await covered()).every(l => l.hidden === 0), 'Every label is still fully visible after the edit');

  // A card being edited comes above the label, so the label never covers typed text.
  await double(await run(() => { const r = document.querySelector('[data-node-id="n5"]').getBoundingClientRect(); return { x: r.right - 30, y: r.bottom - 15 }; }));
  await sleep(200);
  check(await run(() => document.querySelector('[data-node-id="n5"]').classList.contains('is-editing')), 'Double-clicking the Q1 card edits it');
  check(await run(() => {
    const r = document.querySelector('.canvas-edge-label[data-edge-id="e2"]').getBoundingClientRect(), c = document.querySelector('[data-node-id="n5"]'), b = c.getBoundingClientRect();
    return c.contains(document.elementFromPoint((Math.max(r.left, b.left) + r.right) / 2, r.top + r.height / 2));
  }), 'While the card is edited it is drawn over the label');
  await press('Escape'); await sleep(300);
  check(await run(() => !document.querySelector('.canvas-node.is-editing')) && (await covered()).every(l => l.hidden === 0), 'After editing the card, the label is on top again');

  // Cards still take hover and clicks away from the label.
  await click('[data-node-id="far"]'); await sleep(100);
  check(await run(() => document.querySelector('[data-node-id="far"]').classList.contains('is-selected')), 'A card away from labels still selects on click');
  if (failed) { console.log(`${failed} failed`); process.exitCode = 1; }
});
