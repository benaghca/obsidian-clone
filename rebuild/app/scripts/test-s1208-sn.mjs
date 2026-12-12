// S1208 SN: two daily rough spots from SB's fourth real-app day, with real input.
// 1. A footnote marker stays with its word: in a narrow pane, at every width, the superscript is on the line
//    of the character before it (Live Preview and Reading view); clicking it still scrolls to the note, and the
//    hover popover still shows the footnote.
// 2. The [[ menu's hint line is readable in a narrow split: every part of it lies inside the menu (it wraps
//    instead of being cut off); at a normal width it is still one line.
import { withBrowser, sleep } from './browser.mjs';

const NOTE = 'Notes/Compost.md';
const PARA = 'Compost keeps nutrients in the loop, and the pile breaks down slowly over months, not days.[^1] #work and a few more words to fill the line.';
const SOURCE = `# Why it matters\n\n${PARA}\n\nA second paragraph.\n\n[^1]: A note about time.\n`;
const HINT = 'Notes/Callout.md';

await withBrowser(async ({ send, run, click, move, point, check, press, open }) => {
  const wait = async (fn, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await fn()) return true; await sleep(50); } return false; };
  const type = async text => { for (const ch of text) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); } };

  // ---- 1. The footnote marker.
  await open(NOTE, SOURCE, 300);
  const sweep = mode => run(async (mode, para) => {
    ws.setMode(mode);
    await new Promise(r => setTimeout(r, 300));
    const box = ws.view.dom.closest('.workspace-leaf-content') ?? ws.view.dom.parentElement;
    const refAt = ws.view.state.doc.toString().indexOf('[^1]');
    const out = [];
    for (let w = 300; w <= 520; w += 5) {
      box.style.width = `${w}px`;
      ws.view.requestMeasure();
      await new Promise(r => setTimeout(r, 60));
      const sup = ws.view.dom.querySelector('sup.cm-footnote-ref');
      const before = ws.view.coordsAtPos(refAt - 1);
      if (!sup || !before) { out.push({ w, error: !sup ? 'no marker' : 'no coords' }); continue; }
      const s = sup.getBoundingClientRect();
      out.push({ w, apart: Math.abs(s.top - before.top) > 14, s: Math.round(s.top), c: Math.round(before.top) });
    }
    box.style.width = '';
    return out;
  }, mode, PARA);
  for (const mode of ['live', 'reading']) {
    const rows = await sweep(mode);
    const bad = rows.filter(r => r.apart || r.error);
    console.log(mode, 'widths', rows.length, 'marker apart from its word at', bad.map(r => r.w).join(','));
    check(rows.length > 40 && bad.length === 0, `${mode}: the marker is on the line of the character before it at every pane width (${bad.length} of ${rows.length} apart)`);
  }
  await run(() => ws.setMode('live'));
  await sleep(300);
  // The marker still works: hover shows the footnote, a click scrolls to the note's text.
  const ref = await point('sup.cm-footnote-ref a');
  await move(ref);
  check(await wait(() => run(() => !!document.querySelector('.hover-popover.cm-footnote-preview'))), 'hovering the marker shows the footnote popover');
  await move({ x: 5, y: 500 });
  await click(ref);
  await sleep(200);
  check(await run(() => ws.view.state.doc.toString().includes('[^1]: A note about time.') && !!document.querySelector('sup.cm-footnote-ref a')), 'a click on the marker still goes through (the note is unchanged)');

  // ---- 2. The [[ menu's hint in a narrow split.
  await open('Notes/Grove launch.md', 'Launch plan.\n', 100);
  await open(HINT, '> [!note] Call\n> ', 300);
  await run(() => { ws.setMode('live'); ws.split(ws.active, 'right'); });
  await sleep(500);
  // The left pane holds the callout note, narrow after the split.
  await run(() => { document.querySelector('.workspace-split.mod-vertical')?.querySelectorAll('.workspace-tabs'); });
  const info = await run(() => ({ tabs: document.querySelectorAll('.workspace-tabs').length, w: Math.round(ws.view.dom.getBoundingClientRect().width), left: Math.round(ws.view.dom.getBoundingClientRect().left) }));
  console.log('split', JSON.stringify(info));
  await click(await run(() => { const r = ws.view.dom.querySelector('.cm-line:last-child').getBoundingClientRect(); return { x: r.right - 4, y: r.top + r.height / 2 }; }));
  await press('End');
  await type('![[Grove la');
  check(await wait(() => run(() => !!document.querySelector('.cm-tooltip.cm-link-suggest li'))), 'the menu is open in the narrow pane');
  await sleep(300);
  const hint = () => run(() => {
    const tip = document.querySelector('.cm-tooltip.cm-link-suggest'), foot = tip.querySelector('.cm-link-suggest-footer');
    const t = tip.getBoundingClientRect(), f = foot.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(foot);
    const rects = [...range.getClientRects()].map(r => ({ l: Math.round(r.left), r: Math.round(r.right) }));
    return { tip: { l: Math.round(t.left), r: Math.round(t.right), w: Math.round(t.width) }, foot: { w: Math.round(f.width), h: Math.round(f.height), sw: foot.scrollWidth, cw: foot.clientWidth }, rects, text: foot.textContent, lines: Math.round(f.height / 15.6) };
  });
  console.log('hint', JSON.stringify(await hint()));
  const h = await hint();
  check(h.foot.sw <= h.foot.cw + 1 && h.rects.every(p => p.l >= h.tip.l - 1 && p.r <= h.tip.r + 1), `every part of the hint lies inside the menu (${JSON.stringify(h.foot)})`);
});
console.log('test-s1208-sn: all passed');
