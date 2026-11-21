// Superscripts, dimmed definition labels, and the Reading-view list.
// The note's text never changes. Numbers come from footnotes.ts.
//
// A table cell or a callout body is a fragment of the note. While that
// fragment is decorated, a slice frame lends it the note's numbers.
// An embedded note is its own document and numbers itself. The list at
// the end, and a hover preview, render a definition's body with a lookup
// frame so a nested [^id] keeps the note's number.

import { syntaxTree } from "@codemirror/language";
import { EditorState, StateField, type Range } from "@codemirror/state";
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

type Slice = { toLocal: (pos: number) => number | null; parent: FootnoteIndex };
type Lookup = { index: FootnoteIndex; labels: Map<string, number>; inside: FootnoteRef[] };
type Frame = { kind: "slice"; slice: Slice } | { kind: "lookup"; lookup: Lookup };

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
    toLocal: (pos) => (pos >= origin && pos <= origin + length ? pos - origin : null),
  };
  return withFrame({ kind: "slice", slice }, fn);
}

function segmentLocal(segs: { local: number; parent: number; len: number }[], pos: number) {
  for (let i = 0; i < segs.length; i++) {
    const seg = segs[i];
    const end = seg.parent + seg.len;
    if (pos >= seg.parent && pos < end) return seg.local + (pos - seg.parent);
    if (pos === end) return seg.local + seg.len;
  }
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
  const slice = part === "title" ? titleSlice(raw, at, footnotesIn(parent)) : bodySlice(raw, at, footnotesIn(parent));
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

function titleSlice(raw: string, origin: number, parent: FootnoteIndex): Slice | null {
  const line = raw.split("\n", 1)[0];
  const m = /^\s*>\s?\[!([^\]\s]+)\]([+-]?)[ \t]*(.*)$/.exec(line);
  if (!m) return null;
  const rawTitle = m[3];
  const trimmed = rawTitle.trim();
  if (!trimmed || (!trimmed.includes("[^") && !trimmed.includes("^["))) return null;
  const lead = rawTitle.length - rawTitle.trimStart().length;
  const start = origin + (line.length - rawTitle.length + lead);
  const length = trimmed.length;
  return { parent, toLocal: (pos) => (pos >= start && pos <= start + length ? pos - start : null) };
}

function bodySlice(raw: string, origin: number, parent: FootnoteIndex): Slice | null {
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
  return { parent, toLocal: (pos) => segmentLocal(segs, pos) };
}

function project(slice: Slice, length: number): FootnoteRef[] {
  const out: FootnoteRef[] = [];
  for (const ref of slice.parent.refs) {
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
  const lookup = { index, labels: labelsOf(index), inside };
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
export function paintFootnote(parent: HTMLElement, view: EditorView, index: FootnoteIndex, note: FootnoteNote): Painted {
  const painted = withFrame({ kind: "lookup", lookup: lookupFor(index, note) }, () => decorate(note.body, view, view.state.facet(embedChain)));
  paintLines(painted, parent);
  return painted;
}

/** A row painted for this embed, not one that belongs to the note on screen. */
function inScope(scope: ParentNode, selector: string): HTMLElement | null {
  return scope.querySelector<HTMLElement>(selector);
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
  if (scope) {
    inScope(scope, `[data-fn-ref="${n}:${ordinal}"]`)?.scrollIntoView({ block: "nearest" });
    return;
  }
  const pos = footnoteBackPos(footnotesIn(view.state), n, ordinal);
  if (pos == null) return;
  view.dispatch({ effects: EditorView.scrollIntoView(Math.max(0, Math.min(pos, view.state.doc.length)), { y: "nearest" }) });
}

const formatting = Decoration.mark({ class: "cm-formatting" });
const defLabel = Decoration.mark({ class: "cm-footnote-def" });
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
      href: "#",
      "data-fn": String(this.n),
      "data-fn-ref": `${this.n}:${this.ordinal}`,
      "aria-label": `Footnote ${this.n}`,
    }, String(this.n));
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
      this.painted.push(paintFootnote(body, view, this.index, note));
      const backs = h("span", { class: "cm-footnote-backs" });
      for (const at of note.refs) {
        const ref = this.index.refs[at];
        if (!ref) continue;
        const id = `${note.n}:${ref.ordinal}`;
        const a = h("a", { class: "cm-footnote-back", href: "#", "data-fn-back": id, "aria-label": "Back to reference" }, "↩");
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

function hits(ranges: readonly { from: number; to: number }[], from: number, to: number) {
  return ranges.some((r) => from < r.to && to > r.from);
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
  if (active?.kind === "slice") {
    index = active.slice.parent;
    refs = project(active.slice, len);
  } else if (active?.kind === "lookup") {
    index = active.lookup.index;
    refs = applyLookup(footnotesIn(state), active.lookup);
  } else if (state !== view.state) {
    index = footnotesIn(state);
    refs = index.refs;
    skipInDefs = true;
    hideDefs = true;
    section = true;
  } else {
    index = footnotesIn(state);
    refs = index.refs;
    skipInDefs = reading;
    dim = !reading;
  }
  const sig = index.sig;
  const embedded = section;
  const skipDrawn = state === view.state && !active ? drawnCovers(state, ranges, sel, reading, tableLine) : () => false;
  const out: Range<Decoration>[] = [];
  const reveal = (from: number, to: number) => !reading && sel.some((r) => r.from <= to && r.to >= from);
  const ordered = ranges.length < 2 ? ranges : [...ranges].sort((a, b) => a.from - b.from);
  let cursor = 0;
  let emitted = -1;
  for (const range of ordered) {
    if (cursor < refs.length && refs[cursor].from >= range.to) continue;
    while (cursor < refs.length && refs[cursor].to <= range.from) cursor++;
    for (let i = cursor; i < refs.length && refs[i].from < range.to; i++) {
      if (i <= emitted) continue;
      emitted = i;
      const ref = refs[i];
      if (ref.n <= 0 || ref.from >= ref.to || ref.from < 0 || ref.to > len) continue;
      if (ref.to <= range.from) continue;
      if (skipInDefs && insideDef(index.defs, ref.from, ref.to)) continue;
      if (skipDrawn(ref.from, ref.to)) continue;
      const note = noteByNumber(index, ref.n);
      if (!note) continue;
      if (!active && reveal(ref.from, ref.to)) out.push(formatting.range(ref.from, ref.to));
      else out.push(Decoration.replace({ widget: new FootnoteRefWidget(ref.n, ref.ordinal, { body: note.body, index, note }, sig, embedded) }).range(ref.from, ref.to));
    }
  }
  if (dim) {
    for (const def of index.defs) {
      if (def.labelFrom >= def.labelTo || !hits(ranges, def.labelFrom, def.labelTo) || skipDrawn(def.labelFrom, def.labelTo)) continue;
      out.push((reveal(def.labelFrom, def.labelTo) ? formatting : defLabel).range(def.labelFrom, def.labelTo));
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
