// Round S1208 RY: a date typed into a date property, digit by digit, is the date typed.
// Each part the field fills fires `change`; Grove wrote it and drew a new row, so the new input
// started again at its first part and the digits landed in the wrong parts (11032026 saved
// 2026-02-06 here, 2026-12-02 in WebKitGTK). Headless Chromium, real pointer and key input.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, chord, move, check }) => {
  const field = (type) => `.cm-content .property-value[data-type="${type}"] input`;
  const rect = (selector) => run((selector) => {
    const r = document.querySelector(selector).getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, selector);
  const tap = async (p) => {
    await move(p);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
    await sleep(60);
  };
  // Typed keys, with their text, as a keyboard sends them.
  const type = async (text) => {
    for (const ch of text) {
      const code = ch.toUpperCase().charCodeAt(0);
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, windowsVirtualKeyCode: code });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch, windowsVirtualKeyCode: code });
      await sleep(40);
    }
  };
  const read = (path, key) => run(async (path, key) => {
    const { api } = await import('/src/api.ts');
    return (await api.readNote(path)).match(new RegExp(`^${key}:(.*)$`, 'm'))?.[1].trim() ?? null;
  }, path, key);
  // The note as saved (saves wait a moment after the last change): the expected value, or what is there after 3s.
  const saved = async (path, key, want) => {
    for (let i = 0; i < 60; i++) { const got = await read(path, key); if (got === want) return got; await sleep(50); }
    return read(path, key);
  };
  const open = async (path, line, types = {}) => {
    await run(async (path, line, types) => {
      for (const [key, type] of Object.entries(types)) settings.setPropertyType(key, type);
      const { api } = await import('/src/api.ts');
      await api.createNote(path, `---\n${line}\n---\nBody line.\n`);
      await ws.vault.refreshFiles();
      await ws.open(path);
    }, path, line, types);
    await sleep(400);
  };
  // The field's parts, in the order this locale shows them (month, day, year in en-US).
  const parts = async (selector) => {
    const r = await rect(selector);
    const y = r.y + r.h / 2;
    return { month: { x: r.x + 30, y }, day: { x: r.x + 52, y }, year: { x: r.x + 80, y }, away: { x: 900, y: 600 } };
  };
  const order = await run(() => new Intl.DateTimeFormat().formatToParts(new Date(2026, 10, 3)).filter((p) => p.type !== 'literal').map((p) => p.type).join(','));
  assert.equal(order, 'month,day,year', `this test types in month, day, year order (locale gives ${order})`);

  await open('RY typed.md', 'due: 2026-12-02');
  let at = await parts(field('date'));
  await run((selector) => { window.__ryField = document.querySelector(selector); }, field('date'));
  await tap(at.month);
  await type('11032026');
  const kept = await run((selector) => ({ same: document.querySelector(selector) === window.__ryField, focused: document.activeElement === window.__ryField, value: window.__ryField.value }), field('date'));
  await tap(at.away);
  await sleep(150);
  check((await saved('RY typed.md', 'due', '2026-11-03')) === '2026-11-03', `11032026 typed over a date saves 2026-11-03 (saved ${await read('RY typed.md', 'due')})`);
  check(kept.same && kept.focused && kept.value === '2026-11-03', `the field stays the same element, focused, while the digits go in (${JSON.stringify(kept)})`);

  await open('RY empty.md', 'due:', { due: 'date' });
  at = await parts(field('date'));
  await tap(at.month);
  await type('11032026');
  await tap(at.away);
  await sleep(150);
  check((await saved('RY empty.md', 'due', '2026-11-03')) === '2026-11-03', `11032026 typed into an empty date saves 2026-11-03 (saved ${await read('RY empty.md', 'due')})`);

  await open('RY day.md', 'due: 2026-12-02');
  at = await parts(field('date'));
  await tap(at.day);
  await type('15');
  await tap(at.away);
  await sleep(150);
  check((await saved('RY day.md', 'due', '2026-12-15')) === '2026-12-15', `typing 15 in the day part changes only the day (saved ${await read('RY day.md', 'due')})`);

  await open('RY arrows.md', 'due: 2026-12-02');
  at = await parts(field('date'));
  await tap(at.month);
  await press('ArrowRight');
  await press('ArrowRight');
  await type('2027');
  await press('ArrowLeft');
  await press('ArrowUp');
  await tap(at.away);
  await sleep(150);
  check((await saved('RY arrows.md', 'due', '2027-12-03')) === '2027-12-03', `arrow keys move between parts and step one (saved ${await read('RY arrows.md', 'due')})`);

  await open('RY enter.md', 'due: 2026-12-02');
  at = await parts(field('date'));
  await tap(at.month);
  await type('11');
  await press('Enter');
  await sleep(100);
  const left = await run(() => document.activeElement?.classList.contains('property') ? document.activeElement.dataset.key : document.activeElement?.tagName);
  check((await saved('RY enter.md', 'due', '2026-11-02')) === '2026-11-02' && left === 'due', `Enter keeps the typed month and leaves the field for its row (saved ${await read('RY enter.md', 'due')}, focus ${left})`);

  // Left with nowhere to go, as before the pane shows another note: the date is written and doesn't take the focus back
  // (merge with S1208 TC, whose block gives the focus back when a redraw removed the field; this row isn't redrawn).
  await open('RY left.md', 'due: 2026-12-02');
  at = await parts(field('date'));
  await tap(at.month);
  await type('11');
  await run(() => document.activeElement.blur());
  await sleep(150);
  const nowhere = await run(() => document.activeElement?.tagName);
  check((await saved('RY left.md', 'due', '2026-11-02')) === '2026-11-02' && nowhere === 'BODY', `a date left for nowhere is written and stays left (saved ${await read('RY left.md', 'due')}, focus ${nowhere})`);

  await open('RY cleared.md', 'due: 2026-12-02');
  at = await parts(field('date'));
  await tap(at.month);
  await press('Backspace');
  await type('4');
  await tap(at.away);
  await sleep(150);
  check((await saved('RY cleared.md', 'due', '2026-04-02')) === '2026-04-02', `Backspace then a digit replaces the month (saved ${await read('RY cleared.md', 'due')})`);

  await open('RY timed.md', 'when: 2026-12-02T08:15');
  at = await parts(field('datetime'));
  await tap(at.month);
  await type('110320260945P');
  await tap(at.away);
  await sleep(150);
  check((await saved('RY timed.md', 'when', '2026-11-03T21:45')) === '2026-11-03T21:45', `a datetime typed as digits saves what was typed (saved ${await read('RY timed.md', 'when')})`);

  // Review r1: a leap day from an empty field in a non-leap year, slashes and a colon right after a
  // part that moved on by itself, an unfinished entry, a digit its part already shows, Tab past the end.
  await open('RY leap.md', 'due:', { due: 'date' });
  at = await parts(field('date'));
  await tap(at.month);
  await type('02292028');
  await tap(at.away);
  check((await saved('RY leap.md', 'due', '2028-02-29')) === '2028-02-29', `02292028 into an empty date saves the leap day (saved ${await read('RY leap.md', 'due')})`);

  await open('RY slashes.md', 'due:', { due: 'date' });
  at = await parts(field('date'));
  await tap(at.month);
  await type('11/03/2026');
  await tap(at.away);
  check((await saved('RY slashes.md', 'due', '2026-11-03')) === '2026-11-03', `11/03/2026 into an empty date saves 2026-11-03 (saved ${await read('RY slashes.md', 'due')})`);

  await open('RY colon.md', 'when:', { when: 'datetime' });
  at = await parts(field('datetime'));
  await tap(at.month);
  await type('11/03/2026 09:45:00P');
  await tap(at.away);
  check((await saved('RY colon.md', 'when', '2026-11-03T21:45')) === '2026-11-03T21:45', `11/03/2026 09:45:00P into an empty datetime saves 2026-11-03T21:45 (saved ${await read('RY colon.md', 'when')})`);

  await open('RY unfinished.md', 'due:', { due: 'date' });
  at = await parts(field('date'));
  await tap(at.month);
  await type('0');
  await press('Enter');
  await sleep(400);
  check((await read('RY unfinished.md', 'due')) === '', `one digit then Enter in an empty date saves nothing (saved '${await read('RY unfinished.md', 'due')}')`);

  await open('RY april.md', 'due: 2026-04-02');
  at = await parts(field('date'));
  await tap(at.month);
  await type('415');
  await tap(at.away);
  check((await saved('RY april.md', 'due', '2026-04-15')) === '2026-04-15', `4 on an April date, then 15, fills the day (saved ${await read('RY april.md', 'due')})`);

  await open('RY tab.md', 'due: 2026-12-02');
  at = await parts(field('date'));
  await tap(at.month);
  await type('11032027');
  await press('Tab');
  await sleep(100);
  const after = await run(() => document.activeElement?.className ?? '');
  check(after.includes('property-daily') && (await saved('RY tab.md', 'due', '2027-11-03')) === '2027-11-03', `Tab past the last part moves to the next control and saves (focus ${after}, saved ${await read('RY tab.md', 'due')})`);

  // Review r2: a part typed past its range or a year short of four digits saves nothing; a datetime
  // without seconds; an unfinished draft over a date, left, keeps the saved date.
  for (const [name, keys] of [['overday', '12/39/2026'], ['overmonth', '13/03/2026'], ['shortyear', '11/03/20']]) {
    await open(`RY ${name}.md`, 'due:', { due: 'date' });
    at = await parts(field('date'));
    await tap(at.month);
    await type(keys);
    await press('Enter');
    await tap(at.away);
    await sleep(400);
    check((await read(`RY ${name}.md`, 'due')) === '', `${keys} into an empty date saves nothing (saved '${await read(`RY ${name}.md`, 'due')}')`);
  }

  await open('RY minutes.md', 'when:', { when: 'datetime' });
  at = await parts(field('datetime'));
  await tap(at.month);
  await type('11/03/2026 09:45P');
  await tap(at.away);
  check((await saved('RY minutes.md', 'when', '2026-11-03T21:45')) === '2026-11-03T21:45', `11/03/2026 09:45P into an empty datetime saves 2026-11-03T21:45 (saved ${await read('RY minutes.md', 'when')})`);

  await open('RY rolled.md', 'due: 2026-12-02');
  at = await parts(field('date'));
  await tap(at.month);
  await type('1103');
  await press('ArrowLeft');
  await press('Backspace');
  await tap(at.away);
  await sleep(400);
  const rolled = await read('RY rolled.md', 'due');
  const shows = await run((selector) => document.querySelector(selector).value, field('date'));
  // Chromium sends change after each part it fills; nothing is written until the field is left.
  check(rolled === '2026-12-02' && shows === '2026-12-02', `an unfinished draft over a date, left, keeps the date saved before (saved ${rolled}, shows ${shows})`);

  // Review r3: a part typed wrong over a date. Chromium's change after the first digit (01, or 03 for
  // the day) must not write it, and leaving goes back to the date saved before the typing.
  for (const [name, part, keys] of [['thirteen', 'month', '13'], ['thirtynine', 'day', '39']]) {
    await open(`RY ${name}.md`, 'due: 2026-12-02');
    at = await parts(field('date'));
    await tap(at[part]);
    await type(keys[0]);
    await sleep(500);
    const first = await read(`RY ${name}.md`, 'due');
    await type(keys.slice(1));
    await tap(at.away);
    await sleep(500);
    const left = await read(`RY ${name}.md`, 'due');
    const shown = await run((selector) => document.querySelector(selector).value, field('date'));
    check(first === '2026-12-02' && left === '2026-12-02' && shown === '2026-12-02', `${keys} typed in the ${part} of 2026-12-02 leaves it saved and shown (after ${keys[0]}: ${first}, left: ${left}, shows ${shown})`);
  }

  // Review r4: Backspace on a part of a date, left blank, then leaving (a click away, or Enter) keeps the
  // date saved before. The field holds no value then and reports bad input.
  for (const [name, leave] of [['bare away', 'away'], ['bare enter', 'Enter']]) {
    await open(`RY ${name}.md`, 'due: 2026-12-02');
    at = await parts(field('date'));
    await tap(at.day);
    await press('Backspace');
    const mid = await run((selector) => { const i = document.querySelector(selector); return { value: i.value, bad: i.validity.badInput }; }, field('date'));
    if (leave === 'away') await tap(at.away);
    else await press('Enter');
    await sleep(500);
    const kept = await read(`RY ${name}.md`, 'due');
    const shows = await run((selector) => document.querySelector(selector).value, field('date'));
    check(mid.value === '' && mid.bad && kept === '2026-12-02' && shows === '2026-12-02', `Backspace on the day of 2026-12-02, then ${leave === 'away' ? 'a click away' : 'Enter'}, keeps it (blank: ${JSON.stringify(mid)}, saved ${kept}, shows ${shows})`);
  }

  // Events a script sends to the field (input and change, no key) write nothing.
  await open('RY script.md', 'due: 2026-12-02');
  await run((selector) => {
    const i = document.querySelector(selector);
    i.value = '2026-05-05';
    i.dispatchEvent(new Event('input', { bubbles: true }));
    i.dispatchEvent(new Event('change', { bubbles: true }));
  }, field('date'));
  await sleep(500);
  check((await read('RY script.md', 'due')) === '2026-12-02', `input and change sent by script write nothing (saved ${await read('RY script.md', 'due')})`);

  // Review r5: a letter for AM/PM is typing, not a choice: nothing is written before leaving, and a month
  // typed wrong before it still keeps the date. Six Rights from the month to AM/PM; p over an AM time.
  for (const [name, before, want] of [['ampm', '', '2026-12-02T20:15:37'], ['ampm bad', '13', '2026-12-02T08:15:37']]) {
    await open(`RY ${name}.md`, 'when: 2026-12-02T08:15:37', { when: 'datetime' });
    at = await parts(field('datetime'));
    await tap(at.month);
    await type(before);
    for (let i = 0; i < 6; i++) await press('ArrowRight');
    await type('p');
    await sleep(500);
    const mid = { saved: await read(`RY ${name}.md`, 'when'), shows: await run((selector) => document.querySelector(selector).value, field('datetime')) };
    await tap(at.away);
    const left = await saved(`RY ${name}.md`, 'when', want);
    check(mid.saved === '2026-12-02T08:15:37' && mid.shows.endsWith('T20:15:37') && left === want, `${before ? before + ' in the month, then ' : ''}p on AM/PM writes nothing before leaving, then ${want} (before leaving: ${JSON.stringify(mid)}, left: ${left})`);
  }

  // Review r5: the calendar driven by keys. Its button opens it; Down moves the day (input, no keydown
  // reaches the page) and Enter takes it (keyup and change only): nothing is written after Down, and
  // 2026-12-09 is written at Enter, as a choice. Again with 13 typed in the month first (the calendar opens
  // on December all the same): the choice is written over the part typed wrong.
  for (const [name, before] of [['calendar keys', ''], ['calendar keys bad', '13']]) {
    await open(`RY ${name}.md`, 'due: 2026-12-02');
    at = await parts(field('date'));
    let typed = null;
    if (before) {
      await tap(at.month);
      await type(before);
      typed = await run((selector) => document.querySelector(selector).value, field('date'));
    }
    await run((selector) => {
      window.__ryDowns = [];
      document.querySelector(selector).addEventListener('keydown', (e) => window.__ryDowns.push(e.key));
    }, field('date'));
    const icon = await run(() => { const r = document.querySelector('.cm-content .property-value[data-type="date"] .property-date-icon').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await tap(icon);
    await sleep(600);
    await press('ArrowDown');
    await sleep(300);
    const down = { shows: await run((selector) => document.querySelector(selector).value, field('date')), saved: await read(`RY ${name}.md`, 'due') };
    await press('Enter');
    await sleep(500);
    const chosen = await read(`RY ${name}.md`, 'due');
    const downs = await run(() => window.__ryDowns);
    check(down.saved === '2026-12-02' && down.shows === '2026-12-09' && chosen === '2026-12-09' && downs.length === 0, `${before ? `${before} in the month (field ${typed}), then ` : ''}Down and Enter in the open calendar: nothing written after Down, 2026-12-09 at Enter (after Down: ${JSON.stringify(down)}, after Enter: ${chosen}, keydowns on the field: ${JSON.stringify(downs)})`);
  }

  // Review r9: Ctrl+W on the only tab of a split, with 15 typed into its date's day (in the note, then in
  // File properties), the field still focused: the close writes the date to that note first, and the
  // note left on screen is unchanged. Undo in the note, opened again, takes the date back.
  for (const where of ['note', 'file properties']) {
    const a = `RY split ${where} a.md`, b = `RY split ${where} b.md`;
    await open(b, 'due: 2026-10-01');
    await open(a, 'due: 2026-12-02');
    await run(async (b) => {
      ws.closeOthers(ws.active);
      ws.split(ws.active, 'bottom');
      await ws.open(b);
      ws.focusGroup(ws.groups()[0]);
    }, b);
    if (where === 'file properties') await run(() => grove.run('properties:open-local'));
    await sleep(500);
    const target = await run((where) => {
      const top = ws.editors.viewOf(ws.groups()[0]).dom;
      const input = where === 'note' ? top.querySelector('.property-value[data-type="date"] input') : document.querySelector('.file-properties .property-value[data-type="date"] input');
      const r = input.getBoundingClientRect();
      return { x: r.x + 52, y: r.y + r.height / 2, groups: ws.groups().length, shows: ws.active.path, value: input.value };
    }, where);
    await tap(target);
    await type('15');
    await sleep(150);
    const mid = await read(a, 'due');
    await chord('w');
    await sleep(300);
    const after = { a: await saved(a, 'due', '2026-12-15'), b: await read(b, 'due'), groups: await run(() => ws.groups().length), shows: await run(() => ws.active.path) };
    await run(async (a) => { await ws.open(a); ws.view.focus(); }, a);
    await sleep(300);
    await chord('z');
    const undone = await saved(a, 'due', '2026-12-02');
    check(target.groups === 2 && target.shows === a && mid === '2026-12-02' && after.a === '2026-12-15' && after.b === '2026-10-01' && after.groups === 1 && after.shows === b && undone === '2026-12-02',
      `${where}: 15 typed in the day, then Ctrl+W on the split's only tab writes 2026-12-15 to its note, leaves the other at 2026-10-01, and undo takes it back (before: ${JSON.stringify(target)}, typed: ${mid}, after: ${JSON.stringify(after)}, undone: ${undone})`);
  }

  // A value changed outside the field (here, the note's text) still shows in it.
  await open('RY outside.md', 'when: 2026-11-03T21:45');
  const outside = await run(() => {
    const view = ws.editors.viewOf(ws.groups()[0]);
    const from = view.state.doc.toString().indexOf('2026-11-03T21:45');
    if (from >= 0) view.dispatch({ changes: { from, to: from + 16, insert: '2025-01-09T10:00' } });
    return from;
  });
  await sleep(150);
  check(outside >= 0 && (await run((selector) => document.querySelector(selector).value, field('datetime'))).startsWith('2025-01-09T10:00'), 'a value written elsewhere still shows in the field');

  // Review r12: on December 5, click the day and type 1 (the field is on the day), Right, Backspace (the
  // year cleared: no value), Left, 05 in the day. Chromium moves on to the year by itself, and with no value
  // Grove doesn't take over: the next digits are the field's. 2 there is a short year (0002): greyed, and
  // leaving goes back, writing nothing. 2027 there is written once, on leaving. Every write is counted, before
  // the click away (none) and after it.
  for (const [name, year, want] of [['gap short', '2', '2026-12-05'], ['gap year', '2027', '2027-12-05']]) {
    const path = `RY ${name}.md`;
    await open(path, 'due: 2026-12-05');
    at = await parts(field('date'));
    await sleep(1500);
    await run((path) => import('/src/api.ts').then(({ api }) => {
      window.__ryWrite ??= api.writeNote;
      window.__ryWrites = [];
      api.writeNote = (p, content, ...rest) => {
        if (p === path) window.__ryWrites.push(content.match(/^due:(.*)$/m)?.[1].trim() ?? null);
        return window.__ryWrite(p, content, ...rest);
      };
    }), path);
    await tap(at.day);
    await type('1');
    await press('ArrowRight');
    await press('Backspace');
    const blank = await run((selector) => document.querySelector(selector).value, field('date'));
    await press('ArrowLeft');
    await type('05');
    await type(year);
    await sleep(500);
    const mid = await run((selector) => { const i = document.querySelector(selector); return { shows: i.value, greyed: i.classList.contains('is-partial'), writes: window.__ryWrites.slice() }; }, field('date'));
    await tap(at.away);
    const left = await saved(path, 'due', want);
    await sleep(500);
    const after = { saved: left, shows: await run((selector) => document.querySelector(selector).value, field('date')), writes: await run(() => window.__ryWrites) };
    await run(() => import('/src/api.ts').then(({ api }) => { api.writeNote = window.__ryWrite; }));
    const short = year.length < 4;
    check(blank === '' && mid.shows === `${year.padStart(4, '0')}-12-05` && mid.greyed === short && mid.writes.length === 0 && after.saved === want && after.shows === want && JSON.stringify(after.writes) === JSON.stringify(short ? [] : [want]),
      `1 in the day of 2026-12-05, Right, Backspace, Left, 05, then ${year} in the year the field moved to: ${short ? 'greyed, nothing written, leaving goes back' : `one write, ${want}, on leaving`} (blank: '${blank}', typed: ${JSON.stringify(mid)}, after: ${JSON.stringify(after)})`);
  }

  // Review r15-r17: a click on a whole value is told by where it lands, from the parts measured in the
  // field's font (partSpans), checked against where each part is found without it (spanChecks, below): a
  // datetime, a date, and a year before 1000 (the field draws 0001, measured so). Nothing is measured, so a
  // click isn't placed, for a field given a lang of its own (Chromium draws it in the browser's locale all
  // the same), or at Grove's zoom of 144% or 69% in the browser preview (CSS zoom, where Chromium's own
  // clicks don't land where it draws the parts; the app zooms its webview, checked in the real app). The
  // browser in en-GB is at the end.
  const US = ['month', 'day', 'year', 'hour', 'minute', 'second', 'dayPeriod'];
  await spanChecks({ run, send, press, check, move }, [
    ['RY spans when', 'when: 2026-12-02T08:01:37', 'datetime', '', US, true],
    ['RY spans due', 'due: 2026-12-02', 'date', '', ['month', 'day', 'year'], true],
    ['RY spans lang', 'when: 2026-12-02T08:01:37', 'datetime', 'en-GB', US, false],
    ['RY spans short', 'when: 0001-12-02T08:01:37', 'datetime', '', US, true],
    ['RY spans zoom in', 'when: 2026-12-02T08:01:37', 'datetime', '', null, false, 2],
    ['RY spans zoom out', 'when: 2026-12-02T08:01:37', 'datetime', '', null, false, -2],
  ]);

  // Review r17: past the replay's budget, in the real interaction path. The year cleared from a part not
  // known (a click just inside the year's right edge, which isn't placed; Backspace), then a hundred
  // clicks on AM/PM each with 0 (AM/PM takes no digit), then a click on the year and 2027. Written as
  // 2027-12-02T08:15:37. Every keydown, keyup (review r23: it may place a digit), input and mousedown is timed from the window's capture to its
  // bubble, which is Grove's handling of it (and the field's own); leaving, from blur's capture to the
  // focusout after it. Review r18: then Up fifty times with nothing clicked, the field changing each time:
  // the trail decided past the budget isn't played again for each (no replay runs), and what the field
  // shows then is written.
  {
    await open('RY hundred.md', 'when: 2026-12-02T08:15:37');
    const spans = Object.fromEntries((await run((selector) => import('/src/editor/dateTyping.ts').then(({ partSpans }) => partSpans(document.querySelector(selector), true)), field('datetime'))).map((p) => [p.type, p]));
    const r = await rect(field('datetime'));
    const y = r.y + r.h / 2;
    // Review r19: leaving is also kept apart, for the date field only, and required.
    await run((selector) => {
      window.__ryTimes = [];
      window.__ryLeave = [];
      for (const [type, end] of [['keydown', 'keydown'], ['keyup', 'keyup'], ['input', 'input'], ['mousedown', 'mousedown'], ['blur', 'focusout']]) {
        window.addEventListener(type, () => { window.__ryStart = performance.now(); }, true);
        window.addEventListener(end, (e) => {
          window.__ryTimes?.push(performance.now() - window.__ryStart);
          if (type === 'blur' && e.target === document.querySelector(selector)) window.__ryLeave?.push(performance.now() - window.__ryStart);
        });
      }
    }, field('datetime'));
    await tap({ x: spans.year.right - 1, y });
    await press('Backspace');
    const blank = await run((selector) => document.querySelector(selector).value, field('datetime'));
    for (let i = 0; i < 100; i++) {
      await tap({ x: (spans.dayPeriod.left + spans.dayPeriod.right) / 2, y });
      await type('0');
    }
    await tap({ x: (spans.year.left + spans.year.right) / 2, y });
    await type('2027');
    await sleep(200);
    const mid = await run((selector) => { const i = document.querySelector(selector); return { shows: i.value, greyed: i.classList.contains('is-partial') }; }, field('datetime'));
    const replay = () => run(() => import('/src/editor/dateTyping.ts').then(({ replay }) => replay && { out: replay.out, runs: replay.runs }));
    const was = await replay();
    for (let i = 0; i < 50; i++) await press('ArrowUp');
    await sleep(200);
    const stepped = await run((selector) => { const i = document.querySelector(selector); return { shows: i.value, greyed: i.classList.contains('is-partial') }; }, field('datetime'));
    const now = await replay();
    await tap({ x: 900, y: 600 });
    await sleep(300);
    const times = await run(() => window.__ryTimes.slice().sort((a, b) => b - a));
    const leave = await run(() => window.__ryLeave.slice());
    const after = await saved('RY hundred.md', 'when', stepped.shows);
    console.log(`a hundred clicks with 0 while the year is blank, then 2027, then Up fifty times: ${times.length} events, slowest ${times.slice(0, 5).map((t) => t.toFixed(1)).join(', ')}ms`);
    check(blank === '' && mid.shows === '2027-12-02T08:15:37' && !mid.greyed && stepped.shows !== mid.shows && !stepped.greyed && after === stepped.shows && was?.out && typeof was.runs === 'number' && now?.runs === was.runs && times[0] < 16 && leave.length === 1 && leave[0] < 16,
      `the year cleared, a hundred clicks on AM/PM each with 0, then 2027, then Up fifty times: written as shown (blank: '${blank}', typed: ${JSON.stringify(mid)}, stepped: ${JSON.stringify(stepped)}, saved: ${after}), past the replay's budget with no replay during the steps (${JSON.stringify(was)} then ${JSON.stringify(now)}), every event handled within a frame, leaving too (slowest ${times[0]?.toFixed(1)}ms; leaving the field ${JSON.stringify(leave.map((t) => +t.toFixed(1)))}ms)`);
    await run(() => { window.__ryTimes = window.__ryLeave = null; });
  }

  // Review r19: the month and day cleared, 2 in the month (Chromium moves on to the day), a click on the day
  // (not placed: the field has no value), 0 there, Right five times to AM/PM and 1, which AM/PM ignores. The
  // day was never given a day: before leaving the field shows February 1 greyed and the note keeps December 2
  // (review r20), and leaving writes nothing. Review r20 ("refixed"): then a click within 2px of the day's
  // left edge (on the day natively; Grove doesn't place it), Escape and 1 in the day, which changes nothing:
  // the day is the one part showing 1, so February 1 is written on leaving. Review r21 ("rerouted"): the same
  // with Right five times before that 1: the field is on AM/PM, which ignores it, and Grove knows only that
  // it may be on the seconds or AM/PM. The day stays wrong: nothing written.
  for (const [name, fix, rights, want] of [['ignored', false, 0, '2026-12-02T08:15:37'], ['refixed', true, 0, '2026-02-01T08:15:37'], ['rerouted', true, 5, '2026-12-02T08:15:37']]) {
    const path = `RY ${name}.md`;
    await open(path, 'when: 2026-12-02T08:15:37', { when: 'datetime' });
    const spans = Object.fromEntries((await run((selector) => import('/src/editor/dateTyping.ts').then(({ partSpans }) => partSpans(document.querySelector(selector), true)), field('datetime'))).map((p) => [p.type, p]));
    const r = await rect(field('datetime'));
    const y = r.y + r.h / 2;
    const state = async () => ({ ...(await run((selector) => { const i = document.querySelector(selector); return { shows: i.value, greyed: i.classList.contains('is-partial') }; }, field('datetime'))), saved: await read(path, 'when') });
    await tap({ x: (spans.month.left + spans.month.right) / 2, y });
    await press('Backspace');
    await press('ArrowRight');
    await press('Backspace');
    await press('ArrowLeft');
    await type('2');
    await tap({ x: (spans.day.left + spans.day.right) / 2, y });
    await type('0');
    const zero = await state();
    for (let i = 0; i < 5; i++) await press('ArrowRight');
    await type('1');
    await sleep(500);
    const mid = await state();
    let fixed = null;
    if (fix) {
      await tap({ x: spans.day.left + 1, y });
      await press('Escape');
      for (let i = 0; i < rights; i++) await press('ArrowRight');
      await type('1');
      await sleep(500);
      fixed = await state();
    }
    await tap({ x: 900, y: 600 });
    await sleep(500);
    const left = await saved(path, 'when', want);
    check(mid.shows === '2026-02-01T08:15:37' && mid.greyed && mid.saved === '2026-12-02T08:15:37' && (!fix || (fixed.shows === mid.shows && fixed.saved === mid.saved && fixed.greyed === !!rights)) && left === want,
      `the month and day cleared, 2, a click on the blank day, 0, Right five times, 1 on AM/PM: February 1 greyed and December 2 kept before leaving${fix ? `; then a click at the day's edge, Escape${rights ? ', Right five times' : ''} and 1${rights ? ' (on AM/PM)' : ' in the day'}` : ''}: ${want} on leaving (after 0: ${JSON.stringify(zero)}, after the 1 on AM/PM: ${JSON.stringify(mid)}${fix ? `, after the 1 in the day: ${JSON.stringify(fixed)}` : ''}, saved: ${left})`);
  }

  // Review r22: a click on the property's name, then Tab into a datetime showing February 10 (the field is on
  // the month), then 2032026. The 2 the month already shows is the month's, Grove takes the rest from the
  // day: February 3, written on leaving.
  {
    await open('RY tabbed.md', 'when: 2026-02-10T08:15:37', { when: 'datetime' });
    const name = await rect('.cm-content .property[data-key="when"] .property-key input');
    const focused = () => run((selector) => document.activeElement === document.querySelector(selector), field('datetime'));
    await tap({ x: name.x + name.w / 2, y: name.y + name.h / 2 });
    const out = !(await focused());
    await press('Tab');
    const back = await focused();
    await type('2032026');
    await sleep(300);
    const mid = await run((selector) => { const i = document.querySelector(selector); return { shows: i.value, greyed: i.classList.contains('is-partial') }; }, field('datetime'));
    await tap({ x: 900, y: 600 });
    const left = await saved('RY tabbed.md', 'when', '2026-02-03T08:15:37');
    check(out && back && mid.shows === '2026-02-03T08:15:37' && !mid.greyed && left === '2026-02-03T08:15:37',
      `a click on the name, Tab into a datetime showing February 10, then 2032026: February 3, written on leaving (on the name: ${out}, in the field after Tab: ${back}, typed: ${JSON.stringify(mid)}, saved: ${left})`);
  }

  // Integration review int1: a column `ryday` of a note that has `Ryday` (no type chosen for either) is that
  // property: its date is shown in a date field, and 15 typed in the day changes it, adding no second name.
  {
    await run(async () => {
      const { api } = await import('/src/api.ts');
      await api.createNote('RYC/Cased.md', '---\nRyday: 2026-12-02\n---\nCased\n');
      await api.createNote('RYC/Cased.base', 'filters:\n  and:\n    - file.inFolder("RYC")\n    - file.ext == "md"\nviews:\n  - type: table\n    name: Table\n    order:\n      - file.name\n      - ryday\n');
      await ws.vault.refreshFiles();
      await ws.open('RYC/Cased.base', { where: 'tab' });
    });
    const cased = '.bases-table tr[data-path="RYC/Cased.md"] td[data-property="ryday"] input[type="date"]';
    for (let i = 0; i < 60 && !(await run((selector) => !!document.querySelector(selector), cased)); i++) await sleep(50);
    const shown = await run((selector) => document.querySelector(selector)?.value ?? null, cased);
    if (shown !== null) {
      const r = await rect(cased);
      await tap({ x: r.x + 52, y: r.y + r.h / 2 });
      await type('15');
      await tap({ x: 900, y: 600 });
    }
    const file = await saved('RYC/Cased.md', 'Ryday', '2026-12-15').then(() => run(async () => { const { api } = await import('/src/api.ts'); return api.readNote('RYC/Cased.md'); }));
    check(shown === '2026-12-02' && file === '---\nRyday: 2026-12-15\n---\nCased\n', `15 typed in a Base's ryday cell for a note with Ryday: that property is written (shown: ${shown}, file: ${JSON.stringify(file)})`);
  }

  // Integration review int2: a name with `note.` in it. The column `note.note.rydot` is the property `note.rydot`,
  // never `rydot`: from the table to the note's file, with both there and with only `note.rydot`, in either case.
  {
    const dates = [['Both', 'note.rydot', true], ['Only', 'note.rydot', false], ['CasedBoth', 'Note.Rydot', true], ['CasedOnly', 'Note.Rydot', false]];
    const text = (name, both, day) => `---\n${name}: 2026-12-${day}\n${both ? 'rydot: 2026-12-20\n' : ''}---\nDotted\n`;
    const list = (items) => `---\nnote.rylist:\n${items.map((item) => `  - ${item}\n`).join('')}rylist:\n  - z\n---\nDotted\n`;
    await run(async (files) => {
      const { api } = await import('/src/api.ts');
      for (const [path, text] of files) await api.createNote(path, text);
      await ws.vault.refreshFiles();
      await ws.open('RYD/Dotted.base', { where: 'tab' });
    }, [
      ...dates.map(([file, name, both]) => [`RYD/${file}.md`, text(name, both, '02')]),
      ['RYD/List.md', list(['a'])],
      ['RYD/Dotted.base', 'filters:\n  and:\n    - file.inFolder("RYD")\n    - file.ext == "md"\nviews:\n  - type: table\n    name: Table\n    order:\n      - file.name\n      - note.note.rydot\n      - note.note.rylist\n'],
    ]);
    const cell = (file, key) => `.bases-table tr[data-path="RYD/${file}.md"] td[data-property="note.note.${key}"]`;
    const there = async (selector) => { for (let i = 0; i < 60 && !(await run((selector) => !!document.querySelector(selector), selector)); i++) await sleep(50); };
    const file = (path) => run(async (path) => { const { api } = await import('/src/api.ts'); return api.readNote(path); }, path);
    const becomes = async (path, want) => { for (let i = 0; i < 60 && (await file(path)) !== want; i++) await sleep(50); return file(path); };
    for (const [name, key, both] of dates) {
      const input = `${cell(name, 'rydot')} input[type="date"]`;
      await there(input);
      const shown = await run((selector) => document.querySelector(selector)?.value ?? null, input);
      if (shown !== null) {
        const r = await rect(input);
        await tap({ x: r.x + 52, y: r.y + r.h / 2 });
        await type('15');
        await tap({ x: 900, y: 600 });
      }
      const got = await becomes(`RYD/${name}.md`, text(key, both, '15'));
      check(shown === '2026-12-02' && got === text(key, both, '15'),
        `15 typed in a note.note.rydot cell of a note with ${key}${both ? ' and rydot' : ' only'}: ${key} is written, nothing else (shown: ${shown}, file: ${JSON.stringify(got)})`);
    }
    // Two items added without leaving the cell: the second goes onto the list drawn again after the first.
    const add = `${cell('List', 'rylist')} [data-part="add"]`;
    await there(add);
    const r = await rect(add);
    await tap({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
    await type('b');
    await press('Enter');
    await becomes('RYD/List.md', list(['a', 'b']));
    await sleep(150);
    await type('c');
    await press('Enter');
    const got = await becomes('RYD/List.md', list(['a', 'b', 'c']));
    await tap({ x: 900, y: 600 });
    check(got === list(['a', 'b', 'c']), `b, then c added in a note.note.rylist cell of a note that also has rylist: both in note.rylist (file: ${JSON.stringify(got)})`);
  }

  // Review r23: dates in a Base's table (RY bases).
  {
    const base = 'filters:\n  and:\n    - file.inFolder("RYB")\nviews:\n  - type: table\n    name: Table\n    order:\n      - file.name\n      - due\n      - file.mtime\n      - done\n';
    await run(async (base) => {
      settings.setPropertyType('due', 'date');
      settings.setPropertyType('done', 'checkbox');
      const { api } = await import('/src/api.ts');
      // Stamp's modified time is February 10, 08:15:37 here (the browser mock stamps a note with Date.now()).
      const now = Date.now;
      Date.now = () => new Date(2026, 1, 10, 8, 15, 37).getTime();
      try { await api.createNote('RYB/Stamp.md', '---\ndue: 2026-12-02\n---\nStamp\n'); } finally { Date.now = now; }
      for (const name of ['Unopened', 'Loaded']) await api.createNote(`RYB/${name}.md`, `---\ndue: 2026-12-02\n---\n${name}\n`);
      await api.createNote('RYB/Pair.md', '---\ndue: 2026-12-02\ndone: false\n---\nPair\n');
      await api.createNote('RYB/Box.md', '---\ndone: false\n---\nBox\n');
      await api.createNote('RYB/Cells.base', base);
      await ws.vault.refreshFiles();
      await ws.open('RYB/Loaded.md');
      await ws.open('RYB/Cells.base', { where: 'tab' });
    }, base);
    await sleep(800);
    const cell = (name, key) => `.bases-table tr[data-path="RYB/${name}.md"] td[data-property="${key}"] input`;
    const state = (selector) => run((selector) => { const i = document.querySelector(selector); return i && { shows: i.value, greyed: i.classList.contains('is-partial'), focused: document.activeElement === i }; }, selector);

    // A file timestamp is drawn read-only. A click on its month and 2032026 change nothing, in the field or
    // the file, as the browser's own read-only field does.
    const stamp = cell('Stamp', 'file.mtime');
    const shown = (await state(stamp))?.shows;
    let r = await rect(stamp);
    await tap({ x: r.x + 30, y: r.y + r.h / 2 });
    await type('2032026');
    await sleep(200);
    const typedStamp = await state(stamp);
    await tap({ x: 900, y: 600 });
    await sleep(300);
    const leftStamp = await state(stamp);
    const fileStamp = await run(async () => { const { api } = await import('/src/api.ts'); return api.readNote('RYB/Stamp.md'); });
    check(shown === '2026-02-10T08:15:37' && typedStamp.focused && typedStamp.shows === shown && !typedStamp.greyed && leftStamp.shows === shown && fileStamp === '---\ndue: 2026-12-02\n---\nStamp\n',
      `a click on a read-only modified time's month, then 2032026: it still shows ${shown} while focused and after leaving, nothing written (typed: ${JSON.stringify(typedStamp)}, left: ${JSON.stringify(leftStamp)}, file unchanged: ${fileStamp === '---\ndue: 2026-12-02\n---\nStamp\n'})`);

    // The window closes with a finished date cell still focused, through the app's own close binding and
    // flush (main.ts's, on a stand-in window): the date is on disk when the window is destroyed. Unopened's
    // note isn't loaded, so its write first reads the note, delayed here by a second. Loaded's is, and its
    // 15 is typed while the close's first drain is held: the freeze after that drain leaves the field.
    await run(async () => {
      const { api } = await import('/src/api.ts');
      const { bindCloseFlush, flushForClose, freezeForClose, QUIT_FLUSH_MS } = await import('/src/quitFlush.ts');
      const { leaveDate } = await import('/src/editor/properties.ts');
      const { savesPending } = await import('/src/vaultSwitch.ts');
      const { resetEditGateForTests, workPending } = await import('/src/editGate.ts');
      const read = api.readNote;
      api.readNote = async (path, ...rest) => {
        if (path === window.__ryDelayed) await new Promise((resolve) => setTimeout(resolve, 1000));
        // Review r24: the next read of this note takes its text, then holds it until released.
        const held = window.__ryHeld;
        if (held && path === held.path && !held.reads++) { const text = await read.call(api, path, ...rest); await held.until; return text; }
        return read.call(api, path, ...rest);
      };
      const due = async (path) => (await read.call(api, path)).match(/^due:(.*)$/m)?.[1].trim();
      window.__ryClose = async (hold) => {
        let handler, destroyed = null;
        const win = { onCloseRequested: async (next) => { handler = next; }, destroy: async () => { destroyed = { Unopened: await due('RYB/Unopened.md'), Loaded: await due('RYB/Loaded.md'), Pair: await read.call(api, 'RYB/Pair.md') }; } };
        await bindCloseFlush(win, () => flushForClose(async () => { leaveDate(); await hold; return ws.editors.flush(); }), QUIT_FLUSH_MS, undefined, undefined, () => savesPending(ws.editors) || workPending(), freezeForClose, () => false);
        try { await handler({ preventDefault() {} }); } finally { resetEditGateForTests(); }
        return destroyed;
      };
    });
    const loaded = await run(() => ({ Unopened: ws.editors.isLoaded('RYB/Unopened.md'), Loaded: ws.editors.isLoaded('RYB/Loaded.md') }));
    const unopened = cell('Unopened', 'due');
    r = await rect(unopened);
    await tap({ x: r.x + 52, y: r.y + r.h / 2 });
    await type('15');
    await sleep(150);
    const typedUnopened = await state(unopened);
    const closedUnopened = await run(async () => { window.__ryDelayed = 'RYB/Unopened.md'; try { return await window.__ryClose(); } finally { window.__ryDelayed = null; } });
    check(!loaded.Unopened && typedUnopened.focused && typedUnopened.shows === '2026-12-15' && closedUnopened?.Unopened === '2026-12-15',
      `15 typed in a Base's date cell for a note not open (Unopened, loaded: ${loaded.Unopened}), the window closed with it focused and the note's read delayed: written before the window is destroyed (typed: ${JSON.stringify(typedUnopened)}, on disk at destroy: ${JSON.stringify(closedUnopened)})`);
    await sleep(1500);

    const cellLoaded = cell('Loaded', 'due');
    await run(() => { window.__ryLoaded = window.__ryClose(new Promise((resolve) => { window.__ryRelease = resolve; })); });
    r = await rect(cellLoaded);
    await tap({ x: r.x + 52, y: r.y + r.h / 2 });
    await type('15');
    await sleep(150);
    const typedLoaded = await state(cellLoaded);
    const closedLoaded = await run(() => { window.__ryRelease(); return window.__ryLoaded; });
    check(loaded.Loaded && typedLoaded.focused && typedLoaded.shows === '2026-12-15' && closedLoaded?.Loaded === '2026-12-15',
      `15 typed in a Base's date cell for an open note (Loaded, loaded: ${loaded.Loaded}) while the close's first drain runs, the field still focused at the freeze: written before the window is destroyed (typed: ${JSON.stringify(typedLoaded)}, on disk at destroy: ${JSON.stringify(closedLoaded)})`);
    // Integration review int3: the note's read, or the direct write of its new text, fails at once with an I/O
    // error. The close is the app's own: its flush, its freeze and its default keep (the durable record), with
    // the vault this page has. While the edit can't be saved, each close asks and "Keep open" keeps the window;
    // another failure that no one can be asked about keeps it too. Once the note can be written, the next close
    // saves the 15th without asking, then goes.
    await run(async () => {
      const { api } = await import('/src/api.ts');
      const { bindCloseFlush, flushForClose, freezeForClose } = await import('/src/quitFlush.ts');
      const { leaveDate } = await import('/src/editor/properties.ts');
      const { savesPending } = await import('/src/vaultSwitch.ts');
      const { resetEditGateForTests, workPending } = await import('/src/editGate.ts');
      const { pageVault, backendRoot } = await import('/src/vaultRoot.ts');
      const read = api.readNote, write = api.writeNote;
      window.__ryFail = null;
      const refuse = (how, path) => { if (window.__ryFail?.how === how && window.__ryFail.path === path) { window.__ryFail.times++; throw new Error('Input/output error (os error 5)'); } };
      api.readNote = async (path, ...rest) => { refuse('read', path); return read.call(api, path, ...rest); };
      api.writeNote = async (path, ...rest) => { refuse('write', path); return write.call(api, path, ...rest); };
      // One close of a stand-in window, with the arguments main.ts gives. `ask`: the dialog's answer, or none to ask.
      window.__ryCloseFailing = async (path, ask) => {
        let handler, asked = 0, destroyed = false;
        const win = { onCloseRequested: async (next) => { handler = next; }, destroy: async () => { destroyed = true; } };
        await bindCloseFlush(win, () => flushForClose(() => (leaveDate(), ws.editors.flush())), 600, undefined, ask === undefined ? undefined : async () => { asked++; return ask; }, () => savesPending(ws.editors) || workPending(), freezeForClose);
        await handler({ preventDefault() {} });
        // Only a window that is gone leaves its gate shut.
        if (destroyed) resetEditGateForTests();
        return { asked, destroyed, tried: window.__ryFail?.times ?? 0, vault: !!(pageVault() || backendRoot()), due: (await read.call(api, path)).match(/^due:(.*)$/m)?.[1].trim() };
      };
      for (const name of ['FailRead', 'FailWrite']) await api.createNote(`RYB/${name}.md`, `---\ndue: 2026-12-02\n---\n${name}\n`);
      await ws.vault.refreshFiles();
    });
    for (const [name, how] of [['FailRead', 'read'], ['FailWrite', 'write']]) {
      const path = `RYB/${name}.md`, date = cell(name, 'due');
      for (let i = 0; i < 60 && !(await state(date)); i++) await sleep(50);
      const open = await run((path) => ws.editors.isLoaded(path), path);
      r = await rect(date);
      await tap({ x: r.x + 52, y: r.y + r.h / 2 });
      await type('15');
      await sleep(150);
      const typed = await state(date);
      await run((how, path) => { window.__ryFail = { how, path, times: 0 }; }, how, path);
      const kept = await run((path) => window.__ryCloseFailing(path, false), path);
      const again = await run((path) => window.__ryCloseFailing(path, undefined), path);
      await run(() => { window.__ryFail = null; });
      const saved = await run((path) => window.__ryCloseFailing(path, false), path);
      check(!open && typed.focused && typed.shows === '2026-12-15' && kept.vault && kept.tried > 0 && kept.asked === 1 && !kept.destroyed && kept.due === '2026-12-02' && !again.destroyed && again.due === '2026-12-02',
        `15 typed in a Base's date cell for a note not open (${name}), the note's ${how} failing as the window closes: it asks and stays, and stays again with no one to ask (typed: ${JSON.stringify(typed)}, first: ${JSON.stringify(kept)}, second: ${JSON.stringify(again)})`);
      check(saved.destroyed && saved.asked === 0 && saved.due === '2026-12-15',
        `the note's ${how} works again (${name}): the next close saves the 15th without asking, then goes (${JSON.stringify(saved)})`);
    }
    // Discarding is the user's to choose: asked, "Close without saving" lets the window go.
    {
      const path = 'RYB/FailRead.md', date = cell('FailRead', 'due');
      await sleep(500);
      r = await rect(date);
      await tap({ x: r.x + 52, y: r.y + r.h / 2 });
      await type('16');
      await run((path) => { window.__ryFail = { how: 'read', path, times: 0 }; }, path);
      const gone = await run((path) => window.__ryCloseFailing(path, true), path);
      await run(() => { window.__ryFail = null; });
      check(gone.asked === 1 && gone.destroyed && gone.due === '2026-12-15', `16 typed there, its read failing again, and "Close without saving" chosen: the window goes, the 15th still on disk (${JSON.stringify(gone)})`);
    }
    // Integration review int4: a vault switch, with this window's own part in it (main.ts's, only its reload
    // replaced). First as the window another one starts the switch from: 15 typed in a date cell, still focused.
    await run(async () => {
      const { api } = await import('/src/api.ts');
      const { createVaultCoordinator, commitVaultSwitch, localSaveBus, savesPending } = await import('/src/vaultSwitch.ts');
      const { sealWrites, unsealWrites, writesSealed } = await import('/src/saveSeal.ts');
      const { pageVault, backendRoot } = await import('/src/vaultRoot.ts');
      const switching = await import('/src/shell/vaultSwitcher.ts');
      let reloads = 0;
      const mine = { ...(switching.saveBarrier?.(ws) ?? { flushNotes: () => ws.editors.flush(), dirty: () => savesPending(ws.editors) }), reload: () => { reloads++; } };
      const bus = localSaveBus();
      await createVaultCoordinator({ seal: sealWrites, unseal: unsealWrites, sealed: writesSealed }).install(mine, { bus, self: 'here' });
      const root = pageVault() || backendRoot();
      const due = async (path) => (await api.readNote(path)).match(/^due:(.*)$/m)?.[1].trim();
      const ask = (event, reply, id) => new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ ok: null }), 4000);
        void bus.listen(reply, (body) => { if (body.id === id) { clearTimeout(timer); resolve({ ok: body.ok, failed: body.failed }); } }).then(() => bus.emit(event, { id, from: 'other' }));
      });
      window.__rySwitch = {
        barrier: (id) => ask('grove-save-barrier', 'grove-save-ack', id),
        confirm: (id) => ask('grove-save-confirm', 'grove-save-confirm-ack', id),
        thaw: (id) => bus.emit('grove-save-thaw', { id, from: 'other' }),
        reload: async (id) => { await bus.emit('grove-save-reload', { id, from: 'other', vault: root }); const n = reloads; reloads = 0; return n; },
        // The switch started here, asking as the app does.
        start: () => {
          const out = { opened: 0, reloaded: 0, warned: [] };
          window.__ryStarted = commitVaultSwitch('/ry-other', false, { ...mine, discard: switching.askDiscard, vault: () => root, open: async (path) => { if (path === '/ry-other') out.opened++; return { path, name: '' }; }, reload: () => { out.reloaded++; }, warn: (message) => { out.warned.push(message); } }, { bus: localSaveBus(), others: [], self: 'here' }).then((ok) => ({ ...out, ok }));
        },
        // Back to the old vault after a switch that went through (the page would be gone).
        back: async () => {
          const { setBackendRoot } = await import('/src/vaultRoot.ts');
          const { resetVaultSwitchForTests } = await import('/src/vaultSwitch.ts');
          const { resetEditGateForTests } = await import('/src/editGate.ts');
          setBackendRoot(root); resetVaultSwitchForTests(); resetEditGateForTests(); unsealWrites();
        },
        due,
      };
      for (const name of ['SwitchSaved', 'SwitchFails', 'SwitchOver', 'SwitchBack', 'SwitchClash']) await api.createNote(`RYB/${name}.md`, `---\ndue: 2026-12-02\n---\n${name}\n`);
      await ws.vault.refreshFiles();
    });
    const typeDue = async (name, day) => {
      const date = cell(name, 'due');
      for (let i = 0; i < 60 && !(await state(date)); i++) await sleep(50);
      r = await rect(date);
      await tap({ x: r.x + 52, y: r.y + r.h / 2 });
      await type(day);
      await sleep(150);
      return state(date);
    };
    const dueOf = (path) => run((path) => window.__rySwitch.due(path), path);
    {
      const typed = await typeDue('SwitchSaved', '15');
      const agreed = await run(() => window.__rySwitch.barrier('ry-1'));
      const due = await dueOf('RYB/SwitchSaved.md');
      check(typed.focused && typed.shows === '2026-12-15' && agreed.ok === true && due === '2026-12-15',
        `another window switches vaults with 15 typed in a date cell here, still focused: on disk before this window agrees (typed: ${JSON.stringify(typed)}, answer: ${JSON.stringify(agreed)}, saved: ${due})`);
      // Typing goes on while the new vault opens; at the last check the field is left, its write holds the switch,
      // and it is saved once the switch is off.
      const later = await typeDue('SwitchSaved', '16');
      const confirmed = await run(() => window.__rySwitch.confirm('ry-1'));
      await run(() => window.__rySwitch.thaw('ry-1'));
      const saved16 = await saved('RYB/SwitchSaved.md', 'due', '2026-12-16');
      check(later.focused && later.shows === '2026-12-16' && confirmed.ok === false && saved16 === '2026-12-16',
        `16 typed there after it agreed, still focused at the last check: this window refuses, and the 16th is saved (typed: ${JSON.stringify(later)}, answer: ${JSON.stringify(confirmed)}, saved: ${saved16})`);
      // Agreed for good: nothing typed from then to the reload is taken, so nothing is lost with the page.
      await run(() => window.__rySwitch.barrier('ry-2'));
      await sleep(500);
      const last = await run(() => window.__rySwitch.confirm('ry-2'));
      const shut = await typeDue('SwitchSaved', '17');
      const reloads = await run(() => window.__rySwitch.reload('ry-2'));
      await run(() => window.__rySwitch.thaw('ry-2'));
      const after = await typeDue('SwitchSaved', '18');
      await tap({ x: 900, y: 600 });
      const saved18 = await saved('RYB/SwitchSaved.md', 'due', '2026-12-18');
      check(last.ok === true && shut.shows === '2026-12-16' && !shut.focused && reloads === 1 && after.shows === '2026-12-18' && saved18 === '2026-12-18',
        `17 typed after this window's last agreement: not taken, and it reloads; with the gate open again 18 is (answer: ${JSON.stringify(last)}, after 17: ${JSON.stringify(shut)}, reloads: ${reloads}, after 18: ${JSON.stringify(after)}, saved: ${saved18})`);
    }
    {
      const path = 'RYB/SwitchFails.md';
      const typed = await typeDue('SwitchFails', '15');
      await run((path) => { window.__ryFail = { how: 'read', path, times: 0 }; }, path);
      const refused = await run(() => window.__rySwitch.barrier('ry-3'));
      await run(() => window.__rySwitch.thaw('ry-3'));
      await run(() => { window.__ryFail = null; });
      const before = await dueOf(path);
      const agreed = await run(() => window.__rySwitch.barrier('ry-4'));
      await run(() => window.__rySwitch.thaw('ry-4'));
      const due = await dueOf(path);
      check(typed.focused && refused.ok === false && refused.failed?.[0] === '“due” in SwitchFails.md could not be saved' && before === '2026-12-02' && agreed.ok === true && due === '2026-12-15',
        `the same with the note's read failing: this window refuses and names the cell; once it can be read, the 15th is saved before it agrees (refused: ${JSON.stringify(refused)}, on disk: ${before}, then: ${JSON.stringify(agreed)}, saved: ${due})`);
    }
    // Integration review int5: 15 typed over the 2nd, still focused, when the note is saved with the 20th
    // elsewhere; then the other window switches. No read has failed: the first one finds the 20th.
    {
      const path = 'RYB/SwitchOver.md';
      const typed = await typeDue('SwitchOver', '15');
      await run(async (path) => { const { api } = await import('/src/api.ts'); await api.writeNote(path, '---\ndue: 2026-12-20\n---\nSwitchOver\n'); }, path);
      const still = await state(cell('SwitchOver', 'due'));
      const refused = await run(() => window.__rySwitch.barrier('ry-5'));
      await run(() => window.__rySwitch.thaw('ry-5'));
      const kept = await dueOf(path);
      const told = await run(() => [...document.querySelectorAll('.notice')].some((n) => n.textContent.includes('SwitchOver.md was changed elsewhere meanwhile')));
      // The table shows the 20th once it is read again; 15 typed over that is saved, and the switch may go.
      for (let i = 0; i < 60 && (await state(cell('SwitchOver', 'due')))?.shows !== '2026-12-20'; i++) await sleep(50);
      const redrawn = (await state(cell('SwitchOver', 'due')))?.shows;
      await typeDue('SwitchOver', '15');
      const agreed = await run(() => window.__rySwitch.barrier('ry-6'));
      await run(() => window.__rySwitch.thaw('ry-6'));
      const due = await dueOf(path);
      check(typed.shows === '2026-12-15' && still.focused && still.shows === '2026-12-15' && refused.ok === false && refused.failed?.[0]?.startsWith('“due” in SwitchOver.md was changed elsewhere meanwhile') && told && kept === '2026-12-20' && redrawn === '2026-12-20' && agreed.ok === true && due === '2026-12-15',
        `15 typed over the 2nd, the 20th saved elsewhere, then another window switches vaults: this window refuses, names the conflict and keeps the 20th; 15 typed again over the 20th is saved (typed: ${JSON.stringify(still)}, refused: ${JSON.stringify(refused)}, told here: ${told}, on disk: ${kept}, then shown: ${redrawn}, answer: ${JSON.stringify(agreed)}, saved: ${due})`);
    }
    // Two edits of one cell without leaving the table: the second is over the first, never a conflict.
    {
      await typeDue('SwitchOver', '16');
      await tap({ x: 900, y: 600 });
      await typeDue('SwitchOver', '17');
      await tap({ x: 900, y: 600 });
      const due = await saved('RYB/SwitchOver.md', 'due', '2026-12-17');
      const failed = await run(async () => (await import('/src/editGate.ts')).failedSaves());
      check(due === '2026-12-17' && !failed.length, `16, then 17 typed in the same date cell at once after: the 17th is saved, no conflict (saved: ${due}, failed: ${JSON.stringify(failed)})`);
    }
    // 18 typed over the 17th, the field left and gone back to at once, so the table isn't drawn again: the cell
    // knows the 18th as its own. The 17th, put back elsewhere, is a change to it, though the row was drawn with it.
    {
      const path = 'RYB/SwitchOver.md', date = cell('SwitchOver', 'due');
      await typeDue('SwitchOver', '18');
      await run((selector) => { const i = document.querySelector(selector); window.__ryCell = i; i.blur(); i.focus(); }, date);
      const own = await saved(path, 'due', '2026-12-18');
      await sleep(300);
      await run(async (path) => { const { api } = await import('/src/api.ts'); await api.writeNote(path, '---\ndue: 2026-12-17\n---\nSwitchOver\n'); }, path);
      const typed = await typeDue('SwitchOver', '19');
      const drawnOnce = await run((selector) => document.querySelector(selector) === window.__ryCell, date);
      await tap({ x: 900, y: 600 });
      const failures = () => run(async () => (await import('/src/editGate.ts')).failedSaves());
      for (let i = 0; i < 60 && !(await failures()).length; i++) await sleep(50);
      const failed = await failures(), kept = await dueOf(path);
      // Set over the 17th once the table shows it: saved, and nothing is left failed.
      for (let i = 0; i < 60 && (await state(date))?.shows !== '2026-12-17'; i++) await sleep(50);
      await typeDue('SwitchOver', '18');
      await tap({ x: 900, y: 600 });
      const due = await saved(path, 'due', '2026-12-18'), left = await failures();
      check(own === '2026-12-18' && drawnOnce && typed.focused && typed.shows === '2026-12-19' && failed.length === 1 && kept === '2026-12-17' && due === '2026-12-18' && !left.length,
        `18 saved from a date cell gone back to at once, the 17th put back elsewhere, then 19 typed there: refused, the 17th kept; 18 typed over it is saved (first: ${own}, same field: ${drawnOnce}, typed: ${JSON.stringify(typed)}, failed: ${JSON.stringify(failed)}, on disk: ${kept}, then: ${due}, left failed: ${JSON.stringify(left)})`);
    }
    // Integration review int7: 18 typed over the 17th, the field left and gone back to at once (the table isn't drawn
    // again), then Escape: before the 18th is saved, after it, and after typing 19 over it. Nothing more is written.
    {
      const names = { EscSoon: 'at once', EscSaved: 'once the 18th is saved', EscTyped: 'after 19 typed over the saved 18th' };
      await run(async (names) => {
        const { api } = await import('/src/api.ts');
        for (const name of names) await api.createNote(`RYB/${name}.md`, `---\ndue: 2026-12-17\n---\n${name}\n`);
        await ws.vault.refreshFiles();
        window.__ryWrites = [];
        const write = api.writeNote;
        api.writeNote = (path, text, ...rest) => { window.__ryWrites.push(`${path} ${/^due: (.*)$/m.exec(text)?.[1]}`); return write(path, text, ...rest); };
        window.__ryUnwatch = () => { api.writeNote = write; };
      }, Object.keys(names));
      for (const [name, when] of Object.entries(names)) {
        const path = `RYB/${name}.md`, date = cell(name, 'due');
        const drawn = await typeDue(name, '18');
        await run((selector) => { const i = document.querySelector(selector); window.__ryCell = i; i.blur(); i.focus(); }, date);
        if (name !== 'EscSoon') { await saved(path, 'due', '2026-12-18'); await sleep(300); }
        const typed = name === 'EscTyped' ? await typeDue(name, '19') : await state(date);
        const again = await run((selector) => document.querySelector(selector) === window.__ryCell, date);
        await press('Escape');
        const after = await state(date);
        await sleep(800);
        const due = await saved(path, 'due', '2026-12-18'), shown = await state(date);
        const writes = await run((path) => window.__ryWrites.filter((w) => w.startsWith(path)), path);
        const failed = await run(async () => (await import('/src/editGate.ts')).failedSaves());
        check(drawn.shows === '2026-12-18' && again && typed.focused && typed.shows === (name === 'EscTyped' ? '2026-12-19' : '2026-12-18') && after.shows === '2026-12-18' && !after.focused && shown.shows === '2026-12-18' && due === '2026-12-18' && writes.length === 1 && !failed.length,
          `18 typed over the 17th in a date cell gone back to at once, then Escape ${when}: the 18th stays, written once (same field: ${again}, before Escape: ${JSON.stringify(typed)}, after: ${JSON.stringify(after)}, then: ${JSON.stringify(shown)}, saved: ${due}, writes: ${JSON.stringify(writes)}, failed: ${JSON.stringify(failed)})`);
      }
      await run(() => window.__ryUnwatch());
    }
    // Integration review int6: this window saves the 20th itself; elsewhere the 2nd is put back, and the table reads
    // it (as the app does when its watcher tells it); 15 typed over that, still focused, when the 20th is saved
    // elsewhere again. The window's own 20th is older than the row, so it doesn't excuse writing over this one.
    {
      const path = 'RYB/SwitchBack.md', date = cell('SwitchBack', 'due');
      const put = (day) => run(async (path, day) => { const { api } = await import('/src/api.ts'); await api.writeNote(path, `---\ndue: 2026-12-${day}\n---\nSwitchBack\n`); }, path, day);
      await typeDue('SwitchBack', '20');
      await tap({ x: 900, y: 600 });
      const own = await saved(path, 'due', '2026-12-20');
      await sleep(500);
      await put('02');
      await run((path) => ws.vault.written(path), path);
      for (let i = 0; i < 60 && (await state(date))?.shows !== '2026-12-02'; i++) await sleep(50);
      const fresh = (await state(date))?.shows;
      const typed = await typeDue('SwitchBack', '15');
      await put('20');
      const refused = await run(() => window.__rySwitch.barrier('ry-7'));
      await run(() => window.__rySwitch.thaw('ry-7'));
      const kept = await dueOf(path);
      for (let i = 0; i < 60 && (await state(date))?.shows !== '2026-12-20'; i++) await sleep(50);
      await typeDue('SwitchBack', '15');
      const agreed = await run(() => window.__rySwitch.barrier('ry-8'));
      await run(() => window.__rySwitch.thaw('ry-8'));
      const due = await dueOf(path);
      check(own === '2026-12-20' && fresh === '2026-12-02' && typed.focused && typed.shows === '2026-12-15' && refused.ok === false && refused.failed?.[0]?.startsWith('“due” in SwitchBack.md was changed elsewhere meanwhile') && kept === '2026-12-20' && agreed.ok === true && due === '2026-12-15',
        `the 20th saved here, the 2nd put back elsewhere and shown, 15 typed over it, the 20th saved elsewhere again, then another window switches vaults: this window refuses, names the conflict and keeps the 20th; 15 typed over the 20th is saved (own: ${own}, then shown: ${fresh}, typed: ${JSON.stringify(typed)}, refused: ${JSON.stringify(refused)}, on disk: ${kept}, answer: ${JSON.stringify(agreed)}, saved: ${due})`);
    }
    // Then the window that starts it: 15 typed, its read failing, the note changed to the 20th by another program
    // meanwhile. The switch asks, in the app's own dialog; staying keeps the vault, and only giving the 15th up goes.
    {
      const path = 'RYB/SwitchClash.md';
      await typeDue('SwitchClash', '15');
      await run((path) => { window.__ryFail = { how: 'read', path, times: 0 }; }, path);
      await tap({ x: 900, y: 600 });
      await sleep(300);
      await run(async (path) => { window.__ryFail = null; const { api } = await import('/src/api.ts'); await api.writeNote(path, '---\ndue: 2026-12-20\n---\nSwitchClash\n'); }, path);
      const answers = [];
      for (const button of ['Stay in this vault', 'Switch without saving']) {
        await run(() => window.__rySwitch.start());
        const find = (label) => { const b = [...document.querySelectorAll('.mod-confirm button')].find((b) => b.textContent === label); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, says: b.closest('.modal').querySelector('.modal-content').textContent }; };
        let at = null;
        for (let i = 0; i < 40 && !(at = await run(find, button)); i++) await sleep(50);
        await sleep(300);
        if (at) { at = await run(find, button); await tap({ x: at.x, y: at.y }); }
        answers.push({ says: at?.says, ...(await run(() => window.__ryStarted)), due: await dueOf(path) });
        await sleep(400);
      }
      await run(() => window.__rySwitch.back());
      const [stay, go] = answers;
      check(stay.says?.includes('was changed elsewhere meanwhile') && !stay.ok && !stay.opened && !stay.reloaded && go.says && go.ok && go.opened === 1 && go.reloaded === 1 && stay.due === '2026-12-20' && go.due === '2026-12-20',
        `15 typed, its read failing, the note changed to the 20th meanwhile, then a vault switch: it asks; "Stay in this vault" opens and reloads nothing, "Switch without saving" goes; the 20th stays (${JSON.stringify(answers)})`);
    }
    // Review r24: in another row whose note isn't open, Pair, 15 typed in the date's day and a pause, then a
    // click on the row's checkbox. Leaving the date starts its write, whose read of the note is held; the
    // checkbox's write waits its turn, so it reads the note with the date written. Released during a close,
    // both are on disk at destroy, and the body is as it was.
    const pairDate = cell('Pair', 'due'), pairBox = `.bases-table tr[data-path="RYB/Pair.md"] td[data-property="done"] input[type="checkbox"]`;
    const pairLoaded = await run(() => ws.editors.isLoaded('RYB/Pair.md'));
    r = await rect(pairDate);
    await tap({ x: r.x + 52, y: r.y + r.h / 2 });
    await type('15');
    await sleep(400);
    const typedPair = await state(pairDate);
    await run(() => { window.__ryHeld = { path: 'RYB/Pair.md', reads: 0, until: new Promise((resolve) => { window.__ryHeldGo = resolve; }) }; });
    const box = await rect(pairBox);
    await tap({ x: box.x + box.w / 2, y: box.y + box.h / 2 });
    await sleep(300);
    // Reads of the note while the first is held: one (the checkbox's waits its turn). Leaving the date has the
    // table rebuilt from the file, so until the writes land the box may show the file's value (unchecked).
    const mid = await run((selector) => ({ checked: document.querySelector(selector)?.checked, reads: window.__ryHeld.reads }), pairBox);
    await run(() => { window.__ryPair = window.__ryClose(); });
    await sleep(300);
    const closedPair = await run(() => { window.__ryHeldGo(); window.__ryHeld = null; return window.__ryPair; });
    await sleep(800);
    const shownPair = await run((date, box) => ({ due: document.querySelector(date)?.value, done: document.querySelector(box)?.checked }), pairDate, pairBox);
    check(!pairLoaded && typedPair.focused && typedPair.shows === '2026-12-15' && mid.reads === 1 && closedPair?.Pair === '---\ndue: 2026-12-15\ndone: true\n---\nPair\n' && shownPair.due === '2026-12-15' && shownPair.done === true,
      `15 typed in a Base's date cell (Pair, note not open), then a click on the row's checkbox while the date's read is held: both written, the body as it was (typed: ${JSON.stringify(typedPair)}, after the click: ${JSON.stringify(mid)}, at destroy: ${JSON.stringify(closedPair?.Pair)}, the table then: ${JSON.stringify(shownPair)})`);
    // Review r29: a click on Box's checkbox (its note not open, nothing queued) writes the note directly;
    // that write is held while the note opens beside the table, unchecked as on disk then. From the write's
    // landing until just after a second click, every read of the note is held (a reload of the editor
    // would read it). The second click unchecks the box: the open editor has taken the written note
    // already, so the uncheck is made on it and saved, not lost against the editor's older text.
    const boxCell = `.bases-table tr[data-path="RYB/Box.md"] td[data-property="done"] input[type="checkbox"]`;
    await run(async () => {
      const { api } = await import('/src/api.ts');
      const write = api.writeNote, read = api.readNote;
      api.writeNote = async (path, ...rest) => {
        const held = window.__ryWriteHeld;
        if (!held || path !== held.path || held.writes++) return write.call(api, path, ...rest);
        await held.until;
        const done = await write.call(api, path, ...rest);
        window.__ryReadHeld = { path, reads: 0, until: new Promise((resolve) => { window.__ryReadGo = resolve; }) };
        return done;
      };
      api.readNote = async (path, ...rest) => {
        const held = window.__ryReadHeld;
        if (held && path === held.path) { held.reads++; const text = await read.call(api, path, ...rest); await held.until; return text; }
        return read.call(api, path, ...rest);
      };
      window.__ryWriteHeld = { path: 'RYB/Box.md', writes: 0, until: new Promise((resolve) => { window.__ryWriteGo = resolve; }) };
    });
    const boxAt = async () => {
      await run((selector) => document.querySelector(selector)?.scrollIntoView({ block: 'center', inline: 'center' }), boxCell);
      const b = await rect(boxCell);
      return { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    };
    const boxLoaded = await run(() => ws.editors.isLoaded('RYB/Box.md'));
    await tap(await boxAt());
    await sleep(200);
    const heldBox = await run(() => window.__ryWriteHeld.writes);
    await run(async () => { await ws.open('RYB/Box.md', { where: 'right' }); });
    await sleep(500);
    const openedBox = await run(() => ws.editors.doc('RYB/Box.md')?.toString());
    const second = await boxAt();
    await run(() => { window.__ryWriteGo(); window.__ryWriteHeld = null; });
    await tap(second);
    await sleep(300);
    const heldReads = await run(() => { const n = window.__ryReadHeld?.reads; window.__ryReadHeld = null; window.__ryReadGo?.(); return n; });
    // Saves wait a moment after the last change.
    let boxNow;
    for (let i = 0; i < 60; i++) {
      boxNow = await run(async (selector) => { const { api } = await import('/src/api.ts'); return { disk: await api.readNote('RYB/Box.md'), editor: ws.editors.doc('RYB/Box.md')?.toString(), shown: document.querySelector(selector)?.checked }; }, boxCell);
      if (boxNow.disk.includes('done: false') && boxNow.editor?.includes('done: false')) break;
      await sleep(50);
    }
    const unchecked = '---\ndone: false\n---\nBox\n';
    check(!boxLoaded && heldBox === 1 && openedBox === unchecked && boxNow.disk === unchecked && boxNow.editor === unchecked && boxNow.shown === false,
      `a click on Box's checkbox (note not open), its write held while the note opens beside the table, then a second click as the write lands, the note's reads held meanwhile: the uncheck is saved, in the editor and on disk (opened as: ${JSON.stringify(openedBox)}, reads held: ${heldReads}, then: ${JSON.stringify(boxNow)})`);
    await run(async () => { await ws.open('RY typed.md'); });
    await sleep(300);
  }

  // Review r10: the page reloaded (the browser's own reload, so its beforeunload) with 15 typed into a
  // date's day, the field still focused: the date goes to the note's write before the page is gone. The
  // browser mock keeps notes in memory only, so every note write is recorded in sessionStorage as it is
  // sent (its note and due value), and read after the reload: one write, to this note, with the date.
  await open('RY unload.md', 'due: 2026-12-02');
  at = await parts(field('date'));
  // Earlier notes' saves land first, so the record holds only what this check makes.
  await sleep(1500);
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const write = api.writeNote;
    sessionStorage.setItem('ry-unload', '[]');
    api.writeNote = (path, content, ...rest) => {
      const sent = JSON.parse(sessionStorage.getItem('ry-unload'));
      sent.push({ path, due: content.match(/^due:(.*)$/m)?.[1].trim() ?? null });
      sessionStorage.setItem('ry-unload', JSON.stringify(sent));
      return write(path, content, ...rest);
    };
  });
  await tap(at.day);
  await type('15');
  await sleep(150);
  const typedUnload = { field: await run((selector) => document.querySelector(selector).value, field('date')), focused: await run((selector) => document.activeElement === document.querySelector(selector), field('date')), sent: await run(() => sessionStorage.getItem('ry-unload')) };
  await send('Page.reload');
  let sentUnload;
  for (let i = 0; i < 100; i++) {
    try {
      if (await run(() => !!window.ws)) { sentUnload = await run(() => sessionStorage.getItem('ry-unload')); break; }
    } catch { /* the page is still loading */ }
    await sleep(100);
  }
  check(typedUnload.field === '2026-12-15' && typedUnload.focused && typedUnload.sent === '[]' && sentUnload === JSON.stringify([{ path: 'RY unload.md', due: '2026-12-15' }]),
    `15 typed in the day, then the page reloaded with the field focused: one write, of 2026-12-15 to that note, as the page goes (before the reload: ${JSON.stringify(typedUnload)}, written during it: ${sentUnload})`);
});

