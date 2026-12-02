// Markdown footnotes, the way Obsidian numbers them. Named references
// [^id] share one number in the order they first appear, once a
// [^id]: definition exists anywhere in the note. Inline ^[text]
// footnotes are each their own number. A reference with no definition
// stays as typed. Definitions are blocks (continuation lines indented
// at least two spaces); the first definition of a label wins.
//
// Fenced code, indented code, inline code (including a span that crosses
// lines), math, and %%comments%% are left alone, so a marker there is not
// a footnote. The scan is the whole note only when an edit can change
// that structure. Any other keystroke maps the positions it already found,
// or rereads just the footnote body it landed in.

import type { BlockContext, Line, MarkdownConfig } from "@lezer/markdown";
import { parser as markdownParser } from "@lezer/markdown";
import type { ChangeSet, Text } from "@codemirror/state";

/** A named reference or an inline footnote, in document order. */
export interface FootnoteRef {
  from: number;
  to: number;
  /** Empty for an inline footnote. */
  label: string;
  /** Inline markdown. Empty for a named reference. */
  body: string;
  /** 1-based rendered number. 0: a named reference with no definition. */
  n: number;
  /** Which occurrence of this number this is (0-based), for the back-link. */
  ordinal: number;
}

/** One `[^label]:` block. `to` includes the trailing line break so Reading view can drop the line. */
export interface FootnoteDef {
  label: string;
  from: number;
  to: number;
  contentTo: number;
  labelFrom: number;
  labelTo: number;
  /** Where the definition body starts (after the colon and its separating space). */
  bodyFrom: number;
  body: string;
  duplicate: boolean;
}

/** A row of the Reading-view list, in number order. */
export interface FootnoteNote {
  n: number;
  label: string;
  body: string;
  /** Live Preview puts the caret here: the definition body, or just inside an inline footnote. */
  jump: number;
  refs: number[];
}

/** A marker that sat inside code, math, a comment, or frontmatter. Kept so deleting that mask scans again. */
export interface FootnoteMask {
  from: number;
  to: number;
}

export interface FootnoteIndex {
  refs: FootnoteRef[];
  defs: FootnoteDef[];
  notes: FootnoteNote[];
  byLabel: Map<string, FootnoteDef>;
  /** False when the note has no footnote marker and no masked candidate: later plain edits skip the scan. */
  hot: boolean;
  /** Marker-shaped ranges that were not footnotes because code, math, a comment, or frontmatter covered them. */
  masked: FootnoteMask[];
  /** Numbers and bodies, built once per index so a decoration pass does not walk the notes again. */
  sig: string;
}

/** How many full scans have run (tests watch this; mapping an edit does not increment it). */
export let footnoteScans = 0;

const EMPTY_MAP = new Map<string, FootnoteDef>();
export const EMPTY_FOOTNOTES: FootnoteIndex = {
  refs: [],
  defs: [],
  notes: [],
  byLabel: EMPTY_MAP,
  hot: false,
  masked: [],
  sig: "",
};

const DEF_RE = /^( {0,3})\[\^([^\s\]]+)\]:[ \t]*(.*)$/;

interface DefMatch {
  label: string;
  body: string;
  labelFrom: number;
  labelTo: number;
  bodyFrom: number;
}

/** A top-level `[^label]:` line, or null. The label range includes the colon. The label cannot contain a space or `]`. */
export function matchDef(line: string): DefMatch | null {
  const m = DEF_RE.exec(line);
  if (!m || escaped(line, m[1].length)) return null;
  const labelFrom = m[1].length;
  const markerTo = labelFrom + m[2].length + 3; // [^label]
  const labelTo = markerTo + 1; // the colon
  let bodyFrom = labelTo;
  while (bodyFrom < line.length && (line[bodyFrom] === " " || line[bodyFrom] === "\t")) bodyFrom++;
  return { label: m[2], body: m[3], labelFrom, labelTo, bodyFrom };
}

/** What a line after a definition is. A new definition is never a continuation of the previous one. */
export function classifyContinuation(line: string): "cont" | "blank" | "stop" {
  if (line.trim() === "") return "blank";
  if (matchDef(line)) return "stop";
  if (line.startsWith("\t") || /^ {2,}/.test(line)) return "cont";
  return "stop";
}

function escaped(line: string, at: number) {
  let n = 0;
  while (at - n > 0 && line[at - n - 1] === "\\") n++;
  return n % 2 === 1;
}

function stripCont(line: string) {
  if (line.startsWith("\t")) return line.slice(1);
  let i = 0;
  while (i < 4 && line[i] === " ") i++;
  return line.slice(i);
}

interface SrcLine {
  text: string;
  from: number;
  to: number;
  /** Start of the next line, or the document length: the line break belongs to this line. */
  next: number;
}

interface ProtectSpan {
  from: number;
  to: number;
  /** Indented code is not code on a definition's continuation line. */
  kind: "code" | "indent" | "math";
}

function needsProtect(text: string) {
  if (text.includes("`") || text.includes("~") || text.includes("$")) return true;
  return /^(?: {4,}|\t)/m.test(text);
}

/** Code ranges from the markdown parser. Math is added afterwards, outside code, comments, and frontmatter. */
function buildProtect(text: string): ProtectSpan[] {
  if (!needsProtect(text)) return [];
  const code = codeSpans(text);
  if (!text.includes("$")) return code;
  return mergeSpans(code, mathSpans(text, code));
}

