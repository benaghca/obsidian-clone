// Markdown footnotes, the way Obsidian numbers them. Named references
// [^id] share one number in the order they first appear, once a
// [^id]: definition exists anywhere in the note. Inline ^[text]
// footnotes are each their own number. A reference with no definition
// stays as typed. Definitions are blocks (continuation lines indented
// at least two spaces); the first definition of a label wins.
//
// Fenced code, indented code, inline code and %%comments%% are left
// alone, so a marker there is not a footnote. The scan is the whole
// note only when an edit can change that structure. Any other keystroke
// maps the positions it already found.

import type { BlockContext, Line, MarkdownConfig } from "@lezer/markdown";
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

export interface FootnoteIndex {
  refs: FootnoteRef[];
  defs: FootnoteDef[];
  notes: FootnoteNote[];
  byLabel: Map<string, FootnoteDef>;
  /** False when the note has no footnote marker: later plain edits skip the scan. */
  hot: boolean;
}

/** How many full scans have run (tests watch this; mapping an edit does not increment it). */
export let footnoteScans = 0;

const EMPTY_MAP = new Map<string, FootnoteDef>();
export const EMPTY_FOOTNOTES: FootnoteIndex = { refs: [], defs: [], notes: [], byLabel: EMPTY_MAP, hot: false };

const DEF_RE = /^( {0,3})\[\^([^\s\]]+)\]:[ \t]*(.*)$/;

interface DefMatch {
  label: string;
  body: string;
  labelFrom: number;
  labelTo: number;
  bodyFrom: number;
}

/** A top-level `[^label]:` line, or null. The label cannot contain a space or `]`. */
export function matchDef(line: string): DefMatch | null {
  const m = DEF_RE.exec(line);
  if (!m || escaped(line, m[1].length)) return null;
  const labelFrom = m[1].length;
  const labelTo = labelFrom + m[2].length + 3; // [^label]
  let bodyFrom = labelTo + 1; // the colon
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

function fenceOpen(line: string): { char: string; len: number; indent: number } | null {
  const m = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
  if (!m) return null;
  if (m[2][0] === "`" && m[3].includes("`")) return null;
  return { char: m[2][0], len: m[2].length, indent: m[1].length };
}

function fenceClose(line: string, open: { char: string; len: number; indent: number }) {
  const m = new RegExp(`^( {0,${open.indent}})(${open.char === "`" ? "`" : "~"}{${open.len},})\\s*$`).exec(line);
  return !!m;
}

/** Byte mask of inline code and %%comments%% on one line. Null when the line has neither. */
function maskLine(line: string): Uint8Array | null {
  if (!line.includes("`") && !line.includes("%%")) return null;
  const skip = new Uint8Array(line.length);
  for (let i = 0; i < line.length; ) {
    if (line[i] !== "`") {
      i++;
      continue;
    }
    let n = 1;
    while (line[i + n] === "`") n++;
    let closer = -1;
    for (let j = i + n; j <= line.length - n; j++) {
      if (line[j] !== "`") continue;
      let k = 0;
      while (line[j + k] === "`") k++;
      if (k === n) {
        closer = j;
        break;
      }
      j += Math.max(0, k - 1);
    }
    if (closer < 0) {
      i += n;
      continue;
    }
    skip.fill(1, i, closer + n);
    i = closer + n;
  }
  for (let i = 0; i < line.length - 1; ) {
    if (skip[i] || line[i] !== "%" || line[i + 1] !== "%") {
      i++;
      continue;
    }
    const end = line.indexOf("%%", i + 2);
    if (end < 0) {
      i += 2;
      continue;
    }
    skip.fill(1, i, end + 2);
    i = end + 2;
  }
  return skip;
}

function skipped(skip: Uint8Array | null, from: number, to: number) {
  if (!skip) return false;
  for (let i = from; i < to && i < skip.length; i++) if (skip[i]) return true;
  return false;
}

interface RawRef {
  from: number;
  to: number;
  label: string;
  body: string;
}

/** References and inline footnotes on one line, outside `skip`. `fromCol` skips a definition's label. */
function scanRefs(line: string, base: number, skip: Uint8Array | null, fromCol: number, out: RawRef[]) {
  for (let i = fromCol; i < line.length; ) {
    if (skip?.[i]) {
      i++;
      continue;
    }
    if (line[i] === "^" && line[i + 1] === "[" && !escaped(line, i) && !skip?.[i + 1]) {
      const end = closeInline(line, i + 2, skip);
      if (end > i + 2) {
        out.push({ from: base + i, to: base + end + 1, label: "", body: line.slice(i + 2, end) });
        i = end + 1;
        continue;
      }
    }
    if (line[i] === "[" && line[i + 1] === "^" && !escaped(line, i)) {
      const m = /^\[\^([^\s\]]+)\]/.exec(line.slice(i));
      if (m && !skipped(skip, i, i + m[0].length)) {
        out.push({ from: base + i, to: base + i + m[0].length, label: m[1], body: "" });
        i += m[0].length;
        continue;
      }
    }
    i++;
  }
}

