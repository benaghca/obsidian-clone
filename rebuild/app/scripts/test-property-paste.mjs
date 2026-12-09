// S1208 PQ: a multiline paste into a Properties value, from the real clipboard.
// Headless Chromium at 1280×800, real pointer and keyboard. The clipboard is
// filled by a real Ctrl+C in a scratch textarea; Ctrl+V and Ctrl+Z are real key
// presses that run the browser's own paste and undo, so the paste event is
// trusted and its clipboardData comes from the clipboard.
//
// A pasted line break becomes a space (a value takes new text on one line).
// The paste lands even where the editable host refuses the insertText editing
// command (simulated: it returns false, throws, or reports success without
// inserting anything), and the stored front matter is written as before.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

const NOTE = 'PqNote.md';
const SOURCE = [
  '---',
  'related: See [[PqTarget]] today',
  'plain: no links here',
  'items:',
  '  - one',
  '---',
  'Body.',
  '',
].join('\n');

await withBrowser(async ({ send, run, click, press, check }) => {
  const wait = async (test, label) => {
    for (let i = 0; i < 80; i++) { if (await test()) return; await sleep(25); }
    assert.fail(label);
  };
  const disk = () => run(async (path) => (await import('/src/api.ts')).api.readNote(path), NOTE);
  const docText = () => run((path) => ws.editors.doc(path)?.toString(), NOTE);
  const value = (key) => `.property[data-key="${key}"] .property-value .property-text`;
  const field = (key) => run((sel) => {
    const el = document.querySelector(sel);
    return { active: document.activeElement === el, editing: el.isContentEditable, text: el.textContent };
  }, value(key));
  const links = (key) => run((sel) => document.querySelectorAll(`${sel} .property-link`).length, value(key));
  /** Ctrl+<letter> as a real key press that runs the browser's editing command. */
  const ctrlKey = async (letter, command) => {
    const base = { key: letter, code: `Key${letter.toUpperCase()}`, windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0), modifiers: 2 };
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base, commands: [command] });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await sleep(60);
  };
  /** Put `text` on the clipboard with a real Ctrl+C in a scratch textarea, then remove it. */
  const copy = async (text) => {
    await run((text) => {
      const t = document.createElement('textarea');
      t.id = 'pq-clip';
      t.value = text;
      t.style.cssText = 'position:fixed;left:0;top:0;width:200px;height:60px;z-index:99999';
      document.body.append(t);
      t.focus();
      t.select();
    }, text);
    await ctrlKey('c', 'copy');
    await run(() => document.getElementById('pq-clip').remove());
  };
  /** A real click just past the last character of a value: editing, caret at the end. */
  const clickEnd = async (key) => {
    await click(await run((sel) => {
      const el = document.querySelector(sel);
      const r = el.getBoundingClientRect();
      const last = el.lastChild;
      const g = document.createRange();
      g.setStart(last, last.length - 1);
      g.setEnd(last, last.length);
      const c = g.getBoundingClientRect();
      return { x: Math.min(c.right + 4, r.right - 2), y: c.top + c.height / 2 };
    }, value(key)));
  };
  const settled = async () => { await sleep(700); return { doc: await docText(), disk: await disk() }; };
  const line = (text, key) => text.split('\n').find((l) => l.startsWith(`${key}:`));

  await run(async (note, source) => {
    const { api } = await import('/src/api.ts');
    await api.createNote('PqTarget.md', 'Target.\n');
    await api.createNote(note, source);
    await ws.vault.refreshFiles();
    await ws.vault.refreshLinks();
    await ws.open(note);
  }, NOTE, SOURCE);
  await wait(async () => (await links('related')) === 1, 'the Properties block did not draw');

  // The clipboard round trip itself works: a real Ctrl+V in a textarea gets the copied text back.
  await copy('one\ntwo');
  await run(() => {
    const t = document.createElement('textarea');
    document.body.append(t);
    t.focus();
    window.__pqProbe = t;
  });
  await ctrlKey('v', 'paste');
  const probe = await run(() => { const v = window.__pqProbe.value; window.__pqProbe.remove(); return v; });
  check(probe === 'one\ntwo', `a real Ctrl+C then Ctrl+V carries the text with its line break (${JSON.stringify(probe)})`);

  // 1. The usual path: the editing command inserts the text, on one line, and Enter saves it.
  await clickEnd('related');
  check((await field('related')).editing, 'a click after the text edits the value');
  await ctrlKey('v', 'paste');
  check((await field('related')).text === 'See [[PqTarget]] todayone two', `a multiline paste lands on one line (${JSON.stringify((await field('related')).text)})`);
  await press('Enter');
  const pasted = SOURCE.replace('related: See [[PqTarget]] today', 'related: See [[PqTarget]] todayone two');
  await wait(async () => (await disk()) === pasted, `the paste was not saved: ${line(await disk(), 'related')}`);
  const afterOne = await settled();
  check(afterOne.disk === pasted && afterOne.doc === pasted, 'the saved file is exact: the pasted text on the value\'s line, nothing else changed');
  await wait(async () => (await links('related')) === 1, 'the link did not show again after the paste');

  // 2. Undo: Ctrl+Z right after the paste puts the value back; leaving then writes nothing.
  const beforeUndo = await disk();
  await copy('three\nfour');
  await clickEnd('related');
  const typedBefore = (await field('related')).text;
  await ctrlKey('v', 'paste');
  check((await field('related')).text === `${typedBefore}three four`, `the second paste lands too (${JSON.stringify((await field('related')).text)})`);
  await ctrlKey('z', 'undo');
  check((await field('related')).text === typedBefore, `Ctrl+Z takes the paste back out (${JSON.stringify((await field('related')).text)})`);
  await press('Enter');
  const undone = await settled();
  check(undone.doc === beforeUndo && undone.disk === beforeUndo, 'after the undo, leaving the value writes nothing');
  await wait(async () => (await links('related')) === 1, 'the link did not show again after the undo');

  // 3. A host that refuses the editing command (false, a throw, or success with nothing
  // inserted): the paste still lands, and Enter saves it.
  for (const how of ['false', 'throws', 'noop']) {
    await run((how) => {
      const original = Document.prototype.execCommand;
      window.__pqRestore = () => { document.execCommand = original; };
      document.execCommand = function (command, ...rest) {
        if (command !== 'insertText') return original.call(this, command, ...rest);
        if (how === 'throws') throw new DOMException('refused', 'NotSupportedError');
        return how === 'noop'; // 'noop': reports success, inserts nothing
      };
    }, how);
    const base = await disk();
    const was = line(base, 'plain').slice('plain: '.length);
    await copy(`${how} one\n  ${how} two`);
    await clickEnd('plain');
    await ctrlKey('v', 'paste');
    const got = (await field('plain')).text;
    check(got === `${was}${how} one ${how} two`, `with insertText refused (${how}) the paste still lands, on one line (${JSON.stringify(got)})`);
    // Typing goes on from after the pasted text.
    await send('Input.insertText', { text: '!' });
    check((await field('plain')).text === `${was}${how} one ${how} two!`, `the caret is after the pasted text (${how})`);
    await press('Enter');
    await wait(async () => line(await disk(), 'plain') === `plain: ${was}${how} one ${how} two!`, `the refused-command paste was not saved (${how}): ${line(await disk(), 'plain')}`);
    const after = await settled();
    check(after.doc === after.disk && after.disk.replace(/^plain: .*$/m, '') === base.replace(/^plain: .*$/m, ''), `only that value changed, written as before (${how})`);
    await run(() => window.__pqRestore());
  }

  // 4. The same field type adds a list item: a refused command still gets the pasted item in.
  await run(() => {
    const original = Document.prototype.execCommand;
    window.__pqRestore = () => { document.execCommand = original; };
    document.execCommand = function (command, ...rest) { return command === 'insertText' ? false : original.call(this, command, ...rest); };
  });
  const listBase = await disk();
  await copy('two\nthree');
  await click(await run(() => {
    const r = document.querySelector('.property[data-key="items"] .property-value .property-text').getBoundingClientRect();
    return { x: r.x + 6, y: r.y + r.height / 2 };
  }));
  await ctrlKey('v', 'paste');
  check(await run(() => document.querySelector('.property[data-key="items"] .property-value .property-text').textContent) === 'two three', 'a paste into a list\'s add field lands on one line with the command refused');
  await press('Enter');
  await wait(async () => (await disk()).includes('items:\n  - one\n  - two three\n'), `the pasted list item was not saved: ${(await disk()).split('---')[1]}`);
  check((await settled()).disk === listBase.replace('items:\n  - one\n', 'items:\n  - one\n  - two three\n'), 'the item is added as an Obsidian list line, nothing else changed');
  await run(() => window.__pqRestore());
}, { height: 800 });
