// Markdown drawn once, read-only, the way Reading view draws it: what a
// callout's body, a table's cells or an embedded note show. There is no
// second renderer: a throwaway EditorState of the text is decorated by the
// same code as Live Preview and the block widgets (they register here with
// paintWith), and those decorations are painted into plain DOM, lines as
// .cm-line, marks as spans, widgets as their own DOM. Also what the drawn
// widgets (callouts, tables, embeds) share: letting go of what they drew,
// "Edit this block", and a click that puts the caret in their source.

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { EditorState, type Extension, Facet, type Range, RangeSet } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { Decoration, type DecorationSet, type EditorView, WidgetType } from "@codemirror/view";
import { h, iconButton } from "../shell/dom";
import { icon, type IconName } from "../shell/icons";
import { markdownSyntax } from "./syntax";

/** Reading view: render everything, as if the selection touched nothing. */
export const readingMode = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) });

/** The notes an embed is drawn inside of, outermost first (not counting the note on screen): the cycle and depth guard. */
export const embedChain = Facet.define<readonly string[], readonly string[]>({ combine: (v) => v[0] ?? [] });

type Decorator = (state: EditorState, view: EditorView) => Range<Decoration>[];
const decorators: Decorator[] = [];
let extensions: Extension[] = [];

/** Register a source of decorations (and what its state needs) for rendered text. */
export function paintWith(decorate: Decorator, ext: Extension = []) {
  decorators.push(decorate);
  extensions = [...extensions, ext];
}

// Reading view's rhythm, as in Obsidian's: blocks 16px apart however many
// blank lines are between them, 40px above a heading. Lines are marked:
// cm-blank, a blank line between blocks (the first of a run is the gap; the
// rest, cm-blank-more, take no room); cm-block-start, a block right under
// another with no blank line between; cm-after-blank, a heading under a gap.
// In the editor a block right under another gets a spacer widget above it
// instead, so the gap is outside the block (a fence's background, a quote's
// bar) and is there above a block drawn as a widget (a callout, a formula).
// styles/editor.css spaces Reading view's own lines with heights and padding
// (CodeMirror measures a line's border box, so never margins), styles/blocks.css
// rendered text (callout bodies, embedded notes, widgets in them) with margins.
const rhythmLine = (cls: string) => Decoration.line({ class: cls });
const RHYTHM = { blank: rhythmLine("cm-blank"), more: rhythmLine("cm-blank cm-blank-more"), tight: rhythmLine("cm-block-start"), spaced: rhythmLine("cm-after-blank") };

class GapWidget extends WidgetType {
  constructor(readonly heading: boolean) { super(); }
  eq(other: GapWidget) { return other.heading === this.heading; }
  toDOM() { return h("div", { class: this.heading ? "cm-rhythm-gap is-heading" : "cm-rhythm-gap", "aria-hidden": "true" }); }
  get estimatedHeight() { return this.heading ? 24 : 16; }
  ignoreEvent() { return false; }
}
const GAP = [false, true].map((heading) => Decoration.widget({ widget: new GapWidget(heading), block: true, side: -1 }));

/** Top-level blocks Reading view hides (blocks.ts, footnoteView.ts): they take no part in the rhythm,
 *  as if they were not there, blank lines around them included. */
const HIDDEN_IN_READING = new Set(["CommentBlock", "FootnoteDef"]);

/** A block's id on its own line, under the block (a fence, a table, a quote): hidden in Reading view too (livePreview.ts). */
const loneBlockId = (state: EditorState, n: SyntaxNode) =>
  n.name === "Paragraph" && state.sliceDoc(n.from, n.from + 1) === "^" && /^\^[A-Za-z0-9-]+\s*$/.test(state.sliceDoc(n.from, n.to));

/** The rhythm marks of the lines from `from` to `to` (`bodyFrom`: where the markdown starts, after the
 *  frontmatter). `marks`: "classes", every mark as a line class (rendered text); "lines", the line classes
 *  but for blocks right under another (an editor's view plugin); "gaps", only their spacer widgets (block
 *  widgets, which CodeMirror takes only from a state field: livePreview.ts readingGaps).
 *  It walks the parsed tree's top-level blocks (the lines past what is parsed get only blank-line marks),
 *  starting from the last one shown before `from`, so the work is the blocks in the range, not the note. */
