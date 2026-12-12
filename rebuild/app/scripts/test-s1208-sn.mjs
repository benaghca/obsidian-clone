// S1208 SN: two daily rough spots from SB's fourth real-app day, with real input.
// 1. A footnote marker stays with its word: in a narrow pane, at every width, the superscript is on the line
//    of the character before it (Live Preview and Reading view); clicking it still scrolls to the note, and the
//    hover popover still shows the footnote.
// 2. The [[ menu's hint line is readable in a narrow split: every part of it lies inside the menu (it wraps
//    instead of being cut off); at a normal width it is still one line.
import { withBrowser, sleep } from './browser.mjs';

const NOTE = 'Notes/Compost.md';
const PARA = 'Compost keeps nutrients in the loop, and the pile breaks down slowly over months, not days.[^1] #work and a few more words to fill the line.';
const FILLER = Array.from({ length: 60 }, (_, i) => `Filler line ${i + 1}.`).join('\n\n');
const SOURCE = `# Why it matters\n\n${PARA}\n\n${FILLER}\n\n[^1]: A note about time.\n`;
const HINT = 'Notes/Callout.md';

await withBrowser(async ({ send, run, click, move, point, check, press, open }) => {
  const wait = async (fn, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await fn()) return true; await sleep(50); } return false; };
  const type = async text => { for (const ch of text) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); } };

  // ---- 1. The footnote marker.
  await open(NOTE, SOURCE, 300);
  const sweep = mode => run(async (mode, para) => {
    ws.setMode(mode);
    await new Promise(r => setTimeout(r, 300));
    const box = ws.view.dom;
    const refAt = ws.view.state.doc.toString().indexOf('[^1]');
    const out = [];
    for (let w = 300; w <= 520; w += 2) {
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
    check(rows.length > 100 && bad.length === 0, `${mode}: the marker is on the line of the character before it at every pane width (${bad.length} of ${rows.length} apart)`);
  }
  // The marker still works: Ctrl+hover shows the footnote (Live Preview needs the modifier, as before), and a click in
  // Reading view scrolls to it.
  await run(() => ws.setMode('live'));
  await sleep(300);
  const ref = await point('sup.cm-footnote-ref a');
  await move(ref);
  await sleep(450);
  check(await run(() => document.querySelectorAll('.hover-popover').length) === 0, 'a plain hover on the marker opens no popover in Live Preview');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: ref.x + 1, y: ref.y, modifiers: 2 });
  check(await wait(() => run(() => !!document.querySelector('.hover-popover.cm-footnote-preview')?.textContent.includes('A note about time.'))), 'hovering the marker with Ctrl shows the footnote popover, with its text');
  await move({ x: 5, y: 500 });
  check(await wait(() => run(() => !document.querySelector('.hover-popover'))), 'the popover closes when the pointer leaves');
  await run(() => ws.setMode('reading'));
  await sleep(300);
  const readRef = await point('sup.cm-footnote-ref a');
  await move({ x: readRef.x - 20, y: readRef.y - 20 });
  await move(readRef);
  check(await wait(() => run(() => !!document.querySelector('.hover-popover.cm-footnote-preview')?.textContent.includes('A note about time.'))), 'in Reading view a plain hover on the marker shows the footnote popover, with its text');
  await move({ x: 5, y: 500 });
  await wait(() => run(() => !document.querySelector('.hover-popover')));
  await click(await point('sup.cm-footnote-ref a'));
  const scrolled = () => run(() => { for (let el = ws.view.dom; el; el = el.parentElement) if (el.scrollTop > 200) return true; return false; });
  check(await wait(scrolled), 'a click on the marker in Reading view scrolls to the footnote');
  await run(() => ws.setMode('live'));
  await sleep(300);

  // ---- 2. The [[ menu's hint in a narrow split.
  await open('Notes/Grove launch.md', 'Launch plan.\n', 100);
  await open(HINT, '> [!note] Call\n> ', 300);
  await run(() => { ws.setMode('live'); });
  const endOfNote = async () => {
    await click(await run(() => { const r = ws.view.dom.querySelector('.cm-line:last-child').getBoundingClientRect(); return { x: r.right - 4, y: r.top + r.height / 2 }; }));
    await press('End');
  };
  const hint = () => run(() => {
    const tip = document.querySelector('.cm-tooltip.cm-link-suggest'), foot = tip.querySelector('.cm-link-suggest-footer');
    const leaf = tip.closest('.workspace-leaf').getBoundingClientRect(), t = tip.getBoundingClientRect(), f = foot.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(foot);
    const rects = [...range.getClientRects()].map(r => ({ l: Math.round(r.left), r: Math.round(r.right) }));
    const cs = getComputedStyle(tip);
    return {
      leaf: { l: Math.round(leaf.left), r: Math.round(leaf.right) }, tip: { l: Math.round(t.left), r: Math.round(t.right), w: Math.round(t.width) },
      lines: Math.round((f.height - 17) / 15.6), rects, instant: cs.transitionDuration === '0s' && cs.animationName === 'none', text: foot.textContent,
    };
  });
  const open2 = async label => {
    await endOfNote();
    await type('![[Grove la');
    check(await wait(() => run(() => !!document.querySelector('.cm-tooltip.cm-link-suggest li'))), `${label}: the menu is open`);
    await sleep(300);
    return hint();
  };
  // A normal width: one line, and the menu as wide as before.
  const wide = await open2('in a single pane');
  console.log('wide', JSON.stringify(wide));
  check(wide.lines === 1 && wide.tip.w <= 481 && wide.rects.every(p => p.l >= wide.tip.l && p.r <= wide.tip.r) && wide.instant, `at a normal width the hint is one line inside the menu (${wide.lines} line, ${wide.tip.w}px wide)`);
  check(/Type # to link heading\s+Type \^ to link blocks\s+Type \| to change display text/.test(wide.text), `and it reads as before (${wide.text})`);
  await press('Escape');
  // Split right in a narrow window: the pane is narrower than the hint.
  await send('Emulation.setDeviceMetricsOverride', { width: 760, height: 1000, deviceScaleFactor: 1, mobile: false });
  await open('Notes/Callout 2.md', '> [!note] Call\n> ', 300);
  await run(() => { ws.setMode('live'); ws.split(ws.active, 'right'); });
  await sleep(600);
  await run(() => { ws.view.dispatch({ selection: { anchor: ws.view.state.doc.length } }); });
  const narrow = await open2('in a narrow split');
  console.log('narrow', JSON.stringify(narrow));
  check(narrow.tip.l >= narrow.leaf.l - 1 && narrow.tip.r <= narrow.leaf.r + 1, `the menu lies inside its pane (${narrow.tip.l}-${narrow.tip.r} in ${narrow.leaf.l}-${narrow.leaf.r})`);
  check(narrow.lines >= 2 && narrow.rects.every(p => p.l >= narrow.tip.l - 1 && p.r <= narrow.tip.r + 1), `every part of the hint is inside the menu, on ${narrow.lines} lines`);
  check(narrow.instant, 'the menu has no transition or animation');
  await press('Escape');
});
console.log('test-s1208-sn: all passed');