function codeSpans(text: string): ProtectSpan[] {
  if (!text.includes("`") && !text.includes("~") && !/^(?: {4,}|\t)/m.test(text)) return [];
  const spans: ProtectSpan[] = [];
  markdownParser.parse(text).iterate({
    enter(n) {
      if (n.name === "FencedCode" || n.name === "InlineCode") {
        spans.push({ from: n.from, to: n.to, kind: "code" });
        return false;
      }
      if (n.name === "CodeBlock") {
        spans.push({ from: n.from, to: n.to, kind: "indent" });
        return false;
      }
    },
  });
  spans.sort((a, b) => a.from - b.from || a.to - b.to);
  return spans;
}

function mergeSpans(code: readonly ProtectSpan[], math: readonly ProtectSpan[]): ProtectSpan[] {
  const out: ProtectSpan[] = [];
  let i = 0;
  let j = 0;
  while (i < code.length && j < math.length) {
    if (code[i].from < math[j].from || (code[i].from === math[j].from && code[i].to <= math[j].to)) out.push(code[i++]);
    else out.push(math[j++]);
  }
  while (i < code.length) out.push(code[i++]);
  while (j < math.length) out.push(math[j++]);
  return out;
}

/** `$$` on its own line, and not inside a code span. The dollars may sit after indentation. */
function blockMathDelim(line: string, at: number, code: readonly ProtectSpan[]) {
  if (line.trim() !== "$$") return false;
  const dollar = line.indexOf("$$");
  return dollar >= 0 && !codeCovers(code, at + dollar);
}

function codeCovers(code: readonly ProtectSpan[], at: number) {
  let lo = 0;
  let hi = code.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (code[mid].to <= at) lo = mid + 1;
    else hi = mid;
  }
  const span = code[lo];
  return !!span && span.from <= at && at < span.to;
}

/**
 * Math ranges. Code stays in its own array, so a probe never walks math or the whole note.
 * A `$$` inside frontmatter or a `%%` comment is not math: those are resolved first, in source order.
 */
function mathSpans(text: string, code: readonly ProtectSpan[]): ProtectSpan[] {
  const math: ProtectSpan[] = [];
  let pos = 0;
  let lineNo = 0;
  let frontOpen = false;
  let frontKnown = false;
  let comment = false;
  let blockFrom = -1;
  const cursor = { i: 0 };
  while (pos <= text.length) {
    let nl = text.indexOf("\n", pos);
    if (nl < 0) nl = text.length;
    let end = nl;
    if (end > pos && text[end - 1] === "\r") end--;
    const line = text.slice(pos, end);
    if (!frontKnown) {
      frontKnown = true;
      frontOpen = line.trim() === "---" && frontmatterCloses(text, nl + 1);
    }
    if (frontOpen) {
      if (lineNo > 0 && line.trim() === "---") frontOpen = false;
    } else if (comment) {
      if (line.includes("%%")) comment = false;
    } else if (line.startsWith("%%") && !line.includes("%%", 2)) {
      comment = true;
    } else if (blockFrom >= 0) {
      if (blockMathDelim(line, pos, code)) {
        math.push({ from: blockFrom, to: nl, kind: "math" });
        blockFrom = -1;
      }
    } else if (blockMathDelim(line, pos, code)) {
      blockFrom = pos;
    } else if (line.includes("$")) {
      inlineMath(line, pos, code, cursor, math);
    }
    lineNo++;
    if (nl >= text.length) break;
    pos = nl + 1;
  }
  if (blockFrom >= 0) math.push({ from: blockFrom, to: text.length, kind: "math" });
  return math;
}

/** A closing `---` within 2000 lines. An unclosed opener is not frontmatter. */
function frontmatterCloses(text: string, from: number) {
  let pos = from;
  for (let n = 0; n < 2000 && pos <= text.length; n++) {
    let nl = text.indexOf("\n", pos);
    if (nl < 0) nl = text.length;
    let end = nl;
    if (end > pos && text[end - 1] === "\r") end--;
    if (text.slice(pos, end).trim() === "---") return true;
    if (nl >= text.length) return false;
    pos = nl + 1;
  }
  return false;
}

/** `$...$` / `$$...$$` on one line, outside this line's code spans and inline `%%` comments. */
function inlineMath(line: string, base: number, code: readonly ProtectSpan[], cursor: { i: number }, math: ProtectSpan[]) {
  const lineEnd = base + line.length;
  while (cursor.i < code.length && code[cursor.i].to <= base) cursor.i++;
  const first = cursor.i;
  let last = first;
  while (last < code.length && code[last].from < lineEnd) last++;
  // Code spans are sorted and do not overlap, and each scan only moves forward, so each keeps its own place in `code`.
  const atI = { k: first };
  const atJ = { k: first };
  const inCode = (col: number, at: { k: number }) => {
    const pos = base + col;
    while (at.k < last && code[at.k].to <= pos) at.k++;
    return at.k < last && code[at.k].from <= pos ? code[at.k].to - base : -1;
  };
  // Once a search hits the end of the line, no later opener of that width can close either.
  let noDouble = false;
  let noSingle = false;
  for (let i = 0; i < line.length; ) {
    const jump = inCode(i, atI);
    if (jump >= 0) {
      i = Math.max(jump, i + 1);
      continue;
    }
    if (line[i] === "\\") {
      i += 2;
      continue;
    }
    if (line[i] === "%" && line[i + 1] === "%") {
      const close = line.indexOf("%%", i + 2);
      i = close < 0 ? i + 2 : close + 2;
      continue;
    }
    if (line[i] !== "$") {
      i++;
      continue;
    }
    const two = !noDouble && line[i + 1] === "$";
    if (!two && noSingle) break;
    const openLen = two ? 2 : 1;
    let j = i + openLen;
    let closed = -1;
    atJ.k = atI.k;
    while (j < line.length) {
      const jcode = inCode(j, atJ);
      if (jcode >= 0) {
        j = Math.max(jcode, j + 1);
        continue;
      }
      if (line[j] === "\\") {
        j += 2;
        continue;
      }
      if (line[j] === "%" && line[j + 1] === "%") {
        const comment = line.indexOf("%%", j + 2);
        j = comment < 0 ? j + 2 : comment + 2;
        continue;
      }
      if (two ? line[j] === "$" && line[j + 1] === "$" : line[j] === "$") {
        closed = j + openLen;
        break;
      }
      j++;
    }
    if (closed < 0) {
      if (two) noDouble = true;
      else noSingle = true;
      i++;
      continue;
    }
    math.push({ from: base + i, to: base + closed, kind: "math" });
    i = closed;
  }
  cursor.i = last;
}

