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
import { pdfTextInChild, runNode, squash } from './pdf-text.mjs';
import { withBrowser, sleep } from './browser.mjs';

/**
 * A small PDF for the reader's own checks (reviews r3 and r4): one 200x200 page drawing `content`
 * with a Type1 font (every glyph 500 units wide) whose ToUnicode maps the printable ASCII codes
 * (or `cmap`), an ExtGState /G0 holding `gs` if given, plus the
 * variations the checks name. `contents`: 'array' lists the content stream in an array, 'indirect'
 * points at an array object.
 */
const ASCII_CMAP = '1 begincodespacerange\n<00> <FF>\nendcodespacerange\n1 beginbfrange\n<20> <7E> <0020>\nendbfrange';
function fixturePdf({ content = 'BT /F1 12 Tf 50 50 Td (Hello) Tj ET', cmap = ASCII_CMAP, contents, form, gs, indirectLength, lengthPastEnd, truncate, badFlate, objStm } = {}) {
  const parts = ['%PDF-1.4\n'];
  const obj = (id, body) => parts.push(`${id} 0 obj\n${body}\nendobj\n`);
  const stream = (id, data, extra = '') => obj(id, `<< /Length ${Buffer.byteLength(data, 'latin1')}${extra} >>\nstream\n${data}\nendstream`);
  const forms = (form ? ' /XObject << /Fm1 7 0 R >>' : '') + (gs ? ' /ExtGState << /G0 11 0 R >>' : '');
  const ref = contents === 'array' ? '[4 0 R]' : contents === 'indirect' ? '9 0 R' : '4 0 R';
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 /MediaBox [0 0 200 200] >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 5 0 R >>${forms} >> /Contents ${ref} >>`);
  if (indirectLength) {
    obj(4, `<< /Length ${indirectLength} 0 R >>\nstream\n${content}\nendstream`);
    obj(indirectLength, String(Buffer.byteLength(content, 'latin1')));
  } else if (lengthPastEnd) obj(4, `<< /Length 99999 >>\nstream\n${content}\nendstream`);
  else if (badFlate) obj(4, `<< /Length 12 /Filter /FlateDecode >>\nstream\nnot deflated\nendstream`);
  else stream(4, content);
  obj(5, `<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /FirstChar 32 /LastChar 126 /Widths [${'500 '.repeat(95).trim()}] /ToUnicode 6 0 R >>`);
  stream(6, `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n${cmap}\nendcmap\nend\nend`);
  if (form) stream(7, 'BT /F1 12 Tf 50 50 Td (Form) Tj ET', ' /Type /XObject /Subtype /Form /BBox [0 0 200 200] /Resources << /Font << /F1 5 0 R >> >>');
  if (objStm) stream(8, '10 0 << /Ghost true >>', ' /Type /ObjStm /N 1 /First 5');
  if (contents === 'indirect') obj(9, '[4 0 R]');
  if (gs) obj(11, `<< /Type /ExtGState ${gs} >>`);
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
  // not. Checked at the two points a test can sample: after the press, and right after the click
  // on Create returns (before any key); keys typed from then on go to the prompt.
  await click('.vault-switcher');
  check(!(await inNote()), 'after the press on the vault name the note no longer has the keyboard');
  await pick('Manage vaults...');
  await pick('Create new vault...');
  const early = await run(() => ({ input: document.activeElement === document.querySelector('.prompt input'), text: ws.editors.doc(ws.active.path)?.toString() ?? '' }));
  await type('xk');
  const late = await run(() => ({ value: document.querySelector('.prompt input')?.value ?? null, text: ws.editors.doc(ws.active.path)?.toString() ?? '' }));
  check(early.input && late.value === 'xk' && late.text === early.text, `right after the click on Create returns the prompt's input has the keyboard, keys typed then go to it, and the note is unchanged (${JSON.stringify({ input: early.input, value: late.value, same: late.text === early.text })})`);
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
  // Let the held Create go, and clear its resolver so a later wait sees only its own request.
  const release = () => run(() => { const resolve = window.__releaseCreate; window.__releaseCreate = null; resolve?.(); });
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
  await release();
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
  await release();
  p = await until((x) => x.open && (x.note ?? '').includes('Could not create vault'), 'asked again after A was closed');
  check(p.open, `the refusal asks again after A's pane closed (${JSON.stringify(p)})`);
  await press('Escape');
  await until((x) => !x.open, 'closed');
  const focusB = await run(() => ({ inB: !!document.activeElement?.closest('.cm-editor')?.textContent.includes('beta line'), body: document.activeElement === document.body }));
  await type('rm');
  await sleep(200);
  const typedB = await docs();
  check(focusB.inB && !focusB.body && typedB.b.includes('rm'), `Escape gives the keyboard to the active note, B, when A's editor is gone, and typing edits B (${JSON.stringify({ ...focusB, b: typedB.b })})`);

  // Review r4: the note the request started from is still on screen, but the user moved to
  // another. Create from A; while it runs, a click into B, then a click on the vault name and
  // Escape leave nothing focused with B's pane active. Escape on the prompt asked again gives the
  // keyboard to B (the active note), not back to A.
  await chord('p'); await sleep(150); await type('Split right'); await press('Enter'); await sleep(400);
  await openByKeys('Note A');
  shown = await panes();
  const againA = shown.find((x) => x.text.includes('alpha line')), againB = shown.find((x) => x.text.includes('beta line'));
  check(!!againA && !!againB, `notes A and B are side by side again (${JSON.stringify(shown)})`);
  await click(againA);
  await press('End');
  await openCreate();
  await type(here.path);
  await press('Enter');
  for (let i = 0; i < 60 && !(await evaluate('!!window.__releaseCreate')); i++) await sleep(50);
  await click(againB);
  await press('End');
  await click('.vault-switcher');
  await press('Escape');
  await sleep(100);
  const moved = await run(() => ({
    body: document.activeElement === document.body,
    aShown: [...document.querySelectorAll('.cm-content')].some((el) => el.textContent.includes('alpha line') && el.getClientRects().length > 0),
    pending: !!window.__releaseCreate,
    active: ws.active.path,
  }));
  check(moved.body && moved.aShown && moved.pending && moved.active === 'SP/Note B.md', `while Create is pending, A is still on screen, B's pane is active and nothing has focus (${JSON.stringify(moved)})`);
  await release();
  p = await until((x) => x.open && (x.note ?? '').includes('Could not create vault'), 'asked again after moving to B');
  check(p.open, `the refusal asks again after the move to B (${JSON.stringify(p)})`);
  await press('Escape');
  await until((x) => !x.open, 'closed');
  const before4 = await docs();
  await type('st');
  await sleep(200);
  const typed4 = await docs();
  check(typed4.b === before4.b.replace(/\n$/, 'st\n') && typed4.a === before4.a, `Escape gives the keyboard to B, the active note, while A is still visible, and typing edits B only (${JSON.stringify(typed4)})`);

  // Review r4: the user is typing in a note when the refusal comes. The keyboard stays in the note
  // (no prompt takes it mid-word); the reason is a notice, and clicking it asks again.
  const retryNotice = (part = 'notice') => run((part) => {
    const el = [...document.querySelectorAll('.notice')].find((n) => n.querySelector('.notice-action'));
    const target = part === 'dismiss' ? el?.querySelector('.notice-dismiss') : el;
    if (!target) return null;
    const r = target.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, part);
  const holdCreate = async (from) => {
    await click(from);
    await press('End');
    await openCreate();
    await type(here.path);
    await press('Enter');
    for (let i = 0; i < 60 && !(await evaluate('!!window.__releaseCreate')); i++) await sleep(50);
  };
  const focusIn = () => run(() => document.activeElement === document.body ? 'body' : document.activeElement?.closest('.cm-editor')?.textContent.includes('alpha line') ? 'A' : document.activeElement?.closest('.cm-editor')?.textContent.includes('beta line') ? 'B' : document.activeElement?.className ?? '?');
  await holdCreate(againB);
  await click(againA);
  await press('End');
  const beforeType = await docs();
  await type('ty');
  await release();
  await type('pe');
  await sleep(200);
  const typing = { ...(await prompt()), docs: await docs(), focus: await focusIn() };
  check(!typing.open && typing.focus === 'A' && typing.docs.a === beforeType.a.replace(/\n$/, 'type\n') && typing.docs.b === beforeType.b && typing.notice.includes('Could not create vault') && typing.notice.includes('Fix the path'), `a refusal while the user types in A keeps the keyboard in A (every key lands there) and says why in a notice (${JSON.stringify(typing)})`);
  let offer = await retryNotice();
  if (offer) await click(offer);
  p = await until((x) => x.open && (x.note ?? '').includes('Could not create vault'), 'asked again from the notice');
  check(p.open && p.value === here.path && p.note === `Could not create vault: already exists: ${here.path}.`, `clicking the notice asks again with the same path and why (${JSON.stringify(p)})`);
  await press('Escape');
  await until((x) => !x.open, 'closed');
  await type('d');
  await sleep(200);
  const typed5 = await docs();
  check(typed5.a === beforeType.a.replace(/\n$/, 'typed\n'), `Escape on that prompt gives the keyboard back to A, where the user was typing (${JSON.stringify(typed5)})`);

  // Review r5: the notice is up after typing in A, then the user moves to B and leaves nothing
  // focused (a click on the vault name, Escape). Clicking the notice works out the keyboard's way
  // back then: Escape gives it to B, the active note, not to A, which is still on screen.
  await holdCreate(againB);
  await click(againA);
  await press('End');
  await type('w');
  await release();
  await sleep(300);
  check(!(await prompt()).open && !!(await retryNotice()), 'typing in A when the refusal comes gives the notice again');
  await click(againB);
  await press('End');
  await click('.vault-switcher');
  await press('Escape');
  await sleep(100);
  const leftIdle = await run(() => ({ body: document.activeElement === document.body, active: ws.active.path, aShown: [...document.querySelectorAll('.cm-content')].some((el) => el.textContent.includes('alpha line') && el.getClientRects().length > 0) }));
  check(leftIdle.body && leftIdle.active === 'SP/Note B.md' && leftIdle.aShown, `after the notice: B active, A on screen, nothing focused (${JSON.stringify(leftIdle)})`);
  offer = await retryNotice();
  if (offer) await click(offer);
  p = await until((x) => x.open && (x.note ?? '').includes('Could not create vault'), 'asked again from the notice after the move');
  const before6 = await docs();
  await press('Escape');
  await until((x) => !x.open, 'closed');
  await type('k');
  await sleep(200);
  const typed6 = await docs();
  check(p.open && typed6.b === before6.b.replace(/\n$/, 'k\n') && typed6.a === before6.a, `the notice clicked after moving to B asks again, and Escape gives the keyboard to B, not A (${JSON.stringify({ open: p.open, ...typed6 })})`);

  // Review r5: typing counts per note. Typing in A, then a click into B with no typing there: the
  // refusal finds the user in B, not writing, so the prompt comes back at once.
  await holdCreate(againA);
  await click(againA);
  await press('End');
  const before7a = await docs();
  await type('cd');
  await click(againB);
  await press('End');
  await release();
  p = await until((x) => x.open && (x.note ?? '').includes('Could not create vault'), 'asked again in B');
  const before7 = await docs();
  await press('Escape');
  await until((x) => !x.open, 'closed');
  await type('m');
  await sleep(200);
  const typed7 = await docs();
  check(p.open && !(await retryNotice()) && before7.a === before7a.a.replace(/\n$/, 'cd\n') && typed7.b === before7.b.replace(/\n$/, 'm\n'), `typing in A, then a click into B: the refusal asks again at once, and Escape returns to B (${JSON.stringify({ open: p.open, ...typed7 })})`);

  // Review r5: an IME composition in A counts as writing even with no key for longer than the
  // typing window: the refusal does not take the keyboard mid-composition, and the composition
  // finishes in A. The notice then stays (no timeout) until dismissed with its close button.
  await holdCreate(againB);
  await click(againA);
  await press('End');
  const before8 = await docs();
  await send('Input.imeSetComposition', { text: 'に', selectionStart: 1, selectionEnd: 1 });
  await sleep(1700);
  await release();
  await sleep(300);
  const midComposition = { ...(await prompt()), focus: await focusIn() };
  await send('Input.insertText', { text: '日' });
  await sleep(200);
  const typed8 = await docs();
  check(!midComposition.open && midComposition.focus === 'A' && typed8.a === before8.a.replace(/\n$/, '日\n') && !!(await retryNotice()), `a refusal during an IME composition in A leaves the composition in A, which commits there (${JSON.stringify({ open: midComposition.open, focus: midComposition.focus, a: typed8.a })})`);
  await sleep(12500);
  check(!!(await retryNotice()), 'the notice offering the retry is still up after 12.5 s (it does not time out)');
  const dismiss = await retryNotice('dismiss');
  if (dismiss) await click(dismiss);
  await sleep(100);
  check(!!dismiss && !(await retryNotice()) && !(await prompt()).open, 'its close button dismisses it without asking again');

  // Review r6: a menu still open when the refusal comes owns Escape, so the retry waits in the
  // notice instead of mounting under it. A second deferred refusal replaces the first notice (one
  // pending retry). The notice's button works from the keyboard (Enter), and Escape from the
  // prompt it opens gives the keyboard back to the note the request started from.
  const retries = () => run(() => document.querySelectorAll('.notice .notice-action').length);
  await holdCreate(againB);
  await click('.vault-switcher');
  await sleep(150);
  await release();
  await sleep(300);
  const withMenu = { menu: await evaluate('!!document.querySelector(".menu")'), prompt: (await prompt()).open, retries: await retries() };
  check(withMenu.menu && !withMenu.prompt && withMenu.retries === 1, `a refusal with the vault menu still open leaves the menu up and waits in a retry notice (${JSON.stringify(withMenu)})`);
  await press('Escape');
  await sleep(150);
  await holdCreate(againB);
  await click('.vault-switcher');
  await sleep(150);
  await release();
  await sleep(300);
  const second = { menu: await evaluate('!!document.querySelector(".menu")'), retries: await retries() };
  check(second.menu && second.retries === 1, `a second deferred refusal replaces the first notice: one retry is pending (${JSON.stringify(second)})`);
  await press('Escape');
  await sleep(150);
  const menuGone = await evaluate('!document.querySelector(".menu")');
  // The keyboard reaches the button; a real Enter (with its character, as a keyboard sends it) activates it.
  const actionFocused = await run(() => { const b = document.querySelector('.notice .notice-action'); b?.focus(); return !!b && document.activeElement === b; });
  for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
  p = await until((x) => x.open && (x.note ?? '').includes('Could not create vault'), 'asked again from the keyboard');
  const before9 = await docs();
  await press('Escape');
  await until((x) => !x.open, 'closed');
  await type('v');
  await sleep(200);
  const typed9 = await docs();
  check(menuGone && actionFocused && p.open && p.value === here.path && (await retries()) === 0 && typed9.b === before9.b.replace(/\n$/, 'v\n') && typed9.a === before9.a, `Escape closes the menu, Enter on the notice's button asks again with the path, and Escape then gives the keyboard back to B (${JSON.stringify({ menuGone, actionFocused, open: p.open, ...typed9 })})`);

  // Review r6: writing counts per note, not per pane. A's pane also has B as a tab. Type in A,
  // switch that pane to B's tab and click into B, then the refusal comes within the typing
  // window: B has not been written in, so the prompt comes back at once.
  const tabIn = (name) => run((name) => {
    const pane = [...document.querySelectorAll('.workspace-tabs')].find((g) => g.querySelector('.cm-content')?.textContent.includes('alpha line'));
    const header = pane && [...pane.querySelectorAll('.workspace-tab-header')].find((el) => el.textContent.includes(name));
    if (!header) return null;
    const r = header.getBoundingClientRect();
    return { x: r.x + Math.min(30, r.width / 2), y: r.y + r.height / 2 };
  }, name);
  await click(againA);
  if (!(await tabIn('Note B'))) {
    await run(async () => { await ws.open('SP/Note B.md', { where: 'tab' }); });
    await sleep(300);
    const aTab = await run(() => {
      const header = [...document.querySelectorAll('.workspace-tabs.mod-active .workspace-tab-header, .workspace-tab-header')].find((el) => el.textContent.includes('Note A'));
      if (!header) return null;
      const r = header.getBoundingClientRect();
      return { x: r.x + Math.min(30, r.width / 2), y: r.y + r.height / 2 };
    });
    if (aTab) await click(aTab);
    await sleep(300);
  }
  const bTab = await tabIn('Note B');
  check(!!bTab && (await run(() => ws.active.path)) === 'SP/Note A.md', `A's pane shows A and also has B as a tab (${JSON.stringify(bTab)})`);
  await holdCreate(againA);
  await click(againA);
  await press('End');
  await type('xy');
  const bTabNow = await tabIn('Note B');
  if (bTabNow) await click(bTabNow);
  await sleep(200);
  await click(againA);
  await press('End');
  const sameEditor = await run(() => ({ active: ws.active.path, inB: !!document.activeElement?.closest('.cm-editor')?.textContent.includes('beta line') }));
  await release();
  p = await until((x) => x.open && (x.note ?? '').includes('Could not create vault'), 'asked again in B, same pane');
  const before10 = await docs();
  await press('Escape');
  await until((x) => !x.open, 'closed');
  await type('u');
  await sleep(200);
  const typed10 = await docs();
  check(sameEditor.active === 'SP/Note B.md' && sameEditor.inB && p.open && (await retries()) === 0 && typed10.b === before10.b.replace(/\n$/, 'u\n') && typed10.a === before10.a, `typing in A, then B's tab in the same pane: the refusal asks again at once, and Escape returns to B (${JSON.stringify({ ...sameEditor, open: p.open, ...typed10 })})`);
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
  await release();
  p = await until((x) => x.notice.includes('Could not create vault'), 'refusal as a notice');
  const seen = await run(() => {
    const el = [...document.querySelectorAll('.notice')].find((n) => n.textContent.includes('Could not create vault'));
    if (!el) return null;
    const r = el.getBoundingClientRect(), style = getComputedStyle(el);
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return { w: Math.round(r.width), h: Math.round(r.height), inView: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth, visible: style.visibility === 'visible' && Number(style.opacity) > 0, onTop: !!top && el.contains(top) };
  });
  check(p.notice.includes(`Could not create vault: already exists: ${here.path}.`) && !p.open && p.vault === here.name && seen?.w > 0 && seen.h > 0 && seen.inView && seen.visible && seen.onTop, `with Settings up, the refusal is a visible notice (above Settings) instead of a prompt that cannot open (${JSON.stringify({ ...p, seen })})`);
  // Review r5: a click on the notice while Settings still blocks the prompt keeps the notice (and
  // its retry); once Settings is closed, the click asks again.
  let blocked = await retryNotice();
  if (blocked) await click(blocked);
  await sleep(200);
  const stillUp = { prompt: (await prompt()).open, notice: !!(await retryNotice()), settings: await evaluate('!!document.querySelector(".modal.mod-settings")') };
  check(!!blocked && !stillUp.prompt && stillUp.notice && stillUp.settings, `a click on the notice while Settings is up keeps the notice and its retry (${JSON.stringify(stillUp)})`);
  await run(async () => { const { api } = await import('/src/api.ts'); api.createVault = window.__createVault; window.__releaseCreate = null; });
  await press('Escape');
  for (let i = 0; i < 60 && (await evaluate('!!document.querySelector(".modal-container")')); i++) await sleep(50);
  blocked = await retryNotice();
  if (blocked) await click(blocked);
  p = await until((x) => x.open && (x.note ?? '').includes('Could not create vault'), 'asked again from the notice after Settings');
  check(p.open && p.value === here.path && !(await retryNotice()), `with Settings closed, the same notice asks again with the path, and goes (${JSON.stringify(p)})`);
  await press('Escape');
  await until((x) => !x.open, 'closed');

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

  // ----- 3. Export to PDF has no blank last page -----
  // Last, after the vault checks, and every step bounded: a print that never starts, a CDP call
  // that never answers or a PDF that cannot be read fails these checks and nothing else (S1208 SP
  // reviews r3 and r4). The reader runs in a child process killed at a deadline (pdf-text.mjs).
  const pdfResults = [];
  const later = (ok, message) => pdfResults.push([!!ok, message]);
  const within = (ms, promise, what) => {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} did not finish within ${ms} ms`)), ms); });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
  };
  const read = async (bytes) => { try { return { pages: (await pdfTextInChild(bytes)).pages.map(squash) }; } catch (err) { return { error: err.message }; } };
  const reads = async (options) => { const r = await read(fixturePdf(options)); return r.error ? r : { text: r.pages.join('') }; };
  try {
    const started = Date.now();
    const hang = await runNode(['-e', 'for (;;) {}'], '', 1000);
    later(hang.timedOut && Date.now() - started < 3000, `the reader's child process is killed at its deadline (${JSON.stringify({ killed: hang.timedOut, ms: Date.now() - started })})`);
    // The reader on small PDFs built here: it reads what a page paints, skips what it does not,
    // and refuses at once what is outside its subset.
    for (const [options, want, what] of [
      [{}, 'Hello', 'the PDF reader reads a page\'s text (Hello)'],
      [{ content: 'BT /F1 12 Tf 50 50 Td (Hello) Tj 3 Tr (Ghost) Tj 0 Tr (!) Tj ET' }, 'Hello!', 'text drawn in rendering mode 3 (invisible) is not counted'],
      [{ form: true }, 'Hello', 'text in a form the page never draws is not counted'],
      [{ indirectLength: 123 }, 'Hello', 'a /Length given as a multi-digit indirect object (123 0 R) reads the whole stream'],
      [{ content: 'BT /F1 12 Tf 50 50 Td % (Ghost) Tj\n(Hello) Tj ET' }, 'Hello', 'a comment holding "(Ghost) Tj" is not counted'],
      [{ content: 'BT /F1 12 Tf 50 50 Td (\\110\\145llo) Tj ET' }, 'Hello', 'octal escapes in a literal string are decoded'],
      [{ contents: 'array' }, 'Hello', '/Contents as an array of streams is read'],
      [{ contents: 'indirect' }, 'Hello', '/Contents as a reference to an array object is read'],
      [{ content: 'q 0 0 0 0 re W n BT /F1 12 Tf 50 50 Td (Ghost) Tj ET Q BT /F1 12 Tf 50 50 Td (Hello) Tj ET' }, 'Hello', 'text inside an empty clip is not counted'],
      [{ content: 'q 0 0 100 100 re W n BT /F1 12 Tf 150 150 Td (Ghost) Tj ET Q BT /F1 12 Tf 50 50 Td (Hello) Tj ET' }, 'Hello', 'text outside the clip rectangle is not counted'],
      [{ content: 'BT /F1 12 Tf 300 300 Td (Ghost) Tj ET BT /F1 12 Tf 50 50 Td (Hello) Tj ET' }, 'Hello', 'text off the page (outside its MediaBox) is not counted'],
      [{ content: 'q 0 0 62 200 re W n BT /F1 10 Tf 50 50 Td (Hello) Tj ET Q' }, 'Hel', 'glyphs are placed one by one: a string running out of its clip counts only the glyphs inside (origins 50, 55, 60 of 50 to 70)'],
      [{ gs: '/ca 1 /BM /Normal', content: '/G0 gs BT /F1 12 Tf 50 50 Td (Hello) Tj ET' }, 'Hello', 'an opaque ExtGState (/ca 1, /BM /Normal) is accepted'],
    ]) {
      const r = await reads(options);
      later(r.text === want, `${what} (${JSON.stringify(r)})`);
    }
    for (const [options, what] of [
      [{ lengthPastEnd: true }, '/Length past the end of the file'],
      [{ truncate: true }, 'a file cut inside an object'],
      [{ badFlate: true }, 'a Flate stream that does not inflate'],
      [{ content: 'BT /F1 12 Tf 50 50 Td <01> Tj ET' }, 'a code its font cannot map'],
      [{ objStm: true }, 'an object stream'],
      [{ cmap: ASCII_CMAP.replace('<20> <7E>', '<20000000000000> <20000000000000>') }, 'a ToUnicode range with huge equal ends'],
      [{ cmap: '1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n1 beginbfrange\n<0000> <FFFF> <FFFF>\nendbfrange' }, 'a ToUnicode range that runs past U+FFFF'],
      [{ cmap: '1 begincodespacerange\n<00000000000000> <FFFFFFFFFFFFFF>\nendcodespacerange\n1 beginbfrange\n<20000000000000> <20000000000000> <0041>\nendbfrange' }, '7-byte codes'],
      [{ form: true, content: 'BT /F1 12 Tf 50 50 Td (Hello) Tj ET /Fm1 Do' }, 'a form drawn with Do (outside its subset)'],
      [{ content: 'q 10 10 m 50 50 l h W n BT /F1 12 Tf 50 50 Td (Hello) Tj ET Q' }, 'a clip that is not a rectangle'],
      [{ content: 'BT /F1 12 Tf 50 50 Td (Hello) Tj ET /Sh1 sh' }, 'an operator outside its subset (sh)'],
      [{ gs: '/ca 0', content: '/G0 gs BT /F1 12 Tf 50 50 Td (Hello) Tj ET' }, 'text painted fully transparent (/ca 0)'],
      [{ gs: '/SMask /None', content: '/G0 gs BT /F1 12 Tf 50 50 Td (Hello) Tj ET' }, 'an ExtGState setting anything else (/SMask)'],
      [{ gs: '/ca +0', content: '/G0 gs BT /F1 12 Tf 50 50 Td (Hello) Tj ET' }, 'text under a signed zero fill alpha (/ca +0)'],
      [{ gs: '/ca 1 /SMask << /S /Luminosity >>', content: '/G0 gs BT /F1 12 Tf 50 50 Td (Hello) Tj ET' }, 'an ExtGState with a nested dictionary (/SMask << … >>)'],
      [{ content: 'BT /F1 12 Tf 50 50 Td [(Hel) -20 (lo)] TJ ET' }, 'TJ (glyph adjustments it does not model)'],
      [{ content: 'BT /F1 12 Tf 50 50 Td ET (Hello) Tj' }, 'Tj outside BT … ET'],
      [{ content: 'BT /F1 12 Tf 1 Tr 50 50 Td (Hello) Tj ET' }, 'rendering mode 1 (stroke)'],
    ]) {
      const started = Date.now();
      const r = await reads(options);
      later(r.error && !/did not finish/.test(r.error) && Date.now() - started < 3000, `the PDF reader refuses ${what} at once (${JSON.stringify(r)})`);
    }
  } catch (err) {
    later(false, `the PDF reader's own checks ran (${err.message})`);
  }

  // Twelve short paragraphs: about 620px, well inside a Letter page (about 980px inside the
  // margins), so 50vh more spills onto a second page. The check below says how tall the note is.
  const body = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1} of a note that fills most of one page.`).join('\n\n');
  let page = {}, printed = { pages: 0, error: 'not printed' }, blank = { pages: 0, error: 'not printed' }, cleared = false;
  // Chromium's PDF: its pages and the text each paints.
  const printPdf = async (name) => {
    let bytes;
    try { bytes = Buffer.from((await within(20000, send('Page.printToPDF', { printBackground: true }), 'Page.printToPDF')).data, 'base64'); } catch (err) { return { pages: 0, error: `printToPDF failed: ${err.message}` }; }
    const dump = process.env.SP_PDF_DUMP;
    if (dump) try { mkdirSync(dump, { recursive: true }); writeFileSync(`${dump}/${name}.pdf`, bytes); } catch (err) { console.log(`(could not keep ${name}.pdf: ${err.message})`); }
    const r = await read(bytes);
    return r.error ? { pages: 0, error: r.error } : { pages: r.pages.length, text: r.pages };
  };
  try {
    await within(10000, open('SP/Fills a page.md', `# Fills a page\n\n${body}\n`, 400), 'opening the note');
    // Export's print is held open (the stub waits for window.__release), so Chromium prints it.
    const reachedPrint = await within(10000, run(async () => {
      const { api } = await import('/src/api.ts');
      window.__printPdf = api.printPdf;
      const reached = new Promise((resolve) => { api.printPdf = () => new Promise((release) => { window.__release = release; resolve(true); }); });
      const { commands } = await import('/src/commands.ts');
      commands.run('workspace:export-pdf');
      return Promise.race([reached.then(() => 'printing'), new Promise((resolve) => setTimeout(() => resolve('Export never reached the print within 5000 ms'), 5000))]);
    }), 'starting the export');
    if (reachedPrint !== 'printing') throw new Error(reachedPrint);
    await within(5000, send('Emulation.setEmulatedMedia', { media: 'print' }), 'print media');
    await sleep(200);
    page = await within(5000, run(() => {
      const content = document.querySelector('.print-target .cm-content');
      const last = [...document.querySelectorAll('.print-target .cm-line')].at(-1);
      return { printing: document.body.classList.contains('is-printing'), pad: content && getComputedStyle(content).paddingBottom, text: last?.getBoundingClientRect().bottom ?? 0, doc: document.documentElement.scrollHeight };
    }), 'reading the print layout');
    printed = await printPdf('note');
    // The same check must fail on an empty page: the note's lines hidden, the page printed again.
    await within(5000, run(() => document.head.append(Object.assign(document.createElement('style'), { id: 'sp-blank', textContent: '.print-target .cm-content { visibility: hidden !important; }' }))), 'hiding the note');
    blank = await printPdf('blank');
  } catch (err) {
    later(false, `Export to PDF ran to the print (${err.message})`);
  } finally {
    // Whatever happened above: the export is let go, the real print stub is back, the page is normal.
    await within(5000, run(async () => {
      document.getElementById('sp-blank')?.remove();
      window.__release?.();
      window.__release = null;
      if (window.__printPdf) { const { api } = await import('/src/api.ts'); api.printPdf = window.__printPdf; window.__printPdf = null; }
    }), 'releasing the print').catch(() => {});
    await within(5000, send('Emulation.setEmulatedMedia', { media: '' }), 'resetting the media').catch(() => {});
    await sleep(200);
  }
  try { cleared = await within(5000, run(() => !document.body.classList.contains('is-printing') && !document.querySelector('.print-target')), 'reading the print state'); } catch {}
  const title = squash('Fills a page'), first = squash('Paragraph 1 of a note'), last = squash('Paragraph 12 of a note that fills most of one page.');
  later(page.text < 900, `the note itself fits on one page (${page.text}px)`);
  later(!printed.error && printed.text[0].includes(title) && printed.text[0].includes(first) && printed.text[0].includes(last), `the PDF's page holds the note, its last paragraph included (${JSON.stringify(printed.error ?? printed.text[0].slice(-120))})`);
  later(!blank.error && blank.pages === 1 && blank.text[0].includes(title) && !blank.text[0].includes(first) && !blank.text[0].includes(last), `the same check fails on a one-page PDF with the note's lines hidden, which the reader does read (its title) (${JSON.stringify(blank.error ?? { pages: blank.pages, text: blank.text })})`);
  later(page.printing && printed.pages === 1, `a note filling most of a page exports to one page (${printed.pages} pages; ${JSON.stringify(page)})`);
  later(cleared, 'the print state is cleared after the export');
  for (const [ok, message] of pdfResults) check(ok, message);
});
