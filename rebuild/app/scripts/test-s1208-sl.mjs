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
  await press('Escape');
  await sleep(300);
  const escaped = await searchState();
  check(escaped.value === 'Paragraph 12' && escaped.results === typed.results, `Escape keeps the query and its results (${JSON.stringify(escaped)})`);
  check(/cm-content/.test(escaped.focus), `Escape returns to the note (focus: ${escaped.focus})`);
  // The clear button still clears.
  await click('.search-view .search-input-clear-button');
  await sleep(200);
  check((await searchState()).value === '', 'the clear button still clears the query');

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

  // ---- 4. A section embed's unresolved footnote.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('SL Source.md', '# SL Source\n\n## Why it matters\n\nOwnership moves values.[^0] Plain [brackets] stay.\n\n## Later\n\nMore text.\n\n[^0]: Defined outside the section.\n');
    await api.createNote('SL Digest.md', 'Intro line.\n\n![[SL Source#Why it matters]]\n\nOwn note.[^1]\n\n[^1]: A resolved footnote.\n');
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
});
