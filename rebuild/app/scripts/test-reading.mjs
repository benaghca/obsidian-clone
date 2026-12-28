// Reading view: Obsidian's rhythm (blocks 16px apart however many blank lines, 40px above a
// heading), the same sizes as Live Preview (H1, an embedded note), CodeMirror's heights equal to
// what is drawn; and Ctrl+E between Live Preview and Reading view keeps the block at the top of
// the pane where it was, on the frame of the toggle and after: real key presses, the pane
// scrolled to blocks whose height differs between the views, in both directions and with the
// caret in or out of the editor. Native input against the mock vault.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';
import { SPECIMEN } from './reading-specimen.mjs';

await withBrowser(async ({ send, run, chord, click, open, check }) => {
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
  // CodeMirror's idea of every line's height is what is drawn (clicks, folds and scroll depend on
  // it): each part of its height map (a line, a widget, a gap above a line) against its element.
  const drift = await run(() => {
    const v = ws.view, flat = [];
    for (const b of v.viewportLineBlocks) for (const part of Array.isArray(b.type) ? b.type : [b]) flat.push(part);
    const kids = [...v.contentDOM.children];
    if (flat.length !== kids.length) return [`${flat.length} blocks for ${kids.length} elements`];
    const bad = [];
    kids.forEach((el, i) => {
      const r = el.getBoundingClientRect(), b = flat[i];
      if (Math.abs(b.top + v.documentTop - r.top) > 1 || Math.abs(b.height - r.height) > 1) bad.push(`${el.textContent.slice(0, 20)}: ${b.height} vs ${r.height}`);
    });
    return bad;
  });
  check(!drift.length, `Reading: CodeMirror's line heights match the drawn lines (${drift.join('; ')})`);

  // ---- toggling draws nothing again: an image or embed drawn afresh is empty until its file
  // loads (a flash, and everything under it jumps), so every drawn block keeps its node: watched
  // on every frame across the toggle (none detached even for a frame, none added, the same nodes).
  const drawn = ['.cm-callout', '.cm-table-widget', '.markdown-embed', '.image-embed', '.cm-math-block', '.cm-math-inline', '.cm-footnote-ref', '.cm-codeblock-begin'];
  for (let k = 0; k < 2; k++) {
    const from = await run(() => ws.active.mode), to = from === 'live' ? 'reading' : 'live';
    await run(sels => {
      const content = ws.view.contentDOM, watched = sels.map(s => [...content.querySelectorAll(s)]);
      const all = new Set(watched.flat());
      const log = window.drawnWatch = { watched, removed: [], added: [], frames: [] };
      log.observer = new MutationObserver(records => {
        for (const r of records) {
          for (const n of r.removedNodes) if (n.nodeType === 1 && [...all].some(w => n === w || n.contains(w))) log.removed.push(n.className || n.nodeName);
          for (const n of r.addedNodes) if (n.nodeType === 1 && sels.some(s => n.matches(s) || n.querySelector(s))) log.added.push(n.className || n.nodeName);
        }
      });
      log.observer.observe(content, { childList: true, subtree: true });
      const tick = () => {
        log.frames.push(sels.map((s, i) => `${content.querySelectorAll(s).length}/${watched[i].filter(el => el.isConnected).length}`).join(' '));
        if (log.frames.length < 30) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }, drawn);
    await chord('e');
    await sleep(700);
    const seen = await run(sels => {
      const log = window.drawnWatch; log.observer.disconnect();
      const want = log.watched.map(w => `${w.length}/${w.length}`).join(' ');
      const same = sels.every((s, i) => { const now = [...ws.view.contentDOM.querySelectorAll(s)]; return now.length === log.watched[i].length && now.every((el, j) => el === log.watched[i][j]); });
      return { mode: ws.active.mode, removed: log.removed, added: log.added, bad: log.frames.filter(f => f !== want), frames: log.frames.length, same, want, empty: log.watched.some(w => !w.length) };
    }, drawn);
    check(seen.mode === to, `Ctrl+E switched ${from} to ${to}`);
    check(!seen.empty && !seen.removed.length && !seen.added.length && !seen.bad.length && seen.same && seen.frames >= 30,
      `Ctrl+E ${from} → ${to} redraws no block on any of ${seen.frames} frames: callout, table, embed, image, formulas, footnote and code keep their nodes (${seen.want}; removed ${seen.removed.join(',') || 'none'}, added ${seen.added.join(',') || 'none'}, frames off ${seen.bad.slice(0, 3).join(' | ') || 'none'})`);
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
  // the next frame before anything is drawn, so that state never reaches the screen. Each sample
  // carries the mode the view was drawn in (m), so a hold must show a drawn frame in the new mode,
  // not only frames from before the key.
  const watch = (n, frames) => run((n, frames) => new Promise(resolve => {
    const sample = () => ({ m: ws.view.dom.classList.contains('is-reading-mode') ? 'reading' : 'live', t: ws.view.measureScheduled > -1 ? '-' : window.textTop(n) });
    const tops = [sample()];
    const tick = () => setTimeout(() => { tops.push(sample()); if (tops.length < frames) requestAnimationFrame(tick); else resolve(tops); });
    requestAnimationFrame(tick);
  }), n, frames);
  const topOf = n => run(n => window.textTop(n), n);
  const failures = [];
  // Held: a number before, on every drawn frame ('-': a state never drawn) and after, all within 2px,
  // with at least one drawn frame in the mode switched to.
  const num = t => typeof t === 'number' && Number.isFinite(t);
  const drawnIn = (tops, to) => tops.some(f => f.m === to && num(f.t));
  const steady = (before, tops, after, to) => num(before) && num(after) && drawnIn(tops, to) && tops.every(f => f.t === '-' || num(f.t)) && [...tops.filter(f => num(f.t)).map(f => f.t), after].every(t => Math.abs(t - before) <= 2);
  const shown = tops => tops.map(f => `${f.m[0]}${f.t}`).join(',');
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
        const mode = await run(() => ws.active.mode);
        const line = `${from} → ${to}${focused ? '' : ' (editor not focused)'}: "${text}" stays at ${before}px (frames ${shown(tops)}, settled ${after}, mode ${mode})`;
        if (mode === to && steady(before, tops, after, to)) console.log('PASS', line); else { console.log('FAIL', line); failures.push(line); }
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
      // The scan above asks for every line's box. On the $$ line a math block replaces,
      // a later query can come back with no box even though the frames that draw it have one.
      // Use the first drawn frame in this mode. A jump still fails: every frame has to stay
      // with that position.
      let before = await topOf(n);
      const frames = watch(n, 8);
      await chord('e');
      const tops = await frames;
      if (before == null) {
        const seen = tops.find(f => f.m === from && num(f.t));
        if (seen) before = seen.t;
      }
      await sleep(200);
      const after = await topOf(n);
      const mode = await run(() => ws.active.mode);
      const lo = Math.min(before, after) - 2, hi = Math.max(before, after) + 2;
      const flash = !num(before) || !num(after) || !drawnIn(tops, to) || tops.some(f => f.t !== '-' && (!num(f.t) || f.t < lo || f.t > hi));
      // Held, or scrolled as far as the note goes (less may follow the block in the other view).
      const held = Math.abs(after - before) <= 2 || await run(() => { const s = ws.view.dom.closest('.view-content'); return s.scrollTop >= s.scrollHeight - s.clientHeight - 1; });
      const line = `at the end, ${from} → ${to}${focused ? '' : ' (editor not focused)'}: line ${n} at ${before}px (frames ${shown(tops)}, settled ${after}, mode ${mode})`;
      if (mode === to && !flash && held) console.log('PASS', line); else { console.log('FAIL', line); failures.push(line); }
    }
  }

  // Held on screen: `measure` (run in the page) gives a number relative to the pane, every frame,
  // with the mode each frame was drawn in (a hold needs a drawn frame in the new mode).
  const toggleHolds = async (label, measure, to) => {
    await run(src => { window.holdMeasure = eval(src); }, measure.toString());
    const before = await run(() => window.holdMeasure());
    const frames = run(frames => new Promise(resolve => {
      const out = [];
      const tick = () => setTimeout(() => { out.push({ m: ws.view.dom.classList.contains('is-reading-mode') ? 'reading' : 'live', t: ws.view.measureScheduled > -1 ? '-' : window.holdMeasure() }); if (out.length < frames) requestAnimationFrame(tick); else resolve(out); });
      requestAnimationFrame(tick);
    }), 8);
    await chord('e');
    const tops = await frames;
    await sleep(250);
    const after = await run(() => window.holdMeasure());
    const mode = await run(() => ws.active.mode);
    const line = `${label}: ${before}px (frames ${shown(tops)}, settled ${after}, mode ${mode})`;
    if (mode === to && steady(before, tops, after, to)) console.log('PASS', line); else { console.log('FAIL', line); failures.push(line); }
  };
  // The first block of text that starts inside the pane (what the reader's eye is on), and its top.
  const firstInPane = () => {
    const v = ws.view, pane = v.dom.closest('.view-content').getBoundingClientRect();
    for (let k = 1; k <= v.state.doc.lines; k++) {
      const at = v.coordsAtPos(v.state.doc.line(k).from, 1);
      if (at && at.top >= pane.top && v.state.doc.line(k).text.trim()) return { line: k, top: Math.round(at.top - pane.top) };
    }
    return null;
  };
  await run(src => { window.firstInPane = eval(src); }, firstInPane.toString());

  // The cases below on the specimen with 30 paragraphs after it: nothing near the note's end, so
  // every toggle must hold exactly (no pane ending at the note's end).
  await open('Long.md', SPECIMEN + Array.from({ length: 30 }, (_, i) => `\nFiller paragraph ${i + 1}, so the note goes on well past the pane.\n`).join(''), 400);
  await run(() => { ws.setMode('live'); });
  await sleep(200);

  // A drawn block cut off by the top of the pane: the first block starting in the pane stays; or,
  // when the cut block still fills more than half the pane, that block (it is what the reader is on).
  const partial = [['> [!note] A callout', '.cm-callout'], ['| Name | Value |', '.cm-table-widget'], ['![[Welcome]]', '.markdown-embed'], ['![a photo](Attachments/photo.png)', '.image-embed'], ['$$', '.cm-math-block']];
  for (const [source, selector] of partial) {
    for (const [from, to] of [['live', 'reading'], ['reading', 'live']]) {
      await run(m => { ws.setMode(m); ws.view.dispatch({ selection: { anchor: 0 } }); ws.view.contentDOM.blur(); }, from);
      await sleep(150);
      // The widget's top 30px above the pane's.
      for (let i = 0; i < 2; i++) {
        await run(sel => { const s = ws.view.dom.closest('.view-content'); const el = document.querySelector('.cm-content ' + sel); s.scrollTop += el.getBoundingClientRect().top - s.getBoundingClientRect().top + 30; }, selector);
        await sleep(150);
      }
      const first = await run(() => window.firstInPane());
      if (!first) { failures.push(`${source} cut off at the top, ${from}: no block starts in the pane`); continue; }
      const cut = await run(sel => { const s = ws.view.dom.closest('.view-content'), r = document.querySelector('.cm-content ' + sel).getBoundingClientRect(), p = s.getBoundingClientRect(); return { top: Math.round(r.top - p.top), most: r.bottom - p.top > s.clientHeight / 2 }; }, selector);
      if (cut.most) await toggleHolds(`${from} → ${to}, ${selector} cut off at the top (${cut.top}px), filling most of the pane: it stays`,
        `() => { const el = document.querySelector('.cm-content ${selector}'); return el ? Math.round(el.getBoundingClientRect().top - ws.view.dom.closest('.view-content').getBoundingClientRect().top) : null; }`, to);
      else await toggleHolds(`${from} → ${to}, ${selector} cut off at the top (${cut.top}px): line ${first.line}, the first block in the pane, stays`,
        `() => { const v = ws.view, at = v.coordsAtPos(v.state.doc.line(${first.line}).from, 1); return at ? Math.round(at.top - v.dom.closest('.view-content').getBoundingClientRect().top) : null; }`, to);
    }
  }

  // The caret in the formula's source (Live Preview shows its $$ lines), its second line at the
  // top of the pane: Reading view draws the formula where its $$ line was.
  {
    const open$ = lineOf('$$');
    await run(() => ws.setMode('live'));
    await run(n => { ws.view.focus(); ws.view.dispatch({ selection: { anchor: ws.view.state.doc.line(n + 1).from + 2 } }); }, open$);
    await sleep(200);
    check(await run(n => { const d = ws.view.domAtPos(ws.view.state.doc.line(n).from).node; return (d.nodeType === 1 ? d : d.parentElement).closest('.cm-line')?.textContent.trim() === '$$'; }, open$), 'Live Preview shows the formula\'s source while the caret is in it');
    await place(open$ + 1, 2); await sleep(150); await place(open$ + 1, 2); await sleep(100);
    const top = `() => { const v = ws.view, at = v.coordsAtPos(v.state.doc.line(${open$}).from, 1); return at ? Math.round(at.top - v.dom.closest('.view-content').getBoundingClientRect().top) : null; }`;
    await toggleHolds('live → reading with the caret in the formula: the formula\'s top stays where its $$ line was', top, 'reading');
    // Reading view moved the caret out of the formula (a widget there), so on the way back the
    // formula, mostly above the pane, is passed over like any cut-off block: the first block in the pane stays.
    const first = await run(() => window.firstInPane());
    check(!!first && first.line > open$, `Reading view: the formula is cut off at the top, line ${first?.line} the first block in the pane`);
    await toggleHolds(`reading → live: line ${first.line}, the first block in the pane, stays`,
      `() => { const v = ws.view, at = v.coordsAtPos(v.state.doc.line(${first.line}).from, 1); return at ? Math.round(at.top - v.dom.closest('.view-content').getBoundingClientRect().top) : null; }`, 'live');
  }

  // A table cell being edited, the table at the top of the pane: the table stays, both ways.
  {
    await run(() => { ws.setMode('live'); ws.view.dispatch({ selection: { anchor: 0 } }); });
    await sleep(150);
    await place(lineOf('| Name | Value |'), 40);
    await sleep(200);
    await run(() => { const s = ws.view.dom.closest('.view-content'); const el = document.querySelector('.cm-content .cm-table-widget'); s.scrollTop += el.getBoundingClientRect().top - s.getBoundingClientRect().top - 40; });
    await sleep(200);
    const cell = await run(() => { const td = [...document.querySelectorAll('.cm-content .cm-table-widget td')].find(td => td.textContent.trim() === 'a'); const r = td.getBoundingClientRect(); return { x: r.x + 8, y: r.y + r.height / 2 }; });
    await click(cell);
    await sleep(200);
    check(await run(() => !!document.activeElement.closest('.cm-table-cell')), 'a table cell is being edited (real click)');
    const top = `() => { const el = document.querySelector('.cm-content .cm-table-widget'); return el ? Math.round(el.getBoundingClientRect().top - ws.view.dom.closest('.view-content').getBoundingClientRect().top) : null; }`;
    await toggleHolds('live → reading from inside a table cell: the table stays', top, 'reading');
    check(await run(() => !document.querySelector('.cm-content .cm-table-widget .cm-editor')), 'Reading view leaves no cell editor open');
    await toggleHolds('reading → live: the table stays', top, 'live');
  }

  // Two panes on the note: Ctrl+E in the active one holds its text and leaves the other alone.
  {
    await run(() => { ws.setMode('live'); ws.view.dispatch({ selection: { anchor: 0 } }); ws.view.contentDOM.blur(); });
    await run(() => ws.split());
    await sleep(400);
    const other = () => run(() => { const views = [...document.querySelectorAll('.cm-editor')].filter(e => !e.closest('.cm-table-cell, .callout, .markdown-embed') && e !== ws.view.dom); const o = views[0]; return o ? { mode: o.closest('.is-reading-mode') ? 'reading' : 'live', scroll: o.closest('.view-content').scrollTop, panes: views.length + 1 } : null; });
    const n = lineOf('#### Heading four');
    for (const [from, to] of [['live', 'reading'], ['reading', 'live']]) {
      await place(n, 2); await sleep(150); await place(n, 2); await sleep(100);
      const before = await other();
      const top = `() => window.textTop(${n})`;
      await toggleHolds(`split pane, ${from} → ${to}: "#### Heading four" stays in the active pane`, top, to);
      const after = await other();
      check(!!before && !!after && before.mode === after.mode && Math.abs(before.scroll - after.scroll) <= 1, `split pane, ${from} → ${to}: the other pane keeps its mode and place (${JSON.stringify(before)} / ${JSON.stringify(after)})`);
    }
  }
  assert.deepEqual(failures, [], 'every toggle keeps its block in place');
}, { height: 800 });
