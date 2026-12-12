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
import { mkdirSync, writeFileSync } from 'node:fs';
import { pdfText, squash } from './pdf-text.mjs';
import { withBrowser, sleep } from './browser.mjs';

/**
 * A small PDF for the reader's own checks (review r3): one page drawing `content` with a Type1 font
 * whose ToUnicode maps the printable ASCII codes, plus the variations the checks name.
 */
function fixturePdf({ content = 'BT /F1 12 Tf (Hello) Tj ET', unusedForm, drawnForm, indirectLength, lengthPastEnd, truncate, badFlate, objStm } = {}) {
  const parts = ['%PDF-1.4\n'];
  const obj = (id, body) => parts.push(`${id} 0 obj\n${body}\nendobj\n`);
  const stream = (id, data, extra = '') => obj(id, `<< /Length ${Buffer.byteLength(data, 'latin1')}${extra} >>\nstream\n${data}\nendstream`);
  const forms = unusedForm || drawnForm ? ' /XObject << /Fm1 7 0 R >>' : '';
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >>${forms} >> /Contents 4 0 R >>`);
  const page = drawnForm ? `${content} /Fm1 Do` : content;
  if (indirectLength) {
    obj(4, `<< /Length ${indirectLength} 0 R >>\nstream\n${page}\nendstream`);
    obj(indirectLength, String(Buffer.byteLength(page, 'latin1')));
  } else if (lengthPastEnd) obj(4, `<< /Length 99999 >>\nstream\n${page}\nendstream`);
  else if (badFlate) obj(4, `<< /Length 12 /Filter /FlateDecode >>\nstream\nnot deflated\nendstream`);
  else stream(4, page);
  obj(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 6 0 R >>');
  stream(6, '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n1 beginbfrange\n<20> <7E> <0020>\nendbfrange\nendcmap\nend\nend');
  if (forms) stream(7, 'BT /F1 12 Tf (Form) Tj ET', ' /Type /XObject /Subtype /Form /BBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> >>');
  if (objStm) stream(8, '9 0 << /Ghost true >>', ' /Type /ObjStm /N 1 /First 4');
  parts.push('trailer\n<< /Root 1 0 R >>\n%%EOF\n');
  const pdf = parts.join('');
  return Buffer.from(truncate ? pdf.slice(0, pdf.indexOf('stream\n') + 9) : pdf, 'latin1');
}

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
  // The PDF checks are recorded here and reported at the end, after the vault checks, so a PDF the
  // reader cannot read never stops the checks that do not depend on it (S1208 SP review r3).
  const pdfResults = [];
  const later = (ok, message) => pdfResults.push([!!ok, message]);
  // The reader itself, on small PDFs built here: it must read what a page draws, skip what it does
  // not draw, and refuse (never hang on) a stream or mapping it cannot read.
  const tryRead = (bytes) => { try { return { text: squash(pdfText(bytes).pages.join('\n')) }; } catch (err) { return { error: err.message }; } };
  later(tryRead(fixturePdf({})).text === 'Hello', 'the PDF reader reads a page\'s text (Hello)');
  later(tryRead(fixturePdf({ content: 'BT /F1 12 Tf (Hello) Tj 3 Tr (Ghost) Tj 0 Tr (!) Tj ET' })).text === 'Hello!', 'text drawn in rendering mode 3 (invisible) is not counted');
  later(tryRead(fixturePdf({ unusedForm: true })).text === 'Hello', 'text in a form the page never draws is not counted');
  later(tryRead(fixturePdf({ drawnForm: true })).text === 'HelloForm', 'text in a form the page draws with Do is counted');
  later(tryRead(fixturePdf({ indirectLength: 123 })).text === 'Hello', 'a /Length given as a multi-digit indirect object (123 0 R) reads the whole stream');
  for (const [broken, what] of [[{ lengthPastEnd: true }, '/Length past the end of the file'], [{ truncate: true }, 'a file cut inside an object'], [{ badFlate: true }, 'a Flate stream that does not inflate'], [{ content: 'BT /F1 12 Tf <01> Tj ET' }, 'a code its font cannot map'], [{ objStm: true }, 'an object stream']]) {
    const started = Date.now();
    const read = tryRead(fixturePdf(broken));
    later(read.error && Date.now() - started < 2000, `the PDF reader refuses ${what} at once (${JSON.stringify(read)})`);
  }

  // Twelve short paragraphs: about 620px, well inside a Letter page (about 980px inside the
  // margins), so 50vh more spills onto a second page. The check below says how tall the note is.
  const body = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1} of a note that fills most of one page.`).join('\n\n');
  await open('SP/Fills a page.md', `# Fills a page\n\n${body}\n`, 400);
  let page = {}, printed = { pages: 0, error: 'not printed' }, blank = { pages: 0, error: 'not printed' };
  try {
    await run(async () => {
      const { api } = await import('/src/api.ts');
      window.__printed = new Promise((resolve) => { api.printPdf = () => new Promise((release) => { window.__release = release; resolve(true); }); });
      const { commands } = await import('/src/commands.ts');
      commands.run('workspace:export-pdf');
      await window.__printed;
    });
    await send('Emulation.setEmulatedMedia', { media: 'print' });
    await sleep(200);
    page = await run(() => {
      const content = document.querySelector('.print-target .cm-content');
      const last = [...document.querySelectorAll('.print-target .cm-line')].at(-1);
      return { printing: document.body.classList.contains('is-printing'), pad: content && getComputedStyle(content).paddingBottom, text: last?.getBoundingClientRect().bottom ?? 0, doc: document.documentElement.scrollHeight };
    });
    // The PDF Chromium prints: its pages and the text each draws (scripts/pdf-text.mjs, plain Node).
    const printPdf = async (name) => {
      let bytes;
      try { bytes = Buffer.from((await send('Page.printToPDF', { printBackground: true })).data, 'base64'); } catch (err) { return { pages: 0, error: `printToPDF failed: ${err.message}` }; }
      const dump = process.env.SP_PDF_DUMP;
      if (dump) try { mkdirSync(dump, { recursive: true }); writeFileSync(`${dump}/${name}.pdf`, bytes); } catch (err) { console.log(`(could not keep ${name}.pdf: ${err.message})`); }
      try { const read = pdfText(bytes); return { pages: read.pages.length, text: read.pages.map(squash) }; } catch (err) { return { pages: 0, error: err.message }; }
    };
    printed = await printPdf('note');
    // The same check must fail on an empty page: the note's lines hidden, the page printed again.
    await run(() => document.head.append(Object.assign(document.createElement('style'), { id: 'sp-blank', textContent: '.print-target .cm-content { visibility: hidden !important; }' })));
    blank = await printPdf('blank');
  } catch (err) {
    later(false, `Export to PDF ran to the print (${err.message})`);
  } finally {
    // Whatever happened above, the export is let go and the page is back to normal.
    await run(() => { document.getElementById('sp-blank')?.remove(); window.__release?.(); window.__release = null; }).catch(() => {});
    await send('Emulation.setEmulatedMedia', { media: '' }).catch(() => {});
    await sleep(200);
  }
  const title = squash('Fills a page'), first = squash('Paragraph 1 of a note'), last = squash('Paragraph 12 of a note that fills most of one page.');
  later(page.text < 900, `the note itself fits on one page (${page.text}px)`);
  later(!printed.error && printed.text[0].includes(title) && printed.text[0].includes(first) && printed.text[0].includes(last), `the PDF's page holds the note, its last paragraph included (${JSON.stringify(printed.error ?? printed.text[0].slice(-120))})`);
  later(!blank.error && blank.pages === 1 && blank.text[0].includes(title) && !blank.text[0].includes(first) && !blank.text[0].includes(last), `the same check fails on a one-page PDF with the note's lines hidden, which the reader does read (its title) (${JSON.stringify(blank.error ?? { pages: blank.pages, text: blank.text })})`);
  later(page.printing && printed.pages === 1, `a note filling most of a page exports to one page (${printed.pages} pages; ${JSON.stringify(page)})`);
  later(await run(() => !document.body.classList.contains('is-printing') && !document.querySelector('.print-target')), 'the print state is cleared after the export');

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
  // edits B, not A. On 3f02350f the "asks again" check fails (a refusal is only a notice there),
  // while the typing check passes trivially: B keeps the focus the click gave it.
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

  // Review r3: the note the prompt would give focus back to is gone by the time the refusal comes
  // back, and the page has nothing focused. Create from A; while it runs, A's tab is closed with its
  // close button (its pane and editor go: B's pane takes focus), then a click on the vault name and
  // Escape leave focus on the page. Escape on the prompt asked again must give the keyboard to the
  // active note, B, not leave it on the page (where the next keys would go nowhere).
  await click(paneA);
  const leftTabs = await run(() => ws.groups().find((g) => g.active.path === 'SP/Note A.md')?.tabs.length ?? 0);
  check(leftTabs === 1, `note A's pane has only A's tab, so closing it removes A's editor (${leftTabs})`);
  await openCreate();
  await type(here.path);
  await press('Enter');
  for (let i = 0; i < 60 && !(await evaluate('!!window.__releaseCreate')); i++) await sleep(50);
  const closeA = await run(() => {
    const header = [...document.querySelectorAll('.workspace-tab-header')].find((el) => el.textContent.includes('Note A'));
    const button = header?.querySelector('.workspace-tab-header-inner-close-button');
    if (!button) return null;
    const r = button.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  check(!!closeA, 'note A\'s tab has a close button');
  if (closeA) await click(closeA);
  await sleep(200);
  await click('.vault-switcher');
  await press('Escape');
  await sleep(100);
  const waiting = await run(() => ({
    body: document.activeElement === document.body,
    aGone: ![...document.querySelectorAll('.cm-content')].some((el) => el.textContent.includes('alpha line')),
    pending: !!window.__releaseCreate,
    active: ws.active.path,
  }));
  check(waiting.body && waiting.aGone && waiting.pending && waiting.active === 'SP/Note B.md', `while Create is pending, A's editor is gone, B's pane is active and nothing has focus (${JSON.stringify(waiting)})`);
  await run(() => window.__releaseCreate());
  p = await until((x) => x.open && (x.note ?? '').includes('Could not create vault'), 'asked again after A was closed');
  check(p.open, `the refusal asks again after A's pane closed (${JSON.stringify(p)})`);
  await press('Escape');
  await until((x) => !x.open, 'closed');
  const focusB = await run(() => ({ inB: !!document.activeElement?.closest('.cm-editor')?.textContent.includes('beta line'), body: document.activeElement === document.body }));
  await type('rm');
  await sleep(200);
  const typedB = await docs();
  check(focusB.inB && !focusB.body && typedB.b.includes('rm'), `Escape gives the keyboard to the active note, B, when A's editor is gone, and typing edits B (${JSON.stringify({ ...focusB, b: typedB.b })})`);
  await run(async () => { const { api } = await import('/src/api.ts'); api.createVault = window.__createVault; window.__releaseCreate = null; });

  // Review r3: the prompt's own rules for where Escape sends focus. A target hidden with
  // `visibility: hidden` keeps its boxes but cannot take focus, so the fallback stands in; a hidden
  // fallback is not used either; a prompt opened from the page itself (nothing focused) is not
  // given the fallback.
  const escapeTo = async (setup) => {
    await run(async (setup) => {
      const { openPrompt } = await import('/src/shell/prompt.ts');
      for (const id of ['sp-target', 'sp-fallback']) document.getElementById(id)?.remove();
      const make = (id, hidden) => { const el = document.createElement('input'); el.id = id; if (hidden) el.style.visibility = 'hidden'; document.body.append(el); return el; };
      const target = make('sp-target', setup.targetHidden), fallback = make('sp-fallback', setup.fallbackHidden);
      if (setup.fromBody) (document.activeElement)?.blur?.();
      openPrompt({ placeholder: 'sp focus', instructions: [], items: () => [], render() {}, choose() {}, emptyText: '', ...(setup.fromBody ? {} : { returnFocus: target }), fallbackFocus: () => fallback });
    }, setup);
    await press('Escape');
    await sleep(50);
    return run(() => {
      const id = document.activeElement?.id || (document.activeElement === document.body ? 'body' : document.activeElement?.className || '?');
      for (const x of ['sp-target', 'sp-fallback']) document.getElementById(x)?.remove();
      return id;
    });
  };
  const hiddenTarget = await escapeTo({ targetHidden: true });
  check(hiddenTarget === 'sp-fallback', `Escape skips a return target hidden with visibility: hidden and focuses the fallback (${hiddenTarget})`);
  const bothHidden = await escapeTo({ targetHidden: true, fallbackHidden: true });
  check(bothHidden !== 'sp-target' && bothHidden !== 'sp-fallback', `a hidden fallback is not focused either (${bothHidden})`);
  const fromBody = await escapeTo({ fromBody: true });
  check(fromBody === 'body', `a prompt opened with nothing focused does not hand focus to the fallback on Escape (${fromBody})`);
  await run(() => ws.view.focus());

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

  // The PDF checks, recorded above (review r3: after the vault checks, which do not depend on them).
  for (const [ok, message] of pdfResults) check(ok, message);
});
