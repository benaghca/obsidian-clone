// S1208 TD: Reading view and rich Markdown, the link and tag panes, Settings, Bases and PDF export, from a real-app day.
// 1. Tasks: any character in the box is a ticked task, only x is struck; a tick can be undone with Ctrl+Z wherever the keyboard was.
// 2. Code: the copy button copies every line of code in a list, says "Copied", and shows over the whole block.
// 3. A table's [[Note\|alias]] opens the note.
// 4. Back, Forward and a tab switch return to the exact place; a note too long to draw whole keeps its height, and the
//    caret's heading its look, while they are scrolled away (what WebKit cut a wheel's glide short over).
// 5. Reading view: Ctrl+Home and Ctrl+End reach the ends; a footnote's way back is on its line; the fold marker has the theme's colours.
// 6. Export to PDF prints folded sections too, and folds them again; a heading is on the page of the text
//    under it, and a note with many is drawn to its end.
// 7. Outgoing links lists Markdown links and full unresolved paths; unlinked mentions know aliases and leave properties alone;
//    both Link buttons write the link and keep what was typed elsewhere in the note meanwhile.
// 8. Settings: after a search, the section that was selected opens again. A tag in properties counts as a search result.
// 9. Bases: a formula of several lines opens; Row height is a table's alone.
import { pdfTextInChild, squash } from './pdf-text.mjs';
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, click, move, point, check, press, chord, open }) => {
  const wait = async (fn, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await fn()) return true; await sleep(50); } return false; };
  const mode = async m => { await run(m => ws.setMode(m), m); await sleep(150); };
  const doc = () => run(() => ws.view.state.doc.toString());
  const add = files => run(async files => { const { api } = await import('/src/api.ts'); for (const [p, s] of Object.entries(files)) await api.createNote(p, s); await ws.vault.refreshFiles(); }, files);
  const scroller = () => run(() => { const s = ws.view.dom.closest('.view-content'); return { top: s.scrollTop, max: s.scrollHeight - s.clientHeight }; });
  const scrollTo = async top => { await run(top => { ws.view.dom.closest('.view-content').scrollTop = top; }, top); await sleep(250); };
  await run(() => { window.copied = []; navigator.clipboard.writeText = async text => void window.copied.push(text); });

  // ---- 1. Tasks.
  await open('TD/Tasks.md', 'Top\n\n- [ ] open\n- [x] done\n- [-] cancelled\n- [/] half\n');
  const boxes = await run(() => [...document.querySelectorAll('.cm-content .cm-task-checkbox')].map(b => b.checked));
  check(JSON.stringify(boxes) === '[false,true,true,true]', `[-] and [/] are drawn as ticked boxes (${JSON.stringify(boxes)})`);
  check(await run(() => [...document.querySelectorAll('.cm-task-done')].map(e => e.textContent).join() === 'done'), 'and only x is struck through');
  await run(() => document.activeElement.blur());
  const before = await doc();
  await click('.cm-content .cm-task-checkbox');
  check((await doc()).includes('- [x] open'), 'a click ticks the task');
  await chord('z');
  check(await wait(async () => await doc() === before, 1000), 'Ctrl+Z takes it back, with the keyboard nowhere before the click');

  // ---- 2. Code.
  await open('TD/Code.md', 'Top\n\n- Step\n\n  ```sh\n  cd /tmp\n  ls -la\n  echo done\n  ```\n\nEnd\n');
  await mode('reading');
  await move(await run(() => { const r = [...document.querySelectorAll('.cm-codeblock')].at(-2).getBoundingClientRect(); return { x: r.x + 200, y: r.y + r.height / 2 }; }));
  check(await wait(() => run(() => Number(getComputedStyle(document.querySelector('.copy-code-button')).opacity) === 1), 500), 'the copy button shows with the pointer on the last line of the block');
  await click('.copy-code-button');
  check(await run(() => window.copied.at(-1)) === 'cd /tmp\nls -la\necho done', 'it copies every line of code in a list, without the indents');
  check(await run(() => document.querySelector('.copy-code-button').getAttribute('aria-label')) === 'Copied', 'and says so');
  check(await wait(() => run(() => document.querySelector('.copy-code-button').getAttribute('aria-label') === 'Copy'), 2000), 'for a second');
  await click('.copy-code-button', 'right');
  check(await run(() => window.copied.length) === 1, 'a right click copies nothing');
  await press('Escape');
  await run(() => document.querySelector('.copy-code-button').focus());
  await press(' ');
  check(await wait(() => run(() => window.copied.length === 2), 1000), 'Space on the focused button copies too');
  await wait(() => run(() => document.querySelector('.copy-code-button').getAttribute('aria-label') === 'Copy'), 2000);
  await run(() => { window.writes = 0; window.keepWrite = navigator.clipboard.writeText; navigator.clipboard.writeText = async () => { window.writes++; throw new Error('refused'); }; });
  await click('.copy-code-button');
  check(await run(() => window.writes === 1 && document.querySelector('.copy-code-button').getAttribute('aria-label') === 'Copy'), 'a copy the clipboard refuses does not say "Copied"');
  await run(() => { navigator.clipboard.writeText = window.keepWrite; });
  await mode('live');

  // ---- 3. A table link with an alias.
  await add({ 'TD/Target.md': '# Target\n' });
  await open('TD/Table.md', 'Top\n\n| A | B |\n| - | - |\n| 1 | [[Target\\|shown]] |\n', 300);
  check(await run(() => { const l = document.querySelector('.cm-content table .cm-wikilink, .cm-content .cm-table-cell .cm-wikilink'); return !!l && !l.closest('.is-unresolved') && !l.querySelector('.is-unresolved'); }), 'a [[Note\\|alias]] link in a table is drawn as resolved');
  await mode('reading');
  await click('.cm-content table .cm-wikilink');
  check(await wait(() => run(() => ws.active.path === 'TD/Target.md'), 1500), 'and a click opens the note');
  await mode('live');

  // ---- 4. Places, and what a scroll leaves behind.
  const long = '# Long\n\n' + Array.from({ length: 300 }, (_, i) => `${i % 9 ? '' : `## Part ${i}\n\n`}Line ${i} ${'word '.repeat(i % 40)}\n`).join('\n');
  await open('TD/Long.md', long, 300);
  await open('TD/Other.md', '# Other\n', 200);
  for (const m of ['live', 'reading']) {
    await run(() => ws.open('TD/Long.md')); await sleep(200); await mode(m);
    await scrollTo(1111);
    const { top } = await scroller();
    check(top > 1000, `the note is scrolled first (${m}: ${top})`);
    await run(() => ws.open('TD/Other.md')); await sleep(200);
    await run(() => grove.run('app:go-back'));
    await wait(() => run(() => ws.active.path === 'TD/Long.md')); await sleep(300);
    const back = await scroller();
    check(Math.abs(back.top - top) <= 1, `Back returns to the exact place (${m}: ${top} -> ${back.top})`);
    // Forward: to Long.md from the note before it, left at another place.
    await run(() => ws.open('TD/Other.md')); await sleep(200);
    await run(() => ws.open('TD/Long.md')); await sleep(200);
    await scrollTo(2222);
    const left = (await scroller()).top;
    await run(() => grove.run('app:go-back'));
    check(await wait(() => run(() => ws.active.path === 'TD/Other.md')), 'Back leaves the long note'); await sleep(200);
    await run(() => grove.run('app:go-forward'));
    await wait(() => run(() => ws.active.path === 'TD/Long.md')); await sleep(300);
    const forward = await scroller();
    check(left > 2000 && Math.abs(forward.top - left) <= 1, `Forward returns to the exact place (${m}: ${left} -> ${forward.top})`);
    // A tab switch.
    await run(() => { window.longTab = ws.active; return ws.open('TD/Other.md', { where: 'tab' }); }); await sleep(200);
    check(await run(() => ws.active !== window.longTab && ws.active.path === 'TD/Other.md'), 'another tab is in front');
    await run(() => ws.activate(window.longTab)); await sleep(300);
    const tab = await scroller();
    check(await run(() => ws.active.path === 'TD/Long.md') && Math.abs(tab.top - left) <= 1, `a tab switch returns to the exact place (${m}: ${left} -> ${tab.top})`);
  }
  await mode('live');
  await run(() => { ws.view.dispatch({ selection: { anchor: 3 } }); });
  await scrollTo(6000);
  check(await run(() => { const h = [...document.querySelectorAll('.cm-content .cm-line')].find(l => l.textContent.includes('Long')); return !!h && /cm-h/.test(h.className); }), "the caret's heading keeps its look when it is scrolled away");
  check(await run(() => Math.abs(parseFloat(ws.view.dom.style.minHeight) - ws.view.contentHeight) < 2), 'the note is kept as tall as it is known to be');
  await run(() => ws.view.dispatch({ changes: { from: 0, to: ws.view.state.doc.length, insert: 'Short\n' } }));
  await sleep(200);
  check(await run(() => ws.view.dom.offsetHeight < 1200), 'and shrinks with its text');

  // ---- 5. Reading view's ends, the footnote, the fold marker.
  await open('TD/Foot.md', '---\nrating: 4\n---\n# Foot\n\nText[^1] here.\n\n' + 'Para.\n\n'.repeat(60) + '[^1]: The note.\n', 200);
  await mode('reading');
  await run(() => ws.view.focus());
  await chord('End'); await sleep(300);
  let at = await scroller();
  check(at.max > 200 && at.top >= at.max - 1, `Ctrl+End goes to the very end (${Math.round(at.top)} of ${Math.round(at.max)})`);
  check(await run(() => { const b = document.querySelector('.cm-footnote-back').getBoundingClientRect(), t = document.querySelector('.cm-footnote-body .cm-reading-text, .cm-footnote-body .cm-line').getBoundingClientRect(); return b.top < t.bottom && b.bottom > t.top && b.left > t.left; }), "a footnote's way back is at the end of its line");
  await chord('Home'); await sleep(300);
  at = await scroller();
  check(at.top === 0, 'Ctrl+Home goes to the very top, title and all');

  await open('TD/Fold.md', '# Fold\n\n## One\n\nUnder one.\n\n## Two\n\nUnder two.\n', 200);
  await mode('reading');
  await run(async () => { const { toggleFoldAt } = await import('/src/editor/fold.ts'); toggleFoldAt(ws.view, ws.view.state.doc.line(3)); });
  await sleep(100);
  check(await run(() => { const s = getComputedStyle(document.querySelector('.cm-foldPlaceholder')); return s.backgroundColor !== 'rgb(238, 238, 238)' && s.borderTopWidth === '0px'; }), "a folded heading's marker has the theme's colours");

  // ---- 6. Export to PDF.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    api.printPdf = async () => { window.printed = { folds: document.querySelectorAll('.print-target .cm-foldPlaceholder').length, text: document.querySelector('.print-target').textContent }; };
  });
  await run(() => grove.run('workspace:export-pdf'));
  await wait(() => run(() => !!window.printed), 2000);
  check(await run(() => window.printed?.folds === 0 && window.printed.text.includes('Under one.')), 'an exported PDF has the folded section');
  check(await wait(() => run(() => document.querySelectorAll('.cm-foldPlaceholder').length === 1 && !document.body.classList.contains('is-printing')), 1000), 'which is folded again after');
  await mode('live');

  // Chromium prints the held export of a note with headings all down its pages: with the rule, and without it as the control.
  const parts = Array.from({ length: 70 }, (_, i) => i + 1);
  const sections = parts.map(i => `## Heading ${i} of it\n\nUnder ${i} of it. ${'Words to fill lines. '.repeat(i % 7 * 5)}\n`).join('\n');
  await run(async () => { const { api } = await import('/src/api.ts'); api.printPdf = () => new Promise(done => { window.release = done; window.holding = true; }); });
  const print = async () => {
    const pages = (await pdfTextInChild(Buffer.from((await send('Page.printToPDF', { printBackground: true })).data, 'base64'), 20000)).pages.map(squash);
    const page = text => pages.findIndex(p => p.includes(squash(text)));
    const at = parts.map(i => [i, page(`Heading ${i} of it`), page(`Under ${i} of it.`)]);
    const seen = at.filter(([, h, t]) => h >= 0 && t >= 0);
    return { pages: pages.length, lost: parts.filter(i => !seen.some(([n]) => n === i)), alone: seen.filter(([, h, t]) => h !== t).map(([i]) => i) };
  };
  const exported = async (path, rule) => {
    await open(path, sections, 300);
    if (!rule) await run(() => document.head.append(Object.assign(document.createElement('style'), { id: 'td-no-room', textContent: '.print-target .cm-h { break-inside: auto !important; } .print-target .cm-h::after { display: none !important; }' })));
    await run(() => { window.holding = false; });
    await run(() => grove.run('workspace:export-pdf'));
    check(await wait(() => run(() => window.holding), 3000), `the export ${rule ? 'with' : 'without'} the rule reaches the print`);
    // What the editor has drawn for the print, read right after CodeMirror's own listener.
    await run(() => { window.drawn = []; matchMedia('print').addEventListener('change', e => { if (e.matches) window.drawn.push(document.querySelector('.print-target .cm-content')?.textContent ?? ''); }); });
    // Chromium counts the pages before that listener runs and leaves out what comes after them: only the second has every page.
    const first = await print(), drawn = await run(() => window.drawn[0] ?? ''), whole = await print();
    await run(() => { document.getElementById('td-no-room')?.remove(); window.release(); });
    check(await wait(() => run(() => !document.body.classList.contains('is-printing')), 2000), 'and ends');
    await mode('live');
    return { first, whole, undrawn: parts.filter(i => !drawn.includes(`Under ${i} of it.`)) };
  };
  const kept = await exported('TD/Print.md', true), loose = await exported('TD/Print control.md', false);
  check(loose.whole.alone.length > 0, `without the rule this note leaves headings at the foot of a page (${JSON.stringify(loose)})`);
  check(kept.undrawn.length === 0, `a note with many headings is drawn to its end for the print (${kept.undrawn.length} of ${parts.length} sections missing)`);
  check(!kept.first.alone.length && !kept.whole.alone.length, `a printed heading is on the page of the text under it (${JSON.stringify(kept)})`);
  // The same pages, but a heading that moves on with its text takes room: the rule's last sections go past the cut sooner.
  check(kept.first.pages === loose.first.pages, `Chromium cuts both first PDFs at the same page (${kept.first.pages} and ${loose.first.pages})`);
  // The cut leaves out the last sections alone, and of those at most two more with the rule than without (13 and 11).
  const tail = lost => lost.every((n, i) => n === parts.length - lost.length + 1 + i);
  check(tail(kept.first.lost) && tail(loose.first.lost) && kept.first.lost.length <= loose.first.lost.length + 2, `and loses nothing before it, nor over two sections more than the control (${kept.first.lost.length} and ${loose.first.lost.length})`);
  const more = kept.whole.lost.filter(i => !loose.whole.lost.includes(i));
  check(!more.length && loose.whole.lost.length === 0, `the PDF has every section the control has, all ${parts.length} (${JSON.stringify(more)} lost)`);

  // ---- 7. Links and mentions.
  await add({ 'TD/Alias note.md': '---\naliases: [Quokka]\n---\nBody.\n', 'TD/Says.md': '---\nabout: Quokka\n---\nA quokka here.\n' });
  await open('TD/Links.md', '[md](Target.md) [[Lab/Idea]] [[Other/Idea]]\n\nThe quokka smiled.\n', 200);
  await run(() => grove.run('outgoing-links:open'));
  const outgoing = () => run(() => [...document.querySelectorAll('.outgoing-link-pane .backlink-section:first-child .tree-item-self:not(.backlink-header) .tree-item-inner')].map(e => e.textContent));
  await wait(async () => (await outgoing()).length >= 3, 1500);
  const names = await outgoing();
  check(names.includes('Target') && names.includes('Lab/Idea') && names.includes('Other/Idea'), `Outgoing links has the Markdown link and both unresolved paths (${names})`);
  await click('.outgoing-link-pane .backlink-section:last-child .backlink-header');
  check(await wait(() => run(() => document.querySelector('.unlinked-mention-link')?.textContent === 'Alias note'), 2000), 'an alias in the text is an unlinked mention of its note');
  const saved = path => run(async path => { const { api } = await import('/src/api.ts'); return api.readNote(path); }, path);
  const linked = '[[Alias note|quokka]]';
  await click('.unlinked-mention-link');
  check(await wait(async () => (await saved('TD/Links.md')).endsWith(`The ${linked} smiled.\n`), 4000), `its Link button links it, and the note is saved (${JSON.stringify(await saved('TD/Links.md'))})`);
  await add({ 'TD/Open.md': 'First line.\n\nThis quokka smiled.\n' });
  await run(() => ws.open('TD/Alias note.md')); await sleep(200);
  await run(() => grove.run('backlink:open')); await sleep(150);
  await click('.backlink-view .backlink-section:last-child .backlink-header');
  const mentions = () => run(() => [...document.querySelectorAll('.backlink-view .backlink-section:last-child .search-result-file-match-text')].map(e => e.textContent));
  await wait(async () => (await mentions()).length >= 2, 2500);
  const said = await mentions();
  check(said.some(t => t.includes('A quokka here')) && said.some(t => t.includes('This quokka smiled')) && !said.some(t => t.includes('about')), `Unlinked mentions finds the alias, and not in properties (${JSON.stringify(said)})`);
  // Its Link button, on a note that is typed in while the aliases are looked up.
  const pressLink = async text => {
    const row = await run(text => {
      const button = [...document.querySelectorAll('.backlink-view .search-result-file-match-replace-button')].find(b => b.parentElement.textContent.includes(text));
      // The row, as its button has no place until the pointer is on it; not at the bottom, under the status bar.
      const row = button.closest('.search-result-file-match');
      row.scrollIntoView({ block: 'center' });
      const r = row.getBoundingClientRect(); return { x: r.x + 20, y: r.y + r.height / 2 };
    }, text);
    await move(row);
    await click(await run(text => { const r = [...document.querySelectorAll('.backlink-view .search-result-file-match-replace-button')].find(b => b.parentElement.textContent.includes(text)).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, text));
  };
  await run(async () => { window.aliasTab = ws.active; await ws.open('TD/Open.md', { where: 'tab' }); ws.activate(window.aliasTab); });
  await sleep(300);
  check(await wait(async () => (await mentions()).some(t => t.includes('This quokka smiled')), 2500) && await run(() => ws.active.path === 'TD/Alias note.md' && !!ws.editors.doc('TD/Open.md')), 'the mention is of a note open in another tab');
  await run(async () => {
    const { propertyIndex } = await import('/src/shell/propertyIndex.ts');
    const index = propertyIndex(ws), real = index.aliases;
    // The pane's own lookups are held too.
    const held = [];
    window.asked = 0;
    index.aliases = () => new Promise(done => { window.asked++; held.push(done); });
    window.answer = () => { index.aliases = real; for (const done of held) done(real()); };
  });
  const askedBefore = await run(() => window.asked);
  await pressLink('This quokka smiled');
  check(await wait(async () => await run(() => window.asked) > askedBefore, 1000), 'Link looks the aliases up');
  await run(() => { ws.editors.change('TD/Open.md', { changes: { from: 0, insert: 'Typed meanwhile. ' } }); window.answer(); });
  const openText = () => run(() => ws.editors.doc('TD/Open.md').toString());
  const both = `Typed meanwhile. First line.\n\nThis ${linked} smiled.\n`;
  check(await wait(async () => await openText() === both, 1500), `the link is made and an edit on another line meanwhile is kept (${JSON.stringify(await openText())})`);
  check(await wait(async () => await saved('TD/Open.md') === both, 4000), 'and both are saved');
  // And on a note that is opened and typed in while its file is read.
  await wait(async () => !(await mentions()).some(t => t.includes('This quokka')), 4000); await sleep(1000);
  check(await wait(async () => (await mentions()).some(t => t.includes('A quokka here')), 2500) && await run(() => !ws.editors.doc('TD/Says.md')), 'the next mention is of a note that is not open');
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const real = api.readNote;
    window.asked = 0;
    window.answer = null;
    api.readNote = (...args) => {
      if (args[0] !== 'TD/Says.md') return real(...args);
      api.readNote = real;
      window.asked++;
      return real(...args).then(text => new Promise(done => { window.answer = () => done(text); }));
    };
  });
  await pressLink('A quokka here');
  check(await wait(() => run(() => window.asked === 1 && !!window.answer), 1000), 'Link reads the closed note');
  await run(async () => {
    await ws.open('TD/Says.md', { where: 'tab' });
    ws.editors.change('TD/Says.md', { changes: { from: ws.editors.doc('TD/Says.md').length, insert: 'Typed meanwhile.\n' } });
    ws.activate(window.aliasTab);
    window.answer();
  });
  const says = `---\nabout: Quokka\n---\nA ${linked} here.\nTyped meanwhile.\n`;
  check(await wait(async () => await saved('TD/Says.md') === says, 4000) && await run(() => ws.editors.doc('TD/Says.md').toString()) === says, `a note opened and typed in meanwhile keeps that too (${JSON.stringify(await saved('TD/Says.md'))})`);

  // In a table the link's pipe is escaped, in a closed note and an open one; a name inside a link's destination is not a mention.
  const table = who => `| a | b |\n|---|---|\n| ${who} | keep |\n`, cellLink = '[[Alias note\\|quokka]]';
  const inLinks = '[plan](Plan_(draft)-Quokka.md) [plan [v2]](Plan_(draft)-Quokka.md) [plan](Plan_\\(draft\\)-Quokka.md) [plan [v2]](Plan_(draft)-Quokka.md "A \\"draft\\"")';
  await add({ 'TD/Shut table.md': table('shut quokka'), 'TD/Open table.md': table('open quokka'), 'TD/In links.md': `${inLinks}\n\nOutside quokka ${inLinks}\n` });
  await run(async () => { await ws.open('TD/Open table.md', { where: 'tab' }); ws.activate(window.aliasTab); });
  // A linked row goes with the next refresh, and the rows below it move up.
  const rowGone = text => wait(async () => !(await mentions()).some(t => t.includes(text)), 5000);
  const hasRow = text => wait(async () => (await mentions()).some(t => t.includes(text)), 5000);
  check(await hasRow('shut quokka') && await hasRow('open quokka') && await hasRow('Outside quokka'), 'the tables and the text outside the links have mentions');
  const inside = await run(() => [...document.querySelectorAll('.backlink-view .backlink-section:last-child .search-result-file-match-text')].filter(e => e.textContent.includes('Plan_')).map(e => [...e.querySelectorAll('.search-result-file-matched-text')].map(m => m.textContent).join()));
  check(inside.join('/') === 'quokka', `a name in a link's destination with parentheses is not one (${JSON.stringify(inside)})`);
  for (const [who, path] of [['shut quokka', 'TD/Shut table.md'], ['open quokka', 'TD/Open table.md']]) {
    await sleep(1000);
    const isOpen = await run(path => !!ws.editors.doc(path), path);
    await pressLink(who);
    const want = table(who.replace('quokka', cellLink));
    check(isOpen === who.startsWith('open') && await wait(async () => await saved(path) === want, 4000), `Link in a table of ${isOpen ? 'an open' : 'a closed'} note escapes the pipe (${JSON.stringify(await saved(path))})`);
  }
  // The same under a property with a code fence in it, which is none of the note's; the closed note has Windows line ends.
  const fenceProp = "---\nexample: |\n  ```\n  sample\n---\n\n", crlf = text => text.replaceAll('\n', '\r\n');
  const lastCells = text => run(async text => {
    const { markdownSyntax } = await import('/src/editor/syntax.ts');
    const body = text.replaceAll('\r', '').replace(/^---\n[^]*?\n---\n/, ''), cells = [];
    markdownSyntax.language.parser.parse(body).iterate({ enter: n => { if (n.name === 'TableRow') cells.length = 0; if (n.name === 'TableCell') cells.push(body.slice(n.from, n.to)); } });
    return cells.join('/');
  }, text);
  await add({ 'TD/Shut prop.md': crlf(fenceProp + table('sealed quokka')), 'TD/Open prop.md': fenceProp + table('ajar quokka') });
  await run(async () => { await ws.open('TD/Open prop.md', { where: 'tab' }); ws.activate(window.aliasTab); });
  check(await hasRow('sealed quokka') && await hasRow('ajar quokka'), 'tables under a property with a fence in it have mentions');
  for (const [who, path, ends] of [['sealed', 'TD/Shut prop.md', crlf], ['ajar', 'TD/Open prop.md', text => text]]) {
    await sleep(1000);
    const isOpen = await run(path => !!ws.editors.doc(path), path);
    await pressLink(`${who} quokka`);
    const want = ends(fenceProp + table(`${who} ${cellLink}`));
    check(isOpen === (who === 'ajar') && await wait(async () => await saved(path) === want, 4000), `Link there, in ${isOpen ? 'an open' : 'a closed'} note, escapes the pipe (${JSON.stringify(await saved(path))})`);
    check(await lastCells(await saved(path)) === `${who} ${cellLink}/keep`, `and the cell beside it is kept (${await lastCells(await saved(path))})`);
    await rowGone(`${who} quokka`);
  }
  await sleep(1000);
  await pressLink('Outside quokka');
  const linksKept = `${inLinks}\n\nOutside ${linked} ${inLinks}\n`;
  check(await wait(async () => await saved('TD/In links.md') === linksKept, 4000), `Link beside those links leaves them as they are (${JSON.stringify(await saved('TD/In links.md'))})`);

  // Code has no mentions to link, in a closed note and an open one: only the text beside it changes.
  const codeNote = who => ['---', 'label: "```"', '---', '```js', `const ${who} = "Quokka";`, '```', '', `${who} prose quokka and \`${who} span quokka\`.`, '', '- item', '', '  ```', `  ${who} listed quokka`, '  ```', ''].join('\n');
  const split = who => `[see\n${who} details](Plan-Quokka.md) ![a\n${who} picture](Quokka.png)\n\n${who} parted quokka\n`;
  // Reference links: an image's, a lone defined label and its definition; a lone label nothing defines is text.
  const refs = who => `![see\n${who} photo][Plan-Quokka]\n\n${who} lone [Plan-Quokka]\n\n[Plan-Quokka]: photo.png\n\n${who} noted [Loose-quokka]\n`;
  await add({ 'TD/Shut code.md': codeNote('shut'), 'TD/Open code.md': codeNote('open'), 'TD/Only code.md': '```\nonly quokka\n```\n', 'TD/Late shut.md': 'Top\nlate shut quokka\n', 'TD/Late open.md': 'Top\nlate open quokka\n', 'TD/Late split.md': 'Top\nlate split](Plan-quokka.md)\n', 'TD/Late split open.md': 'Top\nlate parted](Plan-quokka.md)\n', 'TD/Shut split.md': split('shut'), 'TD/Open split.md': split('open'), 'TD/Shut ref.md': refs('shut'), 'TD/Open ref.md': refs('open'), 'TD/Late ref.md': 'Top\n\nlate noted [Plan-quokka]\n', 'TD/Late ref open.md': 'Top\nlate cited][Plan-quokka]\n' });
  await run(async () => { for (const p of ['TD/Open code.md', 'TD/Late open.md', 'TD/Late split open.md', 'TD/Open split.md', 'TD/Late ref open.md', 'TD/Open ref.md']) await ws.open(p, { where: 'tab' }); ws.activate(window.aliasTab); });
  check(await hasRow('shut prose') && await hasRow('open prose') && await hasRow('late shut') && await hasRow('late open'), 'text beside code has mentions');
  await sleep(1000);
  const codeRows = (await mentions()).filter(t => /shut|open|only/.test(t) && !/late|parted|details|picture|photo|lone|noted/.test(t));
  check(codeRows.length === 2 && codeRows.every(t => t.includes('prose')), `and code has none, fenced, in a list or inline (${JSON.stringify(codeRows)})`);
  for (const [who, path] of [['shut', 'TD/Shut code.md'], ['open', 'TD/Open code.md']]) {
    const isOpen = await run(path => !!ws.editors.doc(path), path);
    await pressLink(`${who} prose`);
    const want = codeNote(who).replace('prose quokka', `prose ${linked}`);
    check(isOpen === (who === 'open') && await wait(async () => await saved(path) === want, 4000), `Link in ${isOpen ? 'an open' : 'a closed'} note changes the text and not the code (${JSON.stringify(await saved(path))})`);
    await rowGone(`${who} prose`);
  }
  // A Markdown link or image over two lines is one too: no mention in its destination.
  check(!(await mentions()).some(t => /(shut|open) (details|picture)/.test(t)), 'a link over two lines has no mention in its destination');
  for (const [who, path] of [['shut', 'TD/Shut split.md'], ['open', 'TD/Open split.md']]) {
    const isOpen = await run(path => !!ws.editors.doc(path), path);
    await pressLink(`${who} parted`);
    const want = split(who).replace('parted quokka', `parted ${linked}`);
    check(isOpen === (who === 'open') && await wait(async () => await saved(path) === want, 4000), `Link in ${isOpen ? 'an open' : 'a closed'} note changes the text and not the link (${JSON.stringify(await saved(path))})`);
    await rowGone(`${who} parted`);
  }
  check(!(await mentions()).some(t => /(shut|open) (photo|lone)|\]: photo/.test(t)), 'a reference image, a defined label and its definition have no mention');
  for (const [who, path] of [['shut', 'TD/Shut ref.md'], ['open', 'TD/Open ref.md']]) {
    const isOpen = await run(path => !!ws.editors.doc(path), path);
    await pressLink(`${who} noted`);
    const want = refs(who).replace('Loose-quokka', `Loose-${linked}`);
    check(isOpen === (who === 'open') && await wait(async () => await saved(path) === want, 4000), `Link in ${isOpen ? 'an open' : 'a closed'} note changes a label nothing defines and no reference (${JSON.stringify(await saved(path))})`);
    await rowGone(`${who} noted`);
  }
  // A row drawn before its line became code, or the end of a link.
  for (const [who, path, top = '```', rest = `${who} quokka`] of [['late open', 'TD/Late open.md'], ['late shut', 'TD/Late shut.md'], ['late split', 'TD/Late split.md', '[see', 'late split](Plan-quokka.md)'], ['late parted', 'TD/Late split open.md', '[see', 'late parted](Plan-quokka.md)'], ['late noted', 'TD/Late ref.md', '[Plan-quokka]: photo.png\n', 'late noted [Plan-quokka]'], ['late cited', 'TD/Late ref open.md', '![see', 'late cited][Plan-quokka]']]) {
    check(await hasRow(who), `${who}: the row is there`);
    await sleep(1000);
    const fenced = `${top}\n${rest}\n`;
    await run(async (path, text, top) => {
      if (ws.editors.doc(path)) return void ws.editors.change(path, { changes: { from: 0, to: 3, insert: top } });
      const { api } = await import('/src/api.ts');
      await api.writeNote(path, text);
    }, path, fenced, top);
    await pressLink(who);
    check(await wait(async () => !(await mentions()).some(t => t.includes(who)), 4000), `${who}: Link on it takes the row away`);
    await sleep(1500);
    check(await saved(path) === fenced, `${who}: and leaves the note alone (${JSON.stringify(await saved(path))})`);
  }
  const cells = () => run(() => [...ws.view.dom.querySelectorAll('table tr:last-child td')].map(e => e.textContent.trim()));
  await run(() => ws.open('TD/Shut table.md'));
  check(await wait(async () => (await cells()).join('/') === 'shut quokka/keep', 2000), `and the cell beside it stays (${JSON.stringify(await cells())})`);
  await open('TD/Out table.md', `${table('out quokka')}\n${inLinks}\n`, 200);
  await run(() => grove.run('outgoing-links:open'));
  const linkButtons = () => run(() => [...document.querySelectorAll('.unlinked-mention')].map(e => e.querySelector('.unlinked-mention-text').textContent));
  await wait(async () => (await linkButtons()).some(t => t.includes('out quokka')), 3000);
  check((await linkButtons()).length === 1, `Outgoing links has the table's mention alone (${JSON.stringify(await linkButtons())})`);
  await click('.unlinked-mention-link');
  const outWant = `${table(`out ${cellLink}`)}\n${inLinks}\n`;
  check(await wait(async () => await saved('TD/Out table.md') === outWant, 4000), `its Link button escapes the pipe too (${JSON.stringify(await saved('TD/Out table.md'))})`);
  check(await wait(async () => (await cells()).join('/') === 'out quokka/keep', 2000), `with the cell beside it as it was (${JSON.stringify(await cells())})`);

  // Under a property with a fence in it, in a note of each kind of line end. An open note is saved with "\n" here: the
  // real backend, not this one, gives the file its own line ends back (vault.rs).
  for (const [path, ends] of [['TD/Out prop.md', text => text], ['TD/Out prop CRLF.md', crlf]]) {
    await add({ [path]: ends(fenceProp + table('out quokka')) });
    await run(path => ws.open(path), path);
    check(await wait(() => run(path => ws.active.path === path, path), 2000) && await wait(async () => (await linkButtons()).join() === '| out quokka | keep |', 3000), `Outgoing links has the mention in ${path}`);
    await click('.unlinked-mention-link');
    const want = fenceProp + table(`out ${cellLink}`);
    check(await wait(async () => await saved(path) === want, 4000), `and its Link button escapes the pipe (${JSON.stringify(await saved(path))})`);
    check(await lastCells(await saved(path)) === `out ${cellLink}/keep`, `and keeps the cell beside it (${await lastCells(await saved(path))})`);
    await wait(async () => (await linkButtons()).length === 0, 3000);
  }

  await open('TD/Out links.md', `${inLinks} and quokka\n`, 200);
  await wait(async () => (await linkButtons()).length === 1 && (await linkButtons())[0].includes('and quokka'), 3000);
  check((await linkButtons()).length === 1, `Outgoing links offers only the name outside them (${JSON.stringify(await linkButtons())})`);
  await click('.unlinked-mention-link');
  check(await wait(async () => await saved('TD/Out links.md') === `${inLinks} and ${linked}\n`, 4000), `and its Link button leaves them too (${JSON.stringify(await saved('TD/Out links.md'))})`);

  const titled = '[plan [v2]](Plan_(draft)-Quokka.md "A \\"draft\\"")';
  await open('TD/Titled.md', `${titled} and quokka\n`, 200);
  await wait(async () => (await linkButtons()).length === 1 && (await linkButtons())[0].includes('and quokka') && (await outgoing()).length === 1, 3000);
  check((await outgoing()).join() === 'Plan_(draft)-Quokka', `Outgoing links lists a link whose title has quotes in it (${JSON.stringify(await outgoing())})`);
  await click('.unlinked-mention-link');
  check(await wait(async () => await saved('TD/Titled.md') === `${titled} and ${linked}\n`, 4000), `and Link leaves it as it is (${JSON.stringify(await saved('TD/Titled.md'))})`);

  // A link over two lines, in this pane.
  await open('TD/Out split.md', split('out'), 200);
  await wait(async () => (await linkButtons()).join() === 'out parted quokka' && (await outgoing()).length === 2, 3000);
  check((await linkButtons()).join() === 'out parted quokka' && (await outgoing()).join() === 'Plan-Quokka,Quokka.png', `Outgoing links lists a link over two lines, with no mention in it (${JSON.stringify([await outgoing(), await linkButtons()])})`);
  await click('.unlinked-mention-link');
  check(await run(() => ws.view.contentDOM.textContent.includes('picture](Quokka.png)')), 'the note is drawn, its image over two lines as written');
  const outSplit = split('out').replace('parted quokka', `parted ${linked}`);
  check(await wait(async () => await saved('TD/Out split.md') === outSplit, 4000), `and Link changes the text alone (${JSON.stringify(await saved('TD/Out split.md'))})`);
  // Reference links in this pane.
  await open('TD/Out ref.md', refs('out'), 200);
  await wait(async () => (await linkButtons()).join() === 'out noted [Loose-quokka]', 3000);
  check((await linkButtons()).join() === 'out noted [Loose-quokka]', `Outgoing links has no mention in a reference image, a defined label or its definition (${JSON.stringify(await linkButtons())})`);
  await click('.unlinked-mention-link');
  const outRef = refs('out').replace('Loose-quokka', `Loose-${linked}`);
  check(await wait(async () => await saved('TD/Out ref.md') === outRef, 4000), `and Link changes the text alone (${JSON.stringify(await saved('TD/Out ref.md'))})`);
  // Links in code are none, whatever the code is in: each is counted once, for the one in the text.
  const demo = '[demo](Ghost.md) [[Ghost two]]';
  await open('TD/Out code.md', `> \`\`\`\n> ${demo}\n> \`\`\`\n\nsee \`code\n${demo}\` end\n\n${demo}\n`, 200);
  const counted = () => run(() => [...document.querySelectorAll('.outgoing-link-pane .backlink-section:first-child .outgoing-link-item')].map(e => `${e.querySelector('.tree-item-inner').textContent}:${e.querySelector('.tree-item-flair').textContent}`).join());
  await wait(async () => (await counted()).startsWith('Ghost:'), 3000);
  check(await counted() === 'Ghost:1,Ghost two:1', `Outgoing links leaves out links in quoted and two-line code (${await counted()})`);
  await open('TD/Out all code.md', `> \`\`\`\n> ${demo}\n> \`\`\`\n`, 200);
  check(await wait(async () => await counted() === '', 2000), 'and has none for a note with links in code alone');

  // The rows stay while the next note's are worked out: Link on one of them changes neither note.
  const first = 'Top\nThat quokka here\nEnd\n', second = '```\nThat quokka here\n```\n';
  await add({ 'TD/Row two.md': second });
  await open('TD/Row one.md', first, 200);
  const rowShown = () => wait(async () => (await linkButtons()).join() === 'That quokka here', 3000);
  check(await rowShown(), 'a note has one mention');
  const hold = () => run(async () => {
    const { propertyIndex } = await import('/src/shell/propertyIndex.ts');
    const index = propertyIndex(ws), real = index.aliases, held = [];
    window.asked = 0;
    index.aliases = () => new Promise(done => { window.asked++; held.push(done); });
    window.answer = () => { index.aliases = real; for (const done of held) done(real()); };
  });
  await hold();
  await run(() => ws.open('TD/Row two.md'));
  check(await wait(() => run(() => ws.active.path === 'TD/Row two.md' && window.asked > 0), 2000) && await rowShown(), 'its row is still there while the next note looks the aliases up');
  await click('.unlinked-mention-link'); await sleep(300);
  check(await doc() === second, `Link on it leaves the note now open alone (${JSON.stringify(await doc())})`);
  await run(() => window.answer());
  check(await wait(async () => (await linkButtons()).length === 0, 3000), 'and the row goes');
  await sleep(2500);
  check(await saved('TD/Row one.md') === first && await saved('TD/Row two.md') === second, 'both files are as they were');
  // The same in one note, when the line above makes the mention's line code; an edit that does not still links.
  await run(() => ws.open('TD/Row one.md'));
  check(await rowShown(), 'back in the first note its mention is there');
  await hold();
  const type = (from, to, insert) => run((from, to, insert) => ws.view.dispatch({ changes: { from, to, insert } }), from, to, insert);
  await type(0, 3, '```');
  await click('.unlinked-mention-link'); await sleep(300);
  check(await doc() === first.replace('Top', '```'), `Link does nothing once the line is in a code block (${JSON.stringify(await doc())})`);
  await type(0, 3, 'Tip');
  await click('.unlinked-mention-link');
  const tipped = first.replace('Top', 'Tip').replace('quokka', linked);
  check(await wait(async () => await saved('TD/Row one.md') === tipped, 4000), `and links when it is text again (${JSON.stringify(await saved('TD/Row one.md'))})`);
  await run(() => window.answer());
  // And when its label is defined.
  await open('TD/Out late ref.md', 'Top\n\nSee [Plan-quokka]\n', 200);
  check(await wait(async () => (await linkButtons()).join() === 'See [Plan-quokka]', 3000), 'a label nothing defines has a mention');
  await hold();
  await type(0, 3, '[Plan-quokka]: photo.png');
  await click('.unlinked-mention-link'); await sleep(300);
  const cited = '[Plan-quokka]: photo.png\n\nSee [Plan-quokka]\n';
  check(await doc() === cited, `Link does nothing once it is defined (${JSON.stringify(await doc())})`);
  await run(() => window.answer());
  check(await wait(async () => (await linkButtons()).length === 0, 3000) && await wait(async () => await saved('TD/Out late ref.md') === cited, 4000), `the row goes and the file is whole (${JSON.stringify(await saved('TD/Out late ref.md'))})`);

  // A Markdown link to a name with parentheses, plain or escaped, opens that note.
  await add({ 'TD/Plan_(draft).md': 'The plan.\n' });
  for (const [i, dest] of ['Plan_(draft).md', 'Plan_\\(draft\\).md'].entries()) {
    await open(`TD/Parens ${i}.md`, `See [plan](${dest}).\n`, 200);
    await run(() => grove.run('outgoing-links:open'));
    await wait(async () => (await outgoing()).length === 1 && (await outgoing())[0].startsWith('Plan'), 1500);
    const listed = await outgoing(), files = await run(() => ws.vault.notes.length);
    await click('.outgoing-link-pane .backlink-section:first-child .outgoing-link-item');
    check(listed.join() === 'Plan_(draft)' && await wait(() => run(() => ws.active.path === 'TD/Plan_(draft).md'), 1500) && await run(() => ws.vault.notes.length) === files, `Outgoing links lists ${dest} whole and a click opens it (${listed})`);
  }

  // A name that a task's box and a callout's type hold too, or a block's id with any white space after it: only the one
  // in the text is a mention, and Link leaves the rest of the note as it is, that white space too.
  const ids = who => ['\u00a0', '\t', ' \u2003', '\u3000', '\ufeff', ''].map((space, i) => `${who} kept ${i} ^Zq${space}\n\n`).join('');
  for (const [name, alias, what, note] of [
    ['box', 'Ж', "a task's box or a callout's type", who => `- [Ж] ${who} text Ж\n\n> [!Ж] ${who} title\n`],
    ['block', 'Zq', "a block's id", who => `${who} text Zq\n\n${ids(who)}`],
  ]) {
    const target = `TD/Stage ${name}.md`, file = who => `TD/${who} ${name}.md`, linkedNote = who => note(who).replace(`text ${alias}`, `text [[Stage ${name}|${alias}]]`);
    await add({ [target]: `---\naliases: [${alias}]\n---\nA stage.\n`, [file('shut')]: note('shut'), [file('ajar')]: note('ajar') });
    await open(file('out'), note('out'), 200);
    await run(() => grove.run('outgoing-links:open'));
    await wait(async () => (await linkButtons()).some(t => t.includes(alias)), 3000);
    const rows = await linkButtons();
    check(rows.length === 1 && rows[0].endsWith(`out text ${alias}`), `Outgoing links has no mention in ${what} (${JSON.stringify(rows)})`);
    await click('.unlinked-mention-link');
    check(await wait(async () => await saved(file('out')) === linkedNote('out'), 4000), `and Link changes the text alone (${JSON.stringify(await saved(file('out')))})`);
    await run(async (ajar, target) => { await ws.open(ajar, { where: 'tab' }); await ws.open(target, { where: 'tab' }); }, file('ajar'), target);
    await run(() => grove.run('backlink:open')); await sleep(300);
    const found = () => wait(async () => (await mentions()).some(t => t.includes(alias)), 3000);
    if (!(await found())) { await click('.backlink-view .backlink-section:last-child .backlink-header'); await found(); }
    await wait(async () => (await mentions()).length > 1, 5000); await sleep(500);
    check((await mentions()).length === 2 && await hasRow('shut text') && await hasRow('ajar text'), `nor has Backlinks (${JSON.stringify(await mentions())})`);
    for (const who of ['shut', 'ajar']) {
      const isOpen = await run(path => !!ws.editors.doc(path), file(who));
      await pressLink(`${who} text`);
      check(isOpen === (who === 'ajar') && await wait(async () => await saved(file(who)) === linkedNote(who), 4000), `Link in ${isOpen ? 'an open' : 'a closed'} note changes the text alone (${JSON.stringify(await saved(file(who)))})`);
      await rowGone(`${who} text`);
      await sleep(1000);
    }
  }

  // ---- 8. Settings and search.
  await run(() => grove.run('app:open-settings'));
  await wait(() => run(() => document.activeElement?.classList.contains('setting-search-input')));
  await click('.vertical-tab-nav-item[data-setting-id]');
  const pane = () => run(() => document.querySelector('.modal.mod-settings .vertical-tab-content')?.textContent ?? document.querySelector('.modal.mod-settings').textContent);
  const general = await pane();
  await click('.setting-search-input');
  await send('Input.insertText', { text: 'font' });
  await wait(async () => await pane() !== general, 1500);
  await click('.vertical-tab-nav-item[data-setting-id]');
  await sleep(100);
  check(await pane() === general, 'after a settings search, a click on the section that was selected opens it');
  await press('Escape');
  await add({ 'TD/Tagged.md': '---\ntags: [quollish]\n---\nNo tag in the text.\n' });
  await run(() => grove.run('global-search:open'));
  await click('input[aria-label=Search]');
  await send('Input.insertText', { text: 'tag:#quollish' });
  check(await wait(() => run(() => document.querySelector('.search-results-count-label')?.textContent === '1 result'), 2500), 'a note with the tag in its properties is one result');

  // ---- 9. Bases.
  await add({ 'TD/Lines.base': 'formulas:\n  state: |-\n    if(true,\n      "yes",\n      "no")\nviews:\n- type: table\n  name: One\n  order:\n  - file.name\n  - formula.state\n' });
  await run(() => ws.open('TD/Lines.base'));
  check(await wait(() => run(() => document.querySelector('.bases-view, .bases-table, table')?.textContent.includes('yes')), 3000), 'a base with a formula of several lines opens, and works it out');
  check(await run(() => !!document.querySelector('.bases-view-name')), "the base's view menu is there");
  await click('.bases-view-name');
  await move(await point('.bases-view-option'));
  await click('.bases-view-options');
  const layout = () => run(() => document.querySelector('.bases-config [aria-label="Layout"]')?.value);
  const shown = () => run(() => !!document.querySelector('.bases-config [aria-label="Row height"]')?.getClientRects().length);
  check(await layout() === 'table' && await shown(), "Row height is among a table's settings");
  await run(() => { const s = document.querySelector('.bases-config [aria-label="Layout"]'); s.value = 'cards'; s.dispatchEvent(new Event('change', { bubbles: true })); });
  await sleep(150);
  check(await layout() === 'cards' && !(await shown()), "and not among a card view's");
  const baseShown = selector => run(selector => [...document.querySelectorAll(selector)].some(e => e.getClientRects().length), selector);
  // The layout as the first change to a base without views, or to a view that is an empty mapping: it is written once, and the file opens again.
  const firstView = '  - type: cards\n    name: View\n', keep = pad => `${pad}- type: table # its own\n${pad}  name: Keep\n`;
  for (const [i, [line, written, names]] of [
    ['views: [ ] # mine\n', `views: # mine\n${firstView}`], ['views: []\n', `views:\n${firstView}`], ['views: null # none\n', `views: # none\n${firstView}`], ['views: ~\n', `views:\n${firstView}`], ['', `views:\n${firstView}`],
    ['---\nformulas: {}\n...\n', `---\nformulas: {}\nviews:\n${firstView}...\n`],
    ...['', '  '].map(pad => [`views:\n${pad}- {} # mine\n${keep(pad)}`, `views:\n${pad}- # mine\n${pad}  type: cards\n${keep(pad)}`, 'View,Keep']),
  ].entries()) {
    const path = `TD/First ${i}.base`;
    await add({ [path]: `# top\n${line}` });
    await run(path => ws.open(path), path);
    await wait(async () => await run(() => ws.active.viewFile) === path && await baseShown('.bases-view-name'), 3000);
    await sleep(300);
    await click('.bases-view-name');
    await move(await point('.bases-view-option'));
    await click('.bases-view-options');
    await wait(async () => await layout() === 'table', 2000);
    // Its next option, with the keyboard.
    await run(() => document.querySelector('.bases-config [aria-label="Layout"]').focus());
    await press('ArrowDown');
    const want = `# top\n${written}`;
    check(await wait(async () => await saved(path) === want, 3000), `Layout set to Cards on ${JSON.stringify(line)} writes one type (${JSON.stringify(await saved(path))})`);
    await press('Escape'); await press('Escape');
    await run(async () => { ws.closeTab(ws.active); await ws.open('TD/Alias note.md'); });
    const gone = await wait(async () => !(await baseShown('.bases-view')), 2000);
    await run(path => ws.open(path), path);
    check(gone && await wait(async () => await run(() => ws.active.viewFile) === path && await baseShown('.bases-cards .bases-card'), 4000), 'and closed and opened again it shows its cards');
    if (!names) continue;
    await click('.bases-view-name');
    const listed = await run(() => [...document.querySelectorAll('.bases-view-option .menu-item-title')].map(e => e.textContent).join());
    await click('.bases-view-option:not(.is-current-view) .menu-item-title');
    check(listed === names && await wait(async () => await run(() => [...document.querySelectorAll('.bases-view-name')].find(e => e.getClientRects().length)?.textContent) === 'Keep' && await baseShown('.bases-table') && !(await baseShown('.bases-card')), 3000), `and its other view is there, a table (${listed})`);
    check(await saved(path) === want, 'and the file is as it was saved');
  }
  // The first filter for all views goes after the `---` that starts the file's document.
  const visible = (selector, text = '') => run((selector, text) => { const r = [...document.querySelectorAll(selector)].find(e => e.getClientRects().length && e.textContent.includes(text)).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, selector, text);
  const marked = '---\nviews:\n- type: table\n  name: Keep\n...\n';
  await add({ 'TD/Marked.base': marked });
  await run(() => ws.open('TD/Marked.base'));
  await wait(async () => await run(() => ws.active.viewFile) === 'TD/Marked.base' && await baseShown('.bases-table'), 3000);
  await sleep(300);
  await click(await visible('.bases-toolbar [aria-label="Filter"]'));
  await click('.bases-filter-editor [data-scope="all"] [aria-label="Add filter group"]');
  await wait(async () => await saved('TD/Marked.base') !== marked, 3000);
  const filtered = await saved('TD/Marked.base');
  check(filtered === marked.replace('---\n', '---\nfilters:\n  and:\n    - and: []\n'), `a filter for all views is written inside the file's document (${JSON.stringify(filtered)})`);
  await press('Escape'); await press('Escape');
  // And the first grouping before the `...` that ends it.
  await add({ 'TD/Marked group.base': '---\nformulas: {}\n...\n' });
  await run(() => ws.open('TD/Marked group.base'));
  await wait(async () => await run(() => ws.active.viewFile) === 'TD/Marked group.base' && await baseShown('.bases-table'), 3000);
  await sleep(300);
  await click(await visible('.bases-toolbar [aria-label="Group"]'));
  await click('.bases-group-property');
  await wait(() => baseShown('.bases-group-picker .menu-item'), 2000);
  await click(await visible('.bases-group-picker .menu-item', 'file name'));
  const groupedWant = '---\nformulas: {}\nviews:\n  - type: table\n    name: View\n    groupBy:\n      property: file.name\n      direction: ASC\n...\n';
  check(await wait(async () => await saved('TD/Marked group.base') === groupedWant, 3000), `and so is a first grouping (${JSON.stringify(await saved('TD/Marked group.base'))})`);
  await press('Escape'); await press('Escape');
  // A comment that ends a name of several lines, its text's column found or given: the base opens, and a rename keeps it.
  for (const [i, [header, end = '']] of [['|-'], ['|4-'], ['|', '\n']].entries()) {
    const path = `TD/Lines ${i}.base`, rest = '    # Keep this comment\n  order: [file.name]\n';
    const source = `views:\n- type: table\n  name: ${header}\n      Inbox\n      # data\n${rest}`;
    await add({ [path]: source });
    const name = () => run(() => [...document.querySelectorAll('.bases-view-name')].find(e => e.getClientRects().length)?.textContent);
    const opened = async want => { await run(path => ws.open(path), path); return wait(async () => await run(() => ws.active.viewFile) === path && await name() === want && await baseShown('.bases-table'), 3000); };
    check(await opened(`Inbox\n# data${end}`), `a base opens with a comment under a name after ${header} (${JSON.stringify(await name())})`);
    await sleep(300);
    await click(await visible('.bases-view-name'));
    await move(await point('.bases-view-option'));
    await click('.bases-view-options');
    await wait(() => run(() => document.activeElement?.getAttribute('aria-label') === 'View name'), 2000);
    // Leaving the field as it is leaves the name, whose line breaks the field can't show; so does another layout.
    await press('Tab');
    const left = await run(() => document.activeElement?.getAttribute('aria-label'));
    await sleep(700);
    check(left === 'Layout' && await saved(path) === source, `Tab out of the name field changes nothing (${left}: ${JSON.stringify(await saved(path))})`);
    await press('ArrowDown');
    check(await wait(async () => await saved(path) === source.replace('type: table', 'type: cards'), 3000), `a layout changes the layout alone (${JSON.stringify(await saved(path))})`);
    await press('ArrowUp');
    check(await wait(async () => await saved(path) === source, 3000), 'and back');
    await run(() => document.querySelector('.bases-config [aria-label="View name"]').focus());
    await chord('a');
    await send('Input.insertText', { text: 'New' });
    const want = `views:\n- type: table\n  name: New\n${rest}`;
    check(await wait(async () => await saved(path) === want, 3000), `a rename takes the name's lines and leaves the comment (${JSON.stringify(await saved(path))})`);
    await press('Escape'); await press('Escape');
    await run(async () => { ws.closeTab(ws.active); await ws.open('TD/Alias note.md'); });
    const gone = await wait(async () => !(await baseShown('.bases-view')), 2000);
    check(gone && await opened('New') && await saved(path) === want, 'and it opens again under the new name');
  }
  // The other fields that show such text on one line: a filter's expression and value, and a column's name.
  const wrapped = 'filters:\n  and:\n    - |-\n      file.name != "x" &&\n        file.name != "y"\n    - \'file.name != "a\\nb"\'\nproperties:\n  file.name:\n    displayName: |-\n      The\n      name\nviews:\n  - type: table\n    name: One\n    order: [file.name]\n';
  await add({ 'TD/Wrapped.base': wrapped });
  await run(() => ws.open('TD/Wrapped.base'));
  await wait(async () => await run(() => ws.active.viewFile) === 'TD/Wrapped.base' && await baseShown('.bases-table'), 3000);
  await sleep(300);
  await click(await visible('.bases-toolbar [aria-label="Filter"]'));
  for (const field of ['Filter expression', 'Filter value']) {
    const at = `.bases-filter-editor input[aria-label="${field}"]`;
    await wait(() => baseShown(at), 2000);
    await click(at);
    const focused = await run(at => document.activeElement === document.querySelector(at), at);
    await press('Tab'); await sleep(700);
    check(focused && await run(at => document.activeElement !== document.querySelector(at), at) && await saved('TD/Wrapped.base') === wrapped, `Tab out of ${field} changes nothing (${JSON.stringify(await saved('TD/Wrapped.base'))})`);
  }
  await press('Escape'); await press('Escape');
  await click(await visible('th[data-property="file.name"]'), 'right');
  await click(await visible('.menu-item', 'Edit property'));
  const display = '.bases-edit-property input[aria-label="Display name"]';
  await wait(() => baseShown(display), 2000);
  const inField = await run(display => document.activeElement === document.querySelector(display), display);
  await press('Enter'); await sleep(700);
  check(inField && await saved('TD/Wrapped.base') === wrapped, `Enter in Display name with nothing typed changes nothing (${JSON.stringify(await saved('TD/Wrapped.base'))})`);
  // A list that doubles 30 times would be a billion items written out: the base opens and says so.
  const huge = "formulas:\n  pairs: \"'x'.repeat(30).split('').reduce(list(acc, acc), 'x')\"\nviews:\n";
  for (const type of ['table', 'cards']) {
    await add({ [`TD/Huge ${type}.base`]: `${huge}- type: ${type}\n  name: One\n  order:\n  - file.name\n  - formula.pairs\n` });
    await run(type => ws.open(`TD/Huge ${type}.base`), type);
    const value = () => run(() => [...document.querySelectorAll('[data-property="formula.pairs"][data-value]')].find(e => e.getClientRects().length)?.textContent);
    check(await wait(async () => await value() === '#ERROR: Formula size limit exceeded', 3000), `a formula whose list doubles 30 times is an error in ${type} (${await value()})`);
  }
});
