// An embedded ```query block: the fence's text is a search, drawn as a result
// list in Live Preview and Reading view. The list is read-only. It never
// writes a note, and it does not use the search view's request counter
// (`search_notes`), which a second caller would cancel.
//
// The search runs once per distinct query, off the editor's keystroke path:
// the widget is unmounted while the caret is inside the fence, the first
// search waits a moment, and a vault change refreshes every visible query
// together. Listeners share one in-flight request.

import type { EditorView } from "@codemirror/view";
import { api } from "../api";
import { noteName } from "../paths";
import { h } from "../shell/dom";
import { highlighted } from "../shell/sideView";
import { parseQuery, resultSpans } from "../shell/searchQuery";
import { editorHost } from "./host";
import { DrawnWidget, onDestroy } from "./render";

const QUERY_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*query[ \t]*$/i;
const NOTES = 50;
const LINES = 5;
const SEARCH_DELAY = 70;
const REFRESH_DELAY = 400;

export interface QueryRow {
  path: string;
  lines: { line: number; text: string }[];
}

export interface QueryView {
  /** Nothing to search for, or the search failed, or there were no matches. */
  message: string | null;
  rows: QueryRow[];
}

/** The body of a ```query fence, or null when `text` is some other code block. `""` is an empty query. */
export function queryBlockSource(text: string): string | null {
  const lines = text.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));
  const open = QUERY_FENCE.exec(lines[0] ?? "");
  if (!open) return null;
  const body = lines.slice(1);
  const close = new RegExp(`^ {0,3}${open[1][0]}{${open[1].length},}[ \t]*$`);
  if (body.length && close.test(body[body.length - 1])) body.pop();
  return body.join("\n");
}

interface Entry {
  listeners: Set<(view: QueryView) => void>;
  view: QueryView | null;
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
  again: boolean;
  generation: number;
}

const cache = new Map<string, Entry>();
let queue: string[] = [];
let pumping = false;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;

function emptyView(message: string): QueryView {
  return { message, rows: [] };
}

/** Share one search for `query`. The returned function drops this listener. */
export function watchQuery(query: string, fn: (view: QueryView) => void): () => void {
  if (!parseQuery(query, false)) {
    fn(emptyView("Nothing to search for."));
    return () => {};
  }
  let entry = cache.get(query);
  if (!entry) {
    entry = { listeners: new Set(), view: null, timer: null, running: false, again: false, generation: 0 };
    cache.set(query, entry);
  }
  entry.listeners.add(fn);
  if (entry.view) fn(entry.view);
  else if (!entry.running && entry.timer === null) {
    const current = entry;
    current.timer = setTimeout(() => {
      current.timer = null;
      enqueue(query);
    }, SEARCH_DELAY);
  }
  return () => {
    const current = cache.get(query);
    if (!current) return;
    current.listeners.delete(fn);
    if (current.listeners.size) return;
    if (current.timer) clearTimeout(current.timer);
    current.generation++;
    cache.delete(query);
  };
}

function enqueue(query: string) {
  if (!cache.has(query) || queue.includes(query)) return;
  queue.push(query);
  if (!pumping) void pump();
}

async function pump() {
  pumping = true;
  while (queue.length) {
    const query = queue.shift()!;
    const entry = cache.get(query);
    if (!entry || !entry.listeners.size) continue;
    entry.running = true;
    entry.again = false;
    const generation = ++entry.generation;
    const view = await runQuery(query);
    const current = cache.get(query);
    if (!current || current.generation !== generation) continue;
    current.running = false;
    current.view = view;
    for (const listener of current.listeners) listener(view);
    if (current.again && current.listeners.size) enqueue(query);
  }
  pumping = false;
}

async function runQuery(query: string): Promise<QueryView> {
  try {
    const [paths = []] = await api.searchMatch([query]);
    const ranked = [...paths].sort((a, b) => noteName(a).localeCompare(noteName(b)) || a.localeCompare(b)).slice(0, NOTES);
    if (!ranked.length) return emptyView("No matches.");
    const lines = await api.searchLines(query, false, ranked, LINES);
    return {
      message: null,
      rows: ranked.map((path) => ({ path, lines: lines[path] ?? [] })),
    };
  } catch (err) {
    console.error("Could not run an embedded query", err);
    return emptyView("Could not search.");
  }
}

/** Run the visible queries again after the vault's links or files change. One shared delay, one search at a time. */
export function refreshEmbeddedQueries() {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    for (const [query, entry] of cache) {
      if (!entry.listeners.size) continue;
      if (entry.running) entry.again = true;
      else enqueue(query);
    }
  }, REFRESH_DELAY);
}

/** Draw `view` into `parent`. Clicks open an existing file; they do not go through `openLink`. */
export function fillEmbeddedQuery(parent: HTMLElement, query: string, view: QueryView, open: (path: string, line: number) => void) {
  parent.replaceChildren();
  if (view.message) {
    parent.append(h("div", { class: "embedded-query-empty" }, view.message));
    return;
  }
  const parsed = parseQuery(query, false);
  for (const row of view.rows) {
    const matches = h("div", { class: "search-result-file-matches" });
    for (const line of row.lines) {
      const spans = resultSpans(line.text, parsed, false);
      matches.append(h(
        "div",
        {
          class: "search-result-file-match",
          "data-path": row.path,
          "data-line": String(line.line),
          onclick: () => open(row.path, line.line),
        },
        h("div", { class: "search-result-file-match-text" }, ...highlighted(line.text, spans)),
      ));
    }
    const title = h(
      "div",
      { class: "search-result-file-title", "data-path": row.path, onclick: () => open(row.path, row.lines[0]?.line ?? 1) },
      h("div", { class: "search-result-file-name" }, noteName(row.path)),
    );
    parent.append(h("div", { class: "tree-item search-result" }, title, matches));
  }
}

/** A ```query block drawn in place of its source. */
export class QueryWidget extends DrawnWidget {
  constructor(readonly query: string) {
    super();
  }
  ignoreEvent() {
    return true;
  }
  toDOM(view: EditorView) {
    const dom = h("div", { class: "embedded-query" });
    dom.addEventListener("mousedown", (event) => event.preventDefault());
    const results = h("div", { class: "search-results" });
    dom.append(h("div", { class: "embedded-query-title" }, this.query.trim() || "query"), results);
    const host = view.state.facet(editorHost);
    const stop = watchQuery(this.query, (shown) => fillEmbeddedQuery(results, this.query, shown, (path, line) => host?.openFile?.(path, line)));
    onDestroy(dom, stop);
    return dom;
  }
}
