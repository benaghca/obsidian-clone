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

  // A note switch is still followed at once.
  await run(() => ws.open('Burst other.md'));
  let other = await linkedCount();
  for (let i = 0; i < 20 && other !== ''; i++) { await sleep(25); other = await linkedCount(); }
  check(other === '', `switching to a note nobody links empties the list at once (${JSON.stringify(other)})`);
  await run(() => ws.open('Burst target.md'));
  for (let i = 0; i < 20 && shown !== want; i++) { await sleep(25); shown = await linkedCount(); }
  check(shown === want, `switching back lists the ${want} backlinks again (${shown})`);

  // A single later change, after the burst, still shows.
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.writeNote('Burst other.md', 'Links [[Burst target]] twice: [[Burst target]].\n');
    await ws.vault.refreshLinks();
  });
  const after = String(N + 2 + BURST);
  for (let i = 0; i < 40 && shown !== after; i++) { await sleep(50); shown = await linkedCount(); }
  check(shown === after, `one more link after the burst shows within two seconds (${shown})`);
}, { height: 900 });
