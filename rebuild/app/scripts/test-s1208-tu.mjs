#!/usr/bin/env node
// S1208 TU: the side panels on a hub note, one that hundreds of others link to. A real-app day in a
// 4,600-note vault found that the Backlinks pane rebuilt its whole list on every save and every switch
// (150 to 190 ms each), that Unlinked mentions said none for a note with 600 of them (the notes' links
// used up the search's 500 lines), that Ctrl+click on a backlink took the open note's place, with no
// middle click, menu or preview on these rows, and that the graph opened on the hole in its middle.
// Real pointer and keys in headless Chromium. Work is counted (groups drawn), not timed.
import { sleep, withBrowser } from './browser.mjs';

const N = 700;

await withBrowser(async ({ run, send, click, move, point, press, key, check }) => {
  const until = async (fn, ms = 6000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) if (await fn()) return true;
    return !!await fn();
  };
  await run(async (n) => {
    const { api } = await import('/src/api.ts');
    await api.createNote('TU Hub.md', '# Hub\n\nStarts with [[TU Note 0001]].\n');
    await api.createNote('TU Alone.md', 'Nothing links here.\n');
    for (let i = 1; i <= n; i++) {
      const name = String(i).padStart(4, '0');
      await api.createNote(`TU/TU Note ${name}.md`, `Work on [[TU Hub]], item ${i}.\n\nThe TU Hub came up again.\n`);
    }
    await ws.vault.refreshFiles();
    await ws.vault.refreshLinks();
    await ws.open('TU Hub.md');
    // Every group drawn or taken away in the linked list, by turn of the page.
    window.__tu = { added: 0, removed: 0, most: 0 };
    new MutationObserver((records) => {
      let added = 0;
      for (const r of records) {
        if (!r.target.matches?.('.mod-right-split .backlink-view .backlink-section:first-child .search-result-container')) continue;
        added += [...r.addedNodes].filter((e) => e.matches?.('.search-result')).length;
        window.__tu.removed += [...r.removedNodes].filter((e) => e.matches?.('.search-result')).length;
      }
      window.__tu.added += added;
      window.__tu.most = Math.max(window.__tu.most, added);
    }).observe(document.body, { childList: true, subtree: true });
  }, N);

  const section = (n) => `.mod-right-split .backlink-view .backlink-section:nth-child(${n})`;
  const list = (n = 1) => run((sel) => ({
    count: document.querySelector(`${sel} .tree-item-flair`)?.textContent ?? null,
    groups: document.querySelectorAll(`${sel} .search-result`).length,
    empty: document.querySelector(`${sel} .search-empty-state`)?.textContent ?? null,
  }), section(n));
  const drawn = (reset = false) => run((reset) => {
    const was = window.__tu;
    if (reset) window.__tu = { added: 0, removed: 0, most: 0 };
    return was;
  }, reset);
  const whole = () => until(async () => { const l = await list(); return l.count === String(N) && l.groups === N; });
  const tabs = () => run(() => ({ n: ws.activeGroup.tabs.length, paths: ws.activeGroup.tabs.map((t) => t.path), active: ws.active.path }));

  // ----- opening: a screenful at once, the rest a frame's worth at a time -----
  await click('.status-bar-item[aria-label="Show backlinks"]');
  check(await whole(), `the pane lists all ${N} linking notes (${JSON.stringify(await list())})`);
  let work = await drawn(true);
  check(work.most <= 100, `opening it draws no more than 100 groups in one go (${work.most})`);

  // ----- typing: the saved note's links are the same, so its list is left as it is -----
  await run(() => { document.querySelector('.mod-right-split .backlink-view .backlink-pane').scrollTop = 3000; });
  await click('.mod-root .cm-content .cm-line:nth-child(3)');
  await press('End');
  await send('Input.insertText', { text: ' More words.' });
  check(await until(() => run(async () => (await (await import('/src/api.ts')).api.readNote('TU Hub.md')).includes('More words.'))), 'the typed words are saved');
  // The app's file watcher reports each save; the mock vault has none.
  await run(async () => { await ws.vault.refreshFiles(); ws.vault.links = { ...ws.vault.links }; ws.vault.changed('links'); });
  await sleep(900); // past the wait for the index and the pane's own
  work = await drawn(true);
  check(work.added === 0 && work.removed === 0, `typing in the hub redraws none of its backlinks (${JSON.stringify(work)})`);
  check(await run(() => document.querySelector('.mod-right-split .backlink-view .backlink-pane').scrollTop) === 3000, 'and the list stays where it was scrolled to');

  // ----- one linking note changes: its group alone is drawn again, in its place -----
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.writeNote('TU/TU Note 0002.md', 'Work on [[TU Hub]], now finished.\n\nThe TU Hub came up again.\n');
    await ws.vault.refreshFiles();
    await ws.vault.refreshLinks();
  });
  const second = () => run((sel) => document.querySelectorAll(`${sel} .search-result`)[1]?.textContent ?? '', section(1));
  check(await until(async () => (await second()).includes('now finished')), `a changed note shows its new line in the same place (${await second()})`);
  await sleep(600);
  work = await drawn(true);
  check(work.added === 1 && work.removed === 1, `and only its group was drawn again (${JSON.stringify(work)})`);

  // ----- thirty notes change between two refreshes, as in a sync: one redraw, not one a frame -----
  await run(async () => {
    const { api } = await import('/src/api.ts');
    for (let i = 101; i <= 130; i++) await api.writeNote(`TU/TU Note 0${i}.md`, `Work on [[TU Hub]], item ${i}.\n\nThe TU Hub came up again, see [[TU Hub]].\n`);
    await ws.vault.refreshFiles();
    await ws.vault.refreshLinks();
  });
  await until(async () => (await list()).count === String(N + 30));
  await sleep(600);
  work = await drawn(true);
  check(work.added === 30 && work.most === 30, `thirty changed notes are drawn again together (${JSON.stringify(work)})`);
  await run(async () => {
    const { api } = await import('/src/api.ts');
    for (let i = 101; i <= 130; i++) await api.writeNote(`TU/TU Note 0${i}.md`, `Work on [[TU Hub]], item ${i}.\n\nThe TU Hub came up again.\n`);
    await ws.vault.refreshFiles();
    await ws.vault.refreshLinks();
  });
  await whole();

  // ----- unlinked mentions -----
  await run(() => { document.querySelector('.mod-right-split .backlink-view .backlink-pane').scrollTop = 0; });
  await click(`${section(1)} .backlink-header`); // fold the linked ones, to reach the other header
  await click(`${section(2)} .backlink-header`);
  await until(async () => { const l = await list(2); return l.groups > 0 || l.empty; });
  await until(async () => (await list(2)).groups === 500, 3000);
  const unlinked = await list(2);
  check(unlinked.groups === 500 && unlinked.count === '500+', `Unlinked mentions finds the plain-text mentions behind ${N} links, and says there are more than it lists (${JSON.stringify(unlinked)})`);
  // The filter looks at every mention, not at the 500 that were listed.
  const filter = '.mod-right-split .backlink-view [aria-label="Show search filter"]';
  await click(filter);
  await send('Input.insertText', { text: 'Note 0690' });
  await until(async () => { const l = await list(2); return l.groups === 1 || l.empty; });
  const one = await list(2);
  check(one.groups === 1 && one.count === '1', `the filter finds a mention past the first 500 (${JSON.stringify(one)})`);
  await press('Backspace'); await press('Backspace'); await press('Backspace'); await press('Backspace');
  await until(async () => (await list(2)).groups === 500);
  check((await list(2)).count === '500+', `and one that more than 500 pass still says there are more (${JSON.stringify(await list(2))})`);
  await click(filter); // off, and its text cleared
  await until(async () => (await list(2)).count === '500+');
  await click(`${section(2)} .backlink-header`);
  await click(`${section(1)} .backlink-header`);

  // ----- a row's clicks -----
  const row = `${section(1)} .search-result:nth-child(3) .search-result-file-match`, title = `${section(1)} .search-result:nth-child(4) .search-result-file-title`;
  const back = async () => {
    await run(async () => { while (ws.activeGroup.tabs.length > 1) await ws.closeTab(ws.activeGroup.tabs.at(-1)); await ws.open('TU Hub.md'); });
    await whole();
  };
  const start = await tabs();
  const keeps = async (what, file) => {
    const ok = await until(async () => { const t = await tabs(); return t.n === start.n + 1 && t.paths[0] === 'TU Hub.md' && t.paths.includes(file); }, 2000);
    check(ok, `${what} opens the note in a new tab and leaves the hub in its own (${JSON.stringify(await tabs())})`);
    await back();
  };
  const ctrlClick = async (selector) => {
    const p = await point(selector);
    await key('Control', 2);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...p, button: 'left', clickCount: 1, modifiers: 2 });
    await key('Control', 0, 'keyUp');
  };
  await ctrlClick(row);
  await keeps('Ctrl+click on a backlink', 'TU/TU Note 0003.md');
  await ctrlClick(title);
  await keeps("Ctrl+click on a note's name above its backlinks", 'TU/TU Note 0004.md');
  await click(row, 'middle');
  await keeps('a middle click on a backlink', 'TU/TU Note 0003.md');
  const menu = () => run(() => [...document.querySelectorAll('.menu .menu-item')].map((e) => e.textContent.trim()));
  await click(row, 'right');
  check((await menu()).includes('Open in new tab'), `a right-click on a backlink gives its note's menu (${(await menu()).slice(0, 4)})`);
  await press('Escape');
  await click(row);
  check(await until(async () => (await tabs()).active === 'TU/TU Note 0003.md'), 'a plain click still opens it here');
  check((await tabs()).n === start.n, 'in the same tab');
  await back();

  // ----- the toolbar, right after a switch, with only the first groups drawn -----
  const early = async (label) => {
    await run(() => ws.open('TU Alone.md'));
    check(await until(async () => (await list()).empty === 'No backlinks found.'), 'a note nothing links to says so');
    const did = await run(async (label) => {
      await ws.open('TU Hub.md');
      const count = () => document.querySelectorAll('.mod-right-split .backlink-view .backlink-section:first-child .search-result').length;
      for (const end = performance.now() + 5000; !count() && performance.now() < end;) await new Promise((r) => setTimeout(r, 1));
      const before = count();
      document.querySelector(`.mod-right-split .backlink-view [aria-label="${label}"]`).click();
      return { before, after: count(), menu: !!document.querySelector('.menu') };
    }, label);
    check(did.before > 0 && did.before < N, `${label} is pressed while the list is being drawn (${JSON.stringify(did)})`);
    return did;
  };
  await early('Collapse results');
  await whole();
  const open = await run((sel) => [...document.querySelectorAll(`${sel} .search-result-file-matches`)].filter((e) => !e.hidden && e.offsetHeight).length, section(1));
  check(open === 0, `Collapse results takes in the groups still to come (${open} left open)`);
  const sort = await early('Change sort order');
  check(sort.menu && sort.after === sort.before, `the sort menu opens before the rest of the list is drawn (${JSON.stringify(sort)})`);
  await press('Escape');
  check(await whole(), 'and the rest of it still comes');

  // ----- unlinked mentions behind hundreds that are only in code -----
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('TU Fenced.md', 'Named in many logs.\n');
    for (let i = 1; i <= 620; i++) await api.createNote(`TU Logs/Log ${String(i).padStart(4, '0')}.md`, `Log ${i}\n\n\`\`\`\nrun TU Fenced ${i}\n\`\`\`\n`);
    for (const i of [1, 2, 3]) await api.createNote(`TU Prose ${i}.md`, `A word on TU Fenced, part ${i}.\n`);
    await ws.vault.refreshFiles();
    await ws.vault.refreshLinks();
    await ws.open('TU Fenced.md');
  });
  await until(async () => (await list()).empty === 'No backlinks found.');
  await click(`${section(2)} .backlink-header`);
  await until(async () => { const l = await list(2); return l.groups === 3 || l.empty; });
  const prose = await list(2);
  check(prose.groups === 3 && prose.count === '3', `Unlinked mentions finds the three in text behind 620 in code (${JSON.stringify(prose)})`);
  await click(`${section(2)} .backlink-header`);
  await run(() => ws.open('TU Hub.md'));
  await whole();

  // ----- outgoing links and bookmarks: the same clicks, and a preview -----
  const preview = async (selector) => {
    await move({ x: 640, y: 500 });
    await key('Control', 2);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...await point(selector), modifiers: 2 });
    const shown = await until(() => run(() => !!document.querySelector('.hover-popover')), 2000);
    await key('Control', 0, 'keyUp');
    await move({ x: 640, y: 500 });
    await press('Escape');
    await until(() => run(() => !document.querySelector('.hover-popover')), 2000);
    return shown;
  };
  await run(() => grove.run('outgoing-links:open'));
  const out = '.outgoing-link-pane .outgoing-link-item';
  await until(() => run((s) => !!document.querySelector(s)?.offsetParent, out));
  await click(out, 'middle');
  await keeps('a middle click on an outgoing link', 'TU/TU Note 0001.md');
  await until(() => run((s) => !!document.querySelector(s)?.offsetParent, out));
  await click(out, 'right');
  check((await menu()).includes('Open in new tab'), `a right-click on an outgoing link gives its note's menu (${(await menu()).slice(0, 4)})`);
  await press('Escape');
  check(await preview(out), 'Ctrl and the pointer on an outgoing link show its page preview');
  await run(() => grove.run('bookmarks:open'));
  await click('.mod-left-split [aria-label="Bookmark the active tab"]');
  const mark = '.mod-left-split [data-kind="file"]';
  await until(() => run((s) => !!document.querySelector(s)?.offsetParent, mark));
  check(await preview(mark), 'and so they do on a bookmark');

  // ----- the graph -----
  await run(() => grove.run('graph:open'));
  const graph = () => run(() => window.__graphProbe?.() ?? null);
  await until(async () => (await graph())?.nodes > N, 8000);
  await sleep(500);
  const first = await graph();
  check(first?.scale < 0.9, `the graph of ${first?.nodes} notes opens zoomed out to show all of it (${first?.scale})`);
  await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 500, y: 400, deltaX: 0, deltaY: -240 });
  await sleep(500);
  const zoomed = (await graph()).scale;
  await sleep(500);
  check(zoomed > first.scale * 1.2 && (await graph()).scale === zoomed, `and a turn of the wheel is kept (${first.scale} to ${zoomed})`);
});