/** Byte mask of protected spans and inline %%comments%% on one line. Null when the line has neither. */
function lineSkip(line: string, base: number, protect: readonly ProtectSpan[], cursor: { i: number }, ignoreIndent: boolean): Uint8Array | null {
  const skip = new Uint8Array(line.length);
  let any = false;
  const end = base + line.length;
  while (cursor.i < protect.length && protect[cursor.i].to <= base) cursor.i++;
  for (let k = cursor.i; k < protect.length && protect[k].from < end; k++) {
    const span = protect[k];
    if (ignoreIndent && span.kind === "indent") continue;
    const from = Math.max(0, span.from - base);
    const to = Math.min(line.length, span.to - base);
    if (to > from) {
      skip.fill(1, from, to);
      any = true;
    }
  }
  if (line.includes("%%")) {
    for (let i = 0; i < line.length - 1; ) {
      if (skip[i] || line[i] !== "%" || line[i + 1] !== "%") {
        i++;
        continue;
      }
      const close = line.indexOf("%%", i + 2);
      if (close < 0) {
        i += 2;
        continue;
      }
      skip.fill(1, i, close + 2);
      any = true;
      i = close + 2;
    }
  }
  return any ? skip : null;
}

function skipped(skip: Uint8Array | null, from: number, to: number) {
  if (!skip) return false;
  for (let i = from; i < to && i < skip.length; i++) if (skip[i]) return true;
  return false;
}

function fullyCovered(protect: readonly ProtectSpan[], from: number, to: number, cursor: { i: number }) {
  while (cursor.i < protect.length && protect[cursor.i].to <= from) cursor.i++;
  for (let k = cursor.i; k < protect.length && protect[k].from <= from; k++) {
    const span = protect[k];
    if (span.kind !== "indent" && span.from <= from && span.to >= to) return true;
  }
  return false;
}

interface RawRef {
  from: number;
  to: number;
  label: string;
  body: string;
}

function pushMask(out: FootnoteMask[], from: number, to: number) {
  if (to <= from) return;
  const prev = out[out.length - 1];
  if (prev && prev.from === from && prev.to === to) return;
  out.push({ from, to });
}

function collectMasked(line: string, base: number, out: FootnoteMask[]) {
  if (!line.includes("[^") && !line.includes("^[")) return;
  scanMarkers(line, base, null, 0, null, out);
}

/** References and inline footnotes on one line, outside `skip`. `fromCol` skips a definition's label. */
function scanRefs(line: string, base: number, skip: Uint8Array | null, fromCol: number, out: RawRef[], masked: FootnoteMask[]) {
  scanMarkers(line, base, skip, fromCol, out, masked);
}

/**
 * One left-to-right pass. Brackets are paired once, so a line of unclosed `^[` or `[^`
 * does not rescan its suffix for every opener. An escaped opener is kept as a mask.
 */
function scanMarkers(line: string, base: number, skip: Uint8Array | null, fromCol: number, out: RawRef[] | null, masked: FootnoteMask[]) {
  const limit = line.length;
  if (fromCol >= limit) return;
  const lastClose = line.lastIndexOf("]");
  const hasClose = lastClose >= fromCol;
  const match = hasClose && (line.includes("^[") || !out) ? matchBrackets(line, skip, fromCol) : null;
  const close = labelCloser(line, skip);
  // Openers inside masked runs share one table for the whole line, so many runs do not each rescan it.
  let hidden: HiddenScan | null = null;
  let namedExhausted = !hasClose;
  for (let i = fromCol; i < limit; ) {
    if (skip?.[i]) {
      let j = i + 1;
      while (j < limit && skip[j]) j++;
      // The mask hid these openers. Their closers may sit just after the mask.
      hidden ??= { match: null, close: labelCloser(line, null), lastClose };
      maskHidden(line, base, i, j, hidden, masked);
      i = j;
      continue;
    }
    const caret = line[i] === "^" && line[i + 1] === "[";
    const named = line[i] === "[" && line[i + 1] === "^";
    if ((caret || named) && escaped(line, i)) {
      pushMask(masked, base + i - 1, base + i + 2);
      i += 2;
      continue;
    }
    if (caret && !skip?.[i + 1]) {
      const end = match ? match[i + 1] : -1;
      if (end > i + 2) {
        if (out) out.push({ from: base + i, to: base + end + 1, label: "", body: line.slice(i + 2, end) });
        else pushMask(masked, base + i, base + end + 1);
        i = end + 1;
        continue;
      }
    }
    if (named && !namedExhausted) {
      const end = close(i);
      if (end > 0 && !skipped(skip, i, end)) {
        if (out) out.push({ from: base + i, to: base + end, label: line.slice(i + 2, end - 1), body: "" });
        else pushMask(masked, base + i, base + end);
        i = end;
        continue;
      }
      if (end < 0) namedExhausted = true;
    }
    if ((caret || named) && !out) pushMask(masked, base + i, base + i + 2);
    i += caret || named ? 2 : 1;
  }
}

