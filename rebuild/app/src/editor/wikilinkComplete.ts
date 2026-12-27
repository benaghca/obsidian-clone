// File, heading and block completions share CodeMirror's fuzzy matcher.
import { autocompletion, currentCompletions, selectedCompletionIndex, setSelectedCompletion, type Completion, type CompletionContext, type CompletionResult, type CompletionSource } from "@codemirror/autocomplete";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { isolateHistory } from "@codemirror/commands";
import { ChangeSet, type ChangeSpec, type EditorState, type Extension, Facet, type Text } from "@codemirror/state";
import { getTooltip, showTooltip, tooltips, ViewPlugin, type EditorView, type ViewUpdate } from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import { parentDir } from "../paths";
import { frontmatterField } from "./frontmatter";
import { type EditorHost, editorHost } from "./host";
import { latexSource, mathSuggestAt } from "./mathHelp";
import { headingLabel, headingTarget } from "./headings";
import { markdownSyntax } from "./syntax";
import { headingsFromTree, plainText } from "./outline";

function insertLink(view: EditorView, from: number, to: number, link: string, blockId: ChangeSpec = []) {
  const closed = view.state.sliceDoc(to, to + 2) === "]]";
  const changes = ChangeSet.of([blockId, { from, to: closed ? to + 2 : to, insert: link }], view.state.doc.length);
  view.dispatch({ changes, selection: { anchor: changes.mapPos(from, -1) + link.length },
    userEvent: "input.complete", annotations: isolateHistory.of("full") });
}
function applyLink(view: EditorView, completion: Completion, from: number, to: number) {
  const host = view.state.facet(editorHost);
  const path = (completion as Completion & { path: string }).path;
  insertLink(view, from - 2, to, host ? host.formatLink(path, view) : `[[${completion.label}]]`);
}

