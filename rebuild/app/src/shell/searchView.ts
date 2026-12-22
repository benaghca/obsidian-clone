// The search view: Rust matches saved notes and counts every occurrence;
// the page sorts/excludes them, reads shown lines for drawn rows, and highlights.

import { api, type SearchNote, type SearchLine } from "../api";
import { writeClipboard } from "../editor/clipboard";
import { noteName, SORT_ORDERS, type SortOrder } from "../paths";
import { dropdown, toggle } from "../settings/controls";
import { readStored, store } from "../storage";
import { whereFromEvent } from "../tabs";
import type { Workspace } from "../workspace";
import { h, iconButton } from "./dom";
import { icon, moreOptionsGlyph } from "./icons";
import { composing, showMenu, type MenuEntry } from "./menu";
import { searchReader, searchResults, type SearchRequest } from "./searchRead";
import { explainQuery, highlightsOf, nameCount, parseQuery, regexNotice, spansOf } from "./searchQuery";

/** Native spans win when the command sent some. An empty list is a plain query: highlight every word. */
export function lineHighlights(
  text: string,
  native: readonly { from: number; to: number }[] | undefined,
  words: string[],
  matchCase: boolean,
) {
  return native?.length ? native.slice() : spansOf(text, words, matchCase);
}
import { bindResultKeys, hitColumns, highlighted, linesAround, noteText, pagedRows, resultGroup } from "./sideView";

const LINES = 5;
const PAGE = 50;
/** A sidebar's height of results, drawn with the key (the rest of the page just after). */
const AT_ONCE = 12;
const OPTIONS_KEY = "grove.search";

