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

/** Changes when any footnote's number or text changes, so a stale hover is redrawn. */
function signature(index: FootnoteIndex) {
  let s = "";
  for (const note of index.notes) s += `${note.n}\0${note.refs.length}\0${note.body}\0`;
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

/** A callout's title or body, mapped back onto the note so `[^id]` keeps the note's number. */
export function withCalloutFootnotes<T>(raw: string, part: "title" | "body", parent: EditorState, fn: () => T): T {
  if (!raw.includes("[^") && !raw.includes("^[")) return fn();
  const origin = locateUnique(parent.doc, raw);
  if (origin == null) return fn();
  const slice = part === "title" ? titleSlice(raw, origin, footnotesIn(parent)) : bodySlice(raw, origin, footnotesIn(parent));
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

function lookupFor(index: FootnoteIndex, note: FootnoteNote): Lookup {
  const labels = new Map<string, number>();
  for (const item of index.notes) if (item.label) labels.set(item.label, item.n);
  let from = 0;
  let to = 0;
  if (note.label) {
    const def = index.byLabel.get(note.label);
    from = def?.bodyFrom ?? 0;
    to = def?.contentTo ?? 0;
  } else {
    const ref = index.refs.find((r) => r.n === note.n && !r.label);
    from = ref ? ref.from + 2 : 0;
    to = ref ? ref.to - 1 : 0;
  }
  const inside = index.refs.filter((r) => r.n > 0 && r.from >= from && r.to <= to);
  return { index, labels, inside };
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

function goTo(view: EditorView, n: number) {
  const index = footnotesIn(view.state);
  const note = index.notes.find((item) => item.n === n);
  if (!note) return;
  if (view.state.facet(readingMode)) {
    view.dom.querySelector(`[data-fn-def="${n}"]`)?.scrollIntoView({ block: "nearest" });
    return;
  }
  const pos = Math.max(0, Math.min(note.jump, view.state.doc.length));
  view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
  view.focus();
}

function goBack(view: EditorView, id: string) {
  view.dom.querySelector(`[data-fn-ref="${id}"]`)?.scrollIntoView({ block: "nearest" });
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
  ) {
    super();
  }
  eq(other: FootnoteRefWidget) {
    return other.n === this.n && other.ordinal === this.ordinal && other.sig === this.sig;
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
      goTo(EditorView.findFromDOM(a) ?? view, this.n);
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
  constructor(readonly index: FootnoteIndex) {
    super();
    this.sig = signature(index);
  }
  eq(other: FootnoteSectionWidget) {
    return other.sig === this.sig;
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
          goBack(EditorView.findFromDOM(a) ?? view, id);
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
  if (index.notes.length) out.push(Decoration.widget({ widget: new FootnoteSectionWidget(index), block: true, side: 1 }).range(len));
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
  return defs.some((def) => from >= def.from && to <= def.to);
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
  const sig = signature(index);
  const skipDrawn = state === view.state && !active ? drawnCovers(state, ranges, sel, reading, tableLine) : () => false;
  const out: Range<Decoration>[] = [];
  const reveal = (from: number, to: number) => !reading && sel.some((r) => r.from <= to && r.to >= from);
  for (const ref of refs) {
    if (ref.n <= 0 || ref.from >= ref.to || ref.from < 0 || ref.to > len) continue;
    if (skipInDefs && insideDef(index.defs, ref.from, ref.to)) continue;
    if (skipDrawn(ref.from, ref.to) || !hits(ranges, ref.from, ref.to)) continue;
    const note = index.notes.find((item) => item.n === ref.n);
    if (!note) continue;
    if (!active && reveal(ref.from, ref.to)) out.push(formatting.range(ref.from, ref.to));
    else out.push(Decoration.replace({ widget: new FootnoteRefWidget(ref.n, ref.ordinal, { body: note.body, index, note }, sig) }).range(ref.from, ref.to));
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
  if (section && index.notes.length) out.push(Decoration.widget({ widget: new FootnoteSectionWidget(index), block: true, side: 1 }).range(len));
  return out;
}
