// The text a PDF's pages draw, read with plain Node (zlib), for tests that check a generated PDF
// holds a note (S1208 SP review r2: no Poppler or other tool needed). It reads only what Chromium
// (Skia) and Cairo write for a plain note, and refuses anything else with an error rather than
// guess (review r3):
// - objects in the file body (no object streams), Flate or unfiltered streams, every stream
//   bounded by a valid /Length (direct, or an indirect object holding the number);
// - each page's /Contents, drawn with the page's own /Resources, and form XObjects it draws
//   with `Do` (with the form's resources);
// - fonts with a ToUnicode CMap; a code with no mapping is an error;
// - text in Tj, TJ, ' and " strings, except in rendering modes 3 and 7 (drawn invisibly).
// Spacing between strings is not rebuilt: compare with `squash`.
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
  const map = new Map();
  const widths = new Set();
  const hexText = (hex) => {
    let text = '';
    for (let i = 0; i + 4 <= hex.length; i += 4) text += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    return text;
  };
  for (const block of cmap.matchAll(/begincodespacerange([\s\S]*?)endcodespacerange/g)) {
    for (const [, lo] of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<[0-9a-fA-F]+>/g)) widths.add(lo.length);
  }
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, from, to] of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) map.set(from.toLowerCase(), hexText(to));
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, lo, hi, rest] of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(\[[^\]]*\]|<[0-9a-fA-F]+>)/g)) {
      const first = parseInt(lo, 16), last = parseInt(hi, 16);
      if (last < first || last - first > 0xffff) fail(`ToUnicode ${id}: bad range <${lo}> <${hi}>`);
      const list = rest.startsWith('[') ? [...rest.matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => hexText(x[1])) : null;
      const base = list ? 0 : parseInt(rest.slice(1, -1), 16);
      for (let code = first; code <= last; code++) {
        map.set(code.toString(16).padStart(lo.length, '0'), list ? list[code - first] ?? '' : String.fromCharCode(base + code - first));
      }
    }
  }
  if (widths.size !== 1) fail(`ToUnicode ${id}: ${widths.size ? 'mixed code widths' : 'no codespace range'} (not supported)`);
  return { map, width: [...widths][0] };
}

/**
 * The text each page draws, in drawing order: `{ pages: string[] }`. Throws an Error naming the
 * object for anything outside what this reader supports, or for a code a font cannot map.
 */
export function pdfText(pdf) {
  const objects = readObjects(pdf.toString('latin1'));
  const get = (id, what) => objects.get(id) ?? fail(`${what}: object ${id} is missing`);
  const deref = (value, what) => {
    const ref = /^\s*(\d+)\s+\d+\s+R\s*$/.exec(value);
    return ref ? get(ref[1], what).dict : value;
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
  const literalHex = (literal) => [...literal.replace(/\\([()\\])/g, '$1')].map((c) => {
    if (c.charCodeAt(0) > 0xff) fail('a literal string holds a character above 0xFF');
    return c.charCodeAt(0).toString(16).padStart(2, '0');
  }).join('');
  const strings = (operand) => [...operand.matchAll(/<([0-9a-fA-F\s]*)>|\(((?:[^()\\]|\\.)*)\)/g)].map((s) => (s[1] !== undefined ? s[1].replace(/\s+/g, '') : literalHex(s[2])));
  const op = /\/([^\s/<>\[\]()]+)\s+[-\d.]+\s+Tf|(\d)\s+Tr\b|\/([^\s/<>\[\]()]+)\s+Do\b|\[((?:[^\]\\]|\\.)*)\]\s*TJ|(<[0-9a-fA-F\s]*>|\((?:[^()\\]|\\.)*\))\s*(?:Tj|'|[-\d.]+\s+[-\d.]+\s*")|\bq\b|\bQ\b|\bET\b/g;

  const draw = (content, resources, depth, where) => {
    if (depth > 8) fail(`${where}: forms nested too deep`);
    const fonts = named(resources, 'Font', `${where} /Font`);
    const forms = named(resources, 'XObject', `${where} /XObject`);
    let font = null, mode = 0, out = '';
    const saved = [];
    for (const m of content.matchAll(op)) {
      if (m[1]) font = fonts.has(m[1]) ? fontOf(fonts.get(m[1])) : fail(`${where}: font /${m[1]} is not in its resources`);
      else if (m[2]) mode = Number(m[2]);
      else if (m[3]) {
        const id = forms.get(m[3]) ?? fail(`${where}: XObject /${m[3]} is not in its resources`);
        const form = get(id, `XObject /${m[3]}`);
        if (/\/Subtype\s*\/Form\b/.test(form.dict)) {
          const own = entry(form.dict, 'Resources');
          out += draw(form.stream ?? '', own ? deref(own, `form ${id} /Resources`) : resources, depth + 1, `form ${id}`);
        }
      } else if (m[4] !== undefined || m[5] !== undefined) {
        if (mode === 3 || mode === 7) continue;
        if (!font) fail(`${where}: text before any font is set`);
        for (const hex of strings(m[4] ?? m[5])) {
          for (let i = 0; i < hex.length; i += font.width) {
            const code = hex.slice(i, i + font.width).toLowerCase();
            const text = font.map.get(code);
            if (text === undefined) fail(`${where}: code <${code}> has no Unicode mapping`);
            out += text;
          }
        }
      } else if (m[0] === 'q') saved.push([font, mode]);
      else if (m[0] === 'Q') [font, mode] = saved.pop() ?? [font, mode];
      else out += '\n';
    }
    return out;
  };

  const pages = [];
  for (const [id, { dict }] of objects) {
    if (!/\/Type\s*\/Page(?![A-Za-z])/.test(dict)) continue;
    const resources = entry(dict, 'Resources');
    if (!resources) fail(`page ${id} has no /Resources of its own (inherited resources are not supported)`);
    const contents = entry(dict, 'Contents') ?? fail(`page ${id} has no /Contents`);
    const refs = [...deref(contents, `page ${id} /Contents`) === contents && contents.startsWith('[') ? contents.matchAll(/(\d+)\s+\d+\s+R/g) : contents.matchAll(/^(\d+)\s+\d+\s+R/g)].map((r) => r[1]);
    const content = refs.map((ref) => get(ref, `page ${id} /Contents`).stream ?? fail(`page ${id}: contents ${ref} is not a stream`)).join('\n');
    pages.push(draw(content, deref(resources, `page ${id} /Resources`), 0, `page ${id}`));
  }
  if (!pages.length) fail('no pages');
  return { pages };
}
