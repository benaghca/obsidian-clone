// Round RP (RA findings 9 and 11), real keys, clicks and hovers in headless Chromium:
// - the [[ menu draws a note's folder on its own line under the name ("Ada Park" over "People/"),
//   not run into it ("Ada ParkPeople/"); a note at the vault's root stays one line; the menu
//   still opens and follows each key within a frame or two;
// - a link to a heading or block reads "Tax prep > Plan" in Live Preview, Reading view and a
//   table cell, while the note's text keeps "[[Tax prep#Plan]]"; an alias shows only the alias;
//   [[#Heading]] in the same note shows "Heading"; the " > " is part of the link: a click on it
//   follows the link and Ctrl+hover on it previews the note.
import { withBrowser, sleep } from './browser.mjs';

const TAX = '# Tax prep\n\nIntro.\n\n## Plan\n\nPlan body text. ^abc\n\n### Sub\n\nSub text.\n';
const LINKS = `Plain [[Tax prep#Plan]] here.

Alias [[Tax prep#Plan|the plan]] here.

Block [[Tax prep#^abc]] here.

Own [[#Local]] here.

Nested [[Tax prep#Plan#Sub]] here.

Spaced [[Tax prep # Plan]] here.

| Cell |
| --- |
| [[Tax prep#Plan]] |

## Local

![[Tax prep#Plan]]

Last line.
`;
const EXPECTED = [
  ['Plain', 'Tax prep > Plan'],
  ['Alias', 'the plan'],
  ['Block', 'Tax prep > ^abc'],
  ['Own', 'Local'],
  ['Nested', 'Tax prep > Plan > Sub'],
  ['Spaced', 'Tax prep > Plan'],
];