interface HiddenScan {
  /** Brackets of the whole line with no mask, built on first use. */
  match: Int32Array | null;
  close: (i: number) => number;
  lastClose: number;
}

/**
 * Masks for the openers in the masked run `[from, to)`, read as if nothing were masked.
 * The pairing of a `[` does not depend on anything before it, so the table from column 0 serves every run.
 */
function maskHidden(line: string, base: number, from: number, to: number, hidden: HiddenScan, masked: FootnoteMask[]) {
  const hasClose = hidden.lastClose >= from;
  let namedExhausted = !hasClose;
  for (let i = from; i < to; ) {
    const caret = line[i] === "^" && line[i + 1] === "[";
    const named = line[i] === "[" && line[i + 1] === "^";
    if (!caret && !named) {
      i++;
      continue;
    }
    if (escaped(line, i)) {
      pushMask(masked, base + i - 1, base + i + 2);
      i += 2;
      continue;
    }
    if (caret && hasClose) {
      hidden.match ??= matchBrackets(line, null, 0);
      const end = hidden.match[i + 1];
      if (end > i + 2) {
        pushMask(masked, base + i, base + end + 1);
        i = end + 1;
        continue;
      }
    }
    if (named && !namedExhausted) {
      const end = hidden.close(i);
      if (end > 0) {
        pushMask(masked, base + i, base + end);
        i = end;
        continue;
      }
      if (end < 0) namedExhausted = true;
    }
    pushMask(masked, base + i, base + i + 2);
    i += 2;
  }
}

/**
 * Closer of a `[^label]` for openers taken left to right on one line: the index just after the `]`,
 * 0 when the label stops early (a space, a tab, a mask or an empty label), -1 when no `]` remains.
 * When a label stops at a space, a tab or a mask, every later opener before that point stops there too;
 * when one reaches a `]`, every later opener before it closes there; when one runs off the line, all later ones do.
 */
function labelCloser(line: string, skip: Uint8Array | null) {
  let stop = -1;
  let found = -1;
  let none = false;
  return (i: number) => {
    if (none) return -1;
    if (i + 2 <= stop) return 0;
    // The text from here to the last `]` found was already read and holds no stopper and no `]`.
    if (i + 2 <= found) return found > i + 2 ? found + 1 : 0;
    let j = i + 2;
    for (; j < line.length; j++) {
      if (skip?.[j]) break;
      const c = line[j];
      if (c === " " || c === "\t") break;
      if (c === "]") {
        found = j;
        return j > i + 2 ? j + 1 : 0;
      }
    }
    if (j >= line.length) {
      none = true;
      return -1;
    }
    stop = j;
    return 0;
  };
}

/**
 * `match[open] = close` for unescaped brackets from `fromCol`.
 * A protected span is body text, not a bracket. A backslash escapes the next character.
 */
function matchBrackets(line: string, skip: Uint8Array | null, fromCol: number) {
  const match = new Int32Array(line.length);
  match.fill(-1);
  const stack: number[] = [];
  for (let i = fromCol; i < line.length; i++) {
    if (skip?.[i]) continue;
    if (line[i] === "\\" && i + 1 < line.length && !skip?.[i + 1]) {
      i++;
      continue;
    }
    if (line[i] === "[") stack.push(i);
    else if (line[i] === "]") {
      const open = stack.pop();
      if (open !== undefined) match[open] = i;
    }
  }
  return match;
}

function column(line: string) {
  let n = 0;
  for (const ch of line) {
    if (ch === " ") n++;
    else if (ch === "\t") n += 4 - (n % 4);
    else break;
  }
  return n;
}

const LIST_ITEM = /^( {0,3})(?:[-*+]|\d{1,9}[.)])[ \t]+/;

function noteSig(note: FootnoteNote) {
  return `${note.n}\0${note.refs.length}\0${note.body}\0`;
}

function makeSig(notes: readonly FootnoteNote[]) {
  let s = "";
  for (const note of notes) s += noteSig(note);
  return s;
}

/** Replace one note's piece of an existing signature. Earlier notes keep their text. */
function spliceSig(sig: string, prev: readonly FootnoteNote[], at: number, next: FootnoteNote) {
  let pos = 0;
  for (let i = 0; i < at; i++) pos += noteSig(prev[i]).length;
  const oldLen = noteSig(prev[at]).length;
  return sig.slice(0, pos) + noteSig(next) + sig.slice(pos + oldLen);
}

