// A link to a note that does not exist yet, followed with a real click, creates the note where the
// same link then finds it: percent-decoded as lookup decodes it, "./" and "../" beside the linking
// note, never above the vault folder and never for a folder-only target. A link clicked inside a page
// preview is written in the previewed note: its missing note is created beside that note, and opens
// in the pane the preview came from. Native CDP pointer input against the in-memory mock vault.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

const files = {
  'Jobs/Alpha.md': 'Top line.\n\n[café](./Caf%C3%A9.md) [up](../../Out.md) [up2](%2E%2E/%2E%2E/Out2.md) [[./]] [ada](../Crew/Ada.md) [[Crew/Ivo]]\n\nLast line.\n',
  'Crew/Ivo.md': 'Ivo runs the team, see [[./New]] soon.\n',
  'Crew/Ada.md': 'Ada keeps the books.\n',
};

await withBrowser(async ({ send, run, click, move, point, check }) => {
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
});
console.log('test-relative-links: all passed');
