// Find in a note, inside blocks drawn as widgets (a table, the Properties block, a callout being read).
// CodeMirror marks matches in the note's lines; a drawn block has none, so stepping through the
// matches showed nothing there and Replace changed text unseen. The same query runs over the block's
// drawn text and marks it with the CSS Custom Highlight API, which leaves the block's DOM alone.

import type { SearchQuery } from "@codemirror/search";
import { Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";

type Match = { from: number; to: number };

/** Whether the focus is in the note's own find panel: its current match then counts as the caret's place. */
export function finding(view: EditorView): boolean {
  const panel = globalThis.document?.activeElement?.closest?.(".cm-search");
  return !!panel && view.dom.contains(panel);
}

const ALL = "grove-find";
const CURRENT = "grove-find-current";
const marked = new WeakMap<EditorView, { all: Range[]; current: Range | null }>();

const registry = (name: string) => {
  let set = CSS.highlights.get(name);
  if (!set) CSS.highlights.set(name, (set = new Highlight()));
  return set;
};

export function clearFindMarks(view: EditorView) {
  const old = marked.get(view);
  if (!old) return;
  for (const range of old.all) registry(ALL).delete(range);
  if (old.current) registry(CURRENT).delete(old.current);
  marked.delete(view);
}

/** Mark the matches in the drawn blocks on screen; `current` is the match the find panel is on. */
export function markFinds(view: EditorView, query: SearchQuery, matches: readonly Match[], current: Match | undefined, reveal: boolean) {
  clearFindMarks(view);
  if (typeof Highlight === "undefined" || !matches.length) return;
  const all: Range[] = [];
  let on: Range | null = null;
  for (const el of view.contentDOM.children) {
    if (el.matches(".cm-line, .cm-gap")) continue;
    const { from, to } = view.lineBlockAt(view.posAtDOM(el));
    const inside = matches.filter((m) => m.from >= from && m.to <= to);
    if (!inside.length) continue;
    const drawn = findDrawn(el, query);
    // Which drawn match is the current one is only known when the block shows each of its matches as
    // text (not, say, one in a link's hidden target, or a property's name in its field).
    if (drawn.length === inside.length && current) on = drawn[inside.indexOf(current)] ?? on;
    all.push(...drawn);
  }
  if (on) all.splice(all.indexOf(on), 1);
  for (const range of all) registry(ALL).add(range);
  if (on) registry(CURRENT).add(on);
  marked.set(view, { all, current: on });
  // CodeMirror scrolled to the block, which can be taller than the pane.
  const target = on;
  if (reveal && target) {
    view.requestMeasure({
      key: markFinds,
      read: () => {
        const rect = target.getBoundingClientRect();
        const pane = view.dom.closest(".view-content")?.getBoundingClientRect();
        return !!pane && (rect.top < pane.top + 80 || rect.bottom > pane.bottom - 40);
      },
      write: (away) => away && target.startContainer.parentElement?.scrollIntoView({ block: "center" }),
    });
  }
}

const APART = "td, th, p, li, div, pre, h1, h2, h3, h4, h5, h6";

/** The query's matches in an element's text, each cell, paragraph or item on a line of its own. */
function findDrawn(el: Element, query: SearchQuery): Range[] {
  const parts: { node: globalThis.Text; at: number }[] = [];
  const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  let text = "";
  let box: Element | null = null;
  for (let node = walk.nextNode() as globalThis.Text | null; node; node = walk.nextNode() as globalThis.Text | null) {
    const own = node.parentElement!.closest(APART);
    if (box && own !== box) text += "\n";
    box = own;
    parts.push({ node, at: text.length });
    text += node.data.replace(/\n/g, " ");
  }
  const place = (pos: number, end: boolean): [Node, number] => {
    const part = parts.findLast((p) => (end ? p.at < pos : p.at <= pos)) ?? parts[0];
    return [part.node, Math.min(pos - part.at, part.node.length)];
  };
  const out: Range[] = [];
  const cursor = query.getCursor(Text.of(text.split("\n")));
  for (let next = cursor.next(); !next.done; next = cursor.next()) {
    if (next.value.from === next.value.to) continue;
    const range = document.createRange();
    range.setStart(...place(next.value.from, false));
    range.setEnd(...place(next.value.to, true));
    out.push(range);
  }
  return out;
}
