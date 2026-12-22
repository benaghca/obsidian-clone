// Superscripts, dimmed definition labels, and the Reading-view list.
// The note's text never changes. Numbers come from footnotes.ts.
//
// A table cell or a callout body is a fragment of the note. While that
// fragment is decorated, a slice frame lends it the note's numbers.
// An embedded note is its own document and numbers itself. The list at
// the end, and a hover preview, render a definition's body with a lookup
// frame so a nested [^id] keeps the note's number.

import { syntaxTree } from "@codemirror/language";
import { EditorState, StateField, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, WidgetType, type DecorationSet } from "@codemirror/view";
import { h } from "../shell/dom";
import {
  advanceFootnotes,
  scanFootnoteDoc,
  type FootnoteDef,
  type FootnoteIndex,
  type FootnoteNote,
  type FootnoteRef,
} from "./footnotes";
import { decorate, embedChain, isLinkEvent, paintLines, readingMode, release, type Painted } from "./render";

export interface FootnotePreview {
  body: string;
  index: FootnoteIndex;
  note: FootnoteNote;
}

const previews = new WeakMap<HTMLElement, FootnotePreview>();

/** The footnote under a hover target, captured when its superscript was drawn. */
export function footnotePreview(node: Node): FootnotePreview | null {
  const el = node instanceof Element ? node : node.parentElement;
  const host = el?.closest<HTMLElement>(".cm-footnote-ref");
  return host ? previews.get(host) ?? null : null;
}

/** The note numbered `n`, or null. Numbers are contiguous from 1, so this is a direct lookup. */
export function noteByNumber(index: FootnoteIndex, n: number): FootnoteNote | null {
  const note = index.notes[n - 1];
  return note && note.n === n ? note : null;
}

/** Where a Reading-view superscript scrolls: the definition body, or just inside an inline footnote. */
export function footnoteJump(index: FootnoteIndex, n: number): number | null {
  const note = noteByNumber(index, n);
  return note ? note.jump : null;
}

/** Where a back-link scrolls: that citation's position in the note. */
export function footnoteBackPos(index: FootnoteIndex, n: number, ordinal: number): number | null {
  const note = noteByNumber(index, n);
  const ref = note ? index.refs[note.refs[ordinal]] : undefined;
  return ref && ref.n === n && ref.ordinal === ordinal ? ref.from : null;
}

