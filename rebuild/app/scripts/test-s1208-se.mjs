// S1208 SE: Enter on an empty quote or callout line leaves the quote at once, typed with native key
// events against the mock vault, with the note's file read back after each step.
// - Callout: `> [!note] Call`, Enter, `Bring the plan.`, Enter, Enter. The second Enter removes the
//   empty `> ` and leaves a blank line, so the text typed next is its own paragraph, not a lazy
//   continuation of the callout (it was `> [!note] Call\n> Bring the plan.\n>\n> `, a third Enter needed).
// - Plain quote: the same with one Enter on the empty `> ` line.
// - Nested quote: Enter on an empty `> > ` line steps out one level (a `>` line between, so the next
//   line is not the inner quote's paragraph); Enter on the then empty `> ` line leaves the quote.
// - An empty `> ` line between two quote lines splits the quote with the caret on its own line.
// - Lists keep their behavior: Enter on an empty item ends the list without a blank line, also in a quote.
// - Inside a fenced code block `> ` is text: Enter adds a line and removes nothing.
// Review r1:
// - The file is checked right after the Enter that leaves the callout, and one Ctrl+Z brings the
//   empty `> ` line back.
// - A nonbreaking space typed on a quote line is text: Enter keeps it and continues the quote (the
//   first fix cleared the line; CodeMirror's command trimmed it on c8158f5).
// - Two empty quote lines in a row with indented marks (` >`) end the quote; CodeMirror went on.
// Review r2:
// - Two carets (a Ctrl+click adds the second): Enter keeps the nonbreaking space at the caret that
//   is not the main one too.
// - `- [` U+00A0 `] text`, Enter: a plain `- ` bullet, not a task box.
// Review r3:
// - `<` U+00A0 `ddress> literal`, then `> y` U+00A0 `z` with the caret after `y`: Enter splits the quote
//   and keeps the U+00A0 (with "a" in its place `<address>` opened an HTML block, and the default Enter
//   dropped it).
// - After the two-caret Enter, the main caret is still the one that was main.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, chord, click, check, open }) => {
  const wait = async (fn, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await fn()) return true; await sleep(50); } return false; };
  const type = async text => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      await sleep(15);
    }
    await sleep(100);
  };
  const enter = async () => { await press('Enter'); await sleep(80); };
  // The editor's text with `|` at the caret.
  const at = () => run(() => { const s = ws.view.state, h = s.selection.main.head, d = s.doc.toString(); return d.slice(0, h) + '|' + d.slice(h); });
  // The note's file, and the file once the editor's text has been saved.
  const read = () => run(async () => { const { api } = await import('/src/api.ts'); return api.readNote(ws.active.path); });
  const saved = async () => { const want = await run(() => ws.view.state.doc.toString()); await wait(async () => (await read()) === want, 3000); return read(); };
  // Where the parse tree puts a line: its innermost block, and how many quotes it is in.
  const blockOf = line => run(async line => {
    const { syntaxTree } = await import('/node_modules/.vite/deps/@codemirror_language.js');
    const s = ws.view.state, l = s.doc.line(line);
    let quotes = 0, block = null;
    for (let n = syntaxTree(s).resolveInner(l.to, -1); n; n = n.parent) {
      if (!block && /^(Paragraph|Blockquote|ListItem|FencedCode)$/.test(n.name)) block = n.name;
      if (n.name === 'Blockquote') quotes++;
    }
    return { block, quotes };
  }, line);
  // A new note, focused, the caret at its end.
  const start = async (name, source = '') => {
    await open(name, source, 250);
    await run(() => ws.setMode('live'));
    await click('.cm-content');
    await run(() => { ws.view.focus(); ws.view.dispatch({ selection: { anchor: ws.view.state.doc.length } }); });
    await sleep(100);
  };

  // The finding's steps, in a callout.
  await start('SE Callout.md');
  await type('> [!note] Call');
  await enter();
  await type('Bring the plan.');
  await enter();
  check(await at() === '> [!note] Call\n> Bring the plan.\n> |', `Enter after a callout line continues the callout (${JSON.stringify(await at())})`);
  await enter();
  check(await at() === '> [!note] Call\n> Bring the plan.\n\n|', `Enter on the empty callout line leaves the callout at once, with a blank line after it (${JSON.stringify(await at())})`);
  check(await saved() === '> [!note] Call\n> Bring the plan.\n\n', `right after that Enter the file holds the callout and a blank line (${JSON.stringify(await read())})`);
  await chord('z'); await sleep(150);
  check(await at() === '> [!note] Call\n> Bring the plan.\n> |', `one Ctrl+Z brings the empty callout line back with the caret on it (${JSON.stringify(await at())})`);
  await enter();
  check(await at() === '> [!note] Call\n> Bring the plan.\n\n|', `Enter there leaves the callout again (${JSON.stringify(await at())})`);
  await type('Next');
  check(await saved() === '> [!note] Call\n> Bring the plan.\n\nNext', `the file holds the callout, a blank line and the new line, with no stray ">" (${JSON.stringify(await read())})`);
  const next = await blockOf(4);
  check(next.block === 'Paragraph' && next.quotes === 0, `the line typed next is its own paragraph, outside the callout (${JSON.stringify(next)})`);
  // With the caret on the new line the callout is drawn: its box holds its own lines and not "Next",
  // which is drawn below it.
  const drawn = () => run(() => {
    const box = document.querySelector('.cm-content .callout'), next = [...document.querySelectorAll('.cm-content > .cm-line')].find(l => l.textContent === 'Next');
    return box && { body: box.querySelector('.callout-content')?.textContent ?? '', next: !!next && !box.contains(next) && next.getBoundingClientRect().top >= box.getBoundingClientRect().bottom };
  });
  check(await wait(async () => { const d = await drawn(); return d && /Bring the plan/.test(d.body) && !/Next/.test(d.body) && d.next; }), `drawn as a callout, the box holds its own lines and the new line is below it (${JSON.stringify(await drawn())})`);

  // A plain quote.
  await start('SE Quote.md');
  await type('> A quote');
  await enter();
  await enter();
  check(await at() === '> A quote\n\n|', `Enter on the empty quote line leaves the quote at once (${JSON.stringify(await at())})`);
  await type('After');
  check(await saved() === '> A quote\n\nAfter', `the file: the quote, a blank line, the new paragraph (${JSON.stringify(await read())})`);

  // A nested quote steps out one level at a time.
  await start('SE Nested.md');
  await type('> Outer');
  await enter();
  await type('> Inner');
  await enter();
  check(await at() === '> Outer\n> > Inner\n> > |', `Enter in a nested quote continues it (${JSON.stringify(await at())})`);
  await enter();
  check(await at() === '> Outer\n> > Inner\n>\n> |', `Enter on the empty nested line steps out one level, with a ">" line between (${JSON.stringify(await at())})`);
  await type('Back out');
  const back = await blockOf(4);
  check(back.block === 'Paragraph' && back.quotes === 1, `the line typed there is in the outer quote only (${JSON.stringify(back)})`);
  await enter();
  await enter();
  check(await at() === '> Outer\n> > Inner\n>\n> Back out\n\n|', `Enter on the empty outer line leaves the quote (${JSON.stringify(await at())})`);
  check(await saved() === '> Outer\n> > Inner\n>\n> Back out\n\n', 'the nested quote file is as typed');

  // An empty quote line in the middle of a quote splits it there.
  await start('SE Split.md', '> one\n> \n> two');
  await run(() => ws.view.dispatch({ selection: { anchor: ws.view.state.doc.line(2).to } }));
  await enter();
  check(await at() === '> one\n\n|\n> two', `Enter on an empty quote line between quote lines splits the quote (${JSON.stringify(await at())})`);
  await type('between');
  check(await saved() === '> one\n\nbetween\n> two', 'the split quote file holds the line typed between');

  // Lists are unchanged: Enter on an empty item ends the list without a blank line, in a quote too.
  await start('SE List.md');
  await type('- a');
  await enter();
  await enter();
  check(await at() === '- a\n|', `Enter on an empty list item ends the list without a blank line (${JSON.stringify(await at())})`);
  await start('SE Quoted list.md');
  await type('> - a');
  await enter();
  check(await at() === '> - a\n> - |', `a list in a quote continues (${JSON.stringify(await at())})`);
  await enter();
  check(await at() === '> - a\n> |', `Enter on its empty item ends the list and stays in the quote (${JSON.stringify(await at())})`);
  await enter();
  check(await at() === '> - a\n\n|', `Enter on the then empty quote line leaves the quote (${JSON.stringify(await at())})`);

  // A nonbreaking space typed on a quote line is text, kept by Enter.
  await start('SE Nbsp.md');
  await type('> a');
  await enter();
  await type('\u00a0');
  check(await at() === '> a\n> \u00a0|', `a nonbreaking space typed on the new quote line (${JSON.stringify(await at())})`);
  await enter();
  check(await at() === '> a\n> \u00a0\n> |', `Enter keeps the nonbreaking space and continues the quote (${JSON.stringify(await at())})`);
  check(await saved() === '> a\n> \u00a0\n> ', `the file keeps the nonbreaking space (${JSON.stringify(await read())})`);
  await type('\u00a0>');
  await enter();
  check(await at() === '> a\n> \u00a0\n> \u00a0>\n> |', `a ">" after a nonbreaking space is text too: kept (${JSON.stringify(await at())})`);

  // A box with a nonbreaking space in it is no task: Enter continues a plain bullet.
  await start('SE Box.md');
  await type('- [\u00a0');
  await press('End');
  await type(' text');
  check(await at() === '- [\u00a0] text|', `typed a bullet with a nonbreaking space in brackets (${JSON.stringify(await at())})`);
  await enter();
  check(await at() === '- [\u00a0] text\n- |', `Enter continues it with a plain "- ", no task box (${JSON.stringify(await at())})`);

  // Two carets: a click after the nonbreaking space, then Ctrl+click adds the main caret on another
  // line, so the caret by the nonbreaking space is not the main one.
  await start('SE Carets.md', '> a\n> \u00a0\n\n> b');
  const coords = pos => run(pos => { const c = ws.view.coordsAtPos(pos, -1); return { x: Math.round(c.right), y: Math.round((c.top + c.bottom) / 2) }; }, pos);
  await click(await coords(7)); await sleep(100);
  const p = await coords(12);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...p, modifiers: 2 });
  for (const t of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type: t, ...p, button: 'left', clickCount: 1, modifiers: 2 });
  await sleep(150);
  const carets = await run(() => ({ all: ws.view.state.selection.ranges.map(r => r.head), main: ws.view.state.selection.main.head }));
  check(JSON.stringify(carets.all) === '[7,12]' && carets.main === 12, `Ctrl+click adds the main caret on the last line; the other stays after the nonbreaking space (${JSON.stringify(carets)})`);
  await enter();
  check(await run(() => ws.view.state.doc.toString()) === '> a\n> \u00a0\n> \n\n> b\n> ', `Enter continues both quotes and keeps the nonbreaking space (${JSON.stringify(await run(() => ws.view.state.doc.toString()))})`);
  check(await saved() === '> a\n> \u00a0\n> \n\n> b\n> ', 'the file keeps it too');
  const mainAfter = await run(() => ({ all: ws.view.state.selection.ranges.map(r => r.head), main: ws.view.state.selection.main.head }));
  check(JSON.stringify(mainAfter.all) === '[10,18]' && mainAfter.main === 18, `after Enter both carets are on the new lines, the main one still main (${JSON.stringify(mainAfter)})`);

  // Text that would be an HTML block with a letter in place of the U+00A0 is read as it is.
  await start('SE Html.md');
  await type('<\u00a0ddress> literal');
  await enter();
  await type('> y\u00a0z');
  await press('ArrowLeft'); await press('ArrowLeft'); await sleep(100);
  check(await at() === '<\u00a0ddress> literal\n> y|\u00a0z', `typed the text line and the quote, caret after "y" (${JSON.stringify(await at())})`);
  await enter();
  check(await at() === '<\u00a0ddress> literal\n> y\n> |\u00a0z', `Enter splits the quote and keeps the nonbreaking space (${JSON.stringify(await at())})`);
  check(await saved() === '<\u00a0ddress> literal\n> y\n> \u00a0z', `the file keeps it (${JSON.stringify(await read())})`);

  // Two empty quote lines in a row with indented marks.
  await start('SE Indented.md', '> text\n >\n > ');
  await enter();
  check(await at() === '> text\n\n |', `Enter on the second of two indented empty quote lines ends the quote (${JSON.stringify(await at())})`);
  await type('Out');
  const out = await blockOf(3);
  check(out.block === 'Paragraph' && out.quotes === 0, `the line typed next is outside the quote (${JSON.stringify(out)})`);

  // In a fenced code block "> " is text.
  await start('SE Code.md', '```\n> \n```');
  await run(() => ws.view.dispatch({ selection: { anchor: ws.view.state.doc.line(2).to } }));
  await enter();
  check((await at()).startsWith('```\n> \n') && (await at()).endsWith('\n```'), `Enter on "> " in a code block adds a line and removes nothing (${JSON.stringify(await at())})`);
});
