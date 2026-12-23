// S1208 TA: a thirteenth real-app day's fixes, with real keys, clicks and wheel against the in-memory mock vault.
//
// 1. `[[` in a Canvas text card showed almost nothing (SN finding 5): the card's editor drew the menu inside the card,
//    and the card clips its body, so only a sliver of the list showed under the card's bottom edge (and at a small
//    zoom the menu shrank with the board). Obsidian draws the suggestions over the board, whole and at full size.
//    The menu is now drawn on the page, over the board; it follows the card when the board pans, the wheel scrolls
//    it (not the board), a click on it picks a link and keeps the card in editing, and Escape still closes the menu
//    first and the card second.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, click, double, open }) => {
  const failed = [];
  const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); if (!ok) failed.push(label); };
  const until = async (test, tries = 60) => { for (let i = 0; i < tries; i++) { if (await test()) return true; await sleep(50); } return false; };
  const type = async (text) => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
    await sleep(150);
  };
  const wheel = async (p, deltaY) => { await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.x, y: p.y, deltaX: 0, deltaY }); await sleep(400); };
  const TIP = '.cm-tooltip.cm-link-suggest';
  const menuOpen = () => run((tip) => { const m = document.querySelector(tip); return !!m && m.getBoundingClientRect().top > -1000 && !!m.querySelector('li'); }, TIP);
  const editing = () => run(() => !!document.querySelector('.canvas-node.is-editing .cm-editor'));
  const cardText = () => run(() => document.querySelector('.canvas-node.is-editing .cm-content')?.innerText ?? null);
  // Which options a person can see, judged by what is drawn at each option's middle: the option itself, not the card
  // or the board over it (a clipped option is not hit).
  const shownOptions = () => run((tip) => [...document.querySelectorAll(`${tip} li`)].map((li) => {
    const r = li.getBoundingClientRect();
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight ? document.elementFromPoint(x, y) : null;
    return { label: li.querySelector('.cm-completionLabel')?.textContent ?? '', shown: !!hit && li.contains(hit), x, y };
  }), TIP);

  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('TA/Grove launch.md', 'The launch.\n');
    await api.createNote('TA/Grove launch plan.md', 'The plan.\n');
    for (let i = 1; i <= 8; i++) await api.createNote(`TA/Grove launch sync ${i}.md`, `Sync ${i}.\n`);
  });
  // A new text card's own size (250 by 60), as a double-click on the board makes it.
  await open('TA/Board.canvas', { nodes: [{ id: 'a', type: 'text', x: 0, y: 0, width: 250, height: 60, text: '' }], edges: [] }, 600);
  await double('.canvas-node');
  check(await until(editing, 100), 'a double-click opens the card\'s editor');
  await sleep(300);
  await type('Sprint idea: [[Grove la');
  check(await until(menuOpen, 100), 'typing [[ opens the link menu');
  await sleep(400);

  const opts = await shownOptions();
  const shown = opts.filter((o) => o.shown);
  console.log('options', opts.length, 'shown', shown.length, JSON.stringify(shown.map((o) => o.label)));
  check(shown.length >= 5, `the menu shows whole over the board, not clipped by the small card (${shown.length} of ${opts.length} options can be seen)`);
  check(await run((tip) => !document.querySelector(tip)?.closest('.canvas-node'), TIP), 'the menu is not drawn inside the card');
  const scale = await run((tip) => { const m = document.querySelector(tip); return m.getBoundingClientRect().width / m.offsetWidth; }, TIP);
  check(Math.abs(scale - 1) < 0.01, `the menu is drawn at full size, not with the board's zoom (${scale})`);

  // The board pans under the wheel; the menu goes with the card.
  const where = () => run((tip) => ({ card: document.querySelector('.canvas-node.is-editing').getBoundingClientRect().top, menu: document.querySelector(tip)?.getBoundingClientRect().top ?? null }), TIP);
  const before = await where();
  const board = await run(() => { const r = document.querySelector('.canvas-view').getBoundingClientRect(); return { x: r.left + 40, y: r.top + 40 }; });
  await wheel(board, 80);
  await sleep(300);
  const after = await where();
  const cardMoved = after.card - before.card, menuMoved = after.menu == null ? null : after.menu - before.menu;
  check(Math.abs(cardMoved) > 20 && menuMoved != null && Math.abs(menuMoved - cardMoved) < 2, `a pan moves the card and the menu together (card ${cardMoved.toFixed(1)}px, menu ${menuMoved?.toFixed(1)}px)`);

  // The wheel over the menu scrolls its list, not the board.
  const listTop = () => run((tip) => document.querySelector(`${tip} > ul`)?.scrollTop ?? -1, TIP);
  const cardTop = () => run(() => document.querySelector('.canvas-node.is-editing').getBoundingClientRect().top);
  const [list0, card0] = [await listTop(), await cardTop()];
  const first = (await shownOptions()).find((o) => o.shown);
  if (first) await wheel({ x: first.x, y: first.y }, 120);
  const [list1, card1] = [await listTop(), await cardTop()];
  check(!!first && list1 > list0 && Math.abs(card1 - card0) < 1, `the wheel over the menu scrolls the list (${list0} → ${list1}) and leaves the board (card ${card0.toFixed(1)} → ${card1.toFixed(1)})`);

  // A click on an option picks it, and the card stays in editing.
  const pick = (await shownOptions()).filter((o) => o.shown)[1];
  if (pick) {
    await click({ x: pick.x, y: pick.y });
    await sleep(400);
  }
  const text = await cardText();
  check(!!pick && await editing() && !!text?.includes(pick.label), `a click on an option links it and the card stays in editing (${JSON.stringify({ pick: pick?.label, text })})`);
  check(!(await menuOpen()), 'the menu closed after the pick');

  // Escape: the first closes the menu, the second ends the card's editing.
  await press('End');
  await type(' [[Grove');
  check(await until(menuOpen, 100), 'the menu opens again');
  await press('Escape');
  await sleep(300);
  check(!(await menuOpen()) && await editing(), 'the first Escape closes the menu and the card stays in editing');
  await press('Escape');
  await sleep(300);
  check(!(await editing()), 'the second Escape ends the card\'s editing');
  check(await run(() => !document.querySelector('.canvas-card-menus')), 'nothing of the menu is left on the page');
  await sleep(1200);
  const saved = await run(async () => JSON.parse(await (await import('/src/api.ts')).api.readNote('TA/Board.canvas')).nodes[0].text);
  check(!!pick && saved.startsWith(`Sprint idea: [[${pick.label}]]`), `the card is saved with the link in JSON Canvas (${JSON.stringify(saved)})`);

  // 2. A long name in a narrow split's `[[` menu was cut at the menu's edge, with nothing to show more of it, so
  //    "2026-11-11 Grove launch sync 40" and "… sync 90" looked alike (SN finding 7). Obsidian wraps such a row onto a
  //    second line; so does Grove now. Every option's name lies inside its row.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    for (const n of [40, 90]) await api.createNote(`TA/2026-11-11 Grove launch sync ${n}.md`, `Sync ${n}.\n`);
  });
  await send('Emulation.setDeviceMetricsOverride', { width: 760, height: 1000, deviceScaleFactor: 1, mobile: false });
  await open('TA/Narrow.md', 'A note in a narrow split.\n', 300);
  await run(() => { ws.setMode('live'); ws.split(ws.active, 'right'); });
  await sleep(600);
  await run(() => { ws.view.focus(); ws.view.dispatch({ selection: { anchor: ws.view.state.doc.length } }); });
  await type('[[2026-11-11 Grove');
  check(await until(menuOpen, 100), 'the menu opens in the narrow split');
  await sleep(400);
  const rows = await run((tip) => {
    const menu = document.querySelector(tip), m = menu.getBoundingClientRect();
    const leaf = menu.closest('.workspace-leaf').getBoundingClientRect();
    return {
      pane: Math.round(leaf.width), menu: Math.round(m.width),
      rows: [...menu.querySelectorAll('li')].map((li) => {
        const label = li.querySelector('.cm-completionLabel'), l = label.getBoundingClientRect(), r = li.getBoundingClientRect();
        return { text: label.textContent, inside: l.right <= r.right + 0.5 && l.right <= m.right + 0.5, whole: label.scrollWidth <= label.clientWidth + 1, lines: Math.round(l.height / 19.5) };
      }),
    };
  }, TIP);
  console.log('narrow menu', JSON.stringify(rows));
  const syncs = rows.rows.filter((r) => /sync (40|90)$/.test(r.text));
  check(rows.pane < 400 && syncs.length === 2, `the split is narrow (${rows.pane}px) and lists both sync notes`);
  check(rows.rows.every((r) => r.inside && r.whole), `every name lies whole inside its row (${JSON.stringify(rows.rows.filter((r) => !r.inside || !r.whole).map((r) => r.text))} cut)`);
  check(syncs.every((r) => r.lines >= 2), `a name longer than the menu wraps onto a second line, as in Obsidian (${JSON.stringify(syncs.map((r) => r.lines))} lines)`);
  await press('Escape');

  // 3. Both together, at a zoom (review r1): the card's menu is not zoomed, but its width limit was still worked out
  //    in the card's zoomed pixels, twice the pane at 0.5x (the menu ran past the pane) and half of it at 2x (names
  //    wrapped for nothing). At any zoom it is as wide as the pane allows, lies inside it, and starts at its brackets.
  const world = () => run(() => new DOMMatrix(getComputedStyle(document.querySelector('.canvas-world')).transform).a);
  // Where the query starts (just after `[[`), where the caret's line is, the menu and the pane, in window pixels.
  const place = () => run((tip) => {
    const node = document.querySelector('.canvas-node.is-editing');
    const walker = document.createTreeWalker(node.querySelector('.cm-content'), NodeFilter.SHOW_TEXT);
    let at = null;
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const i = n.data.lastIndexOf('[[');
      if (i >= 0) { const range = document.createRange(); range.setStart(n, i); range.setEnd(n, i + 2); at = range.getBoundingClientRect(); }
    }
    const m = document.querySelector(tip).getBoundingClientRect(), p = node.closest('.workspace-leaf').getBoundingClientRect();
    return { from: at.right, lineTop: at.top, lineBottom: at.bottom, left: m.left, right: m.right, top: m.top, bottom: m.bottom, width: m.width, paneLeft: p.left, paneRight: p.right };
  }, TIP);
  // Ctrl+wheel at the brackets, with the menu open: they stay where they are and the board zooms around them.
  const zoomTo = async (scale) => {
    const p = await place(), deltaY = -300 * Math.log2(scale / await world());
    await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: p.from, y: (p.lineTop + p.lineBottom) / 2, deltaX: 0, deltaY, modifiers: 2 });
    await until(async () => Math.abs(await world() - scale) < 0.005);
    await sleep(400);
  };
  const zoomed = async (label, scale) => {
    const path = `TA/Zoom ${label} ${scale}.canvas`;
    await open(path, { nodes: [{ id: 'z', type: 'text', x: 0, y: 0, width: 250, height: 60, text: '' }], edges: [] }, 600);
    await double('.canvas-node');
    await until(editing, 100);
    await sleep(300);
    await type('[[2026-11-11');
    check(await until(menuOpen, 100), `${label}: the menu opens`);
    await sleep(300);
    await zoomTo(1);
    const one = await place();
    await zoomTo(scale);
    const at = await world(), p = await place(), n = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v)])));
    check(Math.abs(at - scale) < 0.01, `${label}: the board zoomed to ${scale}x with the menu open (${at.toFixed(3)})`);
    check(p.left >= p.paneLeft - 1 && p.right <= p.paneRight + 1, `${label}, ${scale}x: both edges of the menu lie inside the pane (${n(p)})`);
    check(Math.abs(p.width - one.width) <= 1, `${label}, ${scale}x: the menu is as wide as at 1x (${Math.round(one.width)}px, now ${Math.round(p.width)}px)`);
    // At the brackets, or as near as the pane's right edge lets it be; on the line below them or above.
    const want = Math.max(p.paneLeft, Math.min(p.from, p.paneRight - p.width - 2));
    const gap = Math.min(Math.abs(p.top - p.lineBottom), Math.abs(p.lineTop - p.bottom));
    check(Math.abs(p.left - want) <= 1.5 && gap <= 8, `${label}, ${scale}x: the menu is at its brackets (left ${p.left.toFixed(1)}, wanted ${want.toFixed(1)}; ${gap.toFixed(1)}px from the line)`);
    const seen = (await shownOptions()).filter((o) => o.shown), option = seen.find((o) => /sync 90$/.test(o.label));
    if (option) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: option.x, y: option.y });
    await sleep(150);
    const hovered = await run((tip) => document.querySelector(`${tip} li:hover .cm-completionLabel`)?.textContent ?? null, TIP);
    check(!!option && hovered === option.label && await menuOpen() && await editing(), `${label}, ${scale}x: the pointer reaches an option and the menu stays (${JSON.stringify(hovered)})`);
    if (option) await click({ x: option.x, y: option.y });
    await sleep(300);
    check(await editing() && !(await menuOpen()), `${label}, ${scale}x: a click on it closes the menu and keeps the card in editing`);
    await press('Escape');
    await sleep(1200);
    const text = await run(async (path) => JSON.parse(await (await import('/src/api.ts')).api.readNote(path)).nodes[0].text, path);
    check(text === '[[2026-11-11 Grove launch sync 90]]', `${label}, ${scale}x: the link is saved (${JSON.stringify(text)})`);
  };
  for (const scale of [0.5, 2]) await zoomed('narrow split', scale);
  await send('Emulation.setDeviceMetricsOverride', { width: 2000, height: 1000, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  for (const scale of [0.5, 2]) await zoomed('wide split', scale);

  if (failed.length) throw new Error(`${failed.length} check(s) failed:\n${failed.join('\n')}`);
});