/** Index of the closing `]` of an inline footnote, or -1. One level of [brackets] is allowed inside. */
function closeInline(line: string, start: number, skip: Uint8Array | null) {
  let i = start;
  let any = false;
  while (i < line.length) {
    if (skip?.[i]) return -1;
    if (line[i] === "[") {
      const close = line.indexOf("]", i + 1);
      if (close < 0 || skipped(skip, i, close + 1)) return -1;
      any = true;
      i = close + 1;
      continue;
    }
    if (line[i] === "]") return any ? i : -1;
    any = true;
    i++;
  }
  return -1;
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

function finish(rawRefs: RawRef[], defs: FootnoteDef[]): FootnoteIndex {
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
  return { refs, defs, notes, byLabel, hot: refs.length > 0 || defs.length > 0 };
}

function scanLines(lines: readonly SrcLine[]): FootnoteIndex {
  footnoteScans++;
  const rawRefs: RawRef[] = [];
  const defs: FootnoteDef[] = [];
  let fence: { char: string; len: number; indent: number } | null = null;
  let comment = false;
  let blank = true;
  let inIndent = false;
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
      if (i > 0 && text.trim() === "---") frontOpen = false;
      blank = true;
      continue;
    }
    if (comment) {
      if (text.includes("%%")) comment = false;
      blank = false;
      continue;
    }
    if (fence) {
      if (fenceClose(text, fence)) fence = null;
      else continue;
      // The closer ends the fence. The next indented line can be indented code.
      blank = true;
      inIndent = false;
      continue;
    }
    const opened = fenceOpen(text);
    if (opened) {
      fence = opened;
      blank = false;
      inIndent = false;
      listContent = -1;
      continue;
    }
    if (text.startsWith("%%") && !text.includes("%%", 2)) {
      comment = true;
      blank = false;
      continue;
    }

    const indent = column(text);
    if (text.trim() === "") {
      blank = true;
      continue;
    }
    if (inIndent) {
      const nested = listContent >= 0 && indent >= listContent + 4;
      const top = listContent < 0 && indent >= 4;
      if (nested || top) continue;
      inIndent = false;
    }

    const item = LIST_ITEM.exec(text);
    if (item && column(item[1]) < 4) {
      listContent = item[0].length;
      blank = false;
      inIndent = false;
      const skip = maskLine(text);
      scanRefs(text, line.from, skip, 0, rawRefs);
      continue;
    }
    if (listContent >= 0 && indent < listContent) listContent = -1;

    const indentCode = blank && ((listContent < 0 && indent >= 4) || (listContent >= 0 && indent >= listContent + 4));
    if (indentCode) {
      inIndent = true;
      blank = false;
      continue;
    }
    blank = false;

    if (listContent < 0) {
      const def = matchDef(text);
      const skip = maskLine(text);
      if (def && !skipped(skip, def.labelFrom, def.labelTo)) {
        const body: string[] = [];
        if (def.body) body.push(def.body);
        let last = i;
        let bodyFrom = line.from + def.bodyFrom;
        for (let j = i + 1; j < lines.length; ) {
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
        defs.push({
          label: def.label,
          from: line.from,
          to: end.next,
          contentTo: end.to,
          labelFrom: line.from + def.labelFrom,
          labelTo: line.from + def.labelTo,
          bodyFrom,
          body: body.join("\n"),
          duplicate: false,
        });
        // References inside the body still count, in order.
        if (def.body) scanRefs(text, line.from, skip, def.bodyFrom, rawRefs);
        for (let j = i + 1; j <= last; j++) {
          const cont = lines[j];
          if (!cont.text.trim()) continue;
          const col = cont.text.length - stripCont(cont.text).length;
          scanRefs(cont.text, cont.from, maskLine(cont.text), col, rawRefs);
        }
        i = last;
        continue;
      }
    }
    scanRefs(text, line.from, maskLine(text), 0, rawRefs);
  }
  return finish(rawRefs, defs);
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
  return scanLines(linesOf(text));
}

/** Footnotes in an editor document. Positions are document positions. */
export function scanFootnoteDoc(doc: Text): FootnoteIndex {
  const lines: SrcLine[] = [];
  let marker = false;
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    if (!marker && (line.text.includes("[^") || line.text.includes("^["))) marker = true;
    lines.push({ text: line.text, from: line.from, to: line.to, next: n < doc.lines ? doc.line(n + 1).from : doc.length });
  }
  if (!marker) return EMPTY_FOOTNOTES;
  return scanLines(lines);
}

function structuralChange(changes: ChangeSet, before: Text) {
  let marker = false;
  let structural = false;
  changes.iterChanges((fromA, toA, _b, _c, insert) => {
    const ins = insert.toString();
    const del = before.sliceString(fromA, toA);
    if (/[\[^]/.test(ins)) marker = true;
    if (/[[\]^`~%\n\r]/.test(ins) || /[[\]^`~%\n\r]/.test(del)) structural = true;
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

function overlaps(index: FootnoteIndex, changes: ChangeSet) {
  let hit = false;
  changes.iterChanges((fromA, toA) => {
    for (const ref of index.refs) if (fromA < ref.to && toA > ref.from) hit = true;
    for (const def of index.defs) if (fromA < def.to && toA > def.from) hit = true;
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
  if (refs.some((ref) => ref.from >= ref.to) || defs.some((def) => def.from >= def.to)) return null;
  const byLabel = new Map<string, FootnoteDef>();
  for (const def of defs) if (!def.duplicate && !byLabel.has(def.label)) byLabel.set(def.label, def);
  const notes = index.notes.map((note) => ({ ...note, jump: map(note.jump, 1) }));
  return { refs, defs, notes, byLabel, hot: true };
}

/**
 * The index after an edit. Plain typing away from a footnote only moves
 * positions. Anything that could create, destroy or renumber one scans again.
 */
export function advanceFootnotes(prev: FootnoteIndex, doc: Text, changes: ChangeSet, before: Text): FootnoteIndex {
  const change = structuralChange(changes, before);
  if (!prev.hot && !change.marker) return EMPTY_FOOTNOTES;
  if (prev.hot && !change.structural && !overlaps(prev, changes)) {
    const mapped = mapIndex(prev, changes);
    if (mapped) return mapped;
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