export function rhythm(state: EditorState, from: number, to: number, bodyFrom = 0, marks: "classes" | "lines" | "gaps" = "classes"): Range<Decoration>[] {
  const doc = state.doc;
  if (bodyFrom > doc.length) return [];
  const top = syntaxTree(state).topNode;
  const hidden = state.facet(readingMode) ? (n: SyntaxNode) => HIDDEN_IN_READING.has(n.name) || loneBlockId(state, n) : () => false;
  const lo = doc.lineAt(Math.max(from, bodyFrom)).number;
  const hi = doc.lineAt(Math.min(Math.max(to, bodyFrom), doc.length)).number;
  const out: Range<Decoration>[] = [];
  // The last block shown that starts before line `lo` (the context: is there a block above, and blank lines since?).
  let prev: SyntaxNode | null = top.childBefore(doc.line(lo).from);
  while (prev && (prev.from < bodyFrom || hidden(prev))) prev = prev.from < bodyFrom ? null : prev.prevSibling;
  let next: SyntaxNode | null = prev ? prev.nextSibling : top.firstChild;
  while (next && next.from < bodyFrom) next = next.nextSibling;
  let line = prev ? doc.lineAt(prev.to).number + 1 : doc.lineAt(bodyFrom).number; // the first line not yet walked
  let blanks = 0; // blank lines shown since the last block shown
  const blank = (n: number) => {
    if (n >= lo && n <= hi && marks !== "gaps") out.push((blanks ? RHYTHM.more : RHYTHM.blank).range(doc.line(n).from));
    blanks++;
  };
  for (; next && line <= hi; next = next.nextSibling) {
    const start = doc.lineAt(next.from).number;
    for (; line < start; line++) blank(line);
    line = Math.max(line, doc.lineAt(next.to).number + 1);
    if (hidden(next)) continue;
    if (prev && start >= lo && start <= hi) {
      const heading = /Heading/.test(next.name);
      const at = doc.line(start).from;
      if (!blanks) {
        if (marks === "gaps") out.push(GAP[+heading].range(at));
        else if (marks === "classes") out.push(RHYTHM.tight.range(at));
      } else if (heading && marks !== "gaps") out.push(RHYTHM.spaced.range(at));
    }
    prev = next;
    blanks = 0;
  }
  // After the last parsed block: blank lines get their marks; text not parsed yet gets none.
  for (; line <= hi; line++) {
    if (doc.line(line).text.trim()) blanks = 0;
    else blank(line);
  }
  return out;
}

const cleanups = new WeakMap<Element, () => void>();

/** Run `fn` when `dom`, a DrawnWidget's, is destroyed. */
export function onDestroy(dom: Element, fn: () => void) {
  cleanups.set(dom, fn);
}

/** Whether markdown may contain an embed, wikilink, or inline link whose drawing depends on vault files. */
export const hasFileRef = (text: string) => text.includes("![") || text.includes("[[") || text.includes("](");

/** Clicks on links inside a widget go to Live Preview's link handling; anything else is the widget's. */
export const isLinkEvent = (e: Event) => !!(e.target as Element).closest?.("[data-href]");

/** A widget drawn from plain fields (equal when they are), that lets go of what it drew (onDestroy). */
export abstract class DrawnWidget extends WidgetType {
  eq(other: WidgetType) {
    return other.constructor === this.constructor && JSON.stringify(other) === JSON.stringify(this);
  }
  destroy(dom: HTMLElement) {
    cleanups.get(dom)?.();
    cleanups.delete(dom);
  }
  ignoreEvent(e: Event) {
    return !isLinkEvent(e);
  }
}

export const widgetAction = (label: string, name: IconName) => iconButton(icon(name), label, undefined, "embed-action");
/** "Edit this block" (after an image's "Zoom in"), top right of an image, callout or table on hover. */
export const editButton = (...before: HTMLElement[]) => h("div", { class: "embed-actions" }, ...before, widgetAction("Edit this block", "code-xml"));

/** Put the caret at a document position or pointer coordinates (including the note's margins). */
export function editAt(view: EditorView, pos: number | { x: number; y: number }) {
  const anchor = typeof pos === "number" ? pos : view.posAtCoords(pos, false) ?? view.state.doc.length;
  // A press at coordinates is a pointer selection (a table that ends the note acts on it: tableKeys).
  view.dispatch({ selection: { anchor }, scrollIntoView: true, ...(typeof pos === "number" ? {} : { userEvent: "select.pointer" }) });
  view.focus();
}

