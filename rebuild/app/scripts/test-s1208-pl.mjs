// S1208 PL: two polish items from the RA day pass, driven with real keys and pointer.
// 1. A note switch is settled on its first painted frame: the new note is at full
//    opacity there, with no fade-in tail (it eased from 0.6 over 100ms before).
// 2. A canvas edge label sits above the cards it labels, so the whole label shows,
//    takes the hover and the click, and can be edited by typing, even on a short edge,
//    whatever is selected; card connection points and resize handles under a label
//    are still reached by hover and drag.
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

  // The first animation frame (1 = the next one) after the next `type` event in which
  // `selector` is on screen and usable: laid out, displayed, `visibility: visible`, and
  // drawn (its opacity times every ancestor's above 0) at the opacity it settles at
  // (frame 10), so no fade is still running; -1 if not within ten frames.
  const watch = (type, selector) => run((type, selector) => {
    window.__shown = 0;
    addEventListener(type, () => {
      const seen = [];
      const tick = () => {
        const e = document.querySelector(selector);
        let opacity = e ? 1 : 0;
        for (let a = e; a; a = a.parentElement) opacity *= +getComputedStyle(a).opacity;
        seen.push(!!e && e.getBoundingClientRect().width > 0 && getComputedStyle(e).display !== 'none' && getComputedStyle(e).visibility === 'visible' && opacity > 0 ? opacity : 0);
        if (seen.length < 10) { requestAnimationFrame(tick); return; }
        const frame = seen.findIndex(o => o > 0 && Math.abs(o - seen[9]) < 0.005);
        window.__shown = frame < 0 ? -1 : frame + 1;
      };
      requestAnimationFrame(tick);
    }, { capture: true, once: true });
  }, type, selector);
  const shownAt = async () => { for (let i = 0; i < 50 && !(await run(() => window.__shown)); i++) await sleep(20); return run(() => window.__shown); };
  const mouse = (type, p, extra = {}) => send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1, ...extra });
  // A real pointer drag: press, 12 moves, release.
  const drag = async (a, b) => {
    await move(a); await mouse('mousePressed', a, { buttons: 1 });
    for (let i = 1; i <= 12; i++) { await mouse('mouseMoved', { x: a.x + (b.x - a.x) * i / 12, y: a.y + (b.y - a.y) * i / 12 }, { buttons: 1 }); await sleep(16); }
    await mouse('mouseReleased', b, { buttons: 0 }); await sleep(400);
  };
  const centre = selector => run(selector => { const r = document.querySelector(selector).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, selector);
  // A point on the empty board (no card, edge or label there), to clear the selection.
  const empty = () => run(() => {
    const v = document.querySelector('.canvas-view').getBoundingClientRect();
    for (let y = v.top + 60; y < v.bottom - 60; y += 20) for (let x = v.left + 60; x < v.right - 120; x += 20) {
      const e = document.elementFromPoint(x, y);
      if (e && (e.matches('.canvas-view, .canvas-world'))) return { x, y };
    }
  });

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
  await watch('pointerdown', '.canvas-selection-menu:not([hidden]) [aria-label="Edit label"]');
  await click(overCard);
  const toolbarFrame = await shownAt();
  check(await run(() => document.querySelector('.canvas-edge-label[data-edge-id="e2"]').classList.contains('is-selected') && !document.querySelector('[data-node-id="n4"]').classList.contains('is-selected')), 'Clicking the label over the card selects the edge');
  check(toolbarFrame === 1, `The edge toolbar is on screen on the next frame (frame ${toolbarFrame})`);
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
  await click(await empty()); await sleep(150);
  check(await run(() => !document.querySelector('.canvas-node.is-editing, .canvas-node.is-selected')) && (await covered()).every(l => l.hidden === 0), 'With the card done and nothing selected, the label is on top again');

  // Cards still take hover and clicks away from the label.
  await click('[data-node-id="far"]'); await sleep(100);
  check(await run(() => document.querySelector('[data-node-id="far"]').classList.contains('is-selected')), 'A card away from labels still selects on click');

  // Selecting a card does not change the drawing order: with Far selected (a card
  // elsewhere on the board), every label is still whole and takes its own clicks.
  for (const l of await covered()) check(l.hidden === 0, `With Far selected, label "${l.text}" is fully visible (${l.hidden} of 9 points covered)`);
  await click(overCard); await sleep(150);
  check(await run(() => document.querySelector('.canvas-edge-label[data-edge-id="e2"]').classList.contains('is-selected') && !document.querySelector('[data-node-id="far"]').classList.contains('is-selected') && !document.querySelector('[data-node-id="n4"]').classList.contains('is-selected')), 'With Far selected, clicking the label over Ada Park selects the edge');
  await click('[data-node-id="far"]'); await sleep(100);
  const beforeDouble = await read();
  await double(overCard); await sleep(100);
  check(await run(() => document.activeElement?.matches('.canvas-edge-label.is-editing[data-edge-id="e2"]')), 'With Far selected, double-clicking the label over Ada Park opens its editor');
  await press('Escape'); await sleep(300);
  check(await read() === beforeDouble, 'Leaving the label editor without typing changes nothing');
  // The labelled card itself selected: the label is still whole.
  await click(await centre('[data-node-id="n4"]')); await sleep(150);
  check(await run(() => document.querySelector('[data-node-id="n4"]').classList.contains('is-selected')), 'Ada Park is selected');
  for (const l of await covered()) check(l.hidden === 0, `With Ada Park selected, label "${l.text}" is fully visible (${l.hidden} of 9 points covered)`);
  await click('[data-node-id="far"]'); await sleep(100);

  // Right-click with an unrelated card selected: the menu acts on what is under the
  // pointer, the label (its edge) over the card, or the card away from the label.
  const removeVia = async (p, title) => {
    await watch('contextmenu', '.canvas-context-menu');
    await click(p, 'right');
    const frame = await shownAt();
    const titles = await run(() => [...document.querySelectorAll('.canvas-context-menu .menu-item-title')].map(e => e.textContent));
    const at = await run(title => { const e = [...document.querySelectorAll('.canvas-context-menu .menu-item')].find(e => e.textContent.trim() === title); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, title);
    if (at) await click(at); else await press('Escape');
    await sleep(400);
    return { frame, titles };
  };
  const beforeMenus = await read();
  const labelMenu = await removeVia(overCard, 'Delete');
  check(labelMenu.frame === 1, `The edge menu is on screen on the next frame (frame ${labelMenu.frame})`);
  let doc = JSON.parse(await read());
  check(!doc.edges.some(e => e.id === 'e2') && doc.nodes.length === 6 && doc.edges.length === 2, `Right-clicking the label over Ada Park while Far is selected deletes that edge only (menu: ${labelMenu.titles.join(', ')})`);
  await chord('z'); await sleep(400);
  check(await read() === beforeMenus, 'Undo puts the edge back');
  await click('[data-node-id="far"]'); await sleep(100);
  const cardMenu = await removeVia(await run(() => { const r = document.querySelector('[data-node-id="n4"]').getBoundingClientRect(); return { x: r.left + 40, y: r.top + 30 }; }), 'Remove');
  check(cardMenu.frame === 1, `The card menu is on screen on the next frame (frame ${cardMenu.frame})`);
  doc = JSON.parse(await read());
  check(!doc.nodes.some(n => n.id === 'n4') && doc.nodes.some(n => n.id === 'far'), `Right-clicking Ada Park while Far is selected removes Ada Park, not Far (menu: ${cardMenu.titles.join(', ')})`);
  await chord('z'); await sleep(400);
  check(await read() === beforeMenus, 'Undo puts Ada Park and its edges back');

  // With only an edge selected, the label is on top: right-clicking it selects that edge.
  await click(await empty()); await sleep(100);
  await click(await centre('.canvas-edge-label[data-edge-id="long"]')); await sleep(150);
  check(await run(() => document.querySelector('.canvas-edge-label[data-edge-id="long"]').classList.contains('is-selected')), 'The "later" edge is selected');
  const edgeMenu = await removeVia(overCard, 'Delete');
  doc = JSON.parse(await read());
  check(!doc.edges.some(e => e.id === 'e2') && doc.edges.some(e => e.id === 'long') && doc.nodes.length === 6, `Right-clicking "follow up" while another edge is selected deletes "follow up" only (menu: ${edgeMenu.titles.join(', ')})`);
  await chord('z'); await sleep(400);
  check(await read() === beforeMenus, 'Undo puts the edge back');

  // ---- 3. A label wider than the gap covers both facing connection points ----
  // Cards 20px apart, side by side; the label is about 150px wide, so both facing dots
  // (20px each) lie inside it.
  const tight = {
    nodes: [
      { id: 'a', type: 'text', text: 'Alpha', x: 0, y: 0, width: 200, height: 120 },
      { id: 'b', type: 'text', text: 'Beta', x: 220, y: 0, width: 200, height: 120 },
      { id: 'c', type: 'text', text: 'Gamma', x: 0, y: 320, width: 200, height: 100 },
      { id: 'd', type: 'text', text: 'Delta', x: 300, y: 320, width: 200, height: 100 },
    ],
    edges: [{ id: 'ab', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left', label: 'follow up later' }],
  };
  await open('PL Tight.canvas', tight, 600);
  await click('[aria-label="Reset zoom"]'); await sleep(300);
  const dotUnder = await run(() => {
    const l = document.querySelector('.canvas-edge-label[data-edge-id="ab"]').getBoundingClientRect(), a = document.querySelector('[data-node-id="a"]').getBoundingClientRect();
    return l.left < a.right - 10 && l.right > a.right + 30 && l.top < a.top + a.height / 2 - 10 && l.bottom > a.top + a.height / 2 + 10;
  });
  check(dotUnder, 'The label covers the place of both facing connection points');
  check((await covered()).every(l => l.hidden === 0), 'With nothing selected, the label is fully visible');
  // Hover alone, nothing selected: the pointer on Alpha's right dot (its half inside
  // the card), under the label, reaches the dot, which shows through a hole in the label.
  const dot = await run(() => { const r = document.querySelector('[data-node-id="a"]').getBoundingClientRect(); return { x: r.right - 4, y: r.top + r.height / 2 }; });
  await move({ x: dot.x - 40, y: dot.y }); await move(dot); await sleep(100);
  check(await run(p => {
    const d = document.querySelector('[data-node-id="a"] .canvas-node-connection-point[data-side="right"]'), label = document.querySelector('.canvas-edge-label[data-edge-id="ab"]');
    return !document.querySelector('.canvas-node.is-selected') && document.elementFromPoint(p.x, p.y) === d && d.matches(':hover') && getComputedStyle(d, '::after').opacity === '1' && label.classList.contains('has-hole');
  }, dot), "Hovering Alpha's covered right dot, with nothing selected, reaches the dot and shows it through the label");
  await drag(dot, await centre('[data-node-id="c"]'));
  doc = JSON.parse(await read());
  const created = doc.edges.find(e => e.id !== 'ab');
  check(created && created.fromNode === 'a' && created.fromSide === 'right' && created.toNode === 'c' && doc.edges.length === 2, `Dragging from Alpha's covered side creates an edge from its right side to Gamma (${JSON.stringify(created)})`);
  check(doc.edges.find(e => e.id === 'ab').label === 'follow up later', 'The labelled edge is unchanged');
  // Away from the dot (and with the new edge, whose handle sits there, unselected)
  // the label is whole again and takes clicks.
  await click(await empty()); await sleep(100);
  const labelSpot = await run(() => { const r = document.querySelector('.canvas-edge-label[data-edge-id="ab"]').getBoundingClientRect(); return { x: r.left + 8, y: r.top + r.height / 2 }; });
  await move(labelSpot); await sleep(50);
  const whole = { passing: await run(() => document.querySelectorAll('.canvas-edge-label.is-passing, .canvas-edge-label.has-hole').length), hidden: (await covered()).map(l => l.hidden) };
  check(!whole.passing && whole.hidden.every(n => n === 0), `Off the dot, the label is whole again (${JSON.stringify(whole)})`);

  // Alpha selected: the label stays whole, and its right resize handle, where the
  // label covers it, still resizes.
  await click(await empty()); await sleep(100);
  await click(await run(() => { const r = document.querySelector('[data-node-id="a"]').getBoundingClientRect(); return { x: r.left + 40, y: r.top + 30 }; })); await sleep(150);
  check(await run(() => document.querySelector('[data-node-id="a"]').classList.contains('is-selected')) && (await covered()).every(l => l.hidden === 0), 'With Alpha selected, the label is still fully visible');
  const grip = await run(() => {
    const l = document.querySelector('.canvas-edge-label[data-edge-id="ab"]').getBoundingClientRect(), a = document.querySelector('[data-node-id="a"]').getBoundingClientRect();
    return { x: a.right - 6, y: l.top + 2, clear: a.top + a.height / 2 - (l.top + 2) >= 11 };
  });
  check(grip.clear, 'The label covers part of Alpha\'s right resize handle away from the dot');
  await move({ x: grip.x - 40, y: grip.y }); await move(grip); await sleep(50);
  check(await run(p => !!document.elementFromPoint(p.x, p.y)?.matches('[data-node-id="a"] > .canvas-node-resizer[data-resize="right"]'), grip), "Alpha's right resize handle is reached under the label");
  const beforeResize = await read();
  await drag(grip, { x: grip.x - 40, y: grip.y });
  check(JSON.parse(await read()).nodes.find(n => n.id === 'a').width === 160, `Dragging that handle resizes Alpha (width ${JSON.parse(await read()).nodes.find(n => n.id === 'a').width})`);
  await chord('z'); await sleep(400);
  check(await read() === beforeResize, 'Undo restores the size');

  // Reconnect: select the labelled edge (the label is on top again, its handles above
  // it) and drag its "to" handle, which lies over the label, onto Delta.
  await click(await empty()); await sleep(100);
  await click(labelSpot); await sleep(150);
  const handle = await centre('.canvas-edge-end[data-edge-id="ab"][data-edge-end="to"]');
  check(await run(p => !!document.elementFromPoint(p.x, p.y)?.matches('.canvas-edge-end[data-edge-id="ab"][data-edge-end="to"]') && document.elementsFromPoint(p.x, p.y).some(e => e.matches('.canvas-edge-label')), handle), 'The selected edge\'s "to" handle is on top, over its label');
  await drag(handle, await centre('[data-node-id="d"]'));
  doc = JSON.parse(await read());
  const moved = doc.edges.find(e => e.id === 'ab');
  check(moved.fromNode === 'a' && moved.fromSide === 'right' && moved.toNode === 'd' && moved.label === 'follow up later', `Dragging the handle over the label reconnects the edge to Delta (${JSON.stringify(moved)})`);
  // A double-click on that handle still edits the label beneath it.
  await chord('z'); await sleep(400);
  await click(await empty()); await sleep(100);
  await click(labelSpot); await sleep(150);
  await double(await centre('.canvas-edge-end[data-edge-id="ab"][data-edge-end="to"]')); await sleep(100);
  check(await run(() => document.activeElement?.matches('.canvas-edge-label.is-editing[data-edge-id="ab"]')) && JSON.parse(await read()).nodes.length === 4, 'Double-clicking the handle over the label edits the label and adds no card');
  await press('Escape'); await sleep(300);
  if (failed) { console.log(`${failed} failed`); process.exitCode = 1; }
});
