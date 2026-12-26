// A base's view: its toolbar and its table (or, through groups.ts, its cards and groups), drawn in a
// tab (createBaseView) or in a note (embed.ts). Only the visible rows have DOM;
// source YAML is read once, and the existing property index supplies changed note metadata.
import { api, type FileEntry } from "../api";
import { writeVaultNote } from "../vaultWrite";
import { fits, asType, type Property, type PropertyType } from "../editor/frontmatter";
import { h } from "../shell/dom";
import { icon } from "../shell/icons";
import { formatDate } from "../settings/dateFormat";
import { isNoteFile, isUnder, noteName, parentDir, trimSlashes } from "../paths";
import { propertyValue } from "../editor/properties";
import { TYPE_ICONS } from "../editor/propertyFields";
import { landingCount, propertyIndex } from "../shell/propertyIndex";
import { vaultTags } from "../shell/vaultTags";
import { tagsInText } from "../shell/linksTags";
import { whereFromEvent, type Group, type Tab } from "../tabs";
import type { Workspace } from "../workspace";
import { baseMenus, type BaseFile } from "./menus";
import { createCardGrid } from "./cards";
import { createKanban } from "./kanban";
import { createList } from "./list";
import { columnControls, columnWidth, type ColumnSample, type ColumnWidthInput } from "./columns";
import { cellEditor } from "./cells";
import { baseModel, baseNoteFiles, noteKey, propertyId, propOf, viewGlyph, type Row } from "./model";
import { shownItems, shownValue, type Reads, type Value } from "./expression";
import { linkEntryOf } from "../links/linkDelta";
import { mapping, readYaml, type Yaml } from "./yaml";
import { createGroupedView, runSliced, type Entry } from "./groups";
import { searchWork, rowText } from "./search";
import { entryText, exportCsv, tableOf, type ShownTable } from "./results";
import { settings } from "../settings/store";

/** How long a burst of typing waits before the open base rebuilds. Matches the note save delay. */
const DOC_QUIET_MS = 300;
const SOON_MS = 20;
/** A base's automatic column widths read the cell text of this many rows (a screenful) when it opens... */
const OPEN_TEXT_ROWS = 40;
/** ...and widen for it up to this many px. A fit (double-click on the column edge) takes every row, unbounded. */
const OPEN_TEXT_MAX = 320;

export interface BaseNeeds { folders: string[]; tags: string[] }

/** Folder and tag facts an AND filter requires. An OR or NOT adds none: those are not safe to skip. */
export function baseNeeds(source: string, viewIndex: number): BaseNeeds {
  const root = readYaml(source);
  const views = Array.isArray(root.views) && root.views.length ? root.views : [{}];
  const view = mapping(views[Math.max(0, Math.min(viewIndex, views.length - 1))]);
  const global = gatherNeeds(root.filters);
  const local = gatherNeeds(view.filters);
  return { folders: [...global.folders, ...local.folders], tags: [...global.tags, ...local.tags] };
}

function gatherNeeds(filter: Yaml | undefined): BaseNeeds {
  if (typeof filter === "string") return needsFromExpr(filter);
  if (filter == null || typeof filter !== "object" || Array.isArray(filter)) return { folders: [], tags: [] };
  const entries = Object.entries(filter);
  if (entries.length !== 1 || !Array.isArray(entries[0][1]) || entries[0][0] !== "and") return { folders: [], tags: [] };
  const need: BaseNeeds = { folders: [], tags: [] };
  for (const child of entries[0][1] as Yaml[]) {
    const part = gatherNeeds(child);
    need.folders.push(...part.folders);
    need.tags.push(...part.tags);
  }
  return need;
}

/** Top-level `&&` parts, ignoring `&&` inside quotes or parentheses. */
function andParts(expr: string): string[] {
  const parts: string[] = [];
  let start = 0, depth = 0, quote = "";
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (quote) {
      if (ch === "\\") i++;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth++;
    else if (ch === ")") { if (--depth < 0) return []; }
    else if (depth === 0 && expr.startsWith("||", i)) return [];
    else if (depth === 0 && expr.startsWith("&&", i)) {
      parts.push(expr.slice(start, i).trim());
      i += 1;
      start = i + 1;
    }
  }
  if (quote || depth) return [];
  parts.push(expr.slice(start).trim());
  return parts.filter(Boolean);
}