/** First ref whose end is past `pos`. Refs are in document order. */
function firstRefAt(refs: readonly FootnoteRef[], pos: number) {
  let lo = 0;
  let hi = refs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (refs[mid].to <= pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function refsBetween(refs: readonly FootnoteRef[], from: number, to: number) {
  const out: FootnoteRef[] = [];
  for (let i = firstRefAt(refs, from); i < refs.length && refs[i].from < to; i++) {
    const ref = refs[i];
    if (ref.from >= from && ref.to <= to) out.push(ref);
  }
  return out;
}

/**
 * What a callout or table is showing for the footnotes in `[from, to)`.
 * Empty when that block has none. The block is drawn again when this changes.
 */
export function footnoteBlockKey(state: EditorState, from: number, to: number): string {
  const index = footnotesIn(state);
  let s = "";
  for (const ref of refsBetween(index.refs, from, to)) {
    if (ref.n <= 0) continue;
    const note = noteByNumber(index, ref.n);
    s += `${ref.from - from}:${ref.n}:${ref.ordinal}:${note?.body ?? ""}\0`;
  }
  return s;
}

type Slice = {
  toLocal: (pos: number) => number | null;
  parent: FootnoteIndex;
  /** Parent-document span that can contain the fragment's citations. */
  from: number;
  to: number;
  /** Superscripts scroll inside the nearest embed, not the note on screen. */
  navEmbed: boolean;
};
type Lookup = { index: FootnoteIndex; labels: Map<string, number>; inside: FootnoteRef[]; navEmbed: boolean };
type Frame = { kind: "slice"; slice: Slice } | { kind: "lookup"; lookup: Lookup };

/** A table painted from a fragment, not from the note on screen. Positions are already local to that table. */
export interface FootnotePaint {
  parent: FootnoteIndex;
  navEmbed: boolean;
  spanFrom: number;
  spanTo: number;
  toLocal: (pos: number) => number | null;
}

const fragmentStates = new WeakMap<object, EditorState>();
const fragmentPaints = new WeakMap<object, FootnotePaint>();
let paintingFragment = false;

/** Remember the note a rendered callout was built from. The note on screen has none. */
export function rememberFragment(widget: object, state: EditorState) {
  fragmentStates.set(widget, state);
}

export function fragmentOf(widget: object): EditorState | null {
  return fragmentStates.get(widget) ?? null;
}

export function setFootnotePaint(widget: object, paint: FootnotePaint) {
  fragmentPaints.set(widget, paint);
}

export function footnotePaintOf(widget: object): FootnotePaint | null {
  return fragmentPaints.get(widget) ?? null;
}

export function fragmentPaintActive() {
  return paintingFragment;
}

export function duringFragmentPaint<T>(fn: () => T): T {
  const prev = paintingFragment;
  paintingFragment = true;
  try {
    return fn();
  } finally {
    paintingFragment = prev;
  }
}

/** The owning note's footnotes for a table in a rendered fragment, or null when the table is the note on screen. */
export function footnotePaintFor(state: EditorState, from: number, to: number): FootnotePaint | null {
  const active = frame;
  if (active?.kind === "slice") {
    const outer = active.slice;
    return {
      parent: outer.parent,
      navEmbed: outer.navEmbed,
      spanFrom: outer.from,
      spanTo: outer.to,
      toLocal: (pos) => {
        const local = outer.toLocal(pos);
        if (local == null || local < from || local > to) return null;
        return local - from;
      },
    };
  }
  if (!paintingFragment || state.facet(embedChain).length === 0) return null;
  return {
    parent: footnotesIn(state),
    navEmbed: true,
    spanFrom: from,
    spanTo: to,
    toLocal: (pos) => (pos >= from && pos <= to ? pos - from : null),
  };
}

export function withFootnotePaint<T>(paint: FootnotePaint, fn: () => T): T {
  const slice: Slice = {
    parent: paint.parent,
    navEmbed: paint.navEmbed,
    from: paint.spanFrom,
    to: paint.spanTo,
    toLocal: paint.toLocal,
  };
  return withFrame({ kind: "slice", slice }, fn);
}

let frame: Frame | null = null;

function withFrame<T>(next: Frame, fn: () => T): T {
  const prev = frame;
  frame = next;
  try {
    return fn();
  } finally {
    frame = prev;
  }
}

/** `doc` positions in `[origin, origin + length]` belong to the note at `origin`. */
export function withFootnoteSlice<T>(origin: number, length: number, parent: EditorState, fn: () => T): T {
  const index = footnotesIn(parent);
  const slice: Slice = {
    parent: index,
    from: origin,
    to: origin + length,
    navEmbed: parent.facet(embedChain).length > 0,
    toLocal: (pos) => (pos >= origin && pos <= origin + length ? pos - origin : null),
  };
  return withFrame({ kind: "slice", slice }, fn);
}

function segmentLocal(segs: { local: number; parent: number; len: number }[], pos: number) {
  let lo = 0;
  let hi = segs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (segs[mid].parent + segs[mid].len < pos) lo = mid + 1;
    else hi = mid;
  }
  const seg = segs[lo];
  if (!seg || pos < seg.parent) return null;
  const end = seg.parent + seg.len;
  if (pos < end || pos === end) return seg.local + (pos - seg.parent);
  return null;
}

/**
 * A callout's title or body, mapped back onto the note so `[^id]` keeps the note's number.
 * `origin` is where `raw` sits in the note. Without it, a callout whose text occurs once is found by searching.
 */
export function withCalloutFootnotes<T>(raw: string, part: "title" | "body", parent: EditorState, fn: () => T, origin?: number): T {
  if (!raw.includes("[^") && !raw.includes("^[")) return fn();
  const at = origin ?? locateUnique(parent.doc, raw);
  if (at == null || at < 0) return fn();
  const navEmbed = parent.facet(embedChain).length > 0;
  const slice = part === "title" ? titleSlice(raw, at, footnotesIn(parent), navEmbed) : bodySlice(raw, at, footnotesIn(parent), navEmbed);
  return slice ? withFrame({ kind: "slice", slice }, fn) : fn();
}

function locateUnique(doc: EditorState["doc"], raw: string) {
  const nl = raw.indexOf("\n");
  const first = nl < 0 ? raw : raw.slice(0, nl);
  let found = -1;
  for (let n = 1; n <= doc.lines; n++) {
    const line = doc.line(n);
    if (line.text !== first) continue;
    if (doc.sliceString(line.from, line.from + raw.length) !== raw) continue;
    if (found >= 0) return null;
    found = line.from;
  }
  return found < 0 ? null : found;
}

function titleSlice(raw: string, origin: number, parent: FootnoteIndex, navEmbed: boolean): Slice | null {
  const line = raw.split("\n", 1)[0];
  const m = /^\s*>\s?\[!([^\]\s]+)\]([+-]?)[ \t]*(.*)$/.exec(line);
  if (!m) return null;
  const rawTitle = m[3];
  const trimmed = rawTitle.trim();
  if (!trimmed || (!trimmed.includes("[^") && !trimmed.includes("^["))) return null;
  const lead = rawTitle.length - rawTitle.trimStart().length;
  const start = origin + (line.length - rawTitle.length + lead);
  const length = trimmed.length;
  return { parent, navEmbed, from: start, to: start + length, toLocal: (pos) => (pos >= start && pos <= start + length ? pos - start : null) };
}

