// S1208 SZ: broken daily flows from the sixteenth real-app day, with real input.
// 1. Shift+Tab as the Linux app (WebKitGTK) reports it: key "Unidentified", code "Tab". Ctrl+Shift+Tab goes to the
//    previous tab, and Shift+Tab inside a confirm dialog stays in its own focus ring.
// 2. New folder: its name field survives the file list being drawn again (the watcher reports the new folder just
//    after the rename starts), so the typed name names the folder.
//    A name that is refused does not freeze the list or stop the next New folder (review r1).
//    A press on another row while the list waits to be drawn still opens or drags that row (review r2).
// 3. A block id (`text ^id`, or on its own line under a block) is hidden in Reading view and in a hover preview, as in Obsidian; Live Preview keeps it.
// 4. Ctrl+hover on a note in the file explorer shows its preview: that file's, also when its name holds a "#".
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

  // ---- 2b. A change while a name is typed, then Escape: the row being renamed is still there, and so is the change.
  const FIELD = '.nav-files-container .tree-item-inner[contenteditable="plaintext-only"]';
  const addFile = path => run(async path => { const { api } = await import('/src/api.ts'); await api.createNote(path, '# Added\n'); await ws.vault.refreshFiles(); }, path);
  const has = path => run(path => !!document.querySelector(`.nav-files-container [data-path="${path}"]`), path);
  const field = () => run(sel => { const el = document.querySelector(sel); return el && { path: el.closest('[data-path]').dataset.path, text: el.textContent, focused: document.activeElement === el, error: el.parentElement.querySelector('.rename-error')?.textContent ?? '' }; }, FIELD);
  await run(() => { document.querySelector('.nav-files-container').scrollTop = 0; });
  await click('.nav-files [aria-label="New folder"]');
  check(await wait(async () => (await field())?.focused), 'New folder again: its name field has the keyboard');
  await send('Input.insertText', { text: 'Half a na' });
  await addFile('AAA during.md');
  const during = await field();
  check(during?.focused && during.text === 'Half a na' && during.path === 'Untitled', 'a new file during the typing leaves the field, its text and the keyboard');
  await press('Escape');
  check(await wait(async () => !(await field()) && await has('AAA during.md') && await has('Untitled')), 'Escape: the folder keeps its path, and the new file is in the list with no other change');

  // ---- 2c. A refused name left open (a sibling's name, then a click elsewhere).
  await click('.nav-files [aria-label="New folder"]');
  check(await wait(async () => (await field())?.path === 'Untitled 1'), 'a third New folder starts its rename');
  await send('Input.insertText', { text: 'Fresh SZ' });
  await click('.cm-content');
  check(await wait(async () => { const f = await field(); return f && !f.focused && f.error; }), 'a name already taken is refused, with its error, when the field loses the keyboard');
  await addFile('AAB after.md');
  check(await wait(() => has('AAB after.md'), 1500), 'a new file is shown while the refused name is open');
  const kept = await field();
  check(kept?.path === 'Untitled 1' && kept.text === 'Fresh SZ' && !!kept.error, 'the refused draft and its error are still on their row');
  await click('.nav-files [aria-label="New folder"]');
  check(await wait(async () => { const f = await field(); return f?.path === 'Untitled 2' && f.focused; }), 'New folder then starts a rename on the new folder, with the keyboard');
  check(await run(sel => document.querySelectorAll(sel).length === 1 && !document.querySelector('.rename-error'), FIELD), 'the refused rename is closed: one field, no error left');
  await send('Input.insertText', { text: 'After refusal' });
  await press('Enter');
  check(await wait(async () => await has('After refusal') && await has('Untitled 1') && !(await has('Untitled 2'))), 'and its typed name names it; the refused folder keeps its old name');

  // The Rename menu item does the same: a refused name open on one row, then Rename on another.
  const renameRow = async path => {
    await click(`.nav-files-container [data-path="${path}"]`, 'right');
    const item = await run(() => { const r = [...document.querySelectorAll('.menu-item')].find(el => /^Rename/.test(el.querySelector('.menu-item-title')?.textContent ?? ''))?.getBoundingClientRect(); return r && { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await click(item);
  };
  await renameRow('Untitled');
  check(await wait(async () => { const f = await field(); return f?.path === 'Untitled' && f.focused; }, 1500), 'Rename in the row menu opens the name field');
  await send('Input.insertText', { text: 'Fresh SZ' });
  await click('.cm-content');
  await wait(async () => (await field())?.error);
  await renameRow('Untitled 1');
  check(await wait(async () => { const f = await field(); return f?.path === 'Untitled 1' && f.focused && !f.error; }, 1500), 'after a refused name, Rename on another row opens its field');
  await press('Escape');
  check(await wait(async () => !(await field()) && await has('Untitled') && await has('Untitled 1')), 'and both rows keep their names');

  // Two refused blurs in one edit: a change that waited is drawn at each.
  await renameRow('Untitled 1');
  await wait(async () => (await field())?.focused);
  await send('Input.insertText', { text: 'Fresh SZ' });
  for (const file of ['AAB refused 1.md', 'AAB refused 2.md']) {
    await click(FIELD);
    await addFile(file);
    const waited = (await field())?.focused && !(await has(file));
    await click('.cm-content');
    check(waited && await wait(async () => await has(file) && !!(await field())?.error, 1500), `a change that waited is drawn when the refused name loses the keyboard (${file})`);
  }
  await click(FIELD);
  await press('Escape');
  await wait(async () => !(await field()));

  // Rename and Escape again and again on one row leaves nothing listening on it.
  await run(() => {
    const label = document.querySelector('.nav-files-container [data-path="Untitled 1"] .tree-item-inner'), on = new Set();
    window.__szLabel = { label, on };
    label.addEventListener = function (type, fn, more) { if (type === 'blur') on.add(fn); return EventTarget.prototype.addEventListener.call(this, type, fn, more); };
    label.removeEventListener = function (type, fn, more) { if (type === 'blur') on.delete(fn); return EventTarget.prototype.removeEventListener.call(this, type, fn, more); };
  });
  let listening = 0;
  for (let i = 0; i < 3; i++) {
    await renameRow('Untitled 1');
    await wait(async () => (await field())?.focused);
    listening = Math.max(listening, await run(() => window.__szLabel.on.size));
    await press('Escape');
    await wait(async () => !(await field()));
  }
  check(listening === 2 && await run(() => window.__szLabel.label.isConnected && window.__szLabel.on.size === 0), 'three renames ended with Escape leave no blur listener on the row');

  // ---- 2d. The list changed while a name field had the keyboard: the next press on a row is not lost.
  const ROW = path => `.nav-files-container .tree-item-self[data-path="${path}"]`;
  const mouse = (type, p, more = {}) => send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1, ...more });
  const rowPoint = async path => { await run(sel => document.querySelector(sel).scrollIntoView({ block: 'nearest' }), ROW(path)); await sleep(60); return point(ROW(path)); };
  // New folder, `text` typed as its name (or the default kept), and a file the tree has yet to show.
  let made = 0;
  const waiting = async (text = '') => {
    await click('.nav-files [aria-label="New folder"]');
    await wait(async () => (await field())?.focused);
    if (text) await send('Input.insertText', { text });
    const file = `AAC waiting ${++made}.md`;
    await addFile(file);
    check((await field())?.focused && !(await has(file)), `the list waits for the name field (${file})`);
    return file;
  };
  // Press and release with real time between them, as a hand does.
  const slowClick = async (path, button = 'left') => {
    const p = await rowPoint(path);
    await move(p);
    await mouse('mousePressed', p, { button }); await sleep(120); await mouse('mouseReleased', p, { button });
  };
  const dragSteps = async (from, to) => {
    for (let i = 1; i <= 8; i++) { await mouse('mouseMoved', { x: from.x + (to.x - from.x) * i / 8, y: from.y + (to.y - from.y) * i / 8 }, { buttons: 1 }); await sleep(20); }
    await sleep(40);
  };
  const noDrag = () => run(() => !document.querySelector('.drag-ghost, .is-being-dragged, .is-being-dragged-over') && !document.body.classList.contains('is-grabbing'));
  const isFile = path => run(path => !!ws.vault.entry(path), path);
  await run(async () => { const { api } = await import('/src/api.ts'); await api.createFolder('AA box'); await api.createNote('AA box/Inside.md', '# Inside\n'); await ws.vault.refreshFiles(); });

  let late = await waiting();
  await slowClick('AAA during.md');
  check(await wait(() => run(() => ws.active.path === 'AAA during.md'), 1500), 'one click on a file opens it, from an open name field with a redraw waiting');
  check(await wait(async () => !(await field()) && await has(late), 1500), 'and the waiting change is drawn after the click');

  late = await waiting();
  await slowClick('AAB after.md', 'middle');
  check(await wait(() => run(() => ws.active.path === 'AAB after.md'), 1500), 'a middle click opens it in a tab');

  late = await waiting('AA named');
  await slowClick('AA box');
  check(await wait(async () => await has('AA box/Inside.md') && await has('AA named') && await has(late), 1500), 'one click on a folder opens it, and the typed name is kept');

  // The renamed folder's own file: its path changes during the press.
  if (!(await has('AA box/Inside.md'))) await click(ROW('AA box'));
  await renameRow('AA box');
  await wait(async () => (await field())?.focused);
  await send('Input.insertText', { text: 'AA crate' });
  await slowClick('AA box/Inside.md');
  check(await wait(() => run(() => ws.active.path === 'AA crate/Inside.md'), 1500), 'a click on a file whose folder is renamed by that press opens it at its new path');
  check(!(await isFile('AA box/Inside.md')) && await isFile('AA crate/Inside.md'), 'and leaves no file at the old one');

  // A drag, onto the folder that press just named.
  late = await waiting('AA target');
  let from = await rowPoint('AAA during.md');
  await move(from);
  await mouse('mousePressed', from); await sleep(120);
  await dragSteps(from, { x: from.x + 12, y: from.y });
  check(await run(sel => !!document.querySelector('.drag-ghost') && document.querySelectorAll('.is-being-dragged').length === 1 && document.querySelector(sel).classList.contains('is-being-dragged'), ROW('AAA during.md')), 'a press and drag on a file starts the drag, from an open name field with a redraw waiting');
  check(await has(late) && await has('AA target'), 'the waiting change and the new name are drawn as the drag starts');
  // The list changes again during the drag, which goes on over the new rows.
  await addFile('AAA above.md');
  check(await has('AAA above.md') && await run(() => !!document.querySelector('.drag-ghost') && document.querySelectorAll('.is-being-dragged').length === 1), 'a change during the drag is drawn and the drag goes on');
  let to = await point(ROW('AA target'));
  await dragSteps({ x: from.x + 12, y: from.y }, to);
  check(await run(() => document.querySelector('.is-being-dragged-over > [data-path]')?.dataset.path === 'AA target'), 'the folder under the pointer is the drop target');
  await mouse('mouseReleased', to);
  check(await wait(async () => await isFile('AA target/AAA during.md') && !(await isFile('AAA during.md')), 1500), 'dropping moves the file into it');
  check(await noDrag(), 'nothing of the drag is left');

  // A dragged file deleted meanwhile ends the drag.
  from = await rowPoint('AAA above.md');
  await move(from);
  await mouse('mousePressed', from);
  await dragSteps(from, await point(ROW('AA target')));
  await run(async () => { const { api } = await import('/src/api.ts'); await api.deletePath('AAA above.md'); await ws.vault.refreshFiles(); });
  await sleep(60);
  check(await noDrag() && !(await has('AAA above.md')), 'a dragged file that is deleted ends the drag');
  await mouse('mouseReleased', from);
  await sleep(100);

  // ---- 3. Block ids.
  const SOURCE = '# Questions\n\nWhat is the simplest example? ^simple1\n\n- [ ] Who else knows this well? ^who-2\n\nPlain line with a caret^ in it.\n';
  const OTHER = '# Title here ^head-1\n\nBefore.\n\n```\ncode ^notid\n```\n\n^fence1\n\nAfter the fence.\n';
  await open('SZ/Other ids.md', OTHER, 200);
  await run(() => ws.setMode('reading'));
  await sleep(300);
  const other = await run(() => {
    const line = text => [...ws.view.contentDOM.querySelectorAll('.cm-line')].find(l => l.textContent.includes(text));
    const code = [...ws.view.contentDOM.querySelectorAll('.cm-codeblock')].at(-1), after = line('After the fence.');
    return { text: ws.view.contentDOM.innerText, gap: after.getBoundingClientRect().top - code.getBoundingClientRect().bottom };
  });
  console.log('gap under the fence', other.gap);
  check(other.text.includes('Title here') && !other.text.includes('^head-1'), 'Reading view hides a heading\'s block id');
  check(!other.text.includes('^fence1') && other.text.includes('code ^notid'), 'and one on its own line under a code block, but not text inside the code');
  check(Math.abs(other.gap - 16) <= 2, 'the id\'s line takes no room: one ordinary gap between the blocks');
  await run(() => ws.setMode('live'));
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

  // A "#" in a file's name is part of its path, not an anchor.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('SZ/Project.md', 'The plain project.\n'); await api.createNote('SZ/Project#2.md', 'The second project.\n\n## Part\n\nSee [[#Part]].\n');
    await ws.vault.refreshFiles();
  });
  const preview = async (sel, dx = 0) => {
    await run(sel => document.querySelector(sel).scrollIntoView({ block: 'center' }), sel);
    await sleep(100);
    const p = await point(sel);
    await move({ x: p.x, y: p.y + 150 });
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: p.x + 1 + dx, y: p.y, modifiers: CTRL });
    await wait(() => run(() => !!document.querySelector('.hover-popover .cm-line, .hover-popover [data-line]')), 2000);
    return run(() => document.querySelector('.hover-popover')?.textContent ?? '');
  };
  for (const [path, body, not] of [['SZ/Project.md', 'The plain project.', 'second'], ['SZ/Project#2.md', 'The second project.', 'plain']]) {
    const text = await preview(`.nav-file-title[data-path="${path}"]`);
    check(text.includes(body) && !text.includes(not), `Ctrl+hover on ${path} previews that file`);
    await run(async () => { await ws.open('SZ/One.md'); });
    await preview(`.nav-file-title[data-path="${path}"]`, 1);
    await click('.hover-popover .markdown-embed-link');
    check(await wait(() => run(path => ws.active.path === path, path)), `the preview's open button opens ${path}`);
    check(await run(() => !ws.vault.entry('2.md') && !document.querySelector('.hover-popover')), 'no other note is made, and the preview closes');
  }
  await run(async () => { await ws.open('SZ/One.md'); });
  await preview('.nav-file-title[data-path="SZ/Project#2.md"]');
  await click('.hover-popover [data-href="#Part"]');
  check(await wait(() => run(() => ws.active.path === 'SZ/Project#2.md' && ws.view.state.doc.lineAt(ws.view.state.selection.main.head).text === '## Part')), 'a heading link inside that preview opens the same file at the heading');
  // Search results name files the same way.
  await run(async () => { await ws.open('SZ/One.md'); grove.run('global-search:open'); });
  await click('input[aria-label=Search]');
  await send('Input.insertText', { text: 'second project' });
  const HIT = '.search-view [data-preview-path="SZ/Project#2.md"].search-result-file-match';
  check(await wait(() => run(sel => !!document.querySelector(sel), HIT)), 'search finds the second project');
  check((await preview(HIT)).includes('The second project.'), 'and Ctrl+hover on the result previews that file');
  // A click elsewhere closes the preview.
  await click('.cm-content');
  check(await wait(() => run(() => !document.querySelector('.hover-popover'))), 'a click outside the preview closes it');
});
