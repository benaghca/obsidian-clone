// The text a PDF's pages paint, read with plain Node (zlib), for tests that check a generated PDF
// holds a note (S1208 SP review r2: no Poppler or other tool needed). It is deliberately narrow:
// it reads what Chromium (Skia) and WebKit (Cairo) write when Grove exports a note, and throws a
// PdfError naming the object for anything outside that, rather than guess (reviews r3 and r4).
// Run it through `pdfTextInChild`, which reads in a child process killed after a deadline, so no
// parser bug can stall a test.
//
// The subset:
// - file: objects in the file body (no object streams); streams unfiltered or FlateDecode, each
//   bounded by a valid /Length (direct, or an indirect object holding the number);
// - pages: each /Type /Page, drawn from its /Contents (a stream, an array of streams, or a
//   reference to such an array) with its own /Resources; /MediaBox its own or its parent's;
// - fonts: a ToUnicode CMap with one code width of 1 or 2 bytes; a code with no mapping fails;
// - content: the text operators, q/Q, cm, colour and graphics-state operators, marked content,
//   path building and painting, and clipping to rectangles (`re` then W or W*). Comments are
//   skipped and literal strings decoded in full (escapes, octal, nesting). XObjects (`Do`), inline
//   images, shadings, Type 3 glyph operators and anything unknown fail as unsupported;
// - painting: a Tj, TJ, ' or " string counts only if the point where it starts lies inside the
//   current clip (the page's MediaBox, narrowed by each rectangle clip), and not in rendering
//   modes 3 or 7 (invisible). Glyph widths are not read, so a string is placed by its start.
// Spacing between strings is not rebuilt: compare with `squash`.
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';

/** Text with ligatures spelled out and every run of whitespace removed: what PDF text is compared by. */
export const squash = (text) => text.normalize('NFKC').replace(/\s+/g, '');

class PdfError extends Error {}
const fail = (message) => { throw new PdfError(message); };

function readObjects(src) {
  const objects = new Map();
  const head = /(\d+)\s+(\d+)\s+obj\b/g;
  const pending = []; // streams whose /Length is an indirect object, read after the first pass
  for (let m; (m = head.exec(src)); ) {
    const id = m[1];
    const start = m.index + m[0].length;
    const endAt = src.indexOf('endobj', start);
    if (endAt < 0) fail(`object ${id} has no endobj`);
    const streamAt = src.slice(start, endAt).search(/\bstream(\r\n|\n|\r)/);
    if (streamAt < 0) {
      objects.set(id, { dict: src.slice(start, endAt), stream: null });
      head.lastIndex = endAt + 6;
      continue;
    }
    const dict = src.slice(start, start + streamAt);
    if (/\/Type\s*\/ObjStm\b/.test(dict)) fail(`object ${id} is an object stream (not supported)`);
    let from = start + streamAt + 6;
    if (src[from] === '\r') from++;
    if (src[from] === '\n') from++;
    const length = /\/Length\s+(\d+)(?:\s+(\d+)\s+R\b)?/.exec(dict);
    if (!length) fail(`object ${id}: stream without /Length`);
    const entry = { id, dict, from, raw: null, stream: null };
    objects.set(id, entry);
    if (length[2] !== undefined) {
      pending.push([entry, length[1]]);
      // The end is known only once the length object is read; skip to this stream's endstream.
      const end = src.indexOf('endstream', from);
      if (end < 0) fail(`object ${id}: stream has no endstream`);
      const next = src.indexOf('endobj', end);
      if (next < 0) fail(`object ${id} has no endobj after its stream`);
      head.lastIndex = next + 6;
    } else {
      head.lastIndex = streamEnd(src, entry, Number(length[1]));
    }
  }
  for (const [entry, ref] of pending) {
    const value = objects.get(ref)?.dict.trim();
    if (!value || !/^\d+$/.test(value)) fail(`object ${entry.id}: /Length ${ref} 0 R is not a number`);
    streamEnd(src, entry, Number(value));
  }
  for (const entry of objects.values()) if (entry.raw) entry.stream = decodeStream(entry);
  return objects;
}

/** Bound a stream by its length, check `endstream` follows, and return where scanning goes on. */
function streamEnd(src, entry, length) {
  const to = entry.from + length;
  if (!Number.isSafeInteger(length) || to > src.length) fail(`object ${entry.id}: /Length ${length} runs past the end of the file`);
  if (!/^\s*endstream/.test(src.slice(to, to + 32))) fail(`object ${entry.id}: no endstream after /Length ${length}`);
  entry.raw = Buffer.from(src.slice(entry.from, to), 'latin1');
  const next = src.indexOf('endobj', to);
  if (next < 0) fail(`object ${entry.id} has no endobj after its stream`);
  return next + 6;
}

