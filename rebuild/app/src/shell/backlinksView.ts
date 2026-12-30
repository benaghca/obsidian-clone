// Backlinks view for the right sidebar. "Linked mentions" are the notes
// whose [[links]] resolve to the open note, from a targeted backend read,
// grouped per note with the line around each link and the link
// highlighted. "Unlinked mentions" are plain-text uses of the note's title,
// found with the backend's search; that section starts collapsed and is only
// searched while it is open. Each mention is its own row. Clicking a result
// opens the note at it. Link, on the row, wraps that one mention as a link.
//
// None of this runs on a keystroke: it follows note switches, and the link
// index, which the workspace refreshes a second after a save.

import { api, type Backlink, type SearchHit } from "../api";
import { updateNoteText } from "../fileOps";
import { splitFrontmatter } from "../editor/frontmatter";
import { kept } from "../memo";
import { noteBacklinks, VaultMoved } from "../links/backlinks";
import { compareFiles, explorerName, isNoteFile, noteName, SORT_ORDERS, type SortOrder } from "../paths";
import { onPageRegainsDisk, pageOwnsDisk, pageRead, pageVault, rootGeneration } from "../vaultRoot";
import { whereFromEvent } from "../tabs";
import type { Workspace } from "../workspace";
import { h, iconButton } from "./dom";
import { icon } from "./icons";
import { linkSpans, nameSpans, type Span } from "./mentions";
import { showMenu } from "./menu";
import type { Menus } from "./menus";
import { spansIn, spansInSliced, type NoteSpans } from "./noteSpans";
import { propertyIndex } from "./propertyIndex";
import { linkAt } from "./tableLink";
import { afterPaint, bindResultKeys, bindRowMouse, collapseResultsButton, groupList, hitColumns, highlighted, linesAround, noteText, pagedRows, resultGroup, section, type SideView } from "./sideView";

interface Mention {
  from: string;
  line: number;
  text: string;
  /** Mentions on this line (one row shows them all). */
  count: number;
  /** Its columns, when it is one of several rows for a line (an unlinked mention). */
  at?: Span;
  /** Highlighted columns, worked out only when the row is drawn. */
  spans: () => Span[];
}

const UNLINKED_DELAY = 300;
/**
 * Least time between two refreshes that link-index or file-list changes start. A
 * rename's link update or a sync refreshes the index once per note it writes, and
 * every refresh rebuilds the list: a burst is shown a few times a second instead.
 */
const INDEX_REFRESH_GAP = 400;
/** Lines asked of the search first, and the most unlinked mentions listed. */
const SEARCH_LIMIT = 500;
/** Matches shown per note before a "show more" row; keeps the DOM small for heavily linked notes. */
const PAGE = 25;

/** Tabs that show one file of the vault (notes link to and embed these as they do a note). */
const FILE_VIEWS = new Set(["canvas", "base", "drawing", "image", "audio", "video", "pdf"]);

/**
 * The Backlinks view. `pathOf` is the file it is for: in the right sidebar, the
 * active pane's note, or the canvas, base, drawing, image, media or PDF it shows;
 * a pane's own note when shown under it ("Backlinks in document").
 */
