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

  // A run of Han characters has a break between any two: only the character beside the marker stays with it, so the
  // line still wraps and nothing runs past the editor. An emoji beside the marker is kept whole.
  const HAN = '这是一个很长的中文句子用来检查标记的换行行为这是一个很长的中文句子用来检查标记的换行行为这里是结尾。';
  await open('Notes/Han.md', `# 汉字\n\n${HAN}[^1]后面还有更多的汉字内容继续写下去直到行尾结束了吧。\n\n[^1]: 脚注。\n`, 300);
  for (const mode of ['live', 'reading']) {
    const rows = await run(async mode => {
      ws.setMode(mode);
      await new Promise(r => setTimeout(r, 300));
      const box = ws.view.dom, out = [];
      for (let w = 200; w <= 420; w += 4) {
        box.style.width = `${w}px`;
        ws.view.requestMeasure();
        await new Promise(r => setTimeout(r, 60));
        const keep = ws.view.dom.querySelector('.cm-footnote-keep'), sup = ws.view.dom.querySelector('sup.cm-footnote-ref');
        const content = ws.view.contentDOM.getBoundingClientRect(), k = keep.getBoundingClientRect(), before = ws.view.coordsAtPos(ws.view.state.doc.toString().indexOf('[^1]') - 1);
        out.push({ w, over: k.right > content.right + 1, apart: Math.abs(sup.getBoundingClientRect().top - before.top) > 14, chars: keep.textContent.length });
      }
      box.style.width = '';
      return out;
    }, mode);
    const over = rows.filter(r => r.over), apart = rows.filter(r => r.apart);
    check(over.length === 0 && apart.length === 0 && rows.every(r => r.chars <= 8), `${mode}: in Han text the marker stays on its character's line and nothing runs past the editor (${over.length} over, ${apart.length} apart, at most ${Math.max(...rows.map(r => r.chars))} characters kept)`);
  }
  await run(() => ws.setMode('live'));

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
  // The menu's first frames, from the key that opens it: when it first shows, and whether it is already where it stays.
  const timed = async label => {
    await type('![');
    await sleep(100);
    await run(() => {
      const rec = window.menuFrames = { key: 0, frames: [] };
      const loop = () => {
        const tip = document.querySelector('.cm-tooltip.cm-link-suggest');
        if (tip?.querySelector('li')) { const r = tip.getBoundingClientRect(); rec.frames.push({ t: performance.now(), l: r.left, top: r.top, w: r.width, h: r.height }); }
        if (performance.now() - rec.key < 600 || !rec.key) requestAnimationFrame(loop);
      };
      document.addEventListener('keydown', () => { rec.key = performance.now(); }, { capture: true, once: true });
      requestAnimationFrame(loop);
    });
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: '[', text: '[' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: '[' });
    await sleep(700);
    const rec = await run(() => window.menuFrames);
    const shown = rec.frames.filter(f => f.top > -1000);
    const first = shown[0], last = shown[shown.length - 1];
    check(!!first && first.t - rec.key < 250, `${label}: the menu shows ${first ? Math.round(first.t - rec.key) : 'never'} ms after its key`);
    check(!!first && ['l', 'top', 'w', 'h'].every(k => Math.abs(first[k] - last[k]) <= 1), `${label}: it is drawn where it stays in the first frame it shows (${JSON.stringify(first)} then ${JSON.stringify(last)})`);
    await type('Grove la');
  };
  const open2 = async label => {
    await endOfNote();
    await timed(label);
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
  // A pane narrower than the menu's old 160px floor: the menu is as wide as the room there is, and a hint wider than that
  // wraps inside. (The same room in a scaled editor is the unit test in menuShift.test.ts.)
  const tiny = async (label, width) => {
    await run(w => { const leaf = ws.view.dom.closest('.workspace-leaf'); leaf.style.flex = 'none'; leaf.style.width = `${w}px`; }, width);
    await sleep(300);
    await run(() => { ws.view.dispatch({ selection: { anchor: ws.view.state.doc.length } }); });
    const at = await open2(label);
    console.log(label, JSON.stringify(at));
    check(at.tip.l >= at.leaf.l - 1 && at.tip.r <= at.leaf.r + 1, `${label}: the menu lies inside its pane (${at.tip.l}-${at.tip.r} in ${at.leaf.l}-${at.leaf.r})`);
    check(at.rects.every(p => p.l >= at.tip.l - 1 && p.r <= at.tip.r + 1), `${label}: every part of the hint is inside the menu, on ${at.lines} lines`);
    await press('Escape');
    await run(() => { const leaf = ws.view.dom.closest('.workspace-leaf'); leaf.style.flex = ''; leaf.style.width = ''; });
  };
  await tiny('in a 150px pane', 150);
  // Panes of a few dozen pixels (a 150px pane at 3x or 4x has about this room): the footer's padding gives way to the
  // text and long words break. A pane this narrow may leave no room for a menu at all; every width that opens one is held
  // to the same rule, and at least one must.
  let opened = 0;
  const openedAt = new Set();
  for (const width of [56, 52, 48, 44]) {
    await run(w => { const leaf = ws.view.dom.closest('.workspace-leaf'); leaf.style.flex = 'none'; leaf.style.width = `${w}px`; }, width);
    await sleep(300);
    await run(() => { ws.view.dispatch({ selection: { anchor: ws.view.state.doc.length } }); });
    await endOfNote();
    await type('![[Grove la');
    if (await wait(() => run(() => !!document.querySelector('.cm-tooltip.cm-link-suggest li')), 1500)) {
      await sleep(300);
      const at = await hint();
      opened++;
      openedAt.add(width);
      console.log(`${width}px`, JSON.stringify(at));
      check(at.tip.l >= at.leaf.l - 1 && at.tip.r <= at.leaf.r + 1 && at.rects.every(p => p.l >= at.tip.l - 1 && p.r <= at.tip.r + 1), `in a ${width}px pane: the menu lies inside its pane and every part of the hint is inside the menu (${at.tip.w}px wide, ${at.lines} lines)`);
    }
    await press('Escape');
    await run(() => { const leaf = ws.view.dom.closest('.workspace-leaf'); leaf.style.flex = ''; leaf.style.width = ''; });
  }
  check(opened >= 1, `a menu opened in ${opened} of the tiny panes`);
  check(openedAt.has(56), `a menu opened in the 56px pane, which it does on both revisions (it opened in: ${[...openedAt].join(', ')})`);
  // The same pane with the heading menus: a note with no headings shows the muted "Heading" row, a note with headings
  // shows the "to accept" line. Neither may be wider than the pane.
  await run(() => { const leaf = ws.view.dom.closest('.workspace-leaf'); leaf.style.flex = 'none'; leaf.style.width = '56px'; });
  for (const [path, text, label] of [['Notes/NoHeads.md', 'plain\n', 'a note with no headings'], ['Notes/Heads.md', '# One\n\n## Two\n\ntext\n', 'a note with headings']]) {
    await open(path, text, 300);
    await run(() => { ws.setMode('live'); const leaf = ws.view.dom.closest('.workspace-leaf'); leaf.style.flex = 'none'; leaf.style.width = '56px'; });
    await sleep(300);
    await endOfNote();
    await type('[[#');
    check(await wait(() => run(() => !!document.querySelector('.cm-tooltip.cm-link-suggest li'))), `in a 56px pane, [[# in ${label} opens a menu`);
    await sleep(300);
    const at = await run(() => {
      const tip = document.querySelector('.cm-tooltip.cm-link-suggest'), leaf = tip.closest('.workspace-leaf').getBoundingClientRect(), t = tip.getBoundingClientRect();
      return {
        l: Math.round(t.left), r: Math.round(t.right), leafL: Math.round(leaf.left), leafR: Math.round(leaf.right), over: tip.scrollWidth - tip.clientWidth,
        empty: !!tip.querySelector('li.is-empty'), emptyLabel: tip.querySelector('li.is-empty .cm-completionLabel')?.textContent ?? null, headings: [...tip.querySelectorAll('li.mod-link-heading:not(.is-empty) .cm-completionLabel')].map(e => e.textContent),
        accept: getComputedStyle(tip, '::after').content,
      };
    });
    console.log(label, JSON.stringify(at));
    if (path.endsWith('NoHeads.md')) check(at.empty && at.emptyLabel === 'Heading' && at.headings.length === 0, `${label}: the menu is the muted "Heading" row (${JSON.stringify(at.emptyLabel)}, ${JSON.stringify(at.headings)})`);
    else check(!at.empty && at.headings.join() === 'One,Two', `${label}: the menu lists its headings (${at.headings.join()})`);
    check(at.accept.includes('to accept'), `${label}: the accept hint is generated (${at.accept})`);
    check(at.l >= at.leafL - 1 && at.r <= at.leafR + 1 && at.over <= 1, `${label}: the menu lies inside its pane and its content does not run past it (${at.l}-${at.r} in ${at.leafL}-${at.leafR}, ${at.over}px over)`);
    await press('Escape');
  }
  await run(() => { const leaf = ws.view.dom.closest('.workspace-leaf'); leaf.style.flex = ''; leaf.style.width = ''; });

  // The pane's width cap belongs to the link menu: open one in a 150px pane, end it, widen the pane, then open TeX completion
  // (the same menu class, no bracket query): it is not held to the old cap.
  await open('Notes/Math.md', 'x\n', 300);
  await run(() => { ws.setMode('live'); const leaf = ws.view.dom.closest('.workspace-leaf'); leaf.style.flex = 'none'; leaf.style.width = '150px'; });
  await sleep(300);
  await endOfNote();
  await type('[[Gro');
  check(await wait(() => run(() => !!document.querySelector('.cm-tooltip.cm-link-suggest li'))), 'a link menu opens in the 150px pane');
  const cap = () => run(() => getComputedStyle(ws.view.dom.closest('.workspace-leaf')).getPropertyValue('--link-menu-room'));
  check(await wait(async () => (await cap()).trim() === '142px'), `the pane carries the link menu's 142px width cap while it is open (${await cap()})`);
  await press('Escape');
  check(await wait(async () => (await cap()).trim() === ''), 'the cap is gone as soon as the menu is dismissed, with the query text still in the note');
  await press('End');
  for (let i = 0; i < 7; i++) await press('Backspace');
  await sleep(300);
    await run(() => { const leaf = ws.view.dom.closest('.workspace-leaf'); leaf.style.flex = ''; leaf.style.width = ''; });
  await sleep(300);
  await endOfNote();
  await type(' $\\fr');
  check(await wait(() => run(() => !!document.querySelector('.cm-tooltip.cm-math-suggest li'))), 'TeX completion opens in the widened pane');
  const tex = await run(() => { const tip = document.querySelector('.cm-tooltip.cm-math-suggest'); return { w: Math.round(tip.getBoundingClientRect().width), max: getComputedStyle(tip).maxWidth }; });
  check(tex.w > 150 && parseFloat(tex.max) >= 400, `and its list is not held to the old cap (${tex.w}px wide, max-width ${tex.max})`);
  await press('Escape');
});
console.log('test-s1208-sn: all passed');
