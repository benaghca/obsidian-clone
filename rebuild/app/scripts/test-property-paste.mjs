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
  'pick: Pick [[PqTarget]] today',
  'plain: no links here',
  'quoted: "first\\n  second"',
  'spaced: "A\u00a0B"',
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
  /** Make insertText return false, throw, report success without inserting ('noop'), or insert and then fail; undo with `unstub`. */
  const stub = (how) => run((how) => {
    const original = Document.prototype.execCommand;
    window.__pqRestore = () => { document.execCommand = original; };
    document.execCommand = function (command, ...rest) {
      if (command !== 'insertText') return original.call(this, command, ...rest);
      // 'insert-false' / 'insert-throws': the text goes in, then the command still reports failure.
      if (how.startsWith('insert-')) original.call(this, command, ...rest);
      if (how.endsWith('throws')) throw new DOMException('refused', 'NotSupportedError');
      return how === 'noop';
    };
  }, how);
  const unstub = () => run(() => window.__pqRestore());
  /** The selection in the field with key `key`: collapsed, and its offset from the field's start. */
  const caret = (key) => run((sel) => {
    const el = document.querySelector(sel), s = getSelection(), r = document.createRange();
    r.selectNodeContents(el);
    r.setEnd(s.focusNode, s.focusOffset);
    return { collapsed: s.isCollapsed, at: r.toString().length, length: el.textContent.length };
  }, value(key));
  /** Real Shift+ArrowLeft presses: select `n` characters before the caret. */
  const selectBack = async (n) => { for (let i = 0; i < n; i++) await press('ArrowLeft', 8); };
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
  for (const how of ['false', 'throws', 'noop', 'insert-false', 'insert-throws']) {
    await stub(how);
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
    await unstub();
  }

  // 4. The same field type adds a list item: a refused command still gets the pasted item in.
  await stub('false');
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
  await unstub();

  // 5. Paste over a selection with a command that reports success and inserts nothing:
  // the selection is still replaced, and Enter saves exactly that.
  await stub('noop');
  let base = await disk();
  await copy('one\ntwo');
  await clickEnd('pick');
  await selectBack('today'.length);
  check(await run(() => getSelection().toString()) === 'today', 'Shift+Left selects "today" in the value');
  await ctrlKey('v', 'paste');
  check((await field('pick')).text === 'Pick [[PqTarget]] one two', `a no-op command still replaces the selection (${JSON.stringify((await field('pick')).text)})`);
  await press('Enter');
  await wait(async () => line(await disk(), 'pick') === 'pick: Pick [[PqTarget]] one two', `the replaced selection was not saved: ${line(await disk(), 'pick')}`);
  check((await settled()).disk === base.replace('pick: Pick [[PqTarget]] today', 'pick: Pick [[PqTarget]] one two'), 'only the selected words changed in the file');
  await unstub();

  // 6. The command replaces a selection with the same text: nothing is inserted twice and nothing is written.
  base = await disk();
  await copy('one\ntwo');
  await clickEnd('pick');
  await selectBack('one two'.length);
  await run(() => { window.__pqInputs = 0; document.addEventListener('input', () => window.__pqInputs++, { capture: true }); });
  await ctrlKey('v', 'paste');
  check((await field('pick')).text === 'Pick [[PqTarget]] one two', `a replacement with the same text leaves the value as it was (${JSON.stringify((await field('pick')).text)})`);
  check(await run(() => window.__pqInputs) === 1, `the paste is one input, not a second insert (${await run(() => window.__pqInputs)})`);
  let at = await caret('pick');
  check(at.collapsed && at.at === at.length, `the caret is after the paste, nothing left selected (${JSON.stringify(at)})`);
  await press('Enter');
  let same = await settled();
  check(same.doc === base && same.disk === base, 'leaving the unchanged value writes nothing');

  // 6b. The same with a command that reports success and does nothing: the selection is not left behind.
  await stub('noop');
  await copy('one\ntwo');
  await clickEnd('pick');
  await selectBack('one two'.length);
  await ctrlKey('v', 'paste');
  check((await field('pick')).text === 'Pick [[PqTarget]] one two', 'a no-op command over the same text leaves the value as it was');
  at = await caret('pick');
  check(at.collapsed && at.at === at.length, `the caret is after the paste with a no-op command too (${JSON.stringify(at)})`);
  await press('Enter');
  same = await settled();
  check(same.doc === base && same.disk === base, 'and leaving it writes nothing');
  await unstub();

  // 7. A selection that runs out of the field: only the field's part is replaced, nothing outside it.
  base = await disk();
  const plainWas = line(base, 'plain').slice('plain: '.length);
  await copy('x\ny');
  await clickEnd('plain');
  await run((sel) => {
    const text = document.querySelector(sel).firstChild;
    const outside = document.querySelector('.property[data-key="items"] .property-key input, .property[data-key="items"] .property-key');
    getSelection().setBaseAndExtent(text, 3, outside, 0);
  }, value('plain'));
  check(await run((sel) => document.activeElement === document.querySelector(sel), value('plain')), 'the field keeps focus with the selection running out of it');
  await ctrlKey('v', 'paste');
  check((await field('plain')).text === `${plainWas.slice(0, 3)}x y`, `the paste replaces the field's part of the selection only (${JSON.stringify((await field('plain')).text)})`);
  check(await run(() => !!document.querySelector('.property[data-key="items"]') && document.querySelector('.property[data-key="items"] .property-pill')?.textContent.includes('one')), 'the next row is untouched');
  await press('Enter');
  await wait(async () => line(await disk(), 'plain') === `plain: ${plainWas.slice(0, 3)}x y`, `the clamped paste was not saved: ${line(await disk(), 'plain')}`);
  check((await settled()).disk === base.replace(`plain: ${plainWas}`, `plain: ${plainWas.slice(0, 3)}x y`), 'only that value changed in the file');

  // 8. A quoted value with an escaped line break and indentation, through the fallback:
  // the paste is saved with the value's own break and spaces kept, and Escape writes nothing.
  await stub('false');
  base = await disk();
  check(line(base, 'quoted') === 'quoted: "first\\n  second"', 'the fixture holds an escaped line break and indentation');
  await copy('x\ny');
  await clickEnd('quoted');
  await ctrlKey('v', 'paste');
  check((await field('quoted')).text === 'first\n  secondx y', `the fallback lands after the value's own break and spaces (${JSON.stringify((await field('quoted')).text)})`);
  await press('Enter');
  await wait(async () => line(await disk(), 'quoted') === 'quoted: "first\\n  secondx y"', `the quoted paste was not saved exactly: ${line(await disk(), 'quoted')}`);
  check((await settled()).disk === base.replace('quoted: "first\\n  second"', 'quoted: "first\\n  secondx y"'), 'saved as a quoted string with its \\n and indentation, nothing else changed');
  base = await disk();
  await copy('p\nq');
  await clickEnd('quoted');
  await ctrlKey('v', 'paste');
  check((await field('quoted')).text === 'first\n  secondx yp q', 'a second fallback paste lands');
  await press('Escape');
  if ((await field('quoted')).active) await press('Escape'); // the first may only close the suggestions
  check((await field('quoted')).text === 'first\n  secondx y', `Escape puts the value back (${JSON.stringify((await field('quoted')).text)})`);
  const escaped = await settled();
  check(escaped.doc === base && escaped.disk === base, 'after Escape the source is exactly as before');
  await unstub();

  // 9. A value that holds a no-break space: an exact paste keeps the browser's own result,
  // so Ctrl+Z still takes it out, and leaving writes nothing.
  base = await disk();
  check(line(base, 'spaced') === 'spaced: "A\u00a0B"', 'the fixture holds a no-break space');
  await copy('c\nd');
  await clickEnd('spaced');
  await ctrlKey('v', 'paste');
  check((await field('spaced')).text === 'A\u00a0Bc d', `the paste lands next to the no-break space (${JSON.stringify((await field('spaced')).text)})`);
  await ctrlKey('z', 'undo');
  check((await field('spaced')).text === 'A\u00a0B', `Ctrl+Z takes that paste back out (${JSON.stringify((await field('spaced')).text)})`);
  await press('Enter');
  same = await settled();
  check(same.doc === base && same.disk === base, 'after the undo, leaving writes nothing');

  // 10. Select the no-break space and paste a bare line break with a command that does nothing:
  // the space still replaces it, and Enter saves A B (an ASCII space; the writer needs no quotes now).
  await stub('noop');
  await copy('\n');
  await clickEnd('spaced');
  await press('ArrowLeft');
  await press('ArrowLeft', 8);
  check(await run(() => getSelection().toString()) === '\u00a0', 'Shift+Left selects the no-break space');
  await ctrlKey('v', 'paste');
  const spaced = (await field('spaced')).text;
  check(spaced === 'A B', `the pasted line break replaces the no-break space with a space (${JSON.stringify(spaced)})`);
  at = await caret('spaced');
  check(at.collapsed && at.at === 2, `the caret is after the pasted space (${JSON.stringify(at)})`);
  // The value suggestions open on the input; the old "A\u00a0B" ranks first, so close them before Enter.
  const offered = await run(() => [...document.querySelectorAll('.suggestion-container.mod-property-value .suggestion-title')].map((e) => e.textContent));
  if (offered.length) await press('Escape');
  check((await field('spaced')).text === 'A B' && (await field('spaced')).active, `closing the suggestions keeps the edit (offered ${JSON.stringify(offered)})`);
  await press('Enter');
  await wait(async () => line(await disk(), 'spaced') === 'spaced: A B', `the replaced space was not saved: ${JSON.stringify(line(await disk(), 'spaced'))}`);
  check((await settled()).disk === base.replace('spaced: "A\u00a0B"', 'spaced: A B'), 'only that value changed in the file, its space now ASCII');
  await unstub();
}, { height: 800 });