function callArg(expr: string, name: string): string | null {
  const match = new RegExp(`^${name.replaceAll(".", "\\.")}\\(\\s*("(?:[^"\\\\]|\\\\.)*"|'(?:[^'\\\\]|\\\\.)*')\\s*\\)$`).exec(expr);
  if (!match) return null;
  const token = match[1];
  if (token[0] === '"') {
    try {
      const value = JSON.parse(token);
      return typeof value === "string" ? value : null;
    } catch { return null; }
  }
  return token.slice(1, -1).replace(/\\(['\\])/g, "$1");
}

function needsFromExpr(expr: string): BaseNeeds {
  const need: BaseNeeds = { folders: [], tags: [] };
  for (const part of andParts(expr)) {
    const folder = callArg(part, "file.inFolder");
    if (folder !== null) {
      const trimmed = trimSlashes(folder);
      if (trimmed) need.folders.push(trimmed);
      continue;
    }
    const tag = callArg(part, "file.hasTag");
    if (tag !== null) {
      const trimmed = tag.replace(/^#/, "");
      if (trimmed) need.tags.push(trimmed);
    }
  }
  return need;
}

/**
 * True when `path` cannot be a row of this base, or already isn't and still
 * fails a required tag. Typing cannot move a file into a folder. A missing
 * tag is only decisive when the row is not already on screen (adding the tag,
 * or removing it from a visible row, still rebuilds).
 */
export function missesPrefilter(path: string, need: BaseNeeds, text: string | null, visible: boolean): boolean {
  if (!need.folders.length && !need.tags.length) return false;
  if (need.folders.some(folder => !isUnder(parentDir(path), folder))) return true;
  if (!need.tags.length) return false;
  if (text === null) return false;
  const tags = tagsInText(text);
  const has = (want: string) => tags.some(tag => {
    const name = tag.replace(/^#/, "");
    return name === want || name.startsWith(`${want}/`);
  });
  if (need.tags.every(has)) return false;
  return !visible;
}

/** Every changed note is outside the base's folder/tag pre-filter, when that filter is readable. */
export function docsOutsideFilter(paths: readonly string[], source: string, viewIndex: number, textOf: (path: string) => string | null, visible: (path: string) => boolean, previousTextOf: (path: string) => string | null = () => null): boolean {
  if (!paths.length || !source) return false;
  let need: BaseNeeds;
  try { need = baseNeeds(source, viewIndex); } catch { return false; }
  // A tag removal can change the total even when the row was beyond the view limit.
  return paths.every(path => missesPrefilter(path, need, textOf(path), visible(path)) && missesPrefilter(path, need, previousTextOf(path), visible(path)));
}

/** The base reads `this` and the note it is changed: that rebuilds even when the note is outside the base's folder or tag. */
export const readsChanged = (source: string, host: string | null, changed: readonly string[]) => host !== null && changed.includes(host) && /\bthis\b/.test(source);

/**
 * True when a formula, filter, sort or column reads another file's links.
 * An own-note property write does not refresh those, so the board rebuilds
 * (KANBAN_PLAN §4.5 step 5). `file.backlinks` is the case the plan names.
 */
export const readsOtherFiles = (source: string) => /\bfile\.(?:backlinks|links|embeds)\b|\.hasLink\s*\(/.test(source);

/** True when a formula, filter, sort or column reads tags (`vaultTags`, re-read on each link refresh). */
export const readsTags = (source: string) => /file\.(?:tags|hasTag)/.test(source);

/**
 * Whether a link refresh that changed `touched` notes' entries (null: unknown)
 * can change a base that reads `reads` (null: unknown). Rows read the link index
 * only through `hasLink` (and `file.links` and kin), so a refresh that changed no
 * entry, or a base that reads no links, has nothing to redo. Tags are re-read on
 * a link refresh (`vaultTags`), so a base that reads them rebuilds, as before.
 * `reads` comes from the compiled filters, formulas and keys (`baseReads`), not
 * from the YAML's spelling (review 2: `file. hasLink("Hub")` is a valid filter).
 */
export const linkRefreshMatters = (touched: ReadonlySet<string> | null, reads: Readonly<Reads> | null) =>
  !touched || !reads || reads.tags || (touched.size > 0 && reads.links);

/** A base's reads: its compiled model's, widened by the YAML text checks used before (either is enough). */
export const baseReads = (model: { reads: Readonly<Reads> }, source: string): Reads =>
  ({ links: model.reads.links || readsOtherFiles(source), tags: model.reads.tags || readsTags(source) });

/** Frontmatter the board painted versus the property index's re-read of that note. */
export function sameProperties(a: readonly Property[] | undefined, b: readonly Property[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i], y = b[i];
    if (x.key !== y.key || x.type !== y.type || x.line !== y.line || x.count !== y.count) return false;
    const xv = x.value, yv = y.value;
    if (Array.isArray(xv) || Array.isArray(yv)) {
      if (!Array.isArray(xv) || !Array.isArray(yv) || xv.length !== yv.length || xv.some((item, n) => item !== yv[n])) return false;
    } else if (xv !== yv) return false;
  }
  return true;
}

export interface OwnWriteQuery {
  kanban: boolean;
  reload: boolean;
  paths: readonly string[] | null;
  /** A file-list change, a reveal, or anything else that is not one note's text. */
  other: boolean;
  links: boolean;
  /** This board recorded the path and has not reconciled it yet. */
  own: boolean;
  /** The editor save that follows an own write we already skipped, and only when that note's text is unchanged. */
  echo: boolean;
  readsThis: boolean;
  readsOther: boolean;
}

/**
 * Whether `update` can skip select and regroup. "own" still has to check that
 * the re-read props equal the painted ones. "links" is the delayed link-index
 * refresh after a write, which changes no row unless the view reads one.
 */
export function skipsFullRebuild(q: OwnWriteQuery): "own" | "links" | false {
  if (!q.kanban || q.reload || q.other || q.readsOther) return false;
  const count = q.paths?.length ?? 0;
  if (count === 0 && q.links) return "links";
  if (count !== 1 || q.readsThis || !q.paths) return false;
  if (q.own || q.echo) return "own";
  return false;
}

export interface BaseChange {
  change: string;
  shown: boolean;
  deferred: boolean;
  /** Notes whose text just changed, or null when this event isn't a known edit. */
  changed: string[] | null;
  /** Every path in `changed` is outside the pre-filter. */
  outside: boolean;
  pending?: boolean;
}

export interface BaseRefresh {
  deferred: boolean;
  /** Wait this long, then rebuild. Null leaves any pending rebuild as it is. */
  delay: number | null;
  /** Cancel a rebuild that was waiting because the base is hidden. */
  clear: boolean;
}

/** Doc edits wait out a quiet period. A hidden base waits until it is shown. An outside edit is skipped. */
export function baseChange(input: BaseChange): BaseRefresh {
  const watch = input.change === "files" || input.change === "doc" || input.change === "links";
  const reveal = input.change === "show" || input.change === "pane" || input.change === "tabs";
  if (reveal) {
    if (!input.shown) return { deferred: input.deferred || !!input.pending, delay: null, clear: true };
    if (input.deferred && input.shown) return { deferred: false, delay: SOON_MS, clear: false };
    return { deferred: input.deferred, delay: null, clear: false };
  }
  if (!watch) return { deferred: input.deferred, delay: null, clear: false };
  if (!input.shown) return { deferred: true, delay: null, clear: true };
  if (input.change === "doc") {
    if (input.changed && input.changed.length > 0 && input.outside) return { deferred: false, delay: input.deferred ? SOON_MS : null, clear: false };
    return { deferred: false, delay: DOC_QUIET_MS, clear: false };
  }
  return { deferred: false, delay: SOON_MS, clear: false };
}

/** A .base file as the place a base's YAML is read from and written to. */
export const baseFile = (ws: Workspace, path: string): BaseFile => ({
  read: () => api.readNote(path),
  async write(text) { await writeVaultNote(path, text, () => ws.vault.written(path)); },
});

export interface BaseOptions {
  group: Group;
  file: BaseFile;
  /** The file whose change on disk reloads the YAML (the .base file); none for a ```base block. */
  watch?: string;
  /** The note `this` reads. A function is resolved on each evaluation (B4-FIX: the embed host can be renamed). */
  host: string | null | (() => string | null);
  viewIndex: number;
  /** The view shown first, by name (![[X.base#View]]), when there is one. */
  viewName?: string;
  /** Whether it is showing, besides being in the document: a hidden base waits until it is shown (B0). */
  shown?(): boolean;
  /** The view shown changed. */
  remember?(index: number): void;
}

/** One ```base block. The text is the identity, so a remount of the same block keeps its undo stack and a different block in the note does not take it. */
function blockScope(host: string, source: string) {
  let hash = 5381;
  for (let i = 0; i < source.length; i++) hash = Math.imul(33, hash) ^ source.charCodeAt(i);
  return `block:${host}:${(hash >>> 0).toString(36)}`;
}
/**
 * A base's toolbar and its table or cards: the tab's content (createBaseView),
 * and what a note draws for a ```base block or ![[X.base]] (embed.ts).
 * Rows are built and filtered again only through `schedule` (B0's rules).
 */
export function createBase(ws: Workspace, o: BaseOptions) {
  const { group, file } = o;
  // K3: collapsed groups live on the tab the base is drawn in (its own, or the note's for an embed), never in the YAML.
  const tab = group.active, collapsedHere = collapsedByTab.get(tab) ?? new Map<string, Set<string>>();
  collapsedByTab.set(tab, collapsedHere);
  // B4-FIX: one path for this evaluation, read again next time. A string is the tab's own file.
  const hostPath = (): string | null => (typeof o.host === "function" ? o.host() : o.host) ?? null;
  let viewIndex = o.viewIndex, viewName = o.viewName;
  const el = h("div", { class: "bases-view", tabindex: "0", "aria-label": "Base table" });
  const toolbar = h("div", { class: "bases-toolbar" });
  const notice = h("div", { class: "bases-notice", role: "status" });
  const scroller = h("div", { class: "bases-scroll", tabindex: "0" });
  const columns = h("colgroup");
  const table = h("table", { class: "bases-table", "aria-label": "Results" });
  const head = h("thead"), body = h("tbody");
  table.append(columns, head, body); scroller.append(table); el.append(toolbar, notice, scroller);
  const index = propertyIndex(ws);
  let model: ReturnType<typeof baseModel> | null = null, host: Row | undefined;
  let selected: ReturnType<ReturnType<typeof baseModel>["select"]> = [];
  // B6: the toolbar Search box narrows the selected rows (after the limit) to `drawn`: the rows painted, counted, summarised and copied.
  let drawn: readonly Entry[] = [], query = "", searchRun = 0, requery = false;
  // What `drawn` was filtered from, and by which (lower-case) query: a longer query narrows `drawn` instead of every row.
  let drawnFrom: readonly Entry[] = [], drawnQuery = "";
  const searchText = new WeakMap<Entry, string>();
  const textOf = (entry: Entry) => {
    let text = searchText.get(entry);
    if (text === undefined) searchText.set(entry, text = rowText(entry.context, model!.columns, cards() || kanban() || isList() ? noteName(entry.row.file.path) : undefined));
    return text;
  };
  /** The drawn rows for the current query, or null when cancelled. */
  const searched = async (rows: readonly Entry[], cancelled: () => boolean) => {
    try { return await runSliced(searchWork(rows, query, textOf), { cancelled }); }
    catch (e) { if (e instanceof Error && e.name === "AbortError") return null; throw e; }
  };
  let types = new Map<string, PropertyType>(), inferred = new Map<string, PropertyType>();
  let source = "", reload = true, gone = false, running = false, dirty = false, timer = 0, frame = 0, start = -1;
  const cards = () => model?.type === "cards", kanban = () => model?.type === "kanban", isList = () => model?.type === "list";
  const error = (e: unknown) => { notice.hidden = false; notice.textContent = e instanceof Error ? e.message : String(e); };
  const menus = baseMenus(ws, file, () => model!, () => types, error, async (index?: number) => { if (index !== undefined) { viewIndex = index; o.remember?.(index); scroller.scrollTop = 0; } reload = true; await update(); }, shownTable, next => { query = next; void refilter(); }, key => inferred.get(noteKey(key)) ?? "text", { groups: () => layout().groups(), hiddenRows: () => layout().hiddenRows() }, () => void exportView());
  /** The rows shown (after the limit, the Search box and hidden groups), in their order, as their cells read, under the shown columns' display names. */
  function shownTable(): ShownTable {
    if (!model) return { headers: [], rows: [] };
    return tableOf(model.columns, model.label, layout().rows() ?? drawn, (key, entry) => entryText(key, entry, index.host.typeOf(noteKey(key)), type));
  }
  /** Export as CSV: the Results menu, the tab's More options and "Bases: Export as CSV" all come here. */
  const exportView = () => model ? exportCsv(ws, { source: o.watch ?? hostPath(), view: model.name, table: shownTable() }) : Promise.resolve(null);
  Object.assign(el, { exportCsv: exportView });
  /** Draw the toolbar's buttons, once: moving them would blur the Search box. */
  const drawToolbar = () => { const items = menus.toolbar(); if (items.some((item, i) => toolbar.children[i] !== item)) toolbar.replaceChildren(...items); };
  let automatic: number[] = [];
  function applySizes(key?: string, width?: number) {
    if (!model || !automatic.length) return;
    const widths=model.columns.map((column,i)=>{
      const id=propertyId(column), saved=column===key?width:Object.hasOwn(model!.sizes,id)?model!.sizes[id]:model!.sizes[column];
      return saved === undefined ? automatic[i] : Math.max(40,Number.isFinite(Number(saved))?Number(saved):40);
    });
    const last=model.columns.length-1, lastKey=model.columns[last];
    if(last>=0 && lastKey!==key && model.sizes[propertyId(lastKey)]===undefined && model.sizes[lastKey]===undefined) widths[last]=Math.max(widths[last],scroller.clientWidth-1-widths.slice(0,last).reduce((sum,n)=>sum+n,0));
    [...columns.children].forEach((col,i)=>(col as HTMLElement).style.width=`${widths[i]}px`);
    table.style.width=`${widths.reduce((sum,n)=>sum+n,0)}px`;
  }
  // A double-click passes no width. Fit the column to its rows and store that
  // width the way a drag stores one. A fit that matches the automatic width
  // still clears the saved size. A smaller fit is kept: opening a tag or list
  // column can count a pill from a hidden or search-filtered row.
  const controls=columnControls(head,applySizes,(key,width)=>{
    if(width===undefined){
      const fit=fitWidth(key);
      if(fit&&fit.fitted!==fit.header){applySizes(key,fit.fitted);return menus.size(key,fit.fitted);}
    }
    return menus.size(key,width);
  },change=>menus.order(change),schedule);
  const field = (node: EventTarget | null) => node instanceof Element && body.contains(node) && node.matches('input:not([type="checkbox"]),[contenteditable="plaintext-only"]');
  const editing = () => controls.active || field(document.activeElement);
  // Work out the rows' text while the Search box is focused, before the first key.
  toolbar.addEventListener("focusin", e => {
    if (!(e.target as Element).matches(".bases-search-input") || !model) return;
    const rows = selected;
    void runSliced((function* () { for (let i = 0; i < rows.length; i++) { textOf(rows[i]); if ((i & 255) === 255) yield; } })(), { cancelled: () => gone || running || rows !== selected }).catch(() => {});
  });
  // Leaving a cell's field catches up on rebuilds held back while it had focus; other focus moves (Search, toolbar buttons) change no rows.
  el.addEventListener("focusout", e => { if (field(e.target)) setTimeout(() => { if (!gone && !editing()) schedule(); }, 0); });
  /** `prop`: the row's property, whose own type counts when no note spells its name as the column does. */
  function type(key: string, value?: Value, prop?: Property): PropertyType {
    if (key === "file.mtime" || key === "file.ctime") return "datetime";
    if (key === "file.tags") return "tags";
    if (key === "file.size" || typeof value === "number") return "number";
    return types.get(noteKey(key)) ?? prop?.type ?? (Array.isArray(value) ? "list" : typeof value === "boolean" ? "checkbox" : "text");
  }
  function columnSpec(key: string): ColumnWidthInput {
    const kind = type(key);
    const list = kind === "tags" || kind === "list" || kind === "aliases";
    const pills: string[][] = [];
    // Opening still lets a bad list value fail the base. A fit skips that cell.
    if (list) for (const entry of selected) {
      const value = entry.context.get(key);
      if (Array.isArray(value)) pills.push(shownItems(value));
    }
    return { key, label: model!.label(key), sorted: model!.sorts.some(s => noteKey(s.property) === noteKey(key)), type: kind, pills };
  }
  /** The kind and value this cell draws. Mirrors `cell` and the property editor's per-row fallback. */
  function renderedSample(key: string, entry: Entry): ColumnSample | undefined {
    let value: Value;
    try { value = entry.context.get(key); }
    catch (error) { return { kind: "text", text: error instanceof Error ? error.message : String(error) }; }
    const prop = propOf(entry.row.props, key);
    const want = index.host.typeOf(noteKey(key));
    if (prop && want && fits(prop, want)) value = asType(prop, want);
    if (value instanceof Error) return { kind: "text", text: String(value) };
    const kind = type(key, value, prop);
    if (!/^(file|formula)\./.test(key) && kind !== "unknown") {
      const p: Property = prop ?? { key: noteKey(key), type: kind, value: ["tags", "list", "aliases"].includes(kind) ? [] : kind === "checkbox" ? false : "", line: 0, count: 0 };
      const shown = fits(p, kind) ? kind : p.type;
      const displayed = fits(p, kind) ? asType(p, kind) : p.value;
      return sampleFrom(shown, displayed);
    }
    if (value == null || value === "") return;
    if (key === "file.name") return { kind: "text", text: String(value) };
    if (kind === "date" || kind === "datetime") return { kind };
    if (typeof value === "boolean") return { kind: "checkbox" };
    if (Array.isArray(value)) return value.length ? { kind: "list", pills: shownItems(value) } : undefined;
    return { kind: "text", text: String(value) };
  }
  function sampleFrom(kind: string, value: Property["value"]): ColumnSample | undefined {
    if (kind === "date" || kind === "datetime" || kind === "checkbox") return { kind };
    if (kind === "tags" || kind === "list" || kind === "aliases") {
      const pills = Array.isArray(value) ? value.map(item => String(item)) : [];
      return pills.length ? { kind, pills } : undefined;
    }
    if (value == null || value === "") return;
    return { kind: "text", text: String(value) };
  }
  /** Rows a fit measures. Collapsed groups are skipped. Unpainted rows of expanded groups stay. A table that is not grouped uses the search result. */
  function fitRows(): readonly Entry[] {
    return groupedView.fitRows() ?? drawn;
  }
  /** Header width already on screen, and the fit width, from one canvas. */
  function fitWidth(key: string): { header: number; fitted: number } | undefined {
    if (!model) return;
    const header = automatic[model.columns.indexOf(key)];
    if (header === undefined) return;
    const ctx = document.createElement("canvas").getContext("2d");
    if (!ctx) return;
    ctx.font = `13.125px ${getComputedStyle(table).fontFamily}`;
    const textWidth = (sample: string) => ctx.measureText(sample).width;
    const samples: ColumnSample[] = [];
    for (const entry of fitRows()) {
      const sample = renderedSample(key, entry);
      if (sample) samples.push(sample);
    }
    let fitted = columnWidth(textWidth, { key, label: model.label(key), sorted: model.sorts.some(s => noteKey(s.property) === noteKey(key)), type: type(key), samples });
    // Summary rows stack a 10px label on a 13px result, each with 8px of side padding.
    const family = getComputedStyle(table).fontFamily;
    const seen = new Set<string>();
    const summary = groupedView.fitSummaryText(key);
    const widen = (px: number, text: string) => {
      const id = `${px}\0${text}`;
      if (seen.has(id)) return;
      seen.add(id);
      ctx.font = `${px}px ${family}`;
      fitted = Math.max(fitted, Math.ceil(ctx.measureText(text).width + 16));
    };
    for (const text of summary.labels) widen(10, text);
    for (const text of summary.values) widen(13, text);
    return { header, fitted };
  }
  function cell(key: string, entry: typeof selected[number]) {
    let value = entry.context.get(key);
    const p = propOf(entry.row.props, key), want = index.host.typeOf(noteKey(key));
    if (p && want && fits(p, want)) value = asType(p, want);
    const kind = type(key, value, p), td = h("td", { "data-property": key, "data-value": value === null ? "" : shownValue(value), "data-type": kind });
    if (!/^(file|formula)\./.test(key) && kind !== "unknown") {
      td.classList.add("property"); td.tabIndex = -1;
      td.append(cellEditor(ws, group, entry.row.file.path, key, kind, p, entry.row.readAt ?? landingCount(), schedule, error));
      // A primary click anywhere in an empty/text cell places the caret in its value.
      td.addEventListener("mousedown", e => {
        if (e.button !== 0 || e.target !== td) return;
        const field = td.querySelector<HTMLElement>('[contenteditable],input');
        if (field) { e.preventDefault(); field.focus(); }
      });
      return td;
    }
    if (value === null || value === "") return td;
    if (key === "file.name") {
      const open = (e: MouseEvent) => { e.preventDefault(); void ws.open(entry.row.file.path, { where: e.button === 1 ? "tab" : whereFromEvent(e), group }); };
      const link = h("a", { class: "internal-link", onclick: open, onauxclick: (e: MouseEvent) => { if (e.button === 1) open(e); } }, String(value));
      link.href = entry.row.file.path; td.append(link);
    } else if (kind === "date" || kind === "datetime") {
      const shown = shownValue(value), text = /Z$/.test(shown) ? formatDate(new Date(shown), "YYYY-MM-DDTHH:mm:ss") : shown;
      const field = propertyValue(ws.editors.viewOf(group), {key, type:kind, value:text, line:0, count:0}, () => {});
      field.querySelectorAll("input").forEach(input => {input.readOnly = true; input.tabIndex = -1;});
      td.classList.add("bases-file-date"); td.append(field);
    } else if (typeof value === "boolean") {
      const checkbox = h("input", { type: "checkbox", "aria-label": model!.label(key) });
      checkbox.checked = value; checkbox.disabled = true; td.append(checkbox);
    } else if (Array.isArray(value)) {
      for (const item of shownItems(value)) td.append(h("span", { class: "property-pill is-tag" }, item));
    } else td.textContent = String(value);
    return td;
  }
  // Cards, and tables with groups or summaries, are drawn by groups.ts; a plain table is drawn below.
  const groupedView = createGroupedView({ el, scroller, table, body, ws, group, cell, header: menus.header, createCards: createCardGrid, repaint: () => paint(true), summaryContext: () => host && model?.hostContext(host),
    collapsed: scope => { const key = `${o.watch ?? `block:${hostPath() ?? ""}`}\0${scope}`; let set = collapsedHere.get(key); if (!set) collapsedHere.set(key, set = new Set()); return set; },
    groupMenu: (event, g) => menus.groupHeading(event, g) });
  // K4: a Kanban view is drawn by the board, beside the scroller; table and cards by groupedView.
  const board = createKanban({ ws, group, groupHost: () => menus.groupHost, scope: () => o.watch ?? blockScope(hostPath() ?? "", source), count: value => { if (model) { model.results = value; drawToolbar(); } }, matches: entry => !query || query.toLowerCase().split(/\s+/).filter(Boolean).every(term => rowText(entry.context, model!.columns, noteName(entry.row.file.path)).includes(term)), openGroupMenu: () => toolbar.querySelector<HTMLElement>('[aria-label="Group"]')?.click(), error });
  el.append(board.el);
  // K8: list rows share the table's scroller. Group headings use K3's collapsed set.
  const listPane = createList({ ws, group, el, scroller, collapsed: scope => { const key = `${o.watch ?? `block:${hostPath() ?? ""}`}\0${scope}`; let set = collapsedHere.get(key); if (!set) collapsedHere.set(key, set = new Set()); return set; }, groupMenu: (event, g) => menus.groupHeading(event, g), repaint: () => paint(true) });
  const layout = () => kanban() ? board : isList() ? listPane : groupedView;
  /** Rows in hidden groups are not counted (D7). The last hidden total is only a stand-in until grouping finishes, and it must not drive the count below zero. */
  const shownCount = () => Math.max(0, drawn.length - layout().hiddenRows());
  const counted = () => { if (!model) return; model.results = shownCount(); if (!cards() && !isList()) table.setAttribute("aria-rowcount", String(model.results + 1)); drawToolbar(); };
  function paint(force = false) {
    if (!model || gone || editing()) return;
    if (layout().paint(model, drawn, force) || cards() || kanban() || isList()) return;
    const rowHeight=model.rowHeight, virtual = drawn.length > 200, first = virtual ? Math.min(Math.max(0, drawn.length - Math.ceil(scroller.clientHeight / rowHeight)), Math.max(0, Math.floor((scroller.scrollTop - 30) / rowHeight) - 8)) : 0;
    if (!force && first === start) return;
    start = first;
    const end = virtual ? Math.min(drawn.length, first + Math.ceil(scroller.clientHeight / rowHeight) + 16) : drawn.length;
    const fragment = document.createDocumentFragment();
    const space = (height: number) => {
      if (!height) return;
      const td = h("td", { style: `height:${height}px;padding:0;border:0`, "aria-hidden": "true" });
      td.colSpan = model!.columns.length; fragment.append(h("tr", { class: "bases-spacer" }, td));
    };
    space(first * rowHeight);
    for (let i = first; i < end; i++) fragment.append(h("tr", { "data-path": drawn[i].row.file.path }, ...model.columns.map(key => cell(key, drawn[i]))));
    space((drawn.length - end) * rowHeight);
    body.replaceChildren(fragment);
    notice.textContent = [...model.notices].join(" · "); notice.hidden = !notice.textContent;
  }
  scroller.addEventListener("scroll", () => { frame ||= requestAnimationFrame(() => { frame = 0; paint(); }); }, { passive: true });
  const resize = new ResizeObserver(() => { if(!cards()&&!isList()&&!controls.active)applySizes();paint(true); }); resize.observe(scroller);
  // Own-write reconcile (K6). `lastMs` is the update work, not the scheduling delay.
  const ECHO_MS = 500;
  // `slice`: the longest task of the last full pass's sliced part (review 3; 0 when it ran at once).
  const reconcile = { full: 0, skip: 0, lastMs: 0, slice: 0 };
  Object.assign(el, { reconcile });
  // Armed only for a loaded note, and only with the text the skip already saw. A closed note has no later save to absorb.
  const echoed = new Map<string, { at: number; text: string }>();
  let changedPaths = new Set<string>(), changeOther = false, changeLinks = false, changeDoc = false;
  const notePaths = (paths: readonly string[]) => { for (const path of paths) changedPaths.add(path); };
  const takeNotice = () => {
    const notice = { paths: [...changedPaths], other: changeOther, links: changeLinks, doc: changeDoc };
    changedPaths = new Set(); changeOther = false; changeLinks = false; changeDoc = false;
    return notice;
  };
  const echoLive = (path: string) => {
    const row = echoed.get(path);
    if (!row) return false;
    if (performance.now() - row.at > ECHO_MS || ws.editors.doc(path)?.toString() !== row.text) { echoed.delete(path); return false; }
    return true;
  };
  /** Skip select and regroup when this board already painted its own write. */
  async function trySkip(): Promise<boolean> {
    const notice = takeNotice();
    const path = notice.paths.length === 1 ? notice.paths[0] : "";
    const own = path ? board.ownProps(path) : undefined;
    const echo = !!path && own === undefined && !notice.doc && echoLive(path);
    const decision = skipsFullRebuild({
      kanban: kanban(),
      reload,
      paths: notice.paths,
      other: notice.other,
      links: notice.links,
      own: own !== undefined,
      echo,
      readsThis: notice.paths.length === 1 && readsChanged(source, hostPath(), notice.paths),
      readsOther: model ? baseReads(model, source).links : readsOtherFiles(source),
    });
    if (decision === "links") { reconcile.skip++; reconcile.lastMs = 0; return true; }
    if (decision !== "own" || !path) { echoed.clear(); return false; }
    const started = performance.now();
    const properties = await index.notes();
    // A newer notice arrived while the index was reading. Leave the mark and retry.
    if (gone || dirty || reload) return false;
    const painted = board.paintedProps(path) ?? own;
    if (!painted || !sameProperties(properties.get(path)?.props, painted)) { echoed.clear(); return false; }
    // Typing into the open note during the doc quiet window changes the text after the write. That is a real edit.
    const snap = own !== undefined ? board.ownText(path) : echoed.get(path)?.text;
    if (snap != null && ws.editors.doc(path)?.toString() !== snap) { echoed.clear(); return false; }
    const fresh = properties.get(path);
    if (fresh) board.acceptMetadata(path, fresh);
    board.consumeOwn(path);
    if (echo) echoed.delete(path);
    else {
      const live = ws.editors.doc(path)?.toString();
      if (live !== undefined) echoed.set(path, { at: performance.now(), text: live });
      else echoed.delete(path);
    }
    reconcile.skip++;
    reconcile.lastMs = performance.now() - started;
    return true;
  }
  async function update() {
    dirty = true;
    if (running) return;
    running = true;
    try {
      while (dirty && !gone) {
        dirty = false;
        await board.idle(); if (gone) break;
        if (await trySkip()) continue;
        if (dirty) continue;
        const iterationStart = performance.now();
        let countFull = false;
        // Time this pass spent waiting between its slices: not work (`lastMs` is the work).
        let idle = 0;
        try {
        if (reload || !model) {
          reload = false; source = await file.read(); model = baseModel(source, viewIndex);
          // ![[X.base#View]] picks its view by name once; later the toolbar's choice stands.
          const named = viewName === undefined ? -1 : model.views.findIndex(v => mapping(v).name === viewName);
          viewName = undefined;
          if (named >= 0 && named !== model.viewIndex) model = baseModel(source, named);
          viewIndex = model.viewIndex; o.remember?.(viewIndex);
        }
        const properties = await index.notes();
        const needsTags = baseReads(model!, source).tags;
        const tags = needsTags ? await vaultTags(ws).read() : new Map<string, string[]>();
        if (gone || dirty) continue;
        if (editing()) { dirty = false; break; }
        // Rows and their selection, in steps (review 3). A Base already on screen takes them in
        // slices a frame apart, so a link change at 50k notes is no single long task; the
        // first pass runs at once. Every read below is of this pass's snapshot (`links`), so
        // the slices agree with each other.
        const links = ws.vault.links, m = model!;
        const pass = function* () {
        const nextTypes = new Map<string, PropertyType>(), nextInferred = new Map<string, PropertyType>();
        let seen = 0;
        for (const { props } of properties.values()) {
          for (const p of props) if (!nextTypes.has(p.key)) { nextTypes.set(p.key, index.host.typeOf(p.key) ?? p.type); nextInferred.set(p.key, p.type); }
          if ((++seen & 127) === 0) yield;
        }
        const linkCache = new Map<string, string | null>();
        const row = (file: FileEntry): Row => {
          const props = properties.get(file.path)?.props ?? [];
          let allTags = tags.get(file.path) ?? props.filter(p => p.type === "tags").flatMap(p => Array.isArray(p.value) ? p.value : [String(p.value)]);
          // Loaded notes include unsaved tags, using the same fenced-code-aware reader as the Tags view.
          if (needsTags && ws.editors.isLoaded(file.path)) {
            allTags = tagsInText(ws.editors.doc(file.path)!.toString());
          }
          return { file, props, readAt: index.readAt(properties, file.path), tags: allTags, hasLink: link => {
            const cacheKey = `${parentDir(file.path)}\0${link}`;
            if (!linkCache.has(cacheKey)) linkCache.set(cacheKey, ws.resolve(link.replace(/^\[\[|\]\]$/g, ""), file.path));
            // One note's entry, without building the whole maps (review 2).
            const target = linkCache.get(cacheKey), entry = linkEntryOf(links, file.path);
            return !!target && [...entry.outgoing ?? [], ...entry.markdown ?? []].includes(target);
          } };
        };
        const files = baseNoteFiles(ws.vault.files, (path) => ws.vault.isExcluded(path)), rows: Row[] = [];
        for (let i = 0; i < files.length; i++) { rows.push(row(files[i])); if ((i & 127) === 127) yield; }
        // `this`, when the YAML reads it: its note's row (a copy, so its context has no `this` of its own), or any file's, such as the .base itself.
        const hostNow = hostPath();
        const hostFile = hostNow === null || !/\bthis\b/.test(source) ? undefined : rows.find(r => r.file.path === hostNow)?.file ?? ws.vault.entry(hostNow);
        const hostRow = hostFile && row(hostFile);
        if (hostRow) for (const r of rows) r.host = hostRow;
        const matches = yield* m.selectWork(rows, true);
        return { matches, hostRow, nextTypes, nextInferred };
        };
        let done, longest = 0;
        if (reconcile.full === 0) done = drain(pass());
        else {
          const sliced = performance.now();
          let worked = 0;
          try { done = await runSliced(pass(), { cancelled: () => gone || dirty || model !== m, onSlice: (ms) => { worked += ms; longest = Math.max(longest, ms); } }); }
          catch (error) { if (error instanceof Error && error.name === "AbortError") continue; throw error; }
          idle = Math.max(0, performance.now() - sliced - worked);
        }
        const { matches, hostRow, nextTypes, nextInferred } = done;
        reconcile.slice = longest;
        types = nextTypes; inferred = nextInferred; host = hostRow;
        model!.total=matches.length;
        countFull = true;
        selected = typeof model!.view.limit === "number" ? matches.slice(0,model!.view.limit) : matches;
        const found = query ? await searched(selected, () => gone || dirty) : selected;
        if (!found) continue;
        drawn = found; drawnFrom = selected; drawnQuery = query.toLowerCase();
        model!.results = shownCount();table.style.setProperty("--bases-row-height",`${model!.rowHeight}px`);
        drawToolbar();
        const glyph = viewGlyph(model!.type), svg = toolbar.querySelector(".bases-view-name svg");
        if (svg && !svg.classList.contains(`lucide-${glyph}`)) svg.replaceWith(icon(glyph));
        table.hidden = cards() || isList(); scroller.hidden = kanban(); board.el.hidden = !kanban(); listPane.el.hidden = !isList(); el.setAttribute("aria-label", isList() ? "Base list" : cards() ? "Base cards" : kanban() ? "Base board" : "Base table");
        if (kanban()) {
          head.replaceChildren(); body.replaceChildren(); start = -1; groupedView.clear(); listPane.clear();
          // False means a gesture or a write owns the board. Try again once it has finished, or the external edit that started this pass is dropped.
          if (await board.update(model!, drawn, types, () => gone || dirty, selected, properties)) { counted(); paint(true); board.restoreFocus(); }
          else if (!gone) dirty = true;
          continue;
        }
        board.clear();
        if (isList()) {
          head.replaceChildren(); body.replaceChildren(); start = -1; groupedView.clear(); table.hidden = true;
          if (await listPane.update(model!, drawn, types, () => gone || dirty)) { counted(); paint(true); }
          continue;
        }
        listPane.clear();
        if (cards()) {
          head.replaceChildren(); body.replaceChildren(); start = -1;
          if (await groupedView.update(model!, drawn, types, () => gone || dirty)) { counted(); paint(true); }
          continue;
        }
        table.setAttribute("aria-rowcount", String(drawn.length + 1));
        head.replaceChildren(h("tr", null, ...model!.columns.map(key => {
          const sort = model!.sorts.find(s => noteKey(s.property) === noteKey(key));
          const th = h("th", { "data-property": key, oncontextmenu: (e: MouseEvent) => menus.header(e, key) }, h("div", { class: "bases-header" }, icon(key === "file.name" ? "info" : key.startsWith("formula.") ? "square-function" : TYPE_ICONS[type(key)], 14), h("span", null, model!.label(key)), sort ? icon(sort.direction === 1 ? "chevron-up" : "chevron-down", 14) : null));
          controls.attach(th,key);return th;
        })));
        // Header, date and pill widths, widened to the cell text of the first screenful of rows up to
        // OPEN_TEXT_MAX: header-sized columns cut names and links short (S1208 SS; Obsidian fits them).
        // The rest of the rows are measured on a fit (double-click), so a large base opens as fast.
        const measure = document.createElement("canvas").getContext("2d")!;
        measure.font = `13.125px ${getComputedStyle(table).fontFamily}`;
        const textWidth = (sample: string) => measure.measureText(sample).width;
        const firstRows = drawn.slice(0, OPEN_TEXT_ROWS);
        automatic = model!.columns.map(key => {
          const spec = columnSpec(key), header = columnWidth(textWidth, spec);
          const text: string[] = [];
          for (const entry of firstRows) { const sample = renderedSample(key, entry); if (sample?.kind === "text" && sample.text) text.push(sample.text); }
          return text.length ? Math.max(header, Math.min(OPEN_TEXT_MAX, columnWidth(textWidth, { ...spec, text }))) : header;
        });
        columns.replaceChildren(...model!.columns.map(()=>h("col")));applySizes();
        if (!await groupedView.update(model!, drawn, types, () => gone || dirty)) continue;
        counted(); paint(true);
        } finally {
          if (countFull) {
            reconcile.full++;
            reconcile.lastMs = performance.now() - iterationStart - idle;
          }
        }
      }
    } catch (error) {
      if (!gone) { model = null; groupedView.clear(); board.clear(); listPane.clear(); toolbar.textContent = "Unable to open base"; notice.hidden = false; notice.textContent = error instanceof Error ? error.message : String(error); head.replaceChildren(); body.replaceChildren(); }
    } finally {
      running = false;
      if (requery && !gone) { requery = false; void refilter(); }
    }
  }
  /** The query changed: filter the rows already selected again, without evaluating the base. */
  async function refilter() {
    if (!model || running) { requery = true; return; }
    const run = ++searchRun, stale = () => gone || running || run !== searchRun, lower = query.toLowerCase();
    const narrows = drawnFrom === selected && drawnQuery !== "" && lower.startsWith(drawnQuery);
    const found = await searched(narrows ? drawn : selected, stale);
    if (!found || stale() || !model) return;
    const same = drawnFrom === selected && found.length === drawn.length && found.every((entry, i) => entry === drawn[i]);
    drawnFrom = selected; drawnQuery = lower;
    // The same rows (most keys while a query is still short): nothing to draw again.
    if (same) return;
    drawn = found; model.results = shownCount(); drawToolbar();
    scroller.scrollTop = 0; start = -1;
    if (kanban()) {
      await board.idle();
      if (stale() || !model) return;
      board.top();
      if (await board.update(model, drawn, types, stale, selected)) { counted(); paint(true); board.restoreFocus(); }
      else if (!stale()) schedule();
      return;
    }
    if (isList()) {
      if (await listPane.update(model, drawn, types, stale)) { counted(); paint(true); }
      return;
    }
    if (!cards()) table.setAttribute("aria-rowcount", String(drawn.length + 1));
    if (await groupedView.update(model, drawn, types, stale)) { counted(); paint(true); }
  }
  let deferred = false;
  const shown = () => el.isConnected && (o.shown?.() ?? true);
  function schedule(delay = SOON_MS) {
    clearTimeout(timer); timer = 0;
    if (!shown()) { deferred = true; return; }
    timer = window.setTimeout(() => {
      timer = 0;
      if (!shown()) { deferred = true; return; }
      deferred = false;
      void update();
    }, delay);
  }
  const openTexts = () => {
    const out = new Map<string, string>();
    for (const pane of ws.groups()) {
      const note = pane.active.path;
      if (!note || !isNoteFile(note) || !ws.editors.isLoaded(note)) continue;
      const text = ws.editors.doc(note)?.toString();
      if (text !== undefined) out.set(note, text);
    }
    return out;
  };
  let docSnap = openTexts();
  // Keep the text before the first unsaved edit until its save notification.
  const changedFrom = new Map<string, string | null>();
  const changedNotes = () => {
    const next = openTexts();
    const changed: string[] = [];
    for (const [note, text] of next) if (docSnap.get(note) !== text) {
      changed.push(note);
      if (!changedFrom.has(note)) changedFrom.set(note, docSnap.get(note) ?? null);
    }
    docSnap = next;
    return changed.length ? changed : null;
  };
  const outside = (changed: string[], before: (note: string) => string | null) => !readsChanged(source, hostPath(), changed) && docsOutsideFilter(changed, source, viewIndex,
    note => ws.editors.isLoaded(note) ? ws.editors.doc(note)?.toString() ?? null : null,
    note => selected.some(entry => entry.row.file.path === note), before);
  const linksMatter = (touched: ReadonlySet<string> | null) => reload || !model || linkRefreshMatters(touched, baseReads(model, source));
  const unwatch = ws.vault.onModified(changed => {
    const before = changedFrom.get(changed) ?? null;
    changedFrom.delete(changed);
    if (changed === o.watch) { reload = true; changeOther = true; }
    else if (isNoteFile(changed) && outside([changed], () => before)) return;
    else notePaths([changed]);
    schedule();
  });
  const off = ws.on(change => {
    if (change === "links" && !linksMatter(ws.vault.linkTouch)) return;
    const changed = change === "doc" && shown() ? changedNotes() : null;
    const next = baseChange({
      change,
      shown: shown(),
      deferred,
      pending: timer !== 0,
      changed,
      outside: !!changed && outside(changed, note => changedFrom.get(note) ?? null),
    });
    deferred = next.deferred;
    if (next.delay !== null) {
      if (change === "doc") {
        changeDoc = true;
        if (changed?.length) notePaths(changed);
        else changeOther = true;
      } else if (change === "links") changeLinks = true;
      else changeOther = true;
      schedule(next.delay);
      if (change === "show" || change === "pane" || change === "tabs") docSnap = openTexts();
    } else if (next.clear) { clearTimeout(timer); timer = 0; }
  });
  // A new Property type (header menu, Properties view) changes cells and icons.
  const unsettle = settings.on(file => { if (file === "types.json" || file === null) { changeOther = true; schedule(); } });
  void update();
  return {
    el,
    /** Read the YAML again (a ```base block's text changed). */
    reload() { reload = true; schedule(); },
    dispose() { gone = true; controls.dispose(); menus.dispose(); groupedView.dispose(); board.dispose(); listPane.dispose(); unwatch(); off(); unsettle(); resize.disconnect(); clearTimeout(timer); cancelAnimationFrame(frame); el.remove(); },
  };
}

/** Run steps to the end at once. */
function drain<T>(work: Generator<void, T>): T {
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
  }
}

const viewsByTab = new WeakMap<Tab, Map<string, number>>();
const collapsedByTab = new WeakMap<Tab, Map<string, Set<string>>>();
/** A .base file in its own tab: `this` is the base file itself, and the tab remembers the view shown. */
export function createBaseView(ws: Workspace, path: string, group: Group) {
  const tab = group.active;
  if (!viewsByTab.has(tab)) viewsByTab.set(tab, new Map());
  const memory = viewsByTab.get(tab)!;
  return createBase(ws, { group, file: baseFile(ws, path), watch: path, host: path, viewIndex: memory.get(path) ?? 0, remember: index => memory.set(path, index), shown: () => group.active === tab });
}
