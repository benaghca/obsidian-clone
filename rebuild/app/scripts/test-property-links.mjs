// S1208 PP: [[links]] in a text property of the note's Properties block.
// Headless Chromium at 1280×800, real pointer and keyboard, scratch mock vault.
// While the value is not being edited its links are links: a click opens the
// note, Ctrl+hover previews it, Tab reaches it and Enter follows it. A click
// beside them edits the text as written. The front matter is never rewritten
// unless the text is changed.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

const NOTE = 'PpDir/PpNote.md';
const SOURCE = [
  '---',
  'related: See [[PpTarget]] and [[PpTarget#Part|the part]] today',
  'up: "[[../PpTop]]"',
  'plain: no links here',
  'caret: See [[PpTarget]] and [[PpTop]] today',
  'multi: "See [[PpTarget]]\\n  Second line"',
  'nested: "See [[unfinished and [[PpTarget]]"',
  '---',
  'Body.',
  '',
].join('\n');

await withBrowser(async ({ send, run, move, click, press, key, chord, check }) => {
  const wait = async (test, label) => {
    for (let i = 0; i < 80; i++) { if (await test()) return; await sleep(25); }
    assert.fail(label);
  };
  const disk = () => run(async (path) => (await import('/src/api.ts')).api.readNote(path), NOTE);
  const value = (key) => `.property[data-key="${key}"] .property-value .property-text`;
  const links = (key) => run((sel) => [...document.querySelectorAll(`${sel} .property-link`)].map((a) => [a.textContent, a.dataset.href]), value(key));
  const center = (sel, i = 0) => run((sel, i) => {
    const r = document.querySelectorAll(sel)[i].getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  }, sel, i);
  const field = (key) => run((sel) => {
    const el = document.querySelector(sel);
    const s = getSelection();
    return { active: document.activeElement === el, editing: el.isContentEditable, text: el.textContent, links: el.querySelectorAll('.property-link').length, at: s.anchorNode && el.contains(s.anchorNode) ? s.anchorOffset : -1, collapsed: s.isCollapsed };
  }, value(key));
  /** The point at the left edge of character `i` of the shown text node that reads `piece`. */
  const charAt = (key, piece, i) => run((sel, piece, i) => {
    const node = [...document.querySelector(sel).childNodes].find((n) => n.nodeType === 3 && n.textContent === piece);
    const g = document.createRange();
    g.setStart(node, i);
    g.setEnd(node, i + 1);
    const r = g.getBoundingClientRect();
    return { x: r.left + 1, y: r.top + r.height / 2 };
  }, value(key), piece, i);
  const rightClick = async (p) => {
    await move(p);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...p, button: 'right', clickCount: 1 });
  };
  // The editor's copy changes at once; the file follows after the 300 ms save delay.
  const docText = () => run((path) => ws.editors.doc(path)?.toString(), NOTE);
  const same = async (base) => (await docText()) === base && (await disk()) === base;
  const settled = async () => { await sleep(700); return { doc: await docText(), disk: await disk() }; };
  const away = async () => click(await run(() => {
    const line = [...document.querySelectorAll('.cm-line')].find((l) => l.textContent === 'Body.');
    const r = line.getBoundingClientRect();
    return { x: r.x + 20, y: r.y + r.height / 2 };
  }));
  const reopen = async () => {
    await run((path) => ws.open(path), NOTE);
    await wait(async () => (await links('related')).length >= 2, 'the note did not come back with its links');
  };

  await run(async (note, source) => {
    const { api } = await import('/src/api.ts');
    await api.createFolder('PpDir');
    await api.createNote('PpTarget.md', '# Target\n\n## Part\n\nTarget body.\n');
    await api.createNote('PpTop.md', 'Top body.\n');
    // Another note's value for "nested", so that field has a suggestion to show.
    await api.createNote('PpOther.md', '---\nnested: Seen elsewhere\n---\nOther.\n');
    await api.createNote(note, source);
    await ws.vault.refreshFiles();
    await ws.vault.refreshLinks();
    await ws.open(note);
  }, NOTE, SOURCE);
  await wait(async () => !!(await run((sel) => document.querySelector(sel), value('plain'))), 'the Properties block did not draw');

  // Shown as links while not edited; the plain value is untouched.
  check(JSON.stringify(await links('related')) === JSON.stringify([['PpTarget', 'PpTarget'], ['the part', 'PpTarget#Part']]),
    `a text value's [[links]] are links, alias and heading kept (${JSON.stringify(await links('related'))})`);
  check(await run((sel) => document.querySelector(sel).textContent, value('related')) === 'See PpTarget and the part today', 'the text around the links reads as written');
  check(JSON.stringify(await links('up')) === JSON.stringify([['../PpTop', '../PpTop']]), 'a quoted relative link is a link');
  check(await run((sel) => document.querySelector(sel).textContent === 'no links here' && !document.querySelector(`${sel} .property-link`), value('plain')), 'a value without links is plain text');
  check(await disk() === SOURCE, 'drawing the links writes nothing');
  check(JSON.stringify(await links('nested')) === JSON.stringify([['PpTarget', 'PpTarget']]) && await run((sel) => document.querySelector(sel).textContent, value('nested')) === 'See [[unfinished and PpTarget',
    'an unclosed [[ stays text and the link after it is the link');

  // Right-click: the property menu, up in the same frame on its first open. No link followed, nothing edited.
  check(await run(() => !document.querySelector('.menu')), 'no menu has been opened yet');
  await run(() => {
    window.__pp = { ctx: 0, menu: 0 };
    addEventListener('contextmenu', () => { window.__pp.ctx = performance.now(); }, { capture: true, once: true });
    const seen = new MutationObserver(() => { if (document.querySelector('.menu')) { window.__pp.menu = performance.now(); seen.disconnect(); } });
    seen.observe(document.body, { childList: true, subtree: true });
  });
  await rightClick(await center(`${value('related')} .property-link`));
  const menu = await run(() => ({
    titles: [...document.querySelectorAll('.menu .menu-item-title')].map((e) => e.textContent),
    lag: window.__pp.menu - window.__pp.ctx,
    path: ws.active.path,
    editing: document.querySelector('.property[data-key="related"] .property-text').isContentEditable,
  }));
  check(['Property type', 'Cut', 'Copy', 'Paste', 'Remove'].every((t) => menu.titles.includes(t)), `right-click on a link opens the property menu (${menu.titles.join(', ')})`);
  check(menu.lag >= 0 && menu.lag < 16, `the menu is up within a frame of the right-click, first open (${menu.lag.toFixed(1)} ms)`);
  check(menu.path === NOTE && !menu.editing, 'right-click on a link neither follows it nor edits the value');
  await press('Escape');
  await wait(async () => run(() => !document.querySelector('.menu')), 'Escape did not close the menu');
  await rightClick(await charAt('related', 'See ', 1));
  const beside = await field('related');
  check(await run(() => !!document.querySelector('.menu')) && !beside.editing && beside.links === 2, 'right-click beside the links opens the menu and keeps them shown');
  await press('Escape');
  await wait(async () => run(() => !document.querySelector('.menu')), 'Escape did not close the second menu');
  check(await same(SOURCE), 'right-clicks write nothing');

  // Hover without Ctrl: no preview, the pointer cursor. Ctrl+hover: the preview.
  const first = await center(`${value('related')} .property-link`);
  await move(first);
  await sleep(450);
  check(await run(() => !document.querySelector('.hover-popover')), 'a plain hover opens no preview');
  check(await run((sel) => getComputedStyle(document.querySelector(sel)).cursor === 'pointer', `${value('related')} .property-link`), 'a link shows the pointer cursor');
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...first, modifiers: 2 });
  await wait(async () => run(() => !!document.querySelector('.hover-popover')), 'Ctrl+hover did not preview the link');
  check(await run(() => document.querySelector('.hover-popover').textContent.includes('Target body')), 'Ctrl+hover previews the linked note');
  await press('Escape');
  await move({ x: 5, y: 700 });
  await sleep(250);

  // A click follows the link and leaves the text alone.
  await click(first);
  await wait(async () => run(() => ws.active.path === 'PpTarget.md'), 'a click on the link did not open the note');
  check(true, 'a click on a link opens its note');
  check(await disk() === SOURCE, 'following a link writes nothing');
  await reopen();
  await click(await center(`${value('up')} .property-link`));
  await wait(async () => run(() => ws.active.path === 'PpTop.md'), 'the relative link did not open ../PpTop');
  check(true, 'a relative link opens from the note\'s folder');
  await reopen();

  // Ctrl+click opens a new tab and keeps this one.
  const tabs = await run(() => ws.activeGroup.tabs.length);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...first, button: 'left', clickCount: 1, modifiers: 2 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...first, button: 'left', clickCount: 1, modifiers: 2 });
  await wait(async () => run((n) => ws.activeGroup.tabs.length === n + 1, tabs), 'Ctrl+click did not open a new tab');
  check(await run(() => ws.activeGroup.tabs.some((t) => t.path === 'PpTarget.md')), 'Ctrl+click opens the link in a new tab');
  await reopen();

  // A click beside the links edits the text as written, caret where clicked.
  const end = await run((sel) => {
    const el = document.querySelector(sel);
    const r = el.getBoundingClientRect();
    const last = el.lastChild;
    const range = document.createRange();
    range.setStart(last, last.length - 1);
    range.setEnd(last, last.length);
    const c = range.getBoundingClientRect();
    // Just past the last character, still inside the field.
    return { x: Math.min(c.right + 4, r.right - 2), y: c.top + c.height / 2 };
  }, value('related'));
  await click(end);
  const editing = await run((sel) => {
    const el = document.querySelector(sel);
    const s = getSelection();
    return { active: document.activeElement === el, text: el.textContent, links: el.querySelectorAll('.property-link').length, editable: el.isContentEditable, at: s.anchorNode && el.contains(s.anchorNode) ? s.anchorOffset : -1 };
  }, value('related'));
  check(editing.active && editing.editable && editing.links === 0 && editing.text === 'See [[PpTarget]] and [[PpTarget#Part|the part]] today',
    `a click beside the links edits the raw text (${JSON.stringify(editing)})`);
  check(editing.at === editing.text.length, `the caret is where the click was, at the end (${editing.at})`);
  await send('Input.insertText', { text: ' and [[PpTop]]' });
  await press('Enter');
  const typed = 'related: See [[PpTarget]] and [[PpTarget#Part|the part]] today and [[PpTop]]';
  await wait(async () => (await disk()).includes(typed), 'typing in the value did not save');
  check((await disk()) === SOURCE.replace(/^related: .*$/m, typed), 'typed text is saved as written, the other lines untouched');
  await wait(async () => (await links('related')).length === 3, 'the edited value did not show its links again');
  check(true, 'after Enter the value shows its links again, the new one included');

  // Escape while editing puts the links back and writes nothing.
  const before = await disk();
  await click(await run((sel) => {
    const el = document.querySelector(sel);
    const r = el.firstChild.nodeType === 3 ? (() => { const g = document.createRange(); g.selectNodeContents(el.firstChild); return g.getBoundingClientRect(); })() : el.getBoundingClientRect();
    return { x: r.x + 3, y: r.y + r.height / 2 };
  }, value('related')));
  check(await run((sel) => document.activeElement === document.querySelector(sel) && document.querySelector(sel).textContent.startsWith('See [[PpTarget]]'), value('related')), 'a click on the text before the links edits it too');
  await send('Input.insertText', { text: 'x' });
  await press('Escape');
  await sleep(60);
  check(await same(before) && (await links('related')).length === 3, 'Escape drops the edit and shows the links again');

  // A click beside a link puts the caret exactly there: typing needs no caret move first.
  await click(await charAt('caret', ' and ', 3));
  check((await field('caret')).at === 19, `a click before the "d" of "and" puts the caret there in the raw text (${(await field('caret')).at})`);
  await send('Input.insertText', { text: 'X' });
  await press('Enter');
  await wait(async () => (await disk()).includes('caret: See [[PpTarget]] anXd [[PpTop]] today'), `typing at the click went elsewhere: ${(await disk()).split('\n').find((l) => l.startsWith('caret:'))}`);
  check(true, 'text typed at the click lands there');
  await wait(async () => (await links('caret')).length === 2, 'the caret value did not show its links again');
  // In the field's padding above a link's label the browser names the label's text: the caret goes to that end of the link.
  const pad = await run((sel) => {
    const el = document.querySelector(sel);
    const a = el.querySelector('.property-link');
    const er = el.getBoundingClientRect(), ar = a.getBoundingClientRect();
    const p = { x: ar.right - 3, y: er.top + 1 };
    return { ...p, field: document.elementFromPoint(p.x, p.y) === el, padding: getComputedStyle(el).paddingTop };
  }, value('caret'));
  check(pad.field, `the point is in the field's padding (${pad.padding}) above the link, not on it`);
  await click(pad);
  check((await field('caret')).at === 16, `a click above the end of a link puts the caret after its ]] (${(await field('caret')).at})`);
  await send('Input.insertText', { text: 'Y' });
  await press('Enter');
  await wait(async () => (await disk()).includes('caret: See [[PpTarget]]Y anXd [[PpTop]] today'), `typing beside the link went elsewhere: ${(await disk()).split('\n').find((l) => l.startsWith('caret:'))}`);
  check(true, 'text typed there lands right after the link, not at the end');
  await wait(async () => (await links('caret')).length === 2, 'the caret value did not show its links again');

  // A quoted value holding a YAML escape is never rewritten by entering and leaving it.
  const quoted = await disk();
  check(quoted.includes('multi: "See [[PpTarget]]\\n  Second line"'), 'the quoted value is on disk with its \\n escape and two spaces');
  await click(await charAt('multi', '\n  Second line', 3));
  const multi = await field('multi');
  check(multi.editing && multi.text === 'See [[PpTarget]]\n  Second line', `a click beside the link edits the decoded value (${JSON.stringify(multi.text)})`);
  await away();
  check(await docText() === quoted, 'leaving it unchanged leaves the note unchanged in the editor');
  const left = await settled();
  check(left.doc === quoted && left.disk === quoted, 'and the whole file byte for byte after the save delay');
  await wait(async () => (await links('multi')).length === 1, 'leaving the field did not show its link again');
  await click(await charAt('multi', '\n  Second line', 3));
  await send('Input.insertText', { text: 'zz' });
  await press('Escape');
  check(await docText() === quoted, 'Escape after typing leaves the note unchanged in the editor');
  await wait(async () => (await links('multi')).length === 1, 'Escape did not show the link again');
  await away();
  const escaped = await settled();
  check(escaped.doc === quoted && escaped.disk === quoted, 'and the whole file byte for byte after the save delay');

  // A real edit elsewhere in that value keeps its line break and the spaces after it (written as \n again).
  await click(await charAt('multi', '\n  Second line', 5));
  check((await field('multi')).at === 21, `a click before the "c" of "Second" puts the caret there (${(await field('multi')).at})`);
  await send('Input.insertText', { text: 'X' });
  await press('Enter');
  const edited = quoted.replace('multi: "See [[PpTarget]]\\n  Second line"', 'multi: "See [[PpTarget]]\\n  SeXcond line"');
  await wait(async () => (await disk()) === edited, `an edit saved with Enter changed more than the typed X: ${(await disk()).split('\n').find((l) => l.startsWith('multi:'))}`);
  check((await settled()).doc === edited, 'an edit saved with Enter keeps the value\'s line break and spaces; the file is exact');
  await wait(async () => (await links('multi')).length === 1, 'the edited value did not show its link again');
  // The same through a click away, with the caret placed at the end of the value.
  await click(await run((sel) => {
    const el = document.querySelector(sel);
    const last = el.lastChild, g = document.createRange();
    g.setStart(last, last.length - 1);
    g.setEnd(last, last.length);
    const c = g.getBoundingClientRect();
    return { x: c.right + 4, y: c.top + c.height / 2 };
  }, value('multi')));
  check((await field('multi')).at === 'See [[PpTarget]]\n  SeXcond line'.length, `a click after the last word puts the caret at the end (${(await field('multi')).at})`);
  await send('Input.insertText', { text: 's' });
  await away();
  const leftEdited = edited.replace('SeXcond line"', 'SeXcond lines"');
  await wait(async () => (await disk()) === leftEdited, `an edit saved by leaving changed more than the typed s: ${(await disk()).split('\n').find((l) => l.startsWith('multi:'))}`);
  check((await settled()).doc === leftEdited, 'an edit saved by clicking away keeps them too; the file is exact');
  await wait(async () => (await links('multi')).length === 1, 'the value did not show its link again after leaving');

  // Pasted text still comes in on one line (a pasted line break becomes a space), as before.
  await click(await charAt('multi', '\n  SeXcond lines', 3));
  await run((sel) => {
    const data = new DataTransfer();
    data.setData('text/plain', 'one\ntwo ');
    document.querySelector(sel).dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, value('multi'));
  await press('Enter');
  const pasted = leftEdited.replace('\\n  SeXcond lines"', '\\n  one two SeXcond lines"');
  await wait(async () => (await disk()) === pasted, `the paste was not saved on one line: ${(await disk()).split('\n').find((l) => l.startsWith('multi:'))}`);
  check(true, 'a pasted line break becomes a space; the value\'s own line break stays');
  await wait(async () => (await links('multi')).length === 1, 'the value did not show its link again after the paste');

  // With the suggestion list open over a pending edit, Escape closes the list first; the edit stays,
  // still being typed. A second Escape drops it, and nothing is written.
  const suggestBase = await disk();
  await click(await charAt('nested', 'See [[unfinished and ', 1));
  await chord('a');
  await send('Input.insertText', { text: 'Seen' });
  await wait(async () => run(() => !!document.querySelector('.mod-property-value .suggestion-item')), 'typing "Seen" did not list "Seen elsewhere"');
  check(await run(() => document.querySelector('.mod-property-value').textContent.includes('Seen elsewhere')), 'a pending edit shows the vault\'s values for the name');
  await press('Escape');
  const once = await field('nested');
  check(await run(() => !document.querySelector('.mod-property-value')) && once.active && once.editing && once.text === 'Seen',
    `the first Escape closes the list and keeps the pending edit in the field (${JSON.stringify(once)})`);
  check(await same(suggestBase), 'the first Escape writes nothing');
  await press('Escape');
  await wait(async () => (await links('nested')).length === 1, 'the second Escape did not drop the edit');
  await away();
  check(JSON.stringify(await settled()) === JSON.stringify({ doc: suggestBase, disk: suggestBase }), 'the second Escape drops the edit: leaving afterwards writes nothing');

  // The link after an unclosed [[ opens its own note; no note named after the broken text is made.
  await click(await center(`${value('nested')} .property-link`));
  await wait(async () => run(() => ws.active.path === 'PpTarget.md'), 'the link after an unclosed [[ did not open PpTarget');
  check(await run(() => !ws.vault.files.some((f) => f.path.includes('unfinished'))), 'the link after an unclosed [[ opens PpTarget and creates nothing');
  await reopen();

  // Drag: a press beside the links starts editing at the press point, a drag selects nothing and writes nothing.
  const dragBase = await disk();
  const dragFrom = await charAt('related', 'See ', 1);
  const dragTo = await run((sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.right - 6, y: r.y + r.height / 2 }; }, value('related'));
  await move(dragFrom);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...dragFrom, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 6; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: dragFrom.x + (dragTo.x - dragFrom.x) * i / 6, y: dragFrom.y, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...dragTo, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(50);
  const dragged = await field('related');
  check(dragged.active && dragged.editing && dragged.at === 1 && dragged.collapsed, `a drag across the value edits it with the caret at the press (${JSON.stringify(dragged)})`);
  check(await run(() => ws.active.path) === NOTE && await same(dragBase), 'the drag follows no link and writes nothing');
  // The unchanged value is its own suggestion, so the first Escape may only close that list (as in any value field).
  const listed = await run(() => !!document.querySelector('.mod-property-value'));
  await press('Escape');
  if (listed) await press('Escape');
  await wait(async () => (await links('related')).length === 3, 'Escape after the drag did not show the links');
  check(await same(dragBase), `Escape after the drag writes nothing (suggestions were ${listed ? '' : 'not '}open)`);
  // A drag that starts on a link and ends beside it follows nothing and edits nothing.
  const onLink = await center(`${value('related')} .property-link`);
  await move(onLink);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...onLink, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 6; i++) await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: onLink.x + (dragTo.x - onLink.x) * i / 6, y: onLink.y, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...dragTo, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(80);
  check(await run(() => ws.active.path) === NOTE && !(await field('related')).editing && await same(dragBase), 'a drag off a link follows nothing and edits nothing');

  // Keyboard: Tab from the name field reaches the links, Enter follows one.
  await click(await center('.property[data-key="related"] .property-key input'));
  await press('Tab');
  check(await run(() => document.activeElement?.classList.contains('property-link') && document.activeElement.textContent === 'PpTarget'), 'Tab from the name reaches the first link');
  await press('Tab');
  check(await run(() => document.activeElement?.textContent === 'the part'), 'the next Tab reaches the next link');
  await press('Enter');
  await wait(async () => run(() => ws.active.path === 'PpTarget.md'), 'Enter on a link did not follow it');
  check(true, 'Enter on a focused link follows it');
  await reopen();

  // Enter on the row edits the value (the raw text), as before.
  await run(() => document.querySelector('.property[data-key="related"]').focus());
  await press('Enter');
  check(await run((sel) => document.activeElement === document.querySelector(sel) && document.querySelector(sel).isContentEditable && document.querySelector(sel).textContent.includes('[[PpTop]]'), value('related')), 'Enter on the row edits the raw value');
  await press('Escape');
  await key('Escape', 0, 'keyUp');
  check(true, 'done');
}, { height: 800 });
