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
// Review r4:
// - `$$`, a U+00A0 line, `> y` U+00A0 `z`, `> $$` (given; the caret moved by keys): Enter after `y` splits the quote and keeps the U+00A0
//   (with "a" in the copy, the math block reached its closer and swallowed the quote).
// - In a code block CodeMirror's default Enter keeps the U+00A0 after the caret.
// - Two carets, one in a quote before a U+00A0 and one in plain text: the default Enter keeps it.
// - Two carets around one U+00A0 in a quote: three quote lines, the U+00A0 on the middle one.
// Review r5:
// - Carets after `> *` U+00A0 `*` and after `- ` U+00A0: the first caret's copy is rejected (emphasis);
//   the list item still continues and keeps its U+00A0.
// - A U+00A0 selected with Shift+Left or Shift+Right is replaced by Enter.
// - Two carets before two U+00A0 in plain text: each U+00A0 stays after its own caret.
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

  // Review r4. A U+00A0 line is blank to the math block's lookahead, so "$$" does not reach its closer and
  // the quote line is a quote; with "a" in the copy CodeMirror read, the math block swallowed it.
  const state = () => run(() => { const s = ws.view.state, d = s.doc.toString(); let out = d; for (const r of [...s.selection.ranges].reverse()) out = out.slice(0, r.head) + '|' + out.slice(r.head); return { doc: out, main: s.selection.mainIndex }; });
  const caretsAt = async (a, ...more) => {
    // A click, then a Ctrl+click for each other spot: just right of each spot, in the left half of the
    // character after it, or past the end of the line for a spot at its end.
    const xy = pos => run(pos => { const s = ws.view.state, end = s.doc.lineAt(pos).to === pos, c = ws.view.coordsAtPos(pos, end ? -1 : 1); return { x: Math.round(end ? c.right + 40 : c.left + 1), y: Math.round((c.top + c.bottom) / 2) }; }, pos);
    await click(await xy(a)); await sleep(100);
    for (const b of more) {
      const q = await xy(b);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...q, modifiers: 2 });
      for (const t of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type: t, ...q, button: 'left', clickCount: 1, modifiers: 2 });
      await sleep(150);
    }
  };
  // One Ctrl+Z, then the note's text.
  const undoOnce = async () => { await chord('z'); await sleep(150); return run(() => ws.view.state.doc.toString()); };
  // (Typed, "$$" and Enter would open a math block with its closer: the note is given, the caret moved by keys.)
  await start('SE Math.md', '$$\n\u00a0\n> y\u00a0z\n> $$');
  await chord('Home'); await press('ArrowDown'); await press('ArrowDown'); await press('End'); await press('ArrowLeft'); await press('ArrowLeft'); await sleep(100);
  check(await at() === '$$\n\u00a0\n> y|\u00a0z\n> $$', `"$$", a U+00A0 line, a quote and "$$", caret after "y" (${JSON.stringify(await at())})`);
  check((await blockOf(3)).quotes === 1, `the quote line is a quote (${JSON.stringify(await blockOf(3))})`);
  await enter();
  check(await at() === '$$\n\u00a0\n> y\n> |\u00a0z\n> $$', `Enter splits the quote and keeps the U+00A0 (${JSON.stringify(await at())})`);
  check(await saved() === '$$\n\u00a0\n> y\n> \u00a0z\n> $$', `the file keeps it (${JSON.stringify(await read())})`);

  // CodeMirror's default Enter in a code block: the U+00A0 after the caret starts the new line.
  await start('SE Fence.md');
  await type('```'); await enter(); await type('y\u00a0z');
  await press('ArrowLeft'); await press('ArrowLeft'); await sleep(100);
  check(/^```\ny\|\u00a0z\n```\n?$/.test(await at()), `typed a code block, caret after "y" (${JSON.stringify(await at())})`);
  await enter();
  check(/^```\ny\n\|\u00a0z\n```\n?$/.test(await at()), `Enter keeps the U+00A0 (${JSON.stringify(await at())})`);
  check(/^```\ny\n\u00a0z\n```\n?$/.test(await saved()), `the file keeps it (${JSON.stringify(await read())})`);

  // A caret in plain text makes CodeMirror's command decline for both carets: the default Enter runs
  // for the quote's caret too, and keeps its U+00A0.
  await start('SE Decline.md');
  await type('> y\u00a0z'); await enter(); await enter(); await type('plain text');
  check(await at() === '> y\u00a0z\n\nplain text|', `typed a quote and a plain line (${JSON.stringify(await at())})`);
  await caretsAt(3, 17);
  check(JSON.stringify(await state()) === JSON.stringify({ doc: '> y|\u00a0z\n\nplain text|', main: 1 }), `carets after "y" and at the end of the plain line (${JSON.stringify(await state())})`);
  await enter();
  check(JSON.stringify(await state()) === JSON.stringify({ doc: '> y\n|\u00a0z\n\nplain text\n|', main: 1 }), `Enter keeps the U+00A0 at the quote's caret; the main caret stays main (${JSON.stringify(await state())})`);
  check(await saved() === '> y\n\u00a0z\n\nplain text\n', `the file keeps it (${JSON.stringify(await read())})`);

  // Two carets around one U+00A0: each caret's own edit keeps its place.
  await start('SE Around.md');
  await type('> a\u00a0b');
  await caretsAt(3, 4);
  check(JSON.stringify(await state()) === JSON.stringify({ doc: '> a|\u00a0|b', main: 1 }), `carets before and after the U+00A0 (${JSON.stringify(await state())})`);
  await enter();
  check(JSON.stringify(await state()) === JSON.stringify({ doc: '> a\n> |\u00a0\n> |b', main: 1 }), `Enter gives three quote lines, the U+00A0 on the middle one (${JSON.stringify(await state())})`);
  check(await saved() === '> a\n> \u00a0\n> b', `the file too (${JSON.stringify(await read())})`);

  // Review r5. "*" U+00A0 "*" read as "*a*" is emphasis, so that caret reads the note as it is; the
  // other caret's "- " U+00A0 must still continue the list, not be cleared as an empty item.
  await start('SE Emph.md', '> *\u00a0*\n\n- \u00a0');
  await caretsAt(5, 10);
  check(JSON.stringify(await state()) === JSON.stringify({ doc: '> *\u00a0*|\n\n- \u00a0|', main: 1 }), `carets at the ends of the quote and the item (${JSON.stringify(await state())})`);
  await enter();
  check(JSON.stringify(await state()) === JSON.stringify({ doc: '> *\u00a0*\n> |\n\n- \u00a0\n- |', main: 1 }), `Enter continues both and keeps every U+00A0 (${JSON.stringify(await state())})`);
  check(await saved() === '> *\u00a0*\n> \n\n- \u00a0\n- ', `the file too (${JSON.stringify(await read())})`);
  check(await undoOnce() === '> *\u00a0*\n\n- \u00a0', `one Ctrl+Z takes back both carets' lines (r6) (${JSON.stringify(await state())})`);

  // A selected U+00A0 is replaced by Enter, selected either way; and (r6) by Shift+Enter, and one
  // Ctrl+Z brings it back. (r6) A selected emoji is two UTF-16 units: the U+00A0 after it stays.
  for (const [what, text, sel, after] of [['U+00A0', 'x\u00a0y', [2, 1], 'x\n|y'], ['emoji', 'x\u{1F600}\u00a0y', [3, 1], 'x\n|\u00a0y']]) {
    for (const [side, keys] of [['Left', ['ArrowLeft']], ['Right', ['ArrowLeft', 'ArrowLeft']]]) {
      for (const shift of [false, true]) {
        const name = `SE Select ${what === 'emoji' ? 'Emoji ' : ''}${side}${shift ? ' Shift' : ''}.md`;
        await start(name);
        await type(text);
        if (what === 'emoji') await press('ArrowLeft');
        for (const k of keys) await press(k);
        await press(side === 'Left' ? 'ArrowLeft' : 'ArrowRight', 8); await sleep(100);
        const got = await run(() => { const r = ws.view.state.selection.main; return [r.anchor, r.head]; });
        const want = side === 'Left' ? sel : [sel[1], sel[0]];
        check(JSON.stringify(got) === JSON.stringify(want), `${name}: Shift+arrow selects the ${what} (${JSON.stringify(got)})`);
        await press('Enter', shift ? 8 : 0); await sleep(80);
        check(await at() === after, `${name}: ${shift ? 'Shift+Enter' : 'Enter'} replaces it (${JSON.stringify(await at())})`);
        check(await saved() === after.replace('|', ''), `${name}: the file too (${JSON.stringify(await read())})`);
        check(await undoOnce() === text, `${name}: one Ctrl+Z brings it back (${JSON.stringify(await at())})`);
      }
    }
  }

  // Overlapping blanks: two carets, each before a U+00A0 in plain text; the default Enter's scans overlap.
  await start('SE Overlap.md');
  await type('y\u00a0\u00a0z');
  await caretsAt(1, 2);
  check(JSON.stringify(await state()) === JSON.stringify({ doc: 'y|\u00a0|\u00a0z', main: 1 }), `carets before each U+00A0 (${JSON.stringify(await state())})`);
  await enter();
  check(JSON.stringify(await state()) === JSON.stringify({ doc: 'y\n|\u00a0\n|\u00a0z', main: 1 }), `Enter keeps each U+00A0 after its own caret (${JSON.stringify(await state())})`);
  check(await saved() === 'y\n\u00a0\n\u00a0z', `the file too (${JSON.stringify(await read())})`);
  check(await undoOnce() === 'y\u00a0\u00a0z', `one Ctrl+Z takes it back (r6) (${JSON.stringify(await state())})`);
  check(JSON.stringify(await state()) === JSON.stringify({ doc: 'y|\u00a0|\u00a0z', main: 1 }), `with both carets back (${JSON.stringify(await state())})`);
  await press('Enter', 8); await sleep(80);
  check(JSON.stringify(await state()) === JSON.stringify({ doc: 'y\n|\u00a0\n|\u00a0z', main: 1 }), `Shift+Enter does the same (${JSON.stringify(await state())})`);
  check(await saved() === 'y\n\u00a0\n\u00a0z', `the file too (${JSON.stringify(await read())})`);

  // Review r6. Carets on three items of an ordered list: CodeMirror's commands for the first two both
  // renumber "3." ("44. c"), so the markup command steps aside and the default Enter keeps every marker.
  await start('SE Ordered.md', '1. a\n2. b\n3. c');
  await caretsAt(4, 9, 14);
  check(JSON.stringify(await state()) === JSON.stringify({ doc: '1. a|\n2. b|\n3. c|', main: 2 }), `carets at the ends of three items (${JSON.stringify(await state())})`);
  await enter();
  check(JSON.stringify(await state()) === JSON.stringify({ doc: '1. a\n|\n2. b\n|\n3. c\n|', main: 2 }), `Enter adds a line at each caret and leaves every marker as it was (${JSON.stringify(await state())})`);
  check(await saved() === '1. a\n\n2. b\n\n3. c\n', `the file too (${JSON.stringify(await read())})`);
  check(await undoOnce() === '1. a\n2. b\n3. c', `one Ctrl+Z takes it back (${JSON.stringify(await state())})`);
  // Two empty quote lines, a caret on each: the second caret's command would clear the first line's ">".
  await start('SE Quote Pair.md', '> a\n> \n> ');
  await caretsAt(6, 9);
  check(JSON.stringify(await state()) === JSON.stringify({ doc: '> a\n> |\n> |', main: 1 }), `carets on two empty quote lines (${JSON.stringify(await state())})`);
  await enter();
  check(JSON.stringify(await state()) === JSON.stringify({ doc: '> a\n> \n|\n> \n|', main: 1 }), `Enter keeps both ">" marks (${JSON.stringify(await state())})`);
  check(await saved() === '> a\n> \n\n> \n', `the file too (${JSON.stringify(await read())})`);
  check(await undoOnce() === '> a\n> \n> ', `one Ctrl+Z takes it back (${JSON.stringify(await state())})`);
  // Review r7. Two carets around an ordinary space on one line: one inserts at the space, the other
  // trims it. Those compose, so both continue the quote (and both bullets).
  for (const [name, mark] of [['SE Same Line.md', '>'], ['SE Same Item.md', '-']]) {
    await start(name, `${mark} a b`);
    await caretsAt(3, 4);
    check(JSON.stringify(await state()) === JSON.stringify({ doc: `${mark} a| |b`, main: 1 }), `${name}: carets either side of the space (${JSON.stringify(await state())})`);
    await enter();
    check(JSON.stringify(await state()) === JSON.stringify({ doc: `${mark} a\n${mark} |\n${mark} |b`, main: 1 }), `${name}: Enter continues at both carets (${JSON.stringify(await state())})`);
    check(await saved() === `${mark} a\n${mark} \n${mark} b`, `${name}: the file too (${JSON.stringify(await read())})`);
    check(await undoOnce() === `${mark} a b`, `${name}: one Ctrl+Z takes it back (${JSON.stringify(await state())})`);
    check(JSON.stringify(await state()) === JSON.stringify({ doc: `${mark} a| |b`, main: 1 }), `${name}: with both carets (${JSON.stringify(await state())})`);
    await enter();
    await type('x');
    check(await saved() === `${mark} a\n${mark} x\n${mark} xb`, `${name}: typing goes in at both new lines (${JSON.stringify(await read())})`);
  }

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
