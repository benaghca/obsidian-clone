import type { FileEntry } from "../api";
import { sameName, type Property } from "../editor/frontmatter";
import { compareNames, isNoteFile, noteName, parentDir } from "../paths";
import { parseDate } from "./dates";
import { expression, isFormulaError, shownValue, testExpression, type Context, type Expression, type Value } from "./expression";
import { mapping, readYaml, type Yaml } from "./yaml";
import { parseGroupBy, sortWork } from "./groups";
import { parseSummaryPlan } from "./summaries";
export interface Row { file: FileEntry; props: Property[]; /** The landing count `props` were read at (propertyIndex). */ readAt?: number; tags: string[]; hasLink(link: string): boolean; /** The note `this` reads: the one a base is embedded in, or the base file in its own tab. */ host?: Row }

/** Files a Base lists: notes, `.md` in any case, that are not excluded. */
export function baseNoteFiles(files: readonly FileEntry[], excluded: (path: string) => boolean): FileEntry[] {
  return files.filter((f) => !f.is_dir && isNoteFile(f.path) && !excluded(f.path));
}
const FILE_LABELS: Record<string, string> = {"file.name":"file name", "file.basename":"basename", "file.ctime":"created time", "file.mtime":"modified time", "file.ext":"file extension", "file.folder":"folder", "file.path":"file path", "file.size":"file size", "file.tags":"file tags"};
export const propertyId = (key: string) => /^(file|formula)\./.test(key) ? key : `note.${noteKey(key)}`;
export const noteKey = (key: string) => key.replace(/^note\./, "");
/** A note's property by its own name, taken literally (`note.due` is a name too): in any case, as the Properties block's are; this spelling first. */
export function propNamed(props: readonly Property[] | null | undefined, name: string): Property | undefined {
  return props?.find(p => p.key === name) ?? props?.find(p => sameName(p.key, name));
}
/** A note's property for a column's ID, whose `note.` isn't part of the name. Never for a name: `note.due` would find `due`. */
export const propOf = (props: readonly Property[] | null | undefined, id: string) => propNamed(props, noteKey(id));
export const ROW_HEIGHTS:Record<string,number> = {"":30,medium:60,tall:120,extra:240};
const canonicalKeys = new Map<string, string>();
const canonical = (key: string) => {
  let out = canonicalKeys.get(key);
  if (out === undefined) {
    if (canonicalKeys.size > 10_000) canonicalKeys.clear();
    canonicalKeys.set(key, (out = /^(file|formula)\./.test(key) ? key : `note.${noteKey(key)}`));
  }
  return out;
};
/** One file fact of a row, worked out only when a filter, formula or column asks for it. */
function fileFact(row: Row, key: string): Value {
  const f = row.file;
  switch (key) {
    case "file.name":
    case "file.basename": return noteName(f.path);
    case "file.path": return f.path;
    case "file.folder": return parentDir(f.path);
    case "file.ext": return "md";
    case "file.tags": return row.tags;
    case "file.mtime": return new Date(f.mtime_ms).toISOString();
    case "file.ctime": return new Date(f.ctime_ms).toISOString();
    case "file.size": return f.size;
    default: return null;
  }
}
const DATE_LIKE = /^\d{4}-\d{2}-\d{2}/;
interface SortKey { missing: boolean; value: Value; time?: number; dateLike: boolean; text: string }
function sortKey(value: Value): SortKey {
  const missing = value === null || value === "" || Array.isArray(value) && !value.length;
  const dateLike = typeof value === "string" && DATE_LIKE.test(value);
  return { missing, value, dateLike, time: dateLike ? parseDate(value as string)?.time : undefined, text: shownValue(value ?? "") };
}
/** The table's order between two values that are both filled: numbers, ISO dates, then text by locale. */
function compareKeys(a: SortKey, b: SortKey): number {
  const x = a.value, y = b.value;
  if (typeof x === "number" && typeof y === "number") return x - y;
  if (a.dateLike && b.dateLike) return a.time !== undefined && b.time !== undefined ? a.time - b.time : x! < y! ? -1 : x! > y! ? 1 : 0;
  return compareNames(a.text, b.text);
}
/**
 * Whether `compareKeys` orders sort column `i` of these rows as a total preorder, checked in
 * steps. Then every stable sort gives one order, the one `Array.prototype.sort` gives, and the
 * stepped merge sort may run. A column that mixes kinds compares some pairs as numbers or
 * times and others as text, which can go round in a cycle (-2 < "-3" < -10 < -2): there only
 * the engine's own sort gives the order the table always had (review 4).
 */
