// Reading view's rhythm where blocks touch, and block-level embeds in both views (review r1):
// - a block right under another, with no blank line between, is 16px from it like any other
//   (a fence, a quote, a callout, a formula, a paragraph after them), in the note and in a
//   callout's body; with a blank line between, the same 16px;
// - a heading indented one to three spaces gets a heading's 40px, like an unindented one;
// - every block-level embed drawn in a line (a note, base, drawing, PDF, audio, video, web
//   page) is as tall as its line: no empty line boxes above or below it, in either view;
// - CodeMirror's heights (lines and widgets, the gaps included) are what is drawn;
// - Ctrl+E (real key) keeps every one of those embeds' nodes: none detached, even for a
//   frame, none added, none redrawn.
import { frameFixture, withBrowser, sleep } from './browser.mjs';

const ADJACENT = `Tight para before a fence.
\`\`\`js
const a = 1;
\`\`\`
Tight para after the fence.

Tight para before a quote.
> A quote right under it.

Tight para before a callout.
> [!note] Callout right under it
> Callout body.

Tight para before a formula.
$$
x^2 + y^2
$$
Tight para after the formula.

Spaced para before a fence.

\`\`\`js
const b = 2;
\`\`\`

Spaced para after the fence.

Spaced para before a quote.

> A quote under a blank line.

Spaced para before a callout.

> [!note] Callout under a blank line
> Callout body.

Spaced para before a formula.

$$
z^2
$$

Spaced para after the formula.

Para before a heading.

## Plain heading

Para between headings.

  ## Indented heading

Para under the indented heading.
  ### Tight indented heading
Para under the tight one.

> [!note] Outer callout
> Body para.
> \`\`\`js
> const c = 3;
> \`\`\`
> Body para after the fence.
> $$
> w
> $$
> Body para after the formula.

# Heading above a comment
%%
Hidden between two headings.
%%
## Heading below a comment

## Heading above a spaced comment

%%
Hidden between two headings, blank lines around it.
%%

### Heading below a spaced comment

Para above a blank-wrapped comment.

%%
Hidden, blank lines around it.
%%

Para below the blank-wrapped comment.

#### Heading over a comment
%%
Hidden right under the heading.
%%
Para right under the hidden comment.

Para above a footnote definition, which it cites[^hid].

[^hid]: A definition Reading view hides (it goes to the list at the end).

Para below the footnote definition.

Para above two hidden blocks[^two].

%%
One.
%%

[^two]: Two.

Para below two hidden blocks.
`;

const DRAWING = {
  type: 'excalidraw', version: 2, source: 'test',
  elements: [{ id: 'r', type: 'rectangle', x: 0, y: 0, width: 200, height: 100, angle: 0, strokeColor: '#1e1e1e', backgroundColor: 'transparent', fillStyle: 'solid', strokeWidth: 2, strokeStyle: 'solid', roughness: 0, opacity: 100, groupIds: [], seed: 1, version: 1, versionNonce: 1, isDeleted: false, boundElements: null, updated: 1, link: null, locked: false }],
  appState: { viewBackgroundColor: '#ffffff', gridSize: 20 }, files: {},
};

