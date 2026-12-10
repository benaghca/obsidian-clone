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
  // A roomy tab is unchanged: hovering an inactive one shows its ×.
  await run(sel => document.querySelector(sel).style.removeProperty('--tab-width'), STRIP);
  await run(() => { ws.closeTabs(ws.tabs.filter(t => /RT tab [3-5]/.test(t.path ?? ''))); ws.activate(ws.tabs.find(t => t.path === 'RT tab 6.md')); });
  await sleep(500);
  const wide = `${STRIP} .workspace-tab-header[aria-label^="RT tab 1"]:not(.is-closing)`, roomy = await state(wide);
  await move(roomy.spot); await sleep(250);
  check(roomy.width >= 120 && (await state(wide)).closeShown, `Hovering a roomy inactive tab (${roomy.width} px) still shows its close button`);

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
});
