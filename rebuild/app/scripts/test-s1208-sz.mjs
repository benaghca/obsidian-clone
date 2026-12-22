// S1208 SZ: broken daily flows from the sixteenth real-app day, with real input.
// 1. Shift+Tab as the Linux app (WebKitGTK) reports it: key "Unidentified", code "Tab". Ctrl+Shift+Tab goes to the
//    previous tab, and Shift+Tab inside a confirm dialog stays in its own focus ring.
// 2. New folder: its name field survives the file list being drawn again (the watcher reports the new folder just
//    after the rename starts), so the typed name names the folder.
// 3. A block id (`text ^id`) is hidden in Reading view and in a hover preview, as in Obsidian; Live Preview keeps it.
// 4. Ctrl+hover on a note in the file explorer shows its preview.
import { withBrowser, sleep } from './browser.mjs';

const CTRL = 2, SHIFT = 8;

await withBrowser(async ({ send, run, click, move, point, check, press, open }) => {
  const wait = async (fn, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await fn()) return true; await sleep(50); } return false; };
  // WebKitGTK names Shift+Tab "Unidentified" (the ISO_Left_Tab keysym); its code is still Tab.
  const shiftTab = async (modifiers = SHIFT) => {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Unidentified', code: 'Tab', modifiers, windowsVirtualKeyCode: 9 });
    await sleep(80);
  };

  // ---- 1a. Ctrl+Shift+Tab.
  await open('SZ/One.md', '# One\n', 100);
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('SZ/Two.md', '# Two\n'); await api.createNote('SZ/Three.md', '# Three\n');
    await ws.vault.refreshFiles();
    await ws.open('SZ/Two.md', { where: 'tab' }); await ws.open('SZ/Three.md', { where: 'tab' });
  });
  await sleep(200);
  check(await run(() => ws.active?.path) === 'SZ/Three.md', 'three tabs, the last one active');
  await shiftTab(CTRL | SHIFT);
  check(await wait(() => run(() => ws.active?.path === 'SZ/Two.md'), 1000), 'Ctrl+Shift+Tab named "Unidentified" (WebKitGTK) goes to the previous tab');
  await shiftTab(CTRL | SHIFT);
  check(await wait(() => run(() => ws.active?.path === 'SZ/One.md'), 1000), 'and again to the one before');

  // ---- 1b. Shift+Tab in a confirm dialog stays in the dialog, going backwards.
  await run(() => { window.__szConfirm = import('/src/shell/confirm.ts').then(({ confirmDialog }) => confirmDialog({ title: 'Delete', message: 'Delete it?', confirm: 'Delete', warning: true, dontAskAgain: true })); });
  await sleep(200);
  const where = () => run(() => {
    const el = document.activeElement;
    return { inside: !!el?.closest('.modal-container'), what: el?.tagName === 'INPUT' ? 'box' : el?.classList.contains('mod-warning') ? 'yes' : el?.tagName === 'BUTTON' ? 'no' : el?.className ?? '' };
  });
  check((await where()).what === 'yes', 'the dialog opens on its Delete button');
  const ring = [];
  for (let i = 0; i < 4; i++) { await shiftTab(); ring.push(await where()); }
  console.log('Shift+Tab ring', JSON.stringify(ring.map(r => r.what)));
  check(ring.every(r => r.inside) && ring.map(r => r.what).join(',') === 'box,no,yes,box', 'Shift+Tab goes backwards through the dialog (Delete, checkbox, Cancel) and never leaves it');
  await press('Escape');
  await sleep(150);
  check(await run(async () => (await window.__szConfirm).ok === false), 'Escape still cancels the dialog');

  // ---- 2. New folder keeps its name field when the list is drawn again.
  await run(() => grove.run('file-explorer:open'));
  await sleep(150);
  await click('.nav-files [aria-label="New folder"]');
  check(await wait(() => run(() => document.activeElement?.matches('.tree-item-inner[contenteditable="plaintext-only"], .tree-item-inner[contenteditable="true"]')), 1000), 'New folder starts a rename');
  // What the watcher does once the new folder lands on disk: the file list changes again.
  await run(() => ws.vault.changed('files'));
  await sleep(100);
  check(await run(() => !!document.activeElement?.matches('.tree-item-inner[contenteditable="plaintext-only"], .tree-item-inner[contenteditable="true"]')), 'the name field is still there, focused, after the list changes again');
  await send('Input.insertText', { text: 'Fresh SZ' });
  await press('Enter');
  check(await wait(() => run(() => !!ws.vault.entry('Fresh SZ')?.is_dir && !ws.vault.entry('Untitled')), 2000), 'the typed name names the folder');
  check(await wait(() => run(() => !!document.querySelector('.nav-folder-title[data-path="Fresh SZ"]') && !document.querySelector('.tree-item-inner[contenteditable="plaintext-only"]')), 1000), 'the explorer shows it, and the field is closed');
  // A change that came in while the name was typed is drawn once the field closes.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('SZ/Later.md', '# Later\n'); await ws.vault.refreshFiles();
  });
  await run(() => document.querySelector('.nav-folder-title[data-path="SZ"]')?.click());
  check(await wait(() => run(() => !!document.querySelector('.nav-file-title[data-path="SZ/Later.md"]')), 1000), 'the explorer keeps up with later changes');

  // ---- 3. Block ids.
  const SOURCE = '# Questions\n\nWhat is the simplest example? ^simple1\n\n- [ ] Who else knows this well? ^who-2\n\nPlain line with a caret^ in it.\n';
  await open('SZ/Blocks.md', SOURCE, 200);
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('SZ/Links.md', 'See [[Blocks#^simple1]] and [[Blocks]].\n'); await ws.vault.refreshFiles();
  });
  await run(() => ws.setMode('reading'));
  await sleep(300);
  const shown = () => run(() => ws.view.contentDOM.innerText);
  const reading = await shown();
  check(!reading.includes('^simple1') && reading.includes('What is the simplest example?'), 'Reading view hides a paragraph\'s block id and keeps its text');
  check(!reading.includes('^who-2') && reading.includes('Who else knows this well?'), 'Reading view hides a task\'s block id');
  check(reading.includes('caret^ in it'), 'a caret inside a line is text, not an id');
  await run(() => ws.setMode('live'));
  await sleep(300);
  check((await shown()).includes('^simple1'), 'Live Preview still shows the id');
  check(await run(() => ws.view.state.doc.toString()) === SOURCE, 'the file is unchanged');
  await run(async () => { await ws.open('SZ/Links.md'); ws.setMode('reading'); });
  await sleep(300);
  const link = await point('[data-href="Blocks#^simple1"]');
  await move({ x: link.x - 30, y: link.y + 200 });
  await move(link);
  check(await wait(() => run(() => !!document.querySelector('.hover-popover')?.textContent.includes('What is the simplest example?'))), 'the block link\'s hover preview opens');
  check(!(await run(() => document.querySelector('.hover-popover').textContent.includes('^simple1'))), 'the preview hides the block id');
  await press('Escape');
  await run(() => ws.setMode('live'));

  // ---- 4. Ctrl+hover on a note in the file explorer.
  await run(() => grove.run('file-explorer:open'));
  await run(() => document.querySelector('.nav-file-title[data-path="SZ/One.md"]')?.scrollIntoView({ block: 'center' }));
  await sleep(150);
  const row = await point('.nav-file-title[data-path="SZ/One.md"]');
  await move({ x: row.x, y: row.y + 300 });
  await move(row);
  await sleep(450);
  check(await run(() => document.querySelectorAll('.hover-popover').length) === 0, 'a plain hover on an explorer row opens no preview');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: row.x + 1, y: row.y, modifiers: CTRL });
  check(await wait(() => run(() => !!document.querySelector('.hover-popover')?.textContent.includes('One'))), 'Ctrl+hover on an explorer note shows its preview');
  await press('Escape');
  check(await wait(() => run(() => !document.querySelector('.hover-popover'))), 'Escape closes it');
});
