// S1208 RU: rough spots from the second real-app day, with native pointer and key input against the
// mock vault.
// - A canvas file card whose note opens with `# <its name>` shows the name once, not its own title
//   and then the H1; a note whose H1 says something else keeps the title.
// - Two PDF embeds on one line: the caret at the line's start, between the two, and at its end has a
//   place (typed keys land there), and only the widget buffer beside it takes room.
// - A PDF embed taken down while its bytes are still being read stays down when they arrive.
// - The first open of a vault with no saved layout and no Welcome.md is an empty tab, not the first
//   note in sorted order.
import { withBrowser, sleep } from './browser.mjs';

const OBJECTS = `1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj
2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj
3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj
4 0 obj<</Length 47>>stream
BT /F1 36 Tf 20 100 Td (HELLO PDF) Tj ET
endstream endobj
5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj
`;
const PDF = `%PDF-1.4\n${OBJECTS}trailer<</Root 1 0 R>>\n%%EOF\n`;

await withBrowser(async ({ send, run, evaluate, press, chord, click, double, move, point, check, open, read }) => {
  const wait = async (fn, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await fn()) return true; await sleep(50); } return false; };
  const type = async text => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      await sleep(15);
    }
    await sleep(150);
  };
  const doc = () => run(() => ws.view.state.doc.toString());

  // ---- canvas file cards
  await open('Same Name.md', '# Same Name\n\nThe body of the card.\n');
  await open('Other Head.md', '# Something else\n\nAnother body.\n');
  await open('Titles.canvas', { nodes: [
    { id: 'same', type: 'file', file: 'Same Name.md', x: 0, y: 0, width: 360, height: 260 },
    { id: 'other', type: 'file', file: 'Other Head.md', x: 420, y: 0, width: 360, height: 260 },
  ], edges: [] }, 300);
  const canvas = await read();
  await click('[aria-label="Reset zoom"]');
  check(await wait(() => run(() => document.querySelectorAll('.canvas-node-file .cm-h1').length === 2)), 'both file cards are painted');
  const card = id => run(id => {
    const el = document.querySelector(`[data-node-id="${id}"]`);
    const content = el.querySelector('.canvas-node-content');
    return {
      title: content.querySelector('.canvas-note-title')?.textContent ?? null,
      h1: content.querySelector('.cm-h1')?.textContent.trim() ?? null,
      first: content.firstElementChild?.textContent.trim() ?? null,
      label: el.querySelector('.canvas-node-title')?.textContent ?? null,
      gap: (() => { const h = content.querySelector('.cm-h1'); return h ? Math.round(h.getBoundingClientRect().top - content.getBoundingClientRect().top) : null; })(),
    };
  }, id);
  let same = await card('same');
  const other = await card('other');
  check(same.title === null && same.h1 === 'Same Name' && same.first === 'Same Name', `a card whose note opens with "# Same Name" shows the name once, as its H1 (${JSON.stringify(same)})`);
  check(same.label === 'Same Name', `the card's label above it still names the note (${same.label})`);
  check(other.title === 'Other Head' && other.h1 === 'Something else', `a card whose H1 says something else keeps its title above the H1 (${JSON.stringify(other)})`);
  check(same.gap <= other.gap, `the H1 starts at the top of the card, no lower than a title would (${same.gap} vs ${other.gap})`);
  // Hover, then a double-click on the H1: the card edits the note; typing changes the H1, and the
  // card, drawn again on Escape, shows the title once the H1 no longer says the name.
  const h1 = await point('[data-node-id="same"] .cm-h1');
  const h1Top = () => run(() => { const card = document.querySelector('[data-node-id="same"]'); return Math.round(card.querySelector('.cm-h1').getBoundingClientRect().top - card.getBoundingClientRect().top); });
  const painted = await h1Top();
  await move(h1);
  await double(h1);
  check(await wait(() => run(() => !!document.activeElement?.closest('[data-node-id="same"] .canvas-note-editor'))), 'a double-click on the H1 edits the note in the card');
  const editing = await h1Top();
  check(Math.abs(editing - painted) <= 1, `the H1 stays where it was when editing starts (${painted} -> ${editing})`);
  check(await run(() => !document.querySelector('[data-node-id="same"] .canvas-note-title')), 'while editing, the card has no title above the H1 either');
  await press('End');
  await type(' plan');
  await press('Escape');
  check(await wait(async () => (await card('same')).title === 'Same Name'), `with the H1 changed to "Same Name plan", the card shows its title again (${JSON.stringify(await card('same'))})`);
  check(await run(async () => { const { api } = await import('/src/api.ts'); return (await api.readNote('Same Name.md')).startsWith('# Same Name plan\n'); }), 'the typed H1 is saved to the note');
  await double(await point('[data-node-id="same"] .cm-h1'));
  check(await wait(() => run(() => !!document.querySelector('[data-node-id="same"] .canvas-note-editor'))), 'a second double-click edits it again');
  await press('End');
  for (let i = 0; i < 5; i++) await press('Backspace');
  await press('Escape');
  check(await wait(async () => (await card('same')).title === null), 'the H1 back to "Same Name": the title goes again');
  check(await wait(async () => (await card('same')).h1 === 'Same Name'), `and the card's H1 reads "Same Name" (${JSON.stringify(await card('same'))})`);
  const after = await read();
  check(after === canvas, `the canvas file is unchanged by editing its card (${after === canvas ? '' : after})`);

  // ---- two PDF embeds on one line
  await run(async pdf => {
    const { api } = await import('/src/api.ts');
    await api.createNote('Doc.pdf', pdf); await api.createNote('Doc2.pdf', pdf); await ws.vault.refreshFiles();
  }, PDF);
  await open('Two PDFs.md', 'intro\n![[Doc.pdf]]![[Doc2.pdf]]\nafter', 250);
  await run(() => ws.setMode('live'));
  check(await wait(() => run(() => document.querySelectorAll('.cm-content .pdf-embed iframe').length === 2)), 'both PDFs are drawn in their viewers');
  const line = () => run(() => {
    const el = [...document.querySelectorAll('.cm-content > .cm-line')][1];
    const kids = [...el.querySelectorAll(':scope > *, :scope > .cm-reading-text > *')].filter(k => !k.matches('.cm-reading-text'));
    const shown = kids.flatMap((k, i) => k.matches('.cm-widgetBuffer') && getComputedStyle(k).display !== 'none' ? [i] : []);
    return { shown, count: kids.length, cls: el.className, height: Math.round(el.getBoundingClientRect().height), head: ws.view.state.selection.main.head };
  });
  const rest = await line();
  const from = 'intro\n'.length, mid = from + '![[Doc.pdf]]'.length, end = mid + '![[Doc2.pdf]]'.length;
  check(rest.shown.length === 0, `with the caret elsewhere, no buffer on the PDF line takes room (${JSON.stringify(rest)})`);
  await run(() => { window.pdfFrames = [...document.querySelectorAll('.cm-content .pdf-embed iframe')]; });
  const sameFrames = () => run(() => { const now = [...document.querySelectorAll('.cm-content .pdf-embed iframe')]; return now.length === 2 && now.every((f, i) => f === window.pdfFrames[i]); });
  await click('.cm-content > .cm-line:first-child');
  await press('End'); await press('ArrowRight'); await sleep(150);
  let at = await line();
  check(at.head === from && at.shown.length === 1 && at.shown[0] === 0, `ArrowRight to the line's start: only the buffer before the first PDF takes room (${JSON.stringify(at)})`);
  check(at.height - rest.height <= 40, `and the line grows by one line at most (${rest.height} -> ${at.height})`);
  await press('End'); await sleep(150);
  at = await line();
  check(at.head === mid && at.shown.join() === '2,3' && at.height - rest.height <= 40, `End from there stops between the two PDFs, and only the buffers between them take room, one line (${JSON.stringify(at)})`);
  check(await sameFrames(), 'the caret at the line\'s start, then between the PDFs: neither PDF is drawn again (same viewer frames, nothing reloaded)');
  await type('Z');
  check(await doc() === 'intro\n![[Doc.pdf]]Z![[Doc2.pdf]]\nafter', `typed between the two PDFs, Z lands there (${JSON.stringify(await doc())})`);
  await chord('z'); await sleep(150);
  check(await doc() === 'intro\n![[Doc.pdf]]![[Doc2.pdf]]\nafter', 'Ctrl+Z takes it out again');
  await run(() => { window.pdfFrames = [...document.querySelectorAll('.cm-content .pdf-embed iframe')]; });
  await click('.cm-content > .cm-line:first-child');
  await press('End'); await press('ArrowRight'); await press('End'); await press('End'); await sleep(150);
  at = await line();
  check(at.head === end && at.shown.length === 1 && at.shown[0] === at.count - 1, `End again: the line's end, and only the buffer after the last PDF takes room (${JSON.stringify(at)})`);
  check(at.height - rest.height <= 40, `and the line grows by one line at most (${rest.height} -> ${at.height})`);
  check(await sameFrames(), 'the caret at the line\'s end: neither PDF is drawn again (same viewer frames, nothing reloaded)');
  await type('W');
  check(await doc() === 'intro\n![[Doc.pdf]]![[Doc2.pdf]]W\nafter', `typed at the line's end, W lands there (${JSON.stringify(await doc())})`);
  await chord('z'); await sleep(150);

  // ---- a PDF embed taken down while its bytes are on their way
  await run(async () => {
    const { api } = await import('/src/api.ts');
    window.fastRead = api.readFileBytes;
    api.readFileBytes = p => new Promise(r => setTimeout(r, 1200)).then(() => window.fastRead(p));
  });
  await open('Slow PDF.md', 'intro\n![[Doc.pdf]]\nend', 250);
  check(await wait(() => run(() => !!document.querySelector('.cm-content .pdf-embed'))), 'the PDF embed is drawn while its bytes are read');
  await run(() => { window.oldPdf = document.querySelector('.cm-content .pdf-embed'); });
  await click('.cm-content > .cm-line:first-child');
  await chord('a'); await press('Backspace'); await sleep(100);
  check(await run(() => !window.oldPdf.isConnected && ws.view.state.doc.length === 0), 'Ctrl+A, Backspace takes the embed down before its bytes arrive');
  await sleep(1800);
  check(await run(() => !window.oldPdf.querySelector('iframe') && !window.oldPdf.classList.contains('is-loaded')), `when they arrive, the taken-down embed gets no viewer (${await run(() => window.oldPdf.outerHTML.slice(0, 160))})`);
  await run(async () => { const { api } = await import('/src/api.ts'); api.readFileBytes = window.fastRead; });

  // ---- the first open of a vault with no saved layout and no Welcome.md
  const origin = await evaluate('location.origin');
  await run(async () => { const { settings } = await import('/src/settings/store.ts'); settings.flush(); });
  await send('Page.navigate', { url: 'about:blank' });
  await sleep(300);
  await send('Storage.clearDataForOrigin', { origin, storageTypes: 'local_storage' });
  await send('Page.navigate', { url: `${origin}/?nowelcome` });
  check(await wait(() => evaluate('!!window.ws && !!document.querySelector(".workspace-leaf, .empty-state")'), 10000), 'the app starts on the vault');
  await sleep(800);
  const first = await run(() => ({
    path: ws.active.path, tabs: ws.groups().flatMap(g => g.tabs).length, notes: ws.vault.notes.length,
    welcome: ws.vault.notes.some(n => n.path === 'Welcome.md'), empty: !!document.querySelector('.empty-state:not([hidden])') && getComputedStyle(document.querySelector('.empty-state')).display !== 'none',
  }));
  check(!first.welcome && first.notes > 3, `the vault has notes and no Welcome.md (${JSON.stringify(first)})`);
  check(first.path === null && first.tabs === 1 && first.empty, `nothing saved and no Welcome.md: one empty tab, not the first note in sorted order (${JSON.stringify(first)})`);
  // The empty tab's actions work with a real click: Go to file, then a note by name.
  const goTo = await run(() => { const el = [...document.querySelectorAll('.empty-state-action')].find(a => a.textContent.includes('Go to file')); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await move(goTo);
  await click(goTo);
  check(await wait(() => run(() => document.activeElement?.matches('.prompt-input'))), '"Go to file" opens the switcher with the focus in it');
  await type('Ideas');
  await press('Enter');
  check(await wait(() => run(() => ws.active.path === 'Ideas.md')), 'and Enter opens the note chosen there');
});
