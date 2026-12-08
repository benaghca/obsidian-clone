// Reading view: Obsidian's rhythm (blocks 16px apart however many blank lines, 40px above a
// heading), the same sizes as Live Preview (H1, an embedded note), CodeMirror's heights equal to
// what is drawn; and Ctrl+E between Live Preview and Reading view keeps the block at the top of
// the pane where it was, on the frame of the toggle and after: real key presses, the pane
// scrolled to blocks whose height differs between the views, in both directions and with the
// caret in or out of the editor. Native input against the mock vault.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';
import { SPECIMEN } from './reading-specimen.mjs';

await withBrowser(async ({ send, run, chord, open, check }) => {
  await open('Spacing.md', SPECIMEN, 400);
  const lineOf = text => SPECIMEN.split('\n').findIndex(l => l.trim() === text) + 1;

  // ---- rhythm. Each block's box (top, bottom, where its text starts), as drawn.
  const boxes = () => run(() => {
    const v = ws.view, out = {};
    for (let n = 1; n <= v.state.doc.lines; n++) {
      const node = v.domAtPos(v.state.doc.line(n).from).node;
      const el = (node.nodeType === 1 ? node : node.parentElement)?.closest('.cm-content > *');
      if (!el) continue;
      const r = el.getBoundingClientRect(), s = getComputedStyle(el);
      out[n] = { top: r.top, bottom: r.bottom, text: r.top + parseFloat(s.paddingTop), size: s.fontSize };
    }
    return out;
  });
  // The embed and the line it sits on (in Reading view the line's text span once wrapped the embed too).
  const embedHeight = () => run(() => [document.querySelector('.cm-content .markdown-embed'), document.querySelector('.cm-content > :has(.markdown-embed)')].map(el => Math.round(el.getBoundingClientRect().height)).join('/'));
  // A window tall enough for CodeMirror to draw the whole note.
  const tall = h => send('Emulation.setDeviceMetricsOverride', { width: 1280, height: h, deviceScaleFactor: 1, mobile: false });
  await tall(3600);
  await run(() => { ws.setMode('live'); ws.view.contentDOM.blur(); });
  await sleep(300);
  const live = await boxes(), liveEmbed = await embedHeight();
  await run(() => ws.setMode('reading'));
  await sleep(300);
  const read = await boxes(), readEmbed = await embedHeight();
  const gap = (a, b) => Math.round(read[lineOf(b)].text - read[lineOf(a)].bottom);
  // Within 2px: a list line's own 1.2px padding sits inside the gap.
  const near = (got, want) => Math.abs(got - want) <= 2;
  const p1 = 'A first paragraph of ordinary prose that runs long enough to wrap across the readable line length, so line height shows as well as the gaps between blocks.';
  const p2 = SPECIMEN.split('\n').find(l => l.startsWith('A second paragraph'));
  check(near(gap(p1, p2), 16), `Reading: paragraphs 16px apart (${gap(p1, p2)})`);
  check(near(gap(p2, '## Heading two'), 40), `Reading: 40px above a heading after a blank line (${gap(p2, '## Heading two')})`);
  check(near(gap('## Heading two', '- First bullet'), 16), `Reading: 16px under a heading (${gap('## Heading two', '- First bullet')})`);
  check(near(gap('- Third bullet', '1. One'), 16), `Reading: lists 16px apart (${gap('- Third bullet', '1. One')})`);
  check(near(gap('Closing paragraph after the math.', 'After two blank lines.'), 16), `Reading: two blank lines are one 16px gap (${gap('Closing paragraph after the math.', 'After two blank lines.')})`);
  check(near(gap('After two blank lines.', '#### Tight heading'), 40), `Reading: 40px above a heading right under text (${gap('After two blank lines.', '#### Tight heading')})`);
  check(near(gap('#### Tight heading', 'Tight paragraph under it.'), 16), `Reading: 16px under it, with no blank line (${gap('#### Tight heading', 'Tight paragraph under it.')})`);
  const lp = Math.round(live[lineOf(p2)].text - live[lineOf(p1)].bottom);
  check(lp === 24, `Live Preview keeps its blank lines a line high (${lp})`);
  check(read[lineOf('# Heading one')].size === live[lineOf('# Heading one')].size, `H1 is the same size in both views (${read[lineOf('# Heading one')].size})`);
  check(readEmbed === liveEmbed, `an embedded note and its line are the same height in both views (${liveEmbed} / ${readEmbed})`);
  // CodeMirror's idea of every line's height is what is drawn (clicks, folds and scroll depend on it).
  const drift = await run(() => {
    const v = ws.view, bad = [];
    for (const el of v.contentDOM.children) {
      if (!el.classList.contains('cm-line')) continue;
      const r = el.getBoundingClientRect();
      const block = v.lineBlockAt(v.posAtDOM(el, 0));
      if (Math.abs(block.top + v.documentTop - r.top) > 1 || Math.abs(block.height - r.height) > 1) bad.push(`${el.textContent.slice(0, 20)}: ${block.height} vs ${r.height}`);
    }
    return bad;
  });
  check(!drift.length, `Reading: CodeMirror's line heights match the drawn lines (${drift.join('; ')})`);

  // ---- toggling draws nothing again: an image or embed drawn afresh is empty until its file
  // loads (a flash, and everything under it jumps), so every drawn block keeps its node.
  const drawn = ['.cm-callout', '.cm-table-widget', '.markdown-embed', '.image-embed', '.cm-math-block', '.cm-math-inline', '.cm-footnote-ref', '.cm-codeblock-begin'];
  for (let k = 0; k < 2; k++) {
    const from = await run(() => ws.active.mode), dir = `${from} → ${from === 'live' ? 'reading' : 'live'}`;
    await run(sels => { window.drawnBefore = sels.map(s => document.querySelector('.cm-content ' + s)); }, drawn);
    await chord('e');
    await sleep(300);
    const redrawn = await run(sels => sels.filter((s, i) => !window.drawnBefore[i] || !window.drawnBefore[i].isConnected), drawn);
    check(!redrawn.length, `Ctrl+E ${dir} redraws no block (${redrawn.join(', ') || 'callout, table, embed, image, math, footnote and code all kept'})`);
  }

  // ---- toggling keeps the place
  await tall(800);
  await run(() => ws.setMode('live'));
  await sleep(200);
  // Scroll so line n starts `offset` px below the top of the pane.
  const place = (n, offset) => run((n, offset) => {
    const scroller = ws.view.dom.closest('.view-content');
    const block = ws.view.lineBlockAt(ws.view.state.doc.line(n).from);
    scroller.scrollTop = block.top + (ws.view.documentTop - scroller.getBoundingClientRect().top + scroller.scrollTop) - offset;
  }, n, offset);
  // Where line n's text starts on screen (CodeMirror's own coordinates for its first character,
  // or a drawn block's top), relative to the pane: the text is what must not move; a heading's
  // padding is not the same in both views.
  const textTop = n => {
    const scroller = ws.view.dom.closest('.view-content');
    const at = ws.view.coordsAtPos(ws.view.state.doc.line(n).from, 1);
    return at ? Math.round(at.top - scroller.getBoundingClientRect().top) : null;
  };
  await run(src => { window.textTop = eval(src); }, textTop.toString());
  // A sample taken while CodeMirror has a measure pending is skipped ('-'): its measure runs in
  // the next frame before anything is drawn, so that state never reaches the screen.
  const watch = (n, frames) => run((n, frames) => new Promise(resolve => {
    const sample = () => ws.view.measureScheduled > -1 ? '-' : window.textTop(n);
    const tops = [sample()];
    const tick = () => setTimeout(() => { tops.push(sample()); if (tops.length < frames) requestAnimationFrame(tick); else resolve(tops); });
    requestAnimationFrame(tick);
  }), n, frames);
  const topOf = n => run(n => window.textTop(n), n);
  const failures = [];
  const anchors = ['## Heading two', '- Nested bullet', '#### Heading four', '##### Heading five', '###### Heading six'];
  for (const focused of [true, false]) {
    for (const text of anchors) {
      const n = lineOf(text);
      for (const [from, to] of [['live', 'reading'], ['reading', 'live']]) {
        await run(m => ws.setMode(m), from);
        await sleep(150);
        // The caret sits on the first line, out of view, so no markup is revealed near the anchor.
        await run(f => { ws.view.dispatch({ selection: { anchor: 0 } }); if (f) ws.view.focus(); else ws.view.contentDOM.blur(); }, focused);
        // The block at the top of the pane: what the reader is looking at, and what must stay.
        await place(n, 2);
        await sleep(150);
        await place(n, 2);
        await sleep(100);
        const before = await topOf(n);
        const frames = watch(n, 8);
        await chord('e');
        const tops = await frames;
        await sleep(200);
        const after = await topOf(n);
        assert.equal(await run(() => ws.active.mode), to, `Ctrl+E switched ${from} to ${to}`);
        const worst = Math.max(...tops.filter(t => typeof t === 'number').map(t => Math.abs(t - before)), Math.abs(after - before));
        const line = `${from} → ${to}${focused ? '' : ' (editor not focused)'}: "${text}" stays at ${before}px (frames ${tops.join(',')}, settled ${after})`;
        if (worst <= 2) console.log('PASS', line); else { console.log('FAIL', line); failures.push(line); }
      }
    }
  }

  // Scrolled to the very end: the first block of text in the pane stays, unless the other view
  // has less below it (the pane then ends at the note's end). Either way, no frame shows the
  // text anywhere but where it starts and where it ends up (no flash).
  for (const focused of [true, false]) {
    for (const [from, to] of [['live', 'reading'], ['reading', 'live']]) {
      await run(m => ws.setMode(m), from);
      await sleep(150);
      await run(f => { ws.view.dispatch({ selection: { anchor: 0 } }); if (f) ws.view.focus(); else ws.view.contentDOM.blur(); }, focused);
      await run(() => { const s = ws.view.dom.closest('.view-content'); s.scrollTop = s.scrollHeight; });
      await sleep(200);
      await run(() => { const s = ws.view.dom.closest('.view-content'); s.scrollTop = s.scrollHeight; });
      await sleep(150);
      const n = await run(() => {
        const v = ws.view, top = v.dom.closest('.view-content').getBoundingClientRect().top;
        for (let k = 1; k <= v.state.doc.lines; k++) { const t = window.textTop(k); if (t !== null && t >= 0 && v.state.doc.line(k).text.trim()) return k; }
      });
      const before = await topOf(n);
      const frames = watch(n, 8);
      await chord('e');
      const tops = await frames;
      await sleep(200);
      const after = await topOf(n);
      const lo = Math.min(before, after) - 2, hi = Math.max(before, after) + 2;
      const flash = tops.some(t => typeof t === 'number' && (t < lo || t > hi));
      // Held, or scrolled as far as the note goes (less may follow the block in the other view).
      const held = Math.abs(after - before) <= 2 || await run(() => { const s = ws.view.dom.closest('.view-content'); return s.scrollTop >= s.scrollHeight - s.clientHeight - 1; });
      const line = `at the end, ${from} → ${to}${focused ? '' : ' (editor not focused)'}: line ${n} at ${before}px (frames ${tops.join(',')}, settled ${after})`;
      if (!flash && held) console.log('PASS', line); else { console.log('FAIL', line); failures.push(line); }
    }
  }
  assert.deepEqual(failures, [], 'every toggle keeps its block in place');
}, { height: 800 });
