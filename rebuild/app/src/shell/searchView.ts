// The search view: Rust matches saved notes and counts every occurrence;
// the page sorts/excludes them, reads shown lines for drawn rows, and highlights.

import { api, type SearchNote, type SearchLine } from "../api";
import { copyOrCut } from "../editor/clipboard";
import { noteName, SORT_ORDERS, type SortOrder } from "../paths";
import { listeners } from "../listeners";
import { dropdown, toggle } from "../settings/controls";
import { readStored, store } from "../storage";
import { whereFromEvent } from "../tabs";
import type { Workspace } from "../workspace";
import { h, iconButton } from "./dom";
import { icon, moreOptionsGlyph } from "./icons";
import { composing, isMenuOpen, showMenu, type MenuEntry } from "./menu";
import type { Menus } from "./menus";
import { searchReader, searchResults, type SearchRequest } from "./searchRead";
import { explainQuery, highlightsOf, nameCount, needs, parseQuery, regexNotice, spansOf } from "./searchQuery";

/** Native spans win when the command sent some. An empty list is a plain query: highlight every word. */
export function lineHighlights(
  text: string,
  native: readonly { from: number; to: number }[] | undefined,
  words: string[],
  matchCase: boolean,
) {
  return native?.length ? native.slice() : spansOf(text, words, matchCase);
}
import { bindResultKeys, hitColumns, highlighted, linesAround, markResult, noteText, pagedRows, passMark, resultGroup, type SideView } from "./sideView";

/** Matches a note shows at first, and how many "Show N more" adds. */
const LINES = 5;
const MORE_LINES = 200;
const ALL_LINES = 1_000_000;
/** How many files' lines "Copy search results" reads at a time. */
const COPY_FILES = 200;
const PAGE = 50;
/** A sidebar's height of results, drawn with the key (the rest of the page just after). */
const AT_ONCE = 12;
/** After a save or a change on disk, before the results are read again. */
const LIVE_DELAY = 150;
const OPTIONS_KEY = "grove.search";

/**
 * Every result as text: each file's name with its lines under it. Read a page of files at a time, so that thousands
 * don't come in one answer. A file with more lines than one read gives says so. Null once `wanted` is no longer so.
 */
export async function copyText({ query, matchCase, notes }: Pick<SearchRequest, "query" | "matchCase"> & { notes: readonly SearchNote[] }, wanted: () => boolean, limit = ALL_LINES): Promise<string | null> {
  const parts: string[] = [];
  for (let at = 0; at < notes.length; at += COPY_FILES) {
    const page = notes.slice(at, at + COPY_FILES);
    const lines = await api.searchLines(query, matchCase, page.map((n) => n.path), limit + 1);
    if (!wanted()) return null;
    for (const { path } of page) {
      const found = lines[path] ?? [];
      const rows = found.slice(0, limit).map((line) => `\t${line.text}`);
      if (found.length > limit) rows.push(`\t… and more: only the first ${limit.toLocaleString()} matching lines of this file are copied`);
      parts.push([noteName(path), ...rows].join("\n"));
    }
  }
  return parts.join("\n\n");
}

export interface SearchView extends SideView {
  search(query: string): void;
  /** Put back the query the window was closed with. Its results are read when the view is shown. */
  restore(query: string): void;
  readonly query: string;
  /** Called when the query changes. */
  onQuery(fn: () => void): () => void;
}

