// Find in a note, inside blocks drawn as widgets (a table, the Properties block, a callout being read).
// CodeMirror marks matches in the note's lines; a drawn block has none, so stepping through the
// matches showed nothing there and Replace changed text unseen.
//
// A match is marked by its place in the note, never by searching the drawn text again: the drawn text
// lacks the pipes, brackets and names the source has, so the same query can match other words there.
// Each run of drawn text knows where it is in the note (render.ts `textSpan`; a property's value is
// at its own scalar, frontmatter.ts `shownTexts`). A match that no drawn text shows is not guessed at: when it is the current
// one, the cell, property or block it is in is outlined. The marks are the CSS Custom Highlight API's,
// which leaves the block's own DOM alone.

import type { EditorState, Text as DocText } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { type Frontmatter, frontmatterField, shownTexts } from "./frontmatter";
import { textLinks } from "./propertyFields";
import { textSpan } from "./render";

type Match = { from: number; to: number };
/** A run of drawn text and where it is in the note. */
type Run = { node: Text; from: number; to: number };

/** Whether the focus is in the note's own find panel: its current match then counts as the caret's place. */
export function finding(view: EditorView): boolean {
  const panel = globalThis.document?.activeElement?.closest?.(".cm-search");
  return !!panel && view.dom.contains(panel);
}

const ALL = "grove-find";
const CURRENT = "grove-find-current";
const OUTLINED = "is-find-current";

/**
 * What is marked in one drawn block: `marks[i]` is match `first + i`'s, null where the block does not show it.
 * `lit` are those given to the browser to draw: the ones on screen and a pane's height around it. WebKit goes
 * through every one it has for each piece of text it draws, so a big table's thousands made each step slow.
 */
interface Marked {
  runs: Run[];
  first: number;
  marks: (StaticRange | null)[];
  drawn: StaticRange[];
  lit: Set<StaticRange>;
}
interface Marks {
  matches: readonly Match[];
  doc: DocText;
  blocks: Map<Element, Marked>;
  /** The current match, null when none is or it is not in a drawn block. */
  at: Match | null;
  /** Its mark (out of ALL while it is current), or the element outlined for it. */
  current: StaticRange | null;
  outlined: Element | null;
  stop(): void;
}
const marked = new WeakMap<EditorView, Marks>();

const registry = (name: string) => {
  let set = CSS.highlights.get(name);
  if (!set) CSS.highlights.set(name, (set = new Highlight()));
  return set;
};
const erase = (block: Marked) => {
  for (const mark of block.lit) registry(ALL).delete(mark);
  block.lit.clear();
};

export function clearFindMarks(view: EditorView) {
  const old = marked.get(view);
  if (!old) return;
  old.stop();
  dropCurrent(old);
  old.blocks.forEach(erase);
  marked.delete(view);
}

function dropCurrent(marks: Marks) {
  if (marks.current) {
    registry(CURRENT).delete(marks.current);
    for (const block of marks.blocks.values()) if (block.lit.has(marks.current)) registry(ALL).add(marks.current);
  }
  marks.outlined?.classList.remove(OUTLINED);
  marks.current = marks.outlined = null;
}

