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
  // What a label shows on hover: a hole for a dot under it, the dot drawn, and its cursor.
  const shows = id => run(id => {
    const label = document.querySelector(`.canvas-edge-label[data-edge-id="${id}"]`);
    return { hole: label.classList.contains('has-hole'), pointed: document.querySelectorAll('.canvas-node.is-pointed, .canvas-node-connection-point.is-pointed').length, cursor: getComputedStyle(label).cursor };
  }, id);
  // A point on the label away from the dots (measured when used: the board may have moved).
  const spotOf = () => run(() => { const r = document.querySelector('.canvas-edge-label[data-edge-id="ab"]').getBoundingClientRect(); return { x: r.left + 8, y: r.top + r.height / 2 }; });
  // The label is whole: nothing shown through it, and it is the element at each of nine
  // points over it, except where its own edge's reconnect handles are drawn (a press on
  // the label selects its edge, and those handles are drawn over the label).
  const whole = async (id = 'ab') => {
    const s = await shows(id);
    const hidden = await run(id => {
      const label = document.querySelector(`.canvas-edge-label[data-edge-id="${id}"]`), r = label.getBoundingClientRect();
      const xs = [r.left + 2, r.left + r.width / 2, r.right - 2], ys = [r.top + 2, r.top + r.height / 2, r.bottom - 2];
      return xs.flatMap(x => ys.map(y => document.elementFromPoint(x, y))).filter(e => !label.contains(e) && !e?.matches(`.canvas-edge-end[data-edge-id="${id}"]`)).map(e => e?.className ?? null);
    }, id);
    const ok = !s.hole && !s.pointed && s.cursor === 'pointer' && !hidden.length;
    if (!ok) console.log('  whole:', JSON.stringify({ ...s, hidden }));
    return ok;
  };

  // Hover alone, nothing selected: the pointer on Alpha's right dot (its half inside
  // the card), under the label. The label keeps the pointer and shows the dot through
  // a hole, with the crosshair; a drag from there connects from Alpha's right side.
  const dot = await run(() => { const r = document.querySelector('[data-node-id="a"]').getBoundingClientRect(); return { x: r.right - 4, y: r.top + r.height / 2 }; });
  await move({ x: dot.x - 40, y: dot.y }); await move(dot); await sleep(100);
  check(await run(p => {
    const d = document.querySelector('[data-node-id="a"] > .canvas-node-connection-point[data-side="right"]'), label = document.querySelector('.canvas-edge-label[data-edge-id="ab"]');
    return !document.querySelector('.canvas-node.is-selected') && label.contains(document.elementFromPoint(p.x, p.y)) && getComputedStyle(d).display === 'block' && getComputedStyle(d, '::after').opacity === '1' && label.classList.contains('has-hole') && getComputedStyle(label).cursor === 'crosshair';
  }, dot), "Hovering Alpha's covered right dot, with nothing selected, shows the dot through the label");
  await drag(dot, await centre('[data-node-id="c"]'));
  // Checked at once, with the pointer still on Gamma (the new edge's handle sits on the
  // label, so its points are not sampled here).
  check(await run(p => { const s = document.querySelector('.canvas-edge-label[data-edge-id="ab"]'); return !s.classList.contains('has-hole') && !document.querySelector('.is-pointed') && s.contains(document.elementFromPoint(p.x, p.y)); }, await spotOf()), 'Right after the drag, before the pointer moves, the label is whole');
  doc = JSON.parse(await read());
  const created = doc.edges.find(e => e.id !== 'ab');
  check(created && created.fromNode === 'a' && created.fromSide === 'right' && created.toNode === 'c' && doc.edges.length === 2, `Dragging from Alpha's covered side creates an edge from its right side to Gamma (${JSON.stringify(created)})`);
  check(doc.edges.find(e => e.id === 'ab').label === 'follow up later', 'The labelled edge is unchanged');
  await click(await empty()); await sleep(100);
  await move(await spotOf()); await sleep(50);
  check(await whole(), 'Off the dot, the label is whole');

  // A drag from the covered dot that is cancelled, or released on the empty board,
  // leaves the label whole at once, with the pointer where it stopped.
  const nowhere = await empty(), edgeCount = JSON.parse(await read()).edges.length;
  await move({ x: dot.x - 40, y: dot.y }); await move(dot); await sleep(50);
  check((await shows('ab')).hole, 'Hovering the covered dot again shows it');
  await mouse('mousePressed', dot, { buttons: 1 });
  for (let i = 1; i <= 8; i++) { await mouse('mouseMoved', { x: dot.x + (nowhere.x - dot.x) * i / 8, y: dot.y + (nowhere.y - dot.y) * i / 8 }, { buttons: 1 }); await sleep(16); }
  await press('Escape'); await mouse('mouseReleased', nowhere, { buttons: 0 }); await sleep(150);
  check(await whole(), 'After Escape cancels a drag from the covered dot, the label is whole at once');
  await move({ x: dot.x - 40, y: dot.y }); await move(dot); await sleep(50);
  await drag(dot, nowhere);
  check(await whole(), 'After a drag from the covered dot is released on the empty board, the label is whole at once');
  await press('Escape'); await sleep(200);
  check(JSON.parse(await read()).edges.length === edgeCount, 'Neither drag added an edge');
  // A wheel pan under a still pointer that was showing the dot.
  await move({ x: dot.x - 40, y: dot.y }); await move(dot); await sleep(50);
  check((await shows('ab')).hole, 'Hovering the covered dot once more shows it');
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: dot.x, y: dot.y, deltaX: 0, deltaY: 120 }); await sleep(500);
  check(await whole(), 'After a wheel pan with the pointer still, the label is whole');
  await click('[aria-label="Reset zoom"]'); await sleep(300);

  // Alpha selected: the label stays whole. Over its right resize handle, where the
  // label covers it, the label shows the resize cursor and a drag resizes Alpha; a
  // click or right-click there stays the label's.
  await click(await empty()); await sleep(100);
  const selectAlpha = async () => { await click(await run(() => { const r = document.querySelector('[data-node-id="a"]').getBoundingClientRect(); return { x: r.left + 40, y: r.top + 30 }; })); await sleep(150); };
  await selectAlpha();
  check(await run(() => document.querySelector('[data-node-id="a"]').classList.contains('is-selected')) && (await covered()).every(l => l.hidden === 0), 'With Alpha selected, the label is still fully visible');
  const grip = await run(() => {
    const l = document.querySelector('.canvas-edge-label[data-edge-id="ab"]').getBoundingClientRect(), a = document.querySelector('[data-node-id="a"]').getBoundingClientRect();
    return { x: a.right - 6, y: l.top + 2, clear: a.top + a.height / 2 - (l.top + 2) >= 11 };
  });
  check(grip.clear, 'The label covers part of Alpha\'s right resize handle away from the dot');
  await move({ x: grip.x - 40, y: grip.y }); await move(grip); await sleep(50);
  check(await run(p => document.querySelector('.canvas-edge-label[data-edge-id="ab"]').contains(document.elementFromPoint(p.x, p.y)) && document.elementsFromPoint(p.x, p.y).some(e => e.matches('[data-node-id="a"] > .canvas-node-resizer[data-resize="right"]')), grip) && (await shows('ab')).cursor === 'ew-resize', "Over Alpha's covered resize handle the label shows the resize cursor");
  const beforeResize = await read();
  await drag(grip, { x: grip.x - 40, y: grip.y });
  check(JSON.parse(await read()).nodes.find(n => n.id === 'a').width === 160, `Dragging that handle resizes Alpha (width ${JSON.parse(await read()).nodes.find(n => n.id === 'a').width})`);
  await chord('z'); await sleep(400);
  check(await read() === beforeResize, 'Undo restores the size');
  await selectAlpha();
  const gripMenu = await removeVia(grip, 'Delete');
  doc = JSON.parse(await read());
  check(!doc.edges.some(e => e.id === 'ab') && doc.nodes.some(n => n.id === 'a'), `Right-clicking the label over Alpha's selected resize handle deletes the edge, not Alpha (menu: ${gripMenu.titles.join(', ')})`);
  await chord('z'); await sleep(400);
  check(await read() === beforeResize, 'Undo puts the edge back');
  await selectAlpha();
  await click(grip); await sleep(150);
  check(await run(() => document.querySelector('.canvas-edge-label[data-edge-id="ab"]').classList.contains('is-selected') && !document.querySelector('[data-node-id="a"]').classList.contains('is-selected')) && await read() === beforeResize, 'Clicking the label over that handle selects the edge and resizes nothing');

  // Reconnect: select the labelled edge (the label is on top again, its handles above
  // it) and drag its "to" handle, which lies over the label, onto Delta.
  await click(await empty()); await sleep(100);
  await click(await spotOf()); await sleep(150);
  const handle = await centre('.canvas-edge-end[data-edge-id="ab"][data-edge-end="to"]');
  check(await run(p => !!document.elementFromPoint(p.x, p.y)?.matches('.canvas-edge-end[data-edge-id="ab"][data-edge-end="to"]') && document.elementsFromPoint(p.x, p.y).some(e => e.matches('.canvas-edge-label')), handle), 'The selected edge\'s "to" handle is on top, over its label');
  await drag(handle, await centre('[data-node-id="d"]'));
  doc = JSON.parse(await read());
  const moved = doc.edges.find(e => e.id === 'ab');
  check(moved.fromNode === 'a' && moved.fromSide === 'right' && moved.toNode === 'd' && moved.label === 'follow up later', `Dragging the handle over the label reconnects the edge to Delta (${JSON.stringify(moved)})`);
  // A double-click on that handle still edits the label beneath it.
  await chord('z'); await sleep(400);
  await click(await empty()); await sleep(100);
  await click(await spotOf()); await sleep(150);
  await double(await centre('.canvas-edge-end[data-edge-id="ab"][data-edge-end="to"]')); await sleep(100);
  check(await run(() => document.activeElement?.matches('.canvas-edge-label.is-editing[data-edge-id="ab"]')) && JSON.parse(await read()).nodes.length === 4, 'Double-clicking the handle over the label edits the label and adds no card');
  await press('Escape'); await sleep(300);

  // ---- 4. The drawn dot at other zoom levels ----
  // Between zoom bands a dot is not 20px on screen (it is scaled by its band) and it
  // sits inside the card's scaled border; hover and drag follow the dot as drawn.
  for (const target of [1.831, 0.65]) {
    await click(await empty()); await sleep(100);
    await click('[aria-label="Reset zoom"]'); await sleep(400);
    const at = await centre('.canvas-edge-label[data-edge-id="ab"]');
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: at.x, y: at.y, deltaX: 0, deltaY: -300 * Math.log2(target), modifiers: 2 }); await sleep(900);
    const scale = await run(() => new DOMMatrix(getComputedStyle(document.querySelector('.canvas-world')).transform).a);
    const m = await run(() => { const r = document.querySelector('[data-node-id="a"]').getBoundingClientRect(); return { x: r.right - 3, y: r.top + r.height / 2 }; });
    await move({ x: m.x - 60, y: m.y }); await move(m); await sleep(100);
    const d = await run(() => {
      const r = document.querySelector('[data-node-id="a"] > .canvas-node-connection-point[data-side="right"]').getBoundingClientRect(), a = document.querySelector('[data-node-id="a"]').getBoundingClientRect(), l = document.querySelector('.canvas-edge-label[data-edge-id="ab"]').getBoundingClientRect();
      return { left: r.left, cy: r.top + r.height / 2, w: r.width, right: a.right, onLabel: l.left < r.left - 3 && l.right > r.right && l.top < r.top && l.bottom > r.bottom };
    });
    const tag = `at zoom ${scale.toFixed(2)} (dot ${d.w.toFixed(1)}px, centre ${(d.right - d.left - d.w / 2).toFixed(1)}px inside the card's edge)`;
    check(d.w > 0 && d.onLabel, `The label covers Alpha's right dot ${tag}`);
    const inDot = { x: d.left + 1.5, y: d.cy }, outDot = { x: d.left - 1.5, y: d.cy };
    await move(inDot); await sleep(60);
    const inShow = await shows('ab');
    await move(outDot); await sleep(60);
    const outShow = await shows('ab');
    check(inShow.hole && inShow.cursor === 'crosshair' && !outShow.hole && outShow.cursor === 'pointer', `Just inside the drawn dot the label shows it, just outside it does not, ${tag}`);
    const beforeZoomDrag = await read();
    await move(inDot); await sleep(60);
    await drag(inDot, await centre('[data-node-id="b"]'));
    doc = JSON.parse(await read());
    const made = doc.edges.find(e => !JSON.parse(beforeZoomDrag).edges.some(o => o.id === e.id));
    check(made && made.fromNode === 'a' && made.fromSide === 'right' && made.toNode === 'b', `A drag from just inside the drawn dot connects from Alpha's right side, ${tag} (${JSON.stringify(made)})`);
    await chord('z'); await sleep(400);
  }
  await click('[aria-label="Reset zoom"]'); await sleep(300);

  // ---- 5. A dot covered by another card, and two labels over one handle ----
  // Lower's right dot lies under Upper (drawn later), with a label over the spot. The
  // pointer there would reach Upper without the label, not the dot, so the label shows
  // nothing and keeps the click and the right-click.
  const stack = {
    nodes: [
      { id: 'p', type: 'text', text: 'P', x: -400, y: 0, width: 200, height: 120 },
      { id: 'q', type: 'text', text: 'Q', x: 600, y: 0, width: 200, height: 120 },
      { id: 'l', type: 'text', text: 'Lower', x: 0, y: 0, width: 200, height: 120 },
      { id: 'u', type: 'text', text: 'Upper', x: 100, y: 20, width: 300, height: 120 },
    ],
    edges: [{ id: 'pq', fromNode: 'p', fromSide: 'right', toNode: 'q', toSide: 'left', label: 'over the stack' }],
  };
  await open('PL Stack.canvas', stack, 600);
  const spot = await run(() => { const r = document.querySelector('[data-node-id="l"]').getBoundingClientRect(); return { x: r.right - 3, y: r.top + r.height / 2 }; });
  check(await run(p => {
    const stackAt = document.elementsFromPoint(p.x, p.y), label = stackAt.findIndex(e => e.matches('.canvas-edge-label')), upper = stackAt.findIndex(e => e.matches('[data-node-id="u"]')), lower = stackAt.findIndex(e => e.matches('[data-node-id="l"]'));
    return label >= 0 && label < upper && upper < lower;
  }, spot), "The label lies over Upper, which lies over Lower's right dot");
  await move({ x: spot.x - 40, y: spot.y }); await move(spot); await sleep(100);
  const stackShow = await shows('pq');
  check(!stackShow.hole && !stackShow.pointed && stackShow.cursor === 'pointer', `Over Lower's dot covered by Upper, the label shows no dot (${JSON.stringify(stackShow)})`);
  const stackSource = await read();
  await click(spot); await sleep(150);
  check(await run(() => document.querySelector('.canvas-edge-label[data-edge-id="pq"]').classList.contains('is-selected') && !document.querySelector('.canvas-node.is-selected')), 'A click there selects the edge, not Upper or Lower');
  await click(await empty()); await sleep(100);
  const stackMenu = await removeVia(spot, 'Delete');
  doc = JSON.parse(await read());
  check(!doc.edges.length && doc.nodes.length === 4, `A right-click there deletes the edge, and no card (menu: ${stackMenu.titles.join(', ')})`);
  await chord('z'); await sleep(400);
  check(await read() === stackSource, 'Undo puts the edge back');

  // Two labels on one spot (two edges between the same sides): a double-click on a
  // handle there edits the label drawn on top, not the first one in the page.
  const overlap = {
    nodes: [tight.nodes[0], tight.nodes[1]],
    edges: [
      { id: 'first', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left', label: 'first label here' },
      { id: 'second', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left', label: 'second label' },
    ],
  };
  await open('PL Overlap.canvas', overlap, 600);
  await click('[aria-label="Reset zoom"]'); await sleep(300);
  await click(await centre('.canvas-edge-label[data-edge-id="second"]')); await sleep(150);
  const end = await centre('.canvas-edge-end.is-selected[data-edge-end="to"]');
  const labelsAtEnd = await run(p => ({
    top: document.elementsFromPoint(p.x, p.y).find(e => e.closest('.canvas-edge-label'))?.closest('.canvas-edge-label').dataset.edgeId,
    first: [...document.querySelectorAll('.canvas-edge-label')].find(l => { const r = l.getBoundingClientRect(); return p.x >= r.left && p.x <= r.right && p.y >= r.top && p.y <= r.bottom; })?.dataset.edgeId,
  }), end);
  check(labelsAtEnd.top && labelsAtEnd.first && labelsAtEnd.top !== labelsAtEnd.first, `Both labels lie under the handle (top ${labelsAtEnd.top}, first in the page ${labelsAtEnd.first})`);
  await double(end); await sleep(100);
  const editing = await run(() => document.activeElement?.closest('.canvas-edge-label.is-editing')?.dataset.edgeId);
  check(editing === labelsAtEnd.top, `Double-clicking the handle edits the label on top (${editing})`);
  await press('Escape'); await sleep(300);

  // ---- 6. Hover cost on a dense board ----
  // About 1,200 cards around Alpha and Beta; 40 pointer moves over a label that covers a
  // dot, each dispatched at the element under the point and timed around the dispatch
  // (every listener runs in it).
  const dense = { nodes: [tight.nodes[0], tight.nodes[1]], edges: [tight.edges[0]] };
  for (let row = 0; row < 32; row++) for (let col = 0; col < 40; col++) {
    const x = -2500 + col * 130, y = -1100 + row * 70;
    if (x + 100 > -150 && x < 570 && y + 60 > -100 && y < 220) continue;
    dense.nodes.push({ id: `g${row}-${col}`, type: 'text', text: `Card ${row}.${col}`, x, y, width: 100, height: 60 });
  }
  await open('PL Dense.canvas', dense, 1500);
  await click('[aria-label="Reset zoom"]'); await sleep(500);
  const times = (await run(() => {
    const r = document.querySelector('[data-node-id="a"]').getBoundingClientRect(), out = [];
    if (!document.elementFromPoint(r.right - 4, r.top + r.height / 2)?.closest('.canvas-edge-label')) return [];
    for (let i = 0; i < 40; i++) {
      const x = r.right - 34 + (i % 20) * 1.5, y = r.top + r.height / 2 + (i % 3) - 1, target = document.elementFromPoint(x, y);
      const start = performance.now();
      target.dispatchEvent(new PointerEvent('pointermove', { clientX: x, clientY: y, bubbles: true, composed: true }));
      out.push(performance.now() - start);
    }
    return out;
  })).sort((x, y) => x - y);
  const mean = times.reduce((x, y) => x + y, 0) / times.length, median = times[times.length >> 1];
  console.log(`MEASURE dense hover (${times.length} moves over the label, ${dense.nodes.length} cards): mean ${mean.toFixed(2)}ms, median ${median.toFixed(2)}ms, max ${times[times.length - 1].toFixed(2)}ms`);
  check(times.length === 40 && median < 4, `Hover over a label on a dense board stays cheap (median ${median.toFixed(2)}ms)`);
  if (failed) { console.log(`${failed} failed`); process.exitCode = 1; }
});
