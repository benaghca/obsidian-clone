// S1208 SR: an eighth real-app day's fixes, with real keys and pointer moves against the in-memory
// mock vault.
//
// 1. End on a line whose embed is drawn after its source (`![[Note]]` with the caret on the line)
//    jumped the caret near the top of the note, and the next keys were typed there. Home and End
//    now stay on the caret's line.
// 2. In Reading view, a link that scrolls under a still pointer (PageDown with the pointer resting
//    over the note) opened its page preview, because the engine sends a move at the same spot after
//    a scroll. Only a real move opens one now.
// 3. An app shortcut (Ctrl+O) pressed with the pointer resting on a link opened that link's preview
//    behind the quick switcher: its Ctrl started the preview, and the shortcut's key, taken and
//    stopped by the window's command handler, never reached the listener that cancels it.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, key, press, chord, check }) => {
  await run(async () => {
    const { api } = await import('/src/api.ts');
    await api.createNote('Other.md', '# Other\n\nOne.\n\nTwo.\n\nThree.\n\nFour.\n');
    const plain = (from, n) => Array.from({ length: n }, (_, i) => `Plain line ${from + i} with nothing to open.`).join('\n\n');
    await api.createNote('Paging.md', `${plain(1, 40)}\n\n[[Other]] is the one link.\n\n${plain(41, 40)}\n`);
    await api.createNote('Embeds.md', 'intro\n');
    await api.createNote('Shortcut.md', 'Rest on [[Other]] here.\n\nThe caret waits on this line.\n');
    await ws.vault.refreshFiles(); await ws.vault.refreshLinks();
  });

  // ---- 1. Home and End on an embed line
  await run(async () => { await ws.open('Embeds.md'); ws.setMode('live'); });
  await sleep(300);
  const state = () => run(() => {
    const d = ws.view.state.doc.toString(), { anchor, head } = ws.view.state.selection.main;
    if (anchor === head) return d.slice(0, head) + '|' + d.slice(head);
    const [a, b] = [Math.min(anchor, head), Math.max(anchor, head)];
    return d.slice(0, a) + '[' + d.slice(a, b) + ']' + d.slice(b);
  });
  // Setup only: the note as if it changed on disk, and the caret where `at` says. The rest is keys.
  const reset = async (text, at) => {
    await run((text, at) => {
      ws.view.dispatch({ changes: { from: 0, to: ws.view.state.doc.length, insert: text }, selection: { anchor: at }, userEvent: 'external' });
      ws.view.focus();
    }, text, at);
    await sleep(400);
  };
  const type = async text => {
    for (const ch of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: ch, text: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      await sleep(15);
    }
    await sleep(150);
  };
  const drawn = () => run(() => !!document.querySelector('.cm-content .internal-embed .markdown-embed-content, .cm-content .internal-embed'));

  for (const [where, text] of [['in the middle of the note', 'intro\n![[Other]]\nafter'], ['as the note\'s last line', 'intro\n![[Other]]']]) {
    const end = text.indexOf(']]') + 2, start = text.indexOf('!');
    await reset(text, end);
    const shown = await drawn();
    await press('End');
    await type('X');
    let got = await state();
    check(shown && got === text.slice(0, end) + 'X|' + text.slice(end), `End at the end of an embed line ${where}, with its embed drawn, keeps the caret there, and typing lands at the line's end (${JSON.stringify(got)})`);
    await reset(text, end);
    await press('Home');
    await type('Y');
    got = await state();
    check(got === text.slice(0, start) + 'Y|' + text.slice(start), `Home from the end of that line goes to its start (${JSON.stringify(got)})`);
    await reset(text, start);
    await press('End', 8);
    got = await state();
    check(got === text.slice(0, start) + '[' + text.slice(start, end) + ']' + text.slice(end), `Shift+End from its start selects exactly the line (${JSON.stringify(got)})`);
  }
  // ArrowDown from the line above stops on the embed's line (its source shows); the next one goes on.
  await reset('intro\n![[Other]]\nafter', 2);
  await press('ArrowDown');
  const onEmbed = await state();
  const sourceShown = await run(() => [...document.querySelectorAll('.cm-content .cm-line')].some((l) => l.textContent.includes('![[Other]]')));
  await press('ArrowDown');
  const below = await state();
  check(onEmbed === 'intro\n![|[Other]]\nafter' && sourceShown && below.startsWith('intro\n![[Other]]\n') && below.includes('|'), `ArrowDown from the line above an embed stops on the embed's line with its source shown, and the next ArrowDown goes on (${JSON.stringify({ onEmbed, sourceShown, below })})`);
  // An ordinary line is left to CodeMirror, as before.
  const plainText = 'intro\n![[Other]]\nafter line';
  await reset(plainText, plainText.indexOf('after') + 2);
  await press('End');
  const plainEnd = await state();
  check(plainEnd === plainText + '|', `End on a plain line goes to its end (${JSON.stringify(plainEnd)})`);

  // ---- 2. Reading view: a link scrolled under a still pointer opens no preview
  await run(async () => { await ws.open('Paging.md'); ws.setMode('reading'); });
  await sleep(500);
  const popovers = () => run(() => document.querySelectorAll('.hover-popover').length);
  const link = () => run(() => {
    const r = document.querySelector('.cm-content [data-href="Other"]')?.getBoundingClientRect();
    return r ? { left: r.left, top: r.top, width: r.width, height: r.height } : null;
  });
  const at = { x: Math.round((await run(() => document.querySelector('.cm-content').getBoundingClientRect().left)) + 12), y: 420 };
  // The pointer rests on plain text: nothing to preview.
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x, y: at.y });
  await sleep(600);
  const before = await popovers();
  // The note scrolls (as PageDown scrolls it) until the link is under the pointer, which stays still.
  await run(async y => {
    // The element that scrolls the note on screen, found as readingPage.ts finds it.
    let scroller = [...document.querySelectorAll('.cm-content')].find((el) => el.getClientRects().length && el.textContent.includes('Plain line 1 with'));
    while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 1 && /^(auto|scroll)$/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
    // Down the note until the link is drawn, then exactly under the pointer.
    for (let i = 0; i < 60; i++) {
      const r = document.querySelector('.cm-content [data-href="Other"]')?.getBoundingClientRect();
      if (r && Math.abs(r.top + r.height / 2 - y) < 2) break;
      scroller.scrollTop += r ? r.top + r.height / 2 - y : 400;
      await new Promise(requestAnimationFrame); await new Promise(requestAnimationFrame);
    }
  }, at.y);
  await sleep(150);
  const under = await run(({ x, y }) => !!document.elementFromPoint(x, y)?.closest('[data-href="Other"]'), at);
  // The move the engine sends after a scroll, at the same spot (WebKitGTK sends one; the real app
  // opened the preview from it).
  await run(({ x, y }) => {
    const target = document.elementFromPoint(x, y);
    target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, composed: true, clientX: x, clientY: y, pointerType: 'mouse', isPrimary: true }));
  }, at);
  await sleep(700);
  const afterScroll = await popovers();
  check(before === 0 && under && afterScroll === 0, `a link scrolled under a still pointer in Reading view opens no page preview (${JSON.stringify({ before, under, afterScroll, link: await link() })})`);
  // A real move onto the link still opens it.
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: at.x + 3, y: at.y });
  await sleep(700);
  const moved = await popovers();
  check(moved === 1, `moving the pointer on that link opens its preview (${moved})`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 990 });
  await press('Escape');
  await sleep(300);

  // ---- 3. A shortcut pressed with the pointer resting on a link
  await run(async () => { await ws.open('Shortcut.md'); ws.setMode('live'); ws.view.dispatch({ selection: { anchor: ws.view.state.doc.length - 2 } }); ws.view.focus(); });
  await sleep(400);
  const onLink = await run(() => {
    const r = document.querySelector('.cm-content .cm-wikilink, .cm-content [data-href="Other"]')?.getBoundingClientRect();
    return r ? { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) } : null;
  });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: onLink.x - 2, y: onLink.y });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: onLink.x, y: onLink.y });
  await sleep(600);
  const resting = await popovers();
  await chord('o');
  await sleep(800);
  const withSwitcher = await run(() => ({ switcher: !!document.querySelector('.prompt'), popovers: document.querySelectorAll('.hover-popover').length }));
  check(resting === 0 && withSwitcher.switcher && withSwitcher.popovers === 0, `Ctrl+O with the pointer resting on a link opens the quick switcher and no page preview (${JSON.stringify({ resting, ...withSwitcher })})`);
  await press('Escape');
  await sleep(300);
  // Ctrl alone on a still pointer still previews the link, as before.
  await key('Control', 2);
  await sleep(700);
  const ctrlAlone = await popovers();
  await key('Control', 0, 'keyUp');
  check(ctrlAlone === 1, `Ctrl alone with the pointer resting on the link still opens its preview (${ctrlAlone})`);
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 990 });
  await press('Escape');
});