const frame = await frameFixture();
try {
  await withBrowser(async ({ send, run, chord, open, check }) => {
    const tall = h => send('Emulation.setDeviceMetricsOverride', { width: 1280, height: h, deviceScaleFactor: 1, mobile: false });
    await tall(3600);
    const lines = ADJACENT.split('\n');
    const lineOf = text => { const n = lines.findIndex(l => l === text) + 1; if (!n) throw new Error(`no line ${text}`); return n; };
    await open('Adjacent.md', ADJACENT, 300);
    await run(() => { ws.setMode('reading'); });
    await sleep(400);

    // Every drawn element of the note, in order, with the source line it starts at; spacers and
    // blank lines are the gaps and left out.
    const drawn = () => run(() => {
      const v = ws.view, out = [];
      for (const el of v.contentDOM.children) {
        if (el.matches('.cm-rhythm-gap, .cm-blank')) continue;
        const r = el.getBoundingClientRect();
        out.push({ line: v.state.doc.lineAt(v.posAtDOM(el, 0)).number, top: r.top, bottom: r.bottom, pad: el.matches('.cm-h') ? parseFloat(getComputedStyle(el).paddingTop) : 0, cls: el.className });
      }
      return out;
    });
    const els = await drawn();
    // Bottom of the block whose last source line is `a`; top of the block starting at line `b`.
    const bottomOf = n => els.filter(e => e.line <= n).at(-1).bottom;
    const near = (got, want) => Math.abs(got - want) <= 1;
    // The k-th line (1-based) that reads `text`.
    const nth = (text, k = 1) => { let seen = 0; for (let i = 0; i < lines.length; i++) if (lines[i] === text && ++seen === k) return i + 1; throw new Error(`no ${k}th ${text}`); };
    const pairs = [
      [lineOf('Tight para before a fence.'), nth('```js', 1), 16, 'a paragraph and a fence right under it'],
      [nth('```', 1), lineOf('Tight para after the fence.'), 16, 'a fence and a paragraph right under it'],
      [lineOf('Tight para before a quote.'), lineOf('> A quote right under it.'), 16, 'a paragraph and a quote right under it'],
      [lineOf('Tight para before a callout.'), lineOf('> [!note] Callout right under it'), 16, 'a paragraph and a callout right under it'],
      [lineOf('Tight para before a formula.'), nth('$$', 1), 16, 'a paragraph and a formula right under it'],
      [nth('$$', 2), lineOf('Tight para after the formula.'), 16, 'a formula and a paragraph right under it'],
      [lineOf('Spaced para before a fence.'), nth('```js', 2), 16, 'a paragraph, a blank line and a fence'],
      [nth('```', 2), lineOf('Spaced para after the fence.'), 16, 'a fence, a blank line and a paragraph'],
      [lineOf('Spaced para before a quote.'), lineOf('> A quote under a blank line.'), 16, 'a paragraph, a blank line and a quote'],
      [lineOf('Spaced para before a callout.'), lineOf('> [!note] Callout under a blank line'), 16, 'a paragraph, a blank line and a callout'],
      [lineOf('Spaced para before a formula.'), nth('$$', 3), 16, 'a paragraph, a blank line and a formula'],
      [nth('$$', 4), lineOf('Spaced para after the formula.'), 16, 'a formula, a blank line and a paragraph'],
      [lineOf('Para before a heading.'), lineOf('## Plain heading'), 40, 'a heading under a blank line'],
      [lineOf('Para between headings.'), lineOf('  ## Indented heading'), 40, 'a heading indented two spaces, under a blank line'],
      [lineOf('Para under the indented heading.'), lineOf('  ### Tight indented heading'), 40, 'an indented heading right under a paragraph'],
      [lineOf('  ### Tight indented heading'), lineOf('Para under the tight one.'), 16, 'a paragraph right under an indented heading'],
      // Blocks Reading view hides (a %% comment, a footnote definition) count as not there: the gap
      // is the one between the blocks shown, their blank lines included (review r2).
      [lineOf('# Heading above a comment'), lineOf('## Heading below a comment'), 40, 'two headings with a hidden comment between them'],
      [lineOf('## Heading above a spaced comment'), lineOf('### Heading below a spaced comment'), 40, 'two headings with blank lines and a hidden comment between them'],
      [lineOf('Para above a blank-wrapped comment.'), lineOf('Para below the blank-wrapped comment.'), 16, 'two paragraphs with blank lines and a hidden comment between them'],
      [lineOf('#### Heading over a comment'), lineOf('Para right under the hidden comment.'), 16, 'a heading, a hidden comment and a paragraph right under it'],
      [lineOf('Para above a footnote definition, which it cites[^hid].'), lineOf('Para below the footnote definition.'), 16, 'two paragraphs with a hidden footnote definition between them'],
      [lineOf('Para above two hidden blocks[^two].'), lineOf('Para below two hidden blocks.'), 16, 'two paragraphs with a hidden comment and footnote definition between them'],
    ];
    const hiddenShown = await run(() => [...ws.view.contentDOM.querySelectorAll(':scope > .cm-line')].filter(el => /Hidden|^One\.$|A definition Reading view hides/.test(el.textContent)).length);
    check(hiddenShown === 0, `Reading view hides the comments and footnote definitions (${hiddenShown} shown)`);
    // Gaps are to where the lower block's text or box starts (a heading's own padding is in the gap).
    const textTop = n => { const e = els.find(e => e.line >= n); return e.top + e.pad; };
    for (const [la, lb, want, label] of pairs) {
      const got = Math.round(textTop(lb) - bottomOf(la));
      check(near(got, want), `Reading: ${label}: ${want}px (${got})`);
    }

    // In a callout's body: blocks right under each other, the formula drawn as a widget there.
    const inner = await run(() => {
      const body = [...document.querySelectorAll('.cm-content .callout-content')].find(c => c.textContent.includes('Body para after the fence.'));
      return [...body.children].filter(el => !el.matches('.cm-blank')).map(el => { const r = el.getBoundingClientRect(); return { text: el.textContent.trim().slice(0, 30), cls: el.className, top: r.top, bottom: r.bottom }; });
    });
    const idx = t => inner.findIndex(e => e.text.startsWith(t));
    const code = inner.findIndex(e => /cm-codeblock/.test(e.cls));
    const codeEnd = inner.findLastIndex(e => /cm-codeblock/.test(e.cls));
    const math = inner.findIndex(e => /cm-math-block/.test(e.cls));
    const innerGaps = [
      ['a paragraph and a fence right under it', inner[code].top - inner[idx('Body para.')].bottom],
      ['a fence and a paragraph right under it', inner[idx('Body para after the fence.')].top - inner[codeEnd].bottom],
      ['a paragraph and a formula right under it', math < 0 ? NaN : inner[math].top - inner[idx('Body para after the fence.')].bottom],
      ['a formula and a paragraph right under it', math < 0 ? NaN : inner[idx('Body para after the formula.')].top - inner[math].bottom],
    ];
    for (const [label, got] of innerGaps) check(near(Math.round(got), 16), `In a callout's body: ${label}: 16px (${Math.round(got)})`);

    // CodeMirror's height map, widgets and gaps included, is what is drawn.
    const drift = await run(() => {
      const v = ws.view, flat = [];
      for (const b of v.viewportLineBlocks) for (const part of Array.isArray(b.type) ? b.type : [b]) flat.push(part);
      const kids = [...v.contentDOM.children];
      if (flat.length !== kids.length) return [`${flat.length} blocks for ${kids.length} elements`];
      const bad = [];
      kids.forEach((el, i) => {
        const r = el.getBoundingClientRect(), b = flat[i];
        if (Math.abs(b.top + v.documentTop - r.top) > 1 || Math.abs(b.height - r.height) > 1) bad.push(`${el.className.slice(0, 30)} "${el.textContent.slice(0, 20)}": ${Math.round(b.top)}+${Math.round(b.height)} vs ${Math.round(r.top - v.documentTop)}+${Math.round(r.height)}`);
      });
      return bad;
    });
    check(!drift.length, `Reading: CodeMirror's heights, the gaps and widgets included, match what is drawn (${drift.slice(0, 4).join('; ')})`);

    // ---- block-level embeds: each as tall as its line, in both views
    await run(async (drawing) => {
      const { api } = await import('/src/api.ts');
      await api.createNote('Embeds/Table.base', "views:\n  - type: table\n    name: All\n    order: [file.name]\n");
      await api.createNote('Embeds/Sketch.excalidraw', JSON.stringify(drawing));
      await api.createNote('Embeds/Paper.pdf', '%PDF-1.4\n');
      await api.createNote('Embeds/Clip.mp3', '');
      await api.createNote('Embeds/Movie.mp4', '');
      await api.createNote('Embeds/Inner.md', '# Inner\n\nInner text.\n');
    }, DRAWING);
    const EMBEDS = `Above.\n\n![[Inner]]\n\n![[Table.base]]\n\n![[Sketch.excalidraw]]\n\n![[Paper.pdf]]\n\n![[Clip.mp3]]\n\n![[Movie.mp4]]\n\n![](${frame.url})\n\nBelow.\n`;
    await open('Embeds/Host.md', EMBEDS, 300);
    const kinds = { '.markdown-embed': 'note', '.bases-embed': 'base', '.drawing-embed': 'drawing', '.pdf-embed': 'PDF', '.media-embed.is-audio': 'audio', '.media-embed.is-video': 'video', '.web-embed': 'web page' };
    const lineFit = () => run(kinds => Object.fromEntries(Object.keys(kinds).map(sel => {
      const el = document.querySelector(`.cm-content ${sel}`);
      if (!el) return [sel, null];
      const line = el.closest('.cm-line');
      const s = getComputedStyle(el), ls = getComputedStyle(line);
      const box = el.getBoundingClientRect().height + parseFloat(s.marginTop) + parseFloat(s.marginBottom);
      const inside = line.getBoundingClientRect().height - parseFloat(ls.paddingTop) - parseFloat(ls.paddingBottom);
      return [sel, { extra: Math.round(inside - box), line: Math.round(line.getBoundingClientRect().height) }];
    })), kinds);
    const fits = {};
    for (const mode of ['live', 'reading']) {
      await run(m => { ws.setMode(m); ws.view.contentDOM.blur(); }, mode);
      for (let i = 0; i < 60 && !(await run(() => document.querySelector('.cm-content .bases-embed tbody, .cm-content .bases-embed .bases-view') && document.querySelector('.cm-content .drawing-embed svg'))); i++) await sleep(50);
      await sleep(400);
      fits[mode] = await lineFit();
      for (const [sel, name] of Object.entries(kinds)) {
        const f = fits[mode][sel];
        check(!!f && Math.abs(f.extra) <= 1, `${mode}: a ${name} embed is as tall as its line, no empty line boxes around it (${f ? `${f.extra}px more` : 'not drawn'})`);
      }
    }
    for (const [sel, name] of Object.entries(kinds)) check(fits.live[sel].line === fits.reading[sel].line, `a ${name} embed's line is the same height in both views (${fits.live[sel].line} / ${fits.reading[sel].line})`);
    // One class on every block-level embed, which blocks.css's rules for them use (so a new kind
    // of embed cannot miss one of them).
    const unmarked = await run(kinds => Object.keys(kinds).filter(sel => [...document.querySelectorAll(`.cm-content ${sel}`)].some(el => !el.classList.contains('block-embed'))), kinds);
    check(!unmarked.length, `every block-level embed has the block-embed class (${unmarked.join(', ') || 'all do'})`);

    // ---- Ctrl+E keeps every embed's node, on every frame: none detached, none added, none redrawn.
    await run(() => { ws.setMode('live'); ws.view.contentDOM.blur(); });
    await sleep(300);
    const selectors = Object.keys(kinds);
    for (let k = 0; k < 2; k++) {
      const from = await run(() => ws.active.mode), to = from === 'live' ? 'reading' : 'live';
      await run(sels => {
        const content = ws.view.contentDOM, watched = sels.map(s => [...content.querySelectorAll(s)]);
        const log = window.embedWatch = { watched, removed: [], added: [], frames: [] };
        const all = new Set(watched.flat());
        log.observer = new MutationObserver(records => {
          for (const r of records) {
            for (const n of r.removedNodes) if (n.nodeType === 1 && (all.has(n) || [...all].some(w => n.contains(w)))) log.removed.push(n.className || n.nodeName);
            for (const n of r.addedNodes) if (n.nodeType === 1 && sels.some(s => n.matches(s) || n.querySelector(s))) log.added.push(n.className || n.nodeName);
          }
        });
        log.observer.observe(content, { childList: true, subtree: true });
        const tick = () => {
          log.frames.push(sels.map((s, i) => `${content.querySelectorAll(s).length}/${watched[i].filter(el => el.isConnected).length}`).join(' '));
          if (log.frames.length < 30) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }, selectors);
      await chord('e');
      await sleep(700);
      const seen = await run(sels => {
        const log = window.embedWatch; log.observer.disconnect();
        const want = log.watched.map(w => `${w.length}/${w.length}`).join(' ');
        const now = sels.map(s => [...ws.view.contentDOM.querySelectorAll(s)]);
        const same = now.every((list, i) => list.length === log.watched[i].length && list.every((el, j) => el === log.watched[i][j]));
        return { mode: ws.active.mode, removed: log.removed, added: log.added, badFrames: log.frames.filter(f => f !== want), frames: log.frames.length, same, want };
      }, selectors);
      check(seen.mode === to, `Ctrl+E switched ${from} to ${to}`);
      check(!seen.removed.length && !seen.added.length && !seen.badFrames.length && seen.same && seen.frames >= 30,
        `Ctrl+E ${from} → ${to}: note, base, drawing, PDF, audio, video and web embeds keep their nodes on all ${seen.frames} frames (${seen.want}; removed ${seen.removed.join(',') || 'none'}, added ${seen.added.join(',') || 'none'}, frames off ${seen.badFrames.slice(0, 3).join(' | ') || 'none'})`);
    }

    // ---- Ctrl+E inside a quote longer than CodeMirror's drawn viewport (review r2). An ordinary
    // quote keeps its lines in both views, so its visible line is the anchor, even with the quote's
    // first line far above, not drawn. Each quote line carries a long inline comment, which Live
    // Preview shows (wrapped onto more rows) and Reading view hides: the quote lines drawn above the
    // visible one change height, so without a hold the text in the pane moves by hundreds of pixels.
    await tall(800);
    const COMMENT = '%%A comment that Live Preview shows and Reading view hides, long enough to wrap onto more rows at this width, so this quote line is taller in Live Preview than in Reading view.%%';
    const QUOTE = Array.from({ length: 60 }, (_, i) => `Para ${i + 1} above the quote.\n`).join('\n') + '\n'
      + Array.from({ length: 300 }, (_, i) => `> Quote line ${i + 1}, one of a long quote. ${COMMENT}`).join('\n') + '\n\n'
      + Array.from({ length: 40 }, (_, i) => `Para ${i + 1} after the quote.\n`).join('\n');
    const qlines = QUOTE.split('\n');
    await open('Long quote.md', QUOTE, 300);
    const scroller = `ws.view.dom.closest('.view-content')`;
    // Line n's text top relative to the pane ('-': CodeMirror has a measure pending, a state never drawn).
    await run(src => { window.lineTop = eval(src); }, `n => { const v = ws.view, at = v.coordsAtPos(v.state.doc.line(n).from, 1); return at ? Math.round(at.top - ${scroller}.getBoundingClientRect().top) : null; }`);
    const placeLine = (n, offset) => run((n, offset) => { const s = ws.view.dom.closest('.view-content'), b = ws.view.lineBlockAt(ws.view.state.doc.line(n).from); s.scrollTop = b.top + (ws.view.documentTop - s.getBoundingClientRect().top + s.scrollTop) - offset; }, n, offset);
    // Ctrl+E with line n's top sampled every frame, with the view's mode: held means a number before,
    // after and on every drawn frame, within 2px, and at least one drawn frame in the new mode.
    const holds = async (label, n, to) => {
      const before = await run(n => window.lineTop(n), n);
      const frames = run(n => new Promise(done => { const out = []; const tick = () => setTimeout(() => { const reading = ws.view.dom.classList.contains('is-reading-mode'); out.push({ m: reading ? 'reading' : 'live', t: ws.view.measureScheduled > -1 ? '-' : window.lineTop(n) }); if (out.length < 8) requestAnimationFrame(tick); else done(out); }); requestAnimationFrame(tick); }), n);
      await chord('e');
      const tops = await frames;
      await sleep(250);
      const after = await run(n => window.lineTop(n), n);
      const mode = await run(() => ws.active.mode);
      const num = t => typeof t === 'number';
      const ok = mode === to && num(before) && num(after) && tops.some(f => f.m === to && num(f.t)) && tops.every(f => f.t === '-' || (num(f.t) && Math.abs(f.t - before) <= 2)) && Math.abs(after - before) <= 2;
      check(ok, `${label}: ${before}px (frames ${tops.map(f => `${f.m[0]}${f.t}`).join(',')}, settled ${after}, mode ${mode})`);
    };
    const inQuote = qlines.findIndex(l => l.startsWith('> Quote line 200,')) + 1;
    const opener = qlines.findIndex(l => l.startsWith('> Quote line 1,')) + 1;
    for (const [from, to] of [['live', 'reading'], ['reading', 'live']]) {
      await run(m => { ws.setMode(m); ws.view.dispatch({ selection: { anchor: 0 } }); ws.view.contentDOM.blur(); }, from);
      await sleep(200);
      for (let i = 0; i < 2; i++) { await placeLine(inQuote, 2); await sleep(150); }
      const drawnFrom = await run(() => ws.view.viewport.from);
      const openerAt = await run(n => ws.view.state.doc.line(n).from, opener);
      check(drawnFrom > openerAt, `${from}: the quote's first line is out of CodeMirror's drawn viewport (it starts at ${drawnFrom}, the quote at ${openerAt})`);
      await holds(`${from} → ${to} (not focused), line 200 of a 300-line quote at the top: it stays`, inQuote, to);
    }

    // ---- A scroll right after Ctrl+E wins (review r2): the hold is applied in the key's own task, not
    // queued for the next frame, where it would undo a wheel, a scrollbar drag or a script's scroll.
    // The scroll here is made in the same key event, right after the app's own handler (a listener
    // added after it on the same target and phase), so it always comes before the next frame. On a
    // note of headings and paragraphs, which do not keep their heights across the switch.
    const PLAIN = Array.from({ length: 200 }, (_, i) => `## Heading ${i + 1}\n\nParagraph ${i + 1} under it, one line.\n`).join('\n');
    await open('Plain.md', PLAIN, 300);
    const plainAt = PLAIN.split('\n').indexOf('## Heading 120') + 1;
    for (const [from, to] of [['live', 'reading'], ['reading', 'live']]) {
      const setUp = async () => {
        await run(m => { ws.setMode(m); ws.view.dispatch({ selection: { anchor: 0 } }); ws.view.contentDOM.blur(); }, from);
        await sleep(200);
        for (let i = 0; i < 2; i++) { await placeLine(plainAt, 2); await sleep(150); }
      };
      const scrollTop = async () => Math.round(await run(() => ws.view.dom.closest('.view-content').scrollTop));
      // Where Ctrl+E alone puts the pane (the held place), from the same start.
      await setUp();
      const start = await scrollTop();
      await chord('e'); await sleep(400);
      const held = await scrollTop();
      await setUp();
      const want = await run(() => {
        const s = ws.view.dom.closest('.view-content'), want = Math.round(s.scrollTop / 3);
        const on = e => { if (e.ctrlKey && e.key === 'e') { window.removeEventListener('keydown', on, true); s.scrollTop = want; } };
        window.addEventListener('keydown', on, true);
        return want;
      });
      await chord('e');
      await sleep(400);
      const got = await run(() => ({ top: Math.round(ws.view.dom.closest('.view-content').scrollTop), mode: ws.active.mode }));
      // Where the script scrolled to, give or take CodeMirror correcting its estimates of the lines
      // it then draws (the browser keeps their content in place), and not the held place.
      check(got.mode === to && Math.abs(got.top - want) < Math.abs(got.top - held) / 4,
        `${from} → ${to}, a scroll in the same frame as Ctrl+E: the scroll wins (scrollTop ${got.top}, scrolled to ${want}; Ctrl+E alone holds at ${held} from ${start}; mode ${got.mode})`);
    }
    // A real wheel right after Ctrl+E: it scrolls on from where the toggle held the text.
    {
      await run(() => { ws.setMode('reading'); ws.view.contentDOM.blur(); });
      await sleep(200);
      await placeLine(plainAt, 2); await sleep(150);
      const mid = await run(() => { const r = ws.view.dom.closest('.view-content').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
      const t0 = await run(() => ws.view.dom.closest('.view-content').scrollTop);
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: mid.x, y: mid.y, deltaX: 0, deltaY: 240 });
      await sleep(700);
      const wheel = Math.round(await run(() => ws.view.dom.closest('.view-content').scrollTop) - t0);
      const settle = async () => { await run(() => { ws.setMode('live'); ws.view.contentDOM.blur(); }); await sleep(200); for (let i = 0; i < 2; i++) { await placeLine(plainAt, 2); await sleep(150); } };
      await settle();
      await chord('e'); await sleep(400);
      const held = Math.round(await run(() => ws.view.dom.closest('.view-content').scrollTop));
      await settle();
      await chord('e');
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: mid.x, y: mid.y, deltaX: 0, deltaY: 240 });
      await sleep(700);
      const got = Math.round(await run(() => ws.view.dom.closest('.view-content').scrollTop));
      check(wheel > 100 && Math.abs(got - (held + wheel)) <= 4, `live → reading with a wheel right after Ctrl+E: the wheel's ${wheel}px count from the held place (${got}, held at ${held})`);
    }

    // ---- A large note (review r2): Reading view's gaps follow the parser block by block, not by
    // rescanning the note on each of its steps. Ctrl+E (real key) to the first drawn frame, and the
    // longest time between two frames in the 3 s after it (any long main-thread task shows there),
    // while the parser works through the rest of a note opened just before.
    const BIG = Array.from({ length: 4000 }, (_, i) => `## Section ${i + 1}\nA paragraph right under the heading, section ${i + 1}.\n- an item\n- another item\n> A quote right under the list.\n\nA closing paragraph.\n`).join('\n');
    for (const [k, [from, to]] of [['live', 'reading'], ['reading', 'live'], ['live', 'reading']].entries()) {
      await open(`Large ${k + 1}.md`, BIG, 30);
      await run(m => { ws.setMode(m); ws.view.contentDOM.blur(); }, from);
      await run(() => {
        const t = window.bigTiming = { key: 0, frame: 0, gaps: [] };
        const on = e => {
          if (!(e.ctrlKey && e.key === 'e')) return;
          window.removeEventListener('keydown', on, true);
          t.key = performance.now();
          let last = t.key;
          const tick = () => { const now = performance.now(); if (!t.frame) t.frame = now - t.key; t.gaps.push(now - last); last = now; if (now - t.key < 3000) requestAnimationFrame(tick); };
          requestAnimationFrame(tick);
        };
        window.addEventListener('keydown', on, true);
      });
      await chord('e');
      await sleep(3300);
      const t = await run(() => { const t = window.bigTiming; return { frame: Math.round(t.frame), longest: Math.round(Math.max(...t.gaps.slice(1))), frames: t.gaps.length, mode: ws.active.mode, lines: ws.view.state.doc.lines }; });
      check(t.mode === to && t.frames > 1 && t.frame < 100 && t.longest < 100, `a ${t.lines}-line note just opened, ${from} → ${to}: first frame ${t.frame}ms after Ctrl+E, longest time between frames in the next 3 s ${t.longest}ms (${t.frames} frames), under 100 each`);
    }
  }, { height: 1000 });
} finally {
  await frame.close();
}