/** The first match that ends after `pos` (matches are in order, and apart). */
function firstAfter(matches: readonly Match[], pos: number) {
  let lo = 0, hi = matches.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (matches[mid].to > pos) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

/**
 * Mark the matches in the drawn blocks on screen; `at` is the index of the match the find panel is on (-1: none).
 * A step to another match only moves the current mark: a block is marked again when the matches change or it is redrawn.
 */
export function markFinds(view: EditorView, matches: readonly Match[], at: number) {
  if (typeof Highlight === "undefined") return;
  const { state } = view;
  const old = marked.get(view);
  const light = () => view.requestMeasure({ key: lightUp, read: () => windows(view), write: lightUp });
  const marks: Marks = { matches, doc: state.doc, blocks: new Map(), at: null, current: null, outlined: null, stop: old?.stop ?? onScroll(view, light) };
  if (old) dropCurrent(old);
  const current = matches[at];
  let holder: { el: Element; from: number; block: Marked } | null = null;
  for (const el of matches.length ? view.contentDOM.children : []) {
    if (el.matches(".cm-line, .cm-gap")) continue;
    const { from, to } = view.lineBlockAt(view.posAtDOM(el));
    const first = firstAfter(matches, from);
    if (first >= matches.length || matches[first].from >= to) continue;
    const was = old?.blocks.get(el);
    // The runs stand while the note's text and the block's own nodes do.
    const runs = was && old!.doc === state.doc && drawnAs(el, was.runs) ? was.runs : runsOf(view, el);
    let block = was;
    if (!was || old!.matches !== matches || runs !== was.runs) {
      if (was) erase(was);
      const placed = place(runs, matches, first, to);
      block = { runs, first, marks: placed, drawn: placed.filter((mark) => !!mark), lit: new Set() };
    }
    marks.blocks.set(el, block!);
    if (current && current.from >= from && current.to <= to) holder = { el, from, block: block! };
  }
  old?.blocks.forEach((block, el) => !marks.blocks.has(el) && erase(block));
  marked.set(view, marks);
  light();
  if (!holder) return;
  marks.at = current;
  const mark = holder.block.marks[at - holder.block.first] ?? null;
  if (mark) {
    registry(ALL).delete(mark);
    registry(CURRENT).add(mark);
    marks.current = mark;
  } else {
    marks.outlined = placeOf(state, holder.el, holder.from, current);
    marks.outlined.classList.add(OUTLINED);
  }
}

/**
 * Where to scroll for a match in a drawn block: to its mark or outline. CodeMirror knows only the block, which can
 * be taller than the pane. For an EditorView.scrollHandler, so it takes the place of CodeMirror's own scroll.
 */
export function scrollToFind(view: EditorView, range: Match): boolean {
  const marks = marked.get(view);
  const target = marks?.current?.startContainer.parentElement ?? marks?.outlined;
  const pane = view.dom.closest(".view-content")?.getBoundingClientRect();
  if (!marks?.at || !target?.isConnected || !pane || marks.doc !== view.state.doc || range.from < marks.at.from || range.to > marks.at.to) return false;
  const rect = target.getBoundingClientRect();
  target.scrollIntoView({ block: rect.top < pane.top + 80 || rect.bottom > pane.bottom - 40 ? "center" : "nearest", inline: "nearest" });
  return true;
}

/** Call `fn` whenever the pane (or anything around it) scrolls or changes size; returns a function that stops. */
function onScroll(view: EditorView, fn: () => void) {
  const scrolled = (e: Event) => (e.target as Node).contains?.(view.dom) && fn();
  document.addEventListener("scroll", scrolled, { capture: true, passive: true });
  window.addEventListener("resize", fn);
  return () => {
    document.removeEventListener("scroll", scrolled, { capture: true });
    window.removeEventListener("resize", fn);
  };
}

/** For each marked block, which of its drawn matches are on screen or within a pane's height of it. They are in order down the page. */
function windows(view: EditorView): { block: Marked; from: number; to: number; current: StaticRange | null }[] {
  const marks = marked.get(view);
  const pane = (view.dom.closest(".view-content") ?? view.dom).getBoundingClientRect();
  return [...(marks?.blocks.values() ?? [])].map((block) => {
    const first = (past: (rect: DOMRect) => boolean) => {
      let lo = 0, hi = block.drawn.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (past(block.drawn[mid].startContainer.parentElement!.getBoundingClientRect())) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    };
    return { block, from: first((r) => r.bottom > pane.top - pane.height), to: first((r) => r.top > pane.bottom + pane.height), current: marks!.current };
  });
}

function lightUp(found: ReturnType<typeof windows>) {
  for (const { block, from, to, current } of found) {
    const want = new Set(block.drawn.slice(from, to));
    for (const mark of block.lit) if (!want.has(mark)) registry(ALL).delete(mark);
    for (const mark of want) if (!block.lit.has(mark) && mark !== current) registry(ALL).add(mark);
    block.lit = want;
  }
}

const textLength = (el: Element) => el.textContent!.length;
const lengths = new WeakMap<Run[], number>();
const drawnAs = (el: Element, runs: Run[]) => lengths.get(runs) === textLength(el) && runs.every(({ node, from, to }) => node.isConnected && node.length === to - from);

/** The runs of drawn text in a block that are the note's own text, in its order. */
function runsOf(view: EditorView, el: Element): Run[] {
  const starts = new Map<HTMLElement, number>();
  const start = (dom: HTMLElement) => {
    let pos = starts.get(dom);
    if (pos === undefined) starts.set(dom, (pos = view.posAtDOM(dom)));
    return pos;
  };
  const runs: Run[] = [];
  const fm = view.state.field(frontmatterField, false);
  if (el.matches(".properties")) {
    for (const row of fm ? el.querySelectorAll<HTMLElement>(".property[data-key]") : []) propertyRuns(fm!, row, runs);
  } else {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode() as Text | null; node; node = walk.nextNode() as Text | null) {
      const span = textSpan(node, start);
      if (span) runs.push({ node, from: span.from, to: span.to });
    }
  }
  runs.sort((a, b) => a.from - b.from);
  lengths.set(runs, textLength(el));
  return runs;
}

