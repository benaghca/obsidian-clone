// S1208 SV: a twelfth real-app day's fixes, with real keys and clicks against the in-memory mock vault.
//
// 1. A base could not be renamed anywhere: F2 on an open base did nothing, the explorer's menu for a
//    .base had no Rename (nor Open or Make a copy), and with a base open the current-file commands
//    (Delete, Move, Reveal, Copy path) were not offered (SS item 12). Images had no Rename either.
// 2. A link in a base (a row's name, a link property) had no menu. It gets the file's menu, as in
//    Obsidian; the row's own name adds "Delete file" (ST finding 5).
// 3. Ctrl+A on a board selected the page's text. It selects every card, as in Obsidian (ST finding 6).
// 4. The search total left out matches in file names. Obsidian counts each one once more in the total,
//    though not in the file's own count: `sourdough` is 169 in text, 3 in names, 172 results (ST finding 7).
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, chord, key, click }) => {
  // Every check runs and is reported, so a run on the old code shows each part that fails.
  const failed = [];
  const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${label}`); if (!ok) failed.push(label); };
  const until = async (test, tries = 60) => { for (let i = 0; i < tries; i++) { if (await test()) return true; await sleep(50); } return false; };
  // One key press per character, as a person types (r4): each keystroke reaches the field's own handlers.
  const type = async (text) => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
    await sleep(150);
  };
  const menuTitles = () => run(() => [...document.querySelectorAll('.menu .menu-item')].map((e) => e.querySelector('.menu-item-title')?.textContent.trim() ?? e.textContent.trim()));
  const closeMenu = async () => { await press('Escape'); await until(() => run(() => !document.querySelector('.menu'))); };
  const clickItem = async (title) => {
    const at = await run((title) => {
      const el = [...document.querySelectorAll('.menu .menu-item')].find((e) => (e.querySelector('.menu-item-title')?.textContent.trim() ?? e.textContent.trim()) === title);
      const r = el?.getBoundingClientRect();
      return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
    }, title);
    if (at) await click(at);
    return !!at;
  };
  const center = (sel) => run((sel) => {
    const el = [...document.querySelectorAll(sel)].find((e) => e.getBoundingClientRect().width > 0);
    const r = el?.getBoundingClientRect();
    return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
  }, sel);
  const row = (path) => `.nav-files .tree-item-self[data-path=${JSON.stringify(path)}]`;
  const exists = (path) => run(async (path) => !!ws.vault.entry(path), path);

  const BASE = [
    'filters:', '  and:', '    - file.inFolder("SV")', '    - file.ext == "md"',
    'views:', '  - type: table', '    name: All', '    order:', '      - file.name', '      - owner', '',
  ].join('\n');
  const BOARD = JSON.stringify({
    nodes: [
      { id: 'a', type: 'text', text: 'One', x: 0, y: 0, width: 200, height: 80 },
      { id: 'b', type: 'text', text: 'Two', x: 300, y: 0, width: 200, height: 80 },
      { id: 'c', type: 'text', text: 'Three', x: 0, y: 200, width: 200, height: 80 },
    ],
    edges: [{ id: 'e', fromNode: 'a', fromSide: 'right', toNode: 'b', toSide: 'left' }],
  }, null, '\t');
  await run(async (BASE, BOARD) => {
    const { api } = await import('/src/api.ts');
    await api.createNote('SV/Alpha.md', '---\nowner: "[[Beta]]"\n---\nAlpha body, xylofon here.\n');
    await api.createNote('SV/Beta.md', 'Beta body.\n');
    await api.createNote('SV/Xylofon log.md', 'One xylofon, and xylofon again.\n');
    await api.createNote('SV/Projects.base', BASE);
    await api.createNote('SV/pic.png', 'not really a picture');
    await api.createNote('SV/Gallery.md', 'Shot:\n\n![[pic.png|200]]\n');
    await api.createNote('SV/Site plan.png', 'the site plan, another picture');
    await api.createNote('R3/Site%20A/r3photo.png', 'the first picture');
    await api.createNote('R3/Site A/plan.png', 'the second picture');
    await api.createNote('R3/shot.png', 'a third picture');
    await api.createNote('R3/plan2.png.md', 'A note whose name ends in .png.\n');
    await api.createNote('R3/Gallery.md', 'One: ![[r3photo.png|200]]\n\nTwo: ![[shot.png|120]]\n');
    await api.createNote('R4/Old/r4pic.png', 'the old picture');
    await api.createNote('R4/Site A/r4pic.png', 'another picture with that name');
    await api.createNote('R4/Site [B]/r4b.png', 'a picture in a bracketed folder');
    await api.createNote('R4/Other/plan4.png', 'a picture called plan4');
    await api.createNote('R4/Gallery.md', 'Old: ![[Old/r4pic.png|200]]\n\nB: ![[r4b.png|120]]\n');
    await api.createNote('R5/Site%20A/r5pic.png', 'the picture');
    await api.createNote('R5/Site A/r5plan.png', 'another picture called r5plan');
    await api.createNote('R5/Site%20A/r5pic2.png', 'the second picture');
    await api.createNote('R5/Site A/r5plan2.png', 'another picture called r5plan2');
    await api.createNote('R5/Gallery.md', 'Kept: ![shot](r5pic.png)\n\nChanged: ![shot](r5pic2.png)\n');
    await api.createNote('r6pic.png', 'a picture');
    await api.createNote('r6pic2.png', 'another picture');
    await api.createNote('R6/Gallery.md', 'A: ![shot](r6pic.png)\n\nB: ![[r6pic2.png|200]]\n');
    await api.createNote('r7pic.png', 'a picture');
    await api.createNote('r7b.png', 'another picture');
    await api.createNote('r7gone.png', 'a third picture');
    await api.createFolder('R7Art');
    await api.createNote('R7/Gallery.md', 'Moved: ![[../r7pic.png|200]]\n\nControl: ![[../r7b.png|120]]\n\nGone: ![[r7gone.png|90]]\n');
    await api.createNote('SV/Board.canvas', BOARD);
    await ws.vault.refreshFiles();
    await ws.vault.refreshLinks();
    await ws.open('SV/Projects.base');
  }, BASE, BOARD);
  const nameLink = 'td[data-property="file.name"] a.internal-link';
  const ownerLink = '.bases-view td:not([data-property="file.name"]) a.internal-link';
  check(await until(() => center(nameLink).then(Boolean), 100) && await until(() => center(ownerLink).then(Boolean), 100), 'the base shows its rows with a name link and an owner link');

  // ---- 2. Base links get the file's menu.
  await click(await center(nameLink), 'right');
  await until(() => run(() => !!document.querySelector('.menu')));
  const rowMenu = await menuTitles();
  const want = ['Open in new tab', 'Open to the right', 'Rename...', 'Move file to...', 'Copy path', 'Reveal file in navigation', 'Delete file'];
  check(want.every((t) => rowMenu.includes(t)), `right-click on a row's name shows the file menu with Delete (${JSON.stringify(rowMenu)})`);
  await closeMenu();
  await click(await center(ownerLink), 'right');
  await until(() => run(() => !!document.querySelector('.menu')));
  const ownerMenu = await menuTitles();
  check(ownerMenu.includes('Open to the right') && ownerMenu.includes('Rename...') && !ownerMenu.includes('Delete file'), `right-click on a link property shows the file menu without Delete (${JSON.stringify(ownerMenu)})`);
  const opened = await clickItem('Open to the right');
  check(opened && await until(() => run(() => ws.groups().length === 2 && ws.active.path === 'SV/Beta.md')), `"Open to the right" opens the linked note beside the base (${await run(() => `${ws.groups().length} panes, ${ws.active.path}`)})`);
  if (await run(() => ws.groups().length === 2)) await run(() => { ws.closeTab(ws.active); });
  else await closeMenu();
  await until(() => run(() => ws.groups().length === 1 && ws.active.type === 'base'));

  // ---- 1. The open base is the current file.
  const cmdIds = ['app:delete-file', 'file-explorer:move-file', 'file-explorer:reveal-active-file', 'workspace:copy-path', 'workspace:copy-full-path', 'workspace:edit-file-title'];
  const offered = await run(async (ids) => { const { commands } = await import('/src/commands.ts'); return ids.filter((id) => commands.isAvailable(commands.get(id))); }, cmdIds);
  check(offered.length === cmdIds.length, `with a base open, the current-file commands are offered (${JSON.stringify(offered)})`);
  // F2 renames it in the explorer, as for a board.
  const view = await center('.bases-view');
  if (view) await click(view);
  await press('F2');
  const renaming = await until(() => run(() => document.activeElement?.closest('.tree-item-self')?.dataset.path ?? null).then((p) => p === 'SV/Projects.base'));
  check(renaming, `F2 on an open base starts renaming it in the explorer (${await run(() => document.activeElement?.className ?? null)})`);
  if (renaming) {
    await chord('a');
    await type('Plans');
    await press('Enter');
    check(await until(async () => (await exists('SV/Plans.base')) && !(await exists('SV/Projects.base')) && (await run(() => ws.active.viewFile)) === 'SV/Plans.base', 100), `the base is renamed to SV/Plans.base and its tab follows (${await run(() => ws.active.viewFile)})`);
  }

  // The explorer's menu for a .base and for an image.
  const basePath = (await exists('SV/Plans.base')) ? 'SV/Plans.base' : 'SV/Projects.base';
  if (!(await run((sel) => !!document.querySelector(sel), row('SV/pic.png')))) await click(row('SV'));
  await until(() => run((sel) => !!document.querySelector(sel), row('SV/pic.png')));
  await sleep(300);
  await run((sel) => document.querySelector(sel)?.scrollIntoView({ block: 'center' }), row(basePath));
  await sleep(300);
  await click(row(basePath), 'right');
  await until(() => run(() => !!document.querySelector('.menu')));
  const baseMenu = await menuTitles();
  // No new window: that menu is a board's or a note's (the row beside it), not the base's.
  check(['Open in new tab', 'Open to the right', 'Make a copy', 'Rename...', 'Delete'].every((t) => baseMenu.includes(t)) && !baseMenu.includes('Open in new window'), `the explorer's menu for a base offers Open, Make a copy and Rename (${JSON.stringify(baseMenu)})`);
  await closeMenu();
  await run((sel) => document.querySelector(sel)?.scrollIntoView({ block: 'center' }), row('SV/pic.png'));
  await sleep(300);
  await click(row('SV/pic.png'), 'right');
  await until(() => run(() => !!document.querySelector('.menu')));
  const picMenu = await menuTitles();
  // Open and Make a copy came with S1208 SX (a picture opens in a tab and copies byte for byte).
  check(['Open in new tab', 'Open in new window', 'Make a copy', 'Rename...', 'Delete'].every((t) => picMenu.includes(t)), `the explorer's menu for an image offers Open, Make a copy and Rename (${JSON.stringify(picMenu)})`);
  const gallery = () => run(async () => (await import('/src/api.ts')).api.readNote('SV/Gallery.md'));
  const picFiles = () => run(() => ws.vault.files.map((f) => f.path).filter((p) => p.startsWith('SV/pic')));
  if (await clickItem('Rename...')) {
    const editing = () => run(() => !!document.activeElement?.closest('.tree-item-inner[contenteditable="plaintext-only"]'));
    await until(editing);
    // r1: "pic [1].png" would rewrite ![[pic.png|200]] to ![[pic [1].png|200]], which Grove does not read as
    // an embed, so the picture disappears. Obsidian warns with these words; Grove also refuses it.
    await chord('a');
    await type('pic');
    const before = await run(() => document.querySelector('.nav-files .rename-error')?.textContent ?? '');
    await type(' [');
    const early = await run(() => document.querySelector('.nav-files .rename-error')?.textContent ?? '');
    await type('1].png');
    const warned = await run(() => document.querySelector('.nav-files .rename-error')?.textContent ?? '');
    check(before === '' && early.includes('Links will not work'), `typing "pic [" key by key shows the warning at the "[" (${JSON.stringify({ before, early })})`);
    await press('Enter');
    await sleep(500);
    check(warned.includes('Links will not work with file names containing any of these characters: # ^ [ ] |') && await editing()
      && JSON.stringify(await picFiles()) === '["SV/pic.png"]' && (await gallery()).includes('![[pic.png|200]]'),
      `"pic [1].png" is refused with Obsidian's warning, and the picture and its embed are unchanged (${JSON.stringify({ warned, files: await picFiles(), note: await gallery() })})`);
    // r2: "Site%20plan.png" would be written as ![[Site%20plan.png|200]], which Grove's lookup decodes to the
    // other picture, "Site plan.png" (Obsidian reads it as written). Refused before anything moves.
    await chord('a');
    await type('Site%20plan.png');
    const warned20 = await run(() => document.querySelector('.nav-files .rename-error')?.textContent ?? '');
    await press('Enter');
    await sleep(500);
    check(warned20.includes('Links will not work with file names containing “%20”') && await editing()
      && JSON.stringify(await picFiles()) === '["SV/pic.png"]' && !(await exists('SV/Site%20plan.png')) && (await gallery()).includes('![[pic.png|200]]'),
      `"Site%20plan.png" beside "Site plan.png" is refused, and the picture and its embed are unchanged (${JSON.stringify({ warned20, files: await picFiles(), note: await gallery() })})`);
    await chord('a');
    await type('picture.png');
    await press('Enter');
    const update = async () => {
      const at = await center('.modal-container button.mod-cta');
      if (at) await click(at);
      return (await gallery()).includes('picture.png');
    };
    await until(update, 100);
    check(await until(async () => (await exists('SV/picture.png')) && !(await exists('SV/pic.png')), 100) && !(await exists('SV/picture.png.md')),
      `renaming the image to "picture.png" keeps it a picture (${JSON.stringify(await picFiles())})`);
    await run(() => ws.open('SV/Gallery.md'));
    const shown = await until(() => run(() => ws.active.path === 'SV/Gallery.md'
      && [...document.querySelectorAll('.cm-content .internal-embed.image-embed img')].some((img) => img.getBoundingClientRect().width > 0)), 100);
    const note = await gallery();
    // Which file the embed shows: the target as written, through the lookup Live Preview uses
    // (editorHost.resolve), so "Site%20plan.png" and "Site plan.png" are told apart.
    const target = /!\[\[([^|\]]+)/.exec(note)?.[1] ?? '';
    const resolved = await run(async (target) => (await import('/src/links/internal.ts')).resolveLink(target, 'SV/Gallery.md', ws.vault.fileRefs()), target);
    check(note.includes('![[picture.png|200]]') && shown && resolved === 'SV/picture.png',
      `its embed follows as ![[picture.png|200]] and shows that picture (${JSON.stringify({ note, shown, resolved })})`);
  } else await closeMenu();

  // r3: a clean name whose rewritten link would open another file. Renaming "R3/Site%20A/r3photo.png" to plan.png
  // gives it the name of "R3/Site A/plan.png", so the link names the folder: ![[R3/Site%20A/plan.png]], read
  // as "Site A". Renaming "shot.png" to plan2.png gives ![[plan2.png]], which finds the note "plan2.png.md".
  // Both are refused before anything moves, with the file the link would open named.
  const r3 = () => run(async () => (await import('/src/api.ts')).api.readNote('R3/Gallery.md'));
  const r3Before = await r3();
  const reveal = async (path) => {
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i++) {
      const folder = parts.slice(0, i).join('/'), child = parts.slice(0, i + 1).join('/');
      if (!(await run((sel) => !!document.querySelector(sel), row(folder)))) return;
    if (!(await run((sel) => !!document.querySelector(sel), row(child)))) await click(row(folder));
      await until(() => run((sel) => !!document.querySelector(sel), row(child)));
    }
    await run((sel) => document.querySelector(sel)?.scrollIntoView({ block: 'center' }), row(path));
    await sleep(300);
  };
  const refusedRename = async (path, name) => {
    await reveal(path);
    if (!(await run((sel) => !!document.querySelector(sel), row(path)))) return 'no such file';
    await click(row(path), 'right');
    await until(() => run(() => !!document.querySelector('.menu')));
    if (!(await clickItem('Rename...'))) { await closeMenu(); return 'no Rename'; }
    await until(() => run(() => !!document.activeElement?.closest('.tree-item-inner[contenteditable="plaintext-only"]')));
    await chord('a');
    await type(name);
    await press('Enter');
    await sleep(800);
    const said = await run(() => document.querySelector('.nav-files .rename-error')?.textContent ?? '');
    // Close a refused field; a rename that went ahead may be asking whether to update links.
    if (await run(() => !!document.querySelector('.nav-files .tree-item-inner[contenteditable="plaintext-only"]'))) {
      await press('Escape');
      await sleep(300);
    }
    return said;
  };
  const said1 = await refusedRename('R3/Site%20A/r3photo.png', 'plan.png');
  check(said1.includes('would open “R3/Site A/plan.png”') && (await exists('R3/Site%20A/r3photo.png')) && !(await exists('R3/Site%20A/plan.png')) && (await r3()) === r3Before,
    `renaming "Site%20A/r3photo.png" to plan.png beside "Site A/plan.png" is refused, file and embed unchanged (${JSON.stringify({ said1, note: await r3() })})`);
  const said2 = await refusedRename('R3/shot.png', 'plan2.png');
  check(said2.includes('would open “R3/plan2.png.md”') && (await exists('R3/shot.png')) && !(await exists('R3/plan2.png')) && (await r3()) === r3Before,
    `renaming "shot.png" to plan2.png beside the note "plan2.png.md" is refused, file and embed unchanged (${JSON.stringify({ said2, note: await r3() })})`);
  // The same folder with a name of its own: the shortest link leaves the folder out, so the rename goes ahead.
  const said3 = await refusedRename('R3/Site%20A/r3photo.png', 'site photo.png');
  await until(async () => {
    const at = await center('.modal-container button.mod-cta');
    if (at) await click(at);
    return (await r3()).includes('site photo.png');
  }, 100);
  const r3After = await r3();
  const lands = await run(async () => (await import('/src/links/internal.ts')).resolveLink('site photo.png', 'R3/Gallery.md', ws.vault.fileRefs()));
  check(!said3 && (await exists('R3/Site%20A/site photo.png')) && r3After.includes('![[site photo.png|200]]') && lands === 'R3/Site%20A/site photo.png',
    `renaming it to a name of its own in the same folder goes ahead, and its embed opens it (${JSON.stringify({ said3, note: r3After, lands })})`);

  // r4: a folder renamed to "Site%20A" rewrites ![[Old/r4pic.png|200]] as ![[Site%20A/r4pic.png|200]], read as
  // "Site A/r4pic.png"; a picture in "Site [B]" renamed to a name "Other" also has is written ![[Site [B]/plan4.png|120]],
  // which is not read as a link. Both are refused before anything moves.
  const r4 = () => run(async () => (await import('/src/api.ts')).api.readNote('R4/Gallery.md'));
  const r4Before = await r4();
  const said4 = await refusedRename('R4/Old', 'Site%20A');
  check(said4.includes('would open “R4/Site A/r4pic.png”') && (await exists('R4/Old/r4pic.png')) && !(await exists('R4/Site%20A')) && (await r4()) === r4Before,
    `renaming the folder "Old" to "Site%20A" beside "Site A/r4pic.png" is refused, folder and embed unchanged (${JSON.stringify({ said4, note: await r4() })})`);
  const said5 = await refusedRename('R4/Site [B]/r4b.png', 'plan4.png');
  check(said5.includes('“R4/Site [B]/plan4.png”, which would not open it') && (await exists('R4/Site [B]/r4b.png')) && (await r4()) === r4Before,
    `renaming "Site [B]/r4b.png" to plan4.png beside "Other/plan4.png" is refused, file and embed unchanged (${JSON.stringify({ said5, note: await r4() })})`);

  // r5: the update checks the text it writes, not only the text the check before the move read. A Markdown link
  // alone is written encoded and goes ahead. For the second picture, Gallery is changed on disk to a wikilink while
  // "Update links?" is open: ![[R5/Site%20A/r5plan2.png|200]] would open "Site A/r5plan2.png", so Gallery is left
  // as it is and the notice names it.
  const r5 = () => run(async () => (await import('/src/api.ts')).api.readNote('R5/Gallery.md'));
  const asking = () => run(() => !!document.querySelector('.modal-container button.mod-cta'));
  const said6 = await refusedRename('R5/Site%20A/r5pic.png', 'r5plan.png');
  const asked6 = await until(asking, 40);
  if (asked6) await click(await center('.modal-container button.mod-cta'));
  const kept = await until(async () => (await r5()).includes('![shot](R5/Site%2520A/r5plan.png)'), 100);
  const lands6 = await run(async () => (await import('/src/links/internal.ts')).resolveLink('R5/Site%2520A/r5plan.png', 'R5/Gallery.md', ws.vault.fileRefs()));
  check(!said6 && asked6 && kept && lands6 === 'R5/Site%20A/r5plan.png',
    `a Markdown link alone: the rename goes ahead and its encoded link opens the file (${JSON.stringify({ said6, note: await r5(), lands6 })})`);
  await run(() => document.querySelector('.notice-container')?.remove());
  const said7 = await refusedRename('R5/Site%20A/r5pic2.png', 'r5plan2.png');
  const asked7 = await until(asking, 40);
  const changed = await run(async () => {
    const { api } = await import('/src/api.ts');
    const text = (await api.readNote('R5/Gallery.md')).replace('![shot](r5pic2.png)', '![[r5pic2.png|200]]');
    await api.writeNote('R5/Gallery.md', text);
    ws.vault.written('R5/Gallery.md');
    return text;
  });
  await sleep(300);
  if (asked7) await click(await center('.modal-container button.mod-cta'));
  const told = await until(() => run(() => [...document.querySelectorAll('.notice')].some((n) => n.textContent.includes('R5/Gallery.md'))), 100);
  const note7 = await r5();
  check(!said7 && asked7 && told && note7 === changed && !note7.includes('Site%20A/r5plan2') && (await exists('R5/Site%20A/r5plan2.png')),
    `Gallery changed to a wikilink while Update was asked is left as it is and named in the notice (${JSON.stringify({ said7, told, note: note7, notice: await run(() => [...document.querySelectorAll('.notice')].map((n) => n.textContent)) })})`);
  await run(() => document.querySelector('.notice-container')?.remove());

  // r6: a file added while "Update links?" is open. The vault-root "r6pic.png" is renamed to "r6plan.png"; with the
  // question open the note "r6plan.png.md" is created at the root and Grove installs the new file list (no move).
  // The lookup tries "r6plan.png.md" first for that exact path, so ![[r6plan.png|200]] would open the note.
  // A: Gallery is also changed to a wikilink (the rewrite is redone). B: Gallery already has a wikilink (the
  // rewrite kept from before the question is the one checked).
  const r6 = () => run(async () => (await import('/src/api.ts')).api.readNote('R6/Gallery.md'));
  const addNote = (path) => run(async (path) => {
    const { api } = await import('/src/api.ts');
    await api.createNote(path, 'A note whose name ends in .png.\n');
    await ws.vault.refreshFiles();
    return !!ws.vault.entry(path);
  }, path);
  const noticed = (path) => until(() => run((path) => [...document.querySelectorAll('.notice')].some((n) => n.textContent.includes(path)), path), 100);
  const said8 = await refusedRename('r6pic.png', 'r6plan.png');
  const asked8 = await until(asking, 40);
  const added8 = await addNote('r6plan.png.md');
  const changed8 = await run(async () => {
    const { api } = await import('/src/api.ts');
    const text = (await api.readNote('R6/Gallery.md')).replace('![shot](r6pic.png)', '![[r6pic.png|200]]');
    await api.writeNote('R6/Gallery.md', text);
    ws.vault.written('R6/Gallery.md');
    return text;
  });
  await sleep(300);
  if (asked8) await click(await center('.modal-container button.mod-cta'));
  const told8 = await noticed('R6/Gallery.md');
  check(!said8 && asked8 && added8 && told8 && (await r6()) === changed8 && (await exists('r6plan.png')),
    `A: a note added and Gallery changed to a wikilink while Update was asked: Gallery is left and named (${JSON.stringify({ said8, added8, told8, note: await r6() })})`);
  await run(() => document.querySelector('.notice-container')?.remove());
  const r6Before = await r6();
  const said9 = await refusedRename('r6pic2.png', 'r6plan2.png');
  const asked9 = await until(asking, 40);
  const added9 = await addNote('r6plan2.png.md');
  await sleep(300);
  if (asked9) await click(await center('.modal-container button.mod-cta'));
  const told9 = await noticed('R6/Gallery.md');
  check(!said9 && asked9 && added9 && told9 && (await r6()) === r6Before && (await exists('r6plan2.png')),
    `B: a note added while Update was asked: the wikilink kept from before is checked, Gallery is left and named (${JSON.stringify({ said9, added9, told9, note: await r6() })})`);
  await run(() => document.querySelector('.notice-container')?.remove());

  // r7: the vault's list, once the move is in it, is taken as it is. "Move file to..." moves the root "r7pic.png"
  // into "R7Art"; ![[../r7pic.png|200]] would be written ![[r7pic.png|200]]. With the question open a new root
  // "r7pic.png" appears, and that is what the link would open (the exact path is tried first). Then "r7gone.png"
  // is renamed to "r7gone2.png", which is deleted while the question is open: the link would open nothing.
  // A move of "r7b.png" with nothing new is the control.
  const r7 = () => run(async () => (await import('/src/api.ts')).api.readNote('R7/Gallery.md'));
  const moveTo = async (path, folder) => {
    await reveal(path);
    await click(row(path), 'right');
    await until(() => run(() => !!document.querySelector('.menu')));
    if (!(await clickItem('Move file to...'))) { await closeMenu(); return 'no Move'; }
    await until(() => run(() => document.activeElement?.classList.contains('prompt-input')));
    await type(folder);
    await sleep(200);
    const picked = await run(() => document.querySelector('.prompt .suggestion-item.is-selected')?.textContent ?? '');
    await press('Enter');
    return picked;
  };
  const disk = (fn, ...args) => run(async (fn, args) => {
    const { api } = await import('/src/api.ts');
    await (fn === 'create' ? api.createNote(args[0], 'a new picture at the old path') : api.deletePath(args[0], true));
    await ws.vault.refreshFiles();
    return !!ws.vault.entry(args[0]);
  }, fn, args);
  const picked10 = await moveTo('r7b.png', 'R7Art');
  const asked10 = await until(asking, 40);
  if (asked10) await click(await center('.modal-container button.mod-cta'));
  const control = await until(async () => (await r7()).includes('Control: ![[r7b.png|120]]'), 100);
  check(picked10.includes('R7Art') && asked10 && control && (await exists('R7Art/r7b.png')),
    `control: "Move file to..." R7Art rewrites ![[../r7b.png|120]] as ![[r7b.png|120]] (${JSON.stringify({ picked10, note: await r7() })})`);
  await run(() => document.querySelector('.notice-container')?.remove());
  const r7Before = await r7();
  const picked11 = await moveTo('r7pic.png', 'R7Art');
  const asked11 = await until(asking, 40);
  const replaced = await disk('create', 'r7pic.png');
  await sleep(300);
  if (asked11) await click(await center('.modal-container button.mod-cta'));
  const told11 = await noticed('R7/Gallery.md');
  check(picked11.includes('R7Art') && asked11 && replaced && told11 && (await r7()) === r7Before && (await exists('R7Art/r7pic.png')),
    `a new file at the old path while Update was asked: Gallery is left and named (${JSON.stringify({ picked11, replaced, told11, note: await r7() })})`);
  await run(() => document.querySelector('.notice-container')?.remove());
  const said12 = await refusedRename('r7gone.png', 'r7gone2.png');
  const asked12 = await until(asking, 40);
  const stillThere = await disk('delete', 'r7gone2.png');
  await sleep(300);
  if (asked12) await click(await center('.modal-container button.mod-cta'));
  const told12 = await noticed('R7/Gallery.md');
  check(!said12 && asked12 && !stillThere && told12 && (await r7()) === r7Before,
    `the destination deleted while Update was asked: Gallery is left and named (${JSON.stringify({ said12, stillThere, told12, note: await r7() })})`);
  await run(() => document.querySelector('.notice-container')?.remove());

  // ---- 3. Ctrl+A on a board.
  await run(() => ws.open('SV/Board.canvas'));
  await until(() => run(() => document.querySelectorAll('.canvas-view .canvas-node').length === 3), 100);
  await sleep(300);
  const empty = await run(() => { const r = document.querySelector('.canvas-view').getBoundingClientRect(); return { x: r.right - 60, y: r.bottom - 120 }; });
  await click(empty);
  await chord('a');
  await sleep(200);
  const picked = await run(() => ({
    cards: document.querySelectorAll('.canvas-view .canvas-node.is-selected').length,
    edges: document.querySelectorAll('.canvas-view [data-edge-id].is-selected').length,
    text: window.getSelection()?.toString().length ?? 0,
  }));
  check(picked.cards === 3 && picked.edges === 0 && picked.text === 0, `Ctrl+A on a board selects every card, no edge and no page text (${JSON.stringify(picked)})`);
  await press('Escape');

  // ---- 4. Search totals count matches in file names.
  await run(() => grove.run('global-search:open'));
  const input = await run(() => { const r = document.querySelector('.search-view input').getBoundingClientRect(); return { x: r.x + 24, y: r.y + r.height / 2 }; });
  const total = async (query) => {
    await click(input);
    await chord('a');
    await type(query);
    await until(() => run(() => /result/.test(document.querySelector('.search-results-count-label')?.textContent ?? '')), 100);
    await sleep(400);
    return run(() => ({
      label: document.querySelector('.search-results-count-label')?.textContent ?? '',
      own: Object.fromEntries([...document.querySelectorAll('.search-view .tree-item.search-result')].map((el) => [el.querySelector('.search-result-file-name')?.textContent.trim(), el.querySelector('.search-result-count')?.textContent.trim() ?? ''])),
    }));
  };
  const words = await total('xylofon');
  check(words.label === '4 results', `"xylofon": 3 in text and 1 in a file name is "4 results", as in Obsidian (${words.label})`);
  check(words.own['Xylofon log'] === '2', `the file's own count stays its text matches (${JSON.stringify(words.own)})`);
  const named = await total('"Xylofon log"');
  check(named.label === '1 result', `a phrase only in a file name is "1 result", as in Obsidian (${named.label})`);

  if (failed.length) throw new Error(`${failed.length} check(s) failed:\n${failed.join('\n')}`);
});