function decodeStream({ id, dict, raw }) {
  const filter = /\/Filter\s*(\[[^\]]*\]|\/\w+)/.exec(dict)?.[1];
  if (!filter) return raw.toString('latin1');
  if (!/^(\/FlateDecode|\[\s*\/FlateDecode\s*\])$/.test(filter)) fail(`object ${id}: filter ${filter} is not supported`);
  try {
    return inflateSync(raw).toString('latin1');
  } catch (err) {
    return fail(`object ${id}: stream does not inflate (${err.message})`);
  }
}


/** A ToUnicode CMap: code (lowercase hex) to text, and the code width in hex digits. */
function readCMap(id, cmap) {
  const widths = new Set();
  for (const block of cmap.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) {
    for (const [, lo, hi] of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g)) {
      if (lo.length !== hi.length) fail(`ToUnicode ${id}: codespace <${lo}> <${hi}> mixes widths`);
      widths.add(lo.length);
    }
  }
  if (widths.size !== 1) fail(`ToUnicode ${id}: ${widths.size ? 'mixed code widths' : 'no codespace range'} (not supported)`);
  const width = [...widths][0];
  // One or two bytes: every code and range end then fits in 16 bits, so no range can be huge.
  if (width !== 2 && width !== 4) fail(`ToUnicode ${id}: ${width / 2}-byte codes (not supported)`);
  const code = (hex) => {
    if (hex.length !== width) fail(`ToUnicode ${id}: code <${hex}> is not ${width / 2} byte(s) wide`);
    return parseInt(hex, 16);
  };
  const units = (hex) => {
    if (hex.length % 4 || hex.length > 64) fail(`ToUnicode ${id}: <${hex}> is not UTF-16 text`);
    return Array.from({ length: hex.length / 4 }, (_, i) => parseInt(hex.slice(i * 4, i * 4 + 4), 16));
  };
  const key = (n) => n.toString(16).padStart(width, '0');
  const map = new Map();
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, from, to] of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(key(code(from)), String.fromCharCode(...units(to)));
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, lo, hi, rest] of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(\[[^\]]*\]|<[0-9a-fA-F]+>)/g)) {
      const first = code(lo), last = code(hi);
      if (last < first) fail(`ToUnicode ${id}: range <${lo}> <${hi}> runs backwards`);
      if (rest.startsWith('[')) {
        const list = [...rest.matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => String.fromCharCode(...units(x[1])));
        if (list.length !== last - first + 1) fail(`ToUnicode ${id}: range <${lo}> <${hi}> lists ${list.length} values`);
        list.forEach((text, i) => map.set(key(first + i), text));
      } else {
        const start = units(rest.slice(1, -1));
        const lastUnit = start.at(-1);
        if (lastUnit === undefined || lastUnit + (last - first) > 0xffff) fail(`ToUnicode ${id}: range <${lo}> <${hi}> runs past U+FFFF`);
        for (let n = 0; n <= last - first; n++) map.set(key(first + n), String.fromCharCode(...start.slice(0, -1), lastUnit + n));
      }
    }
  }
  return { map, width };
}

/** Content-stream tokens: numbers, names, strings (as lowercase hex bytes), [ ] << >> and operators. */
function* tokens(src, where) {
  const space = (c) => c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\f' || c === '\0';
  const delimiter = (c) => '()<>[]{}/%'.includes(c);
  const escapes = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (space(c)) { i++; continue; }
    if (c === '%') { while (i < src.length && src[i] !== '\n' && src[i] !== '\r') i++; continue; }
    if (c === '(') {
      let depth = 1, bytes = '';
      for (i++; ; ) {
        if (i >= src.length) fail(`${where}: unterminated string`);
        const ch = src[i++];
        if (ch === '\\') {
          const e = src[i++] ?? fail(`${where}: unterminated string`);
          if (e >= '0' && e <= '7') {
            let octal = e;
            while (octal.length < 3 && src[i] >= '0' && src[i] <= '7') octal += src[i++];
            bytes += String.fromCharCode(parseInt(octal, 8) & 0xff);
          } else if (e === '\r') { if (src[i] === '\n') i++; } else if (e !== '\n') bytes += escapes[e] ?? e;
        } else if (ch === '(') { depth++; bytes += ch; } else if (ch === ')') { if (!--depth) break; bytes += ch; } else bytes += ch;
      }
      yield { string: [...bytes].map((b) => b.charCodeAt(0).toString(16).padStart(2, '0')).join('') };
      continue;
    }
    if (src.startsWith('<<', i) || src.startsWith('>>', i)) { yield { op: src.slice(i, i + 2) }; i += 2; continue; }
    if (c === '<') {
      const end = src.indexOf('>', i);
      const hex = end < 0 ? fail(`${where}: unterminated hex string`) : src.slice(i + 1, end).replace(/\s+/g, '');
      if (!/^[0-9a-fA-F]*$/.test(hex)) fail(`${where}: bad hex string <${hex.slice(0, 20)}>`);
      yield { string: (hex.length % 2 ? `${hex}0` : hex).toLowerCase() };
      i = end + 1;
      continue;
    }
    if (c === '[' || c === ']') { yield { op: c }; i++; continue; }
    let j = i + (c === '/' ? 1 : 0);
    while (j < src.length && !space(src[j]) && !delimiter(src[j])) j++;
    if (j === i) fail(`${where}: unexpected "${c}"`);
    const word = src.slice(i, j);
    i = j;
    if (c === '/') yield { name: word.slice(1) };
    else if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) yield { number: Number(word) };
    else yield { op: word };
  }
}