interface Block { from: number; to: number; label: string; id?: string; separate: boolean }
/** Syntax-tree blocks, preserving Markdown positions for a minimal ID insertion. */
export function linkBlocks(tree: Tree, doc: Text, start = 0): Block[] {
  const blocks: Block[] = [], source = doc.toString();
  function add(node: SyntaxNode) {
    if (node.from < start) return;
    const nested = node.name === "ListItem" ? node.getChild("BulletList") ?? node.getChild("OrderedList") : null;
    const to = nested ? node.from + source.slice(node.from, nested.from).trimEnd().length : node.to;
    const raw = source.slice(node.from, to);
    if (!raw.trim() || /^\^[a-zA-Z0-9-]+\s*$/.test(raw)) return;
    const inline = /(?:^|[ \t]+)\^([a-zA-Z0-9-]+)[ \t]*$/.exec(raw);
    const separate = !/^(Paragraph|ListItem|ATXHeading[1-6])$/.test(node.name);
    const after = /^\s*\n\s*\^([a-zA-Z0-9-]+)[ \t]*(?:\n|$)/.exec(source.slice(to));
    let label = inline ? raw.slice(0, inline.index) : raw;
    if (node.name === "FencedCode") label = label.replace(/^[^\n]*\n/, "").replace(/\n[ \t]*(`{3,}|~{3,})[ \t]*$/, "");
    else label = label.replace(/^[ \t]*>[ \t]?/gm, "").replace(/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?/gm, "").split("\n").map(plainText).join("\n");
    blocks.push({ from: node.from, to, label: label.trim(), id: inline?.[1] ?? after?.[1], separate });
  }
  function list(node: SyntaxNode) {
    for (let item = node.firstChild; item; item = item.nextSibling) if (item.name === "ListItem") {
      add(item);
      for (let child = item.firstChild; child; child = child.nextSibling) if (child.name === "BulletList" || child.name === "OrderedList") list(child);
    }
  }
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.name === "BulletList" || node.name === "OrderedList") list(node); else add(node);
  }
  return blocks;
}

async function subpathSource(ctx: CompletionContext, from: number, target: string, blocks: boolean, queryFrom: number): Promise<CompletionResult | null> {
  const host = ctx.state.facet(editorHost)!;
  const view = ctx.view;
  if (!view || !host.linkDocument) return null;
  const [path, section] = target.split("#");
  target = path;
  const document = await host.linkDocument(target, view);
  if (!document || ctx.aborted) return null;
  const { state } = document, doc = state.doc;
  let tree: Tree | null = null;
  while (!ctx.aborted && !(tree = ensureSyntaxTree(state, doc.length, 4))) await new Promise(resolve => setTimeout(resolve, 0));
  if (!tree || ctx.aborted) return null;
  const start = state.field(frontmatterField, false)?.end ?? 0;
  const headings = headingsFromTree(tree, doc).filter(h => h.from >= start);
  const sectionIndex = section ? headings.findIndex(h => headingTarget(headingLabel(doc.lineAt(h.from).text)).toLowerCase() === headingTarget(section).toLowerCase()) : -1;
  if (section && sectionIndex < 0) return null;
  const begin = headings[sectionIndex], end = begin ? headings.slice(sectionIndex + 1).find(h => h.level <= begin.level)?.from ?? doc.length : doc.length;
  const options: Completion[] = [];
  // The note's own blocks need its editor to add an id; a nested editor (a table cell) is not it.
  if (blocks && document.current && !ctx.state.doc.eq(doc)) return null;
  if (blocks) for (const block of linkBlocks(tree, doc, start)) {
    if (begin && (block.from < begin.from || block.from >= end)) continue;
    if (document.current && block.from <= ctx.pos && block.to >= ctx.pos) continue;
    options.push({ label: block.id ? `${block.label} ${block.id}` : block.label, displayLabel: block.label, detail: block.id, type: "block", apply(view, _option, _from, to) {
      let change: ChangeSpec = [], id = block.id;
      if (!id) {
        do { id = crypto.randomUUID().replaceAll("-", "").slice(0, 6); } while (doc.toString().includes(`^${id}`));
        change = { from: block.to, insert: `${block.separate ? "\n\n" : " "}^${id}` };
        if (document.current ? !view.state.doc.eq(doc) : !host.insertBlockId?.(document, change, view)) return;
      }
      insertLink(view, from, to, host.formatLink(target ? document.path! : "", view, undefined, `#^${id}`), document.current ? change : []);
    } });
  }
  else for (const heading of headings) {
    const raw = headingLabel(doc.lineAt(heading.from).text);
    options.push({ label: raw, detail: `H${heading.level}`, type: "heading", apply(view, _option, _from, to) {
      insertLink(view, from, to, host.formatLink(target ? document.path! : "", view, undefined, `#${headingTarget(raw)}`));
    } });
  }
  // A note with no headings still offers the muted placeholder Obsidian shows.
  if (!blocks && !options.length) options.push({ label: "Heading", type: "heading is-empty", apply() {} });
  options.forEach((option, i) => option.sortText = String(i).padStart(8, "0"));
  return { from: queryFrom, options, validFor: document.current ? undefined : queryValid };
}
/** True in a table cell's editor, which has no Markdown tree of its own. */
export const inCell = Facet.define<boolean, boolean>({ combine: (values) => values.some(Boolean) });

const CELL_ROW = "| a |\n| - |\n| ";
const cellTrees = new WeakMap<Text, Tree | null>();
/** A cell's text parsed as a table cell of the notes' own grammar (wikilinks, inline HTML and all), as it is now: the
 *  note's tree only has the cell's edits later. Null while the text holds no backtick, which is all a span needs. */
export function cellTree(doc: Text): Tree | null {
  let tree = cellTrees.get(doc);
  if (tree === undefined) {
    tree = doc.toString().includes("`") ? markdownSyntax.language.parser.parse(`${CELL_ROW}${doc.toString().replaceAll("\n", " ")} |`) : null;
    cellTrees.set(doc, tree);
  }
  return tree;
}

/** Whether the `[[` starting at `from` lies in code: a code block, an inline code span, HTML. In a cell only a span can
 *  hold it: a code span cannot leave its cell. */
