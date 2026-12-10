// A link to a note that does not exist yet, followed with a real click, creates the note where the
// same link then finds it: percent-decoded as lookup decodes it, "./" and "../" beside the linking
// note, never above the vault folder and never for a folder-only target. A link clicked inside a page
// preview is written in the previewed note: its missing note is created beside that note, and opens
// in the pane the preview came from. Native CDP pointer input against the in-memory mock vault.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

const files = {
  'Jobs/Alpha.md': 'Top line.\n\n[café](./Caf%C3%A9.md) [up](../../Out.md) [up2](%2E%2E/%2E%2E/Out2.md) [[./]] [ada](../Crew/Ada.md) [[Crew/Ivo]] [dots](./..md)\n\nLast line.\n',
  'Crew/Ivo.md': 'Ivo runs the team, see [[./New]] soon, [[./Later]] after and [[./Soon]] next.\n',
  'Jobs/Later.md': 'Later, in Jobs.\n',
  'Jobs/Soon.md': 'Soon, in Jobs.\n',
  'Jobs/Card.md': 'A card in Jobs: [[Crew/Ivo]]\n',
  'Jobs/Board.canvas': JSON.stringify({ nodes: [
    { id: 'card', type: 'file', file: 'Jobs/Card.md', x: 40, y: 40, width: 420, height: 200 },
    { id: 'text', type: 'text', text: 'Ivo: [[Crew/Ivo]]\n\nend', x: 40, y: 300, width: 420, height: 200 },
  ], edges: [] }),
  'Crew/Ada.md': 'Ada keeps the books.\n',
};