function bodySlice(raw: string, origin: number, parent: FootnoteIndex, navEmbed: boolean): Slice | null {
  const lines = raw.split("\n");
  if (lines.length < 2) return null;
  const segs: { local: number; parent: number; len: number }[] = [];
  let local = 0;
  let parentLine = origin + lines[0].length + 1;
  let markers = false;
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const mark = /^\s*> ?/.exec(line);
    const col = mark ? mark[0].length : 0;
    const len = line.length - col;
    if (len) segs.push({ local, parent: parentLine + col, len });
    if (line.includes("[^") || line.includes("^[")) markers = true;
    local += len;
    if (i < lines.length - 1) {
      segs.push({ local, parent: parentLine + line.length, len: 1 });
      local += 1;
    }
    parentLine += line.length + 1;
  }
  if (!markers || !local) return null;
  const from = origin;
  const to = origin + raw.length;
  return { parent, navEmbed, from, to, toLocal: (pos) => segmentLocal(segs, pos) };
}

function project(slice: Slice, length: number): FootnoteRef[] {
  const out: FootnoteRef[] = [];
  for (const ref of refsBetween(slice.parent.refs, slice.from, slice.to)) {
    if (ref.n <= 0) continue;
    const from = slice.toLocal(ref.from);
    const to = slice.toLocal(ref.to);
    if (from == null || to == null || from >= to || from < 0 || to > length) continue;
    out.push({ ...ref, from, to });
  }
  return out;
}

const labelCache = new WeakMap<FootnoteIndex, Map<string, number>>();
const lookupCache = new WeakMap<FootnoteIndex, Map<number, Lookup>>();

function labelsOf(index: FootnoteIndex) {
  let labels = labelCache.get(index);
  if (labels) return labels;
  labels = new Map();
  for (const item of index.notes) if (item.label) labels.set(item.label, item.n);
  labelCache.set(index, labels);
  return labels;
}

function lookupFor(index: FootnoteIndex, note: FootnoteNote): Lookup {
  let cache = lookupCache.get(index);
  if (!cache) lookupCache.set(index, (cache = new Map()));
  const hit = cache.get(note.n);
  if (hit) return hit;
  let from = 0;
  let to = 0;
  if (note.label) {
    const def = index.byLabel.get(note.label);
    from = def?.bodyFrom ?? 0;
    to = def?.contentTo ?? 0;
  } else {
    const ref = index.refs[note.refs[0]];
    from = ref && !ref.label ? ref.from + 2 : 0;
    to = ref && !ref.label ? ref.to - 1 : 0;
  }
  const inside = refsBetween(index.refs, from, to).filter((ref) => ref.n > 0);
  const lookup = { index, labels: labelsOf(index), inside, navEmbed: false };
  cache.set(note.n, lookup);
  return lookup;
}

function applyLookup(own: FootnoteIndex, lookup: Lookup): FootnoteRef[] {
  const named = lookup.inside.filter((r) => r.label);
  const inlines = lookup.inside.filter((r) => !r.label);
  let ni = 0;
  let ii = 0;
  const out: FootnoteRef[] = [];
  for (const local of own.refs) {
    if (local.label) {
      const n = lookup.labels.get(local.label);
      if (!n) continue;
      const hit = named[ni]?.label === local.label ? named[ni++] : undefined;
      out.push({ ...local, n, ordinal: hit?.ordinal ?? 0 });
    } else if (local.n > 0) {
      const hit = inlines[ii++];
      out.push({ ...local, n: hit?.n ?? local.n, ordinal: hit?.ordinal ?? 0 });
    }
  }
  return out;
}

