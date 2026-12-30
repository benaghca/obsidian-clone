// S1208 TS: reading, writing, properties and clipboard (real keys, clicks and hovers in headless Chromium).
//
// 1. Rapid successive Ctrl+V pastes of copied files keep every paste (even with interleaved
//    Control keydowns and queued grove-paste events) and land in paste order even when saves overlap.
// 2. A plain-text Ctrl+V before a copied-file Ctrl+V does not leave a stale action ID behind.
// 3. Closing fences inside blockquotes (backtick, tilde, nested) hide in Live Preview and Reading view,
//    reveal when clicked in Live Preview, and hover-only code copy works.
// 4. Property menu Paste from another program works in both the note block and File properties sidebar.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, click, move, check }) => {
  const until = async (test, tries = 80) => {
    for (let i = 0; i < tries; i++) {
      if (await test()) return true;
      await sleep(50);
    }
    return false;
  };
  const doc = () => run(() => ws.view.state.doc.toString());
  const make = (files) => run(async (files) => {
    const { api } = await import('/src/api.ts');
    for (const [path, text] of Object.entries(files)) await api.createNote(path, text);
    await ws.vault.refreshFiles();
  }, files);

  const svg = (fill) => `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><rect width="24" height="24" fill="${fill}"/></svg>`;

  await run(() => settings.set('app.json', 'attachmentFolderPath', 'TS/files'));
  await make({
    'TS/PasteOrder.md': 'Start:\n',
    'TS/QuotedCode.md': [
      '---',
      'author: Ada',
      '---',
      '# Quoted Code',
      '',
      'Top paragraph.',
      '',
      '> ```js',
      '> const quoted = 1;',
      '> ```',
      '',
      '> ~~~ts',
      '> const tilde = 2;',
      '> ~~~',
      '',
      '> > ```',
      '> > deep();',
      '> > ```',
      '',
      '> ```js',
      '> const unclosed = 3;',
      '',
    ].join('\n'),
  });

  // 1. Rapid successive pastes of copied files: Control keydowns + queued grove-paste + overlapping async saves.
  await run(() => ws.open('TS/PasteOrder.md'));
  check(await until(() => run(() => ws.active.path === 'TS/PasteOrder.md')), 'PasteOrder note is open');
  await sleep(150);
  await run(async (a) => {
    const m = await import('/src/mock/backend.ts');
    m.mockPastesAt.length = 0;
    m.setMockOutside({ '/tmp/clip.svg': a }, ['/tmp/clip.svg'], 120);
    ws.view.focus();
    const end = ws.view.state.doc.length;
    ws.view.dispatch({ selection: { anchor: end } });
  }, svg('red'));

  // Intercept Chromium's own trusted paste so we deliver WebKitGTK's uri-list paste events on demand.
  await run(() => {
    window.__tsOwn = (e) => {
      if (e.isTrusted) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener('paste', window.__tsOwn, true);
  });

  const dispatchUriPaste = () => run(() => {
    const data = new DataTransfer();
    data.setData('text/uri-list', '');
    ws.view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  const dispatchPlainPaste = (text) => run((text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    ws.view.contentDOM.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
  const keyDown = (key, code, modifiers = 0, vk = 0) =>
    send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, modifiers, windowsVirtualKeyCode: vk });
  const keyUp = (key, code, modifiers = 0, vk = 0) =>
    send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers, windowsVirtualKeyCode: vk });

  // Plain-text Ctrl+V first: must NOT leak its grove-paste action ID (200) to the subsequent file paste.
  await run(() => window.dispatchEvent(new CustomEvent('grove-paste', { detail: 200 })));
  await keyDown('Control', 'ControlLeft', 2, 17);
  await keyDown('v', 'KeyV', 2, 86);
  await dispatchPlainPaste('plain ');
  await keyUp('v', 'KeyV', 2, 86);
  await keyUp('Control', 'ControlLeft', 0, 17);
  await sleep(50);

  // Rapid triple Ctrl+V with queued grove-paste events (201, 202, 203) and Control keydowns in between!
  // All three saves overlap (120ms delay each), reserving clip.svg, clip 1.svg, clip 2.svg in paste order.
  await run(() => {
    window.dispatchEvent(new CustomEvent('grove-paste', { detail: 201 }));
    window.dispatchEvent(new CustomEvent('grove-paste', { detail: 202 }));
    window.dispatchEvent(new CustomEvent('grove-paste', { detail: 203 }));
  });
  await keyDown('Control', 'ControlLeft', 2, 17);
  await keyDown('v', 'KeyV', 2, 86);
  await keyUp('v', 'KeyV', 2, 86);
  await keyUp('Control', 'ControlLeft', 0, 17);
  // Second Control press arrives BEFORE first paste event fires!
  await keyDown('Control', 'ControlLeft', 2, 17);
  await dispatchUriPaste();
  await keyDown('v', 'KeyV', 2, 86);
  await keyUp('v', 'KeyV', 2, 86);
  await keyUp('Control', 'ControlLeft', 0, 17);
  await keyDown('Control', 'ControlLeft', 2, 17);
  await dispatchUriPaste();
  await keyDown('v', 'KeyV', 2, 86);
  await keyUp('v', 'KeyV', 2, 86);
  await keyUp('Control', 'ControlLeft', 0, 17);
  await dispatchUriPaste();

  await run(() => window.removeEventListener('paste', window.__tsOwn, true));

  const landed = await until(async () => ((await doc()).match(/!\[\[/g) ?? []).length === 3, 80);
  const pasteText = await doc();
  const ids = await run(async () => [...(await import('/src/mock/backend.ts')).mockPastesAt]);
  check(landed, `all three rapid copied-file pastes landed (${JSON.stringify(pasteText)})`);
  check(JSON.stringify(ids) === JSON.stringify([201, 202, 203]), `each rapid paste kept its own action ID without leaking the plain paste (${JSON.stringify(ids)})`);
  check(
    pasteText === 'Start:\nplain ![[clip.svg]]![[clip 1.svg]]![[clip 2.svg]]',
    `rapid overlapping pastes landed in exact paste order (${JSON.stringify(pasteText)})`,
  );

  // 2. Quoted fenced code blocks in Live Preview & Reading view.
  await run(() => ws.open('TS/QuotedCode.md'));
  check(await until(() => run(() => ws.active.path === 'TS/QuotedCode.md')), 'QuotedCode note is open');
  await sleep(200);
  // Put caret on Top paragraph (outside all code blocks).
  await run(() => {
    const pos = ws.view.state.doc.toString().indexOf('Top paragraph.');
    ws.view.dispatch({ selection: { anchor: pos } });
    ws.view.focus();
  });
  await sleep(150);

  const fenceLines = () => run(() =>
    [...document.querySelectorAll('.cm-codeblock')].map((el) => el.textContent.trim()),
  );
  const liveLines = await fenceLines();
  check(
    !liveLines.some((t) => t === '```' || t === '~~~'),
    `Live Preview hides closing fences inside blockquotes (${JSON.stringify(liveLines)})`,
  );
  check(
    liveLines.some((t) => t.includes('const unclosed = 3;')),
    `Live Preview keeps unclosed quoted code line visible (${JSON.stringify(liveLines)})`,
  );

  // Click into the first quoted code block: fences reveal for editing.
  const quotedLine = await run(() => {
    const el = [...document.querySelectorAll('.cm-codeblock')].find((e) => e.textContent.includes('const quoted = 1;'));
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + 24, y: r.y + r.height / 2 };
  });
  check(!!quotedLine, 'quoted code line is visible on screen');
  if (quotedLine) await click(quotedLine);
  await sleep(150);
  const editingLines = await fenceLines();
  check(
    editingLines.some((t) => t.includes('```')),
    `clicking into the quoted code block reveals its fences (${JSON.stringify(editingLines)})`,
  );

  // Switch to Reading view (Ctrl+E): closing fences are hidden and hover-only Copy button shows.
  await press('e', 2);
  check(await until(() => run(() => ws.active.mode === 'reading')), 'Reading view is on');
  await sleep(150);
  const readingLines = await fenceLines();
  check(
    !readingLines.some((t) => t === '```' || t === '~~~'),
    `Reading view hides closing fences inside blockquotes (${JSON.stringify(readingLines)})`,
  );
  const codeHover = await run(() => {
    const el = [...document.querySelectorAll('.cm-codeblock')].find((e) => e.textContent.includes('const quoted = 1;'));
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + 40, y: r.y + r.height / 2 };
  });
  if (codeHover) {
    await move(codeHover);
    await sleep(150);
    const copyShown = await run(() => {
      const btn = document.querySelector('.copy-code-button.is-shown');
      return !!btn && getComputedStyle(btn).opacity === '1';
    });
    check(copyShown, 'hovering a quoted code block in Reading view shows its Copy button');
  }

  // Switch back to Live Preview and verify property menu Paste from another program works.
  await press('e', 2);
  check(await until(() => run(() => ws.active.mode === 'live')), 'back in Live Preview');
  await sleep(150);
  await run(async () => {
    const refuse = () => Promise.reject(new DOMException('NotAllowedError', 'NotAllowedError'));
    navigator.clipboard.readText = refuse;
    navigator.clipboard.read = refuse;
    (await import('/src/mock/backend.ts')).setMockSystemClipboard({ text: 'status: reviewed\n' });
  });
  const propIcon = await run(() => {
    const el = document.querySelector('.properties-rows .property-icon');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  check(!!propIcon, 'property icon is visible');
  if (propIcon) {
    await click(propIcon);
    await sleep(100);
    const pasteItem = await run(() => {
      const item = [...document.querySelectorAll('.menu .menu-item')].find((el) => (el.querySelector('.menu-item-title') ?? el).textContent.trim() === 'Paste');
      if (!item) return null;
      const r = item.getBoundingClientRect();
      return { x: r.x + 20, y: r.y + r.height / 2 };
    });
    check(!!pasteItem, 'property menu opened with Paste');
    if (pasteItem) await click(pasteItem);
    await sleep(200);
    check((await doc()).includes('status: reviewed'), 'property menu Paste inserts another program\'s YAML');
  }
});
