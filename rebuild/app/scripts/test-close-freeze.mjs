// S1208 RA review r8: what a closing window takes while it waits for its native destruction.
// Headless Chromium against the Vite dev server and the mock vault, with real pointer, key and
// IME events through CDP. The page freezes as a close does just before its last check for unsaved
// work, then input arrives, as it can until the native window is gone.
//
//   node scripts/test-close-freeze.mjs [drag|hotkey|ime]   (all three when none is named)
import { withBrowser, sleep } from './browser.mjs';

const only = process.argv[2];
const want = (name) => !only || only === name;

await withBrowser(async ({ run, send, move, point, check, chord, double, press }) => {
  // The close's freeze. Before review r8 it was main.ts's freezeForClose: the note editors'
  // freeze and quitFlush's blockInput(window), added after the command registry's listener.
  // `verify.sh old` runs this file on that code, so the old freeze is rebuilt here from its parts.
  const freeze = () => run(async () => {
    const close = await import('/src/quitFlush.ts');
    if (close.freezeForClose) { window.__thaw = close.freezeForClose(); return; }
    const thawNotes = ws.editors.freeze();
    const unblock = close.blockInput(window);
    window.__thaw = () => { unblock(); thawNotes(); };
  });
  const thaw = () => run(() => { window.__thaw?.(); window.__thaw = undefined; });
  const board = (name) => run(async (name) => {
    const { api } = await import('/src/api.ts');
    return JSON.parse(await api.readNote(name));
  }, name);
  const pending = () => run(async () => {
    const { canvasesPending } = await import('/src/canvas/pending.ts');
    return canvasesPending();
  });
  const press1 = (p) => send('Input.dispatchMouseEvent', { type: 'mousePressed', ...p, button: 'left', buttons: 1, clickCount: 1 });
  const release = (p) => send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...p, button: 'left', clickCount: 1 });
  const glide = async (from, to, steps) => {
    for (let i = 1; i <= steps; i++) {
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + (to.x - from.x) * i / steps, y: from.y + (to.y - from.y) * i / steps, buttons: 1 });
      await sleep(20);
    }
  };

  if (want('drag')) {
    // The review's case: the canvas toolbar's text-card button is being dragged when the close
    // freezes; the button is released over the board after that. Before, the drag's own window
    // pointerup listener finished it, added the card and queued a save after the last check.
    await run(async () => {
      const { api } = await import('/src/api.ts');
      await api.createNote('Close drag.canvas', '{"nodes":[],"edges":[]}');
      await ws.vault.refreshFiles();
      ws.closeTabs([...ws.layout.tabs()]);
      await ws.open('Close drag.canvas');
    });
    await sleep(400);
    const button = '.canvas-card-menu [aria-label="Drag to add card"]';
    const from = await point(button), drop = { x: 900, y: 560 }, half = { x: (from.x + drop.x) / 2, y: (from.y + drop.y) / 2 };
    await move(from);
    await press1(from);
    await glide(from, half, 5);
    await freeze();
    await glide(half, drop, 5);
    await release(drop);
    await sleep(450);
    const cards = await run(() => document.querySelectorAll('.canvas-node').length);
    check(cards === 0 && !(await pending()) && (await board('Close drag.canvas')).nodes.length === 0,
      'a toolbar drag released while the window closes adds no card');
    await thaw();
    // Called off: the toolbar works as before.
    await move(from);
    await press1(from);
    await glide(from, drop, 10);
    await release(drop);
    await press('Escape');
    await sleep(450);
    check((await board('Close drag.canvas')).nodes.length === 1, 'after the close is called off, a toolbar drag adds its card again');
  }

  if (want('hotkey')) {
    // Ctrl+= is the zoom-in command, which writes appearance.json. The command registry's capture
    // listener on window was added at startup, before the close's blocker, so it ran first.
    await run(async () => {
      ws.closeTabs([...ws.layout.tabs()]);
      const { api } = await import('/src/api.ts');
      await api.createNote('Close keys.md', 'Some text');
      await ws.vault.refreshFiles();
      await ws.open('Close keys.md');
    });
    await sleep(300);
    const zoom = () => run(async () => {
      const { settings } = await import('/src/settings/store.ts');
      return { level: settings.get('appearance.json').zoomLevel, unsaved: settings.hasUnsaved() };
    });
    await sleep(600); // let any startup settings write finish
    const before = await zoom();
    await freeze();
    await chord('=');
    await sleep(100);
    const during = await zoom();
    check(during.level === before.level && !during.unsaved, 'a zoom chord pressed while the window closes changes no setting');
    await thaw();
    await chord('=');
    await sleep(100);
    check((await zoom()).level === before.level + 0.5, 'after the close is called off, the zoom chord works again');
    await chord('0');
    await sleep(600);
  }

  if (want('ime')) {
    // A composition open in a canvas card's editor when the close freezes. Before, the composition
    // stayed open through the freeze and its commit, which a cancelled beforeinput does not stop,
    // reached the card after the last check.
    await run(async () => {
      ws.closeTabs([...ws.layout.tabs()]);
      const { api } = await import('/src/api.ts');
      await api.createNote('Close ime.canvas', JSON.stringify({ nodes: [{ id: 'c1', type: 'text', text: 'Card', x: 0, y: 0, width: 250, height: 120 }], edges: [] }));
      await ws.vault.refreshFiles();
      await ws.open('Close ime.canvas');
    });
    await sleep(400);
    await double('[data-node-id="c1"]');
    await sleep(150);
    await press('End');
    await send('Input.imeSetComposition', { text: 'あい', selectionStart: 2, selectionEnd: 2 });
    await sleep(100);
    await freeze();
    await send('Input.insertText', { text: 'う' });
    await sleep(450);
    const text = (await board('Close ime.canvas')).nodes[0].text;
    check(!text.includes('う'), `text committed after the window started closing reaches no card (${JSON.stringify(text)})`);
    check(text.includes('あい') && !(await pending()), `the composition open at the close is committed and saved before the last check (${JSON.stringify(text)})`);
    await thaw();
  }
});