await withBrowser(async ({ send, run, press, chord, move, click, open, check, key }) => {
  const type = async (text) => {
    for (const c of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c, unmodifiedText: c, windowsVirtualKeyCode: c.toUpperCase().charCodeAt(0) });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: c, windowsVirtualKeyCode: c.toUpperCase().charCodeAt(0) });
    }
  };
  const caretAtEnd = async () => {
    const p = await run(() => {
      ws.view.dispatch({ selection: { anchor: ws.view.state.doc.length }, scrollIntoView: true });
      const r = ws.view.coordsAtPos(ws.view.state.doc.length);
      return { x: r.left + 2, y: (r.top + r.bottom) / 2 };
    });
    await click(p);
  };

  // ---- 9: the [[ menu's folder line
  await run(async (tax) => {
    const { api } = await import('/src/api.ts');
    await api.createNote('People/Ada Park.md', '# Ada Park\n');
    await api.createNote('Ada Root.md', '# Ada Root\n');
    await api.createNote('Tax prep.md', tax);
    await ws.vault.refreshFiles();
  }, TAX);
  await open('Menu.md', 'Menu note.\n\n', 150);
  await run(() => ws.setMode('live'));
  await caretAtEnd();
  // Each key's time to the first frame whose menu is on screen and shows that key's query: the
  // top row's matched letters are the query (an empty query: the menu is open).
  const timed = async (c, query) => {
    const started = run((query) => new Promise((resolve) => {
      window.addEventListener('keydown', () => {
        const t = performance.now();
        const look = () => {
          // Drawn on screen: CodeMirror parks a new tooltip at top -10000px until it places it.
          const tip = document.querySelector('.cm-tooltip.cm-link-suggest');
          const r = tip?.getBoundingClientRect();
          const placed = !!tip && tip.style.top !== '-10000px' && getComputedStyle(tip).visibility !== 'hidden'
            && r.height > 0 && r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
          const top = tip?.querySelector('li');
          const matched = top ? [...top.querySelectorAll('.cm-completionMatchedText')].map((m) => m.textContent).join('') : null;
          if (placed && top && matched.toLowerCase() === query.toLowerCase()) resolve(Math.round(performance.now() - t));
          else if (performance.now() - t < 1000) requestAnimationFrame(look);
          else resolve(-1);
        };
        requestAnimationFrame(look);
      }, { capture: true, once: true });
      window.armed = true;
    }), query);
    while (!(await run(() => window.armed === true))) await sleep(5);
    await run(() => { window.armed = false; });
    await type(c);
    return started;
  };
  // Five rounds of [[ A d a; between them Escape, Shift+Home and Backspace clear the line. The
  // last round leaves the menu open for the checks below.
  const KEYS = [['[', ''], ['A', 'A'], ['d', 'Ad'], ['a', 'Ada']];
  const times = KEYS.map(() => []);
  for (let round = 0; round < 5; round++) {
    if (round) { await press('Escape'); await press('End'); await press('Home', 8); await press('Backspace'); await sleep(150); }
    await type('[');
    for (const [i, [c, query]] of KEYS.entries()) { times[i].push(await timed(c, query)); await sleep(120); }
  }
  await sleep(150);
  const rows = await run(() => [...document.querySelectorAll('.cm-link-suggest li')].map((li) => {
    const label = li.querySelector('.cm-completionLabel'), detail = li.querySelector('.cm-completionDetail');
    const l = label.getBoundingClientRect(), d = detail?.getBoundingClientRect();
    return { name: label.textContent, folder: detail?.textContent ?? null, labelBottom: l.bottom, labelLeft: l.left, labelRight: l.right,
      detailTop: d?.top ?? null, detailLeft: d?.left ?? null, height: li.getBoundingClientRect().height, cls: li.className };
  }));
  const ada = rows.find((r) => r.name === 'Ada Park'), root = rows.find((r) => r.name === 'Ada Root');
  check(ada && ada.folder === 'People/' && ada.detailTop >= ada.labelBottom - 1 && Math.abs(ada.detailLeft - ada.labelLeft) < 1,
    `a note in a folder shows the folder on its own line under the name (${JSON.stringify(ada)})`);
  check(root && root.folder === null && root.height < 40, `a note at the root stays one line (${JSON.stringify(root)})`);
  const median = (list) => [...list].sort((a, b) => a - b)[list.length >> 1];
  const timing = KEYS.map(([c], i) => `${c === '[' ? '[[' : c} ${times[i].join('/')}`).join(', ');
  check(times.every((list) => list.every((t) => t >= 0 && t < 100) && median(list) < 50),
    `the menu is on screen on [[ and follows each key: median under 50ms, every key under 100ms (${timing} ms)`);
  // A real click on the folder line picks that note.
  const folderPoint = await run(() => {
    const li = [...document.querySelectorAll('.cm-link-suggest li')].find((l) => l.querySelector('.cm-completionLabel').textContent === 'Ada Park');
    const r = li.querySelector('.cm-completionDetail').getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await click(folderPoint);
  await sleep(200);
  check(await run(() => /\[\[(People\/)?Ada Park\]\]\n?$/.test(ws.view.state.doc.toString())), `a click on the folder line inserts that note's link (${JSON.stringify(await run(() => ws.view.state.doc.toString().slice(-30)))})`);
  check(await run(async () => (await (await import('/src/api.ts')).api.readNote('People/Ada Park.md')) === '# Ada Park\n'), 'the picked note is unchanged');

  // ---- 11: a heading or block link reads "Note > Heading"
  await open('Links.md', LINKS, 300);
  await run(() => ws.setMode('live'));
  await caretAtEnd();
  await sleep(200);
  const shown = () => run((expected) => expected.map(([word]) => {
    const line = [...document.querySelectorAll('.cm-content > .cm-line')].find((l) => l.textContent.startsWith(word + ' '));
    return [word, line?.querySelector('.cm-rendered-link')?.textContent ?? null];
  }), EXPECTED);
  const cell = () => run(() => document.querySelector('.cm-table-widget .cm-rendered-link, table .cm-rendered-link')?.textContent ?? null);
  const modeNow = () => run(() => (ws.view.dom.classList.contains('is-reading-mode') ? 'reading' : 'live'));
  for (const mode of ['live', 'reading']) {
    if (mode === 'reading') { await chord('e'); await sleep(400); }
    check(await modeNow() === mode, `the editor is in ${mode === 'live' ? 'Live Preview' : 'Reading view'} (${await modeNow()})`);
    const got = await shown();
    for (const [i, [word, want]] of EXPECTED.entries()) check(got[i][1] === want, `${mode}: ${word} link reads "${want}" (${JSON.stringify(got[i][1])})`);
    check(await cell() === 'Tax prep > Plan', `${mode}: a link in a table cell reads "Tax prep > Plan" (${JSON.stringify(await cell())})`);
    const embed = await run(() => document.querySelector('.markdown-embed')?.textContent ?? null);
    check(!!embed && embed.includes('Plan body text') && !embed.includes('Intro.'),
      `${mode}: the heading embed shows the section and not the rest of the note (${JSON.stringify(embed)})`);
  }
  await chord('e');
  await sleep(400);
  check(await modeNow() === 'live', `Ctrl+E goes back to Live Preview (${await modeNow()})`);
  check(await run(async () => (await import('/src/api.ts')).api.readNote('Links.md')) === LINKS && await run((src) => ws.view.state.doc.toString() === src, LINKS), 'the note on disk and in the editor keeps [[Tax prep#Plan]]');

  // The caret in the link shows its source.
  // A real click past the line's end, then Left keys to the link's end.
  const lineEnd = await run(() => { const r = ws.view.coordsAtPos(ws.view.state.doc.line(1).to); return { x: r.right + 40, y: (r.top + r.bottom) / 2 }; });
  await click(lineEnd);
  for (let i = 0; i < ' here.'.length; i++) await press('ArrowLeft');
  await sleep(100);
  check(await run(() => document.querySelector('.cm-content > .cm-line').textContent === 'Plain [[Tax prep#Plan]] here.'), 'with the caret in it, the link shows its source');
  await caretAtEnd();
  await sleep(150);

  // The " > " is the link's: Ctrl+hover previews, a click follows.
  const sep = await run(() => {
    const line = [...document.querySelectorAll('.cm-content > .cm-line')].find((l) => l.textContent.startsWith('Plain '));
    const s = line.querySelector('.cm-rendered-link .cm-link-separator');
    if (!s) return null;
    const r = s.getBoundingClientRect();
    const p = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    return { ...p, href: document.elementFromPoint(p.x, p.y)?.closest('[data-href]')?.dataset.href ?? null };
  });
  check(sep?.href === 'Tax prep#Plan', `the " > " sits inside the link (${JSON.stringify(sep)})`);
  if (sep) {
    await move({ x: sep.x, y: sep.y });
    await key('Control', 2);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: sep.x, y: sep.y, modifiers: 2 });
    let popover = false;
    for (let i = 0; i < 30 && !popover; i++) { await sleep(50); popover = await run(() => !!document.querySelector('.hover-popover')); }
    await key('Control', 0, 'keyUp');
    check(popover && await run(() => document.querySelector('.hover-popover').textContent.includes('Plan body text')), 'Ctrl+hover on the " > " previews the linked note (Tax prep, with the Plan section)');
    await move({ x: 5, y: 5 });
    await press('Escape');
    await sleep(300);
    await click({ x: sep.x, y: sep.y });
    await sleep(400);
    const at = await run(() => ({ path: ws.active.path, line: ws.view.state.doc.lineAt(ws.view.state.selection.main.head).text }));
    check(at.path === 'Tax prep.md' && at.line === '## Plan', `a click on the " > " opens the note at the heading (${JSON.stringify(at)})`);
  }
});