function* orderedWork(keyed: readonly { keys: SortKey[] }[], i: number): Generator<void, boolean> {
  let numbers = 0, nan = false, dates = 0, timed = 0, other = 0;
  for (let at = 0; at < keyed.length; at++) {
    if ((at & 4095) === 4095) yield;
    const key = keyed[at].keys[i];
    if (key.missing) continue;
    if (typeof key.value === "number") { numbers++; nan ||= Number.isNaN(key.value); }
    else if (key.dateLike) { dates++; if (key.time !== undefined && Number.isFinite(key.time)) timed++; }
    else other++;
  }
  // Only numbers: by value (NaN equals everything, so it is out).
  if (!dates && !other) return !nan;
  // Only dates: all by time, or all as written.
  if (!numbers && !other) return timed === 0 || timed === dates;
  // Otherwise every pair must compare as text: no two numbers and no two dates.
  return numbers <= 1 && dates <= 1;
}
/** Cinder's board is the same layout Grove stores as `kanban`. Any other unknown name draws as a table. */
export function layoutOf(type: unknown): "table" | "cards" | "list" | "kanban" {
  if (type === "cards" || type === "list" || type === "kanban") return type;
  if (type === "board") return "kanban";
  return "table";
}
/** Toolbar and view-menu icon. List uses Lucide `list`, the icon on the public Views page. */
export const viewGlyph = (type: string): "table" | "grid-2x2" | "square-kanban" | "list" => {
  const layout = layoutOf(type);
  return layout === "list" ? "list" : layout === "cards" ? "grid-2x2" : layout === "kanban" ? "square-kanban" : "table";
};

/** Grove's key is `markers` (the public List page names no YAML). `numbered` and `bullet` are accepted too. */
function parseListMarkers(raw: Yaml, notices: Set<string>): "bullets" | "numbers" | "none" {
  if (raw == null || raw === "") return "bullets";
  const text = String(raw);
  if (text === "numbers" || text === "number" || text === "numbered" || text === "ordered") return "numbers";
  if (text === "none" || text === "unmarked") return "none";
  if (text === "bullets" || text === "bullet" || text === "unordered") return "bullets";
  notices.add(`Unsupported list markers: ${text}`);
  return "bullets";
}