function finish(rawRefs: RawRef[], defs: FootnoteDef[], masked: FootnoteMask[]): FootnoteIndex {
  const byLabel = new Map<string, FootnoteDef>();
  for (const def of defs) {
    if (byLabel.has(def.label)) def.duplicate = true;
    else byLabel.set(def.label, def);
  }
  const refs: FootnoteRef[] = [];
  const notes: FootnoteNote[] = [];
  const noteOf = new Map<string, FootnoteNote>();
  let n = 0;
  for (const raw of rawRefs) {
    if (raw.label) {
      const def = byLabel.get(raw.label);
      if (!def) {
        refs.push({ ...raw, n: 0, ordinal: 0 });
        continue;
      }
      let note = noteOf.get(raw.label);
      if (!note) {
        note = { n: ++n, label: raw.label, body: def.body, jump: def.bodyFrom, refs: [] };
        noteOf.set(raw.label, note);
        notes.push(note);
      }
      note.refs.push(refs.length);
      refs.push({ ...raw, n: note.n, ordinal: note.refs.length - 1 });
    } else {
      const note: FootnoteNote = { n: ++n, label: "", body: raw.body, jump: raw.from + 2, refs: [refs.length] };
      notes.push(note);
      refs.push({ ...raw, n, ordinal: 0 });
    }
  }
  return { refs, defs, notes, byLabel, hot: refs.length > 0 || defs.length > 0 || masked.length > 0, masked, sig: makeSig(notes) };
}

interface ReadDef {
  body: string;
  bodyFrom: number;
  contentTo: number;
  to: number;
  last: number;
}

/** The definition that starts at `lines[at]`, or null when that line is not one. */
function readDefAt(lines: readonly SrcLine[], at: number): (ReadDef & { match: DefMatch; line: SrcLine }) | null {
  const line = lines[at];
  if (!line) return null;
  const match = matchDef(line.text);
  if (!match) return null;
  const body: string[] = [];
  if (match.body) body.push(match.body);
  let last = at;
  let bodyFrom = line.from + match.bodyFrom;
  for (let j = at + 1; j < lines.length; ) {
    const next = lines[j].text;
    const kind = classifyContinuation(next);
    if (kind === "cont") {
      const stripped = stripCont(next);
      if (!body.length) bodyFrom = lines[j].from + (next.length - stripped.length);
      body.push(stripped);
      last = j;
      j++;
      continue;
    }
    if (kind === "blank") {
      let k = j + 1;
      while (k < lines.length && lines[k].text.trim() === "") k++;
      if (k < lines.length && classifyContinuation(lines[k].text) === "cont") {
        while (j < k) {
          body.push("");
          last = j;
          j++;
        }
        continue;
      }
    }
    break;
  }
  const end = lines[last];
  return { match, line, body: body.join("\n"), bodyFrom, contentTo: end.to, to: end.next, last };
}

function scanLines(lines: readonly SrcLine[], source: string | null): FootnoteIndex {
  footnoteScans++;
  const protect = source ? buildProtect(source) : [];
  const rawRefs: RawRef[] = [];
  const defs: FootnoteDef[] = [];
  const masked: FootnoteMask[] = [];
  const cursor = { i: 0 };
  let comment = false;
  let listContent = -1;
  // Frontmatter is the properties block, not markdown, and only when it closes.
  let front = lines.length > 0 && lines[0].text.trim() === "---";
  if (front) {
    let closed = false;
    for (let i = 1; i < lines.length && i <= 2000; i++) {
      if (lines[i].text.trim() === "---") {
        closed = true;
        break;
      }
    }
    if (!closed) front = false;
  }
  let frontOpen = front;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const text = line.text;
    if (frontOpen) {
      if (text.includes("[^") || text.includes("^[")) collectMasked(text, line.from, masked);
      if (i > 0 && text.trim() === "---") frontOpen = false;
      continue;
    }
    if (comment) {
      collectMasked(text, line.from, masked);
      if (text.includes("%%")) comment = false;
      continue;
    }
    if (fullyCovered(protect, line.from, line.to, cursor)) {
      collectMasked(text, line.from, masked);
      if (text.trim() !== "" && listContent >= 0 && column(text) < listContent) listContent = -1;
      continue;
    }
    if (text.startsWith("%%") && !text.includes("%%", 2)) {
      comment = true;
      collectMasked(text, line.from, masked);
      continue;
    }
    if (text.trim() === "") continue;

    const skip = lineSkip(text, line.from, protect, cursor, false);
    const indent = column(text);
    const item = LIST_ITEM.exec(text);
    if (item && column(item[1]) < 4 && !skipped(skip, 0, item[0].length)) {
      listContent = item[0].length;
      scanRefs(text, line.from, skip, 0, rawRefs, masked);
      continue;
    }
    if (listContent >= 0 && indent < listContent) listContent = -1;

    if (listContent < 0) {
      const def = matchDef(text);
      if (def && !skipped(skip, def.labelFrom, def.labelTo)) {
        const read = readDefAt(lines, i)!;
        defs.push({
          label: def.label,
          from: line.from,
          to: read.to,
          contentTo: read.contentTo,
          labelFrom: line.from + def.labelFrom,
          labelTo: line.from + def.labelTo,
          bodyFrom: read.bodyFrom,
          body: read.body,
          duplicate: false,
        });
        if (def.body) scanRefs(text, line.from, skip, def.bodyFrom, rawRefs, masked);
        for (let j = i + 1; j <= read.last; j++) {
          const cont = lines[j];
          if (!cont.text.trim()) continue;
          const contSkip = lineSkip(cont.text, cont.from, protect, cursor, true);
          const col = cont.text.length - stripCont(cont.text).length;
          scanRefs(cont.text, cont.from, contSkip, col, rawRefs, masked);
        }
        i = read.last;
        continue;
      }
      if (def && skipped(skip, def.labelFrom, def.labelTo)) pushMask(masked, line.from + def.labelFrom, line.from + def.labelTo);
    }
    scanRefs(text, line.from, skip, 0, rawRefs, masked);
  }
  return finish(rawRefs, defs, masked);
}

