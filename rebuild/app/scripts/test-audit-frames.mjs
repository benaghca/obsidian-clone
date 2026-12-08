// The offline audit lets two files create an iframe. A third one must be found.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { FRAME_MAKER, PDF_FRAME_MAKER, strayFrames } from './audit-frames.mjs';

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
