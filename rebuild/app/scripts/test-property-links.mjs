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
  '---',
  'Body.',
  '',
].join('\n');

await withBrowser(async ({ send, run, move, click, press, key, check }) => {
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
  const reopen = async () => {
    await run((path) => ws.open(path), NOTE);
    await wait(async () => (await links('related')).length >= 2, 'the note did not come back with its links');
  };

  await run(async (note, source) => {
    const { api } = await import('/src/api.ts');
    await api.createFolder('PpDir');
    await api.createNote('PpTarget.md', '# Target\n\n## Part\n\nTarget body.\n');
    await api.createNote('PpTop.md', 'Top body.\n');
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
    return { x: c.right - 1, y: r.y + r.height / 2 };
  }, value('related'));
  await click(end);
  const editing = await run((sel) => {
    const el = document.querySelector(sel);
    const s = getSelection();
    return { active: document.activeElement === el, text: el.textContent, links: el.querySelectorAll('.property-link').length, editable: el.isContentEditable, at: s.anchorNode && el.contains(s.anchorNode) ? s.anchorOffset : -1 };
  }, value('related'));
  check(editing.active && editing.editable && editing.links === 0 && editing.text === 'See [[PpTarget]] and [[PpTarget#Part|the part]] today',
    `a click beside the links edits the raw text (${JSON.stringify(editing)})`);
  check(editing.at >= editing.text.length - 1, `the caret is where the click was (${editing.at})`);
  await press('End');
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
  check(await disk() === before && (await links('related')).length === 3, 'Escape drops the edit and shows the links again');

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