/** Render `note.body` with the note's numbers. The frame covers only the decorate pass. */
export function paintFootnote(parent: HTMLElement, view: EditorView, index: FootnoteIndex, note: FootnoteNote, navEmbed = false): Painted {
  const lookup = lookupFor(index, note);
  const painted = withFrame({ kind: "lookup", lookup: navEmbed ? { ...lookup, navEmbed } : lookup }, () => decorate(note.body, view, view.state.facet(embedChain)));
  paintLines(painted, parent);
  return painted;
}

/** Ordinals whose superscripts Reading view actually draws. Citations inside a hidden definition are left out. */
export function readingBackOrdinals(index: FootnoteIndex, n: number): number[] {
  const note = noteByNumber(index, n);
  if (!note) return [];
  const out: number[] = [];
  for (const at of note.refs) {
    const ref = index.refs[at];
    if (ref && readingRefVisible(index, ref)) out.push(ref.ordinal);
  }
  return out;
}

function readingRefVisible(index: FootnoteIndex, ref: FootnoteRef) {
  const def = defAt(index.defs, ref.from);
  if (!def) return true;
  if (def.duplicate || index.byLabel.get(def.label) !== def) return false;
  if (!index.notes.some((item) => item.label === def.label)) return false;
  return ref.from >= def.bodyFrom && ref.to <= def.contentTo;
}

function defAt(defs: readonly FootnoteDef[], pos: number) {
  let lo = 0;
  let hi = defs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (defs[mid].to <= pos) lo = mid + 1;
    else hi = mid;
  }
  const def = defs[lo];
  return def && pos >= def.from && pos < def.to ? def : null;
}

/** A row painted for this embed, not one that belongs to the note on screen. */
/** A superscript belongs to `scope` when that embed is the nearest one around it. The note on screen ignores every embed. */
export function footnoteInScope(el: Element, scope: ParentNode | null) {
  const nest = el.closest(".markdown-embed");
  if (!scope) return !nest;
  return nest === scope;
}

function inScope(scope: ParentNode, selector: string): HTMLElement | null {
  const all = scope.querySelectorAll<HTMLElement>(selector);
  for (const el of all) {
    if (!footnoteInScope(el, scope)) continue;
    return el;
  }
  return null;
}

function outsideEmbed(root: ParentNode, selector: string): HTMLElement | null {
  const all = root.querySelectorAll<HTMLElement>(selector);
  for (const el of all) if (!el.closest(".markdown-embed")) return el;
  return null;
}

function goTo(view: EditorView, n: number, scope: ParentNode | null) {
  if (scope) {
    inScope(scope, `[data-fn-def="${n}"]`)?.scrollIntoView({ block: "nearest" });
    return;
  }
  const index = footnotesIn(view.state);
  if (!noteByNumber(index, n)) return;
  if (view.state.facet(readingMode)) {
    const pos = view.state.doc.length;
    view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: "nearest" }) });
    const settle = () => outsideEmbed(view.dom, `[data-fn-def="${n}"]`)?.scrollIntoView({ block: "nearest" });
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(settle);
    else settle();
    return;
  }
  const jump = footnoteJump(index, n);
  if (jump == null) return;
  const pos = Math.max(0, Math.min(jump, view.state.doc.length));
  view.dispatch({ selection: { anchor: pos }, scrollIntoView: true, effects: EditorView.scrollIntoView(pos, { y: "nearest" }) });
  view.focus();
}

function goBack(view: EditorView, n: number, ordinal: number, scope: ParentNode | null) {
  const selector = `[data-fn-ref="${n}:${ordinal}"]`;
  const el = scope ? inScope(scope, selector) : outsideEmbed(view.dom, selector);
  // Reading view's citation may live in the footer, where the source position is a hidden definition.
  if (el && (scope || view.state.facet(readingMode))) {
    el.scrollIntoView({ block: "nearest" });
    return;
  }
  const pos = footnoteBackPos(footnotesIn(view.state), n, ordinal);
  if (pos == null) return;
  view.dispatch({ effects: EditorView.scrollIntoView(Math.max(0, Math.min(pos, view.state.doc.length)), { y: "nearest" }) });
}

const formatting = Decoration.mark({ class: "cm-formatting" });
const defLabel = Decoration.mark({ class: "cm-footnote-def" });
const BREAKS_ANYWHERE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/u;
const keepTogether = Decoration.mark({ class: "cm-footnote-keep", inclusiveEnd: true });

