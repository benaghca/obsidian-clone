// [[links]] in text and list properties show as links in a Base's cards, list and Kanban views,
// as they do in the table: a click on the link opens the linked note (resolved from the row's
// note), a click elsewhere on the row still opens the row's note, Ctrl+hover shows the page
// preview, Tab and Enter follow the link, and neither the .base file nor the notes change.
import assert from 'node:assert/strict';
import { withBrowser, sleep } from './browser.mjs';

const BASE = `filters:
  and:
    - file.inFolder("Jobs")
views:
  - type: cards
    name: Cards
    order:
      - file.name
      - owner
      - team
      - status
  - type: list
    name: List
    order:
      - file.name
      - owner
      - team
  - type: kanban
    name: Board
    order:
      - file.name
      - owner
      - team
    groupBy:
      property: status
      direction: ASC
`;
const files = {
  'Crew/Ivo Brandt.md': 'Ivo runs the field team.\n',
  'Crew/Ada Park.md': 'Ada keeps the books.\n',
  'Jobs/Alpha.md': '---\nowner: "[[Ivo Brandt]]"\nteam:\n  - "[[Ada Park]]"\n  - plain\nstatus: todo\n---\nAlpha\n',
  'Jobs/Beta.md': '---\nowner: "[[Nobody Yet]]"\nstatus: todo\n---\nBeta\n',
  'Jobs/Gamma.md': '---\nowner: plain words\nstatus: doing\n---\nGamma\n',
  'Jobs/Delta.md': '---\nowner: "Lead [[Ivo Brandt|Ivo]] with [[Ada Park]]"\nstatus: doing\n---\nDelta\n',
  'Jobs.base': BASE,
  // Links that read differently from the row's note than from the note the Base is embedded in.
  'Projects/Contact.md': 'Projects contact page.\n',
  'Ctx/A%20B.md': 'Literal percent file.\n',
  'Ctx/A B.md': 'Decoy with a space.\n',
  'Ctx/Vanish.md': 'A note that is found but can not be opened.\n',
  'Ctx/Epsilon.md': '---\nowner: "[[./Contact]] and [[Ctx/A%2520B]] and [[./Z%2520Q]] and [[./Y%2520W]]"\nsplit:\n  - "[[North"\n  - "South]]"\nfar: "[[Sub%2F..%2FQuux]]"\nout: "[[../../../Nope]]"\nhidden: "[[.obsidian/Nope]]"\ngone: "[[./Gone]]"\nvanish: "[[./Vanish]]"\nstatus: todo\n---\nEpsilon\n',
  // Two values that each display, whose joined text is over the 100,000-character display limit.
  'Ctx/Eta.md': `---\nbig:\n  - ${'x'.repeat(60000)}\n  - ${'y'.repeat(60000)}\nstatus: todo\n---\nEta\n`,
  'Projects/Dashboard.md': '# Dashboard\n\n' + [['cards', 'Cards'], ['list', 'List'], ['kanban', 'Board']].map(([type, name]) => `\`\`\`base\nfilters: 'file.name == "Epsilon"'\nformulas:\n  nest: 'list(list("[[North", "South]]"), "x")'\nviews:\n  - type: ${type}\n    name: ${name}\n    order:\n      - file.name\n      - owner\n      - split\n      - formula.nest\n      - far\n      - out\n      - hidden\n      - gone\n      - vanish\n${type === 'kanban' ? '    groupBy:\n      property: status\n' : ''}\`\`\`\n`).join('\n') + '\n```base\nfilters: \'file.name == "Eta"\'\nviews:\n  - type: list\n    name: Big\n    order:\n      - file.name\n      - big\n```\n\nEnd.\n',
};

// Where each view draws a property's value, and what stands for a row there.
const VIEWS = {
  Cards: { row: (n, d = 'Jobs') => `.bases-card[data-path="${d}/${n}.md"]`, value: (n, p, d = 'Jobs') => `.bases-card[data-path="${d}/${n}.md"] .bases-card-value[data-property="${p}"]` },
  List: { row: (n, d = 'Jobs') => `.bases-list-item[data-path="${d}/${n}.md"]`, value: (n, p, d = 'Jobs') => `.bases-list-item[data-path="${d}/${n}.md"] .bases-list-prop[data-property="${p}"]` },
  Board: { row: (n, d = 'Jobs') => `.bases-kanban-card[data-path="${d}/${n}.md"]`, value: (n, p, d = 'Jobs') => `.bases-kanban-card[data-path="${d}/${n}.md"] .bases-kanban-value[data-property="${p}"]` },
};

