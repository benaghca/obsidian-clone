// S1208 SQ: a narrow pane wraps its text to the pane, with real drags and clicks in headless
// Chromium against the mock vault.
// SN's real-app day (finding 6): with the divider dragged so the left pane was about 270px, Git
// internals v2 wrapped its lines at about 358px. The end of each line was cut off, and a sideways
// scrollbar sat under the pane. The note's Properties block holds a number field, and an input
// keeps its own width (about 214px) as its smallest. The block's row (a 144px name column plus
// that field) set the note's smallest width, and CodeMirror's content will not shrink below its
// widest block. Now the text takes the pane's measure in Live Preview and Reading view, the
// Properties rows fit, and normal widths are unchanged.
import { withBrowser, sleep } from './browser.mjs';

const NOTE = 'Notes/Git internals v2.md';
const TEXT = `---
tags:
  - learning
  - home
status: todo
rating: 3
---
# Git internals

Notes on git internals. Related: [[Negotiation]], [[Sourdough|a cousin idea]] and [[Search rewrite#Plan]].

> [!note] Key idea
> Git internals is easier to remember with an example. See [[SQLite WAL]].

## Why it matters
Working on git internals pays off over months, not days.[^12] #reading

| Object | Stored as | Points at | Notes on the format, written out at some length |
| --- | --- | --- | --- |
| blob | zlib | nothing | the file's bytes, with a header naming the type and size |

## Questions
- [ ] What is the simplest example?
- [ ] Who else knows this well? Maybe [[Ada Park]].

[^12]: From a conversation with Chen Wei.
`;