const graphemes = typeof Intl !== "undefined" && "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;
/** Whether the scan uses `Intl.Segmenter` (the tests turn it off to check the fallback). */
export const scan = { native: true };

/** Letters, numbers, punctuation, symbols and spaces (not line breaks: CR LF is one cluster). */
const BASE = /[\p{L}\p{N}\p{P}\p{S}\p{Zs}\t]/u;
/** Characters that never start a cluster of their own after a base: marks, joiners, variation selectors, skin tones, tags,
 *  and the letters that act as spacing marks (Thai and Lao sara am, halfwidth voiced marks) or conjoining jamo. */
const CONTINUES = /[\p{M}\p{Grapheme_Extend}\p{Emoji_Modifier}\u0e33\u0eb3\u1100-\u11ff\ua960-\ua97f\ud7b0-\ud7ff]/u;
/** Marks, joiners and skin tones: what can sit between the parts of a conjunct or an emoji ZWJ sequence. */
const MARK = /[\p{M}\p{Grapheme_Extend}\p{Emoji_Modifier}\u200c\u200d]/u;
/** Characters no context can join to a mark or a joiner before them: not a consonant of a script that forms conjuncts, not a
 *  pictograph. Letters of these scripts, ASCII and spaces. */
const AFTER_MARK = /[\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{Script=Armenian}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\x20-\x7e\p{Zs}]/u;
/** Whether the text breaks between two adjacent code points whatever comes before or after them, by the rules alone (the
 *  fallback without `Intl.Segmenter`). Only the plain cases are proved: a base (a letter, number, punctuation, symbol or
 *  space, not a Prepend letter, a conjoining jamo or a Hangul syllable, which can join a vowel after it in newer Unicode
 *  versions) followed by a letter, number, punctuation, symbol or space that does not continue a cluster, two flag halves
 *  never; and a mark or joiner followed by a letter of a script that forms no conjuncts and is no pictograph. */
function breaksBetween(a: string, b: string): boolean {
  if (!BASE.test(b) || CONTINUES.test(b)) return false;
  if (MARK.test(a)) return AFTER_MARK.test(b);
  const ca = a.codePointAt(0)!;
  if (!BASE.test(a) || CONTINUES.test(a) || ca === 0xd4e || (ca >= 0xac00 && ca <= 0xd7a3) || (ca >= 0x10000 && /\p{L}/u.test(a) && !/\p{Script=Han}/u.test(a))) return false;
  return !(/\p{Regional_Indicator}/u.test(a) && /\p{Regional_Indicator}/u.test(b));
}
/** The contexts that can join two code points the segmenter breaks between when they stand alone (UAX #29): a consonant and
 *  a virama before a mark or joiner and a consonant (an Indic conjunct, GB9c), and a pictograph before a joiner and a
 *  pictograph (an emoji ZWJ sequence, GB11). Flag halves are the other rule with context, and it only turns a join into a
 *  break, so a pair the segmenter joins is never taken for a break. */
const JOINING = ["\u0915\u094d", "\u{1F469}"];
function segmentsAt(text: string, at: number): boolean {
  return graphemes!.segment(text).containing(at)?.index === at;
}
/** Whether a boundary falls before `points[i]` whatever came before the window `points` was cut from. With `Intl.Segmenter`
 *  the segmenter itself is asked. A pair it joins is not a break (flag pairing could make one, from out of sight). The rules
 *  that look back (GB9c, GB11) reach only through the run of marks and joiners right before `points[i]` and the character
 *  before that run: when that character is in the window, the segmenter is asked with the real text from it, which is exact
 *  (`कु` before `क` breaks: no virama). When the run reaches the window's start, the context is out of sight and it is asked
 *  after each context that could join (JOINING). Without the segmenter `breaksBetween` decides. A lone surrogate (the half of
 *  a code point the window cut) proves nothing: the segmenter breaks after it, but the text does not. */
function provedBreak(points: string[], i: number, native: boolean): boolean {
  const a = points[i - 1], b = points[i];
  if (!graphemes || !native) return breaksBetween(a, b);
  if (/\p{Cs}/u.test(a) || /\p{Cs}/u.test(b) || !segmentsAt(a + b, a.length)) return false;
  let k = i - 1;
  while (k >= 0 && MARK.test(points[k])) k--;
  if (k >= 0 && !/\p{Cs}/u.test(points[k])) {
    const head = points.slice(k, i).join("");
    return segmentsAt(head + b, head.length);
  }
  return JOINING.every((c) => segmentsAt(c + a + b, c.length + a.length));
}
/** User-visible characters of a run that starts on a boundary. `Intl.Segmenter` where there is one. Without it (or with
 *  `native` false, for the tests) a break is made only where `breaksBetween` proves it: clusters can be longer than the real
 *  ones, never split one. */
