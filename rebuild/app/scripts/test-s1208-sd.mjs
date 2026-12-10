// S1208 SD: the Backlinks pane with a canvas active, with real clicks against the mock vault.
// SB's real-app day (finding 8): with Notes/Week board.canvas open and the right sidebar on
// Backlinks, the pane said "No file is open." It lists the notes that link to or embed the canvas,
// as for a note, and a row opens the linking note at the link. Unlinked mentions search the
// canvas's name as the file explorer shows it ("Week board"), and Link wraps one in a link to the
// canvas. Switching back to a note shows that note's backlinks again.
// Review r1: another canvas opened in the same tab (and Navigate back) moves the pane to that
// canvas; unlinked rows found for one canvas are gone, and do nothing, once another is active.
import { withBrowser, sleep } from './browser.mjs';

const CANVAS = 'Notes/Week board.canvas';
// A second canvas with the same name and other backlinks.
const OTHER = 'Archive/Week board.canvas';

await withBrowser(async ({ run, click, move, point, check, open }) => {
  const wait = async (fn, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await fn()) return true; await sleep(50); } return false; };
  await run(async (canvas, other) => {
    const { api } = await import('/src/api.ts');
    const board = (text) => JSON.stringify({ nodes: [{ id: 'a', type: 'text', text, x: 0, y: 0, width: 260, height: 120 }], edges: [] }, null, '\t');
    await api.createNote(canvas, board('Monday: plan the week'));
    await api.createNote(other, board('Last year'));
    await api.createNote('SD Plan.md', 'Intro line.\nSee [[Notes/Week board.canvas]] for this week.\n');
    await api.createNote('SD Embedder.md', '# SD Embedder\n\n![[Notes/Week board.canvas]]\n');
    await api.createNote('SD Archive.md', 'Filed in [[Archive/Week board.canvas]].\n');
    await api.createNote('SD Prose.md', 'The week board is on the wall.\n');
    await ws.vault.refreshFiles();
    await ws.vault.refreshLinks();
  }, CANVAS, OTHER);
  await open('SD Other.md', 'Nothing links here.\n', 300);

  // The right sidebar on Backlinks, opened by clicks.
  const sidebarOpen = () => run(() => !!document.querySelector('.mod-right-split')?.offsetParent && document.querySelector('.mod-right-split').getBoundingClientRect().width > 50);
  if (!await sidebarOpen()) await click('[aria-label="Toggle right sidebar"]');
  check(await wait(sidebarOpen), 'the right sidebar is open');
  await click('.mod-right-split [aria-label="Backlinks"]');
  const pane = () => run(() => {
    const p = [...document.querySelectorAll('.mod-right-split .backlink-pane')].find((el) => el.offsetParent && !el.classList.contains('outgoing-link-pane') && !el.classList.contains('tag-pane'));
    if (!p) return null;
    const [linked, unlinked] = [...p.querySelectorAll(':scope > .backlink-section')].map((s) => ({
      count: s.querySelector('.tree-item-flair')?.textContent ?? '',
      files: [...s.querySelectorAll('.search-result-file-name')].map((n) => n.textContent),
      rows: [...s.querySelectorAll('.search-result-file-match')].map((r) => r.textContent.replace(/\s+/g, ' ').trim()),
      empty: s.querySelector('.search-empty-state')?.textContent ?? null,
    }));
    return { linked, unlinked, text: p.textContent };
  });
  check(await wait(async () => (await pane())?.linked.empty === 'No backlinks found.'), 'on a note nothing links to, the pane says "No backlinks found."');

  // Open the canvas with a click in the file tree (its folder first, if folded).
  if (!await run((p) => !!document.querySelector(`.nav-files-container [data-path="${p}"]`), CANVAS)) await click('.nav-files-container [data-path="Notes"]');
  check(await wait(() => run((p) => !!document.querySelector(`.nav-files-container [data-path="${p}"]`), CANVAS)), 'the canvas is in the file tree');
  await click(`.nav-files-container [data-path="${CANVAS}"]`);
  check(await wait(() => run((p) => ws.active.type === 'canvas' && ws.active.viewFile === p, CANVAS)), 'a click in the file tree opens the canvas');
  check(await wait(async () => (await pane())?.linked.count === '2'), `with the canvas active, Linked mentions counts the two notes that link to or embed it (${JSON.stringify(await pane())})`);
  let p = await pane();
  check(!p.text.includes('No file is open.'), `and the pane does not say "No file is open." (${JSON.stringify(p.text.slice(0, 120))})`);
  check(p.linked.files.join() === 'SD Embedder,SD Plan', `the linking notes are listed, by name (${p.linked.files})`);
  check(p.linked.rows.some((r) => r.includes('See [[Notes/Week board.canvas]] for this week.')), `with the line around the link (${JSON.stringify(p.linked.rows)})`);

  // Unlinked mentions: the canvas's name as written in prose.
  await click('.mod-right-split .backlink-section:nth-child(2) .backlink-header');
  check(await wait(async () => (await pane())?.unlinked.files.join() === 'SD Prose', 6000), `Unlinked mentions, opened, finds "week board" in prose (${JSON.stringify((await pane())?.unlinked)})`);

  // Review r1: the other canvas opened in the same tab (a click in the file tree on an unpinned
  // tab replaces its canvas): the pane moves to that canvas's backlinks.
  const tabId = await run(() => ws.active.id);
  if (!await run((p) => !!document.querySelector(`.nav-files-container [data-path="${p}"]`), OTHER)) await click('.nav-files-container [data-path="Archive"]');
  await click(`.nav-files-container [data-path="${OTHER}"]`);
  check(await wait(() => run((p, id) => ws.active.viewFile === p && ws.active.id === id, OTHER, tabId)), 'the other canvas opens in the same tab');
  check(await wait(async () => { const q = await pane(); return q?.linked.count === '1' && q.linked.files.join() === 'SD Archive'; }), `the pane moves to the other canvas's backlinks (${JSON.stringify((await pane())?.linked)})`);
  await click('[aria-label="Navigate back"]');
  check(await wait(() => run((p, id) => ws.active.viewFile === p && ws.active.id === id, CANVAS, tabId)), 'Navigate back returns the tab to the first canvas');
  check(await wait(async () => { const q = await pane(); return q?.linked.count === '2' && q.linked.files.join() === 'SD Embedder,SD Plan'; }), `and the pane to its backlinks (${JSON.stringify((await pane())?.linked)})`);
  check(await wait(async () => (await pane())?.unlinked.files.join() === 'SD Prose', 6000), 'with its unlinked mention');

  // Review r1: unlinked rows found for the first canvas, once the other is active. The search is
  // slowed so the other canvas's own results are a while away: the old rows go at once, and Link
  // on one (if one were still there) writes nothing.
  const proseBefore = await run(async () => { const { api } = await import('/src/api.ts'); return api.readNote('SD Prose.md'); });
  await run(async () => {
    const { api } = await import('/src/api.ts');
    window.fastSearch = api.search;
    api.search = (...args) => new Promise((r) => setTimeout(r, 1500)).then(() => window.fastSearch(...args));
  });
  await click(`.nav-files-container [data-path="${OTHER}"]`);
  check(await wait(() => run((p) => ws.active.viewFile === p, OTHER)), 'the other canvas again');
  check(await wait(async () => (await pane())?.unlinked.rows.length === 0, 1000), `the first canvas's unlinked rows are gone at once (${JSON.stringify((await pane())?.unlinked)})`);
  const staleRow = '.mod-right-split .backlink-section:nth-child(2) .search-result-file-match';
  if (await run((sel) => !!document.querySelector(sel), staleRow)) {
    await move(await point(staleRow));
    await click(`${staleRow} .search-result-file-match-replace-button`);
  }
  await sleep(2500);
  const proseAfter = await run(async () => { const { api } = await import('/src/api.ts'); return api.readNote('SD Prose.md'); });
  check(proseAfter === proseBefore, `no link was written from the first canvas's results (${JSON.stringify(proseAfter)})`);
  await run(async () => { const { api } = await import('/src/api.ts'); api.search = window.fastSearch; });
  check(await wait(async () => (await pane())?.unlinked.files.join() === 'SD Prose', 6000), 'the other canvas (same name) finds its own unlinked mention');
  await click(`.nav-files-container [data-path="${CANVAS}"]`);
  check(await wait(async () => (await pane())?.linked.count === '2'), 'and the first canvas is back');

  // A linked row opens its note at the link.
  const planRow = await run(() => {
    const group = [...document.querySelectorAll('.mod-right-split .backlink-section:first-child .search-result')].find((g) => g.querySelector('.search-result-file-name')?.textContent === 'SD Plan');
    const r = group?.querySelector('.search-result-file-match')?.getBoundingClientRect();
    return r ? { x: r.x + 20, y: r.y + r.height / 2 } : null;
  });
  check(planRow !== null, 'the SD Plan group has its row');
  if (planRow) await click(planRow);
  check(await wait(() => run(() => ws.active.path === 'SD Plan.md')), 'a click on the SD Plan row opens SD Plan');
  check(await wait(() => run(() => ws.view.state.doc.lineAt(ws.view.state.selection.main.head).number === 2)), 'at the line with the link');
  check(await wait(async () => (await pane())?.linked.empty === 'No backlinks found.'), 'and the pane follows it, to SD Plan\'s own backlinks (none)');

  // Back to the canvas; Link turns the unlinked mention into a link to the canvas.
  await click(`.nav-files-container [data-path="${CANVAS}"]`);
  check(await wait(() => run(() => ws.active.type === 'canvas')), 'back on the canvas');
  check(await wait(async () => (await pane())?.unlinked.files.join() === 'SD Prose', 6000), 'its unlinked mention is listed again');
  // Link shows on the row's hover: point at the row, then click the button that appears.
  const proseRow = '.mod-right-split .backlink-section:nth-child(2) .search-result-file-match';
  if (await run((sel) => !!document.querySelector(sel), proseRow)) {
    await move(await point(proseRow));
    const button = await run((sel) => {
      const b = document.querySelector(`${sel} .search-result-file-match-replace-button`);
      const r = b?.getBoundingClientRect();
      return r && r.width && getComputedStyle(b).visibility !== 'hidden' && getComputedStyle(b).opacity !== '0' ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
    }, proseRow);
    check(button !== null, 'pointing at the unlinked row shows its Link button');
    if (button) await click(button);
  }
  const prose = () => run(async () => { const { api } = await import('/src/api.ts'); return api.readNote('SD Prose.md'); });
  check(await wait(async () => /^The \[\[Notes\/Week board\.canvas\|week board\]\] is on the wall\.\n$/.test(await prose())), `Link wraps it in a link to this canvas (${JSON.stringify(await prose())})`);
  // No refresh from the test: the save's own link-index refresh moves it.
  check(await wait(async () => { const q = await pane(); return q?.linked.count === '3' && q.linked.files.includes('SD Prose') && !q.unlinked.files.includes('SD Prose'); }, 8000), `and it moves from Unlinked to Linked mentions on its own (${JSON.stringify(await pane())})`);

  // A note again: its own backlinks.
  await click('.nav-files-container [data-path="SD Other.md"]');
  check(await wait(async () => (await run(() => ws.active.path)) === 'SD Other.md' && (await pane())?.linked.empty === 'No backlinks found.'), 'switching to a note shows that note\'s backlinks again');
});