export function createSearchView(ws: Workspace, menus: () => Menus): SearchView {
  const saved = readStored(OPTIONS_KEY, {}) as { sort?: SortOrder; matchCase?: boolean; collapse?: boolean; moreContext?: boolean; explain?: boolean };
  let sort: SortOrder = SORT_ORDERS.some(([o]) => o === saved.sort) ? saved.sort! : "alphabetical";
  let matchCase = saved.matchCase === true;
  let moreContext = saved.moreContext === true;
  let explain = saved.explain === true;
  let collapse = saved.collapse === true;
  const remember = () => store(OPTIONS_KEY, { sort, matchCase, collapse, moreContext, explain });
  const queries = listeners();

  const input = h("input", { class: "search-input", type: "search", placeholder: "Search...", "aria-label": "Search" });
  const clear = h("div", { class: "search-input-clear-button", "aria-label": "Clear search", onclick: () => (search(""), input.focus()) }, icon("x", 14));
  const caseToggle = h(
    "div",
    {
      class: `input-right-decorator clickable-icon${matchCase ? " is-active" : ""}`,
      "aria-label": "Match case",
      onclick: () => {
        matchCase = !matchCase;
        caseToggle.classList.toggle("is-active", matchCase);
        remember();
        void run();
      },
    },
    icon("case-sensitive", 16),
  );
  const countLabel = h("span", { class: "search-results-count-label" });
  const count = h(
    "div",
    {
      class: "search-results-result-count",
      role: "button",
      "aria-label": "More options",
      onclick: () => {
        const snapshot = copied;
        let text = "";
        const item: MenuEntry = { title: "Copy search results", icon: "copy", disabled: true, action: () => void copyOrCut(text) };
        const refresh = showMenu([item], count);
        // Read now, as the clipboard may only be written in the click itself. The list as it is here, also when
        // a note is saved meanwhile.
        if (snapshot?.notes.length) void copyText(snapshot, isMenuOpen).then((all) => {
          if (all === null) return;
          text = all;
          item.disabled = false;
          refresh?.();
        }).catch((err) => {
          console.error("Could not read search results for copying", err);
          item.title = "Could not read the results to copy";
          refresh?.();
        });
      },
    },
    countLabel,
    moreOptionsGlyph(),
  );
  const results = h("div", { class: "search-results" });
  const explainEl = h("div", { class: "search-explain" });
  explainEl.hidden = !explain;
  let settingsOpen = false;
  const openedRows = new Set<string>();
  const closedRows = new Set<string>();
  const rowKey = (path: string, line: number) => `${path}:${line}`;
  const wantsContext = (path: string, line: number) => (moreContext ? !closedRows.has(rowKey(path, line)) : openedRows.has(rowKey(path, line)));
  let copied: (SearchRequest & { notes: SearchNote[] }) | null = null;
  const settingRow = (name: string, on: boolean, onChange: (on: boolean) => void) =>
    h("div", { class: "search-settings-row" }, h("div", { class: "search-settings-name" }, name), toggle(on, onChange, name));
  const panel = h(
    "div",
    { class: "search-settings" },
    settingRow("Collapse results", collapse, (on) => {
      collapse = on;
      remember();
      folded.clear();
      collapsed.clear();
      void run();
    }),
    settingRow("Show more context", moreContext, (on) => {
      moreContext = on;
      remember();
      openedRows.clear();
      closedRows.clear();
      void run();
    }),
    settingRow("Explain search terms", explain, (on) => {
      explain = on;
      remember();
      explainEl.hidden = !on;
      void run();
    }),
  );
  panel.hidden = true;
  const settingsBtn = iconButton(icon("sliders-horizontal", 16), "Search settings", () => {
    settingsOpen = !settingsOpen;
    settingsBtn.classList.toggle("is-active", settingsOpen);
    panel.hidden = !settingsOpen;
  });
  const order = dropdown(SORT_ORDERS, sort, (o) => {
    sort = o;
    remember();
    drawn = null;
    void run();
  }, "Sort order");
  const info = h("div", { class: "search-results-info" }, count, order);
  const collapsed = new Set<string>();
  /** Files "Collapse results" has folded once: one opened since stays open. */
  const folded = new Set<string>();
  /** Files showing more than their first matches, and how many. */
  const limits = new Map<string, number>();
  let seq = 0;
  /** What the list on screen answers. */
  let drawn: { query: string; matchCase: boolean; key: () => string; list: HTMLElement } | null = null;
  let active = false;
  let stale = false;
  let liveTimer = 0;

  const reader = searchReader(ws, (request, notes) => void render(request, notes).catch((error) => failed(request, error)), failed);

  function failed(request: SearchRequest, error: unknown) {
    if (request.seq !== seq) return;
    console.error("Could not search notes", error);
    // Read again when the view is next shown.
    stale = true;
    // The results on screen stand when only their refresh failed.
    if (request.live && drawn) return;
    drawn = null;
    countLabel.textContent = "";
    results.replaceChildren(h("div", { class: "pane-empty" }, "Could not read search results.",
      h("button", { class: "search-retry", onclick: () => void run() }, "Try again")));
  }

  /** Read the results. `live`: the notes changed, not the search. */
  function run(live = false) {
    clearTimeout(liveTimer);
    stale = false;
    const mine = ++seq;
    const query = input.value;
    const q = parseQuery(query, matchCase);
    clear.hidden = !query;
    copied = null;
    if (explain) explainEl.textContent = q ? explainQuery(q) : "Enter a search to explain it.";
    if (!q) {
      drawn = null;
      reader.cancel();
      countLabel.textContent = "";
      results.replaceChildren();
      return;
    }
    reader.read({ query, matchCase, seq: mine, live });
  }

  /** A note was saved, or changed on disk: read again, now or when the view is next shown. */
  function refresh() {
    clearTimeout(liveTimer);
    if (!input.value.trim()) return;
    if (!active) { stale = true; return; }
    // Not under a press: the row it is on would be gone before the click.
    // Nor once hidden meanwhile: refresh() then leaves it for when the view is shown.
    liveTimer = window.setTimeout(() => (!active || results.matches(":active") ? refresh() : run(true)), LIVE_DELAY);
  }
  ws.on((change) => {
    if (change === "links") refresh();
    if (change !== "files") return;
    const touch = ws.vault.fileTouch?.();
    if (touch === undefined || touch === null || touch.length > 0) refresh();
  });

  // The same results drawn again keep their place: the first one in view stays where it was.
  function placeOf() {
    const top = results.getBoundingClientRect().top;
    const group = [...results.querySelectorAll<HTMLElement>(".search-result")].find((el) => el.getBoundingClientRect().bottom > top);
    const path = group && pathOf(group), offset = group ? group.getBoundingClientRect().top - top : 0;
    const scroll = results.scrollTop;
    return () => {
      results.scrollTop = scroll;
      const now = path && groupOf(path);
      if (now) results.scrollTop += now.getBoundingClientRect().top - results.getBoundingClientRect().top - offset;
    };
  }
  const pathOf = (el: Element) => el.querySelector<HTMLElement>("[data-preview-path]")?.dataset.previewPath;
  const groupOf = (path: string) => [...results.querySelectorAll<HTMLElement>(".search-result")].find((el) => pathOf(el) === path);
  /**
   * The marked result, to mark its row in the next list: a file, a match by its line, or a "Show N more" row (of a
   * file's matches, or of the files). When that row has nothing left to show, the last one before it is marked.
   */
  function markOf() {
    const el = results.querySelector<HTMLElement>(".search-result.has-focus, .search-result-file-match.is-selected, .search-result-more.is-selected");
    const within = el?.closest(".search-result"), path = within && pathOf(within), line = el?.dataset.line;
    const more = el?.matches(".search-result-more");
    return () => {
      const group = path ? groupOf(path) : more ? results : null;
      if (!group) return;
      const last = (sel: string) => [...group.querySelectorAll(sel)].at(-1);
      const row = more
        ? group.querySelector(":scope > * > .search-result-more:not([hidden])") ?? last(path ? ".search-result-file-match" : ".search-result")
        : line && group.querySelector(`[data-line="${line}"]`);
      markResult(results, row || (path ? group : null));
    };
  }

  async function render(request: SearchRequest, notes: SearchNote[]) {
    const { seq: mine, query, matchCase: caseSensitive } = request;
    if (mine !== seq) return;
    const q = parseQuery(query, caseSensitive)!;
    const notice = regexNotice(q);
    const found = searchResults(ws.vault.files, notes, path => ws.vault.isExcluded(path), sort);
    // The same search again (a note changed, or an option): what was opened stays open, in place.
    const same = drawn?.query === query && drawn.matchCase === caseSensitive;
    if (!same) limits.clear();
    if (collapse) for (const n of found) if (!folded.has(n.path)) { folded.add(n.path); collapsed.add(n.path); }
    const list = h("div", { class: "search-results-list" });
    const texts = new Map<string, string>();
    const lines = new Map<string, SearchLine[]>();
    const spansIn = (hit: SearchLine) => lineHighlights(hit.text, hit.spans, highlightsOf(q), caseSensitive);
    // The row alone is drawn again, so nothing else moves.
    const toggleContext = async (path: string, hit: SearchLine, row: HTMLElement) => {
      const key = rowKey(path, hit.line), open = !wantsContext(path, hit.line);
      openedRows.delete(key);
      closedRows.delete(key);
      if (open !== moreContext) (open ? openedRows : closedRows).add(key);
      if (open && !texts.has(path)) texts.set(path, await noteText(ws, path));
      if (!row.isConnected) return;
      const next = matchRow(path, hit);
      next.classList.toggle("is-selected", row.classList.contains("is-selected"));
      row.replaceWith(next);
    };
    const matchRow = (path: string, hit: SearchLine): HTMLElement => {
      const spans = spansIn(hit);
      const around = wantsContext(path, hit.line) ? linesAround(texts.get(path) ?? "", hit.line) : { before: "", after: "" };
      // The row shows its whole line when expanded, so the label follows that, neighbours or not.
      const open = wantsContext(path, hit.line);
      const chevron = h(
        "div",
        {
          class: `clickable-icon backlink-context-toggle${open ? " is-expanded" : ""}`,
          "aria-label": open ? "Hide context" : "Show more context",
          onclick: (e: MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();
            void toggleContext(path, hit, row);
          },
        },
        icon("chevrons-up-down", 14),
      );
      const row = h(
        "div",
        {
          class: "search-result-file-match",
          "data-preview-path": path,
          "data-line": String(hit.line),
          onclick: (event: MouseEvent) => void ws.open(path, { where: whereFromEvent(event), line: hit.line, ch: hitColumns(event, spans) }),
        },
        around.before ? h("div", { class: "search-result-context" }, around.before) : null,
        h("div", { class: "search-result-file-match-text" }, ...highlighted(hit.text, spans, open)),
        around.after ? h("div", { class: "search-result-context" }, around.after) : null,
        chevron,
      );
      return row;
    };
    const limitOf = (path: string) => limits.get(path) ?? LINES;
    /** A note's matches past the shown ones, behind one row. `all` has one line more than are shown, if there are more. */
    const moreRow = ({ path, count: total }: SearchNote, all: SearchLine[]) => {
      const label = () => {
        const shown = all.slice(0, limitOf(path)).reduce((sum, hit) => sum + hitCount(spansIn(hit)), 0);
        more.textContent = total > shown ? `Show ${(total - shown).toLocaleString()} more` : "Show more";
        more.hidden = all.length <= limitOf(path);
      };
      const more = h("div", {
        class: "search-result-more",
        onclick: async () => {
          const from = limitOf(path), next = from + MORE_LINES;
          const read = (await api.searchLines(query, caseSensitive, [path], next + 1))[path] ?? [];
          if (!more.isConnected || limitOf(path) !== from) return;
          limits.set(path, next);
          all = read;
          lines.set(path, read);
          const rows = all.slice(from, next).map((hit) => matchRow(path, hit));
          more.before(...rows);
          passMark(results, more, rows[0]);
          label();
        },
      });
      label();
      return more;
    };
    const row = (note: SearchNote) => {
      const { path, count: n } = note;
      const shown = lines.get(path) ?? [];
      const matches = h("div", { class: "search-result-file-matches" }, ...shown.slice(0, limitOf(path)).map((hit) => matchRow(path, hit)));
      if (shown.length > limitOf(path)) matches.append(moreRow(note, shown));
      const result = resultGroup(path, matches, n ? n.toLocaleString() : null, collapsed, (event) => void ws.open(path, { where: whereFromEvent(event) }));
      if (!shown.length) matches.remove();
      return result;
    };
    copied = { ...request, notes: found };
    // As Obsidian: each name match counts once more in the total, though not in its file's own count.
    // A note found by a tag in its properties has no line to count, and is one result all the same.
    const least = needs(q).tags ? 1 : 0;
    const total = found.reduce((sum, n) => sum + Math.max(least, n.count + nameCount(n.path, q, caseSensitive)), 0);
    // A query on names or paths alone (file:, path:) finds files and no matches in them: "0 results" over a list read as wrong.
    const [n, unit] = total || !found.length ? [total, "result"] : [found.length, "file"];
    countLabel.textContent = `${n.toLocaleString()} ${unit}${n === 1 ? "" : "s"}`;
    if (!found.length) {
      drawn = { query, matchCase: caseSensitive, key: () => "", list };
      results.replaceChildren(h("div", { class: "pane-empty" }, notice ?? "No matches found."));
      return;
    }
    if (notice) list.append(h("div", { class: "pane-empty" }, notice));
    const readRows = async (batch: SearchNote[]) => {
      const wide = batch.filter(n => limits.has(n.path));
      const shown = await api.searchLines(query, caseSensitive, batch.map(n => n.path), LINES + 1);
      for (const n of wide) Object.assign(shown, await api.searchLines(query, caseSensitive, [n.path], limitOf(n.path) + 1));
      if (moreContext || openedRows.size > 0) {
        await Promise.all(batch.filter(n => (shown[n.path] ?? []).some(hit => wantsContext(n.path, hit.line)))
          .map(async n => { texts.set(n.path, await noteText(ws, n.path)); }));
      }
      return shown;
    };
    // The list is made off the page and swapped in with its first rows, so the last results stay until then.
    const rows = same ? Math.max(AT_ONCE, results.querySelectorAll(".search-result").length) : AT_ONCE;
    await pagedRows(list, found, row, PAGE, rows, async batch => {
      const shown = await readRows(batch);
      if (drawn?.list !== list && mine !== seq) return false;
      for (const n of batch) lines.set(n.path, shown[n.path] ?? []);
    });
    if (mine !== seq) return;
    if (!lines.size) throw new Error("The matches could not be read.");
    const key = () => JSON.stringify([found, [...lines], [...texts]]);
    if (request.live && same && drawn?.key() === key()) return;
    if (request.live && results.matches(":active")) { refresh(); return; }
    const place = same ? placeOf() : null, mark = same ? markOf() : null;
    drawn = { query, matchCase: caseSensitive, key, list };
    results.replaceChildren(list);
    if (!same) results.scrollTop = 0;
    place?.();
    mark?.();
  }

  function search(query: string) {
    input.value = query;
    queries.emit();
    void run();
  }
  input.addEventListener("input", () => {
    queries.emit();
    void run();
  });
  // Escape leaves the field for the note and keeps the query and its results, so a search is not
  // lost by a stray key (<input type="search"> clears itself on Escape). The clear button clears.
  input.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || composing(e) || e.defaultPrevented || document.querySelector(".menu")) return;
    e.preventDefault();
    if (ws.active.path) ws.view.focus();
    else input.blur();
  });

  const el = h(
    "div",
    { class: "search-view" },
    h("div", { class: "search-input-container global-search-input-container" }, h("div", { class: "search-input-field" }, icon("search", 16), input, caseToggle, clear), settingsBtn),
    panel,
    explainEl,
    info,
    results,
  );
  bindResultKeys(el);

  const rowAt = (event: Event) => (event.target as Element).closest<HTMLElement>("[data-preview-path]");
  // The result opened last is marked, and the arrow keys go on from it.
  results.addEventListener("click", (event) => {
    const row = rowAt(event);
    if (row) markResult(results, row.closest(".search-result-file-match") ?? row.closest(".search-result"));
  });
  // A middle click opens a new tab, as on the file list; a right-click gives the file's menu, as in Obsidian.
  results.addEventListener("mousedown", (event) => { if (event.button === 1) event.preventDefault(); });
  results.addEventListener("auxclick", (event) => {
    if (event.button !== 1) return;
    (event.target as Element).dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ctrlKey: true }));
  });
  results.addEventListener("contextmenu", (event) => {
    const row = rowAt(event), path = row?.dataset.previewPath;
    if (!row || !path || !ws.vault.entry(path)) return;
    event.preventDefault();
    showMenu(menus().link(path, row.classList.contains("search-result-file-title")), { x: event.clientX, y: event.clientY }, { highlight: row });
  });
  return {
    el,
    search,
    restore(query) {
      input.value = query;
      clear.hidden = !query;
      if (active) run();
      else stale = !!query;
    },
    get query() { return input.value; },
    onQuery: queries.on,
    setActive(on) {
      if (on === active) return;
      active = on;
      if (on && stale) run(true);
    },
  };
}

/** Matches in a line, counted as the note's total is: overlapping highlights are one. */
function hitCount(spans: readonly { from: number; to: number }[]): number {
  let count = 0, end = -1;
  for (const s of [...spans].sort((a, b) => a.from - b.from || a.to - b.to)) {
    if (s.from >= end) count++;
    end = Math.max(end, s.to);
  }
  return count;
}
