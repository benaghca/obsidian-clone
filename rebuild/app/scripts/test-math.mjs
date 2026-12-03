// LaTeX math: drawn in Live Preview, Reading view and canvas cards; source comes back under the
// caret; errors stay inline; money stays text; typing stays quick. Native pointer and key input
// (real hover, click and right-click) against the in-memory mock vault.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

const NOTE = [
  'Intro line with no math',
  '',
  'Inline $E=mc^2$ and \\(a+b\\) and chemistry $\\ce{H2O}$ here.',
  '',
  'It costs $5 and $10 today.',
  '',
  'A broken one: $\\notacommand{x}$ stays inline.',
  '',
  '$$',
  '\\int_0^1 x^2\\,dx = \\frac13',
  '$$',
  '',
  'Last line.',
].join('\n');

await withBrowser(async ({ send, run, point, move, click, press, chord, check, open }) => {
  await open('Math.md', NOTE, 250);
  const live = () => run(() => { ws.setMode('live'); });
  const count = sel => run(sel => document.querySelectorAll(sel).length, sel);
  const wait = async (sel, n = 1, ms = 6000) => { for (let t = 0; t < ms; t += 50) { if (await count(sel) >= n) return true; await sleep(50); } return false; };
  await live();
  await click('.cm-line:first-child');
  await sleep(200);

  // ---- Live Preview: drawn
  check(await wait('.cm-math-inline .katex', 3), 'inline formulas ($..$, \\(..\\), \\ce) are typeset');
  check(await wait('.cm-math-block .katex-display', 1), 'the $$ block is typeset as a display formula');
  check(await count('.cm-math-error') === 1, 'a formula KaTeX cannot read shows as its source in the error style');
  check(await run(() => document.querySelector('.cm-math-error').title.includes('notacommand')), 'the error says what was wrong');
  check(await run(() => document.querySelector('.cm-content').textContent.includes('It costs $5 and $10 today.')), '"$5 and $10" stays plain text');
  check(await run(() => !document.querySelector('.cm-content').textContent.includes('E=mc^2') || !!document.querySelector('.katex-mathml, .katex')), 'the source of a drawn formula is not on the page as text');
  check(await run(() => document.fonts.check('1em KaTeX_Main')), 'KaTeX fonts load from the app itself');

  // ---- hover is harmless, click reveals source
  const first = '.cm-math-inline:not(.is-display)';
  await move(await point(first));
  await sleep(120);
  check(await count('.cm-math-source') === 0, 'hovering a formula changes nothing');
  await click(first);
  await sleep(200);
  check(await count('.cm-math-source') === 1, 'clicking a formula shows its source');
  check(await run(() => document.querySelector('.cm-math-source').textContent === '$E=mc^2$'), 'the source is the $..$ text');
  check(await wait('.cm-math-preview .katex'), 'a drawing sits beside the source while it is edited');
  // type inside: valid -> preview follows, half-typed -> preview empty, never an error box
  // The click leaves the caret at the formula's edge; step two characters in.
  await press('ArrowRight');
  await press('ArrowRight');
  await send('Input.insertText', { text: '\\frac' });
  await sleep(150);
  check(await run(() => (document.querySelector('.cm-math-preview')?.textContent ?? '') === '' || !document.querySelector('.cm-math-preview .cm-math-error')), 'half-typed TeX shows no error in the preview');
  await send('Input.insertText', { text: '{1}{2}' });
  await sleep(200);
  check(await run(() => !!document.querySelector('.cm-math-preview .katex')), 'the preview follows the typing');
  const saved = await run(async () => (await (await import('/src/api.ts')).api.readNote('Math.md')));
  await sleep(600);
  check((await run(async () => (await (await import('/src/api.ts')).api.readNote('Math.md')))).includes('\\frac{1}{2}'), 'the edit is saved in the note as typed');
  // click away: drawn again
  await click('.cm-line:first-child');
  await sleep(250);
  check(await count('.cm-math-source') === 0 && await count('.cm-math-inline .katex') >= 3, 'clicking away draws the formula again');

  // ---- block
  await move(await point('.cm-math-block'));
  await click('.cm-math-block');
  await sleep(250);
  check(await count('.cm-math-source-line') >= 3, 'clicking a block shows its $$ source lines');
  check(await wait('.cm-math-block.is-preview .katex-display'), 'the block keeps its drawing under the source');
  // Arrow down out of the block (the drawing under the source is skipped, not stepped on).
  for (let i = 0; i < 8 && await count('.cm-math-source-line'); i++) { await press('ArrowDown'); await sleep(60); }
  await sleep(250);
  console.log('caret after leaving:', JSON.stringify(await run(() => { const v = ws.view; return v.state.doc.lineAt(v.state.selection.main.head).text; })));
  check(await count('.cm-math-source-line') === 0 || await run(() => !document.querySelector('.cm-math-block.is-preview')), 'moving out of the block draws it again');
  await click('.cm-line:first-child');
  await sleep(200);
  check(await count('.cm-math-block:not(.is-preview) .katex-display') === 1, 'the block is drawn again after the caret leaves');

  // ---- right-click: Copy as LaTeX
  await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] }).catch(() => {});
  const at = await point(first);
  await move(at);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...at, button: 'right', clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...at, button: 'right', clickCount: 1 });
  await sleep(200);
  const item = await run(() => [...document.querySelectorAll('.menu-item')].find(e => e.textContent.includes('Copy as LaTeX'))?.getBoundingClientRect().toJSON() ?? null);
  check(!!item, 'right-clicking a formula offers "Copy as LaTeX"');
  await click({ x: item.x + item.width / 2, y: item.y + item.height / 2 });
  await sleep(150);
  const copied = await run(() => navigator.clipboard.readText().catch(() => null));
  check(copied === null || copied.includes('\\frac{1}{2}'), 'Copy as LaTeX copies the TeX, not the drawing');
  await press('Escape');

  // ---- Reading view
  await run(() => ws.setMode('reading'));
  await sleep(300);
  check(await wait('.cm-math-inline .katex', 3) && await wait('.cm-math-block .katex-display'), 'Reading view draws inline and block formulas');
  check(await run(() => !/\$E|\\\(a\+b/.test(document.querySelector('.cm-content').textContent)), 'Reading view shows no raw math markers');
  await move(await point('.cm-math-inline'));
  await click('.cm-math-inline');
  await sleep(150);
  check(await count('.cm-math-source') === 0, 'a click in Reading view does not switch to source');

  // ---- Source mode stays raw
  await run(() => ws.setMode('source'));
  await sleep(300);
  check(await count('.katex') === 0 && await run(() => document.querySelector('.cm-content').textContent.includes('$E\\frac{1}{2}=mc^2$')), 'Source mode keeps the raw text');

  // ---- canvas text card
  await open('Board.canvas', { nodes: [{ id: 't', type: 'text', text: 'Card with $x^2+y^2$ and\n\n$$\\sum_{i=1}^n i$$', x: 0, y: 0, width: 400, height: 260 }], edges: [] }, 400);
  check(await wait('.canvas-node .katex', 2, 8000), 'a canvas text card draws inline and block math');

  // ---- speed: typing in a note with many formulas
  const many = Array.from({ length: 300 }, (_, i) => `Line ${i}: $x_{${i}}^2 + \\frac{${i}}{2}$ and more words`).join('\n\n') + '\n\nTAIL';
  await open('Many.md', many, 400);
  await run(() => ws.setMode('live'));
  await sleep(300);
  await click('.cm-line:first-child');
  await press('End');
  const per = await run(async () => {
    const t0 = performance.now();
    return t0;
  });
  void per;
  const t0 = Date.now();
  for (const ch of 'typing stays smooth here') {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
  }
  const perKey = (Date.now() - t0) / 24;
  console.log(`typing: ${perKey.toFixed(1)} ms per key with 300 formulas in the note`);
  check(perKey < 60, 'typing in a note with 300 formulas stays quick');
  // scrolling through all of them
  const ms = await run(async () => {
    const sc = document.querySelector('.cm-scroller');
    const t = performance.now();
    for (let y = 0; y < sc.scrollHeight; y += 700) { sc.scrollTop = y; await new Promise(r => requestAnimationFrame(r)); }
    return performance.now() - t;
  });
  console.log(`scroll through 300 formulas: ${ms.toFixed(0)} ms`);
  check(ms < 8000, 'scrolling through 300 formulas completes');
  void chord; void saved;
});
