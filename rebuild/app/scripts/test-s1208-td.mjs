// S1208 TD: Reading view and rich Markdown, the link and tag panes, Settings, Bases and PDF export, from a real-app day.
// 1. Tasks: any character in the box is a ticked task, only x is struck; a tick can be undone with Ctrl+Z wherever the keyboard was.
// 2. Code: the copy button copies every line of code in a list, says "Copied", and shows over the whole block.
// 3. A table's [[Note\|alias]] opens the note.
// 4. Back, Forward and a tab switch return to the exact place; a note too long to draw whole keeps its height, and the
//    caret's heading its look, while they are scrolled away (what WebKit cut a wheel's glide short over).
// 5. Reading view: Ctrl+Home and Ctrl+End reach the ends; a footnote's way back is on its line; the fold marker has the theme's colours.
// 6. Export to PDF prints folded sections too, and folds them again.
// 7. Outgoing links lists Markdown links and full unresolved paths; unlinked mentions know aliases and leave properties alone.
// 8. Settings: after a search, the section that was selected opens again. A tag in properties counts as a search result.
// 9. Bases: a formula of several lines opens; Row height is a table's alone.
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
    await run(() => ws.open('TD/Other.md')); await sleep(200);
    await run(() => grove.run('app:go-back'));
    await wait(() => run(() => ws.active.path === 'TD/Long.md')); await sleep(300);
    const back = await scroller();
    check(Math.abs(back.top - top) <= 1, `Back returns to the exact place (${m}: ${top} -> ${back.top})`);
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
  await run(() => ws.open('TD/Alias note.md')); await sleep(200);
  await run(() => grove.run('backlink:open')); await sleep(150);
  await click('.backlink-view .backlink-section:last-child .backlink-header');
  const mentions = () => run(() => [...document.querySelectorAll('.backlink-view .backlink-section:last-child .search-result-file-match-text')].map(e => e.textContent));
  await wait(async () => (await mentions()).length >= 2, 2500);
  const said = await mentions();
  check(said.some(t => t.includes('A quokka here')) && said.some(t => t.includes('quokka smiled')) && !said.some(t => t.includes('about')), `Unlinked mentions finds the alias, and not in properties (${JSON.stringify(said)})`);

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
  const has = sel => run(sel => !!document.querySelector(sel), sel);
  if (await has('.bases-view-name')) {
    await click('.bases-view-name');
    await move(await point('.bases-view-option'));
    await click('.bases-view-options');
    const shown = () => run(() => !!document.querySelector('.bases-config [aria-label="Row height"]')?.getClientRects().length);
    check(await shown(), "Row height is among a table's settings");
    await run(() => { const s = document.querySelector('.bases-config [aria-label="Layout"]'); s.value = 'cards'; s.dispatchEvent(new Event('change', { bubbles: true })); });
    await sleep(150);
    check(!(await shown()), "and not among a card view's");
  }
});