await withBrowser(async ({ run, send, open, move, click, press, chord, check }) => {
  await open(NOTE, TEXT, 400);
  // Split right from the command palette, then drag the divider as on SN's day.
  await run(() => grove.run('workspace:split-vertical'));
  await sleep(400);
  const leftPane = () => run(() => [...document.querySelectorAll('.workspace-tabs')].filter((e) => e.offsetParent).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0].getBoundingClientRect().width);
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
    await sleep(300);
    return leftPane();
  };
  // The left pane's note: its scroller, its column and what is drawn in it.
  const measure = () => run(() => {
    const g = [...document.querySelectorAll('.workspace-tabs')].filter((e) => e.offsetParent).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0];
    const vc = g.querySelector('.view-content');
    const sizer = vc.querySelector('.markdown-sizer').getBoundingClientRect();
    const content = vc.querySelector('.cm-content').getBoundingClientRect();
    const line = [...vc.querySelectorAll('.cm-line')].find((l) => l.textContent.startsWith('Notes on git internals'));
    const words = line && [...line.getClientRects()].length ? line.getBoundingClientRect() : null;
    const range = document.createRange();
    if (line) range.selectNodeContents(line);
    const textRight = line ? Math.max(...[...range.getClientRects()].map((r) => r.right)) : 0;
    const props = vc.querySelector('.cm-content > .properties');
    const field = props?.querySelector('.property-value input');
    const table = vc.querySelector('.cm-table-widget');
    return {
      mode: vc.querySelector('.cm-editor').classList.contains('is-reading-mode') ? 'reading' : 'live',
      client: vc.clientWidth, scroll: vc.scrollWidth,
      sizer: Math.round(sizer.width), content: Math.round(content.width),
      textRight: Math.round(textRight - sizer.left), lines: words ? Math.round(words.height / parseFloat(getComputedStyle(line).lineHeight)) : 0,
      propsRight: props ? Math.round(props.getBoundingClientRect().right - sizer.left) : null,
      fieldRight: field ? Math.round(field.getBoundingClientRect().right - sizer.left) : null,
      // The table's strip reaches into the pane's side margin, never past it.
      tableOver: table ? Math.round(table.getBoundingClientRect().right - (vc.getBoundingClientRect().left + vc.clientWidth)) : null,
      // The table is wider than its strip, and scrolling the strip to its end brings the last
      // column's cells fully into the strip's view.
      tableReach: table ? (() => {
        const before = table.scrollLeft, wide = table.scrollWidth > table.clientWidth + 1;
        table.scrollLeft = table.scrollWidth;
        const strip = table.getBoundingClientRect();
        const cells = [...table.querySelectorAll('tr')].map((tr) => tr.lastElementChild).filter(Boolean).map((c) => c.getBoundingClientRect());
        const reached = cells.length > 0 && cells.every((c) => c.left >= strip.left - 1 && c.right <= strip.right + 1);
        table.scrollLeft = before;
        return { wide, reached, scrollW: table.scrollWidth, clientW: table.clientWidth };
      })() : null,
      pills: props ? [...props.querySelectorAll('.property-pill')].map((p) => Math.round(p.getBoundingClientRect().height)) : [],
      // Whether the tags value sits beside its name (one row) or under it.
      beside: props ? (() => { const row = [...props.querySelectorAll('.property')].find((r) => r.querySelector('.property-pill')); return Math.abs(row.querySelector('.property-value').getBoundingClientRect().top - row.querySelector('.property-key').getBoundingClientRect().top) < 8; })() : null,
      path: g.querySelector('.view-header-title')?.textContent,
    };
  });
  // Reading view through the pane's own button (a real click), and back.
  const toggleMode = async () => {
    const button = await run(() => {
      const g = [...document.querySelectorAll('.workspace-tabs')].filter((e) => e.offsetParent).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)[0];
      const b = [...g.querySelectorAll('.view-actions > *')].find((e) => /^Current view:/.test(e.getAttribute('aria-label') ?? ''));
      const r = b?.getBoundingClientRect();
      return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    });
    check(!!button, 'the pane has its Reading view switch');
    await click(button);
    await sleep(400);
  };

  for (const width of [270, 220]) {
    const pane = await drag(width);
    check(Math.abs(pane - width) <= 4, `the left pane is dragged to about ${width}px (${pane.toFixed(0)}px)`);
    const modes = [];
    for (let i = 0; i < 2; i++) {
      const m = await measure();
      modes.push(m.mode);
      check(m.path === 'Git internals v2', `${width}px, ${m.mode}: the left pane shows the note (${m.path})`);
      check(m.scroll <= m.client, `${width}px, ${m.mode}: no sideways scrolling (content ${m.scroll}px in a ${m.client}px pane)`);
      check(m.content <= m.sizer, `${width}px, ${m.mode}: the text wraps to the pane's column (${m.content}px in ${m.sizer}px)`);
      check(m.textRight <= m.sizer + 1 && m.lines >= 3, `${width}px, ${m.mode}: a long line ends inside the column (${m.textRight}px of ${m.sizer}px, ${m.lines} lines)`);
      check(m.propsRight <= m.sizer + 1 && m.fieldRight <= m.sizer + 1, `${width}px, ${m.mode}: the Properties rows and their number field fit (${m.propsRight}px, field ${m.fieldRight}px)`);
      check(m.pills.length === 2 && m.pills.every((h) => h <= 30) && m.beside === false, `${width}px, ${m.mode}: the tags go under their name, each pill whole on one line (pill heights ${m.pills})`);
      check(m.tableOver !== null && m.tableOver <= 0, `${width}px, ${m.mode}: a wide table scrolls inside its own strip, within the pane (${m.tableOver}px past it)`);
      check(m.tableReach?.wide && m.tableReach.reached, `${width}px, ${m.mode}: the table overflows its strip and its last column scrolls fully into view (${JSON.stringify(m.tableReach)})`);
      await toggleMode();
    }
    check(new Set(modes).size === 2, `${width}px: both modes were measured (${modes.join(', ')})`);
  }

  // Normal widths are unchanged: the column is the readable line width, or the pane's room.
  for (const width of [420, 760]) {
    const pane = await drag(width);
    const m = await measure();
    check(pane > width - 60 && m.scroll <= m.client && m.content === m.sizer && m.sizer === Math.min(700, m.client - 64) && m.beside === true, `${width}px: the column is ${m.sizer}px, the readable width or the pane's room, and each value is beside its name, as before (pane ${pane.toFixed(0)}px)`);
  }

  // ---- 2. Enter in a new note's title moves the caret to the body before the next key.
  // SO's real-app day: a blur while the title was focused (in the app, the window losing
  // keyboard focus) started a rename. Enter during it was dropped, so the caret stayed in the title.
  // The rename then set the title's text again, moving the caret to its start, and the body's
  // first line went into the file name ("Bring the plan.> [!note] Call.md"). Here the rename is
  // held for 400ms and the title is blurred as the window would blur it, then Enter and typing follow at once.
  await run(() => { ws.activate(ws.layout.groups()[0].active); });
  await chord('n');
  let titled = false;
  for (let i = 0; i < 30 && !titled; i++) { await sleep(100); titled = await run(() => document.activeElement?.classList.contains('inline-title')); }
  check(titled, 'Ctrl+N: a new note with its title selected for a name');
  const created = await run(() => ws.active.path);
  for (const ch of 'Plan title') { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); }
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const rename = api.renamePath;
    api.renamePath = (from, to) => new Promise((done) => setTimeout(done, 400)).then(() => rename(from, to));
    window.__sqUnpatch = () => (api.renamePath = rename);
    // What WebKitGTK sends the focused title when the window loses keyboard focus: a blur only.
    document.activeElement.dispatchEvent(new FocusEvent('blur'));
  });
  await press('Enter');
  for (const ch of 'Body text') { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); }
  await sleep(1200);
  const after = await run(() => ({ path: ws.active.path, body: ws.view.state.doc.toString(), title: document.querySelector('.mod-active .inline-title')?.textContent, focus: document.activeElement?.className }));
  await run(() => window.__sqUnpatch());
  check(/cm-content/.test(after.focus) && after.body === 'Body text', `Enter during a rename moves to the body at once: the typed line is the note's text (${JSON.stringify(after)})`);
  check(after.path === created.replace(/[^/]*$/, 'Plan title.md') && after.title === 'Plan title', `and the note is named as typed, nothing more (${after.path}, from ${created})`);

  // ---- Review r1: renames from the title are bound to their note, tab and pane.
  const typeKeys = async (text) => { for (const ch of text) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); } };
  const files = () => run(() => ws.vault.fileRefs().map((f) => f.path));
  // Renames held `ms` (only those from `holdFrom`, when given); one whose target ends with
  // `reject` fails as a disk would.
  const slowRenames = (ms = 400, reject = '', holdFrom = '') => run(async ({ ms, reject, holdFrom }) => {
    const { api } = await import('/src/api.ts');
    const rename = api.renamePath;
    window.__renames = [];
    api.renamePath = (from, to) => { window.__renames.push([from, to]); return new Promise((done) => setTimeout(done, holdFrom && from !== holdFrom ? 0 : ms)).then(() => { if (reject && to.endsWith(reject)) throw new Error('Disk full'); return rename(from, to); }); };
    window.__sqUnpatch = () => (api.renamePath = rename);
  }, { ms, reject, holdFrom });
  const titleEnd = () => run(() => { const t = document.querySelector('.mod-active .inline-title'); t.focus(); const r = document.createRange(); r.selectNodeContents(t); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r); });
  const noticeText = () => run(() => [...document.querySelectorAll('.notice')].map((n) => n.textContent).join(' | '));
  const clearNotices = () => run(() => document.querySelectorAll('.notice').forEach((n) => n.remove()));
  const titleState = () => run(() => { const t = document.querySelector('.mod-active .inline-title'); return { path: ws.active.path, text: t.textContent, invalid: t.getAttribute('aria-invalid'), error: t.nextElementSibling?.classList.contains('rename-error') ? t.nextElementSibling.textContent : null, focus: document.activeElement?.className }; });
  const blurTitle = () => run(() => document.querySelector('.mod-active .inline-title').dispatchEvent(new FocusEvent('blur')));
  const newTitled = async (name) => {
    await chord('n');
    let ok = false;
    for (let i = 0; i < 30 && !ok; i++) { await sleep(100); ok = await run(() => document.activeElement?.classList.contains('inline-title')); }
    await typeKeys(name);
    return run(() => ws.active.path);
  };
  const dir = (path) => path.replace(/[^/]*$/, '');

  // A tab reused for another note while renames are queued: the queued one is dropped, and the
  // other note keeps its name (the queue took the tab's new path and renamed it).
  await run(async () => { const { api } = await import('/src/api.ts'); await api.createNote('SQ Other.md', 'Other note.\n'); await ws.vault.refreshFiles(); });
  const a = await newTitled('Alpha one');
  await slowRenames();
  await blurTitle();
  await typeKeys(' more');
  await blurTitle();
  await run(async () => { const tab = ws.active; await ws.open('SQ Other.md'); if (ws.active !== tab) throw new Error('the tab was not reused'); });
  await sleep(1500);
  const asked = await run(() => window.__renames);
  await run(() => window.__sqUnpatch());
  const reused = await files();
  // (A blur the navigation brings later renamed it back on 0af0e34c, so the requests are checked, not only the files.)
  check(!asked.some(([from]) => from === 'SQ Other.md') && reused.includes('SQ Other.md') && reused.includes(dir(a) + 'Alpha one.md'), `a tab reused for another note: that note is never renamed, the queued rename is dropped (renames asked: ${JSON.stringify(asked)})`);

  // A rename landing while the title is typed in again keeps the newer draft and its caret.
  const b = await newTitled('Beta');
  await slowRenames();
  await blurTitle();
  await typeKeys(' gamma');
  await sleep(900);
  const draft = await run(() => { const t = document.querySelector('.mod-active .inline-title'), sel = getSelection(), r = sel.rangeCount ? sel.getRangeAt(0) : null; let caret = -1; if (r && r.collapsed && t.contains(r.startContainer)) { const pre = document.createRange(); pre.selectNodeContents(t); pre.setEnd(r.startContainer, r.startOffset); caret = pre.toString().length; } return { path: ws.active.path, text: t.textContent, focused: document.activeElement === t, caret, invalid: t.getAttribute('aria-invalid') }; });
  await run(() => window.__sqUnpatch());
  check(draft.path === dir(b) + 'Beta.md' && draft.text === 'Beta gamma' && draft.focused && draft.caret === 'Beta gamma'.length && draft.invalid !== 'true', `the rename to "Beta" lands under a newer draft: the draft and its caret stay (${JSON.stringify(draft)})`);
  await press('Enter');
  await sleep(500);
  check(await run(() => ws.active.path) === dir(b) + 'Beta gamma.md', 'and Enter then names the note as the draft says');

  // ---- Review r2.
  // A name accepted with Enter is kept when the tab goes to another note while an earlier rename
  // of the same note still runs.
  const e1 = await newTitled('Echo');
  await slowRenames();
  await blurTitle();
  await typeKeys(' final');
  await press('Enter');
  await run(async () => { const tab = ws.active; await ws.open('SQ Other.md'); if (ws.active !== tab) throw new Error('the tab was not reused'); });
  await sleep(1500);
  const echoAsked = await run(() => window.__renames);
  await run(() => window.__sqUnpatch());
  const echo = await files();
  check(echo.includes(dir(e1) + 'Echo final.md') && !echo.includes(dir(e1) + 'Echo.md') && echo.includes('SQ Other.md') && !echoAsked.some(([from]) => from === 'SQ Other.md'), `Enter's name is kept after the tab moves on to another note (${JSON.stringify(echo.filter((f) => /Echo|SQ Other/.test(f)))}, asked ${JSON.stringify(echoAsked)})`);

  // A note deleted and made again at the same path, in the same tab, while a draft of the first
  // waits behind a slow rename: the new note is another note, and keeps its name.
  await run(async () => { const { api } = await import('/src/api.ts'); await api.createNote('SQ Same.md', 'First.\n'); await ws.vault.refreshFiles(); });
  await newTitled('Xray');
  await slowRenames(1200);
  await blurTitle();
  await run(async () => { const tab = ws.active; await ws.open('SQ Same.md'); if (ws.active !== tab) throw new Error('the tab was not reused'); });
  await run(() => { const t = document.querySelector('.mod-active .inline-title'); t.focus(); const r = document.createRange(); r.selectNodeContents(t); r.collapse(false); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await typeKeys(' two');
  await blurTitle();
  const remade = await run(async () => {
    const { deleteFile } = await import('/src/fileOps.ts');
    const { api } = await import('/src/api.ts');
    const tab = ws.active;
    await deleteFile(ws, 'SQ Same.md', { confirmed: true });
    await api.createNote('SQ Same.md', 'Second.\n');
    await ws.vault.refreshFiles();
    await ws.open('SQ Same.md');
    return { same: ws.active === tab, path: ws.active.path, asked: window.__renames.length };
  });
  await sleep(3000);
  const sameAsked = await run(() => window.__renames);
  await run(() => window.__sqUnpatch());
  const same = await files();
  check(remade.same && remade.path === 'SQ Same.md' && remade.asked === 1 && same.includes('SQ Same.md') && !same.includes('SQ Same two.md') && !sameAsked.some(([from]) => from === 'SQ Same.md'), `a note made again at a deleted note's path keeps its name (${JSON.stringify(remade)}, asked ${JSON.stringify(sameAsked)})`);

  // The latest name, accepted with Enter while an earlier rename runs, fails: with the caret in the
  // body, the title shows that name and why it failed.
  const d1 = await newTitled('Delta');
  await slowRenames(400, 'Delta late.md');
  await blurTitle();
  await typeKeys(' late');
  await press('Enter');
  await sleep(1500);
  const failed = await run(() => { const t = document.querySelector('.mod-active .inline-title'); return { path: ws.active.path, text: t.textContent, invalid: t.getAttribute('aria-invalid'), error: t.nextElementSibling?.classList.contains('rename-error') ? t.nextElementSibling.textContent : null, focus: document.activeElement?.className }; });
  await run(() => window.__sqUnpatch());
  check(failed.path === dir(d1) + 'Delta.md' && /cm-content/.test(failed.focus) && failed.text === 'Delta late' && failed.invalid === 'true' && /Disk full/.test(failed.error ?? ''), `a failed latest rename shows on the title with the body focused (${JSON.stringify(failed)})`);
  await run(() => document.querySelector('.mod-active .inline-title').focus());
  await press('Escape');

  // ---- Review r3.
  // A note removed and made again on disk, outside Grove (no deleteFile), while a name accepted
  // for it waits behind a slow rename: the watcher's remove ends it, the new file keeps its name,
  // and the accepted name's failure is told. A save of the note on disk instead (reported as a
  // modify, or as a create, as an atomic save can be) keeps the accepted name.
  const extCases = [
    ['removed and made again', 'replace', [['remove'], ['create']], false],
    ['saved in place (modify)', 'save', [['modify']], true],
    ['saved atomically (create)', 'save', [['create']], true],
  ];
  for (const [i, [label, how, events, kept]] of extCases.entries()) {
    const NOTE = `SQ Ext ${i}.md`;
    await run(async (NOTE) => { const { api } = await import('/src/api.ts'); await api.createNote(NOTE, 'First.\n'); await ws.vault.refreshFiles(); }, NOTE);
    await newTitled('Yank ' + i);
    await slowRenames(1500);
    await blurTitle();
    await run(async (NOTE) => { const tab = ws.active; await ws.open(NOTE); if (ws.active !== tab) throw new Error('the tab was not reused'); }, NOTE);
    await titleEnd();
    await typeKeys(' two');
    await press('Enter');
    await clearNotices();
    await run(async ({ NOTE, how, events }) => {
      const { api } = await import('/src/api.ts');
      if (how === 'replace') { await api.deletePath(NOTE, true); await api.createNote(NOTE, 'Someone else.\n'); }
      else await api.writeNote(NOTE, 'First, edited elsewhere.\n');
      // What the backend's vault-changed event hands the vault.
      for (const [kind] of events) ws.vault.onChanged(kind, [NOTE]);
    }, { NOTE, how, events });
    await sleep(4200);
    const asked = await run(() => window.__renames);
    await run(() => window.__sqUnpatch());
    const list = await files(), told = await noticeText(), named = NOTE.replace('.md', ' two.md');
    if (kept) check(list.includes(named) && !list.includes(NOTE) && !told, `a note ${label} on disk keeps the name accepted for it (${JSON.stringify(list.filter((f) => f.startsWith(`SQ Ext ${i}`)))}, notice "${told}")`);
    else check(list.includes(NOTE) && !list.includes(named) && !asked.some(([from]) => from === NOTE) && /Couldn't rename/.test(told), `a note ${label} on disk ends the accepted name for the note that was there, and says so (asked ${JSON.stringify(asked)}, notice "${told}")`);
  }

  // ---- Review r4.
  // The running rename's own note removed and made again on disk while its rename completes (the
  // backend has moved it; this window has not followed yet), with a second name accepted behind
  // it: the second never reaches the new file.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const rename = api.renamePath;
    window.__renames = [];
    // The backend moves at once; the rest of the rename (its saves, following, other windows) is held.
    api.renamePath = (from, to) => { window.__renames.push([from, to]); return rename(from, to).then(() => new Promise((done) => setTimeout(done, 1200))); };
    window.__sqUnpatch = () => (api.renamePath = rename);
  });
  const k0 = await newTitled('Kilo');
  await blurTitle();
  await typeKeys(' two');
  await press('Enter');
  await clearNotices();
  await sleep(200);
  const kilo = dir(k0) + 'Kilo.md';
  await run(async ({ k0, kilo }) => {
    const { api } = await import('/src/api.ts');
    // The watcher's report of the move itself (the backend has made it), then the replacement.
    ws.vault.onChanged('rename', [k0, kilo]);
    await api.deletePath(kilo, true);
    await api.createNote(kilo, 'Someone else.\n');
    ws.vault.onChanged('remove', [kilo]);
    ws.vault.onChanged('create', [kilo]);
  }, { k0, kilo });
  await sleep(2500);
  const kiloAsked = await run(() => window.__renames);
  await run(() => window.__sqUnpatch());
  const kiloList = await files(), kiloTold = await noticeText();
  check(kiloList.includes(kilo) && !kiloList.includes(dir(k0) + 'Kilo two.md') && !kiloAsked.some(([from]) => from === kilo) && /Couldn't rename/.test(kiloTold), `the running rename's own note replaced on disk: the name queued behind it is not given to the new file (asked ${JSON.stringify(kiloAsked)}, notice "${kiloTold}")`);

  // This window moves a folder (the workspace is told in the backend reply's turn, its watcher
  // report comes after) while a name accepted for a note in it waits: the name follows the folder.
  await run(async () => { const { api } = await import('/src/api.ts'); await api.createNote('SQF/Lima.md', 'Lima.\n'); await ws.vault.refreshFiles(); });
  const l0 = await newTitled('Lima wait');
  await slowRenames(1500, '', l0);
  await blurTitle();
  await run(async () => { const tab = ws.active; await ws.open('SQF/Lima.md'); if (ws.active !== tab) throw new Error('the tab was not reused'); });
  await clearNotices();
  await titleEnd();
  await typeKeys(' two');
  await press('Enter');
  await run(async () => {
    const { renameFile } = await import('/src/fileOps.ts');
    await renameFile(ws, 'SQF', 'SQArch');
    ws.vault.onChanged('rename', ['SQF', 'SQArch']);
  });
  await sleep(2500);
  await run(() => window.__sqUnpatch());
  const lima = await files(), limaTold = await noticeText(), limaTab = await run(() => ws.active.path);
  check(lima.includes('SQArch/Lima two.md') && !lima.some((f) => f.startsWith('SQF/')) && !limaTold && limaTab === 'SQArch/Lima two.md', `a folder moved in this window carries the accepted name with it, and the tab shows the renamed note (${JSON.stringify(lima.filter((f) => /Lima/.test(f)))}, tab ${limaTab}, notice "${limaTold}")`);

  // This pane's rename followed but not yet finished (its last step held), a second name accepted
  // behind it, then the note renamed from elsewhere: that later rename stays, the first is not
  // reported as failed, and the accepted second name is told as renamed elsewhere.
  await run(async () => {
    const { fileSettings } = await import('/src/fileOps.ts');
    const renamed = fileSettings.renamed;
    fileSettings.renamed = (...args) => new Promise((done) => setTimeout(done, 1200)).then(() => renamed(...args));
    window.__sqUnhold = () => (fileSettings.renamed = renamed);
  });
  const m0 = await newTitled('Mike');
  await blurTitle();
  await typeKeys(' two');
  await press('Enter');
  await clearNotices();
  await sleep(300);
  const mike = dir(m0) + 'Mike.md';
  await run(async (mike) => { const { renameFile } = await import('/src/fileOps.ts'); await renameFile(ws, mike, 'Mike later'); }, mike);
  await sleep(2500);
  await run(() => window.__sqUnhold());
  const mikeList = await files(), mikeTold = await noticeText();
  check(mikeList.includes(dir(m0) + 'Mike later.md') && !mikeList.includes(dir(m0) + 'Mike two.md') && /Couldn't rename "Mike" to "Mike two"\..*renamed elsewhere/.test(mikeTold) && !/held the note/.test(mikeTold), `a later rename from elsewhere during this pane's rename is not taken for its own, and the accepted name it replaced is told (${JSON.stringify(mikeList.filter((f) => /Mike/.test(f)))}, notice "${mikeTold}")`);

  // The running rename's note removed on disk while its rename waits (here on its link lookup),
  // and the rename then stops quietly (writes sealed): the accepted name is not saved, and that
  // is told.
  const n0 = await newTitled('November');
  await blurTitle();
  await sleep(400);
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const sources = api.linkSources;
    api.linkSources = (paths) => new Promise((done) => setTimeout(done, 800)).then(async () => {
      (await import('/src/saveSeal.ts')).sealWrites();
      return sources(paths);
    });
    window.__sqUnpatch = () => (api.linkSources = sources);
  });
  await titleEnd();
  await typeKeys(' two');
  await press('Enter');
  await clearNotices();
  await sleep(200);
  const nov = dir(n0) + 'November.md';
  await run(async (nov) => {
    const { api } = await import('/src/api.ts');
    await api.deletePath(nov, true);
    ws.vault.onChanged('remove', [nov]);
  }, nov);
  await sleep(1500);
  await run(async () => { window.__sqUnpatch(); (await import('/src/saveSeal.ts')).unsealWrites(); });
  const novTold = await noticeText();
  check(/Couldn't rename "November" to "November two"/.test(novTold), `a rename whose note was removed meanwhile and that then stops quietly is told (notice "${novTold}")`);

  // ---- Review r5.
  // Mike again with the watcher's report of the later rename arriving before the workspace's move:
  // the same result and the same notice.
  await run(async () => {
    const { fileSettings } = await import('/src/fileOps.ts');
    const renamed = fileSettings.renamed;
    fileSettings.renamed = (...args) => new Promise((done) => setTimeout(done, 1200)).then(() => renamed(...args));
    window.__sqUnhold = () => (fileSettings.renamed = renamed);
  });
  const p0 = await newTitled('Papa');
  await blurTitle();
  await typeKeys(' two');
  await press('Enter');
  await clearNotices();
  await sleep(300);
  const papa = dir(p0) + 'Papa.md';
  await run(async (papa) => {
    ws.vault.onChanged('rename', [papa, papa.replace('Papa.md', 'Papa later.md')]);
    const { renameFile } = await import('/src/fileOps.ts');
    await renameFile(ws, papa, 'Papa later');
  }, papa);
  await sleep(2500);
  await run(() => window.__sqUnhold());
  const papaList = await files(), papaTold = await noticeText();
  check(papaList.includes(dir(p0) + 'Papa later.md') && !papaList.includes(dir(p0) + 'Papa two.md') && /Couldn't rename "Papa" to "Papa two"\..*renamed elsewhere/.test(papaTold), `a later rename reported by the watcher first gives the same result and notice as when the workspace is told first (${JSON.stringify(papaList.filter((f) => /Papa/.test(f)))}, notice "${papaTold}")`);

  // A note with an upper-case extension (.MD is a note): its rename makes a .md file. Two names
  // accepted in a row both apply, and neither is reported as failed.
  await run(async () => { const { api } = await import('/src/api.ts'); await api.createNote('SQ Upper.MD', 'Upper.\n'); await ws.vault.refreshFiles(); await ws.open('SQ Upper.MD'); });
  await sleep(300);
  await slowRenames(800);
  await clearNotices();
  await titleEnd();
  await typeKeys(' two');
  await press('Enter');
  await titleEnd();
  await typeKeys(' three');
  await press('Enter');
  await sleep(2800);
  await run(() => window.__sqUnpatch());
  const upper = await files(), upperTold = await noticeText(), upperTitle = await titleState();
  check(upper.includes('SQ Upper two three.md') && !upper.some((f) => /^SQ Upper(\.MD| two\.md)$/.test(f)) && !upperTold && upperTitle.invalid !== 'true', `two names accepted for a .MD note both apply without a failure (${JSON.stringify(upper.filter((f) => /Upper/.test(f)))}, notice "${upperTold}", title ${JSON.stringify(upperTitle)})`);

  // A file made and removed at the running rename's destination before the move reaches the disk
  // (the move held before the backend). (r11) The pane can't tell this removal from one of the
  // moved note itself (Golf, below), so the name accepted behind it is skipped and told; the first
  // rename still applies.
  await slowRenames(1200);
  await clearNotices();
  const o0 = await newTitled('Oscar');
  await blurTitle();
  await typeKeys(' two');
  await press('Enter');
  await sleep(200);
  const oscar = dir(o0) + 'Oscar.md';
  await run((oscar) => { ws.vault.onChanged('create', [oscar]); ws.vault.onChanged('remove', [oscar]); }, oscar);
  await sleep(3500);
  await run(() => window.__sqUnpatch());
  const oscarList = await files(), oscarTold = await noticeText();
  check(oscarList.includes(dir(o0) + 'Oscar.md') && !oscarList.includes(dir(o0) + 'Oscar two.md') && /Couldn't rename "Oscar" to "Oscar two"\..*could not be verified/.test(oscarTold), `a file made and removed at the destination before the move lands: the first rename applies, the name behind it is skipped and told (${JSON.stringify(oscarList.filter((f) => /Oscar/.test(f)))}, notice "${oscarTold}")`);

  // A folder moved by another program (only the watcher's report, no workspace move) and a new
  // note made at the old path, while a name accepted for the note waits: the pane can't tell where
  // its note is, so nothing is renamed, and that is told.
  await run(async () => { const { api } = await import('/src/api.ts'); await api.createNote('SQG/Quebec.md', 'Quebec.\n'); await ws.vault.refreshFiles(); });
  const q0 = await newTitled('Quebec wait');
  await slowRenames(1500, '', q0);
  await blurTitle();
  await run(async () => { const tab = ws.active; await ws.open('SQG/Quebec.md'); if (ws.active !== tab) throw new Error('the tab was not reused'); });
  await titleEnd();
  await typeKeys(' two');
  await press('Enter');
  await clearNotices();
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.renamePath('SQG', 'SQGArch');
    ws.vault.onChanged('rename', ['SQG', 'SQGArch']);
    await api.createNote('SQG/Quebec.md', 'Someone else.\n');
    ws.vault.onChanged('create', ['SQG/Quebec.md']);
    await ws.vault.refreshFiles();
  });
  await sleep(3000);
  await run(() => window.__sqUnpatch());
  const quebec = await files(), quebecTold = await noticeText();
  check(quebec.includes('SQGArch/Quebec.md') && quebec.includes('SQG/Quebec.md') && !quebec.some((f) => /Quebec two/.test(f)) && /Couldn't rename "Quebec" to "Quebec two"\..*moved on disk/.test(quebecTold), `a folder moved outside Grove: neither the moved note nor a new note at the old path is renamed, and that is told (${JSON.stringify(quebec.filter((f) => /Quebec/.test(f)))}, notice "${quebecTold}")`);

  // ---- Review r6.
  // A folder moved and the note's new path removed in one watcher burst (the remove is reported
  // before the move), then a new note made there: the waiting name renames nothing.
  await run(async () => { const { api } = await import('/src/api.ts'); await api.createNote('SQH/Sierra.md', 'Sierra.\n'); await ws.vault.refreshFiles(); });
  const s0 = await newTitled('Sierra wait');
  await slowRenames(1500, '', s0);
  await clearNotices();
  await blurTitle();
  await run(async () => { const tab = ws.active; await ws.open('SQH/Sierra.md'); if (ws.active !== tab) throw new Error('the tab was not reused'); });
  await titleEnd();
  await typeKeys(' two');
  await press('Enter');
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.renamePath('SQH', 'SQH2');
    await api.deletePath('SQH2/Sierra.md', true);
    ws.vault.onChanged('remove', ['SQH2/Sierra.md']);
    ws.vault.onChanged('rename', ['SQH', 'SQH2']);
    await ws.vault.refreshFiles();
  });
  await sleep(300);
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('SQH2/Sierra.md', 'Someone else.\n');
    ws.vault.onChanged('create', ['SQH2/Sierra.md']);
    await ws.vault.refreshFiles();
  });
  await sleep(2700);
  await run(() => window.__sqUnpatch());
  const sierra = await files(), sierraTold = await noticeText();
  check(sierra.includes('SQH2/Sierra.md') && !sierra.some((f) => /Sierra two/.test(f)) && /Couldn't rename "Sierra"/.test(sierraTold), `a folder move with the note's new path removed in the same burst: a new note there is not renamed, and that is told (${JSON.stringify(sierra.filter((f) => /Sierra/.test(f)))}, notice "${sierraTold}")`);

  // A folder moved (the watcher reports it) whose workspace move reaches this window only after
  // the waiting name's turn: the name is not applied ahead of the tab, and the tab and editor
  // still show the note once the move arrives.
  await run(async () => { const { api } = await import('/src/api.ts'); await api.createNote('SQV/Victor.md', 'Victor body.\n'); await ws.vault.refreshFiles(); });
  const v0 = await newTitled('Victor wait');
  await slowRenames(1500, '', v0);
  await clearNotices();
  await blurTitle();
  await run(async () => { const tab = ws.active; await ws.open('SQV/Victor.md'); if (ws.active !== tab) throw new Error('the tab was not reused'); });
  await titleEnd();
  await typeKeys(' two');
  await press('Enter');
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.renamePath('SQV', 'SQV2');
    ws.vault.onChanged('rename', ['SQV', 'SQV2']);
    await ws.vault.refreshFiles();
  });
  await sleep(2500);
  await run(async () => { const { movedPath } = await import('/src/paths.ts'); await ws.followMove((p) => movedPath(p, 'SQV', 'SQV2')); });
  await sleep(500);
  await run(() => window.__sqUnpatch());
  const victor = await files(), victorTold = await noticeText();
  const victorView = await run(() => ({ path: ws.active.path, body: document.querySelector('.mod-active .cm-content')?.textContent }));
  check(victor.includes('SQV2/Victor.md') && !victor.some((f) => /Victor two/.test(f)) && victorView.path === 'SQV2/Victor.md' && /Victor body/.test(victorView.body ?? '') && /moved on disk/.test(victorTold), `a folder move told to this window late: the name is not applied ahead of the tab, and the tab and editor show the note (${JSON.stringify(victor.filter((f) => /Victor/.test(f)))}, view ${JSON.stringify(victorView)}, notice "${victorTold}")`);

  // This pane's rename followed by the workspace but not yet finished, and a different note made at
  // its old path and given a name: that name is judged at its own path. A remove of the first
  // note's new path, and a late report of the first move, leave it alone.
  await run(async () => {
    const { fileSettings } = await import('/src/fileOps.ts');
    const renamed = fileSettings.renamed;
    fileSettings.renamed = (...args) => new Promise((done) => setTimeout(done, 1200)).then(() => renamed(...args));
    window.__sqUnhold = () => (fileSettings.renamed = renamed);
  });
  await clearNotices();
  const w0 = await newTitled('Whiskey');
  await blurTitle();
  await sleep(300);
  const whiskey = dir(w0) + 'Whiskey.md';
  await run(async (w0) => { const { api } = await import('/src/api.ts'); await api.createNote(w0, 'Reused.\n'); await ws.vault.refreshFiles(); const tab = ws.active; await ws.open(w0); if (ws.active !== tab) throw new Error('the tab was not reused'); }, w0);
  await titleEnd();
  await typeKeys(' two');
  await press('Enter');
  await run(async ({ w0, whiskey }) => {
    const { api } = await import('/src/api.ts');
    await api.deletePath(whiskey, true);
    ws.vault.onChanged('remove', [whiskey]);
    ws.vault.onChanged('rename', [w0, whiskey]);
  }, { w0, whiskey });
  await sleep(2500);
  await run(() => window.__sqUnhold());
  const wList = await files(), reusedTold = await noticeText(), reusedTwo = w0.replace(/\.md$/, ' two.md');
  check(wList.includes(reusedTwo) && !wList.includes(w0) && !reusedTold, `a note made at the old path of a rename still finishing is judged at its own path (${JSON.stringify(wList.filter((f) => f.startsWith(w0.slice(0, -3))))}, notice "${reusedTold}")`);

  // ---- Review r7.
  // A folder moved where the watcher reports it before the workspace is told (another window's
  // move, its DONE later), the workspace's move arriving before the waiting name's turn: the pane
  // can't tell that the note is still the one at the new path, so nothing is renamed, and that is
  // told. The tab shows the note at its new path.
  await run(async () => { const { api } = await import('/src/api.ts'); await api.createNote('SQR/Romeo.md', 'Romeo body.\n'); await ws.vault.refreshFiles(); });
  const r0 = await newTitled('Romeo wait');
  await slowRenames(1500, '', r0);
  await clearNotices();
  await blurTitle();
  await run(async () => { const tab = ws.active; await ws.open('SQR/Romeo.md'); if (ws.active !== tab) throw new Error('the tab was not reused'); });
  await titleEnd();
  await typeKeys(' two');
  await press('Enter');
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const { movedPath } = await import('/src/paths.ts');
    await api.renamePath('SQR', 'SQR2');
    ws.vault.onChanged('rename', ['SQR', 'SQR2']);
    await ws.followMove((p) => movedPath(p, 'SQR', 'SQR2'));
  });
  await sleep(2500);
  await run(() => window.__sqUnpatch());
  const romeo = await files(), romeoTold = await noticeText(), romeoTab = await run(() => ws.active.path);
  check(romeo.includes('SQR2/Romeo.md') && !romeo.some((f) => /Romeo two/.test(f)) && romeoTab === 'SQR2/Romeo.md' && /Couldn't rename "Romeo" to "Romeo two"\..*moved on disk/.test(romeoTold), `a folder move seen on disk before the workspace is told: the waiting name is dropped and told, and the tab follows the note (${JSON.stringify(romeo.filter((f) => /Romeo/.test(f)))}, tab ${romeoTab}, notice "${romeoTold}")`);

  // Sierra's burst (the note's new path removed, reported before the folder move) and then the
  // workspace's move of the folder before the waiting name's turn, then a new note at the new path:
  // the new note keeps its name, and the accepted name's failure is told.
  await run(async () => { const { api } = await import('/src/api.ts'); await api.createNote('SQT/Tango.md', 'Tango.\n'); await ws.vault.refreshFiles(); });
  const t0 = await newTitled('Tango wait');
  await slowRenames(1500, '', t0);
  await clearNotices();
  await blurTitle();
  await run(async () => { const tab = ws.active; await ws.open('SQT/Tango.md'); if (ws.active !== tab) throw new Error('the tab was not reused'); });
  await titleEnd();
  await typeKeys(' two');
  await press('Enter');
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const { movedPath } = await import('/src/paths.ts');
    await api.renamePath('SQT', 'SQT2');
    await api.deletePath('SQT2/Tango.md', true);
    ws.vault.onChanged('remove', ['SQT2/Tango.md']);
    ws.vault.onChanged('rename', ['SQT', 'SQT2']);
    await ws.followMove((p) => movedPath(p, 'SQT', 'SQT2'));
  });
  await sleep(300);
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('SQT2/Tango.md', 'Someone else.\n');
    ws.vault.onChanged('create', ['SQT2/Tango.md']);
    await ws.vault.refreshFiles();
  });
  await sleep(2700);
  await run(() => window.__sqUnpatch());
  const tango = await files(), tangoTold = await noticeText();
  check(tango.includes('SQT2/Tango.md') && !tango.some((f) => /Tango two/.test(f)) && /Couldn't rename "Tango" to "Tango two"/.test(tangoTold), `the note's new path removed on disk before the workspace moves its folder: a new note there keeps its name, and the accepted name's failure is told (${JSON.stringify(tango.filter((f) => /Tango/.test(f)))}, notice "${tangoTold}")`);

  // ---- Review r8.
  // Tango's disk changes in another order: the note's new path removed (reported), then the
  // workspace's folder move, then the watcher's report of that move, then a new note at the new
  // path: the new note keeps its name, and the accepted name's failure is told. (r10) The same with
  // this window's file list still holding an older note at the new path as well as the source when
  // the remove arrives (a list refresh lagging behind a peer's move).
  for (const [F, G, stale] of [['SQU', 'SQU2', false], ['SQW', 'SQW2', true]]) {
    await run(async (F) => { const { api } = await import('/src/api.ts'); await api.createNote(`${F}/Uniform.md`, 'Uniform.\n'); await ws.vault.refreshFiles(); }, F);
    const u0 = await newTitled(`Uniform wait ${F}`);
    await slowRenames(1500, '', u0);
    await clearNotices();
    await blurTitle();
    await run(async (F) => { const tab = ws.active; await ws.open(`${F}/Uniform.md`); if (ws.active !== tab) throw new Error('the tab was not reused'); }, F);
    await titleEnd();
    await typeKeys(' two');
    await press('Enter');
    const listed = await run(async ({ F, G, stale }) => {
      const { api } = await import('/src/api.ts');
      if (stale) {
        // An older note at the new path, listed here, then gone from disk without this window's list hearing of it.
        await api.createNote(`${G}/Uniform.md`, 'Older.\n');
        await ws.vault.refreshFiles();
        await api.deletePath(G, true);
      }
      await api.renamePath(F, G);
      await api.deletePath(`${G}/Uniform.md`, true);
      const both = !!ws.vault.entry(`${F}/Uniform.md`) && !!ws.vault.entry(`${G}/Uniform.md`);
      ws.vault.onChanged('remove', [`${G}/Uniform.md`]);
      return both;
    }, { F, G, stale });
    await sleep(100);
    await run(async ({ F, G }) => { const { movedPath } = await import('/src/paths.ts'); await ws.followMove((p) => movedPath(p, F, G)); }, { F, G });
    await sleep(100);
    await run(({ F, G }) => ws.vault.onChanged('rename', [F, G]), { F, G });
    await sleep(200);
    await run(async (G) => {
      const { api } = await import('/src/api.ts');
      await api.createNote(`${G}/Uniform.md`, 'Someone else.\n');
      ws.vault.onChanged('create', [`${G}/Uniform.md`]);
      await ws.vault.refreshFiles();
    }, G);
    await sleep(2700);
    await run(() => window.__sqUnpatch());
    const uniform = await files(), uniformTold = await noticeText();
    const body = await run(async (G) => (await import('/src/api.ts')).api.readNote(`${G}/Uniform.md`).catch(() => null), G);
    check((!stale || listed) && uniform.includes(`${G}/Uniform.md`) && /Someone else/.test(body ?? '') && !uniform.some((f) => /Uniform two/.test(f)) && /Couldn't rename "Uniform" to "Uniform two"\..*could not be verified/.test(uniformTold), `the note's new path removed, then the workspace's folder move, then its watcher report${stale ? ', with both paths still listed here' : ''}: a new note there keeps its name, and the accepted name's failure is told (listed both ${listed}, ${JSON.stringify(uniform.filter((f) => f.startsWith(G + '/')))}, notice "${uniformTold}")`);
  }

  // ---- Review r9.
  // An old folder removed on disk while a name waits, then this window renames the note's folder to
  // that now free name; or an old note of the same name removed, then this window moves the note
  // into that folder. (r10) The pane can't tell this removal from Uniform's (the moved note itself),
  // so the name is skipped with the "could not be verified" notice; the note and its tab follow.
  for (const [label, NOTE, setup, move, to] of [
    ['an old folder removed, then the note\'s folder renamed onto its name', 'Bravo',
      ['SQAct/Bravo.md', 'SQArc/Bravo.md', 'SQArc/Other.md'], 'SQArc', 'SQArc/Bravo two.md'],
    ['an old note of the same name removed, then the note moved into its folder', 'Charlie',
      ['SQAct2/Charlie.md', 'SQArc2/Charlie.md', 'SQArc2/Keep.md'], 'SQArc2/Charlie.md', 'SQArc2/Charlie two.md'],
  ]) {
    await run(async (setup) => { const { api } = await import('/src/api.ts'); for (const p of setup) await api.createNote(p, 'Old or own.\n'); await ws.vault.refreshFiles(); }, setup);
    const w = await newTitled(`${NOTE} wait`);
    await slowRenames(1500, '', w);
    await clearNotices();
    await blurTitle();
    await run(async (src) => { const tab = ws.active; await ws.open(src); if (ws.active !== tab) throw new Error('the tab was not reused'); }, setup[0]);
    await titleEnd();
    await typeKeys(' two');
    await press('Enter');
    await run(async ({ move, src }) => {
      const { api } = await import('/src/api.ts');
      const { renameFile, moveFile } = await import('/src/fileOps.ts');
      await api.deletePath(move, true);
      ws.vault.onChanged('remove', [move]);
      await ws.vault.refreshFiles();
      if (move.endsWith('.md')) {
        await moveFile(ws, src, move.replace(/\/[^/]*$/, ''));
        ws.vault.onChanged('rename', [src, move]);
      } else {
        const folder = src.replace(/\/[^/]*$/, '');
        await renameFile(ws, folder, move);
        ws.vault.onChanged('rename', [folder, move]);
      }
    }, { move, src: setup[0] });
    await sleep(2500);
    await run(() => window.__sqUnpatch());
    const list = await files(), told = await noticeText(), tab = await run(() => ws.active.path);
    const moved = to.replace(' two.md', '.md');
    const skipped = new RegExp(`Couldn't rename "${NOTE}" to "${NOTE} two"\\..*could not be verified`);
    check(list.includes(moved) && !list.includes(to) && skipped.test(told) && tab === moved, `${label}: the order can't be told, so the waiting name is skipped and told; the note and its tab follow the move (${JSON.stringify(list.filter((f) => f.includes(NOTE)))}, tab ${tab}, notice "${told}")`);
  }

  // ---- Review r11.
  // This pane's own rename moved on disk (the workspace not told yet), then its new path removed
  // and reported (as a rescan reports it, with no move report before it), its exact move report
  // after that, then a new note at that path, all before the workspace follows: the name accepted
  // behind it is not given to the new note, and is told as skipped.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const rename = api.renamePath;
    window.__renames = [];
    api.renamePath = (from, to) => { window.__renames.push([from, to]); return rename(from, to).then(() => new Promise((done) => setTimeout(done, 1200))); };
    window.__sqUnpatch = () => (api.renamePath = rename);
  });
  await clearNotices();
  const g0 = await newTitled('Golf');
  await blurTitle();
  await titleEnd();
  await typeKeys(' two');
  await press('Enter');
  await sleep(200);
  const golf = dir(g0) + 'Golf.md';
  await run(async ({ g0, golf }) => {
    const { api } = await import('/src/api.ts');
    await api.deletePath(golf, true);
    ws.vault.onChanged('remove', [golf]);
    ws.vault.onChanged('rename', [g0, golf]);
    await api.createNote(golf, 'Someone else.\n');
    ws.vault.onChanged('create', [golf]);
  }, { g0, golf });
  await sleep(3000);
  await run(() => window.__sqUnpatch());
  const golfList = await files(), golfTold = await noticeText();
  const golfBody = await run(async (golf) => (await import('/src/api.ts')).api.readNote(golf).catch(() => null), golf);
  check(golfList.includes(golf) && /Someone else/.test(golfBody ?? '') && !golfList.includes(dir(g0) + 'Golf two.md') && /Couldn't rename "Golf" to "Golf two"\..*could not be verified/.test(golfTold), `this pane's own move, its new path removed before the workspace follows: a new note there keeps its name and body, and the name behind it is told as skipped (${JSON.stringify(golfList.filter((f) => /Golf/.test(f)))}, body ${JSON.stringify(golfBody)}, notice "${golfTold}")`);

  // ---- Review r12.
  // A name accepted with Enter while its rename is held (the tab still shows the old name), then F2
  // and Escape, or F2 and a click back into the body, without typing: only the accepted rename is
  // asked for, and the note, its tab and its body are the renamed note's.
  const f2 = async () => { for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'F2', code: 'F2', windowsVirtualKeyCode: 113 }); };
  // r13: also F2, then a pause with the title focused until the rename lands and the tab says
  // B.md, then a click in the body: the untouched title reads the new name, still selected, and
  // asks for nothing.
  for (const [label, NOTE, away] of [['F2 then Escape', 'SQ Hotel', 'escape'], ['F2 then a click in the body', 'SQ India', 'click'], ['F2, the rename landing with the title focused, then a click in the body', 'SQ India late', 'late']]) {
    await run(async (NOTE) => { const { api } = await import('/src/api.ts'); await api.createNote(`${NOTE}.md`, `${NOTE} body.\n`); await ws.vault.refreshFiles(); await ws.open(`${NOTE}.md`); }, NOTE);
    await sleep(300);
    await slowRenames(1500);
    await clearNotices();
    await titleEnd();
    await typeKeys(' two');
    await press('Enter');
    await sleep(150);
    await f2();
    await sleep(150);
    const opened = await titleState();
    if (away === 'late') {
      for (let i = 0; i < 40 && (await run(() => ws.active.path)) !== `${NOTE} two.md`; i++) await sleep(100);
      const landed = await run(() => { const t = document.querySelector('.mod-active .inline-title'); return { path: ws.active.path, focused: document.activeElement === t, text: t.textContent, selected: getSelection()?.toString() }; });
      check(landed.path === `${NOTE} two.md` && landed.focused && landed.text === `${NOTE} two` && landed.selected === `${NOTE} two`, `${label}: when the tab reaches the new name the focused, untouched title reads it, all selected as F2 left it (${JSON.stringify(landed)})`);
    }
    if (away === 'escape') await press('Escape');
    else await click('.mod-active .cm-content');
    await sleep(3000);
    const asked = await run(() => window.__renames);
    await run(() => window.__sqUnpatch());
    const list = await files(), told = await noticeText(), state = await titleState();
    const body = await run(async (p) => (await import('/src/api.ts')).api.readNote(p).catch(() => null), `${NOTE} two.md`);
    check(/inline-title/.test(opened.focus) && JSON.stringify(asked) === JSON.stringify([[`${NOTE}.md`, `${NOTE} two.md`]]) && list.includes(`${NOTE} two.md`) && !list.includes(`${NOTE}.md`) && state.path === `${NOTE} two.md` && state.text === `${NOTE} two` && body === `${NOTE} body.\n` && !told, `${label} while an accepted rename waits: only that rename is asked for, and the note, tab and body stay the renamed note's (title focused ${opened.focus}, asked ${JSON.stringify(asked)}, tab ${state.path}, title ${state.text}, body ${JSON.stringify(body)}, notice "${told}")`);
  }

  // r13: F2, then the window losing focus (a blur while the title stays focused), then typing: the
  // name stays selected, the typing replaces it, and the title still shows for the rename.
  {
    const NOTE = 'SQ Lark';
    await run(async (NOTE) => { const { api } = await import('/src/api.ts'); await api.createNote(`${NOTE}.md`, `${NOTE} body.\n`); await ws.vault.refreshFiles(); await ws.open(`${NOTE}.md`); }, NOTE);
    await sleep(300);
    await click('.mod-active .cm-content');
    await clearNotices();
    await f2();
    await sleep(150);
    await blurTitle();
    await sleep(100);
    const kept = await run(() => { const t = document.querySelector('.mod-active .inline-title'); return { focused: document.activeElement === t, renaming: t.classList.contains('is-renaming'), selected: getSelection()?.toString() }; });
    await typeKeys(`${NOTE} four`);
    await press('Enter');
    await sleep(1500);
    const list = await files(), state = await titleState(), told = await noticeText();
    check(kept.focused && kept.renaming && kept.selected === NOTE && list.includes(`${NOTE} four.md`) && !list.includes(`${NOTE}.md`) && state.path === `${NOTE} four.md` && state.text === `${NOTE} four` && !told, `F2, the window blurring, then typing: the name stays selected and the typing replaces it (after the blur ${JSON.stringify(kept)}, files ${JSON.stringify(list.filter((f) => /Lark/.test(f)))}, tab ${state.path}, title ${state.text}, notice "${told}")`);
  }

  // r13: a name typed in is asked for even when it is the note's name before the waiting rename:
  // the old name retyped and accepted with Enter renames the note back, as asked, after the first.
  {
    const NOTE = 'SQ Juliet';
    await run(async (NOTE) => { const { api } = await import('/src/api.ts'); await api.createNote(`${NOTE}.md`, `${NOTE} body.\n`); await ws.vault.refreshFiles(); await ws.open(`${NOTE}.md`); }, NOTE);
    await sleep(300);
    await slowRenames(1500);
    await clearNotices();
    await titleEnd();
    await typeKeys(' two');
    await press('Enter');
    await sleep(150);
    await click('.mod-active .inline-title');
    await chord('a');
    await typeKeys(NOTE);
    const typed = await titleState();
    await press('Enter');
    await sleep(5000);
    const asked = await run(() => window.__renames);
    await run(() => window.__sqUnpatch());
    const list = await files(), told = await noticeText(), state = await titleState();
    const body = await run(async (p) => (await import('/src/api.ts')).api.readNote(p).catch(() => null), `${NOTE}.md`);
    check(typed.path === `${NOTE}.md` && typed.text === NOTE && JSON.stringify(asked) === JSON.stringify([[`${NOTE}.md`, `${NOTE} two.md`], [`${NOTE} two.md`, `${NOTE}.md`]]) && list.includes(`${NOTE}.md`) && !list.includes(`${NOTE} two.md`) && state.path === `${NOTE}.md` && state.text === NOTE && body === `${NOTE} body.\n` && !told, `the old name typed again and accepted while the rename waits is asked for after it, renaming the note back as asked (typed on ${typed.path}: "${typed.text}", asked ${JSON.stringify(asked)}, tab ${state.path}, title ${state.text}, body ${JSON.stringify(body)}, notice "${told}")`);
  }

  // The note renamed again from elsewhere (the file list, another pane or window) while a name
  // accepted here waits: the later rename wins, nothing renames it back.
  await run(async () => { const { api } = await import('/src/api.ts'); await api.createNote('SQ Cross.md', 'Cross.\n'); await ws.vault.refreshFiles(); });
  const x1 = await newTitled('Xpane');
  await slowRenames(1500, '', x1);
  await blurTitle();
  await run(async () => { const tab = ws.active; await ws.open('SQ Cross.md'); if (ws.active !== tab) throw new Error('the tab was not reused'); });
  await titleEnd();
  await typeKeys(' old');
  await press('Enter');
  // Queued behind Xpane's rename, the accepted name is already work a close waits for and a vault switch names.
  const queuedWork = await run(async () => (await import('/src/editGate.ts')).pendingWork());
  check(queuedWork.some((w) => w.includes('SQ Cross old')), `a name accepted with Enter is tracked work while it waits (${JSON.stringify(queuedWork)})`);
  await run(async () => { const { renameFile } = await import('/src/fileOps.ts'); await renameFile(ws, 'SQ Cross.md', 'SQ Cross new'); });
  await sleep(2500);
  const crossAsked = await run(() => window.__renames);
  await run(() => window.__sqUnpatch());
  const cross = await files();
  check(cross.includes('SQ Cross new.md') && !cross.includes('SQ Cross old.md') && !crossAsked.some(([from]) => from === 'SQ Cross new.md'), `a later rename from elsewhere wins over a name accepted before it (${JSON.stringify(cross.filter((f) => /SQ Cross/.test(f)))}, asked ${JSON.stringify(crossAsked)})`);

  // A rename that stops without an error (writes sealed, as for a vault switch; a peer refusing
  // its hold is the same quiet return): the accepted name is shown as not saved.
  const f1 = await newTitled('Foxtrot');
  await run(async () => (await import('/src/saveSeal.ts')).sealWrites());
  await press('Enter');
  await sleep(600);
  const quiet = await titleState();
  await run(async () => (await import('/src/saveSeal.ts')).unsealWrites());
  check(quiet.path === f1 && /cm-content/.test(quiet.focus) && quiet.text === 'Foxtrot' && quiet.invalid === 'true' && /keeps its name/.test(quiet.error ?? ''), `a rename that stops quietly shows on the title that the name was not saved (${JSON.stringify(quiet)})`);
  await run(() => document.querySelector('.mod-active .inline-title').focus());
  await press('Escape');

  // A rename whose note is deleted and made again in the same tab before its result comes back
  // (here a failure): the new note's title is left alone, and the accepted name's failure is told.
  await run(async () => { const { api } = await import('/src/api.ts'); await api.createNote('SQ Late.md', 'Late.\n'); await ws.vault.refreshFiles(); await ws.open('SQ Late.md'); });
  await sleep(300);
  await slowRenames(1200, 'SQ Late x.md');
  await titleEnd();
  await typeKeys(' x');
  await press('Enter');
  await clearNotices();
  await run(async () => {
    const { deleteFile } = await import('/src/fileOps.ts');
    const { api } = await import('/src/api.ts');
    await deleteFile(ws, 'SQ Late.md', { confirmed: true });
    await api.createNote('SQ Late.md', 'Replacement.\n');
    await ws.vault.refreshFiles();
    await ws.open('SQ Late.md');
  });
  await sleep(1800);
  await run(() => window.__sqUnpatch());
  const late = await titleState(), lateTold = await noticeText();
  check(late.path === 'SQ Late.md' && late.text === 'SQ Late' && late.invalid !== 'true' && /Couldn't rename/.test(lateTold), `a late failure of a deleted note's rename stays off the new note's title and is told (${JSON.stringify(late)}, notice "${lateTold}")`);

  // A split closed with a rename queued behind a slow one: nothing is renamed after it closed (the
  // closed split kept its last tab active, still showing a note that exists).
  await run(() => grove.run('workspace:split-vertical'));
  await sleep(400);
  const groupsBefore = await run(() => ws.layout.groups().length);
  const c1 = await newTitled('Gone one');
  await slowRenames();
  await blurTitle();
  const c2 = await newTitled('Gone two');
  await blurTitle();
  await run(() => ws.closeTabs([...ws.activeGroup.tabs]));
  await sleep(1500);
  await run(() => window.__sqUnpatch());
  const closed = await files();
  check(await run(() => ws.layout.groups().length) === groupsBefore - 1 && closed.includes(dir(c1) + 'Gone one.md') && !closed.some((f) => f.endsWith('Gone two.md')) && closed.includes(c2), `a split closed with a rename queued: no rename after it closed (${JSON.stringify(closed.filter((f) => /Gone|Untitled/.test(f)))}, from ${c1}, ${c2})`);
});
