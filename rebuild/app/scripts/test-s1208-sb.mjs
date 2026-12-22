// S1208 SB: fixes from the fourth real-app day, with native pointer and key input against the
// mock vault.
// - A click on a heading in the outline, or on a [[Note#Heading]] link (from another note or within
//   the note), puts that heading at the top of the view (as Obsidian does), and the outline then
//   marks that heading as the current section (it marks the section at the top edge, so a centred
//   heading left the one above it marked).
// - A link to a block ([[Note#^id]]) still puts the block in the middle of the view (review r1).
// - A heading in the last screenful cannot reach the top. After a jump to one (outline click or
//   link), while the view cannot scroll any further, the outline marks that heading (review r1).
//   That includes a short note with no scroll range, and a second jump that does not scroll at all.
//   The rule lasts only as long as the jump: moving the caret or scrolling away and back returns
//   to the top-edge rule (review r2). So does any wheel over the note, also at the scroll limit
//   where nothing moves, scrolling while the outline is hidden, and a caret moved without the
//   pointer or a key (review r3). A keyboard scroll that leaves the caret where it is (Reading view)
//   and a scrollbar drag end it too; a click in the note's side padding, which scrolls nothing, and a
//   scroll the user did not make do not (review r4). In the editor or the find field, a key that moves
//   neither the caret nor the view keeps it; a padding click beside another line moves the caret and
//   ends it; the scrollbar test leaves borders out and finds a left-side scrollbar (review r5).
//   Each Reading-view key has its own jump; a key that moves nothing is not credited with a correction
//   in the next frame; PageDown on a control ends the jump even if its scroll comes late; Space on a
//   button keeps it; no overlay guess, and an overflow: hidden gutter is not a scrollbar (review r6).
//   A key on a widget inside the note's content is the control's, not the editor's or the reading
//   surface's: PageUp or ArrowUp on the Properties heading (Live Preview) or on Reading view's Copy
//   button ends the jump with the caret left alone (ArrowUp shown to scroll); Space that folds the
//   properties or presses Copy, and a Page key a handler takes, keep it (review r7).
// - Ctrl+H with the caret in the find field opens the replace row and moves the caret into it.
// - The replace row reads like the find row: its field has the same box, and its buttons say
//   "Replace" and "Replace all" in the normal text colour (they were lowercase in the button's
//   default colour, dark on the dark theme).
import { withBrowser, sleep } from './browser.mjs';

// Point 20.6 carries the block id ^mid, with 19 sections above it and 20 below.
const item = (n, i) => `- Point ${n}.${i + 1}: some words about the topic.${n === 20 && i === 5 ? ' ^mid' : ''}`;
const section = (n) => `## Section ${n}\n\n${Array.from({ length: 12 }, (_, i) => item(n, i)).join('\n')}\n`;
const LONG = `# SB long\n\nJump to [[#Section 33]] or to [[#^mid]].\n\n${Array.from({ length: 40 }, (_, i) => section(i + 1)).join('\n')}\n## Penultimate\n\nSee [[#Last words]] or back to [[#Penultimate]].\n\n## Last words\n\nA short last section.\n`;