export function createBacklinksView(ws: Workspace, menus: () => Menus, pathOf: () => string | null = () => ws.active.path ?? (FILE_VIEWS.has(ws.active.type ?? "") ? ws.active.viewFile ?? null : null)): SideView {
  const collapsedFiles = new Set<string>();
  /** A row opened from its chevron, and a row folded while Show more context is on. */
  const opened = new Set<string>();
  const closed = new Set<string>();
  let noteCache = new Map<string, string>();
  /** What the notes of `noteCache` are where, once asked. */
  let spansCache = new Map<string, NoteSpans>();
  /** Files came or went: a link may resolve elsewhere now, so every row is made again. */
  let structure = 0;
  let unlinkedOpen = false;
  let moreContext = false;
  let sort: SortOrder = "alphabetical";
  let filterText = "";

  const linked = section("Linked mentions", true, () => {});
  const unlinked = section("Unlinked mentions", false, (open) => {
    unlinkedOpen = open;
    if (open) scheduleUnlinked(0);
  });
  const pane = h("div", { class: "backlink-pane", tabindex: "0" });
  const filterInput = h("input", { class: "backlink-filter", type: "search", placeholder: "Filter...", "aria-label": "Filter backlinks" });
  filterInput.hidden = true;
  const contextBtn = iconButton(icon("move-vertical", 16), "Show more context", () => {
    moreContext = !moreContext;
    closed.clear();
    contextBtn.classList.toggle("is-active", moreContext);
    renderLinked();
    scheduleUnlinked(0);
  });
  const sortBtn = iconButton(icon("arrow-up-narrow-wide", 16), "Change sort order", () => {
    showMenu(SORT_ORDERS.map(([order, title]) => ({
      title,
      checked: order === sort,
      action: () => {
        sort = order;
        sortBtn.classList.toggle("is-active", order !== "alphabetical");
        renderLinked();
        scheduleUnlinked(0);
      },
    })), sortBtn);
  });
  const filterBtn = iconButton(icon("search", 16), "Show search filter", () => {
    const on = filterInput.hidden !== false;
    filterBtn.classList.toggle("is-active", on);
    filterInput.hidden = !on;
    if (!on && filterText) {
      filterText = "";
      filterInput.value = "";
      renderLinked();
      scheduleUnlinked(0);
    } else if (on) filterInput.focus();
  });
  const toolbar = h("div", { class: "nav-buttons-container backlink-toolbar" }, collapseResultsButton(pane, () => { linkedList.finish(); unlinkedList.finish(); }), contextBtn, sortBtn, filterBtn);
  const el = h("div", { class: "backlink-view" }, h("div", { class: "nav-header" }, toolbar, filterInput), pane);
  pane.append(linked.el, unlinked.el);
  bindResultKeys(pane);
  bindRowMouse(pane, ws, menus);
  const linkedList = groupList(linked.body), unlinkedList = groupList(unlinked.body);

  let active = false;
  let unlinkedTimer = 0;
  let unlinkedSeq = 0;
  let linkedSeq = 0;
  /** The file the list is for; undefined until the first refresh, so it draws even for no file. */
  let linkedPath: string | null | undefined = undefined;
  let linkedEntries: Backlink[] = [];
  /** A refresh is reading; an index or file change meanwhile sets `again`. */
  let reading = false;
  let again = false;
  let lastRefresh = -Infinity;
  let indexTimer = 0;
  /** Set while a read was dropped for a vault switch: a rollback refreshes once. */
  let stopWaiting: (() => void) | null = null;
  /** One refresh for every read dropped after the page owned the backend again. */
  let recoverTimer = 0;
  /** The generation the last refresh read in: its reads already belong to the current owner. */
  let refreshedIn = -1;

  const rowKey = (m: Mention) => `${m.from}:${m.line}`;
  const wantsContext = (m: Mention) => !closed.has(rowKey(m)) && (moreContext || opened.has(rowKey(m)));

  filterInput.addEventListener("input", () => {
    filterText = filterInput.value;
    renderLinked();
    scheduleUnlinked(0);
  });

  function passes(m: Mention): boolean {
    const q = filterText.trim().toLowerCase();
    return !q || noteName(m.from).toLowerCase().includes(q) || m.text.toLowerCase().includes(q);
  }

  /** Rows grouped per note; returns the number of mentions shown (Obsidian's count). */
  function renderGroups(into: typeof linkedList, mentions: Mention[], emptyText: string, row: (m: Mention) => HTMLElement) {
    const byFile = new Map<string, Mention[]>();
    for (const m of mentions) if (passes(m)) kept(byFile, m.from, () => []).push(m);
    const entries = new Map(ws.vault.files.map((f) => [f.path, f]));
    const order = compareFiles(sort);
    const files = [...byFile.keys()].sort((a, b) => order(
      entries.get(a) ?? { name: noteName(a), mtime_ms: 0, ctime_ms: 0 },
      entries.get(b) ?? { name: noteName(b), mtime_ms: 0, ctime_ms: 0 },
    ));
    into.draw(files.map((path) => {
      const all = byFile.get(path)!;
      return {
        path,
        key: `${structure}\n${pathOf()}\n${all.map(rowDraws).join("\n")}`,
        rows: Math.min(all.length, PAGE),
        make: () => {
          const matches = h("div", { class: "search-result-file-matches" });
          pagedRows(matches, all, row, PAGE);
          return resultGroup(path, matches, total(all).toLocaleString(), collapsedFiles, (event) => void ws.open(path, { where: whereFromEvent(event) }));
        },
      };
    }), emptyText);
    return total(mentions.filter(passes));
  }

  const total = (mentions: Mention[]) => mentions.reduce((n, m) => n + m.count, 0);

  /** Everything a mention's row draws, but for what its links resolve to (`structure`). */
  const rowDraws = (m: Mention) => {
    const around = contextOf(m);
    return `${m.line}:${m.count}:${m.at ? `${m.at.from}-${m.at.to}` : ""}:${wantsContext(m) ? 1 : 0}:${m.text}${around ? `\n${around.before}\n${around.after}` : ""}`;
  };

  function contextOf(m: Mention): { before: string; after: string } | null {
    if (!wantsContext(m)) return null;
    const text = noteCache.get(m.from);
    if (text === undefined) return null;
    const around = linesAround(text, m.line);
    return around.before || around.after ? around : null;
  }

  function queueContext(mentions: Mention[], again: () => void) {
    const missing = [...new Set(mentions.filter(wantsContext).map((m) => m.from))].filter((p) => !noteCache.has(p));
    if (!missing.length) return;
    const cache = noteCache;
    // All of the batch is this vault's, or none of it is kept.
    void pageRead(() => Promise.all(missing.map(async (p) => [p, await noteText(ws, p)] as const))).then((texts) => {
      if (noteCache !== cache) return;
      for (const [p, text] of texts) cache.set(p, text);
      again();
    }, (err) => {
      if (err instanceof VaultMoved) refreshWhenOwned();
    });
  }

  function contextChevron(m: Mention) {
    const on = wantsContext(m);
    return h("div", {
      class: `clickable-icon backlink-context-toggle${on ? " is-expanded" : ""}`,
      "aria-label": on ? "Hide context" : "Show more context",
      onclick: (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const key = rowKey(m);
        if (wantsContext(m)) {
          opened.delete(key);
          if (moreContext) closed.add(key);
          else closed.delete(key);
        } else {
          closed.delete(key);
          opened.add(key);
        }
        renderLinked();
        if (unlinkedOpen) void renderUnlinked();
      },
    }, icon("chevrons-up-down", 14));
  }

  function mentionRow(m: Mention, button: HTMLElement | null) {
    const spans = m.spans();
    const ctx = contextOf(m);
    const open = (event: MouseEvent) => void ws.open(m.from, { where: whereFromEvent(event), line: m.line, ch: hitColumns(event, spans) });
    const chevron = contextChevron(m);
    const cls = `search-result-file-match${wantsContext(m) ? " is-expanded" : ""}`;
    if (!ctx && !button) {
      return h("div", { class: cls, "data-preview-path": m.from, onclick: open }, ...highlighted(m.text, spans, wantsContext(m)), chevron);
    }
    return h("div", { class: cls, "data-preview-path": m.from, onclick: open },
      ctx?.before ? h("div", { class: "search-result-context" }, ctx.before) : null,
      h("div", { class: "search-result-file-match-text" }, ...highlighted(m.text, spans, wantsContext(m))),
      ctx?.after ? h("div", { class: "search-result-context" }, ctx.after) : null,
      button,
      chevron);
  }

  function renderLinked() {
    const path = pathOf();
    const entries = path === linkedPath ? linkedEntries : [];
    const resolved = new Map<string, boolean>();
    // Link targets resolve from the note they are in.
    const isHere = (target: string, from: string) => kept(resolved, `${from}\n${target}`, () => ws.resolve(target, from) === path);
    // One row per line, however many links it has; the count is every link.
    const byLine = new Map<string, Mention>();
    for (const b of entries) {
      const row = byLine.get(`${b.from}:${b.line}`);
      if (row) row.count++;
      else byLine.set(`${b.from}:${b.line}`, { ...b, count: 1, spans: () => linkSpans(b.text, (t) => isHere(t, b.from)) });
    }
    const mentions = [...byLine.values()];
    const n = renderGroups(linkedList, mentions, path ? "No backlinks found." : "No file is open.", (m) => mentionRow(m, null));
    linked.count.textContent = n ? n.toLocaleString() : "";
    queueContext(mentions, renderLinked);
  }

  function scheduleUnlinked(ms: number) {
    clearTimeout(unlinkedTimer);
    if (active && unlinkedOpen) unlinkedTimer = window.setTimeout(() => void renderUnlinked(), ms);
  }

  async function renderUnlinked() {
    const path = pathOf();
    const seq = ++unlinkedSeq;
    if (!path) {
      renderGroups(unlinkedList, [], "No file is open.", (m) => mentionRow(m, null));
      unlinked.count.textContent = "";
      return;
    }
    let names: string[] = [];
    let notes: Awaited<ReturnType<ReturnType<typeof propertyIndex>["notes"]>> = new Map();
    let found: { m: Mention; span: Span }[] = [];
    const mentions: Mention[] = [];
    const inOrder = (a: Mention, b: Mention) => a.line - b.line;
    const seen = new Set<string>();
    const look = (hit: SearchHit) => {
      const at = `${hit.path}:${hit.line}`;
      if (seen.has(at)) return; // from the shorter answer, or found by another of its names
      seen.add(at);
      // Properties are values, not text: a link put there could break their YAML.
      const props = notes.get(hit.path);
      if (props && hit.line <= props.lines.length + 2) return;
      if (hit.line === 0 || hit.path === path || !isNoteFile(hit.path) || ws.vault.isExcluded(hit.path)) return;
      // One row per mention, so Link wraps that occurrence and leaves the others.
      for (const span of nameSpans(hit.text, names)) {
        const m: Mention = { from: hit.path, line: hit.line, text: hit.text, count: 1, at: span, spans: () => [span] };
        if (passes(m)) found.push({ m, span });
      }
    };
    try {
      [names, notes] = await pageRead(() => Promise.all([namesOf(path), propertyIndex(ws).notes()]));
      // The search gives a line of every note before a second line of any, and most of a hub's are links to it
      // already: ask for more until there are enough mentions or no more lines (S1208 TU). One more than is
      // listed tells whether there are more, and only those that are text and pass the filter count.
      for (let limit = SEARCH_LIMIT; mentions.length <= SEARCH_LIMIT; limit *= 4) {
        const answers = await pageRead(() => Promise.all(names.map((name) => api.search(name, limit))));
        if (seq !== unlinkedSeq || pathOf() !== path) return; // superseded
        found = [];
        for (const hit of answers.flat()) look(hit);
        // A note's lines in order, whichever name found them.
        if (names.length > 1) found.sort((a, b) => inOrder(a.m, b.m));
        for (let i = 0; i < found.length && mentions.length <= SEARCH_LIMIT; i += SEARCH_LIMIT + 1) {
          const text = await inText(found.slice(i, i + SEARCH_LIMIT + 1), () => seq === unlinkedSeq).catch((err) => {
            if (err instanceof VaultMoved) throw err;
            console.error("Could not read unlinked mentions", err);
            return null;
          });
          if (!text || seq !== unlinkedSeq || pathOf() !== path) return; // unread, or superseded
          mentions.push(...text);
        }
        if (answers.every((hits) => hits.length < limit)) break;
      }
    } catch (err) {
      // A vault switch held the page or moved the backend: show nothing it answered.
      if (err instanceof VaultMoved) {
        if (seq === unlinkedSeq) refreshWhenOwned();
        return;
      }
      console.error("Could not search for unlinked mentions", err);
    }
    if (seq !== unlinkedSeq || pathOf() !== path) return; // superseded
    if (names.length > 1) mentions.sort(inOrder);
    const capped = mentions.length > SEARCH_LIMIT;
    if (capped) mentions.length = SEARCH_LIMIT;
    const n = renderGroups(unlinkedList, mentions, "No unlinked mentions found.", (m) => unlinkedRow(m, path));
    unlinked.count.textContent = n ? n.toLocaleString() + (capped ? "+" : "") : "";
    queueContext(mentions, () => seq === unlinkedSeq && void renderUnlinked());
  }

  /** The mentions that are plain text, not in code or a link over several lines: only a note's whole text tells. */
  async function inText(found: { m: Mention; span: Span }[], wanted: () => boolean): Promise<Mention[]> {
    const texts = noteCache, read = spansCache;
    const missing = [...new Set(found.map(({ m }) => m.from))].filter((p) => !texts.has(p));
    if (missing.length) {
      const got = await pageRead(() => Promise.all(missing.map(async (p) => [p, await noteText(ws, p)] as const)));
      for (const [p, text] of got) texts.set(p, text);
    }
    let until = performance.now() + 6;
    const starts = new Map<string, number[]>();
    const out: Mention[] = [];
    for (const { m, span } of found) {
      const text = texts.get(m.from)!;
      let spans = read.get(m.from);
      if (!spans) {
        // Many short notes are as long a task as one long one.
        if (performance.now() > until) {
          await new Promise((resolve) => setTimeout(resolve, 0));
          until = performance.now() + 6;
        }
        read.set(m.from, (spans = await spansInSliced(text)));
      }
      if (!wanted()) return [];
      const at = kept(starts, m.from, () => {
        const lines = [0];
        for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) lines.push(i + 1);
        return lines;
      })[m.line - 1];
      // A line the search found that has changed since is not known to be either: Link looks again.
      if (at !== undefined && text.startsWith(m.text, at) && spans.taken(at + span.from, at + span.to)) continue;
      out.push(m);
    }
    return out;
  }

  /** What notes call a file: its name as the file explorer shows it (a canvas's without ".canvas"), and a note's aliases. */
  async function namesOf(path: string): Promise<string[]> {
    const aliases = isNoteFile(path) ? await propertyIndex(ws).aliases() : [];
    const names = [explorerName(path), ...aliases.filter((a) => a.path === path).map((a) => a.alias)];
    return names.filter((name, i) => names.findIndex((n) => n.toLowerCase() === name.toLowerCase()) === i);
  }

  /** The line, with this mention highlighted, and a Link button that wraps it in a link to `target`. */
  function unlinkedRow(m: Mention, target: string) {
    const button = h("button", {
      class: "search-result-file-match-replace-button",
      type: "button",
      onclick: (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        void linkMention(m, target);
      },
    }, "Link");
    return mentionRow(m, button);
  }

  /**
   * Turn this one mention into a link to `target`, the file its row was found for, in the other
   * note, if that text is still there. A row left from another file (the pane moved on) does nothing.
   */
  async function linkMention(m: Mention, target: string) {
    const span = m.spans()[0];
    if (!span || pathOf() !== target) return;
    let disk: string | undefined;
    let names: string[];
    try {
      names = await pageRead(() => namesOf(target));
      // From this page's vault only: the edit below is written back to it.
      if (!ws.editors.doc(m.from)) disk = await pageRead(() => api.readNote(m.from, pageVault() || undefined));
    } catch (err) {
      if (!(err instanceof VaultMoved)) console.error("Could not link mention", err);
      return;
    }
    if (pathOf() !== target) return;
    // Read after the last wait, and changed in this same turn: the note may have been edited, or opened, meanwhile.
    const doc = ws.editors.doc(m.from);
    const note = doc?.toString() ?? disk;
    if (note === undefined) return;
    const lines = note.split("\n");
    const line = lines[m.line - 1];
    if (line === undefined || m.line <= (splitFrontmatter(lines)?.close ?? -1) + 1) return;
    const still = nameSpans(line, names).some((s) => s.from === span.from && s.to === span.to);
    if (!still) return;
    const word = line.slice(span.from, span.to);
    const at = lines.slice(0, m.line - 1).reduce((sum, l) => sum + l.length + 1, span.from);
    // Code or a link is no text to link in; the line may have become part of one since its row was drawn.
    if (spansIn(note).taken(at, at + word.length)) {
      noteCache.delete(m.from);
      spansCache.delete(m.from);
      return scheduleUnlinked(0);
    }
    const insert = linkAt(note, at, ws.linkTo(target, m.from, word));
    if (doc) {
      const { from } = doc.line(m.line);
      if (!ws.editors.change(m.from, { changes: { from: from + span.from, to: from + span.to, insert } })) console.warn(`${m.from} was not changed: Grove is closing`);
      return;
    }
    lines[m.line - 1] = line.slice(0, span.from) + insert + line.slice(span.to);
    await updateNoteText(ws, m.from, lines.join("\n"), note);
  }

  /** The link index or file list changed: refresh after the running one, and at most once per gap. */
  function indexChanged() {
    if (reading) again = true;
    else if (!indexTimer) indexTimer = window.setTimeout(refresh, Math.max(0, lastRefresh + INDEX_REFRESH_GAP - performance.now()));
  }

  /**
   * A read was dropped for a vault switch. If the page owns the backend again
   * (the switch rolled back before the reply landed), refresh now; otherwise once
   * it does. A finished switch reloads the page; one that stays sealed never calls.
   */
  function refreshWhenOwned() {
    if (!active) return;
    if (pageOwnsDisk()) {
      // A refresh since the page got the backend back covers this drop already.
      if (refreshedIn === rootGeneration()) return;
      recoverTimer ||= window.setTimeout(() => {
        recoverTimer = 0;
        void refresh();
      }, 0);
      return;
    }
    stopWaiting ??= onPageRegainsDisk(() => {
      stopWaiting?.();
      stopWaiting = null;
      refreshWhenOwned();
    });
  }

  async function refresh() {
    clearTimeout(indexTimer);
    indexTimer = 0;
    // This refresh covers any recovery still queued.
    clearTimeout(recoverTimer);
    recoverTimer = 0;
    if (!active) return;
    // A vault switch holds the page (sealed, or the backend already moved): read
    // nothing from either vault and keep the list. A rollback refreshes again.
    if (!pageOwnsDisk()) {
      ++linkedSeq;
      reading = again = false;
      refreshWhenOwned();
      return;
    }
    // This read supersedes one still running, and covers the changes it was owed.
    reading = again = false;
    refreshedIn = rootGeneration();
    lastRefresh = performance.now();
    const mine = ++linkedSeq;
    const path = pathOf();
    noteCache = new Map();
    spansCache = new Map();
    // Another note's list starts over at once; the same note's stays until the new read is in.
    if (path !== linkedPath) {
      linkedPath = path;
      linkedEntries = [];
      // Empty until the read is in, not "No backlinks found." over a note that has some.
      if (path) {
        linkedList.clear();
        linked.count.textContent = "";
      } else renderLinked();
      // The unlinked rows found for the last file go too, and their search's reply is dropped.
      ++unlinkedSeq;
      unlinkedList.clear();
      unlinked.count.textContent = "";
    }
    scheduleUnlinked(UNLINKED_DELAY);
    if (!path) return;
    reading = true;
    try {
      const entries = await noteBacklinks(ws)(path);
      if (!active || mine !== linkedSeq || pathOf() !== path) return;
      linkedEntries = entries;
      renderLinked();
    } catch (err) {
      // Dropped for a vault switch: refresh once the page owns the backend again.
      if (err instanceof VaultMoved) {
        if (mine === linkedSeq) refreshWhenOwned();
      } else console.error("Could not read backlinks", err);
    } finally {
      if (mine === linkedSeq) {
        reading = false;
        if (again) {
          again = false;
          indexChanged();
        }
      }
    }
  }

  ws.on((change) => {
    // No pieces: a later read of the list that changed only times.
    if (change === "files" && ws.vault.fileTouch()?.length !== 0) structure++;
    if (!active) return;
    if (change === "show" || change === "pane") afterPaint(refresh);
    else if (change === "links" || change === "files") indexChanged();
  });

  return {
    el,
    setActive(next) {
      if (next === active) return;
      active = next;
      if (active) afterPaint(refresh);
      else {
        clearTimeout(unlinkedTimer);
        clearTimeout(indexTimer);
        indexTimer = 0;
        reading = again = false;
        stopWaiting?.();
        stopWaiting = null;
        clearTimeout(recoverTimer);
        recoverTimer = 0;
        ++linkedSeq;
        ++unlinkedSeq;
      }
    },
  };
}
