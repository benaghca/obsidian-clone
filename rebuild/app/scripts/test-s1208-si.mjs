// S1208 SI: a Browse button wherever a vault folder path is typed (the vault switcher's
// "Open another vault..." and "Create new vault...", and the first launch's prompt).
// Headless Chromium against the browser mock, real clicks and keys. The system folder
// chooser is the backend's pick_folder command; here the mock's pick_folder is armed with
// the answer (a path, a cancel, a pending pick, or no chooser at all), so nothing opens on
// screen. The real GTK chooser is driven in scripts/real-app-browse.sh.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, click, fill, check }) => {
  // A path, null (Cancel), 'hold' (answers when __siRelease is called) or 'none' (no chooser).
  const arm = (answer) => run(async (answer) => {
    const { setMockFolderPick } = await import('/src/mock/backend.ts');
    if (answer === 'none') setMockFolderPick(null);
    else if (answer === 'hold') setMockFolderPick(() => new Promise((resolve) => { window.__siRelease = resolve; }));
    else setMockFolderPick(() => answer);
  }, answer);
  const picks = () => run(async () => (await import('/src/mock/backend.ts')).mockFolderPicks.slice());
  const pick = async (title) => {
    const at = await run((title) => {
      const row = [...document.querySelectorAll('.menu-item')].find((el) => el.querySelector('.menu-item-title')?.textContent === title);
      if (!row) return null;
      const r = row.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, title);
    if (!at) throw new Error(`no menu item ${title}`);
    await click(at);
  };
  const state = () => run(() => {
    const input = document.querySelector('.prompt-input');
    const browse = document.querySelector('.prompt-browse-button');
    const box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
    const clear = document.querySelector('.prompt .search-input-clear-button');
    return {
      open: !!input,
      value: input?.value ?? null,
      placeholder: input?.placeholder ?? null,
      browse: !!browse,
      browseText: browse?.textContent ?? '',
      browseTag: browse?.tagName ?? '',
      input: box(input),
      button: box(browse),
      clear: clear && !clear.hidden ? box(clear) : null,
      row: document.querySelector('.prompt .suggestion-item.is-selected .suggestion-title')?.textContent ?? null,
      note: document.querySelector('.prompt .suggestion-item.is-selected .suggestion-note')?.textContent ?? null,
      noteFits: (() => {
        const note = document.querySelector('.prompt .suggestion-item.is-selected .suggestion-note');
        const results = document.querySelector('.prompt .prompt-results');
        if (!note || !results) return null;
        const [n, r] = [note.getBoundingClientRect(), results.getBoundingClientRect()];
        return note.scrollWidth <= note.clientWidth && n.left >= r.left && n.right <= r.right && n.bottom <= r.bottom && n.height > 0;
      })(),
      focused: document.activeElement === browse ? 'browse' : document.activeElement === input ? 'input' : document.activeElement?.className ?? '',
      animations: document.getAnimations().length,
      animation: [document.querySelector('.modal-container'), document.querySelector('.prompt')].map((el) => el ? getComputedStyle(el).animationName : 'gone').join(','),
      vault: document.querySelector('.workspace-drawer-vault-name')?.textContent ?? '',
      notice: [...document.querySelectorAll('.notice')].map((el) => el.textContent).join(' | '),
    };
  });
  const waitFor = async (fn, what, tries = 60) => {
    let last;
    for (let i = 0; i < tries; i++) {
      try { last = await state(); if (fn(last)) return last; } catch (err) { last = String(err); }
      await sleep(50);
    }
    return last;
  };
  const waitVault = async (name) => {
    for (let i = 0; i < 120; i++) {
      try {
        if (await run(() => document.querySelector('.workspace-drawer-vault-name')?.textContent ?? '') === name && await run(() => !!window.ws)) return true;
      } catch {}
      await sleep(100);
    }
    return false;
  };
  const openManage = async (item) => {
    await click('.vault-switcher');
    await pick('Manage vaults...');
    await pick(item);
  };
  // A real Enter on the focused element, with the character a keyboard sends (a button acts on it).
  const enterKey = async () => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  };
  // Real character keys: a keyDown carrying the character, then its keyUp, for each one.
  const typeKeys = async (text) => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch, unmodifiedText: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
    }
  };
  const SHIFT = 8;
  const firstAnswer = () => run(() => new Promise((resolve) => setTimeout(() => resolve(window.__siFirstAnswer), 50)));
  const askFirst = () => run(async () => {
    const { askFirstVault } = await import('/src/shell/folderPrompt.ts');
    window.__siFirstAnswer = 'pending';
    askFirstVault('/tmp/grove-s1208-si-suggested').then((path) => { window.__siFirstAnswer = path; });
  });

  // ----- Open another vault: the button, instantly, beside the path -----
  await openManage('Open another vault...');
  let s = await state();
  check(s.open && s.browse, `"Open another vault..." shows a Browse button with its path field (${JSON.stringify({ open: s.open, browse: s.browse })})`);
  check(s.browseTag === 'BUTTON' && s.browseText === 'Browse', `Browse is a real button labelled Browse (${s.browseTag} ${s.browseText})`);
  check(s.animations === 0 && s.animation === 'none,none', `the prompt opens with no animation (${s.animations} running, ${s.animation})`);
  check(s.button && s.input && s.button.left >= s.input.right - 1 && Math.abs((s.button.top + s.button.bottom) / 2 - (s.input.top + s.input.bottom) / 2) < 3, `Browse sits right of the path, on its row (${JSON.stringify({ input: s.input, button: s.button })})`);
  check(s.value === '' && s.focused === 'input', `the path field starts empty and focused (${JSON.stringify(s.value)}, ${s.focused})`);

  // A path typed key by key shows its clear button, between the text and Browse, overlapping neither.
  await typeKeys('/tmp/grove-s1208-si-typed');
  s = await state();
  check(s.value === '/tmp/grove-s1208-si-typed' && s.row === '/tmp/grove-s1208-si-typed', `a path typed with character keys is the path and its row (${JSON.stringify({ value: s.value, row: s.row })})`);
  await press('ArrowDown');
  await press('ArrowUp');
  const arrows = await state();
  check(arrows.value === s.value && arrows.row === s.row && arrows.focused === 'input', `ArrowDown and ArrowUp keep the path, its row and the focus (${JSON.stringify({ value: arrows.value, row: arrows.row, focused: arrows.focused })})`);
  check(s.clear && s.clear.right <= s.button.left && s.clear.left >= s.input.right - 1, `the clear button sits between the path and Browse (${JSON.stringify({ input: s.input, clear: s.clear, button: s.button })})`);

  // Cancel in the chooser: nothing changes.
  await arm(null);
  await click('.prompt-browse-button');
  s = await waitFor((x) => x.open, 'prompt');
  const cancelled = await picks();
  check(cancelled.length === 1 && cancelled[0].title === 'Open vault folder' && cancelled[0].start === '/mock', `Browse asks the chooser once, titled, starting beside the vault (${JSON.stringify(cancelled)})`);
  check(s.open && s.value === '/tmp/grove-s1208-si-typed' && s.row === '/tmp/grove-s1208-si-typed' && s.vault === 'Sample Vault', `Cancel leaves the typed path and the vault as they were (${JSON.stringify({ value: s.value, row: s.row, vault: s.vault })})`);
  check(s.focused === 'input', `after Cancel the keyboard is back in the path field (${s.focused})`);
  await typeKeys('x');
  s = await state();
  check(s.value === '/tmp/grove-s1208-si-typedx' && (await picks()).length === 1, `typing right after Cancel goes into the path, and reopens no chooser (${s.value})`);
  await press('Backspace');

  // No chooser on this system: say so, keep the prompt and the path.
  await arm('none');
  await click('.prompt-browse-button');
  s = await waitFor((x) => x.notice.includes('folder chooser'), 'notice');
  check(s.open && s.value === '/tmp/grove-s1208-si-typed' && /Type the folder path/.test(s.notice), `without a chooser a notice says to type the path, and the path stays (${JSON.stringify({ value: s.value, notice: s.notice })})`);
  check(s.focused === 'input', `after an error the keyboard is back in the path field (${s.focused})`);

  // A picked folder fills the path (replacing what was typed), and the field keeps the keyboard.
  await arm('/tmp/grove-s1208-si-picked/Vault A');
  await click('.prompt-browse-button');
  s = await waitFor((x) => x.value === '/tmp/grove-s1208-si-picked/Vault A', 'filled');
  check(s.value === '/tmp/grove-s1208-si-picked/Vault A' && s.row === '/tmp/grove-s1208-si-picked/Vault A' && s.focused === 'input', `the picked folder fills the path field and its row (${JSON.stringify({ value: s.value, row: s.row, focused: s.focused })})`);
  check(s.vault === 'Sample Vault', 'picking only fills the path: nothing opens yet');

  // Keyboard: Tab from the path reaches Browse, Enter on it browses, Escape there closes.
  await fill('.prompt-input', '/tmp/grove-s1208-si-kbd');
  await arm('/tmp/grove-s1208-si-picked/By keys');
  await press('Tab');
  s = await state();
  check(s.focused === 'browse', `Tab from the path field focuses Browse (${s.focused})`);
  await enterKey();
  s = await waitFor((x) => x.value === '/tmp/grove-s1208-si-picked/By keys', 'filled by keys');
  check(s.value === '/tmp/grove-s1208-si-picked/By keys' && s.focused === 'input', `Enter on Browse picks, fills the path and returns to it (${s.value}, ${s.focused})`);
  const order = [];
  for (const shift of [0, 0, SHIFT, SHIFT]) { await press('Tab', shift); order.push((await state()).focused); }
  check(order.join(',') === 'browse,input,browse,input', `Tab and Shift+Tab stay between the path and Browse (${order.join(',')})`);
  await press('Tab');
  check((await state()).focused === 'browse', 'Tab reaches Browse again');
  await press('Escape');
  s = await state();
  check(!s.open && s.vault === 'Sample Vault', `Escape on Browse closes the prompt without opening anything (${JSON.stringify({ open: s.open, vault: s.vault })})`);

  // A pick still open when the prompt is dismissed: no second chooser meanwhile, and its late
  // answer changes nothing.
  await openManage('Open another vault...');
  await arm('hold');
  await click('.prompt-browse-button');
  await press('Escape');
  check(!(await state()).open, 'the prompt closes while a pick is pending');
  await openManage('Open another vault...');
  await click('.prompt-browse-button');
  check((await picks()).length === 1, `Browse in a new prompt while a pick is pending opens no second chooser (${(await picks()).length} picks)`);
  await run(() => window.__siRelease('/tmp/grove-s1208-si-late'));
  await sleep(100);
  s = await state();
  check(s.open && s.value === '' && s.vault === 'Sample Vault', `the late answer fills nothing in the new prompt and opens nothing (${JSON.stringify({ value: s.value, vault: s.vault })})`);
  await arm(null);
  await click('.prompt-browse-button');
  check((await picks()).length === 1, 'once it answered, Browse opens a chooser again');
  await press('Escape');

  // Typing still works exactly as before: an empty Enter does nothing.
  await openManage('Open another vault...');
  await press('Enter');
  s = await state();
  check(s.open && s.vault === 'Sample Vault', 'Enter on an empty path does nothing');
  await press('Escape');

  // ----- First launch: the same prompt, starting from the suggested path -----
  await run(async () => {
    const { askFirstVault } = await import('/src/shell/folderPrompt.ts');
    window.__siFirst = askFirstVault('/tmp/grove-s1208-si-suggested');
    window.__siFirst.then((path) => { window.__siFirstAnswer = path; });
  });
  s = await state();
  check(s.open && s.browse && s.value === '/tmp/grove-s1208-si-suggested' && s.placeholder === 'Vault folder to open', `the first launch prompt offers Browse and starts from the suggested path (${JSON.stringify({ browse: s.browse, value: s.value, placeholder: s.placeholder })})`);
  await arm('/tmp/grove-s1208-si-first');
  await click('.prompt-browse-button');
  await waitFor((x) => x.value === '/tmp/grove-s1208-si-first', 'first filled');
  const firstPick = (await picks())[0];
  check(firstPick?.title === 'Open vault folder' && firstPick.start === '/tmp', `the chooser starts beside the path the prompt came up with (${JSON.stringify(firstPick)})`);
  await press('Enter');
  const first = await firstAnswer();
  check(first?.path === '/tmp/grove-s1208-si-first' && first.exact === true, `Enter on the picked path answers the first launch with it, to open exactly (${JSON.stringify(first)})`);
  // A real first launch suggests no path (S1208 TE).
  await run(async () => { void (await import('/src/shell/folderPrompt.ts')).askFirstVault(''); });
  await arm(null);
  await click('.prompt-browse-button');
  for (let i = 0; i < 40 && !(await picks()).length; i++) await sleep(50);
  const barePick = (await picks())[0];
  check(barePick && barePick.start === undefined, `the first launch chooser has no vault to start beside (${JSON.stringify(barePick)})`);
  await press('Escape');
  await askFirst();
  await press('Escape');
  check(await firstAnswer() === null, 'Escape answers the first launch with no folder (as Cancel on the old prompt did)');
  // Cleared and confirmed: start without a vault, as an empty OK on the old prompt did.
  await askFirst();
  await click('.prompt .search-input-clear-button');
  s = await state();
  check(s.open && s.value === '' && s.focused === 'input', `the clear button empties the suggested path (${JSON.stringify({ value: s.value, focused: s.focused })})`);
  await press('Enter');
  s = await state();
  check(!s.open && await firstAnswer() === null, `Enter on the emptied first-launch path answers no vault and closes the prompt (${s.open})`);
  // Tab and Shift+Tab keep the keyboard in the first-launch prompt, so Escape still settles it.
  await askFirst();
  for (const shift of [0, 0, SHIFT]) await press('Tab', shift);
  check((await state()).focused === 'browse', 'after Tab, Tab, Shift+Tab the first-launch prompt still has the keyboard');
  await press('Escape');
  check(!(await state()).open && await firstAnswer() === null, 'Escape from there answers the first launch with no folder');

  // ----- Create new vault: Browse picks where it goes, a typed name is kept -----
  await openManage('Create new vault...');
  s = await state();
  check(s.open && s.browse && s.placeholder === 'Folder for the new vault', `"Create new vault..." shows Browse too (${JSON.stringify({ browse: s.browse, placeholder: s.placeholder })})`);
  await typeKeys('Fresh SI');
  await arm('/tmp/grove-s1208-si-place');
  await click('.prompt-browse-button');
  s = await waitFor((x) => x.value === '/tmp/grove-s1208-si-place/Fresh SI', 'create filled');
  const createPick = (await picks())[0];
  check(createPick?.title === 'Choose where to create the vault', `the create chooser says what it picks (${createPick?.title})`);
  check(s.value === '/tmp/grove-s1208-si-place/Fresh SI', `the typed name is kept inside the picked folder (${s.value})`);
  await arm('/tmp/grove-s1208-si-place2');
  await click('.prompt-browse-button');
  s = await waitFor((x) => x.value === '/tmp/grove-s1208-si-place2/Fresh SI', 'create refilled');
  check(s.value === '/tmp/grove-s1208-si-place2/Fresh SI', `a second Browse keeps the name and changes the place (${s.value})`);
  await press('Enter');
  check(await waitVault('Fresh SI'), 'Enter creates and opens the vault at the picked place');
  // Review r10: a refused Create says the backend's reason, not only "Could not create vault".
  await openManage('Create new vault...');
  s = await state();
  check(s.open && s.value === '', `"Create new vault..." starts empty (${JSON.stringify(s.value)})`);
  await typeKeys('/tmp/grove-s1208-si-place2/Fresh SI');
  await press('Enter');
  // S1208 SP: the prompt comes back with the path and the reason under it (it was a notice).
  s = await waitFor((x) => x.open && (x.note ?? '').includes('Could not create vault'), 'create refused with reason');
  check(s.open && s.value === '/tmp/grove-s1208-si-place2/Fresh SI' && s.note === 'Could not create vault: already exists: /tmp/grove-s1208-si-place2/Fresh SI.' && !s.notice && s.vault === 'Fresh SI', `a refused Create asks again with the path and why, and the vault stays (${JSON.stringify({ value: s.value, note: s.note, notice: s.notice, vault: s.vault })})`);
  await press('Escape');
  await waitFor((x) => !x.open, 'create prompt closed');

  // ----- Open the picked folder for real (the window reloads into it) -----
  await openManage('Open another vault...');
  await arm('/tmp/grove-s1208-si-picked/Vault A');
  await click('.prompt-browse-button');
  await waitFor((x) => x.value === '/tmp/grove-s1208-si-picked/Vault A', 'open filled');
  await press('Enter');
  check(await waitVault('Vault A'), 'Enter on the picked folder opens that vault');

  // A picked folder whose name ends in a space opens as picked, not as its trimmed sibling.
  await openManage('Open another vault...');
  await arm('/tmp/grove-s1208-si-picked/Vault ');
  await click('.prompt-browse-button');
  let sp = await waitFor((x) => x.value === '/tmp/grove-s1208-si-picked/Vault ', 'space filled');
  check(sp.value === '/tmp/grove-s1208-si-picked/Vault ' && sp.row === '/tmp/grove-s1208-si-picked/Vault ', `a picked name ending in a space is kept in the field and its row (${JSON.stringify({ value: sp.value, row: sp.row })})`);
  await press('Enter');
  check(await waitVault('Vault '), 'Enter opens the picked folder itself, its trailing space kept');

  // And a path typed by hand still opens, as before.
  await openManage('Open another vault...');
  await typeKeys('/tmp/grove-s1208-si-typed/Typed B');
  await press('Enter');
  check(await waitVault('Typed B'), 'a typed path still opens its vault');

  // Typed paths are still trimmed, as before.
  await openManage('Open another vault...');
  await typeKeys('/tmp/grove-s1208-si-typed/Typed C  ');
  sp = await state();
  check(sp.row === '/tmp/grove-s1208-si-typed/Typed C', `a typed path's row is trimmed, as before (${JSON.stringify(sp.row)})`);
  await press('Enter');
  check(await waitVault('Typed C'), 'a typed path with trailing spaces opens the trimmed folder, as before');

  // ----- Review r4: a browsed folder stays itself; an edit makes it typed -----
  const SIB = '/tmp/grove-s1208-si-sib';
  const vaultPath = () => run(() => window.ws.vault.path);
  const menuRows = () => run(() => [...document.querySelectorAll('.menu-item')].map((el) => ({ title: el.querySelector('.menu-item-title')?.textContent ?? '', checked: el.classList.contains('is-checked') })));
  // Browse to `Sib `, then Backspace and a typed space: the same text, but typed now, so trimmed.
  await openManage('Open another vault...');
  await arm(`${SIB}/Sib `);
  await click('.prompt-browse-button');
  await waitFor((x) => x.value === `${SIB}/Sib `, 'sibling filled');
  await press('Backspace');
  await typeKeys(' ');
  sp = await state();
  check(sp.value === `${SIB}/Sib ` && sp.row === `${SIB}/Sib`, `an edit after Browse makes the path typed: the same padded text, trimmed (${JSON.stringify({ value: sp.value, row: sp.row })})`);
  await press('Enter');
  check(await waitVault('Sib') && (await vaultPath()) === `${SIB}/Sib`, `Enter then opens the trimmed folder, as for any typed path (${await vaultPath()})`);

  // Browse to `Sib ` and Enter, untouched: that folder, exactly.
  await openManage('Open another vault...');
  await arm(`${SIB}/Sib `);
  await click('.prompt-browse-button');
  await waitFor((x) => x.value === `${SIB}/Sib `, 'sibling refilled');
  await press('Enter');
  check(await waitVault('Sib ') && (await vaultPath()) === `${SIB}/Sib `, `an untouched Browse opens its folder exactly beside its trimmed sibling (${JSON.stringify(await vaultPath())})`);

  // The recent list keeps the two apart: switch away to `Sib` and back to `Sib `.
  await click('.vault-switcher');
  let rows = (await menuRows()).filter((r) => r.title === 'Sib ' || r.title === 'Sib');
  check(rows.length === 2 && rows.find((r) => r.title === 'Sib ')?.checked && !rows.find((r) => r.title === 'Sib')?.checked, `the recent vaults list both siblings, the open one checked (${JSON.stringify(rows)})`);
  await pick('Sib');
  check(await waitVault('Sib') && (await vaultPath()) === `${SIB}/Sib`, `a click on the recent "Sib" switches to it (${JSON.stringify(await vaultPath())})`);
  await click('.vault-switcher');
  rows = (await menuRows()).filter((r) => r.title === 'Sib ' || r.title === 'Sib');
  check(rows.length === 2 && rows.find((r) => r.title === 'Sib')?.checked && !rows.find((r) => r.title === 'Sib ')?.checked, `after switching, "Sib" is checked and "Sib " is not (${JSON.stringify(rows)})`);
  await pick('Sib ');
  check(await waitVault('Sib ') && (await vaultPath()) === `${SIB}/Sib `, `a click on the recent "Sib " switches back to it exactly (${JSON.stringify(await vaultPath())})`);

  // A browsed folder that is gone by Enter is refused; the prompt asks again with the reason (S1208
  // SP: it was a notice), still exact; nothing else opens.
  await openManage('Open another vault...');
  await arm(`${SIB}/Gone `);
  await click('.prompt-browse-button');
  await waitFor((x) => x.value === `${SIB}/Gone `, 'gone filled');
  await run(async (path) => (await import('/src/mock/backend.ts')).mockRemoveFolder(path), `${SIB}/Gone `);
  await press('Enter');
  sp = await waitFor((x) => x.open && /Could not open vault/.test(x.note ?? ''), 'refused');
  check(sp.open && sp.row === `${SIB}/Gone ` && !/Could not open vault/.test(sp.notice) && sp.vault === 'Sib ' && (await vaultPath()) === `${SIB}/Sib `, `a browsed folder removed before Enter is asked for again, exactly, with why under it, and the vault stays (${JSON.stringify({ row: sp.row, note: sp.note, notice: sp.notice, vault: sp.vault })})`);
  await press('Enter');
  sp = await waitFor((x) => x.open && /Could not open vault/.test(x.note ?? ''), 'refused again');
  check(sp.open && sp.row === `${SIB}/Gone ` && (await vaultPath()) === `${SIB}/Sib `, `an untouched second Enter stays exact and opens nothing (${JSON.stringify({ row: sp.row, path: await vaultPath() })})`);
  await press('Escape');
  await waitFor((x) => !x.open, 'gone prompt closed');

  // A folder name with a line break: the one-line field cannot show it, but Enter opens it.
  await openManage('Open another vault...');
  await arm(`${SIB}/Line\nBreak`);
  await click('.prompt-browse-button');
  sp = await waitFor((x) => x.row === `${SIB}/Line\nBreak`, 'line break filled');
  check(sp.row === `${SIB}/Line\nBreak` && sp.value !== sp.row, `a browsed name with a line break is kept in the row though the field drops it (${JSON.stringify({ value: sp.value, row: sp.row })})`);
  await press('Enter');
  check(await waitVault('Line\nBreak') && (await vaultPath()) === `${SIB}/Line\nBreak`, `Enter opens the browsed folder with the line break (${JSON.stringify(await vaultPath())})`);

  // ----- Review r5: Create, Browse first, then the name typed after it -----
  // A parent with a line break is refused: the name typed after it would make the path the
  // field's text, which has lost the line break and names the sibling `LineBreak`.
  await openManage('Create new vault...');
  await arm(`${SIB}/Line\nBreak`);
  await click('.prompt-browse-button');
  sp = await waitFor((x) => x.notice.includes('line break'), 'create refused');
  check(sp.open && sp.value === '' && /line break/.test(sp.notice) && sp.focused === 'input', `Create refuses a browsed parent with a line break, the path untouched (${JSON.stringify({ value: sp.value, notice: sp.notice })})`);
  // An ordinary parent, browsed first, then the name typed after the separator Browse added.
  await arm(`${SIB}/Plain `);
  await click('.prompt-browse-button');
  await waitFor((x) => x.value === `${SIB}/Plain /`, 'create parent filled');
  await typeKeys('New Vault');
  sp = await state();
  check(sp.value === `${SIB}/Plain /New Vault` && sp.row === `${SIB}/Plain /New Vault`, `the name typed after a browsed parent follows it, the parent's trailing space kept (${JSON.stringify({ value: sp.value, row: sp.row })})`);
  await press('Enter');
  check(await waitVault('New Vault') && (await vaultPath()) === `${SIB}/Plain /New Vault`, `Enter creates the vault inside the browsed parent (${JSON.stringify(await vaultPath())})`);

  // ----- Review r6: the first-launch retry keeps a failed browsed path exact -----
  // The real prompt and the real retry loop (openFirstVault) over the mock's open_vault: Browse,
  // the folder is gone before Enter, and every untouched Enter after that stays exact, so the
  // trimmed sibling is never opened. Only an edit makes the path typed.
  const RT = '/tmp/grove-s1208-si-retry';
  const retry = () => run(() => window.__siRetry);
  const startRetry = () => run(async (suggested) => {
    const { openFirstVault } = await import('/src/vault.ts');
    const { askFirstVault } = await import('/src/shell/folderPrompt.ts');
    window.__siRetry = 'pending';
    askFirstVault(suggested).then((asked) => openFirstVault(asked, askFirstVault)).then(
      (info) => { window.__siRetry = info; },
      (err) => { window.__siRetry = `threw ${err}`; },
    );
  }, `${RT}/suggested`);
  const gone = (path) => run(async (path) => (await import('/src/mock/backend.ts')).mockRemoveFolder(path), path);
  const here = (await state()).vault;
  const why = /^Could not open that folder \(not a folder/;
  // A name with a line break, gone before Enter: offered again exactly, the reason under its row
  // (no notice over Browse); a second Enter stays exact; then Browse, clicked at once, picks another.
  await startRetry();
  await arm(`${RT}/Line\nGone`);
  await click('.prompt-browse-button');
  await waitFor((x) => x.row === `${RT}/Line\nGone`, 'retry lf filled');
  await gone(`${RT}/Line\nGone`);
  await press('Enter');
  sp = await waitFor((x) => x.open && why.test(x.note ?? ''), 'retry lf asked');
  check(sp.open && sp.row === `${RT}/Line\nGone` && why.test(sp.note ?? '') && !/Could not open that folder/.test(sp.notice), `a gone browsed folder is asked for again, still exact, the reason under its row and not in a notice (${JSON.stringify({ row: sp.row, note: sp.note, notice: sp.notice })})`);
  check(sp.noteFits === true, `the whole reason is in view, wrapped inside the prompt (${JSON.stringify({ fits: sp.noteFits, note: sp.note })})`);
  await press('Enter');
  sp = await waitFor((x) => x.open && x.row === `${RT}/Line\nGone` && why.test(x.note ?? ''), 'retry lf again');
  check(sp.open && sp.row === `${RT}/Line\nGone` && (await retry()) === 'pending' && sp.vault === here && !/Could not open that folder/.test(sp.notice), `a second untouched Enter stays exact, opens nothing and stacks no notice (${JSON.stringify({ row: sp.row, retry: await retry(), notice: sp.notice })})`);
  await arm(`${RT}/Picked`);
  await click('.prompt-browse-button');
  sp = await waitFor((x) => x.value === `${RT}/Picked`, 'retry picked');
  check(sp.value === `${RT}/Picked` && sp.row === `${RT}/Picked` && sp.note === null, `a real click on Browse with the reason showing picks another folder, and the reason goes (${JSON.stringify({ value: sp.value, note: sp.note })})`);
  await press('Enter');
  await sleep(100);
  check((await retry())?.path === `${RT}/Picked`, `Enter opens the folder picked from the failed prompt (${JSON.stringify(await retry())})`);
  // A trailing space, gone before Enter, with the sibling there: two untouched Enters stay
  // exact; Backspace and a typed space make it typed (the reason goes), and only then the sibling opens.
  await startRetry();
  await arm(`${RT}/Vault `);
  await click('.prompt-browse-button');
  sp = await waitFor((x) => x.value === `${RT}/Vault `, 'retry space filled');
  check(sp.value === `${RT}/Vault `, `Browse fills the retry round's path (${JSON.stringify(sp.value)})`);
  await gone(`${RT}/Vault `);
  await press('Enter');
  await waitFor((x) => x.open && x.row === `${RT}/Vault ` && why.test(x.note ?? ''), 'retry space asked');
  await press('Enter');
  sp = await waitFor((x) => x.open && x.row === `${RT}/Vault ` && why.test(x.note ?? ''), 'retry space again');
  check(sp.open && sp.value === `${RT}/Vault ` && sp.row === `${RT}/Vault ` && (await retry()) === 'pending', `two untouched Enters on a gone "Vault " never open its sibling "Vault" (${JSON.stringify({ row: sp.row, retry: await retry() })})`);
  await press('Backspace');
  await typeKeys(' ');
  sp = await state();
  check(sp.row === `${RT}/Vault` && sp.note === null, `an edit in the retry makes the path typed and trimmed, and the reason goes (${JSON.stringify({ row: sp.row, note: sp.note })})`);
  await press('Enter');
  await sleep(100);
  const opened = await retry();
  check(opened?.path === `${RT}/Vault`, `only then does Enter open the typed sibling (${JSON.stringify(opened)})`);
  // Gone again, then Escape: no vault.
  await startRetry();
  await arm(`${RT}/Gone`);
  await click('.prompt-browse-button');
  await waitFor((x) => x.value === `${RT}/Gone`, 'retry gone filled');
  await gone(`${RT}/Gone`);
  await press('Enter');
  await waitFor((x) => x.open && why.test(x.note ?? ''), 'retry gone asked');
  await press('Escape');
  await sleep(100);
  check((await retry()) === null && !(await state()).open, `Escape on the retry starts with no vault (${JSON.stringify(await retry())})`);
});
