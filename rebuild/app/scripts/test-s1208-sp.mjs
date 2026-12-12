// S1208 SP: fixes from the seventh real-app day (rebuild/S1208_SP_FINDINGS.md), with real keys.
// 1. The quick switcher's recent notes come back after a restart (Obsidian keeps lastOpenFiles):
//    three notes opened with Ctrl+O, the page reloaded, Ctrl+O with nothing typed lists them, most
//    recent first. Before, the list held only the note the restart opened.
// 2. Manage vaults: a path the backend refuses brings the prompt back with that path and the
//    reason under it (no notice over the prompt), so the path is fixed in place: Backspace and
//    typing, then Enter creates the vault. Before, the prompt closed and a notice said why, so the
//    whole path had to be typed again.
// 3. Export to PDF prints a note that fills most of a page on one page: the editor's 50vh of
//    scroll-past-end space is not printed. Export's print state is held open and Chromium prints
//    it (Page.printToPDF); before, the PDF had a blank second page.
import { pdfText, squash } from './pdf-text.mjs';
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, evaluate, press, chord, click, open, check }) => {
  const type = async (text) => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      await sleep(10);
    }
    await sleep(150);
  };
  const rows = () => run(() => [...document.querySelectorAll('.prompt .suggestion-item .suggestion-title')].map((el) => el.textContent));
  const openByName = async (name) => {
    await chord('o');
    await sleep(150);
    await type(name);
    await press('Enter');
    await sleep(300);
  };

  // ----- 1. Recents across a restart -----
  const picks = await run(() => ws.vault.notes.filter((n) => n.path.endsWith('.md') && n.path !== ws.active.path).slice(0, 3).map((n) => ({ path: n.path, name: n.name })));
  check(picks.length === 3, `three notes to open (${JSON.stringify(picks)})`);
  for (const pick of picks) await openByName(pick.name);
  check(await run(() => ws.active.path) === picks[2].path, `Ctrl+O opened ${picks[2].name}`);
  await chord('o');
  await sleep(200);
  const before = await rows();
  await press('Escape');
  check(before[0] === picks[1].name && before[1] === picks[0].name, `before the restart the empty switcher lists the recent notes (${JSON.stringify(before)})`);
  await sleep(800); // the layout is saved a moment after it changes
  await run(() => { window.__stale = true; });
  await send('Page.reload');
  for (let i = 0; i < 100 && !(await evaluate('!window.__stale && !!window.ws?.active.path')); i++) await sleep(50);
  await sleep(500);
  check(await run(() => ws.active.path) === picks[2].path, `the restart reopens ${picks[2].name}`);
  await chord('o');
  await sleep(200);
  const after = await rows();
  await press('Escape');
  check(after[0] === picks[1].name && after[1] === picks[0].name, `after the restart the empty switcher still lists them, most recent first (${JSON.stringify(after)})`);

  // ----- 3. Export to PDF has no blank last page -----
  // Twelve short paragraphs: about 620px, well inside a Letter page (about 980px inside the
  // margins), so 50vh more spills onto a second page. The check below says how tall the note is.
  const body = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1} of a note that fills most of one page.`).join('\n\n');
  await open('SP/Fills a page.md', `# Fills a page\n\n${body}\n`, 400);
  await run(async () => {
    const { api } = await import('/src/api.ts');
    window.__printed = new Promise((resolve) => { api.printPdf = () => new Promise((release) => { window.__release = release; resolve(true); }); });
    const { commands } = await import('/src/commands.ts');
    commands.run('workspace:export-pdf');
    await window.__printed;
  });
  await send('Emulation.setEmulatedMedia', { media: 'print' });
  await sleep(200);
  const page = await run(() => {
    const content = document.querySelector('.print-target .cm-content');
    const last = [...document.querySelectorAll('.print-target .cm-line')].at(-1);
    return { printing: document.body.classList.contains('is-printing'), pad: content && getComputedStyle(content).paddingBottom, text: last?.getBoundingClientRect().bottom ?? 0, doc: document.documentElement.scrollHeight };
  });
  // The PDF Chromium prints, its page count, and the text it shows (scripts/pdf-text.mjs, plain
  // Node: S1208 SP review r2): an empty or cut page must not pass for the note (review r1).
  const printPdf = async () => {
    const bytes = Buffer.from((await send('Page.printToPDF', { printBackground: true })).data, 'base64');
    let text = '';
    try { text = squash(pdfText(bytes)); } catch (err) { text = `(unreadable: ${err.message})`; }
    return { pages: (bytes.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length, text };
  };
  const { pages, text: printed } = await printPdf();
  // The same check must fail on an empty page: the note's lines hidden, the page printed again.
  await run(() => document.head.append(Object.assign(document.createElement('style'), { id: 'sp-blank', textContent: '.print-target .cm-content { visibility: hidden !important; }' })));
  const blank = await printPdf();
  await run(() => document.getElementById('sp-blank')?.remove());
  await send('Emulation.setEmulatedMedia', { media: '' });
  await run(() => window.__release());
  await sleep(200);
  check(page.text < 900, `the note itself fits on one page (${page.text}px)`);
  const holdsNote = (text) => text.includes(squash('Paragraph 1 of a note')) && text.includes(squash('Paragraph 12 of a note that fills most of one page.'));
  check(printed.includes(squash('Fills a page')) && holdsNote(printed), `the PDF holds the note, its last paragraph included (${JSON.stringify(printed.slice(-120))})`);
  check(blank.pages === 1 && !holdsNote(blank.text), `the same check fails on a one-page PDF with the note's lines hidden (${blank.pages} pages, ${JSON.stringify(blank.text.slice(-120))})`);
  check(page.printing && pages === 1, `a note filling most of a page exports to one page (${pages} pages; ${JSON.stringify(page)})`);
  check(await run(() => !document.body.classList.contains('is-printing') && !document.querySelector('.print-target')), 'the print state is cleared after the export');

  // ----- 2. Manage vaults asks again after a refused path -----
  const prompt = () => run(() => ({
    open: !!document.querySelector('.prompt'),
    value: document.querySelector('.prompt input')?.value ?? null,
    note: document.querySelector('.prompt .suggestion-item.is-selected .suggestion-note')?.textContent ?? null,
    notice: [...document.querySelectorAll('.notice')].map((el) => el.textContent).join(' | '),
    vault: document.querySelector('.workspace-drawer-vault-name')?.textContent ?? '',
  }));
  const until = async (test, what, tries = 80) => {
    let last;
    for (let i = 0; i < tries; i++) { try { last = await prompt(); if (test(last)) return last; } catch {} await sleep(50); }
    return last;
  };
  const pick = async (title) => {
    const at = await run((title) => {
      const row = [...document.querySelectorAll('.menu-item')].find((el) => el.querySelector('.menu-item-title')?.textContent === title);
      if (!row) return null;
      const r = row.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, title);
    if (!at) throw new Error(`no menu item ${title}`);
    await click(at);
  };
  const here = await run(() => ({ path: ws.vault.path, name: ws.vault.name }));
  const inNote = () => run(() => !!document.activeElement?.closest('.cm-editor') && document.activeElement !== document.body);
  const openCreate = async () => {
    await click('.vault-switcher');
    await pick('Manage vaults...');
    await pick('Create new vault...');
  };

  // Review r1: Escape gives the keyboard back to the note, with or without a refused path between.
  await click('.cm-content');
  check(await inNote(), 'the caret is in the note before Manage vaults');
  // Review r2: from the press on the vault name until the prompt has the keyboard, the note does
  // not: a key typed early can never edit it.
  await click('.vault-switcher');
  check(!(await inNote()), 'after the press on the vault name the note no longer has the keyboard');
  await pick('Manage vaults...');
  await pick('Create new vault...');
  const early = await run(() => ({ input: document.activeElement === document.querySelector('.prompt input'), text: ws.editors.doc(ws.active.path)?.toString() ?? '' }));
  await type('xk');
  const late = await run(() => ({ value: document.querySelector('.prompt input')?.value ?? null, text: ws.editors.doc(ws.active.path)?.toString() ?? '' }));
  check(early.input && late.value === 'xk' && late.text === early.text, `keys typed at once after choosing Create go to the prompt, and the note is unchanged (${JSON.stringify({ input: early.input, value: late.value, same: late.text === early.text })})`);
  await press('Escape');
  await until((x) => !x.open, 'create closed');
  await click('.cm-content');
  await openCreate();
  await press('Escape');
  await until((x) => !x.open, 'create closed');
  check(await inNote(), 'Escape on Manage vaults\' prompt gives the keyboard back to the note');
  await openCreate();
  await type(here.path);
  await press('Enter');
  let p = await until((x) => x.open && (x.note ?? '').includes('Could not create vault'), 'refused, asked again');
  await press('Escape');
  p = await until((x) => !x.open, 'retry closed');
  check(!p.open && await inNote(), `Escape on the prompt asked again after a refusal gives the keyboard back to the note too (${JSON.stringify(await run(() => document.activeElement?.className ?? null))})`);

  // Review r2: Create from note A; while the request runs, a click into note B in the other pane.
  // Escape on the prompt asked again gives the keyboard to B (where the user put it), and typing
  // edits B, not A.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('SP/Note A.md', 'alpha line\n');
    await api.createNote('SP/Note B.md', 'beta line\n');
    await ws.vault.refreshFiles();
  });
  const openByKeys = async (name) => { await chord('o'); await sleep(150); await type(name); await press('Enter'); await sleep(400); };
  await openByKeys('Note A');
  await chord('p'); await sleep(150); await type('Split right'); await press('Enter'); await sleep(400);
  await openByKeys('Note B');
  const panes = () => run(() => [...document.querySelectorAll('.cm-content')].filter((el) => el.getClientRects().length && el.closest('.workspace-leaf, .workspace-tabs, .view-content')).map((el) => { const r = el.getBoundingClientRect(); return { x: r.x + Math.min(r.width / 2, 120), y: r.y + 10, text: el.textContent }; }).sort((a, b) => a.x - b.x));
  let shown = await panes();
  const paneA = shown.find((x) => x.text.includes('alpha line')), paneB = shown.find((x) => x.text.includes('beta line'));
  check(!!paneA && !!paneB && paneA.x < paneB.x, `notes A and B are side by side (${JSON.stringify(shown)})`);
  const docs = () => run(() => ({ a: ws.editors.doc('SP/Note A.md')?.toString() ?? '', b: ws.editors.doc('SP/Note B.md')?.toString() ?? '' }));
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const create = api.createVault;
    window.__createVault = create;
    api.createVault = async (path) => { await new Promise((resolve) => { window.__releaseCreate = resolve; }); return create(path); };
  });
  await click(paneA);
  await press('End');
  await openCreate();
  await type(here.path);
  await press('Enter');
  for (let i = 0; i < 60 && !(await evaluate('!!window.__releaseCreate')); i++) await sleep(50);
  check(!(await prompt()).open && (await evaluate('!!window.__releaseCreate')), 'the Create request is pending with no prompt open');
  await click(paneB);
  await press('End');
  await run(() => window.__releaseCreate());
  p = await until((x) => x.open && (x.note ?? '').includes('Could not create vault'), 'asked again after B was clicked');
  check(p.open, `the refusal asks again (${JSON.stringify(p)})`);
  await press('Escape');
  await until((x) => !x.open, 'closed');
  await type('zq');
  await sleep(200);
  const typed = await docs();
  check(typed.b.includes('beta linezq') && !typed.a.includes('zq'), `after Escape the keys go to note B, the one clicked while waiting, and note A is untouched (${JSON.stringify(typed)})`);
  await run(async () => { const { api } = await import('/src/api.ts'); api.createVault = window.__createVault; window.__releaseCreate = null; });

  // Review r1: when another modal is up by the time the refusal comes back, the reason is a notice.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const create = api.createVault;
    window.__createVault = create;
    api.createVault = async (path) => { await new Promise((resolve) => { window.__releaseCreate = resolve; }); return create(path); };
  });
  await openCreate();
  await type(here.path);
  await press('Enter');
  for (let i = 0; i < 60 && !(await evaluate('!!window.__releaseCreate')); i++) await sleep(50);
  await chord(',');
  for (let i = 0; i < 60 && !(await evaluate('!!document.querySelector(".modal-container")')); i++) await sleep(50);
  check(await evaluate('!!document.querySelector(".modal-container .modal.mod-settings[aria-label=Settings]") && document.querySelectorAll(".modal-container").length === 1'), 'Settings (and only Settings) is open while the Create is still pending');
  await run(() => window.__releaseCreate());
  p = await until((x) => x.notice.includes('Could not create vault'), 'refusal as a notice');
  const seen = await run(() => {
    const el = [...document.querySelectorAll('.notice')].find((n) => n.textContent.includes('Could not create vault'));
    if (!el) return null;
    const r = el.getBoundingClientRect(), style = getComputedStyle(el);
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { w: Math.round(r.width), h: Math.round(r.height), inView: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth, visible: style.visibility === 'visible' && Number(style.opacity) > 0, onTop: !!top && el.contains(top) };
  });
  check(p.notice.includes(`Could not create vault: already exists: ${here.path}.`) && !p.open && p.vault === here.name && seen?.w > 0 && seen.h > 0 && seen.inView && seen.visible && seen.onTop, `with Settings up, the refusal is a visible notice (above Settings) instead of a prompt that cannot open (${JSON.stringify({ ...p, seen })})`);
  await run(async () => { const { api } = await import('/src/api.ts'); api.createVault = window.__createVault; window.__releaseCreate = null; });
  await press('Escape');
  for (let i = 0; i < 60 && (await evaluate('!!document.querySelector(".modal-container")')); i++) await sleep(50);
  for (let i = 0; i < 160 && (await prompt()).notice; i++) await sleep(50);

  await openCreate();
  await type(here.path);
  await press('Enter');
  p = await until((x) => x.open && (x.note ?? '').includes('Could not create vault'), 'refused create asked again');
  check(p.open && p.value === here.path && p.note === `Could not create vault: already exists: ${here.path}.` && !p.notice && p.vault === here.name, `a refused Create asks again with the same path and why, and no notice (${JSON.stringify(p)})`);
  await type(' two');
  p = await prompt();
  check(p.note === null && p.value === `${here.path} two`, `an edit clears the reason and keeps the path (${JSON.stringify(p)})`);
  await press('Enter');
  let made = '';
  for (let i = 0; i < 120 && made !== `${here.name} two`; i++) { await sleep(100); try { made = await run(() => document.querySelector('.workspace-drawer-vault-name')?.textContent ?? ''); } catch {} }
  check(made === `${here.name} two`, `Enter then creates and opens the fixed path (${JSON.stringify(made)})`);
});