await withBrowser(async ({ send, run, press, click, move, point, check }) => {
  const wait = async (test, label, ms = 3000) => { for (let t = 0; t < ms; t += 20) { if (await test()) return; await sleep(20); } assert.fail(label); };
  const readFile = path => run(async p => { const { api } = await import('/src/api.ts'); return api.readNote(p); }, path);
  await run(async files => {
    const { api } = await import('/src/api.ts');
    for (const [p, s] of Object.entries(files)) await api.createNote(p, s);
    await ws.vault.refreshFiles(); await ws.vault.refreshLinks();
  }, files);
  const item = title => run(title => { const el = [...document.querySelectorAll('.menu-item')].find(e => e.querySelector('.menu-item-title')?.textContent === title); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; }, title);
  const show = async name => {
    await run(() => ws.open('Jobs.base'));
    await wait(() => run(() => document.querySelector('.bases-count')?.textContent === '4 results'), 'base rendered', 15000);
    await click('.bases-view-name');
    await wait(async () => !!await item(name), `menu item ${name}`);
    await click(await item(name));
    const kind = { Cards: '.bases-card', List: '.bases-list-item', Board: '.bases-kanban-card' }[name];
    await wait(() => run(kind => document.querySelector('.bases-view')?.getAttribute('aria-busy') !== 'true' && document.querySelectorAll(kind).length === 4, kind), `${name} drawn`, 15000);
    await sleep(400);
  };
  const shown = (view, name, prop = 'owner', dir = 'Jobs') => run(sel => { const el = document.querySelector(sel); return { text: el.textContent.trim(), links: [...el.querySelectorAll('a.internal-link')].map(a => [a.textContent, a.dataset.previewPath, a.classList.contains('is-unresolved')]) }; }, VIEWS[view].value(name, prop, dir));
  const active = () => run(() => ws.active.path ?? ws.active.viewFile);

  for (const view of Object.keys(VIEWS)) {
    const v = VIEWS[view];
    await show(view);
    const tag = s => `${view}: ${s}`;

    // ---- drawn as links, not raw text
    assert.deepEqual(await shown(view, 'Alpha'), { text: 'Ivo Brandt', links: [['Ivo Brandt', 'Crew/Ivo Brandt.md', false]] }, tag('Alpha owner'));
    check(true, tag('owner "[[Ivo Brandt]]" shows as the link "Ivo Brandt"'));
    assert.deepEqual(await shown(view, 'Beta'), { text: 'Nobody Yet', links: [['Nobody Yet', null, true]] }, tag('Beta owner'));
    check(true, tag('a link to a missing note shows faded (unresolved), with no preview path so nothing else is previewed for it'));
    assert.deepEqual(await shown(view, 'Gamma'), { text: 'plain words', links: [] }, tag('Gamma owner'));
    check(true, tag('plain text stays plain'));
    const delta = await shown(view, 'Delta');
    assert.deepEqual(delta, { text: 'Lead Ivo with Ada Park', links: [['Ivo', 'Crew/Ivo Brandt.md', false], ['Ada Park', 'Crew/Ada Park.md', false]] }, tag('Delta owner'));
    check(true, tag('text around links stays, an alias shows as the link text'));
    const team = await shown(view, 'Alpha', 'team');
    assert.ok(team.text.includes('Ada Park') && team.text.includes('plain') && !team.text.includes('[['), tag(`list property ${JSON.stringify(team)}`));
    assert.deepEqual(team.links, [['Ada Park', 'Crew/Ada Park.md', false]], tag('team links'));
    check(true, tag('a list property\'s [[link]] is a link next to its plain item'));
    const heights = await run(sels => sels.map(s => document.querySelector(s).getBoundingClientRect().height), ['Alpha', 'Beta', 'Gamma', 'Delta'].map(n => v.row(n)));
    assert.ok(heights.every(h => h === heights[0]), tag(`row heights ${heights}`));
    check(true, tag(`links change no row height (${heights[0]}px)`));

    // ---- real hover: the link pointer; Ctrl+hover: the page preview, as editor links do
    const link = `${v.value('Alpha', 'owner')} a.internal-link`;
    const at = await point(link);
    await move(at);
    check(await run(sel => { const el = document.querySelector(sel); return el.matches(':hover') && getComputedStyle(el).cursor === 'pointer'; }, link), tag('hovering the link shows the link pointer'));
    await sleep(450);
    check(await run(() => document.querySelectorAll('.hover-popover').length) === 0, tag('a plain hover opens no preview (as in the editor)'));
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + 1, y: at.y, modifiers: 2 });
    await wait(() => run(() => document.querySelector('.hover-popover')?.textContent.includes('Ivo runs the field team')), tag('Ctrl+hover previews the note'), 2000);
    check(true, tag('Ctrl+hover on the link shows the page preview of Ivo Brandt'));
    await move({ x: 5, y: 900 });
    await wait(() => run(() => !document.querySelector('.hover-popover')), tag('preview closes when the pointer leaves'));

    // ---- real click: the link opens its note; a click elsewhere on the row opens the row's note
    await click(link);
    await wait(async () => await active() === 'Crew/Ivo Brandt.md', tag('click opens the linked note'));
    check(true, tag('clicking the link opens Crew/Ivo Brandt.md, not the row\'s note'));
    await show(view);
    await click(`${v.value('Beta', 'owner')} a.internal-link`);
    await wait(async () => await active() === 'Nobody Yet.md', tag('click on a missing link creates the note'));
    check(true, tag('clicking a link to a missing note creates and opens it, as wikilinks do'));
    await show(view);
    check(await run(() => !document.querySelector('a.internal-link.is-unresolved')), tag('the created note resolves the link'));
    await run(async () => { const { api } = await import('/src/api.ts'); await api.deletePath('Nobody Yet.md', true); await ws.vault.refreshFiles(); await ws.vault.refreshLinks(); });
    const rowBox = await run(sel => { const r = document.querySelector(sel).getBoundingClientRect(); return { x: r.right - 8, y: r.y + r.height / 2 }; }, v.row('Gamma'));
    await click(rowBox);
    await wait(async () => await active() === 'Jobs/Gamma.md', tag('a click elsewhere opens the row\'s note'));
    check(true, tag('a click elsewhere on the row still opens the row\'s own note'));

    // ---- Kanban keeps one tab stop: Tab enters the board on a card, only the focused card's links follow
    if (view === 'Board') {
      await show(view);
      const stops = () => run(() => [...document.querySelectorAll('.bases-kanban a')].map(a => { const card = a.closest('.bases-kanban-card'); return [card.dataset.path, a.tabIndex, card.tabIndex]; }));
      const stopCards = () => run(() => [...document.querySelectorAll('.bases-kanban-card')].filter(c => c.tabIndex === 0).map(c => c.dataset.path));
      const before = await stops();
      assert.ok(before.length >= 5 && before.every(([, link, card]) => link === card), tag(`a link is a tab stop exactly when its card is ${JSON.stringify(before)}`));
      assert.ok((await stopCards()).length <= 1, tag('at most one card is a tab stop before the board has focus'));
      check(true, tag('before the board has focus, links are tab stops only on the one card that is (the board has a single tab stop)'));
      await run(() => document.querySelector('.bases-view-name').focus());
      const visited = [];
      let left = false;
      for (let i = 0; i < 40 && !left; i++) {
        await press('Tab');
        const at = await run(() => { const a = document.activeElement; return { inBoard: !!a.closest('.bases-kanban'), link: a.matches('a'), card: a.closest('.bases-kanban-card')?.dataset.path ?? null }; });
        if (at.inBoard) visited.push(at); else if (visited.length) left = true;
      }
      // The column headers' buttons are stops too; what matters is the cards and their links.
      const inCards = visited.filter(x => x.card);
      assert.ok(inCards.length > 0 && !inCards[0].link, tag(`Tab enters a card before any link ${JSON.stringify(visited)}`));
      check(true, tag('Tab from the toolbar reaches a card before any link'));
      assert.ok(left, tag(`Tab leaves the board ${JSON.stringify(visited)}`));
      assert.ok(inCards.every(x => x.card === inCards[0].card), tag(`only the focused card and its links were tab stops ${JSON.stringify(visited)}`));
      assert.ok(inCards.some(x => x.link), tag(`the focused card's links were reached ${JSON.stringify(visited)}`));
      check(true, tag(`Tab walks one card and its ${inCards.filter(x => x.link).length} link(s) and leaves the board, skipping the links on the other cards`));
      // Back into the board with Shift+Tab until a card has focus, then arrow keys move the tab stop with the focus.
      for (let i = 0; i < 40 && !(await run(() => document.activeElement.matches('.bases-kanban-card'))); i++) await press('Tab', 8);
      assert.ok(await run(() => document.activeElement.matches('.bases-kanban-card')), tag('Shift+Tab reaches a card'));
      for (const key of ['ArrowRight', 'ArrowDown', 'ArrowLeft']) {
        await press(key);
        const [focused, rows] = await Promise.all([run(() => document.activeElement.closest('.bases-kanban-card')?.dataset.path ?? null), stops()]);
        assert.ok(focused && rows.length, tag(`${key} keeps a card focused`));
        assert.ok(rows.every(([card, link]) => link === (card === focused ? 0 : -1)), tag(`after ${key} only ${focused}'s links are tab stops ${JSON.stringify(rows)}`));
        assert.deepEqual(await stopCards(), [focused], tag(`after ${key} the focused card is the only card tab stop`));
      }
      check(true, tag('after arrow moves only the focused card\'s links are tab stops'));
    }

    // ---- keyboard: Tab reaches the link, Enter follows it (and does not open the row's note)
    await show(view);
    const start = view === 'List' ? `${v.row('Alpha')} a.bases-list-name` : v.row('Alpha');
    await run(sel => document.querySelector(sel).focus(), start);
    await press('Tab');
    await wait(() => run(link => document.activeElement === document.querySelector(link), link), tag('Tab moves focus onto the link'));
    check(true, tag('Tab from the row reaches the owner link'));
    await press('Enter');
    await wait(async () => await active() === 'Crew/Ivo Brandt.md', tag('Enter on the link opens the linked note'));
    check(true, tag('Enter on the focused link opens Crew/Ivo Brandt.md, not Jobs/Alpha.md'));
  }

  // ---- a Base embedded in another note: links resolve from the row's note, not the note it sits in
  const dashboard = async () => {
    await run(() => ws.open('Projects/Dashboard.md'));
    await wait(() => run(() => ['.bases-card', '.bases-list-item', '.bases-kanban-card'].every(k => document.querySelector(`${k}[data-path="Ctx/Epsilon.md"]`))), 'the three embedded views drawn', 15000);
    await sleep(400);
  };
  const scrollTo = async sel => { await run(sel => document.querySelector(sel).scrollIntoView({ block: 'center' }), sel); await sleep(400); };
  const dropContact = () => run(async () => { const { api } = await import('/src/api.ts'); for (const p of ['Ctx/Quux.md', 'Ctx/Contact.md', 'Ctx/Z%20Q.md', 'Ctx/Y%20W.md', 'Ctx/Z%2520Q.md', 'Ctx/Y%2520W.md']) await api.deletePath(p, true).catch(() => {}); await ws.vault.refreshFiles(); await ws.vault.refreshLinks(); });
  for (const view of Object.keys(VIEWS)) {
    const v = VIEWS[view];
    const tag = s => `${view} embedded: ${s}`;
    await dropContact();
    await dashboard();
    assert.deepEqual(await shown(view, 'Epsilon', 'owner', 'Ctx'), { text: './Contact and Ctx/A%2520B and ./Z%2520Q and ./Y%2520W', links: [['./Contact', null, true], ['Ctx/A%2520B', 'Ctx/A%2520B.md', false], ['./Z%2520Q', null, true], ['./Y%2520W', null, true]] }, tag('owner'));
    check(true, tag('[[./Contact]] is unresolved from the row (Ctx/Contact.md is absent), the percent link resolves to the literal file'));
    const raw = await shown(view, 'Epsilon', 'split', 'Ctx');
    assert.deepEqual(raw.links, [], tag(`split ${JSON.stringify(raw)}`));
    assert.ok(raw.text.includes('[[North') && raw.text.includes('South]]'), tag(`split text ${raw.text}`));
    check(true, tag('two list items "[[North" and "South]]" do not make a link across the items'));
    const nested = await shown(view, 'Epsilon', 'formula.nest', 'Ctx');
    assert.deepEqual(nested.links, [], tag(`nested list ${JSON.stringify(nested)}`));
    assert.ok(nested.text.includes('[[North') && nested.text.includes('South]]') && nested.text.includes('x'), tag(`nested list text ${nested.text}`));
    check(true, tag('items inside a nested list ("[[North", "South]]") do not make a link across the items either'));

    // Ctrl+hover on the percent link previews the literal file, not the decoy
    const percent = `${v.value('Epsilon', 'owner', 'Ctx')} a[data-preview-path="Ctx/A%2520B.md"]`;
    await scrollTo(percent);
    const at = await point(percent);
    await move(at);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + 1, y: at.y, modifiers: 2 });
    await wait(() => run(() => document.querySelector('.hover-popover')?.textContent.includes('Literal percent file')), tag('Ctrl+hover previews the literal A%20B file'), 2000);
    check(true, tag('Ctrl+hover on the percent link previews Ctx/A%20B.md, not the "A B" decoy'));
    await move({ x: 5, y: 900 });

    // Enter on the relative link creates the note beside the row, and does not open Projects/Contact.md
    const contact = `${v.value('Epsilon', 'owner', 'Ctx')} a.internal-link.is-unresolved`;
    await run(sel => document.querySelector(sel).focus(), contact);
    await press('Enter');
    await wait(async () => await active() === 'Ctx/Contact.md', tag(`Enter opens Ctx/Contact.md (got ${await active()})`));
    check(await readFile('Projects/Contact.md') === files['Projects/Contact.md'], tag('Projects/Contact.md is untouched'));
    check(true, tag('Enter on [[./Contact]] creates and opens Ctx/Contact.md (beside the row), not Projects/Contact.md'));
    await dropContact();

    // A click on the percent link opens the literal file Ctx/A%20B.md, not Ctx/A B.md
    await dashboard();
    await scrollTo(percent);
    await click(percent);
    await wait(async () => await active() === 'Ctx/A%20B.md', tag(`click opens the literal file (got ${await active()})`));
    check(true, tag('a click on [[Ctx/A%2520B]] opens Ctx/A%20B.md, not Ctx/A B.md'));

    // A missing percent-encoded relative target is created under the name the resolver looks for later
    const nth = n => `${v.value('Epsilon', 'owner', 'Ctx')} a.internal-link:nth-of-type(${n})`;
    const hasFile = path => run(path => ws.vault.files.some(f => f.path === path), path);
    await dropContact();
    await dashboard();
    await scrollTo(nth(3));
    await run(sel => document.querySelector(sel).focus(), nth(3));
    await press('Enter');
    await wait(async () => await active() === 'Ctx/Z%20Q.md', tag(`Enter on [[./Z%2520Q]] creates Ctx/Z%20Q.md (got ${await active()})`));
    check(await hasFile('Ctx/Z%20Q.md') && !await hasFile('Ctx/Z%2520Q.md'), tag('the note is named from the decoded target (Ctx/Z%20Q.md), not Ctx/Z%2520Q.md'));
    await dashboard();
    assert.deepEqual((await shown(view, 'Epsilon', 'owner', 'Ctx')).links[2], ['./Z%2520Q', 'Ctx/Z%2520Q.md', false], tag('the created note resolves'));
    check(true, tag('afterwards [[./Z%2520Q]] resolves to the note that was created'));
    await scrollTo(nth(3));
    await click(nth(3));
    await wait(async () => await active() === 'Ctx/Z%20Q.md', tag(`click opens the created note again (got ${await active()})`));
    check(true, tag('a click on the resolved link opens it, with no second create'));
    await dashboard();
    await scrollTo(nth(4));
    await click(nth(4));
    await wait(async () => await active() === 'Ctx/Y%20W.md', tag(`click on [[./Y%2520W]] creates Ctx/Y%20W.md (got ${await active()})`));
    check(await hasFile('Ctx/Y%20W.md') && !await hasFile('Ctx/Y%2520W.md'), tag('a click creates the decoded name too'));
    await dashboard();
    assert.deepEqual((await shown(view, 'Epsilon', 'owner', 'Ctx')).links[3], ['./Y%2520W', 'Ctx/Y%2520W.md', false], tag('the clicked note resolves'));
    check(true, tag('afterwards [[./Y%2520W]] resolves too'));

    // Row-relative targets with dot segments: the note is made where the resolver looks for it, a path
    // that can't be made (out of the vault, a hidden folder, a refused create) says so
    const only = prop => `${v.value('Epsilon', prop, 'Ctx')} a.internal-link`;
    const notice = () => run(() => document.querySelector('.bases-notices')?.textContent ?? '');
    const noticeGone = () => wait(async () => !await notice(), 'notices fade', 4000);
    await dropContact();
    await dashboard();
    await scrollTo(only('far'));
    await run(sel => document.querySelector(sel).focus(), only('far'));
    await press('Enter');
    await wait(async () => await active() === 'Ctx/Quux.md', tag(`Enter on [[Sub%2F..%2FQuux]] creates Ctx/Quux.md (got ${await active()})`));
    check(await hasFile('Ctx/Quux.md') && !await run(() => ws.vault.files.some(f => f.path.includes('..'))), tag('a path with dot segments is made under the row\'s folder, with no ".." in any path'));
    await dashboard();
    assert.deepEqual((await shown(view, 'Epsilon', 'far', 'Ctx')).links, [['Sub%2F..%2FQuux', 'Ctx/Quux.md', false]], tag('far link resolves'));
    check(true, tag('afterwards [[Sub%2F..%2FQuux]] resolves to the note that was made'));
    for (const [prop, said] of [['out', 'out of the vault'], ['hidden', 'a hidden folder']]) {
      await scrollTo(only(prop));
      await click(only(prop));
      await wait(async () => (await notice()).includes("Can't make a note"), tag(`a notice for a link ${said}`), 3000);
      check(await active() === 'Projects/Dashboard.md' && !await hasFile('Nope.md') && !await hasFile('.obsidian/Nope.md'), tag(`a link ${said} makes no note and opens none`));
      await noticeGone();
    }
    await run(async () => { const { api } = await import('/src/api.ts'); window.createNote = api.createNote; api.createNote = () => Promise.reject(new Error('refused')); });
    await scrollTo(only('gone'));
    await click(only('gone'));
    await wait(async () => (await notice()).includes("Couldn't create"), tag('a notice when the vault refuses the new note'), 3000);
    check(await active() === 'Projects/Dashboard.md', tag('a refused create is reported and opens nothing'));
    await run(async () => { const { api } = await import('/src/api.ts'); api.createNote = window.createNote; });
    await noticeGone();
    // The note is found, then can't be opened (removed after the lookup; or the open throws): a notice, no silent click
    // ... also when the same note is already open in a background tab (which must not hide the failure)
    await run(async () => { window.hostTab = ws.active; await ws.open('Ctx/Vanish.md', { where: 'tab' }); ws.activate(window.hostTab); });
    check(await run(() => ws.active === window.hostTab && ws.tabs.some(t => t.path === 'Ctx/Vanish.md')), tag('Ctx/Vanish.md is open in a background tab and the host tab is active'));
    await run(() => { window.loadNote = ws.editors.load; ws.editors.load = async (path, ...rest) => path === 'Ctx/Vanish.md' ? null : window.loadNote.call(ws.editors, path, ...rest); });
    await scrollTo(only('vanish'));
    await click(only('vanish'));
    await wait(async () => (await notice()).includes("Couldn't open"), tag('a notice when the found note cannot be loaded'), 3000);
    check(await active() === 'Projects/Dashboard.md', tag('a note that will not load is reported and the pane stays'));
    await run(() => { ws.editors.load = window.loadNote; });
    await noticeGone();
    await run(() => { window.openNote = ws.open; ws.open = async () => { throw new Error('refused'); }; });
    await click(only('vanish'));
    await wait(async () => (await notice()).includes("Couldn't open"), tag('a notice when opening throws'), 3000);
    await run(() => { ws.open = window.openNote; });
    check(true, tag('an open that throws is reported too'));
    await run(() => { const bg = ws.tabs.find(t => t.path === 'Ctx/Vanish.md'); if (bg) ws.closeTab(bg); });
    await noticeGone();
  }

  // ---- a list over the display limit is an error in the List view, not two long strings
  await dashboard();
  await wait(() => run(() => !!document.querySelector('.bases-list-item[data-path="Ctx/Eta.md"]')), 'the Eta row drawn', 15000);
  const big = await run(() => { const el = document.querySelector('.bases-list-item[data-path="Ctx/Eta.md"] .bases-list-prop[data-property="big"]'); return el && { text: el.textContent, value: el.dataset.value }; });
  assert.deepEqual(big, { text: '#ERROR!', value: '#ERROR!' }, `big ${JSON.stringify(big)?.slice(0, 120)}`);
  check(true, 'two 60,000-character list items (over the combined display limit) show #ERROR! in the List view, as data-value says');

  // ---- the files keep Obsidian's formats
  assert.equal(await readFile('Jobs.base'), BASE);
  check(true, 'the .base file is untouched');
  assert.equal(await readFile('Jobs/Alpha.md'), files['Jobs/Alpha.md']);
  assert.equal(await readFile('Jobs/Delta.md'), files['Jobs/Delta.md']);
  check(true, 'the notes\' front matter is untouched');
});
console.log('test-bases-card-links: all passed');
