// S1208 OB: open a vanilla Obsidian vault and it just works. Two fixture
// vaults, written here from Obsidian's documented formats under
// /tmp/grove-s1208-ob-*, are loaded into the mock backend (notes as notes,
// .obsidian files as the mock's .obsidian folder). Then, with real clicks and
// keys: today's daily note from the ribbon and from the vault's own Obsidian
// hotkey, a new note, a pasted image, a setting changed in Settings, a
// bookmark from the file menu (which must open at once, no animation), a
// tab's hover-only close button, a drag into a folder (the bookmark follows)
// and a rename from the menu (links update without asking, as the vault's
// alwaysUpdateLinks says). Each file must land where Obsidian would put it,
// the changed settings must be in Obsidian's files with every key Grove
// doesn't know kept, and every .obsidian file Grove didn't change must keep
// its bytes. Each run makes its own /tmp/grove-s1208-ob-XXXXXX folder and
// removes only that one.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { withBrowser, sleep } from './browser.mjs';

const pad = n => String(n).padStart(2, '0');
const now = new Date();
const iso = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
const dmy = `${pad(now.getDate())}-${pad(now.getMonth() + 1)}-${now.getFullYear()}`;
const json = value => JSON.stringify(value, null, 2); // Obsidian's layout: two spaces, no newline at the end
const scratch = await mkdtemp('/tmp/grove-s1208-ob-');

// Vault A: daily notes in "10 - Timestamps" from a template, new notes in Inbox, attachments in "00 - System/Attachments".
const VAULT_A = {
  root: join(scratch, 'vault-a'),
  notes: {
    '00 - System/Templates/Daily.md': '---\ntype: daily\ncreated: {{date}}\n---\n# {{title}}\n\n## Log\n- \n',
    'Inbox/Welcome.md': 'Start here. See [[Grove]].\n',
    '10 - Timestamps/2026-12-01.md': '# 2026-12-01\n',
    'Projects/Grove.md': 'A project.\n',
  },
  obsidian: {
    'app.json': json({ promptDelete: false, newFileLocation: 'folder', newFileFolderPath: 'Inbox', attachmentFolderPath: '00 - System/Attachments', alwaysUpdateLinks: true, readableLineLength: true, spellcheck: false, vimMode: false, showUnsupportedFiles: false, pdfExportSettings: { pageSize: 'Letter', landscape: false, margin: '0', downscalePercent: 100 } }),
    'appearance.json': json({ accentColor: '#e0457b', theme: 'obsidian', baseFontSize: 17, cssTheme: '', enabledCssSnippets: [] }),
    'core-plugins.json': json({ 'file-explorer': true, 'global-search': true, switcher: true, graph: true, backlink: true, canvas: true, 'outgoing-link': true, 'tag-pane': true, 'page-preview': true, 'daily-notes': true, templates: true, 'note-composer': true, 'command-palette': true, 'slash-command': false, 'editor-status': true, bookmarks: true, 'markdown-importer': false, 'zk-prefixer': false, 'random-note': false, outline: true, 'word-count': true, slides: false, 'audio-recorder': false, workspaces: false, 'file-recovery': true, publish: false, sync: true, properties: true, bases: true }),
    'daily-notes.json': json({ folder: '10 - Timestamps', template: '00 - System/Templates/Daily', autorun: false }),
    'templates.json': json({ folder: '00 - System/Templates' }),
    'hotkeys.json': json({ 'daily-notes': [{ modifiers: ['Alt'], key: 'D' }] }),
    'bookmarks.json': json({ items: [{ type: 'group', ctime: 1733600000000, title: 'Work', items: [{ type: 'file', ctime: 1733600000001, path: 'Projects/Grove.md' }] }, { type: 'search', ctime: 1733600000002, query: 'tag:#todo' }] }),
    'graph.json': json({ 'collapse-filter': true, search: '', showTags: false, showAttachments: false, hideUnresolved: false, showOrphans: true, 'collapse-color-groups': true, colorGroups: [], 'collapse-display': true, showArrow: false, textFadeMultiplier: 0, nodeSizeMultiplier: 1, lineSizeMultiplier: 1, 'collapse-forces': true, centerStrength: 0.518713248970312, repelStrength: 10, linkStrength: 1, linkDistance: 250, scale: 1, close: true }),
    'workspace.json': json({ main: { id: 'a1', type: 'split', children: [], direction: 'vertical' }, active: 'a1', lastOpenFiles: ['Inbox/Welcome.md'] }),
    'types.json': json({ types: { aliases: 'aliases', cssclasses: 'multitext', tags: 'tags' } }),
  },
};