function linesOf(text: string): SrcLine[] {
  const parts = text.split("\n");
  const out: SrcLine[] = [];
  let pos = 0;
  for (let i = 0; i < parts.length; i++) {
    let raw = parts[i];
    let br = i < parts.length - 1 ? 1 : 0;
    if (raw.endsWith("\r")) {
      raw = raw.slice(0, -1);
      if (br) br = 2;
    }
    out.push({ text: raw, from: pos, to: pos + raw.length, next: pos + raw.length + br });
    pos += raw.length + br;
  }
  return out;
}

/** Footnotes in a `\n` or `\r\n` string. Positions match the string. */
export function scanFootnotes(text: string): FootnoteIndex {
  if (!text.includes("[^") && !text.includes("^[")) return EMPTY_FOOTNOTES;
  return scanLines(linesOf(text), needsProtect(text) ? text : null);
}

/** Footnotes in an editor document. Positions are document positions. */
export function scanFootnoteDoc(doc: Text): FootnoteIndex {
  const lines: SrcLine[] = [];
  let marker = false;
  let protect = false;
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    if (!marker && (line.text.includes("[^") || line.text.includes("^["))) marker = true;
    if (!protect && (line.text.includes("`") || line.text.includes("~") || line.text.includes("$") || /^(?: {4,}|\t)/.test(line.text))) protect = true;
    lines.push({ text: line.text, from: line.from, to: line.to, next: n < doc.lines ? doc.line(n + 1).from : doc.length });
  }
  if (!marker) return EMPTY_FOOTNOTES;
  return scanLines(lines, protect ? doc.toString() : null);
}