export function splitClusters(text: string, native = true): string[] {
  if (graphemes && native) return Array.from(graphemes.segment(text), (part) => part.segment);
  const out: string[] = [];
  for (const ch of text) {
    const last = out[out.length - 1];
    if (last && !breaksBetween([...last].pop()!, ch)) out[out.length - 1] += ch;
    else out.push(ch);
  }
  return out;
}

/** The word before a marker and the punctuation right after it, so a line never breaks between them and the number
 *  (the widget's buffers leave a break opportunity on both sides of it). Capped: a long unbroken token may still break.
 *  The range is made of whole user-visible characters, and where a script breaks between any two of them only the one
 *  beside the marker belongs to it: the rest of the run can still wrap. When the 400 units before the marker begin mid-line
 *  they are read from the first place in them that `provedBreak` shows to be a boundary (asked of `Intl.Segmenter`, with the
 *  window's own text before it where that settles it, where there is one), so a flag, a joined emoji, a conjunct or a base
 *  with marks is never cut by where the window happens to start; ordinary text, marked or not, restarts within its first few
 *  characters. A window with no such place (flags or joined emoji alone) gives no mark on the near side. */
function wordAround(doc: Text, from: number, to: number): { from: number; to: number } | null {
  const line = doc.lineAt(from);
  const lo = Math.max(line.from, from - 400);
  let text = doc.sliceString(lo, from);
  if (lo > line.from) {
    const points = Array.from(text);
    let at = -1, units = 0;
    for (let i = 1; i < points.length && at < 0; i++) { units += points[i - 1].length; if (provedBreak(points, i, scan.native)) at = units; }
    text = at < 0 ? "" : text.slice(at);
  }
  const before = splitClusters(text, scan.native);
  const after = splitClusters(doc.sliceString(to, Math.min(line.to, to + 100)), scan.native);
  // The window can cut a cluster at its far end: that one is not used.
  if (to + 100 < line.to) after.pop();
  let start = before.length, behind = 0, end = 0;
  for (let n = 0; start > 0 && n < 24; n++) {
    const c = before[start - 1], breaks = BREAKS_ANYWHERE.test(c);
    if (/^\s/.test(c) || (breaks && n > 0)) break;
    start--;
    behind += c.length;
    if (breaks) break;
  }
  for (let n = 0; end < after.length && n < 12; n++) {
    if (/^\s/.test(after[end]) || BREAKS_ANYWHERE.test(after[end])) break;
    end++;
  }
  const ahead = after.slice(0, end).join("").length;
  return behind || ahead ? { from: from - behind, to: to + ahead } : null;
}
const defHide = Decoration.replace({ block: true });

class FootnoteRefWidget extends WidgetType {
  constructor(
    readonly n: number,
    readonly ordinal: number,
    readonly preview: FootnotePreview,
    readonly sig: string,
    /** An embedded note numbers itself and scrolls inside its own `.markdown-embed`. */
    readonly embedded = false,
  ) {
    super();
  }
  eq(other: FootnoteRefWidget) {
    return other.n === this.n && other.ordinal === this.ordinal && other.embedded === this.embedded && other.sig === this.sig;
  }
  toDOM(view: EditorView) {
    const sup = h("sup", { class: "cm-footnote-ref" });
    const a = h("a", {
      class: "cm-footnote",
      "data-fn": String(this.n),
      "data-fn-ref": `${this.n}:${this.ordinal}`,
      "aria-label": `Footnote ${this.n}`,
    }, String(this.n));
    a.setAttribute("href", "#");
    sup.append(a);
    previews.set(sup, this.preview);
    const stop = (e: MouseEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
    };
    a.addEventListener("mousedown", stop);
    a.addEventListener("click", (e) => {
      stop(e);
      const host = EditorView.findFromDOM(a) ?? view;
      goTo(host, this.n, this.embedded ? a.closest(".markdown-embed") : null);
    });
    return sup;
  }
  ignoreEvent() {
    return true;
  }
}

