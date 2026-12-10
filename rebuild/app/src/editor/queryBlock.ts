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
import { api, type SearchSpan } from "../api";
import { noteName } from "../paths";
import { h } from "../shell/dom";
import { icon } from "../shell/icons";
import { highlighted } from "../shell/sideView";
import { parseQuery, regexNotice } from "../shell/searchQuery";
import { editorHost } from "./host";
import { DrawnWidget, onDestroy } from "./render";

const QUERY_FENCE = /^ {0,3}(`{3,}|~{3,})[ \t]*query[ \t]*$/i;
const NOTES = 50;
const LINES = 5;
const SEARCH_DELAY = 70;
const REFRESH_DELAY = 400;

export interface QueryRow {
  path: string;
  lines: { line: number; text: string; spans?: SearchSpan[] }[];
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
  /** Bumped when the vault changes, before the delayed refresh runs. */
  revision: number;
  /** The request id of the search this entry is waiting on. */
  inflight: number;
}

const cache = new Map<string, Entry>();
let queue: string[] = [];
let pumping = false;
let refreshTimer: ReturnType<typeof setTimeout> | null = null;
let issued = 0;
let sessionSerial = 0;

function mintSession(): string {
  sessionSerial += 1;
  return `q${sessionSerial.toString(36)}-${Math.random().toString(36).slice(2)}`;
}

/** One id per page load. A reload mints another, so its first request is not an old one. */
let session = mintSession();

/** Test hook: a reload resets the request counter and the session the backend keys on. */
export function resetEmbeddedQuerySession(): void {
  issued = 0;
  session = mintSession();
}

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
    entry = { listeners: new Set(), view: null, timer: null, running: false, again: false, revision: 0, inflight: 0 };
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
    const revision = entry.revision;
    const request = ++issued;
    entry.inflight = request;
    const view = await runQuery(query, request);
    const current = cache.get(query);
    // A listener that left and came back owns a new entry. Leave that one alone.
    if (!current || current !== entry) continue;
    if (current.inflight === request) current.running = false;
    const currentRequest = current.inflight === request;
    if (currentRequest && current.revision === revision && view && current.listeners.size) {
      current.view = view;
      for (const listener of current.listeners) listener(view);
    }
    // While the refresh timer is armed it is the only scheduler. Completing the
    // scan early must not also enqueue, or the timer would run that query twice.
    if (currentRequest && current.listeners.size && (current.revision !== revision || current.again)) {
      if (!refreshTimer) enqueue(query);
    }
  }
  pumping = false;
}

function cancelled(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes("cancelled");
}

async function runQuery(query: string, request: number): Promise<QueryView | null> {
  try {
    const rows = (await api.searchEmbedded(query, request, session)).slice(0, NOTES);
    const notice = regexNotice(parseQuery(query, false));
    if (!rows.length) return emptyView(notice ?? "No matches.");
    return { message: notice, rows: rows.map((row) => ({ ...row, lines: row.lines.slice(0, LINES) })) };
  } catch (err) {
    if (cancelled(err)) return null;
    console.error("Could not run an embedded query", err);
    return emptyView("Could not search.");
  }
}

/** Run the visible queries again after the vault's links or files change. One shared delay, one search at a time. */
export function refreshEmbeddedQueries() {
  for (const entry of cache.values()) {
    entry.revision++;
    entry.again = true;
  }
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    refreshTimer = null;
    for (const [query, entry] of cache) {
      if (!entry.listeners.size || entry.running) continue;
      enqueue(query);
    }
  }, REFRESH_DELAY);
}

/** What `search_embedded` sends of a line at most (EMBED_SCALARS and EMBED_SPANS in index/search.rs). */
const EMBED_CHARS = 240;
const EMBED_HITS = 16;

/** The rows a query block shows whole ("Show more context"), by results element, kept across refreshes. */
const expanded = new WeakMap<HTMLElement, Set<string>>();

/** Draw `view` into `parent`. Clicks open an existing file; they do not go through `openLink`. */
export function fillEmbeddedQuery(parent: HTMLElement, _query: string, view: QueryView, open: (path: string, line: number) => void) {
  parent.replaceChildren();
  const whole = expanded.get(parent) ?? new Set<string>();
  expanded.set(parent, whole);
  if (view.message && !view.rows.length) {
    parent.append(h("div", { class: "embedded-query-empty" }, view.message));
    return;
  }
  if (view.message) parent.append(h("div", { class: "embedded-query-empty" }, view.message));
  for (const row of view.rows) {
    const matches = h("div", { class: "search-result-file-matches" });
    for (const line of row.lines) {
      const spans = line.spans ?? [];
      const key = `${row.path}:${line.line}`;
      const text = h("div", { class: "search-result-file-match-text" });
      // The compact excerpt, or the whole line the index sent (its first 240 characters, up to 16 hits).
      // At the native caps the line was probably cut there (a line of exactly 240 characters reads the same).
      const clipped = [...line.text].length >= EMBED_CHARS || spans.length >= EMBED_HITS;
      const draw = () => {
        const on = whole.has(key);
        text.replaceChildren(...highlighted(line.text, spans, on),
          ...(on && clipped ? [h("span", { class: "embedded-query-more" }, " … continues in the note")] : []));
        item.className = `search-result-file-match${on ? " is-expanded" : ""}`;
        chevron.className = `clickable-icon backlink-context-toggle${on ? " is-expanded" : ""}`;
        chevron.setAttribute("aria-label", on ? "Hide context" : "Show more context");
        chevron.setAttribute("aria-expanded", String(on));
      };
      // A real button: Tab reaches it, Enter and Space press it, and it shows while focused.
      const chevron = h("button", {
        type: "button",
        class: "clickable-icon backlink-context-toggle",
        onclick: (event: MouseEvent) => {
          event.preventDefault();
          event.stopPropagation();
          if (!whole.delete(key)) whole.add(key);
          draw();
        },
      }, icon("chevrons-up-down", 14));
      const item = h(
        "div",
        {
          class: "search-result-file-match",
          "data-path": row.path,
          "data-line": String(line.line),
          onclick: () => open(row.path, line.line),
        },
        text,
        chevron,
      );
      draw();
      matches.append(item);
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
