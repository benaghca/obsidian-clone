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

  // ----- Open another vault: the button, instantly, beside the path -----
  await openManage('Open another vault...');
  let s = await state();
  check(s.open && s.browse, `"Open another vault..." shows a Browse button with its path field (${JSON.stringify({ open: s.open, browse: s.browse })})`);
  check(s.browseTag === 'BUTTON' && s.browseText === 'Browse', `Browse is a real button labelled Browse (${s.browseTag} ${s.browseText})`);
  check(s.animations === 0 && s.animation === 'none,none', `the prompt opens with no animation (${s.animations} running, ${s.animation})`);
  check(s.button && s.input && s.button.left >= s.input.right - 1 && Math.abs((s.button.top + s.button.bottom) / 2 - (s.input.top + s.input.bottom) / 2) < 3, `Browse sits right of the path, on its row (${JSON.stringify({ input: s.input, button: s.button })})`);
  check(s.value === '' && s.focused === 'input', `the path field starts empty and focused (${JSON.stringify(s.value)}, ${s.focused})`);

  // A typed path shows its clear button, between the text and Browse, overlapping neither.
  await fill('.prompt-input', '/tmp/grove-s1208-si-typed');
  s = await state();
  check(s.clear && s.clear.right <= s.button.left && s.clear.left >= s.input.right - 1, `the clear button sits between the path and Browse (${JSON.stringify({ input: s.input, clear: s.clear, button: s.button })})`);

  // Cancel in the chooser: nothing changes.
  await arm(null);
  await click('.prompt-browse-button');
  s = await waitFor((x) => x.open, 'prompt');
  const cancelled = await picks();
  check(cancelled.length === 1 && cancelled[0].title === 'Open vault folder' && cancelled[0].start === '/mock', `Browse asks the chooser once, titled, starting beside the vault (${JSON.stringify(cancelled)})`);
  check(s.open && s.value === '/tmp/grove-s1208-si-typed' && s.row === '/tmp/grove-s1208-si-typed' && s.vault === 'Sample Vault', `Cancel leaves the typed path and the vault as they were (${JSON.stringify({ value: s.value, row: s.row, vault: s.vault })})`);

  // No chooser on this system: say so, keep the prompt and the path.
  await arm('none');
  await click('.prompt-browse-button');
  s = await waitFor((x) => x.notice.includes('folder chooser'), 'notice');
  check(s.open && s.value === '/tmp/grove-s1208-si-typed' && /Type the folder path/.test(s.notice), `without a chooser a notice says to type the path, and the path stays (${JSON.stringify({ value: s.value, notice: s.notice })})`);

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
  check(s.value === '/tmp/grove-s1208-si-picked/By keys', `Enter on Browse picks and fills the path (${s.value})`);
  await press('Tab');
  check((await state()).focused === 'browse', 'Tab reaches Browse again');
  await press('Escape');
  s = await state();
  check(!s.open && s.vault === 'Sample Vault', `Escape on Browse closes the prompt without opening anything (${JSON.stringify({ open: s.open, vault: s.vault })})`);

  // A pick still open when the prompt is dismissed changes nothing when it answers.
  await openManage('Open another vault...');
  await arm('hold');
  await click('.prompt-browse-button');
  await press('Escape');
  check(!(await state()).open, 'the prompt closes while a pick is pending');
  await run(() => window.__siRelease('/tmp/grove-s1208-si-late'));
  await sleep(100);
  s = await state();
  check(!s.open && s.vault === 'Sample Vault', `a late answer after the prompt closed reopens nothing and opens nothing (${JSON.stringify({ open: s.open, vault: s.vault })})`);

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
  check(firstPick?.title === 'Open vault folder' && firstPick.start === undefined, `the first launch chooser has no vault to start beside (${JSON.stringify(firstPick)})`);
  await press('Enter');
  check(await run(() => new Promise((resolve) => setTimeout(() => resolve(window.__siFirstAnswer), 50))) === '/tmp/grove-s1208-si-first', 'Enter on the picked path answers the first launch with it');
  await run(async () => {
    const { askFirstVault } = await import('/src/shell/folderPrompt.ts');
    window.__siFirstAnswer = 'pending';
    askFirstVault('/tmp/grove-s1208-si-suggested').then((path) => { window.__siFirstAnswer = path; });
  });
  await press('Escape');
  check(await run(() => new Promise((resolve) => setTimeout(() => resolve(window.__siFirstAnswer), 50))) === null, 'Escape answers the first launch with no folder (as Cancel on the old prompt did)');

  // ----- Create new vault: Browse picks where it goes, a typed name is kept -----
  await openManage('Create new vault...');
  s = await state();
  check(s.open && s.browse && s.placeholder === 'Folder for the new vault', `"Create new vault..." shows Browse too (${JSON.stringify({ browse: s.browse, placeholder: s.placeholder })})`);
  await fill('.prompt-input', 'Fresh SI');
  await arm('/tmp/grove-s1208-si-place');
  await click('.prompt-browse-button');
  s = await waitFor((x) => x.value === '/tmp/grove-s1208-si-place/Fresh SI', 'create filled');
  const createPick = (await picks())[0];
  check(createPick?.title === 'Choose where to create the vault', `the create chooser says what it picks (${createPick?.title})`);
  check(s.value === '/tmp/grove-s1208-si-place/Fresh SI', `the typed name is kept inside the picked folder (${s.value})`);
  await press('Enter');
  check(await waitVault('Fresh SI'), 'Enter creates and opens the vault at the picked place');

  // ----- Open the picked folder for real (the window reloads into it) -----
  await openManage('Open another vault...');
  await arm('/tmp/grove-s1208-si-picked/Vault A');
  await click('.prompt-browse-button');
  await waitFor((x) => x.value === '/tmp/grove-s1208-si-picked/Vault A', 'open filled');
  await press('Enter');
  check(await waitVault('Vault A'), 'Enter on the picked folder opens that vault');

  // And a path typed by hand still opens, as before.
  await openManage('Open another vault...');
  await fill('.prompt-input', '/tmp/grove-s1208-si-typed/Typed B');
  await press('Enter');
  check(await waitVault('Typed B'), 'a typed path still opens its vault');
});
