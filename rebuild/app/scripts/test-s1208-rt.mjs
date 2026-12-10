// S1208 RT: a narrow inactive tab's title click selects it (no hover × over the title), and
// search snippets keep to the words around the match. Real pointer and keyboard input.
import { sleep, withBrowser } from './browser.mjs';

await withBrowser(async ({ send, run, evaluate, chord, move, point, check }) => {
  await run(() => new Promise(resolve => { const wait = () => (window.ws?.vault?.notes?.length ? resolve() : setTimeout(wait, 50)); wait(); }));
  const mouse = (type, p, button = 'left') => send('Input.dispatchMouseEvent', { type, ...p, button, clickCount: 1, buttons: type === 'mousePressed' ? (button === 'middle' ? 4 : 1) : 0 });
  const tap = async (p, button = 'left') => { await move(p); await mouse('mousePressed', p, button); await mouse('mouseReleased', p, button); await sleep(400); };

  // ---- 3. Narrow tabs: eight tabs, one of them a base ----
  const STRIP = '.mod-root .workspace-tabs.mod-active .workspace-tab-header-container';
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('Projects.base', 'views:\n  - type: table\n    name: Table\n');
    for (let i = 1; i <= 6; i++) await api.createNote(`RT tab ${i}.md`, `# Tab ${i}\n\nBody ${i}.\n`);
    await ws.vault.refreshFiles();
    await ws.open('Projects.base', { where: 'tab' });
    for (let i = 1; i <= 6; i++) await ws.open(`RT tab ${i}.md`, { where: 'tab' });
  });
  await sleep(600);
  const base = `${STRIP} .workspace-tab-header[aria-label^="Projects"]:not(.is-closing)`;
  const plain = `${STRIP} .workspace-tab-header[aria-label^="RT tab 2"]:not(.is-closing)`;
  const state = sel => run(sel => {
    const h = document.querySelector(sel);
    if (!h) return { open: false };
    const close = h.querySelector('.workspace-tab-header-inner-close-button'), title = h.querySelector('.workspace-tab-header-inner-title').getBoundingClientRect();
    const spot = { x: title.left + title.width / 2, y: title.top + title.height / 2 };
    const cs = getComputedStyle(close);
    return { open: true, active: h.classList.contains('is-active'), width: Math.round(h.getBoundingClientRect().width), spot,
      closeShown: cs.display !== 'none' && +cs.opacity > 0, underTitle: !!document.elementFromPoint(spot.x, spot.y)?.closest('.workspace-tab-header-inner-close-button') };
  }, sel);
  const tabs = () => evaluate('ws.tabs.length');

  for (const [width, label, sel] of [['0px', 'base tab at its minimum', base], ['70px', 'plain tab at 70 px', plain]]) {
    await run((sel, width) => document.querySelector(sel).style.setProperty('--tab-width', width), STRIP, width);
    await run(() => ws.activate(ws.tabs.find(t => t.path === 'RT tab 6.md')));
    await sleep(300);
    const before = await state(sel), count = await tabs();
    check(before.open && !before.active, `The ${label} is open and inactive (${before.width} px)`);
    await move(before.spot); await sleep(250);
    const hovered = await state(sel);
    check(!hovered.closeShown && !hovered.underTitle, `Hovering the ${label}'s title shows no close button over it`);
    await tap(before.spot);
    const after = await state(sel);
    check(after.open && after.active && await tabs() === count, `A click on the ${label}'s title selects it and closes nothing (${await tabs()} of ${count} tabs)`);
    if (!after.open) await run(path => ws.open(path, { where: 'tab' }), sel === base ? 'Projects.base' : 'RT tab 2.md');
  }
  // Closing still works: the active narrow tab keeps its ×, and middle-click closes an inactive one.
  await run(sel => document.querySelector(sel).style.setProperty('--tab-width', '0px'), STRIP);
  await run(() => ws.activate(ws.tabs.find(t => t.type === 'base'))); await sleep(300);
  const activeBase = await run(sel => { const c = document.querySelector(`${sel} .workspace-tab-header-inner-close-button`), cs = getComputedStyle(c), r = c.getBoundingClientRect();
    return { shown: cs.display !== 'none' && +cs.opacity > 0, x: r.left + r.width / 2, y: r.top + r.height / 2 }; }, base);
  check(activeBase.shown, 'The active narrow base tab shows its close button');
  let count = await tabs();
  await tap(activeBase);
  check(!(await state(base)).open && await tabs() === count - 1, 'Clicking the active narrow tab\'s close button closes it');
  await run(() => ws.activate(ws.tabs.find(t => t.path === 'RT tab 6.md'))); await sleep(300);
  count = await tabs();
  const middle = await state(plain);
  check(!middle.active, 'The plain narrow tab is inactive');
  await tap(middle.spot, 'middle');
  check(!(await state(plain)).open && await tabs() === count - 1, 'Middle-click still closes an inactive narrow tab');
  // Right-click on a crowded inactive tab: its menu is up at once, and its Close closes that tab (review r2).
  const menuTab = `${STRIP} .workspace-tab-header[aria-label^="RT tab 5"]:not(.is-closing)`, menuSpot = (await state(menuTab)).spot;
  count = await tabs();
  await move(menuSpot); await mouse('mousePressed', menuSpot, 'right'); await mouse('mouseReleased', menuSpot, 'right');
  const menu = await run(() => { const m = document.querySelector('.menu'); return m && { opacity: +getComputedStyle(m).opacity, items: [...m.querySelectorAll('.menu-item-title')].map(t => t.textContent) }; });
  check(!!menu && menu.opacity === 1 && menu.items.includes('Close'), `Right-clicking a crowded inactive tab opens its menu at once (${JSON.stringify(menu)})`);
  const closeItem = await run(() => { const t = [...document.querySelectorAll('.menu .menu-item-title')].find(e => e.textContent === 'Close'); const r = t?.getBoundingClientRect(); return r && { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  if (closeItem) await tap(closeItem);
  check(!(await state(menuTab)).open && await tabs() === count - 1, 'Its menu\'s Close closes that narrow tab');
  // A roomy tab is unchanged: hovering an inactive one shows its ×.
  await run(sel => document.querySelector(sel).style.removeProperty('--tab-width'), STRIP);
  await run(() => { ws.closeTabs(ws.tabs.filter(t => /RT tab [3-5]/.test(t.path ?? ''))); ws.activate(ws.tabs.find(t => t.path === 'RT tab 6.md')); });
  await sleep(500);
  const wide = `${STRIP} .workspace-tab-header[aria-label^="RT tab 1"]:not(.is-closing)`, roomy = await state(wide);
  await move(roomy.spot); await sleep(250);
  check(roomy.width >= 120 && (await state(wide)).closeShown, `Hovering a roomy inactive tab (${roomy.width} px) still shows its close button`);
  // An active linked tab at its minimum width shows its × clear of its unlink icon (review r1).
  await run(sel => document.querySelector(sel).style.setProperty('--tab-width', '0px'), STRIP);
  await run(() => { const one = ws.tabs.find(t => t.path === 'RT tab 1.md'); ws.setLink(one, ws.tabs.find(t => t.path === 'RT tab 6.md')); ws.activate(one); });
  await sleep(300);
  const linkedSel = `${STRIP} .workspace-tab-header.is-active.is-linked:not(.is-closing)`;
  await move(await point(`${linkedSel} .workspace-tab-header-status-icon`)); await sleep(250);
  const linked = await run(sel => {
    const h = document.querySelector(sel), l = h.querySelector('.workspace-tab-header-status-icon').getBoundingClientRect(), c = h.querySelector('.workspace-tab-header-inner-close-button'), cb = c.getBoundingClientRect(), cs = getComputedStyle(c);
    return { width: Math.round(h.getBoundingClientRect().width), min: parseFloat(getComputedStyle(h).minWidth), gap: Math.round(cb.left - l.right), shown: cs.display !== 'none' && +cs.opacity > 0 && cb.width > 0 };
  }, linkedSel);
  check(linked.width === linked.min && linked.shown && linked.gap >= 0, `An active linked tab at its minimum width shows its close button clear of its unlink icon ${JSON.stringify(linked)}`);
  await run(sel => { ws.setLink(ws.active, null); document.querySelector(sel).style.removeProperty('--tab-width'); }, STRIP);

  // ---- 5. Search snippets ----
  const words = 'consectetur eiusmod tempor sit do elit dolor lorem ipsum adipiscing amet sed'.split(' ');
  let seed = 7;
  const filler = Array.from({ length: 95 }, () => words[(seed = (seed * 31 + 11) % 97) % words.length]).join(' ');
  const line = `${filler} needle ${filler} needle ${filler}`;
  await run(async (text) => {
    const { api } = await import('/src/api.ts');
    await api.createNote('Inbox/RT long idea.md', `# Part 380\n\n${text}\n\nA short line with a needle.\n`);
    await ws.vault.refreshFiles();
    grove.run('global-search:open');
  }, line);
  await sleep(400);
  const input = await point('.search-view .search-input');
  await tap(input); await chord('a');
  for (const ch of 'needle') { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); }
  for (let i = 0; i < 50 && !(await run(() => [...document.querySelectorAll('.search-view .search-result-file-name')].some(n => n.textContent === 'RT long idea'))); i++) await sleep(50);
  const snippet = await run(() => {
    const group = [...document.querySelectorAll('.search-view .search-result')].find(r => r.querySelector('.search-result-file-name').textContent === 'RT long idea');
    return [...group.querySelectorAll('.search-result-file-match-text')].map(m => ({
      text: m.textContent, height: Math.round(m.getBoundingClientRect().height), lineHeight: parseFloat(getComputedStyle(m).lineHeight) || 17,
      hits: [...m.querySelectorAll('.search-result-file-matched-text')].map(h => ({ text: h.textContent, from: +h.dataset.from })),
    }));
  });
  const long = snippet.find(s => s.text.length > 30 && s.text !== 'A short line with a needle.');
  check(!!long, `The long paragraph has a match row (${snippet.length} rows)`);
  console.log(`  long paragraph: ${line.length} characters; snippet ${long.text.length} characters, ${long.height} px tall`);
  check(long.text.length <= 160, `The long paragraph's snippet keeps to the words around the match (${long.text.length} of ${line.length} characters)`);
  check(long.text.startsWith('…') && long.text.endsWith('…'), 'It is cut with an ellipsis at both ends');
  check(long.hits.length >= 1 && long.hits[0].text === 'needle' && line.slice(long.hits[0].from, long.hits[0].from + 6) === 'needle', 'Its highlight is the first "needle", at its column in the note');
  check(snippet.some(s => s.text === 'A short line with a needle.'), 'A short line is shown whole');
  // A click on the highlight opens the note at that match.
  const hit = await run(() => { const group = [...document.querySelectorAll('.search-view .search-result')].find(r => r.querySelector('.search-result-file-name').textContent === 'RT long idea');
    const r = group.querySelector('.search-result-file-matched-text').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
  await tap(hit); await sleep(300);
  const at = await evaluate('({ path: ws.active.path, line: ws.view.state.doc.lineAt(ws.view.state.selection.main.head).number, col: ws.view.state.selection.main.head - ws.view.state.doc.lineAt(ws.view.state.selection.main.head).from })');
  check(at.path === 'Inbox/RT long idea.md' && at.line === 3 && Math.abs(at.col - line.indexOf('needle')) <= 6, `Clicking the highlight opens the note at that match (line ${at.line}, column ${at.col})`);

  // ---- 5b. No match is out of reach (review r1) ----
  // Every match row of note `name` in `root`: its text, each highlight (column and centre) and its chevron.
  const rowsIn = (root, name) => run((root, name) => {
    const group = [...document.querySelectorAll(`${root} .search-result`)].find(r => r.querySelector('.search-result-file-name')?.textContent === name);
    const mid = e => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
    return group ? [...group.querySelectorAll('.search-result-file-match')].map(row => ({
      text: row.querySelector('.search-result-file-match-text')?.textContent ?? row.textContent, centre: mid(row),
      chevron: row.querySelector('.backlink-context-toggle') && mid(row.querySelector('.backlink-context-toggle')),
      hits: [...row.querySelectorAll('.search-result-file-matched-text')].map(h => ({ text: h.textContent, from: +h.dataset.from, ...mid(h) })),
    })) : null;
  }, root, name);
  const until = async (fn, tries = 100) => { for (let i = 0; i < tries; i++) { const v = await fn(); if (v) return v; await sleep(50); } return fn(); };
  const caret = () => evaluate('({ path: ws.active.path, line: ws.view.state.doc.lineAt(ws.view.state.selection.main.head).number, col: ws.view.state.selection.main.head - ws.view.state.doc.lineAt(ws.view.state.selection.main.head).from })');
  const typeQuery = async text => {
    await tap(await point('.search-view .search-input')); await chord('a');
    for (const ch of text) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); }
  };
  // "Show more context" on the long paragraph's row shows the whole line, every "needle" highlighted, each one a jump target.
  const SEARCH = '.search-view';
  let longRow = (await rowsIn(SEARCH, 'RT long idea')).find(r => r.text !== 'A short line with a needle.');
  await move(longRow.centre); await sleep(200);
  await tap((await rowsIn(SEARCH, 'RT long idea')).find(r => r.text !== 'A short line with a needle.').chevron);
  longRow = await until(async () => (await rowsIn(SEARCH, 'RT long idea'))?.find(r => r.hits.length > 1));
  const lastNeedle = line.lastIndexOf('needle');
  check(!!longRow && longRow.hits.length === 2 && longRow.hits[1].from === lastNeedle && longRow.text.includes(line),
    `"Show more context" shows the whole line with both matches highlighted (${longRow?.hits.length ?? 0} highlights)`);
  if (longRow) {
    await tap(longRow.hits[1]);
    const c = await caret();
    check(c.path === 'Inbox/RT long idea.md' && c.line === 3 && Math.abs(c.col - lastNeedle) <= 6, `Clicking the second match opens the note there (column ${c.col}, match at ${lastNeedle})`);
  }

  // Two different words far apart on one line: both show, each in its own excerpt.
  const two = `zircon ${filler} quasar ${filler}`;
  await run(async (text) => { const { api } = await import('/src/api.ts'); await api.createNote('RT two words.md', `${text}\n`); await ws.vault.refreshFiles(); }, two);
  await typeQuery('zircon quasar');
  const pair = await until(async () => (await rowsIn(SEARCH, 'RT two words'))?.[0]);
  console.log(`  two words ${two.indexOf('quasar')} columns apart: snippet ${pair?.text.length} of ${two.length} characters`);
  check(!!pair && pair.hits.map(h => h.text).join(',') === 'zircon,quasar' && pair.hits[1].from === two.indexOf('quasar'), `A line matching two words far apart highlights both (${pair?.hits.map(h => h.text).join(', ')})`);
  check(!!pair && pair.text.length <= 300 && pair.text.split('…').length === 3, `…in two short excerpts joined by "…" (${pair?.text.length} characters)`);

  // Backlinks: a line with two links to the note, far apart. The compact row shows the first;
  // "Show more context" shows both, and the second jumps to its own link.
  const src = `See [[RT target]] ${filler} and again [[RT target]] here.`;
  await run(async (text) => {
    const { api } = await import('/src/api.ts');
    await api.createNote('RT target.md', '# Target\n'); await api.createNote('RT source.md', `${text}\n`);
    await ws.vault.refreshFiles(); await ws.open('RT target.md'); grove.run('backlink:open');
  }, src);
  const BACK = '.backlink-pane';
  let back = await until(async () => (await rowsIn(BACK, 'RT source'))?.[0]);
  check(!!back && back.hits.length === 1 && back.hits[0].from === src.indexOf('[[RT target]]'), `The compact backlink row highlights the first link (${back?.hits.length ?? 0})`);
  if (back) {
    await move(back.centre); await sleep(200);
    await tap((await rowsIn(BACK, 'RT source'))[0].chevron); // laid out once the row is hovered
    back = await until(async () => (await rowsIn(BACK, 'RT source'))?.find(r => r.hits.length > 1));
  }
  const second = src.lastIndexOf('[[RT target]]');
  check(!!back && back.hits.length === 2 && back.hits[1].from === second, `"Show more context" on the backlink shows both links (${back?.hits.length ?? 0})`);
  if (back) {
    // The whole line is tall: bring the second link into view, then click it where it is.
    await run((root) => [...document.querySelectorAll(`${root} .search-result-file-matched-text`)].find(h => h.closest('.search-result')?.querySelector('.search-result-file-name')?.textContent === 'RT source' && h.dataset.from !== h.closest('.search-result-file-match').querySelector('.search-result-file-matched-text').dataset.from)?.scrollIntoView({ block: 'center' }), BACK);
    await sleep(150);
    back = (await rowsIn(BACK, 'RT source')).find(r => r.hits.length > 1);
    await tap(back.hits[1]);
    const c = await caret();
    check(c.path === 'RT source.md' && c.line === 1 && c.col >= second && c.col <= second + 13, `Clicking the second link opens the source at it (${JSON.stringify(c)}, link at ${second})`);
  }

  // ---- r2: a row budget, the chevron's label, and embedded queries ----
  // Twelve different matched words, each just over a window apart: the compact row stays short.
  // (The mock sends no regex highlights, so the words are typed as an OR query; the unit test covers /item[0-9]+/.)
  const names = 'alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima'.split(' ');
  const items = names.map(w => `${w} ${'filler words of prose '.repeat(3)}`).join('');
  await run(async (text) => { const { api } = await import('/src/api.ts'); await api.createNote('RT items.md', `${text}\n`); await ws.vault.refreshFiles(); grove.run('global-search:open'); }, items);
  await sleep(300);
  await typeQuery(names.join(' OR '));
  let itemRow = await until(async () => (await rowsIn(SEARCH, 'RT items'))?.[0]);
  console.log(`  twelve words: snippet ${itemRow?.text.length} of ${items.length} characters, ${itemRow?.hits.length} highlights`);
  check(!!itemRow && itemRow.text.length <= 300 && itemRow.text.endsWith('…') && itemRow.hits.length >= 1, `A line of twelve different matches stays a short row (${itemRow?.text.length} of ${items.length} characters)`);
  // The note is that one line: "Show more context" shows it whole, and the chevron then says "Hide context".
  await move(itemRow.centre); await sleep(200);
  await tap((await rowsIn(SEARCH, 'RT items'))[0].chevron);
  itemRow = await until(async () => (await rowsIn(SEARCH, 'RT items'))?.find(r => r.hits.length === names.length));
  const label = await run(() => { const g = [...document.querySelectorAll('.search-view .search-result')].find(r => r.querySelector('.search-result-file-name')?.textContent === 'RT items'); return g?.querySelector('.backlink-context-toggle')?.getAttribute('aria-label'); });
  check(!!itemRow, `"Show more context" shows all twelve matches (${itemRow?.hits.length ?? 0})`);
  check(label === 'Hide context', `On a one-line note the expanded row's chevron says "Hide context" (${label})`);

  // An embedded query: the compact row shows the first match; the row's chevron shows the line the index sent, with both.
  const embedLine = `embedneedle ${'quiet words between them '.repeat(5)}embedneedle again`;
  await run(async (text) => {
    const { api } = await import('/src/api.ts');
    await api.createNote('RT embed source.md', `# Source\n\n${text}\n`);
    await api.createNote('RT embed.md', '# Embed\n\nAbove the block.\n\n```query\nembedneedle\n```\n\nBelow the block.\n');
    await ws.vault.refreshFiles(); await ws.open('RT embed.md');
  }, embedLine);
  const EMBED = '.embedded-query', embedRow = () => run(() => {
    const row = document.querySelector('.embedded-query .search-result-file-match[data-path="RT embed source.md"]');
    const mid = e => { const r = e.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };
    return row && { centre: mid(row), text: row.querySelector('.search-result-file-match-text').textContent, hits: [...row.querySelectorAll('.search-result-file-matched-text')].map(h => +h.dataset.from),
      chevron: row.querySelector('.backlink-context-toggle') && getComputedStyle(row.querySelector('.backlink-context-toggle')).display !== 'none' ? mid(row.querySelector('.backlink-context-toggle')) : null,
      label: row.querySelector('.backlink-context-toggle')?.getAttribute('aria-label') ?? null };
  });
  let embed = await until(embedRow);
  check(!!embed && embed.hits.length === 1 && embed.hits[0] === 0, `The embedded query's compact row highlights the first match (${JSON.stringify(embed?.hits)})`);
  if (embed) { await move(embed.centre); await sleep(200); embed = await embedRow(); }
  check(!!embed?.chevron && embed.label === 'Show more context', `Hovering an embedded query row shows its "Show more context" chevron (${embed?.label})`);
  if (embed?.chevron) {
    await tap(embed.chevron);
    embed = await until(async () => { const e = await embedRow(); return e?.hits.length > 1 && e; }, 20);
  }
  const later = embedLine.lastIndexOf('embedneedle');
  check(!!embed && embed.hits.length === 2 && embed.hits[1] === later && embed.text === embedLine && embed.label === 'Hide context', `…which shows the whole line with both matches and offers "Hide context" (${JSON.stringify(embed?.hits)})`);
  check(await evaluate('ws.active.path') === 'RT embed.md', 'The chevron does not open the note');
  if (embed) {
    await tap(embed.centre);
    const c = await caret();
    check(c.path === 'RT embed source.md' && c.line === 3, `Clicking the embedded row still opens the source at its line (${JSON.stringify(c)})`);
  }
  void EMBED;
});