/** Ticking line `line` of a note's text: where its task's box is and what it becomes (null: not a task). */
export function toggledTask(text: string, line: number): { at: number; insert: string } | null {
  const lines = text.split("\n");
  const m = /^([ \t>]*(?:[-*+]|\d+[.)])[ \t]+\[)([^\]\n])\]/.exec(lines[line] ?? "");
  if (!m) return null;
  const at = lines.slice(0, line).reduce((n, l) => n + l.length + 1, 0) + m[1].length;
  return { at, insert: m[2] === " " ? "x" : " " };
}

/** Tick the task on line `n` (from 1) of the editor's note. */
export function tickLine(view: EditorView, n: number) {
  const line = view.state.doc.line(n);
  const tick = toggledTask(line.text, 0);
  if (!tick) return;
  view.dispatch({ changes: { from: line.from + tick.at, to: line.from + tick.at + 1, insert: tick.insert }, userEvent: "input.toggle" });
  // Ctrl+Z takes the tick back, wherever the keyboard was (a sidebar, nothing); a card on a canvas stays unopened.
  if (!view.hasFocus && !view.state.facet(readingMode) && !view.dom.closest(".canvas-node")) view.focus();
}

/** Where a block widget drawn inside rendered text (an embed, a callout) sends a tick: to that text's onTask, by its own line. */
const outerTasks = new WeakMap<Element, (line: number) => void>();

/** A callout or a table, drawn in place of its lines (blocks.ts) from their text. */
export abstract class BlockWidget extends DrawnWidget {
  /** Where this block sits in the note. Not part of equality: moving it does not redraw it. */
  origin = -1;
  /** Footnote numbers and previews this block is showing. A change draws it again. */
  readonly fnKey: string;
  constructor(
    readonly text: string,
    readonly chain: readonly string[],
    /** Bumped to draw it again when files its embeds point at may have changed. */
    readonly files = 0,
    origin = -1,
    fnKey = "",
  ) {
    super();
    this.fnKey = fnKey;
    Object.defineProperty(this, "origin", { value: origin, writable: true, enumerable: false, configurable: true });
  }
  /** The text first: CodeMirror asks many times per change, and writing out a long table for each took most of its time (S1208 TH review r3). */
  eq(other: WidgetType) {
    return other instanceof BlockWidget && other.text === this.text && super.eq(other);
  }
  /**
   * Its box, with "Edit this block": a click on it (not on a link, nor one
   * `own` takes) puts the caret in its source at `pos`, outside Reading view.
   */
  protected box(view: EditorView, cls: string, content: HTMLElement, pos: (e: MouseEvent, dom: HTMLElement) => number, own?: (e: MouseEvent) => boolean) {
    const dom = h("div", { class: cls }, content, editButton());
    dom.addEventListener("mousedown", (e) => {
      if (e.defaultPrevented || e.button !== 0 || isLinkEvent(e)) return;
      if (!own?.(e)) {
        if (view.state.facet(readingMode)) return;
        editAt(view, pos(e, dom));
      }
      e.preventDefault();
    });
    return dom;
  }
  /** Tick the task on line `line` (from 0) of its text, `dom`: where it is drawn inside of, or the note on screen. */
  protected tick(view: EditorView, dom: HTMLElement, line: number) {
    const outer = outerTasks.get(dom);
    if (outer) outer(line);
    else tickLine(view, view.state.doc.lineAt(view.posAtDOM(dom)).number + line);
  }
}

/** Decorated text, ready to paint; `widgets` collects what was drawn, so it can be let go of. */
export interface Painted {
  state: EditorState;
  decos: DecorationSet;
  view: EditorView;
  widgets: [WidgetType, HTMLElement][];
  /** Ticking a task's box (by its line, from 0); without it the boxes are disabled. */
  onTask?: (line: number) => void;
  /**
   * Set by a block painted from the note's own text (a table, a callout): the widget `dom` it
   * draws (what its `toDOM` returned), and where an offset into this text is in that widget's
   * text, or null where it has none. Unset for text from elsewhere (another note, a preview).
   */
  home?: { dom: HTMLElement; at: (pos: number) => number | null };
}

/** For each widget painted from text, the painting and its offset there. */
const paintedAt = new WeakMap<HTMLElement, { p: Painted; at: number }>();
/** For each run of text a painting wrote, the painting and where the text is in it: a run is its source, letter for letter. */
const textAt = new WeakMap<Text, { p: Painted; at: number }>();

/**
 * Where the `length` characters of source that a widget's `dom` was drawn from are in `view`'s
 * note: by the editor's own position when the editor drew it, or through each painter it sits in
 * (a PDF in a table in a callout); `painted` when it went through a painter. Null when it is not
 * drawn from the note's text in this editor.
 */
