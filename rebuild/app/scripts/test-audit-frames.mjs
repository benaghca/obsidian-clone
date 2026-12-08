// The offline audit lets two files create an iframe. A third one must be found.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { FRAME_MAKER, PDF_FRAME_MAKER, pdfFrameProblems, strayFrames } from './audit-frames.mjs';

const frame = 'const f = document.createElement("iframe");';
const src = path => ({ file: path, text: readFileSync(new URL(`../${path}`, import.meta.url), 'utf8') });

test('the two makers are allowed', () => {
  assert.deepEqual(strayFrames([{ file: FRAME_MAKER, text: frame }, { file: PDF_FRAME_MAKER, text: frame }]), []);
});

test('the real sources have no stray frame', () => {
  assert.deepEqual(strayFrames(['src/editor/embeds.ts', 'src/shell/pane.ts', FRAME_MAKER, PDF_FRAME_MAKER].map(src)), []);
});

for (const [name, text] of [
  ['createElement', frame],
  ['createElement with a template string', 'document.createElement(`iframe`)'],
  ['markup', 'el.innerHTML = "<iframe src=x></iframe>";'],
  ['h()', 'h("iframe", { src })'],
]) {
  test(`a third file that makes a frame with ${name} fails`, () => {
    const found = strayFrames([{ file: PDF_FRAME_MAKER, text: frame }, { file: 'src/editor/embeds.ts', text }, { file: 'src/other.ts', text: 'export {};' }]);
    assert.equal(found.length, 1);
    assert.match(found[0], /^src\/editor\/embeds\.ts: makes an iframe/);
  });
}

// The PDF module is exempt from the stray scan, so its own check must hold the line.
const pdf = readFileSync(new URL(`../${PDF_FRAME_MAKER}`, import.meta.url), 'utf8');
const withExtra = extra => pdf.replace(/\n$/, '') + `\n${extra}\n`;

test('the real PDF frame module passes its own check', () => {
  assert.deepEqual(pdfFrameProblems(pdf), []);
});

for (const [name, extra] of [
  ['a second createElement', 'export const second = () => document.createElement("iframe");'],
  ['iframe markup', 'export const markup = (el: HTMLElement) => { el.innerHTML = "<iframe></iframe>"; };'],
  ['h()', 'export const viaH = () => h("iframe", { src: "https://example.com" });'],
  ['a second src assignment', 'export const again = (frame: HTMLIFrameElement, url: string) => { frame.src = url; };'],
  ['setAttribute src', 'export const attr = (frame: HTMLIFrameElement, url: string) => frame.setAttribute("src", url);'],
  ['setAttribute SRC', 'export const attr = (frame: HTMLIFrameElement, url: string) => frame.setAttribute("SRC", url);'],
  ['setAttribute SrcDoc', 'export const attr = (frame: HTMLIFrameElement) => frame.setAttribute("SrcDoc", "<p>x</p>");'],
  ['setAttribute ALLOW', 'export const attr = (frame: HTMLIFrameElement) => frame.setAttribute("ALLOW", "camera");'],
  ['setAttribute with a computed name', 'export const attr = (frame: HTMLIFrameElement, name: string, url: string) => frame.setAttribute(name, url);'],
  ['setAttributeNS', 'export const attr = (frame: HTMLIFrameElement, url: string) => frame.setAttributeNS(null, "SRC", url);'],
  ['a bracket src write', 'export const br = (frame: HTMLIFrameElement, url: string) => { frame["src"] = url; };'],
  ['a single-quoted bracket srcdoc write', "export const br = (frame: HTMLIFrameElement) => { frame['srcdoc'] = 'x'; };"],
  ['a computed-key write', 'export const br = (frame: HTMLIFrameElement, key: string, url: string) => { (frame as any)[key] = url; };'],
  ['an allow property write', 'export const al = (frame: HTMLIFrameElement) => { frame.allow = "camera"; };'],
  ['Object.assign', 'export const bulk = (frame: HTMLIFrameElement, url: string) => Object.assign(frame, { src: url });'],
  ['srcdoc', 'export const doc = (frame: HTMLIFrameElement) => { frame.srcdoc = "<p>x</p>"; };'],
]) {
  test(`an extra frame in the PDF module via ${name} fails`, () => {
    assert.ok(pdfFrameProblems(withExtra(extra)).length > 0);
  });
}

test('an extra frame in a comment of the PDF module is not code', () => {
  assert.deepEqual(pdfFrameProblems(withExtra('// h("iframe") and <iframe> are not allowed here')), []);
});

test('the PDF module must assign the URL that passed the blob: check', () => {
  const other = pdf.replace('frame.src = url;', 'frame.src = "https://example.com/";');
  assert.ok(pdfFrameProblems(other).length > 0);
  const unchecked = pdf.replace(/if \(!url\.startsWith\("blob:"\)\) throw [^;]*;\n\s*/, '');
  assert.ok(pdfFrameProblems(unchecked).length > 0);
  const wrongVar = pdf.replace('showPdf(frame: HTMLIFrameElement, url: string) {', 'showPdf(frame: HTMLIFrameElement, url: string, raw = url) {').replace('frame.src = url;', 'frame.src = raw;');
  assert.ok(pdfFrameProblems(wrongVar).length > 0);
  const noThrow = pdf.replace(/throw new Error\([^)]*\);/, 'console.warn("x");');
  assert.ok(pdfFrameProblems(noThrow).length > 0);
});