await withBrowser(async ({ send, run, click, double, press, move, point, check }) => {
  const wait = async (test, label, ms = 3000) => { for (let t = 0; t < ms; t += 20) { if (await test()) return; await sleep(20); } assert.fail(label); };
  await run(async files => {
    const { api } = await import('/src/api.ts');
    for (const [p, s] of Object.entries(files)) await api.createNote(p, s);
    await ws.vault.refreshFiles(); await ws.vault.refreshLinks();
  }, files);
  const paths = () => run(() => ws.vault.fileRefs().map(f => f.path).sort());
  const before = await paths();
  const link = href => `.cm-content .cm-rendered-link[data-href="${href}"]`;
  const openAlpha = async () => {
    await run(() => ws.open('Jobs/Alpha.md'));
    await wait(() => run(() => ws.active.path === 'Jobs/Alpha.md'), 'Alpha opens');
    await run(() => { ws.setMode('live'); ws.view.dispatch({ selection: { anchor: 0 } }); ws.view.focus(); });
    await wait(() => run(sel => !!document.querySelector(sel), link('./Caf%C3%A9.md')), 'links are drawn');
    await sleep(100);
  };
  const stays = async (href, label) => {
    await openAlpha();
    const sel = link(href);
    check(await run(sel => !!document.querySelector(sel), sel), `${label}: drawn as a link`);
    await click(sel);
    await sleep(500);
    check(await run(() => ws.active.path === 'Jobs/Alpha.md'), `${label}: opens nothing`);
    assert.deepEqual(await paths(), before);
    check(true, `${label}: creates no file`);
  };

  // ---- an encoded Markdown link to a missing note beside this one
  await openAlpha();
  await click(link('./Caf%C3%A9.md'));
  await wait(() => run(() => ws.active.path === 'Jobs/Café.md'), `[café](./Caf%C3%A9.md) creates and opens Jobs/Café.md (${JSON.stringify(await run(() => ws.active.path))})`);
  check(await run(() => !ws.vault.entry('Jobs/Caf%C3%A9.md')), 'clicking [café](./Caf%C3%A9.md) creates Jobs/Café.md, not Jobs/Caf%C3%A9.md');
  check(await run(() => ws.resolve('./Caf%C3%A9.md', 'Jobs/Alpha.md') === 'Jobs/Café.md'), 'and the same link now finds it');
  await openAlpha();
  await click(link('./Caf%C3%A9.md'));
  await wait(() => run(() => ws.active.path === 'Jobs/Café.md'), 'a second click opens it');
  assert.deepEqual((await paths()).filter(p => !before.includes(p)), ['Jobs/Café.md']);
  check(true, 'a second click opens Jobs/Café.md and creates nothing more');
  before.push('Jobs/Café.md'); before.sort();

  // ---- targets that name no note inside the vault
  await stays('../../Out.md', '[up](../../Out.md) above the vault folder');
  await stays('%2E%2E/%2E%2E/Out2.md', '[up2](%2E%2E/%2E%2E/Out2.md), encoded, above the vault folder');
  await stays('./', '[[./]], a folder');

  // ---- a file name of dots and ".md" is a file beside this note, not this note's folder
  await openAlpha();
  await click(link('./..md'));
  await wait(() => run(() => ws.active.path === 'Jobs/..md'), `[dots](./..md) creates and opens Jobs/..md (${JSON.stringify(await run(() => ws.active.path))})`);
  check(await run(() => !ws.vault.entry('Jobs.md') && ws.resolve('./..md', 'Jobs/Alpha.md') === 'Jobs/..md'), '[dots](./..md) creates Jobs/..md, not Jobs.md, and the link then finds it');
  before.push('Jobs/..md'); before.sort();

  // ---- an existing note up and across
  await openAlpha();
  await click(link('../Crew/Ada.md'));
  await wait(() => run(() => ws.active.path === 'Crew/Ada.md'), '[ada](../Crew/Ada.md) opens Crew/Ada.md');
  check(true, '[ada](../Crew/Ada.md) opens the existing Crew/Ada.md');

  // ---- inside a page preview: [[./New]] is written in Crew/Ivo.md
  await openAlpha();
  const ivo = await point(link('Crew/Ivo'));
  await move({ x: 5, y: 900 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...ivo, modifiers: 2 });
  await wait(() => run(() => document.querySelector('.hover-popover')?.textContent.includes('Ivo runs the team')), 'Ctrl+hover previews Crew/Ivo.md', 2000);
  check(true, 'Ctrl+hover on [[Crew/Ivo]] previews Crew/Ivo.md');
  const inner = '.hover-popover [data-href="./New"]';
  await wait(() => run(sel => !!document.querySelector(sel), inner), 'the preview draws [[./New]]');
  await click(inner);
  await wait(() => run(() => ws.active.path?.endsWith('New.md')), 'clicking [[./New]] in the preview opens a note');
  check(await run(() => ws.active.path === 'Crew/New.md' && !ws.vault.entry('Jobs/New.md')), `clicking [[./New]] in the preview of Crew/Ivo.md creates Crew/New.md, beside it (opened ${await run(() => ws.active.path)})`);
  check(await run(() => ws.groups().length === 1 && !document.querySelector('.hover-popover')), 'in the pane the preview came from; the preview closes');

  // ---- the same from canvas cards, in Jobs/Board.canvas, where Jobs/Later.md and Jobs/Soon.md
  // exist beside the canvas and the card's note. A link in a preview of Crew/Ivo.md is still
  // resolved and created from Crew/Ivo.md: [[./Later]] and [[./Soon]] are Crew/Later.md, Crew/Soon.md
  const ctrlHover = async (sel, label) => {
    await wait(() => run(sel => !!document.querySelector(sel), sel), `${label}: the link is drawn`, 5000);
    const at = await point(sel);
    await move({ x: 5, y: 900 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at, modifiers: 2 });
    await wait(() => run(() => document.querySelector('.hover-popover')?.textContent.includes('Ivo runs the team')), `${label}: Ctrl+hover previews Crew/Ivo.md`, 2000);
    check(true, `${label}: Ctrl+hover on [[Crew/Ivo]] previews Crew/Ivo.md`);
  };
  const unchanged = async path => assert.equal(await run(async p => { const { api } = await import('/src/api.ts'); return api.readNote(p); }, path), `${path.slice(5, -3)}, in Jobs.\n`);
  // A note card, drawn.
  await run(() => ws.open('Jobs/Board.canvas'));
  await ctrlHover('[data-node-id="card"] [data-href="Crew/Ivo"]', 'note card');
  await click('.hover-popover [data-href="./Later"]');
  await wait(() => run(() => ws.active.path?.endsWith('Later.md')), 'clicking [[./Later]] in the preview opens a note');
  check(await run(() => ws.active.path === 'Crew/Later.md'), `note card: [[./Later]] in its preview creates and opens Crew/Later.md, not Jobs/Later.md (opened ${await run(() => ws.active.path)})`);
  await unchanged('Jobs/Later.md');
  // A text card being edited: the preview opens through the card's own editor.
  await run(() => ws.open('Jobs/Board.canvas'));
  await wait(() => run(() => !!document.querySelector('[data-node-id="text"] [data-href="Crew/Ivo"]')), 'the text card draws its link', 5000);
  await double('[data-node-id="text"] .canvas-node-content');
  await wait(() => run(() => !!document.querySelector('[data-node-id="text"] .cm-editor.cm-focused')), 'double-click edits the text card');
  await press('End', 2);
  await ctrlHover('[data-node-id="text"] .cm-content [data-href="Crew/Ivo"]', 'text card being edited');
  await click('.hover-popover [data-href="./Soon"]');
  await wait(() => run(() => ws.active.path?.endsWith('Soon.md')), 'clicking [[./Soon]] in the preview opens a note');
  check(await run(() => ws.active.path === 'Crew/Soon.md'), `text card being edited: [[./Soon]] in its preview creates and opens Crew/Soon.md, not Jobs/Soon.md (opened ${await run(() => ws.active.path)})`);
  await unchanged('Jobs/Soon.md');
  check(true, 'Jobs/Later.md and Jobs/Soon.md are unchanged');
});
console.log('test-relative-links: all passed');