export function sourceSpan(view: EditorView, dom: HTMLElement, length: number): { from: number; to: number; painted: boolean } | null {
  if (!dom.isConnected || !view.contentDOM.contains(dom)) return null;
  return toNote(dom, 0, length, (el) => view.posAtDOM(el));
}

/**
 * The place in `view`'s note of what `dom` is drawn in: its own, or that of the nearest thing around it which is the
 * note's (the embed, for what another file's text drew). The editor alone would give the start of the block it drew
 * itself: a callout's first line, for an embed in it (S1208 TH review r7).
 */
export function hostPos(view: EditorView, dom: HTMLElement): number {
  for (let el: HTMLElement | null = dom; el && el !== view.contentDOM; el = el.parentElement) {
    const span = paintedAt.has(el) ? sourceSpan(view, el, 0) : null;
    if (span) return span.from;
  }
  return view.posAtDOM(dom);
}

/** Where a run of painted text is in `view`'s note, as `sourceSpan`. `start` gives a widget's place in the note. */
export function textSpan(node: Text, start: (dom: HTMLElement) => number): { from: number; to: number } | null {
  const run = textAt.get(node);
  const from = run?.p.home?.at(run.at);
  // A run is within one line, so it is as long in the text around it.
  return from == null ? null : toNote(run!.p.home!.dom, from, from + node.length, start);
}

/** Where in `view`'s note the painted character at these coordinates is; null when no painted text of the note is there. */
export function textPosAt(view: EditorView, x: number, y: number): number | null {
  const at = document.caretRangeFromPoint(x, y);
  if (!(at?.startContainer instanceof Text)) return null;
  const span = textSpan(at.startContainer, (dom) => view.posAtDOM(dom));
  return span && Math.min(span.from + at.startOffset, span.to);
}

/** `from`–`to` in the text of the widget `el`, through each painter it sits in, in the note. */
function toNote(el: HTMLElement, from: number, to: number, start: (dom: HTMLElement) => number) {
  for (let depth = 0; depth < 16; depth++) {
    const painted = paintedAt.get(el);
    if (!painted) {
      const base = start(el);
      return { from: base + from, to: base + to, painted: depth > 0 };
    }
    const home = painted.p.home;
    const f = home?.at(painted.at + from), t = home?.at(painted.at + to);
    if (f == null || t == null || !home) return null;
    from = f;
    to = t;
    el = home.dom;
  }
  return null;
}

/** Decorate `doc` as Reading view would, for the editor `view` (its links and files), inside the embeds in `chain`. */
export function decorate(doc: string, view: EditorView, chain: readonly string[], onTask?: (line: number) => void): Painted {
  const state = EditorState.create({ doc, extensions: [markdownSyntax, embedChain.of(chain), extensions] });
  ensureSyntaxTree(state, doc.length, 1000);
  return { state, decos: RangeSet.of(decorators.flatMap((d) => d(state, view)), true), view, widgets: [], onTask };
}

/** Let go of everything a painting drew (images, watched notes). */
export function release(p: Painted) {
  for (const [widget, dom] of p.widgets) widget.destroy(dom);
  p.widgets = [];
}

function widgetDom(p: Painted, widget: WidgetType, pos: number): HTMLElement {
  const dom = widget.toDOM(p.view);
  // A task's checkbox would toggle the note on screen, not this text: it goes to onTask, ahead of the widget's own handler.
  const { onTask } = p;
  if (widget instanceof BlockWidget && onTask) {
    const at = p.state.doc.lineAt(pos).number - 1;
    outerTasks.set(dom, (line) => onTask(at + line));
  } else if (dom instanceof HTMLInputElement && !onTask) dom.disabled = true;
  else if (dom instanceof HTMLInputElement && onTask) {
    dom.addEventListener(
      "mousedown",
      (e) => {
        e.stopImmediatePropagation();
        if (e.button !== 0) return;
        e.preventDefault();
        onTask(p.state.doc.lineAt(pos).number - 1);
      },
      true,
    );
  }
  p.widgets.push([widget, dom]);
  paintedAt.set(dom, { p, at: pos });
  return dom;
}

