// Wikilinks inside a canvas text card or a drawing text element. The file stays
// byte for byte apart from the link text: the string is spliced, not rewritten
// with JSON.stringify of the whole document. Free of the DOM.

import { type KeptFiles, type LinkMoves, type LinkSpan, type LinkStyle, rewriteLinks } from "./internal";

export type MarkdownChange = (markdown: string, spans?: LinkSpan[]) => string;
/** A board or drawing change. `markdown` rewrites one text field the same way the file splice does. */
export type SurfaceChange = ((text: string) => string | null) & { markdown?: MarkdownChange };

interface RawField { start: number; end: number; raw: string }

/** Where each decoded character sits in a JSON string's raw contents (the bytes between the quotes). */
function jsonMap(raw: string): number[] {
  const map: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    map.push(i);
    if (raw[i] !== "\\") continue;
    i += raw[i + 1] === "u" ? 5 : 1;
  }
  map.push(raw.length);
  return map;
}

/** `raw` with each span replaced by its JSON-escaped text. Spans are indexes into the decoded string. */
function spliceSpans(raw: string, decoded: string, spans: readonly LinkSpan[]): string | null {
  const map = jsonMap(raw);
  if (map.length !== decoded.length + 1) return null;
  let out = raw;
  for (const span of [...spans].sort((a, b) => b.at - a.at)) {
    const from = map[span.at], to = map[span.end];
    if (from === undefined || to === undefined || from > to) return null;
    out = out.slice(0, from) + JSON.stringify(span.text).slice(1, -1) + out.slice(to);
  }
  return out;
}

/**
 * String fields of objects in the top-level `arrayKey` array whose `type` `want` accepts.
 * Indexes point into `source`, between the quotes. A broken file throws, as `JSON.parse` does.
 */
function textFields(source: string, arrayKey: "nodes" | "elements", want: (type: string, key: string) => boolean): RawField[] {
  const bom = source.startsWith("\uFEFF") ? 1 : 0;
  const data = JSON.parse(source.slice(bom));
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  const fields: RawField[] = [];
  let i = bom;
  const space = () => { while (i < source.length && " \t\n\r".includes(source[i])) i++; };
  const string = () => { const start = i++; while (source[i] !== '"') i += source[i] === "\\" ? 2 : 1; i++; return start; };
  const value = (role: "root" | "list" | "item" | "other"): void => {
    space();
    const c = source[i];
    if (c === "{") {
      i++;
      let type = "";
      const strings: { key: string; start: number; end: number }[] = [];
      for (space(); source[i] !== "}"; space()) {
        if (source[i] === ",") { i++; space(); }
        const keyStart = string();
        const key = JSON.parse(source.slice(keyStart, i)) as string;
        space(); i++; space();
        const at = i;
        value(role === "root" && key === arrayKey ? "list" : "other");
        if (role === "item" && source[at] === '"') {
          if (key === "type") type = JSON.parse(source.slice(at, i)) as string;
          else strings.push({ key, start: at + 1, end: i - 1 });
        }
      }
      i++;
      if (role === "item") for (const field of strings) if (want(type, field.key)) fields.push({ start: field.start, end: field.end, raw: source.slice(field.start, field.end) });
    } else if (c === "[") {
      i++;
      for (space(); source[i] !== "]"; space()) {
        if (source[i] === ",") { i++; continue; }
        value(role === "list" ? "item" : "other");
      }
      i++;
    } else if (c === '"') string();
    else while (i < source.length && !",}] \t\n\r".includes(source[i])) i++;
  };
  value("root");
  return fields;
}

function rewriteFields(source: string, fields: readonly RawField[], rewrite: (markdown: string, spans: LinkSpan[]) => { text: string; count: number }): { text: string; count: number } | null {
  const pieces: { start: number; end: number; text: string; count: number }[] = [];
  for (const field of fields) {
    let decoded: string;
    try { decoded = JSON.parse(`"${field.raw}"`) as string; } catch { return null; }
    const spans: LinkSpan[] = [];
    const result = rewrite(decoded, spans);
    if (!result.count) continue;
    const raw = spliceSpans(field.raw, decoded, spans);
    if (raw === null || raw === field.raw) continue;
    pieces.push({ start: field.start, end: field.end, text: raw, count: result.count });
  }
  if (!pieces.length) return null;
  let out = source, count = 0;
  for (const piece of pieces.reverse()) {
    out = out.slice(0, piece.start) + piece.text + out.slice(piece.end);
    count += piece.count;
  }
  return { text: out, count };
}

const canvasWant = (type: string, key: string) => type === "text" && key === "text";
const drawingWant = (type: string, key: string) => type === "text" && (key === "text" || key === "originalText");

// A bracket or parenthesis can be a JSON Unicode escape. Decode those candidates before deciding.
const mayHaveLinks = (source: string) => source.includes("[[") || source.includes("](") || /\\u00(?:5[bBdD]|28)/.test(source);

/** Canvas text cards with their links rewritten, or null when none change or the board cannot be read. */
export function rewriteCanvasLinks(source: string, rewrite: (markdown: string, spans: LinkSpan[]) => { text: string; count: number }): { text: string; count: number } | null {
  if (!mayHaveLinks(source)) return null;
  try { return rewriteFields(source, textFields(source, "nodes", canvasWant), rewrite); } catch { return null; }
}

/** Drawing text elements (`text` and `originalText`) with their links rewritten, or null when none change. */
export function rewriteDrawingLinks(source: string, rewrite: (markdown: string, spans: LinkSpan[]) => { text: string; count: number }): { text: string; count: number } | null {
  if (!mayHaveLinks(source)) return null;
  try { return rewriteFields(source, textFields(source, "elements", drawingWant), rewrite); } catch { return null; }
}

/**
 * The change a rename applies to one canvas or drawing: the same link rules a note uses, closed
 * over the paths as they are now. `markdown` rewrites one card or element on its own.
 */
export function surfaceChange(kind: "canvas" | "drawing", from: string, fromAfter: string, moves: readonly LinkMoves[], style: LinkStyle, keep: KeptFiles | undefined): SurfaceChange {
  const run = (markdown: string, spans?: LinkSpan[]) => rewriteLinks(markdown, from, moves, style, fromAfter, undefined, keep, spans);
  const apply = kind === "canvas" ? rewriteCanvasLinks : rewriteDrawingLinks;
  const change = ((text: string) => {
    const result = apply(text, (markdown, spans) => run(markdown, spans));
    return result ? result.text : null;
  }) as SurfaceChange;
  change.markdown = (markdown, spans) => run(markdown, spans).text;
  return change;
}
