// S1208 SX: a fourteenth real-app day on 942d6cbe, its fixes checked with real keys, clicks and
// right-clicks in headless Chromium against the mock vault.
//  1. Backspace at the start of a line right under a table joined the line onto the table's last row,
//     where its text went into a cell past the columns and could not be seen.
//  2. A format key on a selection with a space at either end wrapped the space too ("a** [[Link]]**"),
//     which is no bold; over two list items it put one pair across both. Obsidian wraps each line's text.
//  3. A picture opened in a tab was stretched to the pane's height.
//  4. A picture's explorer menu had no Open in new tab, Open to the right or Make a copy, and its tab's
//     More options menu had only the splits.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ run, send, open, click, press, chord, check }) => {
  const SHIFT = 8;
  const typeKeys = async (text) => { for (const ch of text) { await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch }); await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch }); } };
  const editor = () => run(() => { const v = ws.editors.viewOf(ws.activeGroup), s = v.state.selection.main; return { doc: v.state.doc.toString(), from: s.from, to: s.to }; });
  // The screen point of the document position `offset` characters into the first `needle`.
  const at = (needle, offset = 0) => run((needle, offset) => {
    const v = ws.editors.viewOf(ws.activeGroup), pos = v.state.doc.toString().indexOf(needle) + offset, c = v.coordsAtPos(pos);
    return { x: c.left + 1, y: (c.top + c.bottom) / 2 };
  }, needle, offset);
  const menuItems = () => run(() => [...document.querySelectorAll('.menu .menu-item')].map((el) => el.textContent.trim()));
  const choose = async (title) => {
    const p = await run((title) => { const el = [...document.querySelectorAll('.menu .menu-item')].find((e) => e.textContent.trim() === title); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, title);
    if (p) await click(p);
    return !!p;
  };

  // ---- 1. Backspace right under a table: the caret goes into the table's last cell; nothing is joined.
  const TABLE = '| name | qty |\n| ---- | --- |\n| tea  | 2   |\n| milk | 1   |\nAfter the table, a paragraph.\n\nEnd.\n';
  await open('SX/Table.md', TABLE, 400);
  await click(await at('After the table', 5));
  await press('Home');
  await sleep(100);
  await press('Backspace');
  await sleep(300);
  const backed = await run(() => {
    const v = ws.editors.viewOf(ws.activeGroup), head = v.state.selection.main.head;
    return { doc: v.state.doc.toString(), head, line: v.state.doc.lineAt(head).text, cell: document.activeElement?.closest('.cm-table-cell')?.textContent ?? null };
  });
  check(backed.doc === TABLE, `Backspace at the start of the line under a table leaves the note as it was (${JSON.stringify(backed.doc)})`);
  check(backed.line === '| milk | 1   |' && backed.head === TABLE.indexOf('1   |') + 1, `and puts the caret at the end of the table's last cell (${JSON.stringify(backed)})`);
  await typeKeys('5');
  await sleep(300);
  const typedInCell = await editor();
  check(/\| milk \| 15 *\|\nAfter the table, a paragraph\.\n/.test(typedInCell.doc), `typing then goes into that cell, the paragraph staying its own line (${JSON.stringify(typedInCell.doc)})`);
  await press('Escape');
  // Backslashes before the last pipe: an even count leaves it a pipe, an odd one makes it the cell's text. A cell
  // past the columns is not drawn, so the last one that is takes the caret (review r4).
  for (const [i, [row, text, after]] of [
    ['| 1 | path\\\\|', 'path\\\\', 'path\\\\5'],
    ['| 1 | path\\|', 'path\\|', 'path\\|5'],
    ['| 1 | path\\\\\\|', 'path\\\\\\|', 'path\\\\\\|5'],
    ['| 1 | 2 | extra |', '2', '25'],
  ].entries()) {
    const doc = `| a | b |\n| - | - |\n${row}\nAfter\n`;
    await open(`SX/Pipes${i}.md`, doc, 400);
    await click(await at('After', 3));
    await press('Home');
    await press('Backspace');
    await sleep(300);
    const put = await editor(), end = doc.indexOf(text, doc.indexOf(row)) + text.length;
    check(put.doc === doc && put.from === end, `Backspace under ${row} puts the caret at the end of its last drawn cell (${put.from}, ${end})`);
    await typeKeys('5');
    await sleep(300);
    const got = await run(() => {
      const v = ws.editors.viewOf(ws.activeGroup), cell = document.activeElement?.closest('td, th');
      return { doc: v.state.doc.toString(), cell: cell?.textContent ?? null, col: cell?.cellIndex ?? null };
    });
    check(got.doc.includes(`| ${after}`) && got.doc.endsWith('\nAfter\n') && got.col === 1 && got.cell.includes('5'), `and typing goes into that cell, the paragraph as it was (${JSON.stringify(got)})`);
    await press('Escape');
  }
  // A blank line under the table still goes with Backspace, as before.
  await open('SX/Table2.md', '| a | b |\n| - | - |\n| 1 | 2 |\n\nNext\n', 400);
  await click(await at('Next', 2));
  await press('ArrowUp');
  await press('Backspace');
  await sleep(200);
  const blank = await editor();
  check(blank.doc === '| a | b |\n| - | - |\n| 1 | 2 |\nNext\n', `Backspace on the blank line under a table still deletes that line (${JSON.stringify(blank.doc)})`);

  // ---- 2. A format key on a selection made with Shift+arrows.
  await open('SX/Format.md', 'Plain with a [[Sourdough]] link.\n\n- first with **bold** and *soft*\n- second with a [[Typography]] link\n', 400);
  await click(await at('link.', 5));
  await press('End');
  for (let i = 0; i < 6; i++) await press('ArrowLeft');
  for (let i = 0; i < 14; i++) await press('ArrowLeft', SHIFT);
  const spaced = await editor();
  check(spaced.doc.slice(spaced.from, spaced.to) === ' [[Sourdough]]', `Shift+Left selects the link and the space before it (${JSON.stringify(spaced.doc.slice(spaced.from, spaced.to))})`);
  await chord('b');
  await sleep(100);
  const bolded = await editor();
  check(bolded.doc.startsWith('Plain with a **[[Sourdough]]** link.'), `Ctrl+B leaves the space outside the bold, as Obsidian does (${JSON.stringify(bolded.doc.split('\n')[0])})`);
  await chord('b');
  await sleep(100);
  const unbolded = await editor();
  check(unbolded.doc.startsWith('Plain with a [[Sourdough]] link.'), `Ctrl+B again takes it off (${JSON.stringify(unbolded.doc.split('\n')[0])})`);
  await click(await at('first with', 3));
  await press('Home');
  await press('ArrowDown', SHIFT);
  await press('End', SHIFT);
  await chord('b');
  await sleep(100);
  const items = await editor();
  check(items.doc.includes('- **first with bold and *soft***\n- **second with a [[Typography]] link**\n'), `Ctrl+B over two list items bolds each item's text, the bold inside taken off, as Obsidian does (${JSON.stringify(items.doc)})`);
  await chord('b');
  await sleep(100);
  const unitems = await editor();
  check(unitems.doc.includes('- first with bold and *soft*\n- second with a [[Typography]] link\n'), `Ctrl+B again takes both off (${JSON.stringify(unitems.doc)})`);

  // ---- 3 and 4. A picture: its tab, its explorer menu and its tab's More options.
  await run(async () => {
    const canvas = new OffscreenCanvas(240, 160), g = canvas.getContext('2d');
    g.fillStyle = '#e83'; g.fillRect(0, 0, 240, 160); g.fillStyle = '#26c'; g.fillRect(0, 0, 120, 80);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
    const { api } = await import('/src/api.ts');
    await api.writeFileBytes('SX/pic.png', bytes);
    await ws.vault.refreshFiles();
    await ws.open('SX/pic.png');
  });
  await sleep(600);
  const shown = await run(() => {
    const img = document.querySelector('.workspace-tabs.mod-active .image-container img'), r = img.getBoundingClientRect();
    return { w: Math.round(r.width), h: Math.round(r.height), naturalW: img.naturalWidth, naturalH: img.naturalHeight, pane: Math.round(img.parentElement.getBoundingClientRect().height) };
  });
  check(shown.naturalW === 240 && shown.w === 240 && shown.h === 160 && shown.pane > 300, `a picture's tab shows it at its own size, 240 by 160, in a taller pane (${JSON.stringify(shown)})`);

  await click('.workspace-tabs.mod-active .view-header [aria-label="More options"]');
  await sleep(100);
  const viewMenu = await menuItems();
  for (const item of ['Split right', 'Split down', 'Open in new window', 'Move file to...', 'Bookmark', 'Copy path', 'Reveal file in navigation', 'Delete file'])
    check(viewMenu.includes(item), `the picture tab's More options has "${item}" (${JSON.stringify(viewMenu)})`);
  await choose('Reveal file in navigation');
  await sleep(300);
  const row = '.nav-files-container:not(.bookmarks-list) .nav-file-title[data-path="SX/pic.png"]';
  check(await run((row) => !!document.querySelector(row), row), 'Reveal file in navigation shows the picture in the file list');
  // SX review r1: how soon the menu is there after the right-click, and that it does not animate in.
  await run(() => {
    window.__sxMenu = { context: null, shown: null };
    document.addEventListener('contextmenu', () => { window.__sxMenu.context = performance.now(); }, { capture: true, once: true });
    const seen = new MutationObserver(() => {
      if (document.querySelector('.menu')) { window.__sxMenu.shown = performance.now(); seen.disconnect(); }
    });
    seen.observe(document.body, { childList: true, subtree: true });
  });
  await click(row, 'right');
  await sleep(100);
  const opened = await run(() => {
    const menu = document.querySelector('.menu'), style = menu && getComputedStyle(menu);
    return { menu: !!menu, after: window.__sxMenu.shown - window.__sxMenu.context, animation: style?.animationName, transition: style?.transitionDuration };
  });
  const treeMenu = await menuItems();
  check(opened.menu && opened.after >= 0 && opened.after < 50 && opened.animation === 'none' && /^0s(, 0s)*$/.test(opened.transition),
    `a right-click on the picture in the file list opens its menu at once, with no animation (${JSON.stringify(opened)})`);
  for (const item of ['Open in new tab', 'Open to the right', 'Open in new window', 'Make a copy', 'Move file to...', 'Copy path', 'Delete'])
    check(treeMenu.includes(item), `the picture's file-list menu has "${item}" (${JSON.stringify(treeMenu)})`);
  await choose('Make a copy');
  await sleep(800);
  const copied = await run(async () => {
    const { api } = await import('/src/api.ts');
    const [a, b] = await Promise.all(['SX/pic.png', 'SX/pic 1.png'].map(async (p) => { try { return [...new Uint8Array(await api.readFileBytes(p))]; } catch { return null; } }));
    return { listed: ws.vault.files.map((f) => f.path).filter((p) => p.startsWith('SX/pic')), same: !!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]), active: ws.active.viewFile ?? ws.active.path };
  });
  check(copied.same && copied.listed.includes('SX/pic 1.png') && !copied.listed.some((p) => p.endsWith('.md')), `Make a copy writes "pic 1.png" with the picture's own bytes, no ".md" (${JSON.stringify(copied)})`);
  check(copied.active === 'SX/pic 1.png', `and opens the copy (${copied.active})`);
  // Each pane, left to right: its tabs' files and which is active (SX review r1: the open items are
  // checked by where the picture lands, not only by its being open).
  const panes = () => run(() => [...document.querySelectorAll('.mod-root .workspace-tabs')]
    .map((pane) => ({
      left: Math.round(pane.getBoundingClientRect().left),
      tabs: [...pane.querySelectorAll('.workspace-tab-header')].map((t) => t.textContent.trim()),
      active: pane.querySelector('.workspace-tab-header.is-active')?.textContent.trim() ?? null,
      focused: pane.classList.contains('mod-active'),
    }))
    .sort((a, b) => a.left - b.left));
  const before = await panes();
  await click(row, 'right');
  await sleep(100);
  await choose('Open in new tab');
  await sleep(500);
  const tabbed = await panes();
  check(tabbed.length === before.length && tabbed[0].tabs.includes('pic 1') && tabbed[0].tabs.includes('pic') && tabbed[0].tabs.length === before[0].tabs.length + 1 && tabbed[0].active === 'pic',
    `Open in new tab adds a tab for the picture beside the copy's, in the same pane (${JSON.stringify(tabbed)})`);
  await click(row, 'right');
  await sleep(100);
  await choose('Open to the right');
  await sleep(500);
  const split = await panes();
  check(split.length === tabbed.length + 1 && split[0].tabs.includes('pic 1') && split[1].left > split[0].left && split[1].tabs.length === 1 && split[1].tabs[0] === 'pic' && split[1].focused && !split[0].focused,
    `Open to the right opens the picture in a new pane right of the one holding the copy (${JSON.stringify(split)})`);
});