/** Paint `from`–`to` (within one line) into `parent`: text, marks as nested spans, widgets in place of what they replace. */
export function paintRange(p: Painted, parent: HTMLElement, from: number, to: number) {
  const items: { from: number; to: number; deco: Decoration }[] = [];
  p.decos.between(from, to, (f, t, deco) => {
    if (f === t ? deco.spec.widget && !deco.spec.block : t > from && f < to && !deco.spec.block) items.push({ from: f, to: t, deco });
  });
  items.sort((a, b) => a.from - b.from || b.to - a.to);
  const stack: { el: HTMLElement; to: number }[] = [{ el: parent, to }];
  const top = () => stack[stack.length - 1].el;
  let pos = from;
  // Write the text up to `upto`, closing the marks that end on the way.
  const text = (upto: number) => {
    for (;;) {
      const open = stack[stack.length - 1];
      const end = Math.min(open.to, upto);
      if (end > pos) {
        const run = document.createTextNode(p.state.sliceDoc(pos, end));
        textAt.set(run, { p, at: pos });
        open.el.append(run);
        pos = end;
      }
      if (stack.length > 1 && open.to <= upto) stack.pop();
      else return;
    }
  };
  for (const { from: f, to: t, deco } of items) {
    const spec = deco.spec;
    if (f === t) {
      text(f);
      top().append(widgetDom(p, spec.widget, f));
    } else if (spec.class !== undefined) {
      text(Math.max(f, from));
      const span = h("span", { class: spec.class });
      for (const [k, v] of Object.entries(spec.attributes ?? {})) span.setAttribute(k, v as string);
      top().append(span);
      stack.push({ el: span, to: Math.min(t, to) });
    } else if (t > pos) {
      text(f);
      if (spec.widget) top().append(widgetDom(p, spec.widget, f));
      pos = Math.min(t, to);
    }
  }
  text(to);
}

function paintEndWidgets(p: Painted, parent: HTMLElement) {
  const end = p.state.doc.length;
  p.decos.between(end, end + 1, (f, _t, deco) => {
    if (f === end && deco.spec.block && deco.spec.widget) parent.append(widgetDom(p, deco.spec.widget, f));
  });
}

/** Paint the lines of `p` into `parent`, block widgets in place of the lines they cover. */
export function paintLines(p: Painted, parent: HTMLElement) {
  const doc = p.state.doc;
  // A block range that ends at the next line's start covers up to that line, not through it.
  // A range that ends at a line's last character covers that line. The widget at `doc.length`
  // is painted on its own, including when a definition's range consumed the final empty line.
  let skippedEnd = false;
  for (let n = 1; n <= doc.lines; ) {
    const line = doc.line(n);
    if (line.from === doc.length) {
      let replaced = false;
      p.decos.between(line.from, line.from, (f, _t, deco) => {
        if (f === line.from && deco.spec.block) replaced = true;
      });
      if (replaced) skippedEnd = true;
      else {
        const el = h("div", { class: "cm-line", "data-line": String(n) });
        el.append(h("br"));
        parent.append(el);
      }
      break;
    }
    const el = h("div", { class: "cm-line", "data-line": String(n) });
    let blockEnd = -1;
    let block: HTMLElement | null = null;
    p.decos.between(line.from, line.from, (f, t, deco) => {
      if (f !== line.from) return;
      if (deco.spec.block) {
        if (blockEnd >= 0) return;
        blockEnd = t;
        if (deco.spec.widget) {
          block = widgetDom(p, deco.spec.widget, f);
          block.dataset.line = String(n);
          parent.append(block);
        }
        return;
      }
      if (f === t && !deco.spec.widget && deco.spec.class) el.classList.add(...deco.spec.class.split(" "));
    });
    if (blockEnd >= 0) {
      // A widget drawn in place of the line keeps its place in the rhythm (rhythm(): the gap above it).
      const gap = el.className.split(" ").filter((c) => c === "cm-block-start" || c === "cm-after-blank");
      if (block && gap.length) (block as HTMLElement).classList.add(...gap);
      let resume = doc.lines + 1;
      if (blockEnd < doc.length) {
        const at = doc.lineAt(blockEnd);
        resume = at.from === blockEnd ? at.number : at.number + 1;
      } else skippedEnd = true;
      n = Math.max(line.number + 1, resume);
      continue;
    }
    paintRange(p, el, line.from, line.to);
    if (!el.firstChild) el.append(h("br"));
    parent.append(el);
    n++;
  }
  const end = doc.length;
  if (doc.line(doc.lines).from !== end || skippedEnd) paintEndWidgets(p, parent);
}

/** Markdown rendered into `parent`; returns the painting, to `release` when the DOM goes. */
export function render(parent: HTMLElement, doc: string, view: EditorView, chain: readonly string[], onTask?: (line: number) => void): Painted {
  const p = decorate(doc, view, chain, onTask);
  paintLines(p, parent);
  return p;
}