class FootnoteSectionWidget extends WidgetType {
  readonly sig: string;
  private painted: Painted[] = [];
  constructor(
    readonly index: FootnoteIndex,
    /** An embedded note's list scrolls inside its own `.markdown-embed`. */
    readonly embedded = false,
  ) {
    super();
    this.sig = index.sig;
    for (const note of index.notes) lookupFor(index, note);
  }
  eq(other: FootnoteSectionWidget) {
    return other.embedded === this.embedded && other.sig === this.sig;
  }
  toDOM(view: EditorView) {
    const ol = h("ol", { class: "cm-footnote-list" });
    const section = h("section", { class: "cm-footnotes", "aria-label": "Footnotes" }, ol);
    for (const note of this.index.notes) {
      const li = h("li", { "data-fn-def": String(note.n), value: String(note.n) });
      const body = h("div", { class: "cm-footnote-body" });
      this.painted.push(paintFootnote(body, view, this.index, note, this.embedded));
      const backs = h("span", { class: "cm-footnote-backs" });
      for (const at of note.refs) {
        const ref = this.index.refs[at];
        if (!ref || !readingRefVisible(this.index, ref)) continue;
        const id = `${note.n}:${ref.ordinal}`;
        const a = h("a", { class: "cm-footnote-back", "data-fn-back": id, "aria-label": "Back to reference" }, "↩");
        a.setAttribute("href", "#");
        a.addEventListener("mousedown", (e) => {
          e.preventDefault();
          e.stopPropagation();
        });
        a.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const host = EditorView.findFromDOM(a) ?? view;
          goBack(host, note.n, ref.ordinal, this.embedded ? a.closest(".markdown-embed") : null);
        });
        backs.append(a);
      }
      li.append(body, backs);
      ol.append(li);
    }
    return section;
  }
  destroy() {
    for (const painted of this.painted) release(painted);
    this.painted = [];
  }
  ignoreEvent(event: Event) {
    return !isLinkEvent(event);
  }
}

function readingBlocks(state: EditorState, index: FootnoteIndex): DecorationSet {
  if (!state.facet(readingMode)) return Decoration.none;
  const out: Range<Decoration>[] = [];
  const len = state.doc.length;
  for (const def of index.defs) {
    if (def.from >= 0 && def.to > def.from && def.to <= len) out.push(defHide.range(def.from, def.to));
  }
  if (index.notes.length) out.push(Decoration.widget({ widget: new FootnoteSectionWidget(index, false), block: true, side: 1 }).range(len));
  return out.length ? Decoration.set(out, true) : Decoration.none;
}

interface FootnoteField {
  index: FootnoteIndex;
  blocks: DecorationSet;
}

/** The note's footnotes. Reading view's hidden definitions and the list hang off this. */
export const footnotesField = StateField.define<FootnoteField>({
  create(state) {
    const index = scanFootnoteDoc(state.doc);
    return { index, blocks: readingBlocks(state, index) };
  },
  update(value, tr) {
    const readingSame = tr.startState.facet(readingMode) === tr.state.facet(readingMode);
    if (!tr.docChanged && readingSame) return value;
    const index = tr.docChanged ? advanceFootnotes(value.index, tr.newDoc, tr.changes, tr.startState.doc) : value.index;
    if (index === value.index && readingSame) return value;
    return { index, blocks: readingBlocks(tr.state, index) };
  },
  provide: (field) => EditorView.decorations.from(field, (value) => value.blocks),
});

export function footnotesIn(state: EditorState): FootnoteIndex {
  return state.field(footnotesField, false)?.index ?? scanFootnoteDoc(state.doc);
}