// Vault B: Inbox, Daily, People, Notes, Templates and Attachments; Markdown links, relative paths;
// core-plugins.json in Obsidian's older list form (graph off); a day-first daily note format.
const VAULT_B = {
  root: join(scratch, 'vault-b'),
  notes: {
    'Templates/Daily.md': '# {{date:dddd D MMMM}}\n\n- [ ] \n',
    'Templates/Person.md': '---\ntags: [person]\n---\n',
    'People/Ada Lovelace.md': '---\ntags: [person]\n---\nMathematician.\n',
    'Notes/Reading list.md': '- [[Ada Lovelace]]\n',
    'Inbox/Scratch.md': 'scratch\n',
    'Daily/01-12-2026.md': '# 1 December\n',
  },
  obsidian: {
    'app.json': json({ newFileLocation: 'folder', newFileFolderPath: 'Inbox', attachmentFolderPath: 'Attachments', useMarkdownLinks: true, newLinkFormat: 'relative', alwaysUpdateLinks: true, defaultViewMode: 'source', livePreview: true }),
    'appearance.json': json({ theme: 'moonstone', accentColor: '', baseFontSize: 16 }),
    'core-plugins.json': json(['file-explorer', 'global-search', 'switcher', 'backlink', 'outgoing-link', 'tag-pane', 'page-preview', 'daily-notes', 'templates', 'command-palette', 'editor-status', 'bookmarks', 'outline', 'word-count', 'file-recovery', 'properties']),
    'daily-notes.json': json({ folder: 'Daily', format: 'DD-MM-YYYY', template: 'Templates/Daily' }),
    'templates.json': json({ folder: 'Templates', dateFormat: 'YYYY-MM-DD', timeFormat: 'HH:mm' }),
  },
};

/** Write a fixture vault to disk, as files a vanilla Obsidian would hold, and read it back. */
async function fixture(vault) {
  for (const [path, text] of Object.entries(vault.notes)) {
    await mkdir(dirname(join(vault.root, path)), { recursive: true });
    await writeFile(join(vault.root, path), text);
  }
  await mkdir(join(vault.root, '.obsidian'), { recursive: true });
  for (const [name, text] of Object.entries(vault.obsidian)) await writeFile(join(vault.root, '.obsidian', name), text);
  const notes = {}, obsidian = {};
  const walk = async dir => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) { if (entry.name !== '.obsidian') await walk(full); }
      else notes[relative(vault.root, full)] = await readFile(full, 'utf8');
    }
  };
  await walk(vault.root);
  for (const name of await readdir(join(vault.root, '.obsidian'))) obsidian[name] = await readFile(join(vault.root, '.obsidian', name), 'utf8');
  return { root: vault.root, notes, obsidian };
}