// Affine matrices [a b c d e f], applied to row vectors as in the PDF spec: `mul(m, n)` is m then n.
const mul = ([a, b, c, d, e, f], [A, B, C, D, E, F]) => [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F];
const IDENTITY = [1, 0, 0, 1, 0, 0];
const IGNORED = new Set(['w', 'J', 'j', 'M', 'd', 'ri', 'i', 'gs', 'g', 'G', 'rg', 'RG', 'k', 'K', 'cs', 'CS', 'sc', 'SC', 'scn', 'SCN', 'BMC', 'BDC', 'EMC', 'MP', 'DP', 'Tc', 'Tw', 'Tz']);
const PAINT = new Set(['f', 'F', 'f*', 'S', 's', 'B', 'B*', 'b', 'b*', 'n']);

/**
 * The text each page paints, in drawing order: `{ pages: string[] }`. Throws a PdfError naming the
 * object for anything outside the subset above, or for a code a font cannot map.
 */
export function pdfText(pdf) {
  const objects = readObjects(pdf.toString('latin1'));
  const get = (id, what) => objects.get(id) ?? fail(`${what}: object ${id} is missing`);
  const deref = (value, what) => {
    const ref = /^\s*(\d+)\s+\d+\s+R\s*$/.exec(value);
    return ref ? get(ref[1], what).dict.trim() : value;
  };
  /** The value of `/key` in `dict`: a reference, an inline << >> dictionary or an array, or null. */
  const entry = (dict, key) => {
    const at = new RegExp(`/${key}(?![A-Za-z])\\s*`).exec(dict);
    if (!at) return null;
    const rest = dict.slice(at.index + at[0].length);
    const ref = /^(\d+\s+\d+\s+R)\b/.exec(rest);
    if (ref) return ref[1];
    const open = rest.startsWith('<<') ? ['<<', '>>'] : rest.startsWith('[') ? ['[', ']'] : null;
    if (!open) return null;
    let depth = 0;
    for (let i = 0; i < rest.length; i++) {
      if (rest.startsWith(open[0], i)) { depth++; i += open[0].length - 1; }
      else if (rest.startsWith(open[1], i)) { depth--; i += open[1].length - 1; if (!depth) return rest.slice(0, i + 1); }
    }
    return fail(`/${key}: unterminated ${open[0]}`);
  };
  const named = (dict, key, what) => {
    const value = entry(dict, key);
    if (!value) return new Map();
    const inner = deref(value, what);
    return new Map([...inner.matchAll(/\/([^\s/<>\[\]()]+)\s+(\d+)\s+\d+\s+R/g)].map(([, name, id]) => [name, id]));
  };
  const fontCache = new Map();
  const fontOf = (id) => {
    if (!fontCache.has(id)) {
      const font = get(id, 'font').dict;
      const unicode = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(font);
      if (!unicode) fail(`font ${id} has no ToUnicode map`);
      const cmap = get(unicode[1], `ToUnicode of font ${id}`).stream ?? fail(`ToUnicode ${unicode[1]} is not a stream`);
      fontCache.set(id, readCMap(unicode[1], cmap));
    }
    return fontCache.get(id);
  };

  const draw = (content, resources, mediaBox, where) => {
    const fonts = named(resources, 'Font', `${where} /Font`);
    let state = { ctm: IDENTITY, clip: mediaBox, font: null, mode: 0, leading: 0, rise: 0 };
    const saved = [];
    let tm = IDENTITY, tlm = IDENTITY, path = [], clipping = false, out = '';
    let operands = [];
    const frames = []; // open [ and << while their operands are collected
    const numbers = (op, count) => {
      const values = operands.slice(-count);
      if (values.length !== count || values.some((v) => typeof v !== 'number')) fail(`${where}: ${op} needs ${count} numbers`);
      return values;
    };
    const last = (op, test, what) => { const v = operands.at(-1); if (v === undefined || !test(v)) fail(`${where}: ${op} needs ${what}`); return v; };
    const isString = (v) => typeof v === 'object' && v !== null && 'string' in v;
    const moveText = (tx, ty) => { tlm = mul([1, 0, 0, 1, tx, ty], tlm); tm = tlm; };
    const inside = ([x, y], [x0, y0, x1, y1]) => x0 < x1 && y0 < y1 && x >= x0 - 0.01 && x <= x1 + 0.01 && y >= y0 - 0.01 && y <= y1 + 0.01;
    const show = (strings) => {
      if (!state.font) fail(`${where}: text before any font is set`);
      if (state.mode === 3 || state.mode === 7) return;
      const [, , c, d, e, f] = mul(tm, state.ctm);
      if (!inside([c * state.rise + e, d * state.rise + f], state.clip)) return;
      for (const hex of strings) {
        for (let i = 0; i < hex.length; i += state.font.width) {
          const code = hex.slice(i, i + state.font.width);
          const text = state.font.map.get(code);
          if (text === undefined) fail(`${where}: code <${code}> has no Unicode mapping`);
          out += text;
        }
      }
    };
    for (const token of tokens(content, where)) {
      if (!('op' in token)) { (frames.at(-1) ?? operands).push('name' in token ? { name: token.name } : 'string' in token ? token : token.number); continue; }
      const op = token.op;
      if (op === '[' || op === '<<') { frames.push([]); continue; }
      if (op === ']' || op === '>>') {
        const items = frames.pop() ?? fail(`${where}: unbalanced ${op}`);
        (frames.at(-1) ?? operands).push(op === ']' ? { array: items } : { dict: items });
        continue;
      }
      if (frames.length) fail(`${where}: operator ${op} inside [ ] or << >>`);
      if (op === 'BT') { tm = tlm = IDENTITY; }
      else if (op === 'ET') out += '\n';
      else if (op === 'Tf') {
        numbers(op, 1);
        const name = operands.at(-2)?.name ?? fail(`${where}: Tf needs a font name`);
        state = { ...state, font: fonts.has(name) ? fontOf(fonts.get(name)) : fail(`${where}: font /${name} is not in its resources`) };
      } else if (op === 'Tr') state = { ...state, mode: numbers(op, 1)[0] };
      else if (op === 'TL') state = { ...state, leading: numbers(op, 1)[0] };
      else if (op === 'Ts') state = { ...state, rise: numbers(op, 1)[0] };
      else if (op === 'Tm') { tm = tlm = numbers(op, 6); }
      else if (op === 'Td') moveText(...numbers(op, 2));
      else if (op === 'TD') { const [tx, ty] = numbers(op, 2); state = { ...state, leading: -ty }; moveText(tx, ty); }
      else if (op === 'T*') moveText(0, -state.leading);
      else if (op === 'Tj') show([last(op, isString, 'a string').string]);
      else if (op === "'") { moveText(0, -state.leading); show([last(op, isString, 'a string').string]); }
      else if (op === '"') { if (operands.slice(-3, -1).filter((v) => typeof v === 'number').length !== 2) fail(`${where}: " needs two numbers and a string`); moveText(0, -state.leading); show([last(op, isString, 'a string').string]); }
      else if (op === 'TJ') show(last(op, (v) => !!v?.array, 'an array').array.filter(isString).map((s) => s.string));
      else if (op === 'q') saved.push(state);
      else if (op === 'Q') state = saved.pop() ?? fail(`${where}: Q without q`);
      else if (op === 'cm') state = { ...state, ctm: mul(numbers(op, 6), state.ctm) };
      else if (op === 're') path.push(numbers(op, 4));
      else if (['m', 'l', 'c', 'v', 'y', 'h'].includes(op)) path.push(null);
      else if (op === 'W' || op === 'W*') clipping = true;
      else if (PAINT.has(op)) {
        if (clipping) {
          // Only a single rectangle is a supported clip; it is mapped to device space, where the
          // current transform must keep it a rectangle (no rotation or skew).
          if (path.length !== 1 || !path[0]) fail(`${where}: a clip that is not one rectangle (not supported)`);
          const [a, b, c, d, e, f] = state.ctm;
          if (Math.abs(b) > 1e-9 || Math.abs(c) > 1e-9) fail(`${where}: a clip under a rotated or skewed transform (not supported)`);
          const [x, y, w, h] = path[0];
          const xs = [x * a + e, (x + w) * a + e], ys = [y * d + f, (y + h) * d + f];
          const [x0, y0, x1, y1] = state.clip;
          state = { ...state, clip: [Math.max(x0, Math.min(...xs)), Math.max(y0, Math.min(...ys)), Math.min(x1, Math.max(...xs)), Math.min(y1, Math.max(...ys))] };
        }
        path = [];
        clipping = false;
      } else if (!IGNORED.has(op)) fail(`${where}: operator ${op} (not supported)`);
      operands = [];
    }
    if (frames.length) fail(`${where}: unterminated [ or <<`);
    return out;
  };

  const pages = [];
  for (const [id, { dict }] of objects) {
    if (!/\/Type\s*\/Page(?![A-Za-z])/.test(dict)) continue;
    const resources = entry(dict, 'Resources');
    if (!resources) fail(`page ${id} has no /Resources of its own (inherited resources are not supported)`);
    const parent = /\/Parent\s+(\d+)\s+\d+\s+R/.exec(dict)?.[1];
    const box = entry(dict, 'MediaBox') ?? (parent ? entry(get(parent, `page ${id} /Parent`).dict, 'MediaBox') : null) ?? fail(`page ${id} has no /MediaBox`);
    const media = deref(box, `page ${id} /MediaBox`).replace(/[[\]]/g, ' ').trim().split(/\s+/).map(Number);
    if (media.length !== 4 || media.some((n) => !Number.isFinite(n))) fail(`page ${id}: bad /MediaBox ${box}`);
    const contents = entry(dict, 'Contents') ?? fail(`page ${id} has no /Contents`);
    // A stream, an array of streams, or a reference to an object that is such an array.
    const list = contents.startsWith('[') ? contents : get(/^(\d+)/.exec(contents)[1], `page ${id} /Contents`).stream === null ? deref(contents, `page ${id} /Contents`) : contents;
    if (list !== contents && !list.startsWith('[')) fail(`page ${id}: /Contents is neither a stream nor an array`);
    const refs = [...list.matchAll(/(\d+)\s+\d+\s+R/g)].map((r) => r[1]);
    const content = refs.map((ref) => get(ref, `page ${id} /Contents`).stream ?? fail(`page ${id}: contents ${ref} is not a stream`)).join('\n');
    pages.push(draw(content, deref(resources, `page ${id} /Resources`), [Math.min(media[0], media[2]), Math.min(media[1], media[3]), Math.max(media[0], media[2]), Math.max(media[1], media[3])], `page ${id}`));
  }
  if (!pages.length) fail('no pages');
  return { pages };
}

