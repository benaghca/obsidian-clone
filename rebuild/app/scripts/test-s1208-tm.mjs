// S1208 TM: rename and move leave wikilinks and embeds alone inside indented code blocks
// and CommonMark HTML blocks (in notes, canvas text cards, and drawing text elements),
// while updating real links outside those blocks (aliases, headings, blocks, shortest paths).
// Real clicks, right-clicks, hover, drag-and-drop and typing in headless Chromium.
import { withBrowser, sleep } from './browser.mjs';

await withBrowser(async ({ send, run, press, chord, click, move, check }) => {
  const until = async (test, tries = 80) => {
    for (let i = 0; i < tries; i++) {
      if (await test()) return true;
      await sleep(50);
    }
    return false;
  };
  const type = async (text) => {
    for (const c of text) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', key: c, text: c, unmodifiedText: c });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: c });
      await sleep(15);
    }
  };
  const read = (path) => run(async (path) => {
    const { api } = await import('/src/api.ts');
    return api.readNote(path).catch(() => null);
  }, path);
  const row = (path) => run((path) => {
    const el = document.querySelector(`.nav-files-container [data-path="${path}"]`);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.x + 30, y: r.y + r.height / 2 };
  }, path);
  const menu = async (title) => {
    const at = await run((title) => {
      const item = [...document.querySelectorAll('.menu .menu-item')].find((el) => (el.querySelector('.menu-item-title') ?? el).textContent.trim() === title);
      if (!item) return null;
      const r = item.getBoundingClientRect();
      return { x: r.x + Math.min(24, r.width / 2), y: r.y + r.height / 2 };
    }, title);
    check(!!at, `menu has ${title}`);
    if (at) await click(at);
  };
  const button = async (title) => {
    const at = await run((title) => {
      const item = [...document.querySelectorAll('.modal button')].find((el) => el.textContent.trim() === title);
      if (!item) return null;
      const r = item.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }, title);
    check(!!at, `dialog has ${title}`);
    if (at) await click(at);
  };

  const noteText = [
    '---',
    'related:',
    '    - "[[Target]]"',
    'html: "<div>"',
    'code: "```"',
    '---',
    'See [[Target#Part|alias]] and ![[Target#^blk]] and [md](Target.md#Part)',
    '',
    '    [[Target]] ![[Target]] [md](Target.md)',
    '\t[[Target#^blk]]',
    '',
    'Para',
    '    [[Target]]',
    '',
    '- item',
    '',
    '      [[Target]]',
    '     [[Target]]',
    '',
    '- fence',
    '    ```',
    '    [[Target]]',
    '    ```',
    '',
    '>     [[Target]]',
    '>    [[Target]]',
    '',
    '> Introduction',
    '>',
    '>\t  [[Target]]',
    '>\t [[Target]]',
    '',
    '> QuoteGap',
    '>',
    '    > [[Target]]',
    '[[Target]]',
    '',
    '    [[Renamed]] ![[Renamed]] [md](Renamed.md)',
    '',
    '> MoveCheck',
    '>',
    '>\t  [[Renamed]]',
    '',
    '> MoveGap',
    '>',
    '    > [[Renamed]]',
    '',
    '<div>',
    '[[Renamed]]',
    '</div>',
    '',
    '<pre>',
    '[[Target]]',
    '</pre>',
    '<!-- [[Target]] -->',
    '<!--',
    '![[Target]]',
    '-->',
    '<div>',
    '[[Target]]',
    '</div>',
    '',
    '<div>',
    '',
    '[[Target]]',
    '',
    '</div>',
    '',
    '<span class="note">',
    '[[Target]]',
    '</span>',
    '',
    'Para2',
    '<span>',
    '[[Target]]',
    '</span>',
    '',
    'Inline <span>[[Target]]</span>',
  ].join('\n');

  const cardText = [
    '    [[Target]]',
    '    [[Renamed]]',
    '- item',
    '',
    '      ![[Target]]',
    '> Introduction',
    '>',
    '>\t  [[Target]]',
    '>\t [[Target|q]]',
    '',
    '> QuoteGap',
    '>',
    '    > [[Target]]',
    '[[Target|gap]]',
    '',
    '> MoveCheck',
    '>',
    '>\t  [[Renamed]]',
    '',
    '> MoveGap',
    '>',
    '    > [[Renamed]]',
    '<div>',
    '[[Target#Part|a]]',
    '[[Renamed]]',
    '</div>',
    '',
    '<!-- [[Target]] -->',
    'live [[Target#Part|shown]] ![[Target#^blk]]',
  ].join('\n');

  const canvas = JSON.stringify({
    nodes: [
      { id: 't', type: 'text', text: cardText, x: 20, y: 20, width: 340, height: 240 },
      { id: 'f', type: 'file', file: 'TM/Target.md', x: 400, y: 20, width: 200, height: 80 },
    ],
    edges: [],
  }, null, 2);

  const drawText = [
    '    [[Target]]',
    '    [[Renamed]]',
    '> Introduction',
    '>',
    '>\t  [[Target]]',
    '>\t [[Target|q]]',
    '',
    '> QuoteGap',
    '>',
    '    > [[Target]]',
    '[[Target|gap]]',
    '',
    '> MoveCheck',
    '>',
    '>\t  [[Renamed]]',
    '',
    '> MoveGap',
    '>',
    '    > [[Renamed]]',
    '<pre>',
    '![[Target]]',
    '![[Renamed]]',
    '</pre>',
    '[[Target|card]]',
  ].join('\n');
  const drawing = JSON.stringify({
    type: 'excalidraw', version: 2, source: 'grove',
    elements: [
      { id: 't', type: 'text', x: 10, y: 10, width: 180, height: 80, text: drawText, originalText: drawText, fontSize: 20, fontFamily: 1 },
    ],
    appState: { viewBackgroundColor: '#ffffff' }, files: {},
  });

  const codeOnly = [
    '    [[OnlyCode]]',
    '',
    '<div>',
    '![[OnlyCode]]',
    '</div>',
    '',
    '<!-- [[OnlyCode]] -->',
  ].join('\n');

  await run(async (files) => {
    const { api } = await import('/src/api.ts');
    await api.createFolder('TM');
    await api.createFolder('TM/Archive');
    for (const [path, text] of Object.entries(files)) await api.createNote(path, text);
    await ws.vault.refreshFiles();
    await ws.vault.refreshLinks();
    settings.set('app.json', 'alwaysUpdateLinks', false);
    settings.set('app.json', 'newLinkFormat', 'shortest');
  }, {
    'TM/Target.md': '# Target\n\n## Part\n\nBody ^blk\n',
    'TM/OnlyCode.md': '# OnlyCode\n',
    'TM/CodeOnly.md': codeOnly,
    'TM/Notes.md': noteText,
    'TM/Board.canvas': canvas,
    'TM/Sketch.excalidraw': drawing,
  });

  // Expand TM folder.
  const folder = await row('TM');
  check(!!folder, 'TM folder is visible in file tree');
  if (folder) await click(folder);
  await sleep(150);

  // 1. Renaming a note mentioned ONLY in indented code / HTML blocks asks no question and changes nothing.
  let at = await row('TM/OnlyCode.md');
  check(!!at, 'OnlyCode is in the file list');
  if (at) {
    await move(at);
    await click(at, 'right');
  }
  await sleep(50);
  await menu('Rename...');
  check(await until(() => run(() => document.activeElement?.isContentEditable === true)), 'OnlyCode is ready to rename');
  await chord('a');
  await type('OnlyCode2');
  await press('Enter');
  check(await until(async () => (await read('TM/OnlyCode2.md')) !== null), 'OnlyCode renamed to OnlyCode2');
  await sleep(200);
  check(await run(() => !document.querySelector('.modal')), 'no link-update dialog for code/HTML-only mentions');
  check((await read('TM/CodeOnly.md')) === codeOnly, 'CodeOnly.md stayed byte-identical');

  // 2. Open the note, canvas and drawing, then rename Target -> Renamed and accept.
  await run(() => ws.open('TM/Notes.md'));
  await run(() => ws.open('TM/Board.canvas', { where: 'right' }));
  await run(() => ws.open('TM/Sketch.excalidraw', { where: 'right' }));
  check(await until(() => run(() => !!document.querySelector('[data-node-id="t"]') && !!document.querySelector('.drawing-view'))), 'note, canvas and drawing are open');

  at = await row('TM/Target.md');
  check(!!at, 'Target is in the file list');
  if (at) {
    await move(at);
    await click(at, 'right');
  }
  await sleep(50);
  await menu('Rename...');
  check(await until(() => run(() => document.activeElement?.isContentEditable === true)), 'Target is ready to rename');
  await chord('a');
  await type('Renamed');
  await press('Enter');

  // Count:
  // Notes.md: 1 (frontmatter) + 3 (See line) + 1 (Para 4sp) + 1 (list 5sp) + 1 (quote 4sp) + 1 (quote tab+1sp) + 1 (QuoteGap tail) + 1 (div blank) + 1 (Para2 span) + 1 (Inline span) = 12
  // Board.canvas: 4 (quote tab+1sp + QuoteGap tail + live [[Target#Part|shown]] and ![[Target#^blk]])
  // Sketch.excalidraw: 6 (text + originalText: quote tab+1sp + QuoteGap tail + live [[Target|card]])
  // Total = 22 links in 3 files.
  const asked = await until(() => run(() => document.querySelector('.modal-content')?.textContent?.includes('Update ')));
  const question = await run(() => document.querySelector('.modal-content')?.textContent ?? '');
  check(asked && question.includes('Update 22 links in 3 files'), `dialog counts only live links outside indented code and HTML blocks (${question})`);
  await button('Update');

  const expectedNote = [
    '---',
    'related:',
    '    - "[[Renamed]]"',
    'html: "<div>"',
    'code: "```"',
    '---',
    'See [[Renamed#Part|alias]] and ![[Renamed#^blk]] and [md](Renamed.md#Part)',
    '',
    '    [[Target]] ![[Target]] [md](Target.md)',
    '\t[[Target#^blk]]',
    '',
    'Para',
    '    [[Renamed]]',
    '',
    '- item',
    '',
    '      [[Target]]',
    '     [[Renamed]]',
    '',
    '- fence',
    '    ```',
    '    [[Target]]',
    '    ```',
    '',
    '>     [[Target]]',
    '>    [[Renamed]]',
    '',
    '> Introduction',
    '>',
    '>\t  [[Target]]',
    '>\t [[Renamed]]',
    '',
    '> QuoteGap',
    '>',
    '    > [[Target]]',
    '[[Renamed]]',
    '',
    '    [[Renamed]] ![[Renamed]] [md](Renamed.md)',
    '',
    '> MoveCheck',
    '>',
    '>\t  [[Renamed]]',
    '',
    '> MoveGap',
    '>',
    '    > [[Renamed]]',
    '',
    '<div>',
    '[[Renamed]]',
    '</div>',
    '',
    '<pre>',
    '[[Target]]',
    '</pre>',
    '<!-- [[Target]] -->',
    '<!--',
    '![[Target]]',
    '-->',
    '<div>',
    '[[Target]]',
    '</div>',
    '',
    '<div>',
    '',
    '[[Renamed]]',
    '',
    '</div>',
    '',
    '<span class="note">',
    '[[Target]]',
    '</span>',
    '',
    'Para2',
    '<span>',
    '[[Renamed]]',
    '</span>',
    '',
    'Inline <span>[[Renamed]]</span>',
  ].join('\n');

  check(await until(async () => (await read('TM/Notes.md')) === expectedNote, 100), `Notes.md kept indented code and HTML blocks and updated real links (${await read('TM/Notes.md')})`);

  const expectedCard = cardText
    .replace('>\t [[Target|q]]', '>\t [[Renamed|q]]')
    .replace('[[Target|gap]]', '[[Renamed|gap]]')
    .replace('live [[Target#Part|shown]] ![[Target#^blk]]', 'live [[Renamed#Part|shown]] ![[Renamed#^blk]]');
  check(await until(async () => {
    const raw = await read('TM/Board.canvas');
    if (!raw) return false;
    const data = JSON.parse(raw);
    return data.nodes.find((n) => n.id === 't').text === expectedCard && data.nodes.find((n) => n.id === 'f').file === 'TM/Renamed.md';
  }, 100), `Board.canvas kept indented code and HTML blocks and updated live links (${await read('TM/Board.canvas')})`);

  const expectedDraw = drawText
    .replace('>\t [[Target|q]]', '>\t [[Renamed|q]]')
    .replace('[[Target|gap]]', '[[Renamed|gap]]')
    .replace('[[Target|card]]', '[[Renamed|card]]');
  check(await until(async () => {
    const raw = await read('TM/Sketch.excalidraw');
    if (!raw) return false;
    const el = JSON.parse(raw).elements[0];
    return el.text === expectedDraw && el.originalText === expectedDraw;
  }, 100), `Sketch.excalidraw kept indented code and HTML blocks and updated live links (${await read('TM/Sketch.excalidraw')})`);

  // 3. Drag TM/Renamed.md into TM/Archive (relative link format to force path rewrite on move).
  // Protected references to Renamed exist in indented code, blockquote-tab continuations, and HTML
  // blocks across Notes.md, Board.canvas, and Sketch.excalidraw and must remain untouched on move.
  await run(() => {
    settings.set('app.json', 'newLinkFormat', 'relative');
    settings.set('app.json', 'alwaysUpdateLinks', true);
  });
  const src = await row('TM/Renamed.md');
  const dst = await row('TM/Archive');
  check(!!src && !!dst, 'Renamed and Archive are visible for drag move');
  if (src && dst) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: src.x, y: src.y, button: 'left', buttons: 1, clickCount: 1 });
    for (let step = 1; step <= 6; step++) {
      await send('Input.dispatchMouseEvent', {
        type: 'mouseMoved',
        x: src.x + ((dst.x - src.x) * step) / 6,
        y: src.y + ((dst.y - src.y) * step) / 6,
        button: 'left',
        buttons: 1,
      });
      await sleep(20);
    }
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: dst.x, y: dst.y, button: 'left', buttons: 0, clickCount: 1 });
  }
  check(await until(async () => (await read('TM/Archive/Renamed.md')) !== null, 100), 'Renamed moved into TM/Archive via drag');
  check(await until(async () => {
    const text = await read('TM/Notes.md');
    return text?.includes('See [[Archive/Renamed#Part|alias]] and ![[Archive/Renamed#^blk]] and [md](Archive/Renamed.md#Part)')
      && text.includes('>\t  [[Target]]\n>\t [[Archive/Renamed]]')
      && text.includes('    [[Renamed]] ![[Renamed]] [md](Renamed.md)')
      && text.includes('> MoveCheck\n>\n>\t  [[Renamed]]')
      && text.includes('> MoveGap\n>\n    > [[Renamed]]')
      && text.includes('> QuoteGap\n>\n    > [[Target]]\n[[Archive/Renamed]]')
      && text.includes('<div>\n[[Renamed]]\n</div>')
      && text.includes('<div>\n\n[[Archive/Renamed]]\n\n</div>');
  }, 100), `move updated relative links in Notes.md and preserved protected Renamed links (${await read('TM/Notes.md')})`);
  check(await until(async () => {
    const raw = await read('TM/Board.canvas');
    if (!raw) return false;
    const data = JSON.parse(raw);
    const text = data.nodes.find((n) => n.id === 't')?.text ?? '';
    return data.nodes.find((n) => n.id === 'f')?.file === 'TM/Archive/Renamed.md'
      && text.includes('    [[Renamed]]')
      && text.includes('>\t  [[Target]]\n>\t [[Archive/Renamed|q]]')
      && text.includes('> MoveCheck\n>\n>\t  [[Renamed]]')
      && text.includes('> MoveGap\n>\n    > [[Renamed]]')
      && text.includes('> QuoteGap\n>\n    > [[Target]]\n[[Archive/Renamed|gap]]')
      && text.includes('<div>\n[[Target#Part|a]]\n[[Renamed]]\n</div>')
      && text.includes('live [[Archive/Renamed#Part|shown]] ![[Archive/Renamed#^blk]]');
  }, 100), `move updated live links in Board.canvas and preserved protected Renamed links (${await read('TM/Board.canvas')})`);
  check(await until(async () => {
    const raw = await read('TM/Sketch.excalidraw');
    if (!raw) return false;
    const el = JSON.parse(raw).elements[0];
    const ok = (s) => s.includes('    [[Renamed]]')
      && s.includes('>\t  [[Target]]\n>\t [[Archive/Renamed|q]]')
      && s.includes('> MoveCheck\n>\n>\t  [[Renamed]]')
      && s.includes('> MoveGap\n>\n    > [[Renamed]]')
      && s.includes('> QuoteGap\n>\n    > [[Target]]\n[[Archive/Renamed|gap]]')
      && s.includes('<pre>\n![[Target]]\n![[Renamed]]\n</pre>')
      && s.includes('[[Archive/Renamed|card]]');
    return ok(el.text) && ok(el.originalText);
  }, 100), `move updated live links in Sketch.excalidraw and preserved protected Renamed links (${await read('TM/Sketch.excalidraw')})`);
});
