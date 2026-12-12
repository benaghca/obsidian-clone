// The text a PDF shows, read with plain Node (zlib), for tests that check a generated PDF holds a
// note (S1208 SP review r2: no Poppler or other tool needed). It knows only what Chromium (Skia)
// and Cairo write: Flate-compressed content streams, fonts with a ToUnicode CMap, and text in
// Tj/TJ strings. Glyphs are mapped per font, through the page's resources. Spacing between
// strings is not rebuilt, so compare text with the whitespace removed (see `squash`).
import { inflateSync } from 'node:zlib';

/** Text with every run of whitespace removed: what PDF text is compared by. */
export const squash = (text) => text.normalize('NFKC').replace(/\s+/g, '');

function readObjects(src) {
  const objects = new Map();
  const head = /(\d+)\s+\d+\s+obj\b/g;
  for (let m; (m = head.exec(src)); ) {
    const start = m.index + m[0].length;
    const streamAt = src.indexOf('stream', start);
    const endAt = src.indexOf('endobj', start);
    if (endAt < 0) break;
    if (streamAt < 0 || streamAt > endAt) {
      objects.set(m[1], { dict: src.slice(start, endAt), stream: null });
      head.lastIndex = endAt;
      continue;
    }
    const dict = src.slice(start, streamAt);
    let from = streamAt + 6;
    if (src[from] === '\r') from++;
    if (src[from] === '\n') from++;
    const direct = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
    const to = direct ? from + Number(direct[1]) : src.indexOf('endstream', from);
    let bytes = Buffer.from(src.slice(from, to), 'latin1');
    if (/\/FlateDecode/.test(dict)) {
      try { bytes = inflateSync(bytes); } catch { bytes = Buffer.alloc(0); }
    }
    objects.set(m[1], { dict, stream: bytes.toString('latin1') });
    head.lastIndex = src.indexOf('endobj', to) + 6;
  }
  return objects;
}

/** A ToUnicode CMap: code (hex string) to text, and the code width in hex digits. */
function readCMap(cmap) {
  const map = new Map();
  let width = 4;
  const hexText = (hex) => {
    let text = '';
    for (let i = 0; i + 4 <= hex.length; i += 4) text += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    return text;
  };
  for (const block of cmap.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, from, to] of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]*)>/g)) {
      width = from.length;
      map.set(from.toLowerCase(), hexText(to));
    }
  }
  for (const block of cmap.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, lo, hi, rest] of block[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*(\[[^\]]*\]|<[0-9a-fA-F]+>)/g)) {
      width = lo.length;
      const first = parseInt(lo, 16), last = parseInt(hi, 16);
      const list = rest.startsWith('[') ? [...rest.matchAll(/<([0-9a-fA-F]*)>/g)].map((x) => hexText(x[1])) : null;
      const base = list ? 0 : parseInt(rest.slice(1, -1), 16);
      for (let code = first; code <= last && code - first < 65536; code++) {
        const key = code.toString(16).padStart(lo.length, '0');
        map.set(key, list ? list[code - first] ?? '' : String.fromCharCode(base + code - first));
      }
    }
  }
  return { map, width };
}

/** The text of every page of `pdf` (a Buffer), in content order. */
export function pdfText(pdf) {
  const objects = readObjects(pdf.toString('latin1'));
  const deref = (value) => {
    const ref = /^\s*(\d+)\s+\d+\s+R\s*$/.exec(value ?? '');
    return ref ? objects.get(ref[1])?.dict ?? '' : value ?? '';
  };
  // Font name (as content streams use it) to its ToUnicode map, from every /Font resource dict.
  const fonts = new Map();
  const fontDicts = [];
  for (const { dict } of objects.values()) {
    for (const m of dict.matchAll(/\/Font\s*(<<[^>]*>>|\d+\s+\d+\s+R)/g)) fontDicts.push(m[1].startsWith('<<') ? m[1] : deref(m[1]));
  }
  for (const dict of fontDicts) {
    for (const [, name, id] of dict.matchAll(/\/([^\s/<>\[\]()]+)\s+(\d+)\s+\d+\s+R/g)) {
      const font = objects.get(id)?.dict ?? '';
      const unicode = /\/ToUnicode\s+(\d+)\s+\d+\s+R/.exec(font);
      const cmap = unicode && objects.get(unicode[1])?.stream;
      if (cmap) fonts.set(name, readCMap(cmap));
    }
  }
  const decode = (font, hex) => {
    if (!font) return '';
    let text = '';
    for (let i = 0; i + font.width <= hex.length; i += font.width) text += font.map.get(hex.slice(i, i + font.width).toLowerCase()) ?? '';
    return text;
  };
  const literalHex = (literal) => [...literal.replace(/\\([()\\])/g, '$1')].map((c) => c.charCodeAt(0).toString(16).padStart(2, '0')).join('');
  let out = '';
  for (const { dict, stream } of objects.values()) {
    if (!stream || /\/Subtype\s*\/(Image|Type1C|CIDFontType0C|OpenType)|\/Length1|CMapName/.test(dict) || !/\bBT\b/.test(stream)) continue;
    let font = null;
    for (const m of stream.matchAll(/\/([^\s/<>\[\]()]+)\s+[-\d.]+\s+Tf|\[((?:[^\]\\]|\\.)*)\]\s*TJ|<([0-9a-fA-F\s]*)>\s*Tj|\(((?:[^()\\]|\\.)*)\)\s*Tj|\bET\b/g)) {
      if (m[1]) font = fonts.get(m[1]) ?? null;
      else if (m[2] !== undefined) {
        for (const part of m[2].matchAll(/<([0-9a-fA-F\s]*)>|\(((?:[^()\\]|\\.)*)\)/g)) out += decode(font, part[1] !== undefined ? part[1].replace(/\s+/g, '') : literalHex(part[2]));
      } else if (m[3] !== undefined) out += decode(font, m[3].replace(/\s+/g, ''));
      else if (m[4] !== undefined) out += decode(font, literalHex(m[4]));
      else out += '\n';
    }
  }
  return out;
}
