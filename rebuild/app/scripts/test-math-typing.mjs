// Typing math: `$` pairs itself, `$$` makes a display pair, the closer is stepped over, Backspace
// and Enter finish the job; money, code and escapes are left alone; `\fr` lists TeX commands with a
// drawing of each; Tab moves between a command's fields; shortcuts (`//`, `@a`, `x1`, `mk`+Tab);
// Ctrl+M and Ctrl+Shift+M. Native key input into the real editor against the in-memory mock vault.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, key, press, click, point, move, check, open }) => {
  await open('Typing.md', 'first line\n', 250);
  await run(() => { ws.setMode('live'); });
  await click('.cm-line:first-child');
  await sleep(150);

  const doc = () => run(() => ws.view.state.doc.toString());
  const head = () => run(() => ws.view.state.selection.main.head);
  const state = async () => { const d = await doc(); const h = await head(); return d.slice(0, h) + '|' + d.slice(h); };
  const reset = async (text, anchor = text.length, to = anchor) => {
    await run((text, anchor, to) => {
      ws.view.dispatch({ changes: { from: 0, to: ws.view.state.doc.length, insert: text }, selection: { anchor, head: to } });
      ws.view.focus();
    }, text, anchor, to);
    await sleep(60);
  };
  const type = async text => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
    await sleep(40);
  };
  const ctrl = async (k, shift = false) => {
    const modifiers = shift ? 10 : 2;
    const code = `Key${k.toUpperCase()}`;
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: shift ? k.toUpperCase() : k, code, modifiers, windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0) });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, modifiers, windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0) });
    await sleep(80);
  };
  const count = sel => run(sel => document.querySelectorAll(sel).length, sel);
  const wait = async (sel, n = 1, ms = 5000) => { for (let t = 0; t < ms; t += 40) { if (await count(sel) >= n) return true; await sleep(40); } return false; };
  const is = async (want, message) => { const got = await state(); assert.equal(got, want, `${message} (got ${JSON.stringify(got)})`); console.log('PASS', message); };

  // ---- pairing
  await reset('');
  await type('$');
  await is('$|$', 'typing $ writes a pair with the caret between');
  await type('$');
  await is('$$|$$', 'typing $ again widens it to $$|$$');
  await press('Backspace');
  await is('$|$', 'Backspace in $$|$$ leaves the single pair');
  await press('Backspace');
  await is('|', 'Backspace in an empty pair removes both');

  await reset('');
  await type('$x^2$');
  await is('$x^2$|', 'typing a formula through steps over the closing $, leaving no extra one');
  await type(' and $$y$$');
  await is('$x^2$ and $$y$$|', 'a display pair typed through ends clean too');
  await reset('');
  await type('$a+b');
  await press('ArrowLeft'); await press('ArrowRight');
  await type('$');
  await is('$a+b$|', 'typing $ before the auto-inserted closer steps over it');

  await reset('');
  await type('$$');
  await press('Enter');
  await is('$$\n|\n$$', 'Enter in $$|$$ opens a block');
  await type('\\alpha');
  await press('Escape');
  await click('.cm-line:first-child');
  await run(() => ws.view.dispatch({ selection: { anchor: 0 } }));
  await sleep(300);
  check(await wait('.cm-math-block .katex-display'), 'that block is drawn once the caret is away');

  // ---- money, words, code, escapes
  await reset('');
  await type('it costs $5 and $10 today');
  await is('it costs $5 and $10 today|', 'money text types as typed: "$5 and $10"');
  await reset('');
  await type('abc$');
  await is('abc$|', 'no pairing straight after a letter');
  await reset('');
  await type('\\$');
  await is('\\$|', 'no pairing after a backslash');
  await reset('`a ` b', 3);
  await type('$');
  await is('`a $|` b', 'no pairing inside a code span');
  await reset('```\n\n```', 4);
  await type('$');
  await is('```\n$|\n```', 'no pairing inside a code block');
  await reset('x y', 0, 1);
  await type('$');
  assert.equal(await doc(), '$x$ y', 'selected text is wrapped in $…$');
  console.log('PASS selected text is wrapped in $…$');

  // ---- the command list
  await reset('');
  await type('$');
  await type('\\fr');
  check(await wait('.cm-tooltip.cm-math-suggest li'), 'typing \\fr in math opens the command list');
  check(await run(() => document.querySelector('.cm-math-suggest li[aria-selected] .cm-completionLabel')?.textContent.includes('\\frac')), 'the first command, \\frac, is picked');
  check(await wait('.cm-completionInfo .cm-math-info .katex'), 'the picked command is drawn beside the list');
  check(await run(() => {
    const el = document.querySelector('.cm-tooltip.cm-math-suggest');
    const s = getComputedStyle(el);
    return s.animationName === 'none' && parseFloat(s.transitionDuration) === 0 && parseFloat(s.opacity) === 1;
  }), 'the list opens with no animation');
  // CodeMirror ignores arrow keys and Enter for 75 ms after a list opens, so a key typed by accident goes through.
  await sleep(120);
  const picked = () => run(() => document.querySelector('.cm-math-suggest li[aria-selected] .cm-completionLabel')?.textContent ?? null);
  await press('ArrowDown');
  await sleep(150);
  const second = await picked();
  check(second !== null && second !== '\\frac', 'arrow keys move through the commands');
  await press('ArrowUp');
  await press('Enter');
  await sleep(100);
  assert.equal(await doc(), '$\\frac{num}{den}$', 'Enter inserts \\frac{num}{den}');
  console.log('PASS Enter inserts \\frac with its fields');
  await type('1');
  await press('Tab');
  await type('2');
  await press('Tab');
  await is('$\\frac{1}{2}|$', 'Tab moves from field to field and ends after the command');
  await press('Tab');
  await is('$\\frac{1}{2}$|', 'one more Tab steps out past the closing $');

  await reset('');
  await type('$\\alpha');
  await sleep(150);
  check(await count('.cm-tooltip.cm-math-suggest') === 0, 'a command typed out in full does not hold the list open');
  await reset('plain \\fr', 9);
  await sleep(100);
  await type('a');
  check(await count('.cm-tooltip.cm-math-suggest') === 0, 'outside math there is no command list');

  // ---- shortcuts
  await reset('');
  await type('$//');
  assert.equal(await doc(), '$\\frac{}{}$', '// makes a fraction');
  console.log('PASS // makes \\frac{}{}');
  await type('a');
  await press('Tab');
  await type('b');
  await is('$\\frac{a}{b|}$', 'typing fills the fields in order');
  await reset('');
  await type('$@a+@b$');
  await is('$\\alpha+\\beta$|', '@a and @b give Greek letters');
  await reset('');
  await type('$x1$');
  await is('$x_1$|', 'x1 becomes x_1');
  await reset('');
  await type('$a<= b$');
  await is('$a\\le b$|', '<= gives \\le and the space after it is not doubled');
  await reset('');
  await type('$xsr$');
  await is('$x^{2}$|', 'sr after a name gives ^{2}');

  // ---- mk / dm, Tab out
  await reset('');
  await type('mk');
  await press('Tab');
  await is('$|$', 'mk then Tab starts inline math');
  await reset('');
  await type('dm');
  await press('Tab');
  await is('$$\n|\n$$', 'dm then Tab starts a block');
  await reset('$f(x)$', 4);
  await press('Tab');
  await is('$f(x)|$', 'Tab steps over a closing bracket inside math');
  await press('Tab');
  await is('$f(x)$|', 'and then over the closing $');
  await reset('a b', 3);
  await press('Tab');
  assert.ok((await doc()).includes('\t') || /^ +a b/.test(await doc()) || (await doc()).endsWith('  '), 'Tab outside math still indents as before');
  console.log('PASS Tab outside math is left to the editor');

  // ---- hotkeys
  await reset('abc def', 0, 3);
  await ctrl('m');
  assert.equal(await doc(), '$abc$ def', 'Ctrl+M wraps the selection');
  console.log('PASS Ctrl+M wraps the selection in $…$');
  await reset('abc def', 0, 3);
  await ctrl('m', true);
  assert.equal(await doc(), '$$\nabc\n$$\n def', 'Ctrl+Shift+M puts the selection in a $$ block');
  console.log('PASS Ctrl+Shift+M puts the selection in a $$ block');

  // ---- the setting turns the shortcuts off, the pairing stays
  await run(() => settings.set('app.json', 'mathShortcuts', false));
  await sleep(200);
  await reset('');
  await type('$//');
  await is('$//|$', 'with Math shortcuts off, // stays as typed');
  await run(() => settings.set('app.json', 'autoPairMarkdown', false));
  await sleep(200);
  await reset('');
  await type('$');
  await is('$|', 'with Auto-pair Markdown syntax off, $ is just a dollar');
  await run(() => { settings.set('app.json', 'mathShortcuts', true); settings.set('app.json', 'autoPairMarkdown', true); });
});