export function baseModel(source: string, viewIndex = 0) {
  const root = readYaml(source), notices = new Set<string>();
  if (root.views != null && !Array.isArray(root.views)) throw Error("views must be a list");
  const views = Array.isArray(root.views) && root.views.length ? root.views : [{type:"table",name:"View"}];
  viewIndex = Math.max(0, Math.min(viewIndex, views.length - 1));
  const first = views[viewIndex];
  if (first != null && (typeof first !== "object" || Array.isArray(first))) throw Error("A view must be a mapping");
  const view = mapping(first);
  if (view.type != null && view.type !== "table" && view.type !== "cards" && view.type !== "kanban" && view.type !== "list" && view.type !== "board") notices.add("This layout isn't supported yet");
  const groupBy = parseGroupBy(view.groupBy, notices), summaryPlan = parseSummaryPlan(root.summaries, view.summaries, notices);
  // Every compiled filter and formula, for `reads`.
  const compiled: Expression[] = [];
  const compile = (source: Yaml | undefined): Expression => {
    if (typeof source !== "string") { notices.add(`Unsupported expression: ${String(source)}`); return () => null; }
    try { const e = expression(source); compiled.push(e); return e; } catch { notices.add(`Unsupported expression: ${source}`); return () => null; }
  };
  const tree = (filter: Yaml | undefined): Expression => {
    if (filter == null) return () => true;
    if (typeof filter === "string") return compile(filter);
    const entries = Object.entries(mapping(filter));
    if (entries.length !== 1 || !["and", "or", "not"].includes(entries[0][0]) || !Array.isArray(entries[0][1])) {
      notices.add("Unsupported filter tree"); return () => false;
    }
    const [op, children] = entries[0], nodes = (children as Yaml[]).map(tree);
    // A failed child fails the whole tree (an error value is truthy, and "not" must not turn it into a match).
    return c => {
      for (const n of nodes) {
        const v = n(c);
        if (isFormulaError(v)) return v;
        if (op === "and" ? !v : !!v) return op === "or";
      }
      return op !== "or";
    };
  };
  const global = tree(root.filters), local = tree(view.filters);
  const formulas = new Map(Object.entries(mapping(root.formulas)).map(([k, v]) => [k, compile(v)]));
  if (view.order != null && (!Array.isArray(view.order) || !view.order.every(k => typeof k === "string"))) throw Error("order must be a list of property names");
  const columns = (Array.isArray(view.order) ? view.order : ["file.name"]) as string[];
  if (view.sort != null && !Array.isArray(view.sort)) throw Error("sort must be a list");
  const sorts = ((view.sort ?? []) as Yaml[]).map(s => {
    const config = mapping(s);
    if (typeof config.property !== "string" || !["ASC", "DESC"].includes(String(config.direction ?? "ASC"))) throw Error("Invalid sort property or direction");
    return { property: config.property, direction: config.direction === "DESC" ? -1 : 1 };
  });
  if (view.limit != null && (typeof view.limit !== "number" || !Number.isInteger(view.limit) || view.limit < 0)) throw Error("limit must be a non-negative integer");
  const context = (row: Row): Context => {
    const active = new Set<string>(), values = new Map<string, Value>();
    const get = (key: string): Value => {
      key = canonical(key);
      if (values.has(key)) return values.get(key)!;
      let value: Value = null;
      if (key.startsWith("formula.")) {
        if (active.has(key)) { notices.add(`Circular formula: ${key}`); return null; }
        active.add(key);
        value = formulas.get(key.slice(8))?.(ctx) ?? null;
        active.delete(key);
      } else if (key.startsWith("file.")) {
        value = fileFact(row, key);
      } else {
        // CAS preserves the written key's case; read that same property after a move.
        const p = propOf(row.props, key);
        if (p && p.type !== "unknown") value = p.type === "number" && p.value !== "" ? Number(p.value) : p.value;
      }
      values.set(key, value); return value;
    };
    const ctx: Context = { get, hasLink: row.hasLink, hasTag: tag => { tag = tag.replace(/^#/, ""); return row.tags.some(t => t.replace(/^#/, "") === tag || t.replace(/^#/, "").startsWith(tag + "/")); }, this: row.host ? hostContext(row.host) : null };
    return ctx;
  };
  // Every row shares one host context, so `this.formula.x` is worked out once.
  const hosts = new WeakMap<Row, Context>();
  const hostContext = (host: Row) => { let c = hosts.get(host); if (!c) hosts.set(host, c = context(host)); return c; };
  const label = (key: string) => {
    const config = mapping(mapping(root.properties)[canonical(key)] ?? mapping(root.properties)[key] ?? mapping(root.properties)[noteKey(key)]);
    return typeof config.displayName === "string" ? config.displayName : (key.startsWith("file.") ? FILE_LABELS[key] : undefined) ?? key.replace(/^(note|formula)\./, "");
  };
  type Keyed = { r: { row: Row; context: Context }; keys: ReturnType<typeof sortKey>[]; name: string };
  const byKeys = (a: Keyed, b: Keyed) => {
    for (let i = 0; i < sorts.length; i++) {
      const x = a.keys[i], y = b.keys[i];
      // Empties go last in either direction.
      if (x.missing !== y.missing) return x.missing ? 1 : -1;
      const diff = compareKeys(x, y);
      if (diff) return diff * sorts[i].direction;
    }
    return compareNames(a.name, b.name) || compareNames(a.r.row.file.path, b.r.row.file.path);
  };
  /**
   * `select` in steps: it pauses (yields) every few hundred rows and through the sort, a
   * stable merge sort (`sortWork`) that orders as `Array.prototype.sort` does (review 3: a
   * Base reading links re-selected every row in one task after a link change). That holds
   * when the sort columns order consistently (`orderedWork`); a column mixing kinds is sorted
   * by `Array.prototype.sort` itself, in one task, as it always was (review 4).
   */
  function* selectWork(rows: readonly Row[], unlimited = false) {
    const found: { row: Row; context: Context }[] = [];
    for (let i = 0; i < rows.length; i++) {
      const r = { row: rows[i], context: context(rows[i]) };
      if (testExpression(global, r.context) && testExpression(local, r.context)) found.push(r);
      if ((i & 127) === 127) yield;
    }
    // Each row's sort values are read and parsed once, not on every comparison.
    const keyed: Keyed[] = [];
    for (let i = 0; i < found.length; i++) {
      const r = found[i];
      keyed.push({ r, keys: sorts.map(sort => sortKey(r.context.get(sort.property))), name: noteName(r.row.file.path) });
      if ((i & 255) === 255) yield;
    }
    let consistent = true;
    for (let i = 0; i < sorts.length && consistent; i++) consistent = yield* orderedWork(keyed, i);
    const sorted = (consistent ? yield* sortWork(keyed, byKeys) : keyed.sort(byKeys)).map(k => k.r);
    return !unlimited && typeof view.limit === "number" ? sorted.slice(0, view.limit) : sorted;
  }
  function select(rows: Row[], unlimited = false) {
    const work = selectWork(rows, unlimited);
    for (;;) {
      const step = work.next();
      if (step.done) return step.value;
    }
  }
  // What rows can read beyond their own text and properties (review 2): from the compiled
  // filters, formulas and custom summaries, and from the keys shown, sorted, or grouped by.
  // An expression without `reads` counts as reading both.
  const reads = { links: false, tags: false };
  for (const e of [...compiled, ...summaryPlan.custom.values()]) {
    reads.links ||= e.reads?.links ?? true;
    reads.tags ||= e.reads?.tags ?? true;
  }
  for (const key of [...columns, ...sorts.map(s => s.property), ...(groupBy ? [groupBy.property] : [])].map(canonical)) {
    if (/^file\.(?:links|backlinks|embeds)$/.test(key)) reads.links = true;
    if (key === "file.tags") reads.tags = true;
  }
  const type = layoutOf(view.type);
  const listMarkers = type === "list" ? parseListMarkers(view.markers ?? view.marker ?? view.listMarkers, notices) : "bullets";
  // The public List page: the separator defaults to a comma. A space follows it, matching the inline line that page describes.
  const listSeparator = type === "list" && typeof (view.separator ?? view.propertySeparator) === "string" ? String(view.separator ?? view.propertySeparator) : ", ";
  if (type === "list" && [view.indentProperties, view.nestedProperties].some(v => v === true || v === "true")) notices.add("Indent properties isn't supported yet");
  const cardSize = typeof view.cardSize === "number" && Number.isFinite(view.cardSize) ? Math.max(80, Math.min(800, Math.round(view.cardSize))) : ({ small: 160, medium: 220, large: 320 } as Record<string, number>)[String(view.cardSize ?? "")] ?? 220;
  const rawImage = view.image ?? view.cover ?? view.imageProperty, image = typeof rawImage === "string" && rawImage.trim() ? rawImage.trim() : null;
  const imageFit: "cover" | "contain" = (view.imageFit ?? view.coverFit) === "contain" ? "contain" : "cover";
  const rawRatio = view.imageAspectRatio ?? view.aspectRatio ?? view.coverAspectRatio, imageAspectRatio = typeof rawRatio === "number" && Number.isFinite(rawRatio) && rawRatio > 0 ? Math.max(0.2, Math.min(3, rawRatio)) : 0.5;
  return { context, groupBy, summaryPlan, type, listMarkers, listSeparator, cardSize, image, imageFit, imageAspectRatio, rowHeight:ROW_HEIGHTS[String(view.rowHeight??"")]??30, sizes: mapping(view.columnSize), root, view, views, viewIndex, results: 0, total: 0, filtered: root.filters != null || view.filters != null, formulaNames: [...formulas.keys()].map(k => `formula.${k}`), name: typeof view.name === "string" ? view.name : "View", columns, sorts, label, select, selectWork, notices, hostContext, reads: Object.freeze(reads) };
}
