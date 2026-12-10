// Measure Live Preview and Reading view side by side: every block's top and height in the
// note (one row per source line that starts a block), from the top of the pane's scroll.
// Light and dark, with screenshots. Usage: node scripts/measure-reading.mjs <out-dir>
// Writes <out-dir>/measure.json and <out-dir>/{live,reading}-{light,dark}.png (a 3400px-tall window, whole note).
import { writeFile, mkdir } from 'node:fs/promises';
import { withBrowser, sleep } from './browser.mjs';
import { SPECIMEN } from './reading-specimen.mjs';

const out = process.argv[2] ?? 'node_modules/.measure-reading';
await mkdir(out, { recursive: true });


const blocks = () => run(() => {
  const scroller = document.querySelector('.workspace-leaf.mod-active .view-content') ?? ws.view.scrollDOM.closest('.view-content');
  const sTop = scroller.getBoundingClientRect().top - scroller.scrollTop;
  const rows = [];
  const title = document.querySelector('.workspace-tabs.mod-active .inline-title');
  if (title) { const r = title.getBoundingClientRect(); rows.push({ kind: 'inline-title', text: title.textContent, top: r.top - sTop, height: r.height }); }
  const props = ws.view.dom.querySelector('.metadata-container');
  if (props) { const r = props.getBoundingClientRect(); rows.push({ kind: 'properties', text: '', top: r.top - sTop, height: r.height }); }
  // One row per source line that starts a block (widgets covering several lines are one row).
  const seen = new Set();
  for (let n = 1; n <= ws.view.state.doc.lines; n++) {
    const line = ws.view.state.doc.line(n);
    const dom = ws.view.domAtPos(line.from).node;
    const el = (dom.nodeType === 1 ? dom : dom.parentElement)?.closest('.cm-content > *');
    if (!el || seen.has(el)) continue;
    seen.add(el);
    const r = el.getBoundingClientRect();
    const cls = [...el.classList].filter(c => c !== 'cm-line' && c !== 'cm-activeLine').join('.') || (line.text ? el.tagName.toLowerCase() : 'blank');
    const s = getComputedStyle(el);
    rows.push({ line: n, kind: cls, text: line.text.slice(0, 28), top: Math.round((r.top - sTop) * 10) / 10, height: Math.round(r.height * 10) / 10, pt: s.paddingTop, mt: s.marginTop, fs: s.fontSize, lh: s.lineHeight });
  }
  const footnotes = ws.view.dom.querySelector('.cm-footnotes');
  if (footnotes) { const r = footnotes.getBoundingClientRect(); rows.push({ kind: 'footnotes', text: '', top: r.top - sTop, height: r.height }); }
  return { rows, docHeight: ws.view.contentDOM.getBoundingClientRect().height, width: ws.view.contentDOM.getBoundingClientRect().width };
});
let run;

await withBrowser(async (h) => {
  run = h.run;
  const { open, shot, chord, click } = h;
  await open('Spacing.md', SPECIMEN, 400);
  const result = {};
  for (const theme of ['light', 'dark']) {
    await run(t => { document.body.classList.remove('theme-light', 'theme-dark'); document.body.classList.add('theme-' + t); document.documentElement.classList.remove('theme-light', 'theme-dark'); document.documentElement.classList.add('theme-' + t); }, theme);
    for (const mode of ['live', 'reading']) {
      await run(m => { ws.setMode(m); ws.view.contentDOM.blur(); }, mode);
      await run(() => { ws.view.scrollDOM.closest('.view-content').scrollTop = 0; });
      await sleep(400);
      result[`${mode}-${theme}`] = await blocks();
      await shot(`${mode}-${theme}`);
    }
  }
  await run(() => { ws.setMode('live'); });
  await writeFile(`${out}/measure.json`, JSON.stringify(result, null, 1));
  const L = result['live-light'].rows, R = result['reading-light'].rows;
  console.log('line'.padEnd(5), 'kind'.padEnd(34), 'text'.padEnd(30), 'LP top/h'.padEnd(14), 'RV top/h');
  const key = row => row.line ?? row.kind;
  for (const l of L) {
    const r = R.find(x => key(x) === key(l));
    console.log(String(l.line ?? '').padEnd(5), String(l.kind).slice(0, 34).padEnd(34), String(l.text).padEnd(30), `${l.top}/${l.height}`.padEnd(14), r ? `${r.top}/${r.height}` : '-');
  }
  console.log('doc height', result['live-light'].docHeight, result['reading-light'].docHeight);
}, { height: 3400, screenshots: out });
