// S1208 SH: settings dropdowns and controls stay inside their card, at their usable width.
// The "Embedded web pages" dropdown ran past its card's right edge: its long
// description took the row's width, the control column shrank under the
// select, and the select (which cannot shrink below its own width) spilled
// out, with its chevron over the label. Headless Chromium, real clicks, keys
// and typing, the mock vault with an .obsidian folder; windows 1920 to 500
// (720 is the desktop window's minimum) and zoom levels -1 to 3 (3 is the most
// Grove allows). The open native list and a pointer click on one of its
// options are checked in the real app by scripts/test-s1208-sh-real.mjs:
// Chromium draws that list in a popup widget that CDP input does not reach.
import { withBrowser, sleep } from './browser.mjs';

const shots = process.env.SH_SHOTS;
const WIDTHS = [1920, 1280, 1000, 800, 720, 600, 500];
const DESKTOP_MIN = 720;
const factor = (level) => Math.pow(1.2, level);

await withBrowser(async ({ send, run, chord, click, press, check, shot }) => {
  const size = async (width) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(120);
  };
  const zoom = async (level) => {
    await run(async (level) => { const { settings } = await import('/src/settings/store.ts'); await settings.set('appearance.json', 'zoomLevel', level); }, level);
    await sleep(120);
  };
  const section = async (id) => {
    await click(`.vertical-tab-nav-item[data-setting-id="${id}"]`);
    await sleep(40);
  };
  const into = (sel) => run((sel) => document.querySelector(sel).scrollIntoView({ block: 'center' }), sel);
  // Real typing: a key event with its text for each character.
  const type = async (text) => {
    for (const c of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c, unmodifiedText: c });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: c });
    }
  };
  const config = (name) => run(async (name) => { const { api } = await import('/src/api.ts'); return api.readConfig(name); }, name);
  const until = async (name, ok) => {
    let text = null;
    for (let i = 0; i < 40; i++) {
      text = await config(name);
      if (text && ok(JSON.parse(text))) return text;
      await sleep(100);
    }
    return `not yet: ${text}`;
  };
  const flat = (s) => String(s).replace(/\s+/g, ' ');

  const SEL = 'select[aria-label="Embedded web pages"]';
  const web = () => run((SEL) => {
    const sel = document.querySelector(SEL);
    sel.scrollIntoView({ block: 'center' });
    const rect = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width }; };
    const item = sel.closest('.setting-item');
    return {
      sel: rect(sel),
      chevron: rect(item.querySelector('.dropdown-chevron')),
      card: rect(sel.closest('.setting-items')),
      info: rect(item.querySelector('.setting-item-info')),
      desc: rect(item.querySelector('.setting-item-description')),
      value: sel.value,
      label: sel.selectedOptions[0].textContent,
    };
  }, SEL);
  // A control's own width comes from a hidden copy beside it, out of the
  // flow, at its natural size (a select's fits its longest option). The page
  // allows no eval, so each page function below carries its own copy.
  // Every row in the open section: each control inside its card, and each
  // dropdown, field and slider at its own width, or the row's full width
  // where the row is narrower than that.
  const audit = (level) => run((f) => {
    const natural = (el) => {
      const copy = el.cloneNode(true);
      Object.assign(copy.style, { position: 'absolute', visibility: 'hidden', left: '0', top: '0' });
      el.parentElement.append(copy);
      const w = copy.getBoundingClientRect().width;
      copy.remove();
      return w;
    };
    const out = [], usable = [];
    for (const item of document.querySelectorAll('.setting-items > .setting-item')) {
      if (!item.offsetParent) continue;
      const name = item.querySelector('.setting-item-name')?.textContent;
      const c = item.closest('.setting-items').getBoundingClientRect();
      for (const el of item.querySelectorAll('.setting-item-control *')) {
        const r = el.getBoundingClientRect();
        if (r.width && (r.right > c.right + 0.5 || r.left < c.left - 0.5)) {
          out.push(`${name}: ${el.tagName.toLowerCase()} ${Math.round(r.left - c.left)}..${Math.round(r.right - c.right)}`);
          break;
        }
      }
      if (item.closest('.mod-hotkeys')) continue;
      const room = item.getBoundingClientRect().width - 40 * f;
      for (const el of item.querySelectorAll('.setting-item-control select, .setting-item-control input.setting-input, .setting-item-control input.slider')) {
        if (!el.offsetParent) continue;
        const w = el.getBoundingClientRect().width, need = Math.min(natural(el), room);
        if (w < need - 0.5) usable.push(`${name}: ${el.tagName.toLowerCase()}.${el.className} ${w.toFixed(0)} < ${need.toFixed(0)}`);
      }
    }
    return { out, usable };
  }, factor(level));
  const fits = (sel) => run((sel) => {
    const el = document.querySelector(sel);
    const copy = el.cloneNode(true);
    Object.assign(copy.style, { position: 'absolute', visibility: 'hidden', left: '0', top: '0' });
    el.parentElement.append(copy);
    const n = copy.getBoundingClientRect().width;
    copy.remove();
    const w = el.getBoundingClientRect().width;
    return { ok: w >= n - 0.5, w: Math.round(w), n: Math.round(n), label: el.selectedOptions?.[0]?.textContent };
  }, sel);
  const insideCard = (sel) => run((sel) => {
    const el = document.querySelector(sel), r = el.getBoundingClientRect(), c = el.closest('.setting-items').getBoundingClientRect();
    return { ok: r.left >= c.left - 0.5 && r.right <= c.right + 0.5, at: `${Math.round(r.left)}..${Math.round(r.right)} in ${Math.round(c.left)}..${Math.round(c.right)}` };
  }, sel);

  // An Obsidian vault: the mock gets an .obsidian folder with an app.json of its own.
  await run(() => {
    localStorage.setItem('grove.mock.obsidian:app.json', '{\n  "alwaysUpdateLinks": true\n}');
    window.__stale = true;
    location.reload();
  });
  for (let i = 0; i < 100 && !await run(() => !window.__stale && !!window.ws?.active?.path).catch(() => false); i++) await sleep(100);
  await sleep(200);

  await chord(',');
  await sleep(120);
  check(await run(() => !!document.querySelector('.modal.mod-settings')), 'Ctrl+, opens settings');
  await section('editor');
  check(await run((SEL) => !!document.querySelector(SEL)?.offsetParent, SEL), 'clicking Editor shows the Embedded web pages dropdown');

  for (const level of [0, 3, 2, -1]) {
    await zoom(level);
    await size(1920);
    const full = (await web()).sel.width;
    for (const width of WIDTHS) {
      await size(width);
      const m = await web();
      const at = `width ${width}, zoom ${level}`;
      check(m.sel.right <= m.card.right + 0.5 && m.sel.left >= m.card.left - 0.5,
        `${at}: Embedded web pages dropdown is inside its card (select ${m.sel.left.toFixed(0)}..${m.sel.right.toFixed(0)}, card ${m.card.left.toFixed(0)}..${m.card.right.toFixed(0)})`);
      check(m.chevron.left >= m.sel.left && m.chevron.right <= m.sel.right + 0.5 && m.sel.right - m.chevron.right < 16,
        `${at}: its chevron sits at the select's right end (chevron ends ${m.chevron.right.toFixed(0)}, select ${m.sel.right.toFixed(0)})`);
      if (width >= DESKTOP_MIN) check(m.sel.width >= full - 0.5, `${at}: the dropdown keeps its full width, "${m.label}" unclipped (${m.sel.width.toFixed(0)} of ${full.toFixed(0)}px)`);
      const beside = m.sel.left >= m.info.right;
      const below = m.sel.top >= m.desc.bottom;
      check((beside || below) && m.info.width >= 120,
        `${at}: the description reads ${beside ? 'beside' : 'above'} the dropdown, ${m.info.width.toFixed(0)}px wide`);
      if (shots && level === 0 && (width === 1280 || width === 600)) await shot(`after-webembeds-${width}`);
      if (shots && level === 3 && width === 720) await shot('after-webembeds-720-zoom3');
    }
  }
  await zoom(0);
  await size(1280);

  // Rows that only show for some choices, revealed with real clicks and keys
  // so the audit below covers them too.
  await section('files');
  for (const [label, downs, revealed] of [
    ['Default location for new notes', 2, 'Folder to create new notes in'],
    ['Default location for new attachments', 1, 'Attachment folder path'],
  ]) {
    const s = `select[aria-label="${label}"]`;
    await into(s);
    await click(s);
    for (let i = 0; i < downs; i++) await press('ArrowDown');
    await press('Enter');
    await sleep(60);
    check(await run((name) => [...document.querySelectorAll('.setting-item')].some((el) => el.offsetParent && el.querySelector('.setting-item-name')?.textContent === name), revealed),
      `choosing "In the folder specified below" in ${label} shows ${revealed}`);
  }
  await section('daily-notes');
  await into('select[aria-label="Date format"]');
  await click('select[aria-label="Date format"]');
  await press('End');
  await press('Enter');
  await sleep(60);
  check(await run(() => [...document.querySelectorAll('.setting-item')].some((el) => el.offsetParent && el.querySelector('.setting-item-name')?.textContent === 'Custom format')),
    'choosing Custom in Date format shows the Custom format field');

  // Every settings control, every section, from a wide window to under the
  // desktop minimum at zoom 0 and 2, and down to the minimum at zoom 3 (the
  // window is never narrower than 720px, so 720 at zoom 3 is the tightest a
  // person can make it).
  const sections = await run(() => [...document.querySelectorAll('.vertical-tab-nav-item')].map((el) => el.dataset.settingId));
  for (const [level, widths] of [[0, [1280, 800, 720, 600, 500]], [2, [1280, 800, 720, 600, 500]], [3, [1280, 1000, 800, 720]]]) {
    await zoom(level);
    for (const width of widths) {
      await size(width);
      const out = [], usable = [];
      for (const id of sections) {
        await section(id);
        const a = await audit(level);
        for (const b of a.out) out.push(`${id}: ${b}`);
        for (const b of a.usable) usable.push(`${id}: ${b}`);
      }
      const at = `width ${width}, zoom ${level}`;
      check(!out.length, `${at}: every control in every settings section is inside its card${out.length ? ` (${out.join('; ')})` : ''}`);
      check(!usable.length, `${at}: every dropdown, field and slider keeps its own width, or the row's${usable.length ? ` (${usable.join('; ')})` : ''}`);
    }
  }
  await zoom(0);

  // Choosing an option with a click and keys saves it: Grove's own key in .grove/app.json.
  await size(1280);
  await section('editor');
  await into(SEL);
  const before = (await web()).value;
  await click(SEL);
  check(await run((SEL) => document.activeElement === document.querySelector(SEL), SEL), 'clicking the dropdown focuses it');
  await press('ArrowDown');
  await press('Enter');
  await sleep(60);
  const after = await web();
  check(before === 'always' && after.value === 'click' && after.label === 'Click to load', `the choice took: ${before} -> ${after.value} ("${after.label}")`);
  const grove = await until('app.json', (j) => j.webEmbeds === 'click');
  check(/"webEmbeds": "click"/.test(grove), `.grove/app.json holds "webEmbeds": "click" (${flat(grove)})`);
  const untouched = await config('obsidian/app.json');
  check(!/webEmbeds/.test(untouched) && JSON.parse(untouched).alwaysUpdateLinks === true, `.obsidian/app.json is untouched by Grove's key (${flat(untouched)})`);

  // One of Obsidian's keys, chosen the same way in a narrow window: .obsidian/app.json, Obsidian's spelling.
  await size(600);
  await section('files');
  const LINK = 'select[aria-label="New link format"]';
  await into(LINK);
  const linkBox = await insideCard(LINK);
  check(linkBox.ok, `width 600: New link format is inside its card (${linkBox.at})`);
  await click(LINK);
  await press('ArrowDown');
  await press('Enter');
  await sleep(60);
  check(await run((LINK) => document.querySelector(LINK).value, LINK) === 'relative', 'New link format took "Path from current file"');
  const obsidian = await until('obsidian/app.json', (j) => j.newLinkFormat === 'relative');
  check(/"newLinkFormat": "relative"/.test(obsidian) && JSON.parse(obsidian).alwaysUpdateLinks === true && !/webEmbeds/.test(obsidian),
    `.obsidian/app.json holds "newLinkFormat": "relative" and keeps its other keys (${flat(obsidian)})`);

  // The narrowest desktop window at the highest zoom: use a dropdown, a text field and a slider.
  await zoom(3);
  await size(DESKTOP_MIN);
  const at = `width ${DESKTOP_MIN}, zoom 3`;
  // The preview zooms with CSS zoom on the page, which also scales the
  // modal's 85vh height: at zoom 3 it would be 1.7 times the window's height,
  // with its last rows below the window where no pointer reaches. The app
  // zooms its whole webview instead, so vh shrinks with the zoom and the
  // modal fits the window; give it that height here.
  await run((f) => { document.querySelector('.modal.mod-settings').style.height = `${Math.min(0.85 * innerHeight / f, 1000)}px`; }, factor(3));
  await section('editor');
  await into(SEL);
  await click(SEL);
  await press('ArrowDown');
  await press('Enter');
  await sleep(60);
  const longest = await fits(SEL);
  const longestIn = await insideCard(SEL);
  check(longest.label === 'Off (show the link)' && longest.ok && longestIn.ok,
    `${at}: choosing "${longest.label}" shows the whole label (${longest.w} of ${longest.n}px) inside the card (${longestIn.at})`);
  const off = await until('app.json', (j) => j.webEmbeds === 'off');
  check(/"webEmbeds": "off"/.test(off), `${at}: .grove/app.json holds "webEmbeds": "off" (${flat(off)})`);

  await section('files');
  const FILTER = 'input[aria-label="Add an excluded file filter"]';
  await into(FILTER);
  const field = await fits(FILTER);
  const fieldIn = await insideCard(FILTER);
  check(fieldIn.ok, `${at}: the Excluded files field is inside its card, ${field.w}px of its ${field.n}px (${fieldIn.at})`);
  await click(FILTER);
  check(await run((FILTER) => document.activeElement === document.querySelector(FILTER), FILTER), `${at}: clicking the Excluded files field focuses it`);
  await type('Archive');
  check(await run((FILTER) => document.querySelector(FILTER).value, FILTER) === 'Archive', `${at}: typing into the Excluded files field shows "Archive"`);
  // The field suggests folders in a list that opens over the Add button; a
  // click on the row's name closes it first, as a person would.
  await click('.mod-filters .setting-item-name');
  const ADD = '.mod-filters .setting-item-control button';
  const addIn = await insideCard(ADD);
  check(addIn.ok, `${at}: its Add button is inside the card (${addIn.at})`);
  await click(ADD);
  await sleep(60);
  check(await run(() => [...document.querySelectorAll('.setting-filter-text')].some((el) => el.textContent === 'Archive')), `${at}: clicking Add lists the Archive filter`);
  const filters = await until('obsidian/app.json', (j) => j.userIgnoreFilters?.includes('Archive'));
  check(/"userIgnoreFilters": \[\s*"Archive"\s*\]/.test(filters), `${at}: .obsidian/app.json holds "userIgnoreFilters": ["Archive"] (${flat(filters)})`);
  if (shots) await shot('after-files-720-zoom3');

  await section('appearance');
  const SLIDER = 'input.slider[aria-label="Font size"]';
  await into(SLIDER);
  const slider = await fits(SLIDER);
  const sliderIn = await insideCard(SLIDER);
  check(slider.ok && sliderIn.ok, `${at}: the Font size slider keeps its width (${slider.w} of ${slider.n}px) inside the card (${sliderIn.at})`);
  if (shots) await shot('after-appearance-720-zoom3');
  // Press on the track past the knob (the knob jumps there), then drag further right.
  const track = await run((SLIDER) => { const r = document.querySelector(SLIDER).getBoundingClientRect(); return { left: r.left, width: r.width, y: r.top + r.height / 2 }; }, SLIDER);
  const from = track.left + track.width * 0.6, to = track.left + track.width * 0.8;
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from, y: track.y });
  await sleep(40);
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: from, y: track.y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(40);
  const pressed = await run((SLIDER) => Number(document.querySelector(SLIDER).value), SLIDER);
  for (let i = 1; i <= 6; i++) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from + ((to - from) * i) / 6, y: track.y, button: 'left', buttons: 1 });
    await sleep(20);
  }
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to, y: track.y, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(80);
  const moved = await run((SLIDER) => Number(document.querySelector(SLIDER).value), SLIDER);
  check(pressed > 16 && moved > pressed, `${at}: pressing the Font size track and dragging right moves it (16 -> ${pressed} -> ${moved})`);
  const sized = await until('obsidian/appearance.json', (j) => j.baseFontSize === moved);
  check(new RegExp(`"baseFontSize": ${moved}`).test(sized), `${at}: .obsidian/appearance.json holds "baseFontSize": ${moved} (${flat(sized)})`);
  const RESET = '.mod-slider:has(input[aria-label="Font size"]) .extra-setting-button';
  const resetIn = await insideCard(RESET);
  check(resetIn.ok, `${at}: its Restore default button is inside the card (${resetIn.at})`);
  await click(RESET);
  await sleep(60);
  check(await run((SLIDER) => Number(document.querySelector(SLIDER).value), SLIDER) === 16, `${at}: Restore default puts the font size back to 16`);
  await run(() => { document.querySelector('.modal.mod-settings').style.height = ''; });
  await zoom(0);
  await press('Escape');
}, { screenshots: shots });
