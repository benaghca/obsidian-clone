// Replace only an edited YAML block; never reserialize the file.
import { yamlString } from "../editor/frontmatter";
import { blockLines, documentLines, emptied, keyOf, openedItem, readYaml, type Yaml } from "./yaml";

/** Deep equality for parsed YAML. Key order does not matter; list order does. */
export function yamlEqual(a: Yaml | undefined, b: Yaml | undefined): boolean {
  if (a === b) return true;
  if (a == null || b == null || typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, i) => yamlEqual(item, b[i]));
  const left = Object.keys(a), right = Object.keys(b);
  return left.length === right.length && left.every(key => Object.hasOwn(b, key) && yamlEqual(a[key], b[key]));
}

/**
 * True when `value` is already what this file stores, so a save must keep
 * every byte (quotes, comments, flow lists, CRLF). A missing view is not a match:
 * the caller still reports "View does not exist".
 */
export function unchanged(source: string, key: string, value: Yaml | undefined, viewIndex?: number): boolean {
  let root: Record<string, Yaml>;
  try { root = readYaml(source); } catch { return false; }
  if (viewIndex === undefined) return yamlEqual(root[key], value);
  const views = root.views;
  if (!Array.isArray(views) || viewIndex < 0 || viewIndex >= views.length) return false;
  const view = views[viewIndex];
  if (view === null || typeof view !== "object" || Array.isArray(view)) return false;
  return yamlEqual(view[key], value);
}
/** A block list's item, also with its dash alone on the line. */
export const DASH = /^ *-(?:\s|$)/;
/** An item's dash and the space up to what is on its line, a comment aside. */
const LEAD = /^ *-\s+(?=[^\s#])/;
/** The column of a view's keys: where the one on its dash's line is, or, under a dash alone on its line, the first. */
export function keyLevel(lines: readonly string[], start: number, end: number): number {
  const lead = LEAD.exec(lines[start]);
  if (lead) return lead[0].length;
  const first = lines.slice(start + 1, end).find(line => /^\s*[^\s#]/.test(line));
  return first ? /^ */.exec(first)![0].length : /^ */.exec(lines[start])![0].length + 2;
}
/** Whether line `at` of the view at `start` writes `key`, in the column of its keys (`level`): its dash's line too. */
export function writesKey(lines: readonly string[], at: number, start: number, level: number, key: string): boolean {
  const lead = (at === start ? LEAD : /^ */).exec(lines[at])?.[0].length;
  return lead === level && keyOf(lines[at].slice(level)) === key;
}
/** `text` before line `at`, on a line of its own. */
export function insertAt(lines: readonly string[], at: number, text: string, eol: string): string {
  const prefix = lines.slice(0, at).join("");
  return prefix + (prefix && !prefix.endsWith("\n") ? eol : "") + text + lines.slice(at).join("");
}
export interface Sort { property: string; direction: "ASC" | "DESC" }
export function writeView(source: string, key: "order" | "sort" | "filters" | "columnSize" | "limit" | "name" | "rowHeight" | "type" | "markers", value: Yaml | Sort[] | undefined, viewIndex = 0): string {
  if (unchanged(source, key, value as Yaml, viewIndex)) return source;
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const text = (i: number) => lines[i].replace(/\r?\n$/, "");
  const scalars = blockLines(lines);
  const content = (i: number) => scalars.has(i) || text(i).trim() && !text(i).trimStart().startsWith("#");
  const indent = (i: number) => /^ */.exec(text(i))![0].length;
  // A list may sit at its key's own indentation (`views:` over `- type: table`).
  const listItem = (i: number, level: number) => indent(i) === level && DASH.test(text(i));
  const views = lines.findIndex(line => keyOf(line) === "views");
  const header = views < 0 ? "views:" : emptied(lines[views]);
  if (header !== null) {
    if (value === undefined) return source;
    if (viewIndex) throw Error("View does not exist");
    // The first view: a table named View, unless the key written is one of those two.
    const type = key === "type" ? block(4) : `    type: table${eol}`, name = key === "name" ? block(4) : `    name: View${eol}`;
    const first = `${header}${eol}  - ${(type + name).slice(4)}` + (key === "type" || key === "name" ? "" : block(4));
    return views < 0 ? insertAt(lines, documentLines(lines)[1], first, eol) : lines.slice(0, views).join("") + first + lines.slice(views + 1).join("");
  }
  let end = views + 1;
  while (end < lines.length && (!content(end) || scalars.has(end) || indent(end) > 0 || listItem(end, 0))) end++;
  const starts: number[] = [];
  let itemIndent = -1;
  for (let i = views + 1; i < end; i++) if (content(i) && DASH.test(text(i))) {
    if (itemIndent < 0) itemIndent = indent(i);
    if (indent(i) === itemIndent) starts.push(i);
  }
  const start = starts[viewIndex];
  if (start === undefined) throw Error("View does not exist");
  end = starts[viewIndex + 1] ?? end;
  const level = keyLevel(lines, start, end);
  let at = start;
  while (at < end && !writesKey(lines, at, start, level, key)) at++;
  if (at < end) {
    const inline = at === start;
    let stop = at + 1, last = stop;
    while (stop < end && (!content(stop) || scalars.has(stop) || indent(stop) > level || listItem(stop, level))) { if (content(stop)) last = stop + 1; stop++; }
    let replacement = block(level);
    if (inline && !replacement) replacement = " ".repeat(itemIndent) + "-" + eol;
    else if (inline) replacement = text(at).slice(0, level) + replacement.slice(level);
    if (last === lines.length && !source.endsWith("\n")) replacement = replacement.slice(0, -eol.length);
    return lines.slice(0, at).join("") + replacement + lines.slice(last).join("");
  }
  if (value === undefined) return source;
  // Insert before trailing comments/blank lines so they remain byte-identical.
  while (end > start + 1 && !content(end - 1)) end--;
  lines[start] = openedItem(lines[start]);
  const prefix = lines.slice(0, end).join("");
  return prefix + (prefix.endsWith("\n") ? "" : eol) + block(level) + lines.slice(end).join("");

  function block(level: number) {
    const pad = " ".repeat(level);
    if (value === undefined) return "";
    if (["limit","columnSize","filters","name","rowHeight","type","markers"].includes(key)) return yamlBlock(key,value as Yaml,level,eol);
    if (!(value as Yaml[]).length) return `${pad}${key}: []${eol}`;
    return `${pad}${key}:${eol}` + (value as (string | Sort)[]).map(item => typeof item === "string" ? `${pad}  - ${yamlString(item)}${eol}` : `${pad}  - property: ${yamlString(item.property)}${eol}${pad}    direction: ${item.direction}${eol}`).join("");
  }
}

// Canonical block YAML for the small filter/view values we write.
function yamlBlock(key: string, value: Yaml, level: number, eol: string): string {
  const pad = " ".repeat(level);
  const scalar = (v: Yaml) => typeof v === "string" ? yamlString(v) : JSON.stringify(v);
  if (value === null || typeof value !== "object" || !Object.keys(value).length) return `${pad}${yamlString(key)}: ${scalar(value)}${eol}`;
  const children = Array.isArray(value) ? value.map(v => {
    if (v === null || typeof v !== "object") return `${pad}  - ${scalar(v)}${eol}`;
    // A list inside a list (a list-valued group in groupBy.order) is a flow list: yaml.ts reads no nested block lists.
    if (Array.isArray(v)) return `${pad}  - [${v.map(x => typeof x === "string" && /[,[\]{}]/.test(x) ? JSON.stringify(x) : scalar(x)).join(", ")}]${eol}`;
    const block = Object.entries(v).map(([k, child]) => yamlBlock(k, child, level + 4, eol)).join("");
    return `${pad}  - ${block.slice(level + 4)}`;
  }).join("") : Object.entries(value).map(([k, v]) => yamlBlock(k, v, level + 2, eol)).join("");
  return `${pad}${yamlString(key)}:${eol}${children}`;
}
export function writeFilters(source: string, value: Yaml, viewIndex?: number): string {
  return viewIndex !== undefined ? writeView(source, "filters", value, viewIndex) : writeTop(source, "filters", value);
}
/**
 * Replace (or, undefined, remove) a top-level block. A new `filters` goes
 * first, a new `properties` before `views` (or last), in the file's document.
 */
export function writeTop(source: string, key: "filters" | "properties", value: Yaml | undefined): string {
  if (unchanged(source, key, value)) return source;
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const at = lines.findIndex(line => keyOf(line) === key);
  let block = value === undefined ? "" : yamlBlock(key, value, 0, eol);
  if (at < 0) {
    if (!block) return source;
    const [top, bottom] = documentLines(lines), views = lines.findIndex(line => keyOf(line) === "views");
    const to = key === "filters" ? top : views < 0 ? bottom : views;
    // A byte order mark stays first.
    if (!to && source.startsWith("\uFEFF")) return "\uFEFF" + block + source.slice(1);
    return insertAt(lines, to, block, eol);
  }
  const scalars = blockLines(lines);
  let stop = at + 1, last = stop;
  while (stop < lines.length && (scalars.has(stop) || /^ +\S/.test(lines[stop]) || !lines[stop].trim() || lines[stop].trimStart().startsWith("#"))) {
    if (scalars.has(stop) || lines[stop].trim() && !lines[stop].trimStart().startsWith("#")) last = stop + 1;
    stop++;
  }
  if (block && lines[at].startsWith("\uFEFF")) block = "\uFEFF" + block;
  if (last === lines.length && !source.endsWith("\n")) block = block.slice(0, -eol.length);
  return lines.slice(0, at).join("") + block + lines.slice(last).join("");
}
export function addView(source: string, name: string): string {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const at = lines.findIndex(line => keyOf(line) === "views");
  const item = (indent: number) => `${" ".repeat(indent)}- type: table${eol}${" ".repeat(indent + 2)}name: ${yamlString(name)}${eol}`;
  if (at < 0) return insertAt(lines, documentLines(lines)[1], `views:${eol}  - type: table${eol}    name: View${eol}` + item(2), eol);
  const header = emptied(lines[at]);
  if (header !== null) return lines.slice(0,at).join("") + `${header}${eol}  - type: table${eol}    name: View${eol}` + item(2) + lines.slice(at+1).join("");
  const scalars = blockLines(lines);
  let end = at + 1;
  while (end < lines.length && (scalars.has(end) || /^(?: +\S|-(?:\s|$))/.test(lines[end]) || !lines[end].trim() || lines[end].trimStart().startsWith("#"))) end++;
  const indent = /^ */.exec(lines.slice(at+1,end).find(line => DASH.test(line)) ?? "  ")![0].length;
  while (end > at + 1 && !scalars.has(end - 1) && (!lines[end-1].trim() || lines[end-1].trimStart().startsWith("#"))) end--;
  const prefix = lines.slice(0,end).join("");
  return prefix + (prefix.endsWith("\n") ? "" : eol) + item(indent) + lines.slice(end).join("");
}