await withBrowser(async ({ send, run, press, chord, click, move, point, check, open }) => {
  const target = (n, i) => `- Point ${n}.${i + 1}:`;
  const wait = async (fn, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await fn()) return true; await sleep(50); } return false; };
  // How far a line's text sits below the top of the scrolled note (`text` starts the line), whether
  // the caret is on that line, whether the note is scrolled to its end, and the outline's marked row.
  const where = (text) => run((text) => {
    const view = ws.view;
    const doc = view.state.doc.toString();
    const pos = doc.startsWith(text) ? 0 : doc.indexOf(`\n${text}`) + 1;
    const scroller = view.dom.closest('.view-content') ?? view.scrollDOM;
    const top = view.coordsAtPos(pos)?.top ?? NaN;
    const line = view.state.doc.lineAt(view.state.selection.main.head);
    return {
      offset: Math.round(top - scroller.getBoundingClientRect().top),
      height: Math.round(scroller.clientHeight),
      atEnd: scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2,
      marked: document.querySelector('.outline-item.is-active .tree-item-inner')?.textContent ?? '',
      caret: line.from === pos,
    };
  }, text);
  const atTop = (at) => at.offset >= 0 && at.offset < 40;
  const centred = (at) => Math.abs(at.offset - at.height / 2) < 80;
  // The middle of the rendered link whose text contains `text`, after scrolling the note to its top
  // (and waiting for CodeMirror to draw the lines there).
  const link = async (text, top = true) => {
    if (top) { await run(() => { (ws.view.dom.closest('.view-content') ?? ws.view.scrollDOM).scrollTop = 0; }); await sleep(150); }
    const find = () => run((text) => {
      const el = [...document.querySelectorAll('.cm-content .cm-wikilink')].find((e) => e.textContent.includes(text));
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, text);
    let p = null;
    await wait(async () => (p = await find()) !== null);
    if (!p) throw new Error(`no rendered link with "${text}": ${await run(() => [...document.querySelectorAll('.cm-content .cm-wikilink')].map((e) => e.textContent).join(' | '))}`);
    return p;
  };
  const clickAt = async (p) => { await move(p); await click(p); await sleep(400); };
  const outlineRow = (name) => run((name) => {
    const el = [...document.querySelectorAll('.outline-item')].find((r) => r.textContent === name);
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, name);

  // ---- outline click
  await open('SB long.md', LONG, 300);
  await run(() => grove.run('outline:open'));
  check(await wait(() => run(() => document.querySelectorAll('.outline-item').length === 43)), 'the outline lists the note, its 40 sections and the last two');
  await clickAt(await outlineRow('Section 20'));
  let at = await where('## Section 20\n');
  check(at.caret, 'a click on "Section 20" in the outline puts the caret on that heading');
  check(atTop(at), `the heading lands at the top of the view, not the middle (${at.offset}px below the top of ${at.height}px)`);
  check(at.marked === 'Section 20', `the outline marks the clicked heading as the current section (${at.marked})`);

  // ---- a [[Note#Heading]] link from another note
  await open('SB links.md', 'Go to [[SB long#Section 25]] now, or to [[SB long#^mid|the block]].\n', 300);
  await clickAt(await link('Section 25'));
  check(await wait(() => run(() => ws.active.path === 'SB long.md')), 'a click on the link opens the note');
  at = await where('## Section 25\n');
  check(at.caret, 'the caret is on the linked heading');
  check(atTop(at), `a link to a heading puts it at the top of the view (${at.offset}px below the top of ${at.height}px)`);
  check(at.marked === 'Section 25', `the outline marks the linked heading (${at.marked})`);

  // ---- a [[#Heading]] link within the note (the glide path), with a real click
  await clickAt(await link('Section 33'));
  at = await where('## Section 33\n');
  check(at.caret, 'a click on [[#Section 33]] in the note puts the caret on the heading');
  check(atTop(at), `a heading link within the note glides the heading to the top (${at.offset}px)`);
  check(at.marked === 'Section 33', `and the outline marks it (${at.marked})`);

  // ---- a block link stays centred, within the note and from another note
  await clickAt(await link('^mid'));
  at = await where(target(20, 5));
  check(at.caret, 'a click on [[#^mid]] puts the caret on the block');
  check(centred(at), `a block link within the note puts the block in the middle of the view, not the top (${at.offset}px of ${at.height}px)`);
  await run(() => ws.open('SB links.md'));
  await sleep(300);
  await clickAt(await link('the block'));
  check(await wait(() => run(() => ws.active.path === 'SB long.md')), 'a click on the block link opens the note');
  await sleep(300);
  at = await where(target(20, 5));
  check(at.caret, 'the caret is on the linked block');
  check(centred(at), `a block link from another note puts the block in the middle of the view (${at.offset}px of ${at.height}px)`);

  // ---- the last screenful: Penultimate and Last words cannot reach the top
  const edge = () => run(() => {
    const view = ws.view;
    const scroller = view.dom.closest('.view-content') ?? view.scrollDOM;
    const docTop = view.documentTop - scroller.getBoundingClientRect().top;
    const upTo = docTop >= 0 ? 0 : view.state.doc.lineAt(view.lineBlockAtHeight(-docTop).from).to;
    const above = [...view.state.doc.sliceString(0, upTo).matchAll(/^#+ (.*)$/gm)].pop()?.[1] ?? '';
    return { above, marked: document.querySelector('.outline-item.is-active .tree-item-inner')?.textContent ?? '' };
  });
  const editor = await run(() => { const r = (ws.view.dom.closest('.view-content') ?? ws.view.scrollDOM).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  const wheel = async (deltaY, times) => {
    await move(editor);
    for (let i = 0; i < times; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseWheel', ...editor, deltaX: 0, deltaY }); await sleep(60); }
    await sleep(250);
  };
  await clickAt(await outlineRow('Last words'));
  at = await where('## Last words\n');
  check(at.caret && at.atEnd && at.offset > 40 && at.offset < at.height, `a click on the last heading scrolls to the end, with the heading on screen (${at.offset}px of ${at.height}px)`);
  check(at.marked === 'Last words', `at the end of the note the outline marks the clicked last heading (${at.marked})`);
  const scrollTop = () => run(() => (ws.view.dom.closest('.view-content') ?? ws.view.scrollDOM).scrollTop);
  const endTop = await scrollTop();
  const atEnd = () => run(() => { const s = ws.view.dom.closest('.view-content') ?? ws.view.scrollDOM; return `${s.scrollTop}+${s.clientHeight}/${s.scrollHeight}:${s.scrollTop + s.clientHeight >= s.scrollHeight - 2}`; });
  // Two more jumps at the same scroll position, one from the outline and one from links in the note.
  await clickAt(await outlineRow('Penultimate'));
  at = await where('## Penultimate\n');
  check(at.caret && await scrollTop() === endTop, `a click on "Penultimate" in the outline moves the caret, not the scroll (${await scrollTop()} vs ${endTop})`);
  check(at.marked === 'Penultimate', `and the outline marks "Penultimate", not the heading jumped to before (${at.marked})`);
  await clickAt(await link('Last words', false));
  at = await where('## Last words\n');
  check(at.caret && await scrollTop() === endTop, 'a click on [[#Last words]] in the last screenful moves the caret, not the scroll');
  check(at.marked === 'Last words', `and the outline marks "Last words" (${at.marked})`);
  await clickAt(await link('Penultimate', false));
  at = await where('## Penultimate\n');
  check(at.caret && at.marked === 'Penultimate', `a click on [[#Penultimate]] at the same scroll marks "Penultimate" (${at.marked})`);

  // The jump ends when the user moves the caret: a click in the text under "Last words" (a section whose
  // heading is on screen below the top edge) marks the top-edge section, not the caret's.
  const textOf = await run((text) => {
    const line = [...document.querySelectorAll('.cm-content .cm-line')].find((l) => l.textContent.includes(text));
    const r = line.getBoundingClientRect();
    return { x: r.x + 60, y: r.y + r.height / 2 };
  }, 'A short last section.');
  await clickAt(textOf);
  let e = await edge();
  check(await run(() => ws.view.state.doc.lineAt(ws.view.state.selection.main.head).text === 'A short last section.'), 'a click in the text under "Last words" puts the caret there');
  check(e.marked === e.above && e.marked !== 'Last words' && e.marked !== 'Penultimate', `with the caret moved by the user, the outline marks the section at the top edge again (${e.marked}, top edge in ${e.above})`);
  // Review r2: a caret placed by the user is not a jump. Wheel up, then back to the end: still the top edge.
  await wheel(-150, 3);
  await wheel(150, 12);
  e = await edge();
  let end = await atEnd();
  check(end.endsWith(':true'), `the wheel brings the note back to its end (${end})`);
  check(e.marked === e.above && e.marked !== 'Last words', `back at the end after a scroll, the caret's section is not marked; the top edge is (${e.marked}, top edge in ${e.above})`);

  // A jump, then a scroll away and back: the jump has ended, the top-edge rule holds.
  await clickAt(await outlineRow('Last words'));
  check((await edge()).marked === 'Last words', 'a click on "Last words" in the outline marks it again');
  await wheel(-150, 3);
  e = await edge();
  check(e.marked !== 'Last words' && e.marked === e.above, `scrolled back up from the end, the outline marks the section at the top edge (${e.marked}, top edge in ${e.above})`);
  await wheel(150, 12);
  e = await edge();
  end = await atEnd();
  check(end.endsWith(':true') && e.marked === e.above && e.marked !== 'Last words', `scrolled back to the end, the old jump is over: the top edge is marked (${e.marked}, top edge in ${e.above}; ${end})`);

  // ---- review r3: a wheel at the scroll limit ends the jump, though nothing scrolls
  await clickAt(await outlineRow('Penultimate'));
  check((await edge()).marked === 'Penultimate', 'a click on "Penultimate" in the outline marks it');
  const before = await scrollTop();
  await wheel(150, 3);
  e = await edge();
  check(await scrollTop() === before, `a wheel down at the end of the note does not scroll it (${await scrollTop()} vs ${before})`);
  check(e.marked === e.above && e.marked !== 'Penultimate', `but it ends the jump: the outline marks the top-edge section (${e.marked}, top edge in ${e.above})`);

  // ---- review r3: scrolling while the outline is hidden ends the jump
  const sidebarButton = (label) => run((label) => {
    const el = [...document.querySelectorAll(`[aria-label="${label}"]`)].find((b) => b.offsetParent && b.getBoundingClientRect().x > innerWidth / 2);
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, label);
  await clickAt(await outlineRow('Last words'));
  check((await edge()).marked === 'Last words', 'a click on "Last words" in the outline marks it');
  const caret = await run(() => ws.view.state.selection.main.head);
  await clickAt(await sidebarButton('Backlinks'));
  check(await run(() => !document.querySelector('.outline-item')?.offsetParent), 'a click on "Backlinks" in the right sidebar hides the outline');
  await wheel(-150, 3);
  await wheel(150, 12);
  check((await atEnd()).endsWith(':true') && await run(() => ws.view.state.selection.main.head) === caret, 'the wheel scrolls the note up and back to its end, with the caret still on "Last words"');
  await clickAt(await sidebarButton('Outline'));
  check(await wait(() => run(() => !!document.querySelector('.outline-item.is-active'))), 'a click on "Outline" shows the outline again');
  await sleep(200);
  e = await edge();
  check(e.marked === e.above && e.marked !== 'Last words', `the jump made before the outline was hidden is over: the top edge is marked (${e.marked}, top edge in ${e.above})`);
  // The same with the whole right sidebar hidden and shown again.
  await clickAt(await outlineRow('Last words'));
  check((await edge()).marked === 'Last words', 'a click on "Last words" in the outline marks it again');
  await run(() => grove.run('app:toggle-right-sidebar'));
  await sleep(200);
  await wheel(-150, 3);
  await wheel(150, 12);
  await run(() => grove.run('app:toggle-right-sidebar'));
  await sleep(300);
  e = await edge();
  check((await atEnd()).endsWith(':true') && e.marked === e.above && e.marked !== 'Last words', `with the sidebar hidden while scrolling, the old jump is over too (${e.marked}, top edge in ${e.above})`);

  // ---- review r3: a caret moved without the pointer or a key (another surface, a command) ends the jump
  await clickAt(await outlineRow('Last words'));
  check((await edge()).marked === 'Last words', 'a click on "Last words" in the outline marks it once more');
  await run(() => { const doc = ws.view.state.doc.toString(); ws.view.dispatch({ selection: { anchor: doc.indexOf('A short last section.') + 2 } }); });
  await sleep(200);
  e = await edge();
  check(e.marked === e.above && e.marked !== 'Last words', `a selection set from elsewhere ends the jump: the top edge is marked (${e.marked}, top edge in ${e.above})`);

  // ---- review r4: a keyboard scroll in Reading view (the caret stays put) ends the jump
  const space = async (modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: ' ', code: 'Space', windowsVirtualKeyCode: 32, modifiers, ...(type === 'keyDown' ? { text: ' ' } : {}) });
    await sleep(120);
  };
  // The element a key goes to (the focused one), for the messages (review r7).
  const focused = () => run(() => {
    const a = document.activeElement;
    if (!a) return 'nothing';
    const cls = typeof a.className === 'string' && a.className.trim() ? `.${a.className.trim().split(/\s+/).join('.')}` : '';
    return `${a.tagName.toLowerCase()}${cls}${a.isContentEditable ? ' (editable)' : ''}`;
  });
  await run(() => grove.run('markdown:toggle-preview'));
  check(await wait(() => run(() => ws.active.mode === 'reading')), 'the note is in Reading view');
  await sleep(300);
  // Each key with a jump of its own (review r6), so each one is shown to end it.
  const readJump = async (when) => {
    await clickAt(await outlineRow('Last words'));
    await run(() => { const s = ws.view.dom.closest('.view-content'); s.scrollTop = s.scrollHeight; });
    await sleep(200);
    check((await edge()).marked === 'Last words', `Reading view, ${when}: a click on "Last words" in the outline marks it`);
    return { caret: await run(() => ws.view.state.selection.main.head), top: await scrollTop() };
  };
  const readEnded = async (what, at) => {
    const e = await edge();
    check(await run(() => ws.view.state.selection.main.head) === at.caret, `${what}: the caret never moved`);
    check(e.marked === e.above && e.marked !== 'Last words', `${what} ended the jump: the top edge is marked (${e.marked}, top edge in ${e.above})`);
  };
  let read = await readJump('Shift+Space');
  await space(8);
  check(await scrollTop() < read.top, `Shift+Space scrolls Reading view up (${await scrollTop()} from ${read.top}; key on ${await focused()})`);
  await run(() => { const s = ws.view.dom.closest('.view-content'); s.scrollTop = s.scrollHeight; });
  await sleep(200);
  await readEnded('Shift+Space', read);
  read = await readJump('Space at the bottom');
  await space();
  check(await scrollTop() === read.top, `Space at the bottom scrolls nothing (key on ${await focused()})`);
  await readEnded('Space at the bottom', read);
  // (End is no such case: in Reading view CodeMirror moves the caret to the line's end, so the caret rule could
  // end the jump as well.)
  await run(() => grove.run('markdown:toggle-preview'));
  check(await wait(() => run(() => ws.active.mode !== 'reading')), 'back in Live Preview');
  await sleep(300);

  // A fresh jump to "Last words" from the outline, with the note at its end.
  const jumpLast = async (when) => {
    await clickAt(await outlineRow('Last words'));
    await run(() => { const s = ws.view.dom.closest('.view-content'); s.scrollTop = s.scrollHeight; });
    await sleep(200);
    check((await edge()).marked === 'Last words', `${when}: a click on "Last words" in the outline marks it`);
  };
  const head = () => run(() => ws.view.state.selection.main.head);

  // ---- review r5: in the editor, a key that moves nothing (Home at the heading's start) keeps the jump
  await jumpLast('Live Preview, Home');
  let held = { caret: await head(), top: await scrollTop() };
  check(await run(() => document.activeElement?.closest('.cm-content')?.isContentEditable === true), 'the caret is in the editable note');
  await press('Home');
  await sleep(300);
  e = await edge();
  check(await head() === held.caret && await scrollTop() === held.top, `Home at the start of the heading moves neither the caret nor the view (key on ${await focused()})`);
  check(e.marked === 'Last words', `so the jump stands: "Last words" stays marked (${e.marked})`);

  // ---- review r6: Home that moves nothing, while a correction moves the view in the next frame, keeps the jump
  await jumpLast('Live Preview, Home during a correction');
  held = { caret: await head() };
  await run(() => {
    const s = ws.view.dom.closest('.view-content');
    window.addEventListener('keydown', () => requestAnimationFrame(() => { s.scrollTop -= 40; }), { once: true, capture: true });
  });
  await press('Home');
  await sleep(300);
  check(await head() === held.caret, `Home at the heading start leaves the caret where it was (key on ${await focused()})`);
  check(!(await atEnd()).endsWith(':true'), `the correction moved the view in the frame after the key (${await atEnd()})`);
  await run(() => { const s = ws.view.dom.closest('.view-content'); s.scrollTop = s.scrollHeight; });
  await sleep(200);
  e = await edge();
  check(e.marked === 'Last words', `the key is not credited with the correction: "Last words" stays marked (${e.marked})`);

  // ---- review r5: typing a space into the in-note find field keeps the jump
  await chord('f');
  check(await wait(() => run(() => document.activeElement?.getAttribute('name') === 'search')), 'Ctrl+F opens find in the note');
  await jumpLast('with find open');
  await clickAt(await point('.cm-search input[name=search]'));
  check(await run(() => document.activeElement?.getAttribute('name') === 'search' && !!ws.view.dom.closest('.view-content').contains(document.activeElement)), 'a click puts the caret in the find field, inside the note pane');
  held = { caret: await head(), top: await scrollTop() };
  // A query that matches nothing: find selects the nearest match as you type, and that moves the caret
  // (the caret rule, not the key, then ends the jump). Here only the keys themselves are in play.
  await run(() => { const f = document.activeElement; f.value = ''; f.dispatchEvent(new Event('input', { bubbles: true })); });
  for (const [ch, code, vk] of [['z', 'KeyZ', 90], ['q', 'KeyQ', 81], [' ', 'Space', 32]]) {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: ch, code, windowsVirtualKeyCode: vk, ...(type === 'keyDown' ? { text: ch } : {}) });
    await sleep(60);
  }
  await sleep(300);
  e = await edge();
  check(await run(() => document.activeElement?.value) === 'zq ', 'the keys, the space too, went into the find field');
  check(await head() === held.caret && await scrollTop() === held.top, `typing it moves neither the caret nor the view (caret ${held.caret} -> ${await head()}, top ${held.top} -> ${await scrollTop()}; keys on ${await focused()})`);
  check(e.marked === 'Last words', `so the jump stands: "Last words" stays marked (${e.marked})`);
  await press('Escape');
  check(await wait(() => run(() => !document.querySelector('.cm-search'))), 'Escape closes find');
  await sleep(200);

  // ---- review r4: a click in the side padding beside the heading (the scroller itself) leaves the jump
  await jumpLast('Live Preview, padding');
  const padBeside = (text) => run((text) => {
    const s = ws.view.dom.closest('.view-content');
    const r = s.getBoundingClientRect();
    // The last line with the text: "Last words" is also in the Penultimate paragraph's link, above the heading.
    const line = [...document.querySelectorAll('.cm-content .cm-line')].filter((l) => l.textContent.includes(text)).pop();
    const b = line.getBoundingClientRect();
    const p = { x: r.x + 8, y: b.y + b.height / 2 };
    return { ...p, own: document.elementFromPoint(p.x, p.y) === s, pos: ws.view.posAtDOM(line) };
  }, text);
  const pad = await padBeside('Last words');
  check(pad.own, 'the point 8px inside the note pane, beside the "Last words" heading, is its side padding (the scroller itself)');
  const padTop = await scrollTop();
  held = { caret: await head() };
  await clickAt(pad);
  e = await edge();
  check(await scrollTop() === padTop && await head() === held.caret, 'the click scrolls nothing and leaves the caret on the heading');
  check(e.marked === 'Last words', `a click in the side padding is not a scrollbar press: "Last words" stays marked (${e.marked})`);

  // ---- review r5: a click in the side padding beside another line moves the caret there, which ends the jump
  await jumpLast('Live Preview, padding beside another line');
  const other = await padBeside('A short last section.');
  check(other.own, 'the point beside "A short last section." is the side padding too');
  await clickAt(other);
  e = await edge();
  check(await head() === other.pos, `the click puts the caret at the start of that line (${await head()}, line at ${other.pos})`);
  check(e.marked === e.above && e.marked !== 'Last words', `the caret left the heading, so the jump ended (${e.marked}, top edge in ${e.above})`);

  // ---- review r4: a scroll the user did not make (a correction) keeps the jump (a fresh jump of its own)
  await jumpLast('before the correction');
  await run(() => { const s = ws.view.dom.closest('.view-content'); s.scrollTop -= 40; });
  await sleep(150);
  await run(() => { const s = ws.view.dom.closest('.view-content'); s.scrollTop = s.scrollHeight; });
  await sleep(200);
  e = await edge();
  check((await atEnd()).endsWith(':true') && e.marked === 'Last words', `a programmatic scroll away and back keeps the jump: "Last words" is still marked (${e.marked})`);

  // ---- review r4: a drag on the scrollbar thumb ends the jump (a fresh jump of its own)
  await jumpLast('before the scrollbar drag');
  const thumb = await run(() => {
    const s = ws.view.dom.closest('.view-content');
    const r = s.getBoundingClientRect();
    const bar = s.offsetWidth - s.clientWidth;
    const y = r.top + (s.scrollTop / s.scrollHeight) * s.clientHeight + (s.clientHeight / s.scrollHeight) * s.clientHeight / 2;
    return { x: r.right - bar / 2, y, bar };
  });
  check(thumb.bar > 0, `the note pane has a scrollbar ${thumb.bar}px wide`);
  const barCaret = await run(() => ws.view.state.selection.main.head);
  await move(thumb);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...thumb, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 5; i++) { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: thumb.x, y: thumb.y - i * 20, button: 'left', buttons: 1 }); await sleep(40); }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: thumb.x, y: thumb.y - 100, button: 'left', clickCount: 1 });
  await sleep(200);
  check(!(await atEnd()).endsWith(':true'), `dragging the thumb up scrolls the note (${await atEnd()})`);
  check(await run(() => ws.view.state.selection.main.head) === barCaret, 'a press on the scrollbar is not a margin click: the caret stays on "Last words"');
  // Back to the end without a gesture: a jump still standing would be marked again.
  await run(() => { const s = ws.view.dom.closest('.view-content'); s.scrollTop = s.scrollHeight; });
  await sleep(200);
  e = await edge();
  check(e.marked === e.above && e.marked !== 'Last words', `the scrollbar drag ended the jump: back at the end the top edge is marked (${e.marked}, top edge in ${e.above})`);

  // ---- review r5: scrollbarHit on real elements: a border is not a scrollbar; a left-side (right-to-left) one is
  const geometry = await run(async () => {
    // The helper's home since r5; before that (48e34c1) it was in dom.ts, so the old one is checked too.
    let mod;
    try { mod = await import('/src/shell/scrollbar.ts'); } catch { mod = await import('/src/shell/dom.ts'); }
    if (typeof mod.scrollbarHit !== 'function') return null;
    const make = (style) => {
      const el = document.createElement('div');
      el.style.cssText = `position:fixed;left:40px;top:40px;width:300px;height:200px;overflow-y:auto;padding:0 32px;box-sizing:border-box;${style}`;
      el.append(Object.assign(document.createElement('div'), { style: 'height:2000px' }));
      document.body.append(el);
      return el;
    };
    const at = (el, x, y) => mod.scrollbarHit(el, { clientX: x, clientY: y });
    const out = {};
    let el = make('border:4px solid red;scrollbar-gutter:stable');
    const bar = el.offsetWidth - el.clientWidth - 8;
    out.bar = bar;
    out.rightBorder = at(el, 40 + 300 - 2, 140);
    out.rightGutter = at(el, 40 + 300 - 4 - bar / 2, 140);
    out.rightPadding = at(el, 40 + 300 - 4 - bar - 4, 140);
    out.leftBorder = at(el, 41, 140);
    out.leftPadding = at(el, 40 + 4 + 8, 140);
    el.remove();
    el = make('direction:rtl;border-left:3px solid red');
    out.rtlBarLeft = el.clientLeft > 3;
    out.rtlBorder = at(el, 41, 140);
    out.rtlGutter = at(el, 40 + 3 + (el.clientLeft - 3) / 2, 140);
    out.rtlRightPadding = at(el, 40 + 300 - 8, 140);
    el.remove();
    el = make('scrollbar-width:none');
    out.hiddenEdge = at(el, 40 + 300 - 4, 140);
    el.remove();
    // Nothing reserved and a range only a script can use: the edge is padding (no overlay guess).
    el = make('overflow-y:hidden');
    out.hiddenOverflowEdge = at(el, 40 + 300 - 8, 140);
    el.remove();
    // A stable gutter on a scroller the user cannot scroll is empty space.
    el = make('overflow-y:hidden;scrollbar-gutter:stable');
    out.hiddenGutterWidth = el.offsetWidth - el.clientWidth;
    out.hiddenGutter = at(el, 40 + 300 - out.hiddenGutterWidth / 2, 140);
    el.remove();
    return out;
  });
  check(!!geometry, 'the page has a scrollbarHit helper');
  if (geometry) {
    check(geometry.bar > 0 && geometry.rightGutter && !geometry.rightPadding, `a ${geometry.bar}px gutter inside a 4px border is a scrollbar; the padding next to it is not`);
    check(!geometry.rightBorder && !geometry.leftBorder && !geometry.leftPadding, 'neither border, nor the left padding, is a scrollbar');
    check(geometry.rtlBarLeft && geometry.rtlGutter && !geometry.rtlBorder && !geometry.rtlRightPadding, `right-to-left, the scrollbar on the left is one, its border and the right padding are not (${JSON.stringify(geometry)})`);
    check(!geometry.hiddenEdge, 'with scrollbar-width: none, the edge is padding');
    check(!geometry.hiddenOverflowEdge, 'with overflow: hidden and nothing reserved, a point 8px from the edge is padding');
    check(geometry.hiddenGutterWidth > 0 && !geometry.hiddenGutter, `with overflow: hidden, a ${geometry.hiddenGutterWidth}px stable gutter is not a scrollbar`);
  }

  // ---- review r7: real widgets inside the note's content. CodeMirror draws them with contenteditable=false inside
  // its content; a key on one is the control's. Its own handler or Space's activation may take the key (the jump
  // stands); otherwise the key is a keyboard scroll (the jump ends). The note is short, so the Properties block at
  // its top is still drawn with the view at the end.
  // Headless Chromium does not scroll for a Page key whose focus is on such a control (the key reaches the note
  // unhandled, and nothing moves), while an arrow key does: the scroll itself is asserted with ArrowUp, and PageUp
  // is asserted for the caret and the jump, with the scroll positions reported. WebKitGTK does scroll for a Page
  // key there; the Live Preview Page key is checked in the real app (NOTES_S1208_SB.md, "Review r8 fixes").
  const WIDGETS = '---\ntags: [sb]\nstatus: draft\n---\n# SB widgets\n\n## Opening\n\nA line.\n\n## Middle\n\nA line.\n\n## Last words\n\nA short last section.\n\n```js\nconst sb = 1;\n```\n';
  await open('SB widgets.md', WIDGETS, 300);
  check(await wait(() => run(() => [...document.querySelectorAll('.outline-item')].map((r) => r.textContent).join('|') === 'SB widgets|Opening|Middle|Last words')), 'the outline lists the widget note');
  const toEnd = async () => { await run(() => { const s = ws.view.dom.closest('.view-content'); s.scrollTop = s.scrollHeight; }); await sleep(200); };
  const focusOn = (sel) => run((sel) => { const el = document.querySelector(sel); el?.focus({ preventScroll: true }); return !!el && document.activeElement === el; }, sel);
  const scrollRange = () => run(() => { const s = ws.view.dom.closest('.view-content'); return s.scrollHeight - s.clientHeight; });
  // A key on a widget control after a fresh jump: the caret stays, the jump ends. Returns the scroll before and after.
  const widgetKey = async (key, what, sel, jump) => {
    const was = await jump(`${key} on ${what}`);
    check(await focusOn(sel), `the focus is on ${what}`);
    check((await edge()).marked === 'Last words', `focusing ${what} keeps "Last words" marked`);
    await press(key);
    await sleep(400);
    const moved = { from: was.top, to: await scrollTop(), on: await focused() };
    check(await head() === was.caret, `${key} on ${what} leaves the caret where it was (key on ${moved.on}; scroll ${moved.from} -> ${moved.to})`);
    await toEnd();
    const end = await edge();
    check(end.marked !== 'Last words', `${key} on ${what} ended the jump: back at the end "Last words" is not marked (${end.marked}, top edge in ${end.above})`);
    return moved;
  };

  // Live Preview: the Properties heading (focusable, takes only Enter and Space; CodeMirror ignores its events).
  const liveJump = async (when) => {
    await jumpLast(`widget note, ${when}`);
    check(await scrollRange() > 100 && await run(() => !!document.querySelector('.cm-content .properties-heading')), `at the end of the note (scroll range ${await scrollRange()}px) the Properties heading is drawn inside the note's content`);
    return { caret: await head(), top: await scrollTop() };
  };
  await liveJump('the Properties heading');
  await focusOn('.cm-content .properties-heading');
  check(await run(() => { const a = document.activeElement; return !a.isContentEditable && a.closest('.cm-content')?.isContentEditable === true; }), 'the Properties heading is not editable, though the content around it is');
  await widgetKey('PageUp', 'the Properties heading', '.cm-content .properties-heading', liveJump);
  let moved = await widgetKey('ArrowUp', 'the Properties heading', '.cm-content .properties-heading', liveJump);
  check(moved.to < moved.from, `ArrowUp on the Properties heading scrolls the note up (${moved.from} -> ${moved.to})`);

  await liveJump('Space on the Properties heading');
  check(await focusOn('.cm-content .properties-heading'), 'the focus is on the Properties heading again');
  held = { caret: await head() };
  await press(' ');
  await sleep(300);
  check(await run(() => !!document.querySelector('.cm-content .properties.is-collapsed')), `Space folds the properties: the heading takes the key (key on ${await focused()})`);
  check(await head() === held.caret, 'folding leaves the caret on "Last words"');
  await toEnd();
  e = await edge();
  check(e.marked === 'Last words', `a key the control takes is not a scroll: "Last words" stays marked (${e.marked})`);
  await focusOn('.cm-content .properties-heading');
  await press(' ');
  await sleep(300);
  check(await run(() => !document.querySelector('.cm-content .properties.is-collapsed')), 'Space on the heading again unfolds the properties');

  // Reading view: the code block's Copy button, shown on hover.
  await run(() => grove.run('markdown:toggle-preview'));
  check(await wait(() => run(() => ws.active.mode === 'reading')), 'the widget note is in Reading view');
  await sleep(300);
  const copyJump = async (when) => {
    const was = await readJump(`widget note, ${when}`);
    const p = await run(() => { const r = document.querySelector('.cm-content .cm-codeblock-begin').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await move(p);
    await sleep(300);
    check(await run(() => getComputedStyle(document.querySelector('.cm-content .copy-code-button')).opacity === '1'), 'a hover over the code block shows its Copy button, inside the note\'s content');
    return was;
  };
  read = await copyJump('Space on the Copy button');
  check(await focusOn('.cm-content .copy-code-button'), 'the focus is on the Copy button');
  await run(() => { window.sbCopyPressed = 0; document.querySelector('.cm-content .copy-code-button').addEventListener('click', () => { window.sbCopyPressed++; }); });
  await press(' ');
  await sleep(300);
  check(await run(() => window.sbCopyPressed) === 1, `Space presses the Copy button (key on ${await focused()})`);
  check(await scrollTop() === read.top && await head() === read.caret, 'and moves neither the view nor the caret');
  e = await edge();
  check(e.marked === 'Last words', `Space on a button inside Reading view's content is not a scroll: "Last words" stays marked (${e.marked})`);

  // Uncancelled keys with room above: each is the key's own scroll, whenever it lands.
  await widgetKey('PageUp', 'the Copy button', '.cm-content .copy-code-button', copyJump);
  moved = await widgetKey('ArrowUp', 'the Copy button', '.cm-content .copy-code-button', copyJump);
  check(moved.to < moved.from, `ArrowUp on the Copy button scrolls the note up (${moved.from} -> ${moved.to})`);

  // The same key, taken by a handler on the control: nothing scrolls, and the jump stands.
  read = await copyJump('PageUp taken by a handler on the Copy button');
  check(await focusOn('.cm-content .copy-code-button'), 'the focus is on the Copy button once more');
  await run(() => document.querySelector('.cm-content .copy-code-button').addEventListener('keydown', (k) => k.preventDefault(), { once: true }));
  await press('PageUp');
  await sleep(400);
  check(await scrollTop() === read.top && await head() === read.caret, `with PageUp taken by the button's handler, nothing scrolls and the caret stays (key on ${await focused()})`);
  e = await edge();
  check(e.marked === 'Last words', `a Page key the control took is not a scroll: "Last words" stays marked (${e.marked})`);
  await run(() => grove.run('markdown:toggle-preview'));
  check(await wait(() => run(() => ws.active.mode !== 'reading')), 'the widget note is back in Live Preview');

  // ---- a short note with no scroll range: a jump to its second heading marks it
  await open('SB short.md', '# Short\n\n## One\n\nA line.\n\n## Two\n\nAnother line.\n', 300);
  check(await wait(() => run(() => [...document.querySelectorAll('.outline-item')].map((r) => r.textContent).join('|') === 'Short|One|Two')), 'the outline lists the short note');
  const range = await run(() => { const s = ws.view.dom.closest('.view-content') ?? ws.view.scrollDOM; return s.scrollHeight - s.clientHeight; });
  check(range <= 0, `the short note has no scroll range (${range}px)`);
  await clickAt(await outlineRow('Two'));
  at = await where('## Two\n');
  check(at.caret && at.marked === 'Two', `in a note with no scroll range, a click on "Two" in the outline marks it (${at.marked})`);
  await wheel(150, 3);
  check((await edge()).marked === 'Short', `a wheel over a note with no scroll range ends the jump: the top heading is marked (${(await edge()).marked})`);

  // ---- find, then Ctrl+H from the find field
  await open('SB replace.md', '# Replace\n\nalpha beta alpha gamma alpha\n', 300);
  await chord('f');
  await sleep(150);
  check(await run(() => document.activeElement?.getAttribute('name') === 'search'), 'Ctrl+F puts the caret in the find field');
  await send('Input.insertText', { text: 'alpha' });
  await sleep(150);
  await chord('h');
  await sleep(200);
  const opened = await run(() => ({
    replacing: document.querySelector('.cm-search')?.classList.contains('is-replacing'),
    focus: document.activeElement?.getAttribute('name'),
    expanded: document.querySelector('.cm-search [name=toggle-replace]')?.getAttribute('aria-expanded'),
    doc: ws.view.state.doc.toString(),
  }));
  check(opened.replacing && opened.expanded === 'true', 'Ctrl+H from the find field opens the replace row');
  check(opened.focus === 'replace', `and moves the caret into the replace field (${opened.focus})`);
  check(opened.doc === '# Replace\n\nalpha beta alpha gamma alpha\n', 'and types nothing into the note');

  const looks = await run(() => {
    const field = document.querySelector('.cm-search input[name=replace]');
    const box = field.parentElement;
    const find = document.querySelector('.cm-search input[name=search]');
    const buttons = [...document.querySelectorAll('.cm-search-replace button')];
    const rect = (el) => el.getBoundingClientRect();
    return {
      boxed: box.classList.contains('cm-search-input'),
      border: getComputedStyle(box).borderTopWidth,
      findBorder: getComputedStyle(find.parentElement).borderTopWidth,
      widthMatch: Math.abs(rect(box).height - rect(find.parentElement).height) < 1.5,
      labels: buttons.map((b) => b.textContent),
      colors: buttons.map((b) => getComputedStyle(b).color),
      text: getComputedStyle(find).color,
      visible: buttons.every((b) => rect(b).width > 30 && rect(b).height > 16),
    };
  });
  check(looks.boxed && looks.border === looks.findBorder && looks.border !== '0px' && looks.widthMatch, `the replace field has the find field's box (${looks.border} vs ${looks.findBorder})`);
  check(looks.labels.join('|') === 'Replace|Replace all', `the replace buttons say "Replace" and "Replace all" (${looks.labels.join('|')})`);
  check(looks.colors.every((c) => c === looks.text) && looks.visible, `the replace buttons are in the normal text colour (${looks.colors.join(', ')} vs ${looks.text})`);

  await send('Input.insertText', { text: 'omega' });
  await sleep(100);
  await click(await point('.cm-search [name=replaceAll]'));
  await sleep(150);
  check(await run(() => ws.view.state.doc.toString() === '# Replace\n\nomega beta omega gamma omega\n'), 'Replace all still replaces every match');
  await press('Escape');
});