/** A property's lines in the note, from its name to its last line's end. */
function propertyLines(fm: Frontmatter, key: string | undefined) {
  const p = fm.props?.find((q) => q.key === key);
  if (!p) return null;
  const last = p.line + p.count - 1;
  return { from: fm.starts[p.line], to: fm.starts[last] + fm.lines[last].length };
}

/**
 * A property's drawn values, each at its own value's place in the note: of two that look alike (`["\u0061lpha", alpha]`)
 * a match in one never marks the other. Text that is not there character for character (an escape, a list shown as one
 * text, a link's "Note > Heading") has no run.
 */
function propertyRuns(fm: Frontmatter, row: HTMLElement, runs: Run[]) {
  const p = fm.props?.find((q) => q.key === row.dataset.key);
  if (!p) return;
  const values = shownTexts(fm, p);
  const add = (node: Node | null | undefined, value: { text: string; from: number | null } | undefined, at: number) => {
    if (!(node instanceof Text) || value?.from == null || at < 0 || !value.text.startsWith(node.data, at)) return;
    runs.push({ node, from: value.from + at, to: value.from + at + node.length });
  };
  const pills = row.querySelectorAll(".property-pill");
  pills.forEach((pill, i) => {
    const node = pill.firstElementChild?.firstChild, text = values[i]?.text ?? "", label = node?.textContent ?? "";
    // A link shows its alias, which ends it, or else its note, which starts it (properties.ts `list`).
    add(node, values[i], text === label ? 0 : text.endsWith(`|${label}]]`) ? text.length - 2 - label.length : text.startsWith(`[[${label}`) ? 2 : -1);
  });
  const field = pills.length || values.length !== 1 ? null : row.querySelector(".property-unknown, .property-text[data-part=value]");
  if (!field) return;
  const { text } = values[0];
  // As written, or in parts around its links (propertyFields.ts `editable`).
  if (field.textContent === text) return add(field.firstChild, values[0], 0);
  const links = textLinks(text);
  let at = 0;
  for (const node of field.childNodes) {
    if (node instanceof Text) add(node, values[0], at);
    const link = node instanceof Text ? links.find((l) => l.from >= at) : links.find((l) => l.from === at);
    if (node instanceof Text) at = link?.from ?? text.length;
    else if (link) {
      const inside = text.slice(link.from, link.to);
      add(node.firstChild, values[0], inside.endsWith(`|${link.label}]]`) || inside === `[[${link.label}]]` ? link.to - 2 - link.label.length : -1);
      at = link.to;
    }
  }
}

/** Each match from `first` up to `end`, as a range of drawn text when its two ends are drawn. One pass over both lists, which are in order. */
export function place(runs: readonly Run[], matches: readonly Match[], first: number, end: number): (StaticRange | null)[] {
  const out: (StaticRange | null)[] = [];
  let r = 0;
  for (let i = first; i < matches.length && matches[i].from < end; i++) {
    const m = matches[i];
    while (r < runs.length && runs[r].to <= m.from) r++;
    let last = r;
    while (last < runs.length && runs[last].to < m.to) last++;
    const a = runs[r], b = runs[last];
    out.push(m.from < m.to && a && b && a.from <= m.from && b.from < m.to
      ? new StaticRange({ startContainer: a.node, startOffset: m.from - a.from, endContainer: b.node, endOffset: m.to - b.from })
      : null);
  }
  return out;
}

/** The part of a drawn block a match it does not show is in: a table's cell, a property's row, or the block. */
function placeOf(state: EditorState, el: Element, from: number, m: Match): Element {
  if (el.matches(".properties")) {
    const fm = state.field(frontmatterField, false);
    for (const row of fm ? el.querySelectorAll<HTMLElement>(".property[data-key]") : []) {
      const lines = propertyLines(fm!, row.dataset.key);
      if (lines && lines.from <= m.from && m.to <= lines.to) return row;
    }
  } else if (el.matches(".cm-table-widget")) {
    // Where each cell is in the table's text (tables.ts).
    for (const cell of el.querySelectorAll<HTMLElement>("[data-offset]")) {
      if (from + Number(cell.dataset.offset) <= m.from && m.to <= from + Number(cell.dataset.end)) return cell;
    }
  }
  return el;
}