// Review r15/r16 (above): where each part is drawn, found without partSpans: a real click every 3px across
// the field's content box (the calendar button is in its padding), then Up (the part that changed is the
// one clicked) and Down. The parts found must be the layout's, in its order; measured, partSpans must give
// the same parts, and every click well inside a part it measures must have stepped that part.
async function spanChecks({ run, send, press, check, move }, cases) {
  const field = (type) => `.cm-content .property-value[data-type="${type}"] input`;
  const rect = (selector) => run((selector) => {
    const r = document.querySelector(selector).getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height };
  }, selector);
  const tap = async (p) => {
    await move(p);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1 });
    await sleep(60);
  };
  const open = async (path, line) => {
    await run(async (path, line) => {
      const { api } = await import('/src/api.ts');
      await api.createNote(path, `---\n${line}\n---\nBody line.\n`);
      await ws.vault.refreshFiles();
      await ws.open(path);
    }, path, line);
    await sleep(400);
  };
  for (const [name, line, type, lang, want, measured, zoom = 0] of cases) {
    // Grove's zoom level, as the browser preview applies it (CSS zoom on the page; the app zooms its webview).
    // The zoom is applied a moment after the setting; the page is measured once it is.
    if (zoom) { await run((zoom) => settings.set('appearance.json', 'zoomLevel', zoom), zoom); await sleep(1000); }
    const factor = 1.2 ** zoom;
    await open(`${name}.md`, line);
    if (lang) await run((selector, lang) => { document.querySelector(selector).lang = lang; }, field(type), lang);
    await sleep(200);
    const spans = await run((selector, seconds) => import('/src/editor/dateTyping.ts').then(({ partSpans }) => partSpans(document.querySelector(selector), seconds)), field(type), type === 'datetime');
    let r = await rect(field(type));
    const value = () => run((selector) => document.querySelector(selector)?.value ?? null, field(type));
    const start = await value();
    const pick = (v) => { const m = /^(\d+)-(\d+)-(\d+)(?:T(\d+):(\d+)(?::(\d+))?)?/.exec(v) ?? []; return { year: m[1], month: m[2], day: m[3], hour: m[4] && String(+m[4] % 12), minute: m[5], second: m[6], dayPeriod: m[4] && String(+m[4] >= 12) }; };
    const hits = [];
    // Zoomed (CSS zoom): only that nothing is measured; Chromium's own clicks there don't match its drawing.
    if (want) for (let x = Math.round(r.x + 24 * factor); x < Math.min(r.x + r.w - 2, r.x + 260 * factor); x += 3) {
      await tap({ x, y: r.y + r.h / 2 });
      await press('ArrowUp');
      const [a, b] = [pick(start), pick(await value())];
      const got = Object.keys(a).filter((k) => a[k] !== b[k]).join('+');
      if (got) await press('ArrowDown');
      if (await value() !== start) {
        await press('Escape');
        await tap({ x: 900, y: 600 });
        await open(`${name}.md`, line);
        if (lang) await run((selector, lang) => { document.querySelector(selector).lang = lang; }, field(type), lang);
        await sleep(300);
        const again = await rect(field(type));
        if (Math.abs(again.x - r.x) > 0.5 || Math.abs(again.y - r.y) > 0.5) console.log(`${name}: the field moved after reopening, ${JSON.stringify(r)} to ${JSON.stringify(again)}`);
        r = again;
      }
      hits.push([x, got]);
    }
    await tap({ x: 900, y: 600 });
    await sleep(300);
    // A click that stepped two parts at once (a week: the calendar's own button, left of the parts) is on none.
    const order = hits.reduce((seen, [, got]) => (got && !got.includes('+') && got !== seen.at(-1) ? [...seen, got] : seen), []);
    const inside = (spans ?? []).map((span) => [span.type, hits.filter(([x]) => x > span.left + 2 && x < span.right - 2).map(([, got]) => got)]);
    check((!want || JSON.stringify(order) === JSON.stringify(want)) && (measured
      ? JSON.stringify((spans ?? []).map((span) => span.type)) === JSON.stringify(want) && inside.every(([type, got]) => got.length && got.every((g) => g === type))
      : spans === null),
      `${name}: ${type}${lang ? ` (lang ${lang})` : ''}${zoom ? ` at ${Math.round(factor * 100)}% (${await run(() => document.documentElement.style.zoom)})` : ''} ${start}: parts found by clicking across the field ${JSON.stringify(order)}; ${measured ? `measured the same, and every click well inside a measured part stepped it (${JSON.stringify(inside)})` : `nothing measured (${JSON.stringify(spans)})`}`);
    if (zoom) { await run(() => settings.set('appearance.json', 'zoomLevel', 0)); await sleep(1000); }
  }
}

// The browser itself in en-GB (Chromium takes its locale, and so the field's layout, from the environment
// it starts in; a page's lang or an emulated locale changes Intl but not the field): day, month, year,
// 24-hour, measured the same as the field draws it.
Object.assign(process.env, { LANGUAGE: 'en_GB', LC_ALL: 'en_GB.UTF-8', LANG: 'en_GB.UTF-8' });
await withBrowser(async ({ send, run, press, move, check }) => {
  await spanChecks({ run, send, press, check, move }, [
    ['RY spans gb', 'when: 2026-12-02T08:01:37', 'datetime', '', ['day', 'month', 'year', 'hour', 'minute', 'second'], true],
  ]);
});