/** Tables and callouts the main editor is drawing in `ranges`, so a superscript is not placed under the widget. */
function drawnCovers(state: EditorState, ranges: readonly { from: number; to: number }[], sel: readonly { from: number; to: number }[], reading: boolean, tableLine: number | null) {
  const covers: { from: number; to: number }[] = [];
  const src = tableLine;
  for (const range of ranges) {
    syntaxTree(state).iterate({
      from: range.from,
      to: range.to,
      enter(n) {
        if (n.name !== "Table" && n.name !== "Blockquote") return;
        const start = state.doc.lineAt(n.from);
        const callout = n.name === "Blockquote" && /^\s*>\s?\[!/.test(start.text);
        if (n.name !== "Table" && !callout) return;
        const end = state.doc.lineAt(Math.min(n.to, state.doc.length)).to;
        const touches = sel.some((r) => r.from <= end && r.to >= start.from);
        const editing = !reading && touches && (n.name !== "Table" || src === start.from);
        if (!editing) covers.push({ from: start.from, to: end });
        return false;
      },
    });
  }
  return (from: number, to: number) => covers.some((c) => from >= c.from && to <= c.to);
}

function firstDefAt(defs: readonly FootnoteDef[], pos: number) {
  let lo = 0;
  let hi = defs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (defs[mid].labelTo <= pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function insideDef(defs: readonly FootnoteDef[], from: number, to: number) {
  let lo = 0;
  let hi = defs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (defs[mid].to <= from) lo = mid + 1;
    else hi = mid;
  }
  const def = defs[lo];
  return !!def && from >= def.from && to <= def.to;
}

/**
 * Inline superscripts for `ranges`, plus definition-label marks in Live Preview.
 * Reading view's hidden definitions and the list are the field's decorations,
 * except in a rendered embed (no editor view of its own), which gets them here.
 * `tableLine` is the table whose source the main editor is showing, if any.
 * The caller passes it so this module does not import the table editor.
 */
export function footnoteDecorations(
  state: EditorState,
  view: EditorView,
  ranges: readonly { from: number; to: number }[],
  sel: readonly { from: number; to: number }[],
  reading: boolean,
  tableLine: number | null = null,
): Range<Decoration>[] {
  const active = frame;
  const len = state.doc.length;
  let index: FootnoteIndex;
  let refs: FootnoteRef[];
  let skipInDefs = false;
  let hideDefs = false;
  let section = false;
  let dim = false;
  let embedded = false;
  if (active?.kind === "slice") {
    index = active.slice.parent;
    refs = project(active.slice, len);
    embedded = active.slice.navEmbed;
  } else if (active?.kind === "lookup") {
    index = active.lookup.index;
    refs = applyLookup(footnotesIn(state), active.lookup);
    embedded = active.lookup.navEmbed;
  } else if (state !== view.state) {
    index = footnotesIn(state);
    refs = index.refs;
    skipInDefs = true;
    hideDefs = true;
    section = true;
    embedded = true;
  } else {
    index = footnotesIn(state);
    refs = index.refs;
    skipInDefs = reading;
    dim = !reading;
  }
  const sig = index.sig;
  const skipDrawn = state === view.state && !active ? drawnCovers(state, ranges, sel, reading, tableLine) : () => false;
  const out: Range<Decoration>[] = [];
  const reveal = (from: number, to: number) => !reading && sel.some((r) => r.from <= to && r.to >= from);
  const ordered = ranges.length < 2 ? ranges : [...ranges].sort((a, b) => a.from - b.from);
  for (const range of ordered) {
    for (let i = firstRefAt(refs, range.from); i < refs.length && refs[i].from < range.to; i++) {
      const ref = refs[i];
      if (ref.n <= 0 || ref.from >= ref.to || ref.from < 0 || ref.to > len) continue;
      if (ref.to <= range.from) continue;
      if (skipInDefs && insideDef(index.defs, ref.from, ref.to)) continue;
      if (skipDrawn(ref.from, ref.to)) continue;
      const note = noteByNumber(index, ref.n);
      if (!note) continue;
      if (!active && reveal(ref.from, ref.to)) out.push(formatting.range(ref.from, ref.to));
      else {
        const keep = wordAround(state.doc, ref.from, ref.to);
        if (keep) out.push(keepTogether.range(keep.from, keep.to));
        out.push(Decoration.replace({ widget: new FootnoteRefWidget(ref.n, ref.ordinal, { body: note.body, index, note }, sig, embedded) }).range(ref.from, ref.to));
      }
    }
  }
  if (dim) {
    let marked = -1;
    for (const range of ordered) {
      for (let i = firstDefAt(index.defs, range.from); i < index.defs.length && index.defs[i].labelFrom < range.to; i++) {
        const def = index.defs[i];
        if (def.labelFrom === marked || def.labelFrom >= def.labelTo || def.labelTo <= range.from || skipDrawn(def.labelFrom, def.labelTo)) continue;
        marked = def.labelFrom;
        out.push((reveal(def.labelFrom, def.labelTo) ? formatting : defLabel).range(def.labelFrom, def.labelTo));
      }
    }
  }
  if (hideDefs) {
    for (const def of index.defs) {
      if (def.from >= 0 && def.to > def.from && def.to <= len) out.push(defHide.range(def.from, def.to));
    }
  }
  if (section && index.notes.length) out.push(Decoration.widget({ widget: new FootnoteSectionWidget(index, true), block: true, side: 1 }).range(len));
  return out;
}