/**
 * Run `node ...args` with `input` on stdin; kill it (SIGKILL) if it has not finished after
 * `timeoutMs`. Resolves `{ stdout, stderr, code, timedOut }`; never rejects.
 */
export function runNode(args, input, timeoutMs) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.stdin.on('error', () => {});
    child.on('error', (err) => { clearTimeout(timer); resolve({ stdout, stderr: String(err), code: null, timedOut }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ stdout, stderr, code, timedOut }); });
    child.stdin.end(input);
  });
}

/**
 * `pdfText` in a child process with a hard deadline: resolves `{ pages }`, or rejects with an Error
 * saying why (the reader refused the file, it did not finish in time, or the child failed).
 */
export async function pdfTextInChild(pdf, timeoutMs = 5000) {
  const run = await runNode([fileURLToPath(import.meta.url)], pdf, timeoutMs);
  if (run.timedOut) throw new Error(`the PDF reader did not finish within ${timeoutMs} ms (killed)`);
  let result;
  try { result = JSON.parse(run.stdout); } catch { throw new Error(`the PDF reader failed (exit ${run.code}): ${run.stderr.trim().slice(0, 300)}`); }
  if (result.error) throw new Error(result.error);
  return { pages: result.pages };
}

// As a program: read a PDF on stdin, print `{ pages }` or `{ error }` as JSON.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  let result;
  try { result = pdfText(Buffer.concat(chunks)); } catch (err) { result = { error: err instanceof PdfError ? err.message : `reader error: ${err.message}` }; }
  process.stdout.write(JSON.stringify(result));
}