function structuralChange(changes: ChangeSet, before: Text) {
  let marker = false;
  let structural = false;
  changes.iterChanges((fromA, toA, _b, _c, insert) => {
    const ins = insert.toString();
    const del = before.sliceString(fromA, toA);
    if (/[\[^]/.test(ins)) marker = true;
    // `$` and `\` can open or close math, or escape a marker. `:` is handled from the line it lands on.
    if (/[[\]^`~$\\%\n\r]/.test(ins) || /[[\]^`~$\\%\n\r]/.test(del)) structural = true;
    const line = before.lineAt(Math.max(0, Math.min(fromA, before.length)));
    if ((ins.startsWith(">") || del.startsWith(">")) && fromA === line.from) structural = true;
    if (/^[ \t]+$/.test(ins) || /^[ \t]+$/.test(del)) {
      let i = 0;
      while (i < line.text.length && (line.text[i] === " " || line.text[i] === "\t")) i++;
      if (fromA - line.from <= i) structural = true;
    }
  });
  return { marker, structural };
}

/** Inclusive of the edges, so `:` typed just after `[^a]`, or `\` just before it, counts. */
function touches(index: FootnoteIndex, changes: ChangeSet) {
  let hit = false;
  const hitSpan = (from: number, to: number, lo: number, hi: number) => lo <= to && hi >= from;
  changes.iterChanges((fromA, toA) => {
    for (const ref of index.refs) if (hitSpan(ref.from, ref.to, fromA, toA)) hit = true;
    for (const def of index.defs) if (hitSpan(def.from, def.to, fromA, toA)) hit = true;
    for (const mask of index.masked) if (hitSpan(mask.from, mask.to, fromA, toA)) hit = true;
  });
  return hit;
}

/** The edit's line is a definition in the new text, or was one before the edit. */
function formsDef(doc: Text, changes: ChangeSet, before: Text) {
  let hit = false;
  changes.iterChanges((fromA, toA, fromB, _toB, insert) => {
    const ins = insert.toString();
    const del = before.sliceString(fromA, toA);
    if (!ins.includes(":") && !del.includes(":")) return;
    const next = doc.lineAt(Math.max(0, Math.min(fromB, doc.length)));
    const prev = before.lineAt(Math.max(0, Math.min(fromA, before.length)));
    if (matchDef(next.text) || matchDef(prev.text)) hit = true;
  });
  return hit;
}

function mapIndex(index: FootnoteIndex, changes: ChangeSet): FootnoteIndex | null {
  const map = (pos: number, assoc: -1 | 1) => changes.mapPos(pos, assoc);
  const refs = index.refs.map((ref) => ({ ...ref, from: map(ref.from, 1), to: map(ref.to, -1) }));
  const defs = index.defs.map((def) => ({
    ...def,
    from: map(def.from, 1),
    to: map(def.to, -1),
    contentTo: map(def.contentTo, -1),
    labelFrom: map(def.labelFrom, 1),
    labelTo: map(def.labelTo, -1),
    bodyFrom: map(def.bodyFrom, 1),
  }));
  const masked = index.masked.map((span) => ({ from: map(span.from, 1), to: map(span.to, -1) }));
  if (refs.some((ref) => ref.from >= ref.to) || defs.some((def) => def.from >= def.to) || masked.some((span) => span.from >= span.to)) return null;
  const byLabel = new Map<string, FootnoteDef>();
  for (const def of defs) if (!def.duplicate && !byLabel.has(def.label)) byLabel.set(def.label, def);
  const notes = index.notes.map((note) => ({ ...note, jump: map(note.jump, 1) }));
  return { refs, defs, notes, byLabel, hot: true, masked, sig: index.sig };
}

/** Reread one definition's body. Null when the mapped range is no longer that definition. */
function rereadDef(doc: Text, def: FootnoteDef): ReadDef | null {
  if (def.from < 0 || def.from > doc.length) return null;
  const start = doc.lineAt(Math.min(def.from, doc.length));
  if (start.from !== def.from) return null;
  const match = matchDef(start.text);
  if (!match || start.from + match.labelFrom !== def.labelFrom || match.label !== def.label) return null;
  const body: string[] = [];
  if (match.body) body.push(match.body);
  let last = start;
  let bodyFrom = start.from + match.bodyFrom;
  for (let n = start.number + 1; n <= doc.lines; ) {
    const line = doc.line(n);
    const kind = classifyContinuation(line.text);
    if (kind === "cont") {
      const stripped = stripCont(line.text);
      if (!body.length) bodyFrom = line.from + (line.text.length - stripped.length);
      body.push(stripped);
      last = line;
      n++;
      continue;
    }
    if (kind === "blank") {
      let k = n + 1;
      while (k <= doc.lines && doc.line(k).text.trim() === "") k++;
      if (k <= doc.lines && classifyContinuation(doc.line(k).text) === "cont") {
        while (n < k) {
          body.push("");
          last = doc.line(n);
          n++;
        }
        continue;
      }
    }
    break;
  }
  const to = last.number < doc.lines ? doc.line(last.number + 1).from : doc.length;
  if (last.to !== def.contentTo || to !== def.to) return null;
  return { body: body.join("\n"), bodyFrom, contentTo: last.to, to, last: last.number - 1 };
}

/**
 * An ordinary edit strictly inside one inline footnote or one definition body.
 * The rest of the index only shifts. Returns null when the edit could change structure.
 */
function localPatch(prev: FootnoteIndex, doc: Text, changes: ChangeSet): FootnoteIndex | null {
  let count = 0;
  let fromA = 0;
  let toA = 0;
  changes.iterChanges((a, b) => {
    count++;
    fromA = a;
    toA = b;
  });
  if (count !== 1) return null;
  const mapped = mapIndex(prev, changes);
  if (!mapped) return null;

  let inlineAt = -1;
  for (let i = firstRefPast(prev.refs, fromA); i < prev.refs.length; i++) {
    const ref = prev.refs[i];
    if (ref.from > toA) break;
    if (fromA > ref.to || toA < ref.from) continue;
    const interior = !ref.label && fromA > ref.from + 2 && toA < ref.to - 1;
    if (!interior || inlineAt >= 0) return null;
    inlineAt = i;
  }
  if (inlineAt >= 0) {
    const ref = mapped.refs[inlineAt];
    if (doc.sliceString(ref.from, ref.from + 2) !== "^[" || doc.sliceString(ref.to - 1, ref.to) !== "]") return null;
    const body = doc.sliceString(ref.from + 2, ref.to - 1);
    const refs = mapped.refs.map((item, i) => (i === inlineAt ? { ...item, body } : item));
    const inlineNote = prev.notes[ref.n - 1];
    const splices: { at: number; next: FootnoteNote }[] = [];
    let notes = mapped.notes;
    if (inlineNote && inlineNote.n === ref.n && !inlineNote.label) {
      const next = { ...mapped.notes[ref.n - 1], body };
      notes = mapped.notes.map((note, i) => (i === ref.n - 1 ? next : note));
      splices.push({ at: ref.n - 1, next });
    }
    let defs = mapped.defs;
    let byLabel = mapped.byLabel;
    const defAt = defContaining(prev.defs, fromA, toA);
    if (defAt >= 0) {
      const read = rereadDef(doc, mapped.defs[defAt]);
      if (!read) return null;
      defs = mapped.defs.map((def, i) => (i === defAt ? { ...def, body: read.body, bodyFrom: read.bodyFrom } : def));
      byLabel = new Map();
      for (const def of defs) if (!def.duplicate && !byLabel.has(def.label)) byLabel.set(def.label, def);
      const label = defs[defAt].label;
      const noteAt = prev.notes.findIndex((note) => note.label === label);
      if (noteAt >= 0) {
        const next = { ...mapped.notes[noteAt], body: read.body, jump: read.bodyFrom };
        notes = notes.map((note, i) => (i === noteAt ? next : note));
        splices.push({ at: noteAt, next });
      }
    }
    splices.sort((a, b) => b.at - a.at);
    let sig = prev.sig;
    for (const splice of splices) sig = spliceSig(sig, prev.notes, splice.at, splice.next);
    return { ...mapped, refs, defs, notes, byLabel, sig };
  }

  let defAt = -1;
  for (let i = 0; i < prev.defs.length; i++) {
    const def = prev.defs[i];
    if (fromA > def.to || toA < def.from) continue;
    const interior = !def.duplicate && fromA >= def.bodyFrom && toA <= def.contentTo && fromA >= def.labelTo;
    if (!interior || defAt >= 0) return null;
    defAt = i;
  }
  if (defAt < 0) return null;
  const read = rereadDef(doc, mapped.defs[defAt]);
  if (!read) return null;
  const defs = mapped.defs.map((def, i) => (i === defAt ? { ...def, body: read.body, bodyFrom: read.bodyFrom } : def));
  const byLabel = new Map<string, FootnoteDef>();
  for (const def of defs) if (!def.duplicate && !byLabel.has(def.label)) byLabel.set(def.label, def);
  const label = defs[defAt].label;
  const noteAt = prev.notes.findIndex((note) => note.label === label);
  const next = noteAt >= 0 ? { ...mapped.notes[noteAt], body: read.body, jump: read.bodyFrom } : null;
  const notes = next ? mapped.notes.map((note, i) => (i === noteAt ? next : note)) : mapped.notes;
  const sig = next ? spliceSig(prev.sig, prev.notes, noteAt, next) : prev.sig;
  return { ...mapped, defs, notes, byLabel, sig };
}

function firstRefPast(refs: readonly { to: number }[], pos: number) {
  let lo = 0;
  let hi = refs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (refs[mid].to <= pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The definition whose body strictly contains the edit, or -1. */
function defContaining(defs: readonly FootnoteDef[], fromA: number, toA: number) {
  let lo = 0;
  let hi = defs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (defs[mid].to <= fromA) lo = mid + 1;
    else hi = mid;
  }
  const def = defs[lo];
  if (!def || def.duplicate || fromA < def.bodyFrom || toA > def.contentTo) return -1;
  return lo;
}

/**
 * The index after an edit. Plain typing away from a footnote only moves
 * positions. Typing inside one footnote body rereads that body. Anything
 * that could create, destroy, or renumber a footnote scans again.
 */
/** A `[^` or `^[` pair that the edit creates, destroys, or straddles, in the old text or the new. */
function boundaryMarker(doc: Text, before: Text, changes: ChangeSet) {
  const crosses = (text: Text, from: number, to: number) => {
    const start = Math.max(0, from - 1);
    const end = Math.min(text.length, Math.max(to, from) + 1);
    const sample = text.sliceString(start, end);
    for (let i = 0; i < sample.length - 1; i++) {
      const pair = sample[i] + sample[i + 1];
      if (pair !== "[^" && pair !== "^[") continue;
      const abs = start + i;
      if (abs < (from === to ? from + 1 : to) && abs + 2 > from) return true;
    }
    return false;
  };
  let hit = false;
  changes.iterChanges((fromA, toA, fromB, toB) => {
    if (crosses(before, fromA, toA) || crosses(doc, fromB, toB)) hit = true;
  });
  return hit;
}

/** A one-line edit that turns a standalone `$$` into ordinary text, or the reverse. The math span is not stored on the index. */
function blockContextChanged(doc: Text, before: Text, changes: ChangeSet) {
  let hit = false;
  changes.iterChanges((fromA, toA, fromB, _toB, insert) => {
    const ins = insert.toString();
    const del = before.sliceString(fromA, toA);
    if (ins.includes("\n") || del.includes("\n") || ins.includes("\r") || del.includes("\r")) return;
    const prev = before.lineAt(Math.max(0, Math.min(fromA, before.length))).text.trim() === "$$";
    const next = doc.lineAt(Math.max(0, Math.min(fromB, doc.length))).text.trim() === "$$";
    if (prev !== next) hit = true;
  });
  return hit;
}

export function advanceFootnotes(prev: FootnoteIndex, doc: Text, changes: ChangeSet, before: Text): FootnoteIndex {
  const change = structuralChange(changes, before);
  const boundary = boundaryMarker(doc, before, changes);
  const context = blockContextChanged(doc, before, changes);
  if (!prev.hot && !change.marker && !change.structural && !boundary && !context) return EMPTY_FOOTNOTES;
  const defLine = formsDef(doc, changes, before);
  if (prev.hot && !change.structural && !defLine && !boundary && !context && !touches(prev, changes)) {
    const mapped = mapIndex(prev, changes);
    if (mapped) return mapped;
  }
  if (!change.structural && !defLine && !boundary && !context) {
    const local = localPatch(prev, doc, changes);
    if (local) return local;
  }
  return scanFootnoteDoc(doc);
}

/**
 * `[^label]:` is a footnote definition, not a link reference. It has to be
 * taken before Paragraph, whose leaf parser would read `[^1]: Source` as
 * a link labelled `^1`. Continuations follow the same rules as the scan.
 * Inline markdown in the body stays in the tree, so Live Preview still
 * draws emphasis and links there.
 */
export const FootnoteSyntax: MarkdownConfig = {
  defineNodes: [{ name: "FootnoteDef", block: true }],
  parseBlock: [
    {
      name: "FootnoteDef",
      endLeaf(_cx: BlockContext, line: Line) {
        return line.text.slice(0, line.pos).trim() === "" && !!matchDef(line.text);
      },
      parse(cx: BlockContext, line: Line) {
        if (line.text.slice(0, line.pos).trim() !== "" || !matchDef(line.text)) return false;
        const from = cx.lineStart;
        const children = [...cx.parser.parseInline(line.text, cx.lineStart)];
        let to = cx.lineStart + line.text.length;
        let more = cx.nextLine();
        while (more) {
          if (line.text.slice(0, line.pos).trim() !== "") break;
          const kind = classifyContinuation(line.text);
          if (kind === "cont") {
            children.push(...cx.parser.parseInline(line.text, cx.lineStart));
            to = cx.lineStart + line.text.length;
            more = cx.nextLine();
            continue;
          }
          // One blank line, then an indented continuation, stays in the block.
          // A run of blanks is kept by the scan; the parser can only peek one line.
          if (kind === "blank" && classifyContinuation(cx.peekLine()) === "cont") {
            to = cx.lineStart + line.text.length;
            more = cx.nextLine();
            continue;
          }
          break;
        }
        cx.addElement(cx.elt("FootnoteDef", from, to, children));
        return true;
      },
    },
  ],
};
