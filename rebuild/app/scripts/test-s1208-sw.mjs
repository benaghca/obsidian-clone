// S1208 SW: a thirteenth real-app day on e81c8592, its fixes checked with real keys, hover, clicks and
// drags in headless Chromium against the mock vault.
//  1. Ctrl+B, a word, Ctrl+B typed "**urgent******": the second press inserted another pair where
//     Obsidian steps out of the bold. Ctrl+I the same.
//  2. A base in a narrow pane cut off its toolbar: Sort, Group, Filter, Properties and New were past
//     the pane's edge. Obsidian shows them as icons there.
//  3. (SR item 8) With the caret at the start of an embed's line, the line read "!" and a drawn link.
//  4. (SU finding 6) A line typed right under a table, with no blank line, joined the table as a row
//     where Obsidian draws a paragraph.
//  5. A bracketed word ("[draft]", a callout's "[!note]" being edited) was drawn as a link.
import { withBrowser, sleep } from './browser.mjs';

const BASE = `filters:
  and:
    - file.inFolder("SW")
views:
  - type: table
    name: All of the SW notes here
    order:
      - file.name
      - status
`;

await withBrowser(async ({ run, send, open, move, click, press, chord, check }) => {
  const typeKeys = async (text) => { for (const ch of text) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); } };
  const doc = () => run(() => ws.editors.viewOf(ws.activeGroup).state.doc.toString());
  const toEnd = () => run(() => { const v = ws.editors.viewOf(ws.activeGroup); v.focus(); v.dispatch({ selection: { anchor: v.state.doc.length } }); });

  // ---- 1. Ctrl+B, a word, Ctrl+B steps out of the bold; Ctrl+I the same.
  await open('SW/Bold.md', 'Start', 300);
  await toEnd();
  await press('Enter');
  await chord('b');
  await typeKeys('urgent');
  await chord('b');
  await typeKeys(' items');
  await press('Enter');
  await chord('i');
  await typeKeys('soft');
  await chord('i');
  await typeKeys(' word');
  await sleep(100);
  const typed = await doc();
  check(typed === 'Start\n**urgent** items\n*soft* word', `Ctrl+B, a word, Ctrl+B (and Ctrl+I) types one bold (italic) word and steps out of it (${JSON.stringify(typed)})`);

  // ---- 3. The caret at the start of an embed's line shows the embed's whole source.
  await run(async () => { const { api } = await import('/src/api.ts'); await api.createNote('SW/SW target.md', 'Target body.\n'); await ws.vault.refreshFiles(); });
  await open('SW/Embed.md', 'first line\n![[SW target]]\nafter line', 400);
  await toEnd();
  await press('ArrowUp');
  await press('Home');
  await sleep(200);
  const embedLine = await run(() => {
    const v = ws.editors.viewOf(ws.activeGroup), head = v.state.selection.main.head, line = v.state.doc.lineAt(head);
    const dom = [...v.contentDOM.querySelectorAll('.cm-line')].find((el) => el.textContent.startsWith('!'));
    return { atStart: head === line.from, text: line.text, shown: dom?.textContent ?? null, drawn: !!v.contentDOM.querySelector('.internal-embed, .markdown-embed') };
  });
  check(embedLine.atStart && embedLine.text === '![[SW target]]' && embedLine.shown?.startsWith('![[SW target]]') && embedLine.drawn, `ArrowUp and Home put the caret at the start of the embed's line, which shows its whole source with the embed drawn below (${JSON.stringify(embedLine)})`);
  await typeKeys('Q');
  check((await doc()) === 'first line\nQ![[SW target]]\nafter line', 'typing there goes in before the "!"');

  // ---- 5. A bracketed word with no definition is text, as in Obsidian (it was drawn as a link).
  await open('SW/Brackets.md', 'Start', 300);
  await toEnd();
  await press('Enter');
  await typeKeys('[draft] text and [x] here');
  await press('Enter');
  await typeKeys('plain');
  await sleep(200);
  const brackets = await run(() => {
    const v = ws.editors.viewOf(ws.activeGroup), line = [...v.contentDOM.querySelectorAll('.cm-line')].find((el) => el.textContent.includes('draft'));
    return { text: line?.textContent ?? null, links: line ? line.querySelectorAll('.cm-link').length : -1 };
  });
  check(brackets.text === '[draft] text and [x] here' && brackets.links === 0 && (await doc()) === 'Start\n[draft] text and [x] here\nplain', `typed "[draft] text and [x] here" reads as text, not links (${JSON.stringify(brackets)})`);

  // ---- 4. A line under a table, with no blank line, is a paragraph, in both views.
  await open('SW/Table.md', '| x | y |\n|---|---|\n| 1 | 2 |\n3 after\n\nnext para\n', 400);
  await toEnd();
  await sleep(300);
  const tableIn = () => run(() => {
    const v = ws.editors.viewOf(ws.activeGroup), table = v.contentDOM.querySelector('.cm-table-widget table');
    const lines = [...v.contentDOM.querySelectorAll('.cm-line')].map((el) => el.textContent.trim()).filter(Boolean);
    return { rows: table ? [...table.querySelectorAll('tr')].map((tr) => tr.textContent.trim()) : null, paragraph: lines.includes('3 after'), reading: v.dom.classList.contains('is-reading-mode') };
  });
  const live = await tableIn();
  check(JSON.stringify(live.rows) === JSON.stringify(['xy', '12']) && live.paragraph && !live.reading, `Live Preview: the table has its header and one row, and "3 after" is a paragraph under it (${JSON.stringify(live)})`);
  await chord('e');
  await sleep(500);
  const reading = await tableIn();
  check(JSON.stringify(reading.rows) === JSON.stringify(['xy', '12']) && reading.paragraph && reading.reading, `Reading view: the same (${JSON.stringify(reading)})`);
  await chord('e');
  await sleep(300);

  // ---- 2. A base in a narrow pane keeps every toolbar control in reach.
  await run(async (BASE) => {
    const { api } = await import('/src/api.ts');
    for (const [name, status] of [['One', 'todo'], ['Two', 'doing']]) await api.createNote(`SW/${name}.md`, `---\nstatus: ${status}\n---\n${name}\n`);
    await api.createNote('SW/Things.base', BASE);
    await ws.vault.refreshFiles();
    await ws.open('SW/Things.base');
  }, BASE);
  for (let i = 0; i < 50 && !(await run(() => !!document.querySelector('.bases-toolbar .bases-count'))); i++) await sleep(100);
  await run(() => grove.run('workspace:split-vertical'));
  await sleep(500);
  const leftTabs = () => run(() => [...document.querySelectorAll('.workspace-tabs')].filter((e) => e.offsetParent).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0].getBoundingClientRect().width);
  const drag = async (width) => {
    const h = await run(() => {
      const left = [...document.querySelectorAll('.workspace-tabs')].filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect()).sort((a, b) => a.left - b.left)[0];
      const r = [...document.querySelectorAll('.workspace-leaf-resize-handle.mod-split')].map((e) => e.getBoundingClientRect()).find((r) => r.height > 100 && Math.abs(r.left + r.width / 2 - left.right) < 12);
      return r && { x: r.left + r.width / 2, y: r.top + r.height / 2, width: left.width };
    });
    check(!!h, 'the divider between the panes is found');
    const dx = width - h.width;
    await move(h);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: h.x, y: h.y, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 8; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: h.x + (i * dx) / 8, y: h.y, button: 'left', buttons: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: h.x + dx, y: h.y, button: 'left', clickCount: 1 });
    await sleep(400);
    return leftTabs();
  };
  // The left pane's toolbar: each control's box, and the pane's right edge.
  const toolbar = () => run(() => {
    const pane = [...document.querySelectorAll('.workspace-tabs')].filter((e) => e.offsetParent).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0];
    const edge = pane.getBoundingClientRect().right;
    const bar = pane.querySelector('.bases-toolbar');
    const controls = [...bar.querySelectorAll(':scope > button, .bases-toolbar-actions button, .bases-search-input:not([hidden])')].map((el) => {
      const r = el.getBoundingClientRect();
      return { name: el.getAttribute('aria-label'), left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) };
    });
    return { edge: Math.round(edge), controls };
  });
  const inside = (t) => t.controls.every((c) => c.width > 0 && c.right <= t.edge - 4);
  const at = async (label) => run((label) => {
    const pane = [...document.querySelectorAll('.workspace-tabs')].filter((e) => e.offsetParent).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0];
    const r = pane.querySelector(`.bases-toolbar [aria-label="${label}"]`).getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, label);
  const tip = () => run(() => document.querySelector('.tooltip')?.textContent ?? null);

  const pane = await drag(250);
  check(Math.abs(pane - 250) <= 4, `the left pane is dragged to about 250px (${pane.toFixed(0)}px)`);
  const narrow = await toolbar();
  const names = narrow.controls.map((c) => c.name);
  check(['View', 'Results', 'Sort', 'Group', 'Filter', 'Properties', 'Search', 'New'].every((n) => names.includes(n)) && inside(narrow), `250px: every toolbar control is inside the pane (edge ${narrow.edge}: ${narrow.controls.map((c) => `${c.name} ${c.left}-${c.right}`).join(', ')})`);
  // An icon with no label shows its name on hover; a click opens its menu at once.
  await move({ x: 300, y: 500 });
  await move(await at('Filter'));
  await sleep(450);
  check((await tip()) === 'Filter', `250px: hovering the Filter icon shows "Filter" (${await tip()})`);
  await click(await at('Sort'));
  check(await run(() => !!document.querySelector('.bases-sort-menu')), '250px: a click on the Sort icon opens its menu at once');
  await press('Escape');
  await sleep(100);
  // The search box opened in the narrow pane: it filters, and New stays in reach.
  await click(await at('Search'));
  await sleep(100);
  await typeKeys('One');
  await sleep(400);
  const searching = await toolbar();
  const rows = await run(() => [...document.querySelectorAll('.workspace-tabs')].filter((e) => e.offsetParent).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0].querySelectorAll('.bases-table tbody tr[data-path]').length);
  check(rows === 1 && searching.controls.some((c) => c.name === 'Search results') && inside(searching), `250px, searching "One": one row (${rows}), and the box and New stay in the pane (edge ${searching.edge}: ${searching.controls.map((c) => `${c.name} ${c.left}-${c.right}`).join(', ')})`);
  await press('Escape');
  await sleep(100);

  // At a normal width the toolbar is as before: labels shown, and no tip over a label.
  await drag(760);
  const wide = await toolbar();
  const props = wide.controls.find((c) => c.name === 'Properties');
  check(inside(wide) && props.width > 60, `760px: the actions show their labels (Properties ${props.width}px wide)`);
  await move({ x: 300, y: 500 });
  await move(await at('Sort'));
  await sleep(450);
  check((await tip()) === null, '760px: hovering the labelled Sort button shows no tip over its label');
});
