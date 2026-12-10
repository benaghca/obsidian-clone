// S1208 RW: real keys and clicks in headless Chromium for what the RW day in the real app found
// in the Properties block.
// - A: "Add property", a list name ("tags", "aliases", or a name the vault keeps as a list) and
//   Enter put the caret in that property's value field, as for a text name, so the values typed
//   next are kept. Before, focus went to the row and the typing was dropped.
// - B: a value field's suggestion list closes when that field goes away or another field or the
//   note takes the focus. Before, adding two tags left the tag list floating over the app until
//   a restart, through tab switches, Escape and clicks.
// - F: Export to PDF puts the page back (theme, the note's mode, the print classes) once the print
//   dialog closes. WebKitGTK sends no afterprint, so before, the app stayed in the light print
//   theme and the note in Reading view after Print or Cancel. And a frame is painted after the
//   palette closes, before the blocking dialog opens; before, the palette stayed on screen behind it.
//   A second export before the first prints is ignored, so the first prints a prepared page and
//   the page is put back once.
// - K: Escape in a cell of a table that ends the note (with no, one or more final newlines, or blank
//   lines holding spaces) puts the caret on a paragraph line under it, after a blank line. Before,
//   the caret stayed at the end of the table's hidden last line, so typing went into the table's
//   source and Backspace deleted its pipes and cells out of sight.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

const NOTE = 'RwProps.md';
const SOURCE = '---\ntype: review\n---\nBody text here.\n\nSecond line.\n';

