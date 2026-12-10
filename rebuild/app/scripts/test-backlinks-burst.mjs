#!/usr/bin/env node
// S1208 RD: the backlinks pane during a burst of link-index refreshes, as a rename's
// link update or a sync of many notes brings. In the real app each written note
// refreshes the link index, and the pane rebuilt its whole list twice for every one:
// renaming a note with 1,045 backlinks took 53 s with the pane open (847 rebuilds,
// about 20 s of main-thread work) and 1.2 s with it closed. Here headless Chromium
// opens a note with 300 linking notes, shows the pane from the command palette with
// a real click on its status-bar count, then fires 120 link-index refreshes 15 ms apart, changing one backlink
// in each. The pane must keep up without rebuilding per refresh, end on the final
// state, still follow a note switch at once, and still show a single later change.
import { sleep, withBrowser } from './browser.mjs';

const N = 300, BURST = 120;

await withBrowser(async ({ run, click, check }) => {
  // The vault: a target, N notes that link it, and one plain note to switch to.
  await run(async (n) => {
    const { api } = await import('/src/api.ts');
    await api.createNote('Burst target.md', '# Burst target\n');
    await api.createNote('Burst other.md', 'Links [[Burst target]] once.\n');
    for (let i = 0; i < n; i++) await api.createNote(`Burst/Mention ${i}.md`, `Called [[Burst target]] about item ${i}.\n`);
    await ws.vault.refreshFiles();
    await ws.vault.refreshLinks();
    await ws.open('Burst target.md');
  }, N);
  await sleep(300);

  // Open the pane the way a reader does: a real click on the status bar's backlink count.
  await click('.status-bar-item[aria-label="Show backlinks"]');
  const linkedCount = () => run(() => {
    const pane = [...document.querySelectorAll('.backlink-pane')].find((p) => p.offsetParent && !p.classList.contains('outgoing-link-pane') && !p.classList.contains('tag-pane'));
    return pane?.querySelector('.backlink-section .tree-item-flair')?.textContent ?? null;
  });
  let shown = null;
  for (let i = 0; i < 60 && shown !== String(N + 1); i++) { await sleep(50); shown = await linkedCount(); }
  check(shown === String(N + 1), `the pane lists all ${N + 1} backlinks (${shown})`);

  // Count every rebuild of the linked list: each one replaces the section's children.
  await run(() => {
    const pane = [...document.querySelectorAll('.backlink-pane')].find((p) => p.offsetParent && !p.classList.contains('outgoing-link-pane') && !p.classList.contains('tag-pane'));
    const body = pane.querySelector('.backlink-section .search-result-container');
    window.__burst = { rebuilds: 0, longest: 0 };
    new MutationObserver((records) => {
      if (records.some((r) => r.removedNodes.length && r.addedNodes.length)) window.__burst.rebuilds++;
    }).observe(body, { childList: true });
    // The longest stretch the main thread was busy, from frame gaps while the burst runs.
    let last = performance.now();
    const tick = (now) => { window.__burst.longest = Math.max(window.__burst.longest, now - last); last = now; if (!window.__burst.stop) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });

  // The burst: each refresh follows one more note gaining a second link to the target.
  const t0 = Date.now();
  await run(async (burst) => {
    const { api } = await import('/src/api.ts');
    for (let i = 0; i < burst; i++) {
      await api.writeNote(`Burst/Mention ${i}.md`, `Called [[Burst target]] about item ${i}.\nAgain [[Burst target]].\n`);
      void ws.vault.refreshLinks();
      await new Promise((r) => setTimeout(r, 15));
    }
  }, BURST);
  const burstMs = Date.now() - t0;
  // The final state shows within a second of the last refresh.
  const want = String(N + 1 + BURST);
  for (let i = 0; i < 40 && shown !== want; i++) { await sleep(50); shown = await linkedCount(); }
  check(shown === want, `after the burst the pane shows the final ${want} backlinks (${shown})`);
  const burst = await run(() => { window.__burst.stop = true; return window.__burst; });
  console.log(`burst of ${BURST} refreshes over ${burstMs} ms: ${burst.rebuilds} rebuilds, longest frame gap ${Math.round(burst.longest)} ms`);
  check(burst.rebuilds <= Math.ceil(burstMs / 400) + 3, `the pane rebuilds a few times a second during the burst, not per refresh (${burst.rebuilds} rebuilds for ${BURST} refreshes in ${burstMs} ms)`);

  // A note switch is followed at once, even with an index refresh waiting out its
  // gap: it must not wait for the throttle. Timed in the page, from the switch to the list.
  const linkedIn = `() => {
    const pane = [...document.querySelectorAll('.backlink-pane')].find((p) => p.offsetParent && !p.classList.contains('outgoing-link-pane') && !p.classList.contains('tag-pane'));
    return pane?.querySelector('.backlink-section .tree-item-flair')?.textContent ?? null;
  }`;
  const switchWithRefreshPending = (to, expect) => run(async (to, expect, linkedIn) => {
    const linked = eval(linkedIn);
    // Two index refreshes in a row: the second waits for the gap (or for the first read).
    await ws.vault.refreshLinks();
    await new Promise((r) => setTimeout(r, 30));
    await ws.vault.refreshLinks();
    const t0 = performance.now();
    void ws.open(to);
    let ms = null;
    while (performance.now() - t0 < 1500) {
      await new Promise((r) => requestAnimationFrame(r));
      if (linked() === expect) { ms = performance.now() - t0; break; }
    }
    // The waiting refresh fires later; the list must stay on the new note.
    await new Promise((r) => setTimeout(r, 600));
    return { ms, settled: linked() };
  }, to, expect, linkedIn);
  const away = await switchWithRefreshPending('Burst other.md', '');
  check(away.ms !== null && away.ms < 250 && away.settled === '', `switching away with a refresh waiting clears the list in ${Math.round(away.ms)} ms, under the 400 ms gap, and it stays clear (${JSON.stringify(away.settled)})`);
  const back = await switchWithRefreshPending('Burst target.md', want);
  check(back.ms !== null && back.ms < 250 && back.settled === want, `switching back with a refresh waiting lists the ${want} backlinks in ${Math.round(back.ms)} ms (${back.settled})`);
  shown = await linkedCount();

  // A single later change, after the burst, still shows.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.writeNote('Burst other.md', 'Links [[Burst target]] twice: [[Burst target]].\n');
    await ws.vault.refreshLinks();
  });
  const after = String(N + 2 + BURST);
  for (let i = 0; i < 40 && shown !== after; i++) { await sleep(50); shown = await linkedCount(); }
  check(shown === after, `one more link after the burst shows within two seconds (${shown})`);

  // A vault switch: the backend moves to the destination before this page reloads.
  // Two windows. (a) A read in flight when the backend moves must not be shown.
  // (b) A refresh waiting out its gap must not read the destination vault (the
  // backend answers for whatever root it has). Either way the pane keeps this
  // vault's list, and catches up if the switch rolls back. Index changes are
  // emitted directly (a fresh links object, so no cached read answers), which
  // keeps the timing in the test's hands.
  const vaultSwitch = await run(async (linkedIn) => {
    const linked = eval(linkedIn);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const { api } = await import('/src/api.ts');
    const roots = await import('/src/vaultRoot.ts');
    // Home is the page's own (mock) vault, so reads bound to it are served.
    const home = roots.pageVault() || roots.backendRoot(), away = '/tmp/grove-s1208-rd-destination-vault';
    roots.setBackendRoot(home); roots.setPageVault(home);
    const indexChanged = () => { ws.vault.links = { ...ws.vault.links }; ws.vault.changed('links'); };
    const settle = async (want) => { const t0 = performance.now(); while (performance.now() - t0 < 2000 && linked() !== want) await wait(25); return linked(); };
    const reads = [];
    let hold = null;
    const original = api.backlinks;
    api.backlinks = (...args) => {
      reads.push(roots.backendRoot());
      const reply = original(...args);
      if (!hold) return reply;
      return new Promise((resolve, reject) => hold.push(() => reply.then(resolve, reject)));
    };
    const out = {};
    try {
      await wait(500);
      // (a) The read leaves while this vault is the backend; its reply lands after the move.
      await api.writeNote('Burst/Mention 299.md', 'Called [[Burst target]] about item 299.\nAgain [[Burst target]].\n');
      hold = [];
      indexChanged();
      const t0 = performance.now();
      while (performance.now() - t0 < 1000 && !hold.length) await wait(10);
      const before = linked();
      roots.setBackendRoot(away);
      const pending = hold; hold = null;
      for (const release of pending) release();
      await wait(300);
      out.inFlight = { sent: pending.length, before, during: linked() };
      roots.setBackendRoot(home);
      out.inFlight.after = await settle(out.inFlight.before === '422' ? '423' : 'never');
      // (b) One refresh runs; the next change waits out the gap; then the backend moves.
      await wait(500);
      await api.writeNote('Burst/Mention 298.md', 'Called [[Burst target]] about item 298.\nAgain [[Burst target]].\n');
      indexChanged();
      await wait(60);
      const shownBefore = linked();
      await api.writeNote('Burst/Mention 297.md', 'Called [[Burst target]] about item 297.\nAgain [[Burst target]].\n');
      indexChanged();
      const readsBefore = reads.length;
      roots.setBackendRoot(away);
      // The status bar read this note on the same change, before the move, and the
      // waiting refresh would share that answer. Take the case where no read for the
      // path is cached (another note's pane, or a status bar read that failed).
      ws.vault.links = { ...ws.vault.links };
      await wait(1000);
      out.waiting = { before: shownBefore, reads: reads.slice(readsBefore), during: linked() };
      roots.setBackendRoot(home);
      out.waiting.after = await settle('425');
      return out;
    } finally {
      api.backlinks = original;
    }
  }, linkedIn);
  const { inFlight, waiting } = vaultSwitch;
  check(inFlight.sent === 1 && inFlight.before === '422' && inFlight.during === '422', `a reply that lands after the backend moved is not shown (sent ${inFlight.sent}, ${inFlight.before} before, ${inFlight.during} during)`);
  check(inFlight.after === '423', `after the switch rolls back the pane shows the change it missed (${inFlight.after})`);
  check(waiting.before === '424' && waiting.reads.length === 0, `a refresh waiting when the backend moves reads nothing from the destination vault (shown ${waiting.before}; reads ${JSON.stringify(waiting.reads)})`);
  check(waiting.during === '424', `the pane keeps this vault's list while the switch holds the page (${waiting.during})`);
  check(waiting.after === '425', `after a rolled-back switch the pane catches up with the change it was owed (${waiting.after})`);

  // (c) The native command runs against whatever vault the backend has open, so a
  // read sent before a switch can answer with the destination's data at the same
  // paths, and land after the switch rolled back and the page owns its vault
  // again. Every consumer must drop it: the pane and the status bar (which share
  // one read), the unlinked search, and the context lines. Then each catches up.
  const roll = await run(async (linkedIn) => {
    const linked = eval(linkedIn);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const { api } = await import('/src/api.ts');
    const roots = await import('/src/vaultRoot.ts');
    const seal = await import('/src/saveSeal.ts');
    const home = roots.pageVault() || roots.backendRoot();
    const pane = [...document.querySelectorAll('.backlink-pane')].find((p) => p.offsetParent && !p.classList.contains('outgoing-link-pane') && !p.classList.contains('tag-pane'));
    const status = () => document.querySelector('.status-bar-item[aria-label="Show backlinks"]')?.textContent ?? '';
    const contextButton = pane.parentElement.querySelector('[aria-label="Show more context"]') ?? document.querySelector('.mod-right-split [aria-label="Show more context"]');
    // A distinctive unlinked mention in this vault, then Unlinked mentions open and more context on.
    await api.createNote('Burst plain.md', 'Plain HOMEVAULT words about Burst target.\n');
    await ws.vault.refreshFiles();
    await wait(500);
    pane.querySelectorAll('.backlink-section .backlink-header')[1].click();
    contextButton.click();
    await wait(1200);
    const destination = {
      backlinks: ([path]) => ({ [path]: Array.from({ length: 7 }, (_, i) => ({ from: `Burst/Mention ${i}.md`, line: 1, text: 'DESTINATION [[Burst target]]' })) }),
      search: () => [{ path: 'Burst/Mention 1.md', line: 1, text: 'DESTINATION Burst target, unlinked' }],
      // The same lines as this vault's notes, with destination text around them.
      readNote: () => 'Called [[Burst target]] here.\nDESTINATION AFTER 2\nDESTINATION AFTER 3\nDESTINATION AFTER 4\n',
    };
    const held = [];
    let holding = true;
    const originals = { backlinks: api.backlinks, search: api.search, readNote: api.readNote };
    for (const name of Object.keys(originals)) {
      api[name] = (...args) => {
        if (!holding || (name === 'readNote' && !String(args[0]).startsWith('Burst/'))) return originals[name](...args);
        return new Promise((resolve) => held.push({ name, release: () => resolve(destination[name](...args)) }));
      };
    }
    const out = {};
    try {
      // A change whose reads go out before the switch: status bar and pane share one,
      // the unlinked search follows the refresh, and context reads follow a redraw.
      await api.writeNote('Burst/Mention 296.md', 'Called [[Burst target]] about item 296.\nAgain [[Burst target]].\n');
      ws.vault.links = { ...ws.vault.links };
      ws.vault.changed('links');
      await wait(900);
      contextButton.click();
      contextButton.click();
      await wait(100);
      out.held = held.map((h) => h.name).sort().filter((n, i, all) => all.indexOf(n) === i);
      // The switch: seal, the backend opens the destination, it fails and rolls back, unseal.
      seal.sealWrites();
      roots.setBackendRoot('/tmp/grove-s1208-rd-destination-vault');
      roots.setBackendRoot(home);
      holding = false;
      seal.unsealWrites();
      await wait(50);
      // The destination's answers land now, with this vault's root and no seal.
      for (const h of held.splice(0)) h.release();
      // Watch every frame for any destination answer, in each place it could show.
      const seen = new Set();
      const sections = pane.querySelectorAll('.backlink-section');
      const look = () => {
        if (linked() === '7' || sections[0].innerText.includes('DESTINATION [[')) seen.add('linked list');
        if (sections[0].innerText.includes('DESTINATION AFTER')) seen.add('context lines');
        if (sections[1].innerText.includes('DESTINATION')) seen.add('unlinked mentions');
        if (status().startsWith('7 ')) seen.add('status bar');
      };
      const t0 = performance.now();
      while (performance.now() - t0 < 2500) {
        await new Promise((r) => requestAnimationFrame(r));
        look();
      }
      out.shown = [...seen];
      out.linked = linked();
      out.status = status();
      out.context = [...sections[0].querySelectorAll('.search-result-context')].some((el) => el.textContent.includes('Again [[Burst target]]'));
      out.unlinked = [...sections[1].querySelectorAll('.search-result-file-match')].map((el) => el.innerText.replace(/\s+/g, ' ').trim());
    } finally {
      Object.assign(api, originals);
    }
    return out;
  }, linkedIn);
  console.log('rollback window', JSON.stringify(roll));
  check(['backlinks', 'readNote', 'search'].every((n) => roll.held.includes(n)), `the backlinks, unlinked search and context reads were all out when the switch began (${roll.held.join(', ')})`);
  check(roll.shown.length === 0, `no destination answer is shown after a rollback, at any frame: not in the linked list, the context lines, the unlinked list or the status bar (seen in: ${roll.shown.join(', ') || 'none'})`);
  check(roll.context, `this vault's context lines are shown after the rollback (${roll.context})`);
  check(roll.linked === '426', `the pane catches up with this vault after the rollback (${roll.linked})`);
  check(roll.status === '426 backlinks', `the status bar catches up too (${roll.status})`);
  check(roll.unlinked.length === 1 && roll.unlinked[0].includes('Plain HOMEVAULT words about Burst target'), `the unlinked mentions show this vault's row (${JSON.stringify(roll.unlinked)})`);

  // (d) A peer window. The native vault is shared by every window: another window
  // opens B, then rolls back. This window only seals (BARRIER) and unseals (THAW);
  // its own root marker never moves. Its reads sent before BARRIER run while the
  // shared backend serves B (the mock really is at B here, with B's text at the same
  // paths) and are answered after THAW. None may show; the context reads, bound to
  // this window's vault, are refused by the backend itself. Then all catch up.
  const peer = await run(async (linkedIn) => {
    const linked = eval(linkedIn);
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const { api } = await import('/src/api.ts');
    const roots = await import('/src/vaultRoot.ts');
    const seal = await import('/src/saveSeal.ts');
    const home = roots.pageVault() || roots.backendRoot();
    const destinationVault = '/tmp/grove-s1208-rd-destination-vault';
    const pane = [...document.querySelectorAll('.backlink-pane')].find((p) => p.offsetParent && !p.classList.contains('outgoing-link-pane') && !p.classList.contains('tag-pane'));
    const sections = pane.querySelectorAll('.backlink-section');
    const status = () => document.querySelector('.status-bar-item[aria-label="Show backlinks"]')?.textContent ?? '';
    const contextButton = pane.parentElement.querySelector('[aria-label="Show more context"]') ?? document.querySelector('.mod-right-split [aria-label="Show more context"]');
    const originals = { backlinks: api.backlinks, search: api.search, readNote: api.readNote };
    const held = [];
    let holding = true;
    for (const name of Object.keys(originals)) {
      api[name] = (...args) => {
        if (!holding || (name === 'readNote' && !String(args[0]).startsWith('Burst/'))) return originals[name](...args);
        return new Promise((resolve, reject) => held.push({ name, args, resolve, reject }));
      };
    }
    const out = {};
    try {
      await wait(800);
      // A change whose reads leave before BARRIER (context is still on from (c)).
      await api.writeNote('Burst/Mention 295.md', 'Called [[Burst target]] about item 295.\nAgain [[Burst target]].\n');
      ws.vault.links = { ...ws.vault.links };
      ws.vault.changed('links');
      await wait(900);
      contextButton.click();
      contextButton.click();
      await wait(100);
      out.held = held.map((h) => h.name).sort().filter((n, i, all) => all.indexOf(n) === i);
      // BARRIER: this window seals. Its root marker stays where it is.
      seal.sealWrites();
      out.rootKept = roots.backendRoot() === home;
      // The initiating window opens B in the shared backend; B has its own text at the same paths.
      const paths = ['Burst/Mention 1.md', 'Burst plain.md'];
      const homeText = {};
      for (const path of paths) homeText[path] = await originals.readNote(path);
      await api.openVault(destinationVault);
      // In B, Mention 1 links five times (A has two there): B's count is 427 - 2 + 5 = 430,
      // unlike both A's count before this change (426) and after it (427).
      await api.writeNote('Burst/Mention 1.md', [1, 2, 3, 4, 5].map((n) => `DESTINATION ${n} [[Burst target]] from B.`).join('\n') + '\n');
      await api.writeNote('Burst plain.md', 'DESTINATION plain words about Burst target.\n');
      // The held reads execute now, against B.
      const ran = held.splice(0);
      const outcomes = await Promise.all(ran.map((h) => originals[h.name](...h.args).then((value) => ({ value }), (error) => ({ error: String(error) }))));
      const answer = (name) => outcomes.filter((o, i) => ran[i].name === name).map((o) => o.value);
      out.backlinksFromB = answer('backlinks').some((v) => Object.values(v ?? {}).some((list) => list.length === 430 && JSON.stringify(list).includes('DESTINATION 5 [[Burst target]]')));
      out.searchFromB = answer('search').some((v) => JSON.stringify(v ?? []).includes('DESTINATION plain words about Burst target'));
      out.contextRefusedByB = ran.some((h) => h.name === 'readNote') && outcomes.every((o, i) => ran[i].name !== 'readNote' || /different vault/.test(o.error ?? ''));
      // The initiator restores A, then THAW reaches this window.
      for (const path of paths) await api.writeNote(path, homeText[path]);
      await api.openVault(home);
      holding = false;
      seal.unsealWrites();
      await wait(50);
      // B's answers are delivered now, after THAW.
      ran.forEach((h, i) => (outcomes[i].error !== undefined ? h.reject(new Error(outcomes[i].error)) : h.resolve(outcomes[i].value)));
      const seen = new Set();
      const t0 = performance.now();
      while (performance.now() - t0 < 2500) {
        await new Promise((r) => requestAnimationFrame(r));
        if (sections[0].innerText.includes('DESTINATION') || linked() === '430') seen.add('linked list or context');
        if (sections[1].innerText.includes('DESTINATION')) seen.add('unlinked mentions');
        if (status() === '430 backlinks') seen.add('status bar');
      }
      out.shown = [...seen];
      out.linked = linked();
      out.status = status();
      out.context = [...sections[0].querySelectorAll('.search-result-context')].some((el) => el.textContent.includes('Again [[Burst target]]'));
      out.unlinked = [...sections[1].querySelectorAll('.search-result-file-match')].map((el) => el.innerText.replace(/\s+/g, ' ').trim());
    } finally {
      Object.assign(api, originals);
    }
    return out;
  }, linkedIn);
  console.log('peer window', JSON.stringify(peer));
  check(['backlinks', 'readNote', 'search'].every((n) => peer.held.includes(n)) && peer.rootKept, `a peer's backlinks, unlinked search and context reads were out at BARRIER, and its root marker never moved (${peer.held.join(', ')})`);
  check(peer.backlinksFromB, "the shared backend answered the backlinks read from B: 430 entries with B's text at the same paths");
  check(peer.searchFromB, "the shared backend answered the unlinked search from B, with B's text at the same path");
  check(peer.contextRefusedByB, "the backend refused the peer's context reads, bound to its vault, while it served B");
  check(peer.shown.length === 0, `a peer shows none of B's answers delivered after THAW, at any frame: not in the linked list, context, unlinked list or status bar (seen in: ${peer.shown.join(', ') || 'none'})`);
  check(peer.linked === '427' && peer.status === '427 backlinks', `the peer's pane and status bar catch up with its own vault (${peer.linked}; ${peer.status})`);
  check(peer.context, `the peer's context lines are its own vault's again (${peer.context})`);
  check(peer.unlinked.length === 1 && peer.unlinked[0].includes('Plain HOMEVAULT words about Burst target'), `the peer's unlinked mentions show its own row (${JSON.stringify(peer.unlinked)})`);

  // (e) The initiator aborts before it sealed: a peer refused BARRIER, so the
  // initiator unseals without having sealed, and the backend never left this
  // vault. A count read in flight is valid and must show, with the Backlinks pane
  // hidden (only the status bar reads it).
  const abort = await run(async () => {
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const { api } = await import('/src/api.ts');
    const seal = await import('/src/saveSeal.ts');
    const status = () => document.querySelector('.status-bar-item[aria-label="Show backlinks"]')?.textContent ?? '';
    document.querySelector('.sidebar-toggle-button.mod-right').click();
    await wait(800);
    const paneShown = !document.querySelector('.is-right-sidebar-collapsed');
    const original = api.backlinks;
    const held = [];
    api.backlinks = (...args) => new Promise((resolve, reject) => held.push(() => original(...args).then(resolve, reject)));
    try {
      const before = status();
      await api.writeNote('Burst/Mention 294.md', 'Called [[Burst target]] about item 294.\nAgain [[Burst target]].\n');
      ws.vault.links = { ...ws.vault.links };
      ws.vault.changed('links');
      await wait(100);
      const sent = held.length;
      api.backlinks = original;
      // The abort: unseal without a seal.
      seal.unsealWrites();
      for (const release of held.splice(0)) release();
      await wait(500);
      return { paneShown, before, sent, after: status() };
    } finally {
      api.backlinks = original;
    }
  });
  console.log('abort before seal', JSON.stringify(abort));
  check(!abort.paneShown && abort.sent === 1 && abort.before === '427 backlinks', `with the pane hidden, the status bar's count read was in flight when the switch aborted (${abort.sent} read; ${abort.before})`);
  check(abort.after === '428 backlinks', `an abort before sealing keeps that valid count: the status bar shows it (${abort.after})`);
}, { height: 900 });
