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
    for (let i = 0; i < 2; i++) {
      const m = await measure();
      check(m.path === 'Git internals v2', `${width}px, ${m.mode}: the left pane shows the note (${m.path})`);
      check(m.scroll <= m.client, `${width}px, ${m.mode}: no sideways scrolling (content ${m.scroll}px in a ${m.client}px pane)`);
      check(m.content <= m.sizer, `${width}px, ${m.mode}: the text wraps to the pane's column (${m.content}px in ${m.sizer}px)`);
      check(m.textRight <= m.sizer + 1 && m.lines >= 3, `${width}px, ${m.mode}: a long line ends inside the column (${m.textRight}px of ${m.sizer}px, ${m.lines} lines)`);
      check(m.propsRight <= m.sizer + 1 && m.fieldRight <= m.sizer + 1, `${width}px, ${m.mode}: the Properties rows and their number field fit (${m.propsRight}px, field ${m.fieldRight}px)`);
      check(m.pills.length === 2 && m.pills.every((h) => h <= 30) && m.beside === false, `${width}px, ${m.mode}: the tags go under their name, each pill whole on one line (pill heights ${m.pills})`);
      check(m.tableOver !== null && m.tableOver <= 0, `${width}px, ${m.mode}: a wide table scrolls inside its own strip, within the pane (${m.tableOver}px past it)`);
      await toggleMode();
    }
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
});