const timings = {};
// The scratch folder goes whatever happens, a failed check included.
try {
const vaultA = await fixture(VAULT_A);
const vaultB = await fixture(VAULT_B);

await withBrowser(async ({ run, send, click, key, press, chord, move, check }) => {
  await send('Browser.grantPermissions', { permissions: ['clipboardReadWrite', 'clipboardSanitizedWrite'] });
  const until = async (fn, label, tries = 60) => {
    let last;
    for (let i = 0; i < tries; i++) { last = await fn(); if (last) return last; await sleep(50); }
    assert.fail(`${label}: ${JSON.stringify(last)}`);
  };
  const obsidianFiles = () => run(() => Object.fromEntries(Object.keys(localStorage).filter(k => k.startsWith('grove.mock.obsidian:')).map(k => [k.slice('grove.mock.obsidian:'.length), localStorage.getItem(k)])));
  const groveFiles = () => run(() => Object.keys(localStorage).filter(k => k.startsWith('grove.mock.config:')).map(k => k.slice('grove.mock.config:'.length)).sort());
  const paths = () => run(() => ws.vault.files.filter(f => !f.is_dir).map(f => f.path).sort());

  /** Open a fixture vault: its .obsidian files in the mock's .obsidian folder, a fresh .grove, then its notes. */
  const openVault = async vault => {
    await run((root, obsidian) => {
      for (const key of Object.keys(localStorage)) if (key.startsWith('grove.mock.')) localStorage.removeItem(key);
      for (const [name, text] of Object.entries(obsidian)) localStorage.setItem('grove.mock.obsidian:' + name, text);
      sessionStorage.setItem('grove.mock.openVault', JSON.stringify({ path: root }));
      window.__stale = true;
      location.reload();
    }, vault.root, vault.obsidian);
    await sleep(300);
    await until(() => run(() => !window.__stale && !!window.ws?.vault?.path).catch(() => false), 'the vault opened');
    await run(async notes => {
      const { api } = await import('/src/api.ts');
      for (const [path, text] of Object.entries(notes)) await api.createNote(path, text);
      await ws.vault.refreshFiles();
    }, vault.notes);
    await sleep(200);
  };

  // ----- Vault A -----
  await openVault(vaultA);
  check(await run(() => ws.vault.path) === vaultA.root, 'vault A is open');
  const live = await run(() => ({
    obsidian: settings.obsidian,
    daily: settings.get('daily-notes.json'),
    app: settings.get('app.json'),
    look: settings.get('appearance.json'),
    theme: document.documentElement.classList.contains('theme-dark'),
    hotkey: settings.hotkeys['daily-notes'],
  }));
  check(live.obsidian && live.daily.folder === '10 - Timestamps' && live.daily.template === '00 - System/Templates/Daily', "Obsidian's daily-note folder and template are picked up with no setup");
  check(live.app.newFileLocation === 'folder' && live.app.newFileFolderPath === 'Inbox' && live.app.attachmentFolderPath === '00 - System/Attachments' && !live.app.spellcheck, "Obsidian's new-note folder, attachment folder and spellcheck are picked up");
  check(live.look.theme === 'dark' && live.look.accentColor === '#e0457b' && live.look.baseFontSize === 17 && live.theme, "Obsidian's dark theme, accent and font size apply");
  check(await run(() => getComputedStyle(document.documentElement).getPropertyValue('--font-text-size').trim()) === '17px', 'the font size is on the page');
  check(JSON.stringify(live.hotkey) === JSON.stringify([{ modifiers: ['Alt'], key: 'D' }]), "the vault's Obsidian hotkey for the daily note is loaded");
  assert.deepEqual(await obsidianFiles(), vaultA.obsidian);
  assert.deepEqual(await groveFiles(), []);
  check(true, 'opening the vault writes nothing to .obsidian or .grove');

  // Today's daily note from the ribbon: the folder, the format, the template.
  const ribbon = ".side-dock-ribbon-action[aria-label=\"Open today's daily note\"]";
  await move(await run(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, ribbon));
  const t0 = Date.now();
  await click(ribbon);
  const dailyPath = `10 - Timestamps/${iso}.md`;
  await until(() => run(p => ws.active.path === p && ws.view.state.doc.length > 0, dailyPath), 'the daily note opened');
  timings.dailyRibbonMs = Date.now() - t0;
  const dailyText = await run(() => ws.view.state.doc.toString());
  assert.equal(dailyText, `---\ntype: daily\ncreated: ${iso}\n---\n# ${iso}\n\n## Log\n- \n`);
  check(true, `the ribbon opens today's daily note in "10 - Timestamps" with the template applied (${timings.dailyRibbonMs} ms)`);

  // The same note again from the vault's own Obsidian hotkey (Alt+D), after switching away.
  await run(() => ws.open('Inbox/Welcome.md'));
  await until(() => run(() => ws.active.path === 'Inbox/Welcome.md'), 'switched away');
  await run(() => ws.view.focus());
  await key('Alt', 1); await press('d', 1); await key('Alt', 0, 'keyUp');
  await until(() => run(p => ws.active.path === p, dailyPath), "Alt+D opened today's note");
  check((await paths()).filter(p => p.startsWith('10 - Timestamps/')).length === 2, "Alt+D (the vault's Obsidian hotkey) opens the same daily note, no duplicate");

  // A new note from the file explorer's New note button lands in Inbox.
  await click('.nav-buttons-container [aria-label="New note"]');
  const newNote = await until(() => run(() => (ws.active.path?.startsWith('Inbox/') ? ws.active.path : null)), 'the new note opened').catch(async err => {
    console.log('STATE', JSON.stringify(await run(() => {
      const b = document.querySelector('.nav-buttons-container [aria-label="New note"]');
      const r = b?.getBoundingClientRect();
      return { active: ws.active.path, files: ws.vault.files.map(f => f.path), btn: !!b, rect: r && [r.x, r.y, r.width, r.height], top: r && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.outerHTML.slice(0, 200), app: settings.get('app.json').newFileLocation };
    })));
    throw err;
  });
  check(newNote === 'Inbox/Untitled.md', `New note creates ${newNote} in the vault's Obsidian new-note folder`);
  // Type a line with real keys, then paste an image.
  await press('Enter');
  await sleep(100);
  for (const ch of 'Photo:') for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: ch, text: type === 'keyDown' ? ch : undefined });
  await press('Enter');
  await run(() => navigator.clipboard.writeText(''));
  await run(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 2; canvas.height = 1;
    const g = canvas.getContext('2d'); g.fillStyle = '#ff0000'; g.fillRect(0, 0, 2, 1);
    const png = new Uint8Array(await (await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))).arrayBuffer());
    const head = new TextEncoder().encode('image/png\n');
    const packed = new Uint8Array(head.length + png.length); packed.set(head); packed.set(png, head.length);
    (await import('/src/mock/backend.ts')).setMockClipboardImage(packed);
  });
  await chord('v');
  const pasted = await until(async () => {
    const body = await run(() => ws.view.state.doc.toString());
    const m = body.match(/!\[\[(Pasted image \d{14}\.png)\]\]/);
    return m ? { body, name: m[1] } : null;
  }, 'the pasted image is embedded');
  check(pasted.body.includes('Photo:'), 'typed text is in the new note');
  await until(async () => (await paths()).includes(`00 - System/Attachments/${pasted.name}`), 'the image file landed');
  check(true, `the pasted image lands in "00 - System/Attachments" and is embedded as ![[${pasted.name}]]`);

  // Settings → Editor → Readable line length, with real clicks: written to .obsidian/app.json.
  await chord(',');
  await until(() => run(() => !!document.querySelector('[data-setting-id="editor"]')), 'Settings opened', 40);
  await click('[data-setting-id="editor"]');
  await run(() => document.querySelector('[role="switch"][aria-label="Readable line length"]').scrollIntoView({ block: 'center' }));
  await click('[role="switch"][aria-label="Readable line length"]');
  await press('Escape');
  await until(async () => JSON.parse((await obsidianFiles())['app.json']).readableLineLength === false, 'app.json was written', 60);
  const appAfter = (await obsidianFiles())['app.json'];
  assert.equal(appAfter, json({ ...JSON.parse(vaultA.obsidian['app.json']), readableLineLength: false }));
  check(true, 'Readable line length is saved to .obsidian/app.json in Obsidian\'s layout, vimMode and pdfExportSettings kept');

  // Bookmark the new note from its file menu (right-click): Obsidian's group and search survive.
  const noteRow = `.nav-files .tree-item-self[data-path="${newNote}"]`;
  if (!(await run(sel => !!document.querySelector(sel), noteRow))) await click('.nav-files .tree-item-self[data-path="Inbox"]');
  await until(() => run(sel => !!document.querySelector(sel), noteRow), 'the new note shows in the explorer', 40);
  // The menu must be there, fully shown, in the same frame as the right-click: no animation, no lazy load.
  const watchMenu = () => run(() => {
    window.menuTiming = null;
    const start = { t: 0 };
    window.addEventListener('contextmenu', () => { start.t = performance.now(); }, { capture: true, once: true });
    const observer = new MutationObserver(() => {
      const menu = document.querySelector('.menu');
      if (!menu || !start.t) return;
      observer.disconnect();
      window.menuTiming = { ms: performance.now() - start.t, animations: menu.getAnimations({ subtree: true }).length, opacity: getComputedStyle(menu).opacity, items: [...menu.querySelectorAll('.menu-item')].map(e => e.textContent.trim()) };
    });
    observer.observe(document.body, { childList: true, subtree: true });
  });
  const menuShown = async (label, item) => {
    const m = await run(() => window.menuTiming);
    assert.ok(m && m.ms < 16 && m.animations === 0 && m.opacity === '1' && m.items.includes(item), `${label}: ${JSON.stringify(m)}`);
    assert.ok(await run(() => !!document.querySelector('.menu')), `${label}: still open`);
    check(true, `${label}: the menu is up ${m.ms.toFixed(1)} ms after the right-click, opacity 1, no animation`);
  };
  await watchMenu();
  await click(noteRow, 'right');
  await menuShown('file menu', 'Bookmark');
  const bookmarkItem = await run(() => { const el = [...document.querySelectorAll('.menu .menu-item')].find(e => e.textContent.trim() === 'Bookmark'); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await click(bookmarkItem);
  const marks = await until(async () => { const text = (await obsidianFiles())['bookmarks.json']; const items = JSON.parse(text).items; return items.length === 3 ? items : null; }, 'bookmarks.json was written', 60);
  assert.deepEqual(marks.slice(0, 2), JSON.parse(vaultA.obsidian['bookmarks.json']).items);
  assert.deepEqual({ type: marks[2].type, path: marks[2].path }, { type: 'file', path: newNote });
  check(typeof marks[2].ctime === 'number', "the bookmark is added to .obsidian/bookmarks.json in Obsidian's form, its group and search kept");
  check(await run(async () => (await import('/src/bookmarks.ts')).bookmarkedPaths(settings.bookmarks).includes('Projects/Grove.md')), "a bookmark inside an Obsidian group is one of Grove's bookmarks");

  // A hover-only control: an inactive tab's close button is hidden until the pointer is over the tab, then closes it.
  await run(async p => { ws.newTab(); await ws.open(p); }, dailyPath);
  await until(() => run(() => document.querySelectorAll('.mod-root .workspace-tab-header').length >= 2), 'a second tab');
  const tab = await run(() => {
    const header = [...document.querySelectorAll('.mod-root .workspace-tab-header')].find(h => !h.classList.contains('is-active') && !h.classList.contains('is-pinned'));
    header.setAttribute('data-hover-test', '');
    const r = header.getBoundingClientRect();
    return { title: header.textContent.trim(), x: r.x + r.width / 2, y: r.y + r.height / 2, count: document.querySelectorAll('.mod-root .workspace-tab-header').length };
  });
  const closeOpacity = () => run(() => getComputedStyle(document.querySelector('[data-hover-test] .workspace-tab-header-inner-close-button')).opacity);
  await move({ x: 5, y: 500 });
  await sleep(250);
  assert.equal(await closeOpacity(), '0', 'hidden before hover');
  await move(tab);
  await until(async () => (await closeOpacity()) === '1', 'the close button shows on hover', 20);
  const closeAt = await run(() => { const r = document.querySelector('[data-hover-test] .workspace-tab-header-inner-close-button').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  const activeBefore = await run(() => ws.active.path);
  await click(closeAt);
  await until(() => run(n => document.querySelectorAll('.mod-root .workspace-tab-header').length === n - 1, tab.count), 'the tab closed', 20);
  check(await run(p => ws.active.path === p, activeBefore), `hover-only: an inactive tab's close button shows on hover (hidden before) and closes "${tab.title}"; the active note stays`);

  // Drag the bookmarked new note onto Projects in the explorer: the file moves, and its bookmark follows in bookmarks.json.
  const row = path => `.nav-files .tree-item-self[data-path=${JSON.stringify(path)}]`;
  const from = await run(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, row(newNote));
  const to = await run(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, row('Projects'));
  await move(from);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...from, button: 'left', clickCount: 1 });
  for (let i = 1; i <= 8; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + (to.x - from.x) * i / 8, y: from.y + (to.y - from.y) * i / 8, button: 'left', buttons: 1 });
    await sleep(16);
  }
  check(await run(() => !!document.querySelector('.nav-folder.is-being-dragged-over > [data-path="Projects"]') && !!document.querySelector('.drag-ghost')), 'drag: Projects lights up under the dragged note');
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...to, button: 'left', clickCount: 1 });
  const movedNote = 'Projects/Untitled.md';
  await until(async () => (await paths()).includes(movedNote) && !(await paths()).includes(newNote), 'the note moved');
  const movedMarks = await until(async () => { const items = JSON.parse((await obsidianFiles())['bookmarks.json']).items; return items[2]?.path === movedNote ? items : null; }, 'the bookmark followed', 60);
  assert.deepEqual(movedMarks.slice(0, 2), JSON.parse(vaultA.obsidian['bookmarks.json']).items);
  check(true, `drag: ${newNote} → ${movedNote}, and its bookmark in .obsidian/bookmarks.json follows; Obsidian's group and search kept`);

  // Rename a linked note from its file menu: with the vault's alwaysUpdateLinks, links update and no dialog asks.
  if (!(await run(sel => !!document.querySelector(sel), row('Projects/Grove.md')))) await click(row('Projects'));
  await until(() => run(sel => !!document.querySelector(sel), row('Projects/Grove.md')), 'Projects/Grove.md shows', 40);
  await watchMenu();
  await click(row('Projects/Grove.md'), 'right');
  await menuShown('rename menu', 'Rename...');
  const renameItem = await run(() => { const el = [...document.querySelectorAll('.menu .menu-item')].find(e => e.textContent.trim() === 'Rename...'); const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await click(renameItem);
  await until(() => run(() => !!document.activeElement?.closest('.tree-item-inner[contenteditable]')), 'the name is editable', 40);
  await chord('a');
  await send('Input.insertText', { text: 'Grove app' });
  await press('Enter');
  await until(async () => (await paths()).includes('Projects/Grove app.md'), 'the note was renamed');
  const welcome = await until(() => run(async () => { const { api } = await import('/src/api.ts'); const t = await api.readNote('Inbox/Welcome.md'); return t.includes('[[Grove app]]') ? t : null; }), 'the link was updated', 60);
  assert.equal(welcome, 'Start here. See [[Grove app]].\n');
  check(await run(() => !document.querySelector('.modal, .modal-container')), 'rename: [[Grove]] in Inbox/Welcome.md becomes [[Grove app]] with no "Update links?" dialog (alwaysUpdateLinks from app.json)');
  const renamedMarks = await until(async () => { const items = JSON.parse((await obsidianFiles())['bookmarks.json']).items; return items[0].items?.[0]?.path === 'Projects/Grove app.md' ? items : null; }, 'the grouped bookmark followed the rename', 60);
  check(renamedMarks[0].title === 'Work' && renamedMarks[1].type === 'search', 'rename: the bookmark inside the Obsidian group follows the rename, the group and search kept');

  // Every other .obsidian file is byte-identical, and .grove holds none of Obsidian's settings.
  const after = await obsidianFiles();
  for (const [name, text] of Object.entries(vaultA.obsidian)) if (name !== 'app.json' && name !== 'bookmarks.json') assert.equal(after[name], text, name);
  check(Object.keys(after).sort().join() === Object.keys(vaultA.obsidian).sort().join(), 'no .obsidian file was added or removed');
  check(true, 'the .obsidian files Grove did not change keep their bytes (workspace.json, core-plugins.json, hotkeys.json, …)');
  check(!(await groveFiles()).some(name => ['app.json', 'bookmarks.json'].includes(name)), '.grove gets no copy of Obsidian\'s settings');

  // ----- Vault B -----
  await openVault(vaultB);
  const b = await run(() => ({ graphOn: grove.pluginEnabled('graph'), graphRibbon: !!document.querySelector('.side-dock-ribbon-action[aria-label="Open graph view"]:not([hidden])'), theme: settings.get('appearance.json').theme, light: document.documentElement.classList.contains('theme-light'), links: settings.get('app.json').useMarkdownLinks }));
  check(!b.graphOn && !b.graphRibbon, 'a core plugin left out of the older core-plugins.json list is off (graph), and its ribbon button is hidden');
  check(b.theme === 'light' && b.light && b.links, "vault B: Obsidian's light theme and Markdown links are picked up");

  await click(ribbon);
  const dailyB = `Daily/${dmy}.md`;
  await until(() => run(p => ws.active.path === p && ws.view.state.doc.length > 0, dailyB), 'vault B daily note opened');
  const dayName = now.toLocaleDateString('en-US', { weekday: 'long' });
  const monthName = now.toLocaleDateString('en-US', { month: 'long' });
  assert.equal(await run(() => ws.view.state.doc.toString()), `# ${dayName} ${now.getDate()} ${monthName}\n\n- [ ] \n`);
  check(true, `vault B: today's daily note is ${dailyB}, from Templates/Daily`);

  await click('.nav-buttons-container [aria-label="New note"]');
  const newB = await until(() => run(() => (ws.active.path?.startsWith('Inbox/') ? ws.active.path : null)), 'vault B new note');
  check(newB === 'Inbox/Untitled.md', 'vault B: New note lands in Inbox');
  await press('Enter');
  await sleep(100);
  await run(() => navigator.clipboard.writeText(''));
  await run(async () => {
    const canvas = document.createElement('canvas'); canvas.width = 1; canvas.height = 1;
    const png = new Uint8Array(await (await new Promise(resolve => canvas.toBlob(resolve, 'image/png'))).arrayBuffer());
    const head = new TextEncoder().encode('image/png\n');
    const packed = new Uint8Array(head.length + png.length); packed.set(head); packed.set(png, head.length);
    (await import('/src/mock/backend.ts')).setMockClipboardImage(packed);
  });
  await chord('v');
  const pastedB = await until(async () => {
    const body = await run(() => ws.view.state.doc.toString());
    const m = body.match(/!\[[^\]]*\]\(\.\.\/Attachments\/(Pasted%20image%20\d{14}\.png)\)/);
    return m ? decodeURIComponent(m[1]) : null;
  }, 'vault B: the pasted image is a relative Markdown embed');
  await until(async () => (await paths()).includes(`Attachments/${pastedB}`), 'vault B: the image file landed');
  check(true, `vault B: the pasted image lands in Attachments and is embedded as a relative Markdown link`);

  // Turning the graph back on in Settings → Core plugins adds it to Obsidian's list.
  await chord(',');
  await until(() => run(() => !!document.querySelector('[data-setting-id="core-plugins"]')), 'Settings opened', 40);
  await click('[data-setting-id="core-plugins"]');
  const graphSwitch = await until(() => run(() => {
    const row = [...document.querySelectorAll('.setting-item')].find(r => r.querySelector('.setting-item-name')?.textContent.trim() === 'Graph view');
    const sw = row?.querySelector('[role="switch"]');
    if (!sw) return null;
    sw.scrollIntoView({ block: 'center' });
    const r = sw.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }), 'the Graph view switch');
  await click(graphSwitch);
  await press('Escape');
  const list = await until(async () => { const l = JSON.parse((await obsidianFiles())['core-plugins.json']); return l.includes('graph') ? l : null; }, 'core-plugins.json was written', 60);
  assert.deepEqual(list, [...JSON.parse(vaultB.obsidian['core-plugins.json']), 'graph']);
  check(true, "turning Graph view on in Settings adds it to Obsidian's core-plugins.json list, keeping the list form");
  const afterB = await obsidianFiles();
  for (const [name, text] of Object.entries(vaultB.obsidian)) if (name !== 'core-plugins.json') assert.equal(afterB[name], text, name);
  check(true, 'vault B: every other .obsidian file keeps its bytes');

  await run(() => { for (const key of Object.keys(localStorage)) if (key.startsWith('grove.mock.')) localStorage.removeItem(key); sessionStorage.removeItem('grove.mock.openVault'); });
});

} finally {
  await rm(scratch, { recursive: true, force: true });
}
console.log('TIMINGS', JSON.stringify(timings));
