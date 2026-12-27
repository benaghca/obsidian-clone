// S1208 TK: where the merged rounds meet. Real clicks and keys in headless Chromium.
//
// 1. F2 with a folder selected renames that folder. F2 in the open note still renames its title.
// 2. The properties menu's Paste reads another program's YAML. WebKitGTK refuses the page clipboard.
// 3. Enter in Reading view does not split a list or a quote.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, click, check }) => {
  const until = async (test, tries = 40) => { for (let i = 0; i < tries; i++) { if (await test()) return true; await sleep(50); } return false; };
  const doc = () => run(() => ws.view.state.doc.toString());
  const make = (files) => run(async (files) => {
    const { api } = await import('/src/api.ts');
    for (const [path, text] of Object.entries(files)) {
      if (text === null) await api.createFolder(path);
      else await api.createNote(path, text);
    }
    await ws.vault.refreshFiles();
  }, files);
  const copied = (clip) => run(async (clip) => {
    const refuse = () => Promise.reject(new DOMException('The request is not allowed by the user agent or the platform in the current context.', 'NotAllowedError'));
    navigator.clipboard.readText = refuse;
    navigator.clipboard.read = refuse;
    (await import('/src/mock/backend.ts')).setMockSystemClipboard(clip);
  }, clip);
  const pick = async (title) => {
    const at = await run((title) => {
      const item = [...document.querySelectorAll('.menu .menu-item')].find((el) => (el.querySelector('.menu-item-title') ?? el).textContent.trim() === title);
      if (!item) return null;
      const r = item.getBoundingClientRect();
      return { x: r.x + Math.min(24, r.width / 2), y: r.y + r.height / 2 };
    }, title);
    check(!!at, `menu has ${title}`);
    if (at) await click(at);
  };
  const row = (path) => run((path) => {
    const el = document.querySelector(`.nav-files-container [data-path="${path}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + 40, y: r.y + r.height / 2 };
  }, path);

  await make({ TK: null, 'TK/Note.md': '---\ntitle: One\n---\n- item\n\n> a quote\n\nBody\n' });
  await run(() => ws.open('TK/Note.md'));
  check(await until(() => run(() => ws.active.path === 'TK/Note.md')), 'the note is open');
  await sleep(200);

  const folder = await row('TK');
  check(!!folder, 'the folder is in the file list');
  if (folder) await click(folder);
  await sleep(100);
  await press('F2');
  const renaming = await until(() => run(() => {
    const el = document.activeElement;
    return !!el?.isContentEditable && el.closest('[data-path]')?.dataset.path === 'TK';
  }));
  check(renaming, 'F2 on the folder renames the folder');
  check(await run(() => !document.activeElement?.classList.contains('inline-title')), 'and not the open note\'s title');
  await press('Escape');
  await sleep(100);

  const file = await row('TK/Note.md');
  check(!!file, 'the note is in the file list');
  if (file) await click(file);
  await sleep(200);
  await run(() => ws.view.focus());
  await press('F2');
  check(await until(() => run(() => document.activeElement?.classList.contains('inline-title'))), 'F2 in the note renames its title');
  await press('Escape');

  await copied({ text: 'tags:\n  - a\nstatus: open\n' });
  const icon = await run(() => {
    const el = document.querySelector('.properties-rows .property-icon');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  check(!!icon, 'the property icon is there');
  if (icon) await click(icon);
  await sleep(150);
  await pick('Paste');
  await sleep(200);
  const pasted = await doc();
  check(pasted.includes('tags:') && pasted.includes('status: open') && pasted.includes('Body'), `Paste adds the other program's properties (${JSON.stringify(pasted)})`);

  await press('e', 2);
  check(await until(() => run(() => ws.active.mode === 'reading')), 'Reading view is on');
  const before = await doc();
  await press('Enter');
  await sleep(150);
  check((await doc()) === before, 'Enter in Reading view leaves the list and the quote');
});
