// S1208 SL: four daily-use rough spots from SK's fifth real-app day (S1208_SK_FINDINGS.md 4-7),
// with real keys and clicks in headless Chromium against the mock vault.
// - Page Down / Page Up in Reading view page the note by a screen (the scroller's height less a
//   little overlap, as browsers page), and Page Up comes back to exactly where Page Down started.
//   CodeMirror's own page motion moved the hidden caret instead: the note's scroller is the view
//   around the editor, so it moved by the window's height and scrolled only to show the caret.
//   Live Preview keeps CodeMirror's paging (the caret moves).
// - Escape in the search field keeps the query and the results and returns to the note
//   (<input type="search"> cleared both on Escape).
// - The Backlinks pane, while a base is the active tab, lists the notes that link to the base
//   (it showed two empty headings with no counts).
// - In a section embed, a footnote reference whose definition is outside the section is plain
//   text, not a link to nowhere; a resolved footnote is still a superscript.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ run, send, press, click, check, open }) => {
  const key = async (key, code, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key, code: key, modifiers, windowsVirtualKeyCode: code });
  };
  const type = async (text) => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      await sleep(15);
    }
  };
  // The active note's scroller (the view around the editor) once it stops moving.
  const scroller = () => run(() => {
    const s = ws.view.dom.closest('.view-content');
    return { top: Math.round(s.scrollTop), height: s.clientHeight, max: s.scrollHeight - s.clientHeight };
  });
  const settled = async () => {
    let last = await scroller();
    for (let i = 0; i < 40; i++) {
      await sleep(60);
      const now = await scroller();
      if (now.top === last.top) return now;
      last = now;
    }
    return last;
  };

  // ---- 1. Paging in Reading view.
  const long = Array.from({ length: 240 }, (_, i) => `Paragraph ${i + 1}: a line of reading text that wraps a little in a narrow pane.`).join('\n\n');
  await open('SL Long.md', `# Long\n\n${long}\n`, 400);
  await run(() => ws.setMode('reading'));
  await sleep(300);
  await click('.cm-content .cm-line:nth-child(3)');
  await sleep(150);
  const start = await settled();
  check(start.top === 0 && start.max > start.height * 3, `set up: a long note in Reading view at its top (${JSON.stringify(start)})`);
  const page = Math.max(start.height * 0.875, start.height - 40);
  await key('PageDown', 34);
  const one = await settled();
  check(Math.abs(one.top - page) <= 2, `Page Down pages by a screen less a little overlap (${one.top}px; page ${Math.round(page)}px of ${one.height}px)`);
  await key('PageDown', 34);
  const two = await settled();
  check(Math.abs(two.top - 2 * page) <= 3, `a second Page Down pages again (${two.top}px, want ${Math.round(2 * page)})`);
  await key('PageUp', 33);
  await key('PageUp', 33);
  const back = await settled();
  check(back.top === 0, `two Page Up come back to the top (${back.top}px)`);
  // Held down: key repeats faster than the scroll animation still add a page each.
  for (let i = 0; i < 4; i++) await key('PageDown', 34);
  const four = await settled();
  check(Math.abs(four.top - Math.min(4 * page, four.max)) <= 4, `four quick Page Downs page four times (${four.top}px, want ${Math.round(4 * page)})`);
  for (let i = 0; i < 40; i++) await key('PageDown', 34);
  const end = await settled();
  check(Math.abs(end.top - end.max) <= 1, `Page Down stops at the end (${end.top} of ${end.max})`);
  for (let i = 0; i < 40; i++) await key('PageUp', 33);
  check((await settled()).top === 0, 'Page Up stops at the top');

  // It glides: the scroll passes through positions between the start and the page (review r1).
  await run(() => {
    const s = ws.view.dom.closest('.view-content');
    window.__slTops = [];
    window.__slSeen = () => window.__slTops.push(Math.round(s.scrollTop));
    s.addEventListener('scroll', window.__slSeen);
  });
  await key('PageDown', 34);
  const glided = await settled();
  const tops = await run(() => { ws.view.dom.closest('.view-content').removeEventListener('scroll', window.__slSeen); return window.__slTops; });
  check(tops.some((t) => t > 10 && t < glided.top - 10), `Page Down glides through ${tops.length} scroll positions on its way to ${glided.top}px (${tops.slice(0, 8).join(', ')}…)`);
  // A key held down: the keyboard's auto-repeat sends keydowns with no keyup between them.
  await run(() => (ws.view.dom.closest('.view-content').scrollTop = 0));
  await settled();
  for (let i = 0; i < 5; i++) await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34, autoRepeat: i > 0 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'PageDown', code: 'PageDown', windowsVirtualKeyCode: 34 });
  const held = await settled();
  check(Math.abs(held.top - Math.min(5 * page, held.max)) <= 5, `Page Down held through auto-repeat pages once per repeat (${held.top}px, want ${Math.round(5 * page)})`);
  // A wheel turned during a glide takes over: the glide does not pull the view back to its target.
  await run(() => (ws.view.dom.closest('.view-content').scrollTop = 0));
  await settled();
  const box = await run(() => { const r = ws.view.dom.closest('.view-content').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await key('PageDown', 34);
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY: -600 });
  const wheeled = await settled();
  check(wheeled.top < page - 100, `a wheel turned during the glide stops it (${wheeled.top}px; the glide's target was ${Math.round(page)}px)`);

  // Another note in the same pane during a glide keeps its own scroll position (review r1: the
  // glide's frames kept writing to the pane's scroller, which the next note reuses).
  const other = Array.from({ length: 240 }, (_, i) => `Other ${i + 1}: a second long note shown in the same pane, for switching mid-glide.`).join('\n\n');
  await run(async (text) => {
    const { api } = await import('/src/api.ts');
    await api.createNote('SL Long B.md', `# Long B\n\n${text}\n`);
    await ws.vault.refreshFiles();
    window.__slA = ws.active;
    await ws.open('SL Long B.md', { where: 'tab' });
    window.__slB = ws.active;
    ws.setMode('reading');
  }, other);
  await sleep(400);
  await run(() => (ws.view.dom.closest('.view-content').scrollTop = 1500));
  await sleep(200);
  await run(() => ws.activate(window.__slA));
  await sleep(300);
  await run(() => (ws.view.dom.closest('.view-content').scrollTop = 0));
  await settled();
  await click('.cm-content .cm-line:nth-child(3)');
  const a0 = await settled();
  await key('PageDown', 34);
  // Switched while the glide is still on its way (it takes 120ms): it has started, not ended.
  const mid = await run(() => { const top = Math.round(ws.view.dom.closest('.view-content').scrollTop); ws.activate(window.__slB); return top; });
  await sleep(500);
  const b = await run(() => ({ path: ws.active.path, top: Math.round(ws.view.dom.closest('.view-content').scrollTop) }));
  check(a0.top === 0 && mid < page - 20 && b.path === 'SL Long B.md' && Math.abs(b.top - 1500) <= 2, `switching tabs in the pane mid-glide: the other note stays where it was (${JSON.stringify({ ...b, mid })}, want 1500)`);
  // Page Down in the first note, the second note shown, and Page Down there at once: it pages from
  // its own position, not from the first note's glide target.
  await run(() => ws.activate(window.__slA));
  await sleep(300);
  await run(() => (ws.view.dom.closest('.view-content').scrollTop = 0));
  await settled();
  await key('PageDown', 34);
  await run(() => ws.activate(window.__slB));
  await key('PageDown', 34);
  const b2 = await settled();
  check(Math.abs(b2.top - Math.min(1500 + page, b2.max)) <= 3, `Page Down right after the switch pages from the other note's own place, not the first note's target (${b2.top}px, want ${Math.round(1500 + page)})`);
  await run(() => { ws.closeTab(window.__slB); ws.activate(window.__slA); });
  await sleep(300);

  // Live Preview keeps CodeMirror's paging: the caret moves down the note.
  await run(() => ws.setMode('live'));
  await sleep(300);
  await click('.cm-content .cm-line:nth-child(3)');
  const caret = () => run(() => ws.view.state.selection.main.head);
  const before = await caret();
  await key('PageDown', 34);
  await sleep(300);
  const after = await caret();
  check(after > before + 200, `Live Preview: Page Down still moves the caret a page down (${before} -> ${after})`);
  await run(() => ws.setMode('reading'));

  // ---- 2. Escape in the search field.
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'F', code: 'KeyF', modifiers: 10, windowsVirtualKeyCode: 70 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'F', code: 'KeyF', modifiers: 10, windowsVirtualKeyCode: 70 });
  await sleep(300);
  await type('Paragraph 12');
  let results = 0;
  for (let i = 0; i < 40 && !results; i++) { await sleep(100); results = await run(() => document.querySelectorAll('.search-view .search-result').length); }
  const searchState = () => run(() => ({
    value: document.querySelector('.search-view .search-input').value,
    results: document.querySelectorAll('.search-view .search-result').length,
    focus: document.activeElement?.className ?? '',
  }));
  const typed = await searchState();
  check(typed.value === 'Paragraph 12' && typed.results > 0 && /search-input/.test(typed.focus), `set up: a search with results, typed in the field (${JSON.stringify(typed)})`);
  // An input method composing: Escape (key code 229) is the IME's, so focus stays in the field.
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 229 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 229 });
  await sleep(200);
  const ime = await searchState();
  check(/search-input/.test(ime.focus), `Escape while an input method composes (key code 229) stays in the field (focus: ${ime.focus})`);
  await run(() => { const i = document.querySelector('.search-view .search-input'); if (i.value !== 'Paragraph 12') { i.value = 'Paragraph 12'; i.dispatchEvent(new Event('input')); } i.focus(); });
  await sleep(400);
  await press('Escape');
  await sleep(300);
  const escaped = await searchState();
  check(escaped.value === 'Paragraph 12' && escaped.results === typed.results, `Escape keeps the query and its results (${JSON.stringify(escaped)})`);
  check(/cm-content/.test(escaped.focus), `Escape returns to the note (focus: ${escaped.focus})`);
  // The clear button still clears.
  await click('.search-view .search-input-clear-button');
  await sleep(200);
  const cleared = await searchState();
  check(cleared.value === '' && cleared.results === 0 && /search-input/.test(cleared.focus), `the clear button still clears the query and its results, and leaves the caret in the field (${JSON.stringify(cleared)})`);

  // ---- 3. Backlinks while a base is the active tab.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('SL Projects.base', 'views:\n  - type: table\n    name: All\n');
    await api.createNote('SL Plan.md', 'The board: [[SL Projects.base]].\n');
    await api.createNote('SL Review.md', 'Embedded:\n\n![[SL Projects.base]]\n');
    await api.createNote('SL Other.md', 'Mentions SL Projects without a link.\n');
    await ws.vault.refreshFiles();
    await ws.vault.refreshLinks();
    await ws.open('SL Projects.base');
  });
  await sleep(400);
  await run(() => grove.run('backlink:open'));
  const backlinks = () => run(() => {
    const pane = [...document.querySelectorAll('.backlink-pane')].find((p) => p.offsetParent && !p.classList.contains('outgoing-link-pane') && !p.classList.contains('tag-pane'));
    const sections = [...(pane?.querySelectorAll('.backlink-section') ?? [])];
    return sections.map((s) => ({
      title: s.querySelector('.tree-item-inner')?.textContent,
      count: s.querySelector('.tree-item-flair')?.textContent ?? '',
      files: [...s.querySelectorAll('.search-result-file-title')].map((t) => t.querySelector('.search-result-file-name')?.textContent.trim()),
      empty: s.querySelector('.search-empty-state')?.textContent ?? null,
    }));
  });
  let shown = null;
  for (let i = 0; i < 40; i++) { await sleep(100); shown = await backlinks(); if (shown[0]?.count) break; }
  const linked = shown?.[0];
  check(linked?.count === '2' && linked.files.join() === 'SL Plan,SL Review', `with the base active, Linked mentions lists the two notes that link to it (${JSON.stringify(shown)})`);
  // Unlinked mentions, opened with a real click on its header: the base's name as plain text.
  const headers = await run(() => [...document.querySelectorAll('.backlink-header')].filter((h) => h.offsetParent).map((h) => { const r = h.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }));
  await click(headers[1]);
  for (let i = 0; i < 40; i++) { await sleep(100); shown = await backlinks(); if (shown[1]?.count) break; }
  check(shown?.[1]?.count === '1' && shown[1].files.join() === 'SL Other', `Unlinked mentions finds the note that names the base (${JSON.stringify(shown?.[1])})`);
  // Quick switches between notes and the base end on the base's own backlinks, then a note's.
  await run(() => { for (const p of ['SL Plan.md', 'SL Projects.base', 'SL Review.md', 'SL Projects.base']) void ws.open(p); });
  for (let i = 0; i < 40; i++) { await sleep(100); shown = await backlinks(); if (shown[0]?.count === '2') break; }
  check(await run(() => ws.active.viewFile) === 'SL Projects.base' && shown?.[0]?.count === '2' && shown[0].files.join() === 'SL Plan,SL Review', `after quick switches the pane shows the base's backlinks (${JSON.stringify(shown?.[0])})`);
  await run(() => void ws.open('SL Plan.md'));
  for (let i = 0; i < 40; i++) { await sleep(100); shown = await backlinks(); if (shown[0]?.empty) break; }
  check(shown?.[0]?.empty === 'No backlinks found.' && shown[0].count === '', `then a note's own: none link to SL Plan (${JSON.stringify(shown?.[0])})`);

  // ---- 4. A section embed's unresolved footnote.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('SL Source.md', '# SL Source\n\n## Why it matters\n\nOwnership moves values.[^0] Plain [brackets] stay.\n\n## Later\n\nMore text.\n\n[^0]: Defined outside the section.\n');
    await api.createNote('SL Digest.md', 'Intro line.\n\n![[SL Source#Why it matters]]\n\nOwn note.[^1]\n\nSee [^see docs][manual].\n\n> [!note] Callout\n> Cites [^zz] here.\n\nEnd.\n\n[manual]: https://example.com/\n[^1]: A resolved footnote.\n');
    await ws.vault.refreshFiles();
    await ws.vault.refreshLinks();
    await ws.open('SL Digest.md');
    ws.setMode('reading');
  });
  let foot = null;
  for (let i = 0; i < 40; i++) {
    await sleep(100);
    foot = await run(() => {
      const root = ws.view.dom;
      const host = [...root.querySelectorAll('.cm-line, .markdown-embed, [class*="embed"]')].filter((el) => el.textContent.includes('Ownership moves values')).pop();
      if (!host) return null;
      const links = [...host.querySelectorAll('.cm-link')].map((l) => l.textContent);
      return { text: host.textContent.replace(/\s+/g, ' ').trim(), links, refs: root.querySelectorAll('sup.cm-footnote-ref').length };
    });
    if (foot) break;
  }
  check(foot && foot.text.includes('[^0]'), `the embed shows the unresolved reference as written, like Obsidian (${JSON.stringify(foot?.text)})`);
  check(foot && !foot.links.some((t) => t.includes('^0')), `the unresolved [^0] is not drawn as a link (links in the embed: ${JSON.stringify(foot?.links)})`);
  check(foot && foot.refs >= 1, `the note's own resolved footnote is still a superscript (${foot?.refs})`);
  // A reference link whose text starts with a caret is still a link (review r1).
  const refLink = await run(() => [...ws.view.dom.querySelectorAll('.cm-link')].map((l) => l.textContent));
  check(refLink.includes('^see docs'), `the reference link [^see docs][manual] is still drawn as a link (${JSON.stringify(refLink)})`);

  // Live Preview: the embed and a callout holding an unresolved [^zz] still map back to their source.
  await run(() => ws.setMode('live'));
  await sleep(400);
  const doc0 = await run(() => ws.view.state.doc.toString());
  const callout = await run(() => { const c = ws.view.dom.querySelector('.cm-callout'); const r = c.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: c.textContent }; });
  check(/Cites \[\^zz\] here/.test(callout.text) && !(await run(() => [...ws.view.dom.querySelectorAll('.cm-callout .cm-link')].length)), `the callout shows [^zz] as text (${JSON.stringify(callout.text)})`);
  const shownEdit = () => run(() => getComputedStyle(ws.view.dom.querySelector('.cm-callout > .embed-actions')).opacity);
  const hidden = await shownEdit();
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: callout.x, y: callout.y });
  await sleep(250);
  const hovered = await shownEdit();
  check(Number(hidden) === 0 && Number(hovered) > 0.9, `"Edit this block" shows on hover over the callout (opacity ${hidden} -> ${hovered})`);
  await click('.cm-callout > .embed-actions .embed-action');
  await sleep(250);
  const at = await run(() => { const s = ws.view.state, l = s.doc.lineAt(s.selection.main.head); return { line: l.text, focus: ws.view.hasFocus }; });
  check(/^> (\[!note\] Callout|Cites \[\^zz\] here\.)$/.test(at.line), `"Edit this block" puts the caret in the callout's source (${JSON.stringify(at)})`);
  await run(() => { ws.view.dispatch({ selection: { anchor: ws.view.state.doc.length } }); });
  await sleep(250);
  await click('.markdown-embed .markdown-embed-content');
  await sleep(250);
  const inEmbed = await run(() => { const s = ws.view.state; return s.doc.lineAt(s.selection.main.head).text; });
  check(inEmbed === '![[SL Source#Why it matters]]', `a click on the section embed puts the caret in its link (${JSON.stringify(inEmbed)})`);
  check(await run(() => ws.view.state.doc.toString()) === doc0, 'the note\'s text is unchanged');
});