await withBrowser(async ({ send, run, click, press, chord, check, open }) => {
  const type = async (text) => {
    for (const c of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c, unmodifiedText: c, windowsVirtualKeyCode: c.toUpperCase().charCodeAt(0) });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: c, windowsVirtualKeyCode: c.toUpperCase().charCodeAt(0) });
    }
    await sleep(60);
  };
  const doc = () => run((path) => ws.editors.doc(path)?.toString(), NOTE);
  const focused = () => run(() => {
    const a = document.activeElement;
    return { part: a?.dataset?.part ?? null, key: a?.closest?.('.property')?.dataset.key ?? null };
  });
  const lists = () => run(() => [...document.querySelectorAll('.suggestion-container')].filter((b) => b.isConnected).length);
  const addProperty = async (name) => {
    await click('.workspace-tabs.mod-active .properties-add');
    await sleep(80);
    await type(name);
    await press('Enter');
    await sleep(150);
  };

  await open(NOTE, SOURCE, 300);

  // ---- A: a new list property takes the values typed after its name.
  await addProperty('tags');
  let f = await focused();
  check(f.key === 'tags' && f.part === 'add', `after naming "tags", the caret is in its value field (got ${JSON.stringify(f)})`);
  await type('review');
  await press('Enter');
  await sleep(120);
  await type('weekly');
  await press('Enter');
  await sleep(250);
  check(/\ntags:\n {2}- review\n {2}- weekly\n/.test(await doc()), `the typed tags are in the note: ${JSON.stringify(await doc())}`);

  // ---- B: the tag list goes away when the note takes the focus.
  await click({ x: 640, y: 10 });
  await sleep(50);
  const body = await run(() => {
    const line = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-line')].find((l) => l.textContent.includes('Second line'));
    const r = line.getBoundingClientRect();
    return { x: r.left + 20, y: r.top + r.height / 2 };
  });
  await click(body);
  await sleep(150);
  check(await lists() === 0, `no suggestion list is left after adding two tags and clicking the note (${await lists()} left)`);

  // An aliases property, the other built-in list, the same way.
  await addProperty('aliases');
  f = await focused();
  check(f.key === 'aliases' && f.part === 'add', `after naming "aliases", the caret is in its value field (got ${JSON.stringify(f)})`);
  await type('Weekly');
  await press('Enter');
  await sleep(250);
  check(/\naliases:\n {2}- Weekly\n/.test(await doc()), 'the typed alias is in the note');
  await press('Escape');
  await sleep(80);
  await click(body);
  await sleep(150);
  check(await lists() === 0, `no suggestion list is left after the alias (${await lists()} left)`);

  // Enter on a focused list row puts the caret in its value field, as on a text row.
  await run(() => document.querySelector('.workspace-tabs.mod-active .property[data-key="tags"]').focus());
  await press('Enter');
  await sleep(80);
  f = await focused();
  check(f.key === 'tags' && f.part === 'add', `Enter on the tags row puts the caret in its value field (got ${JSON.stringify(f)})`);
  await click(body);
  await sleep(150);

  // B on its own: click the tags field, add two tags (each redraws the row and drops the field
  // the list belongs to), then click the note. WebKit sends no blur for a focused field that is
  // removed, which is what stranded the list in the app; Chromium does, so blur is kept from the
  // Properties fields here, as in WebKit, and the list must close without it.
  await run(() => {
    window.__rwNoBlur = (e) => { if (e.target instanceof Element && e.target.matches('.property [data-part], [data-part="add"], [data-part="value"]')) e.stopImmediatePropagation(); };
    window.addEventListener('blur', window.__rwNoBlur, true);
  });
  const tagField = () => run(() => {
    const r = document.querySelector('.workspace-tabs.mod-active .property[data-key="tags"] [data-part="add"]').getBoundingClientRect();
    return { x: r.left + 10, y: r.top + r.height / 2 };
  });
  await click(await tagField());
  await sleep(100);
  await type('daily');
  await press('Enter');
  await sleep(150);
  await type('home');
  await press('Enter');
  await sleep(250);
  check(/\n {2}- daily\n {2}- home\n/.test(await doc()), `the clicked tags field took both tags: ${JSON.stringify(await doc())}`);
  await click(body);
  await sleep(150);
  check(await lists() === 0, `no suggestion list is left after adding tags in the clicked field and clicking the note (${await lists()} left)`);
  await run(() => window.removeEventListener('blur', window.__rwNoBlur, true));

  // A text property still takes its value the same way.
  await addProperty('status');
  f = await focused();
  check(f.key === 'status' && f.part === 'value', `after naming "status", the caret is in its value (got ${JSON.stringify(f)})`);
  await type('draft');
  await press('Enter');
  await sleep(250);
  check(/\nstatus: draft\n/.test(await doc()), 'the typed status is in the note');
  assert.equal(await lists(), 0, 'no suggestion list at the end');

  // ---- F: Export to PDF, with window.print() as WebKitGTK has it: it returns when the dialog
  // closes, and no beforeprint/afterprint is sent.
  const before = await run(() => ({ mode: ws.active.mode, theme: document.documentElement.className.match(/theme-\w+/)?.[0] }));
  await run(() => {
    window.__rw = { frames: -1, printed: null };
    let seen = false;
    new MutationObserver((_, obs) => {
      if (document.querySelector('.modal-container')) { seen = true; return; }
      if (!seen) return;
      obs.disconnect();
      window.__rw.frames = 0;
      const tick = () => { if (window.__rw.printed === null) { window.__rw.frames++; requestAnimationFrame(tick); } };
      requestAnimationFrame(tick);
    }).observe(document.body, { childList: true });
    window.print = () => {
      window.__rw.printed = { frames: window.__rw.frames, printing: document.body.classList.contains('is-printing'), mode: ws.active.mode };
    };
  });
  await chord('p');
  await sleep(150);
  await type('export to pdf');
  await sleep(150);
  await press('Enter');
  await sleep(400);
  const printed = await run(() => window.__rw.printed);
  check(printed?.printing === true && printed?.mode === 'reading', `Export to PDF printed the note in Reading view (${JSON.stringify(printed)})`);
  check(printed?.frames >= 1, `a frame was painted after the palette closed and before the print dialog (${JSON.stringify(printed)})`);
  const after = await run(() => ({ mode: ws.active.mode, theme: document.documentElement.className.match(/theme-\w+/)?.[0], printing: document.querySelectorAll('.is-printing, .print-path, .print-target').length }));
  check(after.printing === 0 && after.mode === before.mode && after.theme === before.theme,
    `after the dialog closes the page is as before: ${JSON.stringify(before)} -> ${JSON.stringify(after)}`);

  // Two exports before the first one prints (the command run again, on another pane, within two
  // frames): one print, of a page made ready for it, and the page put back after it, in the dark
  // theme the user had.
  await run(() => grove.run('workspace:split-vertical'));
  await sleep(300);
  const twice = await run(async () => {
    const root = document.documentElement;
    const light = root.classList.contains('theme-light');
    if (light) root.classList.replace('theme-light', 'theme-dark');
    const first = ws.active;
    const prints = [];
    window.print = () => prints.push({
      printing: document.body.classList.contains('is-printing'),
      targets: document.querySelectorAll('.print-target').length,
      mode: first.mode,
      light: root.classList.contains('theme-light'),
    });
    const modes = () => ws.tabs.map((t) => t.mode).join();
    const was = modes();
    grove.run('workspace:export-pdf');
    ws.activate(ws.tabs.find((t) => t !== first));
    grove.run('workspace:export-pdf');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const after = { modes: modes(), was, dark: root.classList.contains('theme-dark'), marked: document.querySelectorAll('.is-printing, .print-path, .print-target').length };
    if (light) root.classList.replace('theme-dark', 'theme-light');
    ws.closeTab(ws.active);
    return { prints, after };
  });
  check(twice.prints.length === 1 && twice.prints[0].printing && twice.prints[0].targets === 1 && twice.prints[0].mode === 'reading' && twice.prints[0].light,
    `two exports before the first prints make one print of one prepared pane (${JSON.stringify(twice.prints)})`);
  check(twice.after.marked === 0 && twice.after.dark && twice.after.modes === twice.after.was,
    `after two quick exports the page is put back (${JSON.stringify(twice.after)})`);

  // ---- K: leaving a table that ends the note: with no final newline, one (the usual file end), a
  // blank line already there, more blank lines, and blank lines holding spaces. The caret goes to
  // the line after the first blank line under the table, adding only the line breaks needed for it.
  const TABLE = '# Habits\n\n| Habit | Days |\n|---|---|\n| Running | 12 |';
  for (const [n, end, typed] of [
    ['', '', '\n\nafter'],
    ['1', '\n', '\n\nafter'],
    ['2', '\n\n', '\n\nafter'],
    ['3', '\n\n\n', '\n\nafter\n'],
    ['4', '\n\n\n\n', '\n\nafter\n\n'],
    ['s', '\n  \n', '\n  \nafter'],
    ['t', '\n  ', '\n  \nafter'],
  ]) {
    const file = `RwTable${n}.md`;
    const label = `(table, then ${JSON.stringify(end)})`;
    await open(file, TABLE + end, 300);
    await run(() => ws.setMode('live'));
    await sleep(100);
    const cell = await run(() => {
      const td = [...document.querySelectorAll('.workspace-tabs.mod-active .cm-content .cm-table-widget td')].find((td) => td.textContent.trim() === '12');
      const r = td.getBoundingClientRect();
      return { x: r.x + r.width - 6, y: r.y + r.height / 2 };
    });
    await click(cell);
    await sleep(150);
    check(await run(() => !!document.activeElement.closest('.cm-table-cell')), `a click on the last cell edits it ${label}`);
    await press('Escape');
    await sleep(150);
    await type('after');
    await sleep(150);
    const tableDoc = () => run((path) => ws.editors.doc(path)?.toString(), file);
    check(await tableDoc() === TABLE + typed, `typing after Escape starts a paragraph under the table ${label}: ${JSON.stringify(await tableDoc())}`);
    for (let i = 0; i < 5; i++) await press('Backspace');
    await sleep(150);
    check(await tableDoc() === TABLE + typed.replace('after', ''), `Backspace takes back only the typing, not the table ${label}: ${JSON.stringify(await tableDoc())}`);
  }
});
