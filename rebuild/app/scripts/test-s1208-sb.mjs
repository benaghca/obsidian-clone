// S1208 SB: fixes from the fourth real-app day, with native pointer and key input against the
// mock vault.
// - A click on a heading in the outline, or on a [[Note#Heading]] link, puts that heading at the top
//   of the view (as Obsidian does), and the outline then marks that heading as the current section
//   (it marks the section at the top edge, so a centred heading left the one above it marked).
// - Ctrl+H with the caret in the find field opens the replace row and moves the caret into it.
// - The replace row reads like the find row: its field has the same box, and its buttons say
//   "Replace" and "Replace all" in the normal text colour (they were lowercase in the button's
//   default colour, dark on the dark theme).
import { withBrowser, sleep } from './browser.mjs';

const section = (n) => `## Section ${n}\n\n${Array.from({ length: 12 }, (_, i) => `- Point ${n}.${i + 1}: some words about the topic.`).join('\n')}\n`;
const LONG = `# SB long\n\n${Array.from({ length: 40 }, (_, i) => section(i + 1)).join('\n')}`;

await withBrowser(async ({ send, run, press, chord, click, move, point, check, open }) => {
  const wait = async (fn, ms = 4000) => { for (let t = 0; t < ms; t += 50) { if (await fn()) return true; await sleep(50); } return false; };
  // How far a heading's text sits below the top of the scrolled note, and the outline's marked row.
  const where = (heading) => run((heading) => {
    const view = ws.view;
    const pos = view.state.doc.toString().indexOf(`## ${heading}\n`);
    const scroller = view.dom.closest('.view-content') ?? view.scrollDOM;
    const top = view.coordsAtPos(pos)?.top ?? NaN;
    return {
      offset: Math.round(top - scroller.getBoundingClientRect().top),
      height: Math.round(scroller.clientHeight),
      marked: document.querySelector('.outline-item.is-active .tree-item-inner')?.textContent ?? '',
      caret: view.state.selection.main.head === pos,
    };
  }, heading);

  // ---- outline click
  await open('SB long.md', LONG, 300);
  await run(() => grove.run('outline:open'));
  check(await wait(() => run(() => document.querySelectorAll('.outline-item').length === 41)), 'the outline lists the note and its 40 sections');
  const row = await run(() => {
    const el = [...document.querySelectorAll('.outline-item')].find((r) => r.textContent === 'Section 20');
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await move(row);
  await click(row);
  await sleep(400);
  let at = await where('Section 20');
  check(at.caret, 'a click on "Section 20" in the outline puts the caret on that heading');
  check(at.offset >= 0 && at.offset < 40, `the heading lands at the top of the view, not the middle (${at.offset}px below the top of ${at.height}px)`);
  check(at.marked === 'Section 20', `the outline marks the clicked heading as the current section (${at.marked})`);

  // ---- a [[Note#Heading]] link from another note
  await open('SB links.md', 'Go to [[SB long#Section 25]] now.\n', 300);
  const link = await run(() => {
    const el = [...document.querySelectorAll('.cm-content .cm-hmd-internal-link, .cm-content a, .cm-content [class*="link"]')].find((e) => e.textContent.includes('Section 25'));
    const r = el.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  });
  await move(link);
  await click(link);
  check(await wait(() => run(() => ws.active.path === 'SB long.md')), 'a click on the link opens the note');
  await sleep(400);
  at = await where('Section 25');
  check(at.caret, 'the caret is on the linked heading');
  check(at.offset >= 0 && at.offset < 40, `a link to a heading puts it at the top of the view (${at.offset}px below the top of ${at.height}px)`);
  check(at.marked === 'Section 25', `the outline marks the linked heading (${at.marked})`);

  // ---- a jump to a heading in the note already shown (the glide path)
  await run(() => ws.openLink('#Section 33'));
  await sleep(600);
  at = await where('Section 33');
  check(at.offset >= 0 && at.offset < 40, `a heading link within the note glides the heading to the top (${at.offset}px)`);

  // ---- find, then Ctrl+H from the find field
  await open('SB replace.md', '# Replace\n\nalpha beta alpha gamma alpha\n', 300);
  await chord('f');
  await sleep(150);
  check(await run(() => document.activeElement?.getAttribute('name') === 'search'), 'Ctrl+F puts the caret in the find field');
  await send('Input.insertText', { text: 'alpha' });
  await sleep(150);
  await chord('h');
  await sleep(200);
  const opened = await run(() => ({
    replacing: document.querySelector('.cm-search')?.classList.contains('is-replacing'),
    focus: document.activeElement?.getAttribute('name'),
    expanded: document.querySelector('.cm-search [name=toggle-replace]')?.getAttribute('aria-expanded'),
    doc: ws.view.state.doc.toString(),
  }));
  check(opened.replacing && opened.expanded === 'true', 'Ctrl+H from the find field opens the replace row');
  check(opened.focus === 'replace', `and moves the caret into the replace field (${opened.focus})`);
  check(opened.doc === '# Replace\n\nalpha beta alpha gamma alpha\n', 'and types nothing into the note');

  const looks = await run(() => {
    const field = document.querySelector('.cm-search input[name=replace]');
    const box = field.parentElement;
    const find = document.querySelector('.cm-search input[name=search]');
    const buttons = [...document.querySelectorAll('.cm-search-replace button')];
    const rect = (el) => el.getBoundingClientRect();
    return {
      boxed: box.classList.contains('cm-search-input'),
      border: getComputedStyle(box).borderTopWidth,
      findBorder: getComputedStyle(find.parentElement).borderTopWidth,
      widthMatch: Math.abs(rect(box).height - rect(find.parentElement).height) < 1.5,
      labels: buttons.map((b) => b.textContent),
      colors: buttons.map((b) => getComputedStyle(b).color),
      text: getComputedStyle(find).color,
      visible: buttons.every((b) => rect(b).width > 30 && rect(b).height > 16),
    };
  });
  check(looks.boxed && looks.border === looks.findBorder && looks.border !== '0px' && looks.widthMatch, `the replace field has the find field's box (${looks.border} vs ${looks.findBorder})`);
  check(looks.labels.join('|') === 'Replace|Replace all', `the replace buttons say "Replace" and "Replace all" (${looks.labels.join('|')})`);
  check(looks.colors.every((c) => c === looks.text) && looks.visible, `the replace buttons are in the normal text colour (${looks.colors.join(', ')} vs ${looks.text})`);

  await send('Input.insertText', { text: 'omega' });
  await sleep(100);
  await click(await point('.cm-search [name=replaceAll]'));
  await sleep(150);
  check(await run(() => ws.view.state.doc.toString() === '# Replace\n\nomega beta omega gamma omega\n'), 'Replace all still replaces every match');
  await press('Escape');
});
