// S1208 SH: settings dropdowns and controls stay inside their card.
// The "Embedded web pages" dropdown ran past its card's right edge: its long
// description took the row's width, the control column shrank under the
// select, and the select (which cannot shrink below its own width) spilled
// out, with its chevron over the label. Headless Chromium, real clicks and
// keys, the mock vault; window widths 1920 to 500 and zoom levels -1, 0, 2.
import { withBrowser, sleep } from './browser.mjs';

const shots = process.env.SH_SHOTS;
const WIDTHS = [1920, 1280, 1000, 800, 600, 500];

await withBrowser(async ({ send, run, chord, click, press, check, shot }) => {
  const size = async (width) => {
    await send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
    await sleep(120);
  };
  const zoom = async (level) => {
    await run(async (level) => { const { settings } = await import('/src/settings/store.ts'); await settings.set('appearance.json', 'zoomLevel', level); }, level);
    await sleep(120);
  };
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
  // Every control of every row in the open section, against its card.
  const outside = () => run(() => {
    const out = [];
    for (const item of document.querySelectorAll('.setting-items > .setting-item')) {
      if (!item.offsetParent) continue;
      const c = item.closest('.setting-items').getBoundingClientRect();
      for (const el of item.querySelectorAll('.setting-item-control *')) {
        const r = el.getBoundingClientRect();
        if (r.width && (r.right > c.right + 0.5 || r.left < c.left - 0.5)) {
          out.push(`${item.querySelector('.setting-item-name')?.textContent}: ${el.tagName.toLowerCase()} ${Math.round(r.left - c.left)}..${Math.round(r.right - c.right)}`);
          break;
        }
      }
    }
    return out;
  });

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
  await click('.vertical-tab-nav-item[data-setting-id="editor"]');
  await sleep(60);
  check(await run((SEL) => !!document.querySelector(SEL)?.offsetParent, SEL), 'clicking Editor shows the Embedded web pages dropdown');

  // The dropdown's full width, measured where nothing squeezes it.
  await size(1920);
  const natural = (await web()).sel.width;

  for (const level of [0, 2, -1]) {
    await zoom(level);
    const full = level === 0 ? natural : (await (async () => { await size(1920); return (await web()).sel.width; })());
    for (const width of WIDTHS) {
      await size(width);
      const m = await web();
      const at = `width ${width}, zoom ${level}`;
      check(m.sel.right <= m.card.right + 0.5 && m.sel.left >= m.card.left - 0.5,
        `${at}: Embedded web pages dropdown is inside its card (select ${m.sel.left.toFixed(0)}..${m.sel.right.toFixed(0)}, card ${m.card.left.toFixed(0)}..${m.card.right.toFixed(0)})`);
      check(m.chevron.left >= m.sel.left && m.chevron.right <= m.sel.right + 0.5 && m.sel.right - m.chevron.right < 16,
        `${at}: its chevron sits at the select's right end (chevron ends ${m.chevron.right.toFixed(0)}, select ${m.sel.right.toFixed(0)})`);
      if (width >= 600) check(m.sel.width >= full - 0.5, `${at}: the dropdown keeps its full width, "${m.label}" unclipped (${m.sel.width.toFixed(0)} of ${full.toFixed(0)}px)`);
      const beside = m.sel.left >= m.info.right;
      const below = m.sel.top >= m.desc.bottom;
      check((beside || below) && m.info.width >= 120,
        `${at}: the description reads ${beside ? 'beside' : 'above'} the dropdown, ${m.info.width.toFixed(0)}px wide`);
      if (shots && level === 0 && (width === 1280 || width === 600)) await shot(`after-webembeds-${width}`);
    }
  }
  await zoom(0);

  // Every other settings control, every section, at a wide and a narrow window.
  const sections = await run(() => [...document.querySelectorAll('.vertical-tab-nav-item')].map((el) => el.dataset.settingId));
  for (const level of [0, 2]) {
    await zoom(level);
    for (const width of [1280, 800, 600, 500]) {
      await size(width);
      const bad = [];
      for (const id of sections) {
        await click(`.vertical-tab-nav-item[data-setting-id="${id}"]`);
        await sleep(30);
        for (const b of await outside()) bad.push(`${id}: ${b}`);
      }
      check(!bad.length, `width ${width}, zoom ${level}: every control in every settings section is inside its card${bad.length ? ` (${bad.join('; ')})` : ''}`);
    }
  }
  await zoom(0);

  // Choosing an option with a real click still works and saves app.json in Obsidian's spelling.
  await size(1280);
  await click('.vertical-tab-nav-item[data-setting-id="editor"]');
  await sleep(60);
  await run((SEL) => document.querySelector(SEL).scrollIntoView({ block: 'center' }), SEL);
  const before = (await web()).value;
  await click(SEL);
  const focused = await run((SEL) => document.activeElement === document.querySelector(SEL), SEL);
  check(focused, "clicking the dropdown focuses it");
  await press('ArrowDown');
  await press('Enter');
  await sleep(60);
  const after = await web();
  console.log('chosen', before, '->', after.value, after.label);
  check(before === 'always' && after.value === 'click' && after.label === 'Click to load', `the choice took: ${before} -> ${after.value} ("${after.label}")`);
  // Grove's own key: .grove/app.json, and .obsidian/app.json is left as it was.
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
  const grove = await until('app.json', (j) => j.webEmbeds === 'click');
  check(/"webEmbeds": "click"/.test(grove), `.grove/app.json holds "webEmbeds": "click" (${grove.replace(/\s+/g, ' ')})`);
  const untouched = await config('obsidian/app.json');
  check(!/webEmbeds/.test(untouched) && JSON.parse(untouched).alwaysUpdateLinks === true, `.obsidian/app.json is untouched by Grove's key (${untouched.replace(/\s+/g, ' ')})`);
  const still = await web();
  check(still.sel.right <= still.card.right + 0.5, `after choosing "${still.label}" the dropdown is still inside its card`);

  // One of Obsidian's keys, chosen the same way in a narrow window: .obsidian/app.json, Obsidian's spelling.
  await size(600);
  await click('.vertical-tab-nav-item[data-setting-id="files"]');
  await sleep(60);
  const LINK = 'select[aria-label="New link format"]';
  await run((LINK) => document.querySelector(LINK).scrollIntoView({ block: 'center' }), LINK);
  const linkBox = await run((LINK) => {
    const s = document.querySelector(LINK).getBoundingClientRect(), c = document.querySelector(LINK).closest('.setting-items').getBoundingClientRect();
    return { inside: s.right <= c.right + 0.5 && s.left >= c.left - 0.5, s: Math.round(s.right), c: Math.round(c.right) };
  }, LINK);
  check(linkBox.inside, `width 600: New link format is inside its card (${linkBox.s} <= ${linkBox.c})`);
  await click(LINK);
  await press('ArrowDown');
  await press('Enter');
  await sleep(60);
  check(await run((LINK) => document.querySelector(LINK).value, LINK) === 'relative', 'New link format took "Path from current file"');
  const obsidian = await until('obsidian/app.json', (j) => j.newLinkFormat === 'relative');
  check(/"newLinkFormat": "relative"/.test(obsidian) && JSON.parse(obsidian).alwaysUpdateLinks === true && !/webEmbeds/.test(obsidian),
    `.obsidian/app.json holds "newLinkFormat": "relative" and keeps its other keys (${obsidian.replace(/\s+/g, ' ')})`);
  await press('Escape');
}, { screenshots: shots });