export function inCode(state: EditorState, from: number): boolean {
  const cell = state.facet(inCell);
  const tree = cell ? cellTree(state.doc) : syntaxTree(state);
  if (!tree) return false;
  for (let node: SyntaxNode | null = tree.resolveInner(cell ? CELL_ROW.length + from : from, 1); node; node = node.parent)
    if (cell ? node.name === "InlineCode" : ["FencedCode", "CodeBlock", "InlineCode", "HTMLBlock"].includes(node.name)) return true;
  return false;
}
/** A result stays valid while the query is plain text and its `[[` is not in code: typing the closing backtick of a
 *  span that began before the `[[` puts it in code, and the list must go (CodeMirror would reuse it otherwise). */
function queryValid(text: string, from: number, _to: number, state: EditorState): boolean {
  if (!/^[^[\]|#^\n]*$/.test(text)) return false;
  const line = state.doc.lineAt(from);
  return !inCode(state, line.from + Math.max(0, line.text.lastIndexOf("[[", from - line.from)));
}

function wikilinkSource(ctx: CompletionContext): CompletionResult | Promise<CompletionResult | null> | null {
  const before = ctx.matchBefore(/\[\[[^[\]|\n]*$/);
  if (!before || ctx.state.readOnly) return null;
  const host = ctx.state.facet(editorHost);
  if (!host) return null;
  if (inCode(ctx.state, before.from)) return null;
  const subpath = /^(.*?)(#\^?|\^)([^#^]*)$/.exec(before.text.slice(2));
  if (subpath) return subpathSource(ctx, before.from, subpath[1], subpath[2].includes("^"), before.from + 2 + subpath[1].length + subpath[2].length);
  if (/[#^]/.test(before.text)) return null;
  const options: Completion[] = host.linkCandidates().map((note, index) => ({
    label: note.name, detail: !note.name.includes("/") && parentDir(note.path) ? `${parentDir(note.path)}/` : undefined,
    sortText: String(index).padStart(8, "0"), apply: applyLink, type: "note", path: note.path,
  }));
  return { from: before.from + 2, options, validFor: queryValid };
}
/** Frontmatter aliases. A separate source so note names stay synchronous. */
function aliasSource(ctx: CompletionContext): Promise<CompletionResult | null> | null {
  const before = ctx.matchBefore(/\[\[[^[\]|\n]*$/);
  if (!before || ctx.state.readOnly || /[#^]/.test(before.text) || inCode(ctx.state, before.from)) return null;
  const host = ctx.state.facet(editorHost);
  if (!host?.linkAliases) return null;
  return host.linkAliases().then((aliases) => {
    if (ctx.aborted || !aliases.length) return null;
    const options: Completion[] = aliases.map((item, index) => ({
      label: item.alias,
      detail: item.name,
      type: "alias",
      sortText: `1${String(index).padStart(8, "0")}`,
      apply(view, _option, from, to) {
        insertLink(view, from - 2, to, host.formatLink(item.path, view, item.alias));
      },
    }));
    return { from: before.from + 2, options, validFor: queryValid };
  }).catch(() => null);
}
const SVG_NS = "http://www.w3.org/2000/svg";

/** Corner arrow at the right of an alias row. */
function aliasArrow(): SVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("class", "svg-icon alias-arrow");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M2.5 10V4.2H8M6.2 2.4 8.4 4.2 6.2 6");
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.2");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

function linkFooter(): HTMLElement {
  const footer = document.createElement("div");
  footer.className = "cm-link-suggest-footer";
  const parts: [string, string][] = [["#", "to link heading"], ["^", "to link blocks"], ["|", "to change display text"]];
  parts.forEach(([key, rest], i) => {
    if (i) footer.append(document.createTextNode(" "));
    const hint = document.createElement("span");
    const mark = document.createElement("b");
    mark.textContent = `Type ${key}`;
    hint.append(mark, document.createTextNode(` ${rest}`));
    footer.append(hint);
  });
  return footer;
}

/** The open `[[` query, or null when the caret is not inside one. */
function bracketQuery(state: EditorState): string | null {
  const head = state.selection.main.head;
  const before = state.sliceDoc(Math.max(0, head - 500), head);
  const at = before.lastIndexOf("[[");
  if (at < 0) return null;
  const query = before.slice(at + 2);
  return /[\]|\n]/.test(query) ? null : query;
}

/** `[[#` headings of this note. `[[#^` is a block list and keeps the first row picked. */
function currentNoteHeadings(state: EditorState): boolean {
  const query = bracketQuery(state);
  return !!query && query.startsWith("#") && !query.startsWith("#^");
}

/**
 * The shift, in the menu's own CSS pixels, that puts its left edge at `anchor` (a window coordinate), or ends it at
 * the window's right edge when it would not fit. `rectLeft` and `rectWidth` are the menu as measured now (window
 * pixels) with `applied` of shift already on it; `scale` is window pixels per CSS pixel (a zoomed Canvas), so the
 * base position under the shift comes out in the same unit it is measured in.
 */
export function menuShift(rectLeft: number, rectWidth: number, applied: number, scale: number, anchor: number, windowWidth: number, minLeft = 0): number {
  const base = rectLeft - applied * scale;
  const left = Math.max(minLeft, Math.min(anchor, windowWidth - rectWidth - 2));
  return (left - base) / scale;
}

/** The menu's room in CSS pixels: the pane's width, drawn `scale` times larger in a zoomed Canvas card, less a margin. */
export function menuRoom(paneWidth: number, scale: number): number {
  return Math.max(1, Math.floor(paneWidth / scale) - 8);
}

/** The width caps of the menus open on a pane (a table cell's editor and the note's share it), in the order they opened: the
 *  pane carries the latest one's (it sizes a new menu's first frame), and when one menu ends the cap of another still open is
 *  handed back. A measure of an older menu updates its own entry and tooltip, not the pane. */
const roomOwners = new WeakMap<HTMLElement, Map<object, string>>();

/** The pane the editor sits in (it clips what overflows): the menu is kept inside it, and as narrow as it needs. */
function paneOf(view: EditorView): HTMLElement | null {
  const pane = view.dom.closest<HTMLElement>(".workspace-leaf");
  return pane && pane.getBoundingClientRect().width ? pane : null;
}

/**
 * Anchor the popup at the character after `[[`, keep the footer last, and leave `[[#` with nothing picked.
 * CodeMirror places its tooltip again on its own (a scroll anywhere, a resize, the tooltip's own size changing),
 * with no update of this view, so the anchor is also applied from a watch on the tooltip's style: it runs in the
 * same task as CodeMirror's write, before the next paint, against the base position CodeMirror just chose. A scroll
 * or resize that leaves CodeMirror's own position as it was (so no style write) is covered by a measure of ours,
 * asked for only while a menu is open.
 */
const linkSuggestLayout = ViewPlugin.fromClass(class {
  private primed = "";
  private listening = false;
  private current: HTMLElement | null = null;
  private roomPane: HTMLElement | null = null;
  private readonly applied = new WeakMap<HTMLElement, number>();
  private readonly hooked = new WeakSet<object>();
  private readonly watch = new MutationObserver(() => { const tip = this.tip(); if (tip) this.fit(tip.dom); });
  private readonly moved = () => { if (this.tip()) this.request(); };
  // A pan or zoom of a Canvas moves the world with a `transform` on an ancestor: no scroll, no resize, and the tooltip's
  // own style is untouched. While a menu is open the anchor is recomputed when an ancestor's style changes.
  // A write of a menu's width cap on the pane is not a move: with two menus on one pane each would remeasure for the other's
  // write and the shared cap could alternate for ever. The style without the cap is compared, per element.
  private readonly styles = new WeakMap<HTMLElement, string>();
  private readonly ancestry = new MutationObserver((records) => {
    const stripped = (el: HTMLElement) => el.style.cssText.replace(/--link-menu-room:[^;]*;?\s*/g, "");
    let moved = false;
    for (const record of records) {
      const el = record.target as HTMLElement, now = stripped(el);
      if (this.styles.get(el) !== now) { this.styles.set(el, now); moved = true; }
    }
    if (moved) this.moved();
  });
  constructor(readonly view: EditorView) {}
  destroy() { this.release(); }
  /** The menu's tooltip, by the same lookup the cell's key gate uses: this editor's own, not a class match in the DOM. */
  private tip(): { dom: HTMLElement; view: { dom: HTMLElement; positioned?(space: unknown): void } } | null {
    for (const t of this.view.state.facet(showTooltip)) {
      const tv = t && getTooltip(this.view, t);
      if (tv && tv.dom.classList.contains("cm-link-suggest")) return { dom: tv.dom, view: tv };
    }
    return null;
  }
  private listen(on: boolean) {
    if (on === this.listening) return;
    this.listening = on;
    const act = on ? "addEventListener" : "removeEventListener";
    window[act]("scroll", this.moved, true);
    window[act]("resize", this.moved);
    this.ancestry.disconnect();
    if (on) for (let el = this.view.dom.parentElement; el && el !== document.documentElement; el = el.parentElement) { this.styles.set(el, el.style.cssText.replace(/--link-menu-room:[^;]*;?\s*/g, "")); this.ancestry.observe(el, { attributes: true, attributeFilter: ["style"] }); }
  }
  /** The menu closed (or was replaced): its listeners and its watch go with it. */
  private release() {
    // The pane's width cap belongs to the link menu: with the menu gone, other completion lists are not held to it.
    if (this.roomPane) {
      const caps = roomOwners.get(this.roomPane);
      caps?.delete(this);
      const rest = caps && [...caps.values()].pop();
      if (rest) this.roomPane.style.setProperty("--link-menu-room", rest);
      else this.roomPane.style.removeProperty("--link-menu-room");
    }
    this.roomPane = null;
    this.listen(false);
    this.watch.disconnect();
    this.current = null;
  }
  /** Where the menu's left edge goes, as a shift from CodeMirror's own base position; null while that is unknown. */
  private shift(tip: HTMLElement): number | null {
    const view = this.view, open = bracketQuery(view.state);
    // CodeMirror parks a new tooltip at top -10000 until its own measure sets `left`.
    if (open == null || tip.style.top === "-10000px") return null;
    const pos = view.state.selection.main.head - open.length - 2;
    let coords: { left: number } | null;
    try { coords = view.coordsAtPos(Math.min(view.state.doc.length, pos + 2)) ?? view.coordsAtPos(pos); } catch { return null; }
    if (!coords) return null;
    const rect = tip.getBoundingClientRect();
    const scale = tip.offsetWidth ? rect.width / tip.offsetWidth : 1;
    const pane = paneOf(view)?.getBoundingClientRect();
    return menuShift(rect.left, rect.width, this.applied.get(tip) ?? 0, scale || 1, coords.left, Math.min(document.documentElement.clientWidth, pane?.right ?? Infinity), pane?.left ?? 0);
  }
  /** The pane's width, for the menu's `max-width` (editor.css): in a narrow split the menu fits, and its hint wraps. */
  private measureRoom(): { pane: HTMLElement; value: string } | null {
    const pane = paneOf(this.view), dom = this.view.dom;
    if (!pane) return null;
    const scale = dom.offsetWidth ? dom.getBoundingClientRect().width / dom.offsetWidth : 1;
    return { pane, value: `${menuRoom(pane.getBoundingClientRect().width, scale || 1)}px` };
  }
  /** `opening`: this menu is (re)appearing, so it becomes the pane's latest. A menu with no entry yet is opening too. */
  private writeRoom(room: { pane: HTMLElement; value: string } | null, opening = false) {
    if (!room) return;
    this.roomPane = room.pane;
    const caps = roomOwners.get(room.pane) ?? new Map<object, string>();
    if (opening || !caps.has(this)) caps.delete(this);
    caps.set(this, room.value);
    roomOwners.set(room.pane, caps);
    if ([...caps.keys()].pop() === this && room.pane.style.getPropertyValue("--link-menu-room") !== room.value) room.pane.style.setProperty("--link-menu-room", room.value);
  }
  private apply(tip: HTMLElement, shift: number) {
    // Rounded, so that measuring the box it just moved gives the same number back (the watch would not settle).
    const dx = Math.round(shift * 4) / 4;
    if (this.applied.get(tip) === dx) return;
    this.applied.set(tip, dx);
    tip.style.transform = `translateX(${dx}px)`;
  }
  /** Applied straight away, from CodeMirror's own placement; the watch's record of that very write is dropped. */
  private fit(tip: HTMLElement) {
    const dx = this.shift(tip);
    if (dx == null) return;
    this.apply(tip, dx);
    this.watch.takeRecords();
  }
  private request() {
    const view = this.view;
    const read = (retried: boolean) => {
      const tip = this.tip();
      const open = bracketQuery(view.state);
      if (!tip || open == null) return null;
      return { tip, subpath: /[#^]/.test(open), dx: this.shift(tip.dom), room: this.measureRoom(), retried };
    };
    const write = (data: ReturnType<typeof read>) => {
      if (!data) { this.release(); return; }
      const { dom, view: tv } = data.tip;
      this.writeRoom(data.room);
      // The pane's cap sized the menu's first frame; from here the menu carries its own, so two menus on one pane (at different
      // scales) each keep the size they measured and not the last writer's.
      if (data.room && dom.style.getPropertyValue("--link-menu-room") !== data.room.value) dom.style.setProperty("--link-menu-room", data.room.value);
      if (this.current !== dom) {
        // A new tooltip: watched and hooked, the old one forgotten.
        this.watch.disconnect();
        this.watch.observe(dom, { attributes: true, attributeFilter: ["style"] });
        this.current = dom;
      }
      // CodeMirror calls this after every placement, also when it left the tooltip's style as it was. It runs in
      // CodeMirror's write phase, where the layout cannot be read, so the anchor is asked for as a measure of ours
      // (CodeMirror runs it in the same frame, before paint).
      if (!this.hooked.has(tv)) {
        this.hooked.add(tv);
        const placed = tv.positioned?.bind(tv);
        tv.positioned = (space) => { placed?.(space); if (this.current === dom) this.request(); };
      }
      this.listen(true);
      dom.classList.toggle("cm-link-subpath", data.subpath);
      const footer = dom.querySelector(".cm-link-suggest-footer");
      if (data.subpath) footer?.remove();
      // The list is rebuilt after the footer on the next key, so the footer goes back to the end.
      else if (!footer || footer !== dom.lastElementChild) dom.append(footer ?? linkFooter());
      if (data.dx == null) {
        if (!data.retried) view.requestMeasure({ read: () => read(true), write });
        return;
      }
      this.apply(dom, data.dx);
    };
    view.requestMeasure({ key: this, read: () => read(false), write });
  }
  update(update: ViewUpdate) {
    const view = update.view;
    const query = bracketQuery(update.state);
    const options = query ? currentCompletions(update.state) : [];
    const signature = options.map((option) => `${option.type ?? ""}:${option.label}`).join("\n");
    if (!query || !options.length) this.primed = "";
    else if (!currentNoteHeadings(update.state) && selectedCompletionIndex(update.state) == null && this.primed !== signature) {
      this.primed = signature;
      queueMicrotask(() => {
        const same = bracketQuery(view.state) === query && currentCompletions(view.state).map((option) => `${option.type ?? ""}:${option.label}`).join("\n") === signature;
        if (same && selectedCompletionIndex(view.state) == null) view.dispatch({ effects: setSelectedCompletion(0) });
      });
    }
    if (query == null) { this.release(); return; }
    // Measured when a menu appears: a bracket query begins (no query before this update: `== null`, an empty query is a
    // query), or its list comes back after Escape or an empty list released the cap (no pane held, options again; a bare `[[`
    // has options too, which `options` above leaves out for the first-row selection), so the new tooltip's first frame has
    // this editor's cap and not another menu's. While it stays open, request() re-measures in the measure phase.
    if (bracketQuery(update.startState) == null || (!this.roomPane && currentCompletions(update.state).length)) this.writeRoom(this.measureRoom(), true);
    this.request();
  }
});

/** Typing in a drawn table's cell is an edit of the note too, but the cell has a menu of its own: the note opens none
 *  (S1208 TJ: a canvas card showed both). */
const besideCells = (source: CompletionSource): CompletionSource => (ctx) => {
  const { view } = ctx, typing = view?.root.activeElement;
  return typing?.closest(".cm-table-cell") && view!.dom.contains(typing) ? null : source(ctx);
};
/** Where the `[[` menus of a note's editor and of its table cells are drawn, when not in the editor (a canvas card clips it). */
export const menuParent = Facet.define<HTMLElement, HTMLElement | null>({ combine: (values) => values[0] ?? null });

/** The `[[` menu; `cell` is the one of a table cell's nested editor, which has its own tooltip class. */
const linkCompletion = (cell: boolean) => [
  autocompletion({
    override: cell ? [wikilinkSource, aliasSource, latexSource] : [wikilinkSource, aliasSource, latexSource].map(besideCells), icons: false, activateOnTypingDelay: 0, selectOnOpen: false, maxRenderedOptions: 50,
    // A cell takes the menu's keys itself (tables.ts), so a quick Enter, Tab or arrow must act, not wait out the default
    // 75 ms, and the menu's own keymap is off: for a menu the cell does not own, a key must keep its meaning in the cell.
    ...(cell ? { interactionDelay: 0, defaultKeymap: false } : {}),
    // A note in a folder takes two lines, the folder under the name, as Obsidian draws it.
    optionClass: completion => `mod-link-${completion.type}${completion.type === "note" && completion.detail ? " mod-in-folder" : ""}`,
    tooltipClass: (state) => `${mathSuggestAt(state) ? "cm-link-suggest cm-math-suggest" : "cm-link-suggest"}${cell ? " cm-cell-suggest" : ""}`,
    addToOptions: [{ render: (completion) => completion.type === "alias" ? aliasArrow() : null, position: 90 }],
  }),
  linkSuggestLayout,
];
export const wikilinkCompletion = linkCompletion(false);

/** Whether `cs` makes its element the containing block of a `position` (and so what clips it). */
function holdsPositioned(cs: CSSStyleDeclaration, position: string): boolean {
  const own = (name: string) => { const v = cs.getPropertyValue(name); return v !== "" && v !== "none"; };
  const moved = cs.transform !== "none" || own("translate") || own("rotate") || own("scale") || cs.perspective !== "none" || cs.filter !== "none"
    || /paint|layout|strict|content/.test(cs.contain) || /transform|perspective/.test(cs.willChange);
  return position === "fixed" ? moved : moved || cs.position !== "static";
}

/**
 * The part of `node` that shows: inside the window and inside every ancestor that clips it (each axis on its own),
 * with an ancestor's own scrollport as its clip box. A fixed or absolute box is clipped only from its containing
 * block outwards. Null when none of it shows. Boxes are measured as bounding rectangles scaled by the ancestor's
 * width and height ratio, so a zoom is right; a rotated, skewed or mirrored clipping ancestor is approximated.
 */
export function shownPart(node: HTMLElement): { left: number; top: number; right: number; bottom: number } | null {
  const r = node.getBoundingClientRect();
  const box = { left: Math.max(0, r.left), top: Math.max(0, r.top), right: Math.min(innerWidth, r.right), bottom: Math.min(innerHeight, r.bottom) };
  let position = "static", held = true;
  const enter = (cs: CSSStyleDeclaration) => { if (cs.position === "fixed" || cs.position === "absolute") { position = cs.position; held = false; } };
  enter(getComputedStyle(node));
  for (let el = node.parentElement; el && box.right - box.left > 1 && box.bottom - box.top > 1; el = el.parentElement) {
    const cs = getComputedStyle(el);
    if (!held) { if (!holdsPositioned(cs, position)) continue; held = true; }
    const paint = /paint|strict|content/.test(cs.contain);
    const clipX = paint || cs.overflowX !== "visible", clipY = paint || cs.overflowY !== "visible";
    if (clipX || clipY) {
      const e = el.getBoundingClientRect(), sx = el.offsetWidth ? e.width / el.offsetWidth : 1, sy = el.offsetHeight ? e.height / el.offsetHeight : 1;
      if (clipX) { box.left = Math.max(box.left, e.left + el.clientLeft * sx); box.right = Math.min(box.right, e.left + (el.clientLeft + el.clientWidth) * sx); }
      if (clipY) { box.top = Math.max(box.top, e.top + el.clientTop * sy); box.bottom = Math.min(box.bottom, e.top + (el.clientTop + el.clientHeight) * sy); }
    }
    enter(cs);
  }
  return box.right - box.left > 1 && box.bottom - box.top > 1 ? box : null;
}

/** Whether any option of a menu shows (not only its footer, not clipped away by the menu's own list or an ancestor). */
export function menuOptionShown(tip: HTMLElement): boolean {
  for (const option of tip.querySelectorAll<HTMLElement>("li")) if (shownPart(option)) return true;
  return false;
}

/**
 * Whether the `[[` menu of this table cell's editor is on screen: its own tooltip (not another cell's, not the
 * note's), including one CodeMirror keeps dimmed while a source is still working, with an option that shows. Not
 * one parked at `top: -10000px` (before its first placement, or with its anchor scrolled out of sight), hidden,
 * outside the window, or with every option outside a box that clips it (a Canvas card's body); an option that
 * shows in part counts.
 */
export function cellMenuShown(cell: EditorView): boolean {
  return menuShown(cell, "cm-cell-suggest");
}

/** The same for the note editor's own `[[` menu (not a table cell's): a list on screen, not a query still pending. */
export function noteMenuShown(note: EditorView): boolean {
  return menuShown(note, "cm-link-suggest");
}

function menuShown(view: EditorView, kind: string): boolean {
  for (const tip of view.state.facet(showTooltip)) {
    const dom = tip && getTooltip(view, tip)?.dom;
    if (!dom || !dom.classList.contains(kind) || dom.style.top === "-10000px") continue;
    if (getComputedStyle(dom).visibility !== "hidden" && menuOptionShown(dom)) return true;
  }
  return false;
}

/** Whether `target` is inside this cell's own menu (the list, its scrollbar, its footer). */
export function inCellMenu(cell: EditorView, target: Node): boolean {
  for (const tip of cell.state.facet(showTooltip)) {
    const dom = tip && getTooltip(cell, tip)?.dom;
    if (dom?.classList.contains("cm-cell-suggest") && dom.contains(target)) return true;
  }
  return false;
}

/** Whether the highlighted choice of this cell's menu shows, which is what Enter or Tab would insert. */
export function selectedOptionShown(cell: EditorView): boolean {
  for (const tip of cell.state.facet(showTooltip)) {
    const dom = tip && getTooltip(cell, tip)?.dom;
    if (!dom || !dom.classList.contains("cm-cell-suggest")) continue;
    const option = dom.querySelector<HTMLElement>('li[aria-selected="true"]');
    if (option && shownPart(option)) return true;
  }
  return false;
}

/**
 * The `[[` menu inside a nested editor (a table cell) whose text is part of `note`'s document: links are
 * made from the note, not from the cell, and nothing else of the note's host is lent to the cell. A `|` in
 * a chosen link is escaped by the cell itself (tables.ts `cellTransaction`).
 */
export function cellLinkSuggest(note: EditorView): Extension {
  const host = note.state.facet(editorHost);
  if (!host) return [];
  const linkHost: EditorHost = {
    openLink: (...args) => host.openLink(...args),
    openUrl: (url) => host.openUrl(url),
    linkCandidates: () => host.linkCandidates(),
    linkAliases: host.linkAliases && (() => host.linkAliases!()),
    formatLink: (target, _cell, display, subpath) => host.formatLink(target, note, display, subpath),
    linkDocument: host.linkDocument && ((target) => host.linkDocument!(target, note)),
    insertBlockId: host.insertBlockId && ((target, change) => host.insertBlockId!(target, change, note)),
  };
  return [editorHost.of(linkHost), inCell.of(true), linkCompletion(true), tooltips({ parent: note.state.facet(menuParent) ?? note.dom })];
}
