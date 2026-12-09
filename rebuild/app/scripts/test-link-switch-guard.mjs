// S1208 RA review r12: the "Update links?" question refuses "Update" while a vault switch has
// the window sealed (a switch past its last check may reload the page at any moment). Real
// clicks in headless Chromium against the mock vault: the question stays open and the reason
// shows in a notice; once the seal lifts, the same button updates the link.
import { sleep, withBrowser } from './browser.mjs';

await withBrowser(async ({ run, send, click, press, chord, check }) => {
  const until = async (test, label, tries = 80) => {
    for (let i = 0; i < tries; i++) {
      if (await run(test)) return true;
      await sleep(25);
    }
    return false;
  };
  await run(async () => {
    const { api } = await import('/src/api.ts');
    const { settings } = await import('/src/settings/store.ts');
    await api.createNote('Zzguard target.md', 'Target.\n');
    await api.createNote('Zzguard source.md', 'See [[Zzguard target]].\n');
    await ws.vault.refreshFiles();
    settings.set('app.json', 'alwaysUpdateLinks', false);
    await ws.open('Zzguard target.md');
  });
  await sleep(300);
  await click('.workspace-tabs.mod-active .inline-title');
  await chord('a');
  await send('Input.insertText', { text: 'Zzguard renamed' });
  await press('Enter');
  check(await until(() => !!document.querySelector('.modal.mod-confirm')), 'the rename asks "Update links?"');

  await run(async () => { (await import('/src/saveSeal.ts')).sealWrites(); });
  await click('.modal.mod-confirm .mod-cta');
  await sleep(250);
  const refused = await run(() => ({
    open: !!document.querySelector('.modal.mod-confirm'),
    notice: [...document.querySelectorAll('.notice')].map((n) => n.textContent).join(' | '),
  }));
  check(refused.open && refused.notice.includes('Grove is switching vaults and cannot update links'),
    `"Update" while a vault switch has the window sealed is refused, the question stays open and says why (${JSON.stringify(refused)})`);
  const untouched = await run(async () => (await import('/src/api.ts')).api.readNote('Zzguard source.md'));
  check(untouched === 'See [[Zzguard target]].\n', `nothing was rewritten while sealed (${JSON.stringify(untouched)})`);

  await run(async () => { (await import('/src/saveSeal.ts')).unsealWrites(); });
  await click('.modal.mod-confirm .mod-cta');
  check(await until(() => !document.querySelector('.modal.mod-confirm')), 'once the seal lifts, "Update" closes the question');
  let text = '';
  for (let i = 0; i < 80 && !text.includes('[[Zzguard renamed]]'); i++) {
    text = await run(async () => ws.editors.doc('Zzguard source.md')?.toString() ?? (await import('/src/api.ts')).api.readNote('Zzguard source.md'));
    await sleep(25);
  }
  check(text === 'See [[Zzguard renamed]].\n', `and the link is updated (${JSON.stringify(text)})`);
});