export function createSearchView(ws: Workspace): { el: HTMLElement; search(query: string): void } {
  const saved = readStored(OPTIONS_KEY, {}) as { sort?: SortOrder; matchCase?: boolean };
  let sort: SortOrder = SORT_ORDERS.some(([o]) => o === saved.sort) ? saved.sort! : "alphabetical";
  let matchCase = saved.matchCase === true;
  const remember = () => store(OPTIONS_KEY, { sort, matchCase });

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
        const item: MenuEntry = { title: "Copy search results", icon: "copy", disabled: true, action: () => writeClipboard(text) };
        const refresh = showMenu([item], count);
        if (snapshot?.notes.length) {
          void api.searchLines(snapshot.query, snapshot.matchCase, snapshot.notes.map(n => n.path), LINES).then(lines => {
            if (snapshot.seq !== seq) return;
            text = snapshot.notes.map(n => `${noteName(n.path)}\n${(lines[n.path] ?? []).map(line => `\t${line.text}`).join("\n")}`).join("\n\n");
            item.disabled = false;
            refresh?.();
          }).catch(err => console.error("Could not read search results for copying", err));
        }
      },
    },
    countLabel,
    moreOptionsGlyph(),
  );
  const results = h("div", { class: "search-results" });
  const explainEl = h("div", { class: "search-explain" });
  explainEl.hidden = true;
  let settingsOpen = false;
  let moreContext = false;
  let explain = false;
  let collapse = false;
  const texts = new Map<string, string>();
  const openedRows = new Set<string>();
  const closedRows = new Set<string>();
  const rowKey = (path: string, line: number) => `${path}:${line}`;
  const wantsContext = (path: string, line: number) => (moreContext ? !closedRows.has(rowKey(path, line)) : openedRows.has(rowKey(path, line)));
  let copied: (SearchRequest & { notes: SearchNote[] }) | null = null;
  const settingRow = (name: string, onChange: (on: boolean) => void) =>
    h("div", { class: "search-settings-row" }, h("div", { class: "search-settings-name" }, name), toggle(false, onChange, name));
  const panel = h(
    "div",
    { class: "search-settings" },
    settingRow("Collapse results", (on) => {
      collapse = on;
      if (!on) collapsed.clear();
      void run();
    }),
    settingRow("Show more context", (on) => {
      moreContext = on;
      closedRows.clear();
      void run();
    }),
    settingRow("Explain search terms", (on) => {
      explain = on;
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
    void run();
  }, "Sort order");
  const info = h("div", { class: "search-results-info" }, count, order);
  const collapsed = new Set<string>();
  let seq = 0;

  function toggleContext(path: string, line: number) {
    const key = rowKey(path, line);
    if (wantsContext(path, line)) {
      openedRows.delete(key);
      if (moreContext) closedRows.add(key);
      else closedRows.delete(key);
    } else {
      closedRows.delete(key);
      openedRows.add(key);
    }
    void run();
  }

  const reader = searchReader(ws, render, (request, error) => {
    if (request.seq !== seq) return;
    console.error("Could not search notes", error);
    countLabel.textContent = "0 results";
    results.replaceChildren(h("div", { class: "pane-empty" }, "Could not read search results."));
  });

  function run() {
    const mine = ++seq;
    const query = input.value;
    const q = parseQuery(query, matchCase);
    clear.hidden = !query;
    copied = null;
    if (explain) explainEl.textContent = q ? explainQuery(q) : "Enter a search to explain it.";
    if (!q) {
      reader.cancel();
      countLabel.textContent = "";
      results.replaceChildren();
      return;
    }
    reader.read({ query, matchCase, seq: mine });
  }

  function render(request: SearchRequest, notes: SearchNote[]) {
    const { seq: mine, query, matchCase: caseSensitive } = request;
    if (mine !== seq) return;
    const q = parseQuery(query, caseSensitive)!;
    const notice = regexNotice(q);
    const found = searchResults(ws.vault.files, notes, path => ws.vault.isExcluded(path), sort);
    if (collapse) for (const n of found) collapsed.add(n.path);
    texts.clear();
    const lines = new Map<string, SearchLine[]>();
    const matchRow = (path: string, hit: SearchLine) => {
      const spans = lineHighlights(hit.text, hit.spans, highlightsOf(q), caseSensitive);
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
            toggleContext(path, hit.line);
          },
        },
        icon("chevrons-up-down", 14),
      );
      return h(
        "div",
        {
          class: "search-result-file-match",
          "data-preview-path": path,
          onclick: (event: MouseEvent) => void ws.open(path, { line: hit.line, ch: hitColumns(event, spans) }),
        },
        around.before ? h("div", { class: "search-result-context" }, around.before) : null,
        h("div", { class: "search-result-file-match-text" }, ...highlighted(hit.text, spans, open)),
        around.after ? h("div", { class: "search-result-context" }, around.after) : null,
        chevron,
      );
    };
    const row = ({ path, count: n }: SearchNote) => {
      const shown = lines.get(path) ?? [];
      const matches = h("div", { class: "search-result-file-matches" }, ...shown.slice(0, LINES).map((hit) => matchRow(path, hit)));
      const result = resultGroup(path, matches, n ? n.toLocaleString() : null, collapsed, (event) => void ws.open(path, { where: whereFromEvent(event) }));
      if (!shown.length) matches.remove();
      return result;
    };
    copied = { ...request, notes: found };
    // As Obsidian: each name match counts once more in the total, though not in its file's own count.
    const total = found.reduce((sum, n) => sum + n.count + nameCount(n.path, q, caseSensitive), 0);
    // A query on names or paths alone (file:, path:) finds files and no matches in them: "0 results" over a list read as wrong.
    const [n, unit] = total || !found.length ? [total, "result"] : [found.length, "file"];
    countLabel.textContent = `${n.toLocaleString()} ${unit}${n === 1 ? "" : "s"}`;
    results.replaceChildren();
    if (!found.length) {
      results.append(h("div", { class: "pane-empty" }, notice ?? "No matches found."));
      return;
    }
    if (notice) results.append(h("div", { class: "pane-empty" }, notice));
    pagedRows(results, found, row, PAGE, AT_ONCE, async batch => {
      const shown = await api.searchLines(query, caseSensitive, batch.map(n => n.path), LINES);
      if (mine !== seq) return false;
      if (moreContext || openedRows.size > 0) {
        await Promise.all(batch.filter(n => (shown[n.path] ?? []).some(hit => wantsContext(n.path, hit.line)))
          .map(async n => { const text = await noteText(ws, n.path); if (mine === seq) texts.set(n.path, text); }));
      }
      if (mine !== seq) return false;
      for (const n of batch) lines.set(n.path, shown[n.path] ?? []);
    });
  }

  function search(query: string) {
    input.value = query;
    void run();
  }
  input.addEventListener("input", () => void run());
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
  return { el, search };
}
