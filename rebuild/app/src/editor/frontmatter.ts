// A note's YAML frontmatter read as Obsidian's properties, and the edits the
// Properties block (properties.ts) makes to it. Grove reads the subset of
// YAML that properties use: one `key: value` per property, where the value
// is text, a number, true or false, a date, a date and time, or a list
// (`[a, b]` or `- a` lines). Anything else (nested maps, multi-line text,
// anchors, comments inside a value, numbers YAML readers disagree on such
// as `012` or `1e3`) is a property of unknown type: shown, never rewritten.
// A frontmatter Grove can't read line by line at all is shown as source.
// Each edit replaces only the lines of the property it changes, so the rest
// of the frontmatter stays exactly as written. A property's type can also
// be chosen (Obsidian's "Property type", kept per name for the vault): a
// value that doesn't fit it is shown as it is, as Obsidian does.
// Pure, free of the DOM; tested on its own.

import { StateField, type Text } from "@codemirror/state";

export type PropertyType = "text" | "list" | "number" | "checkbox" | "date" | "datetime" | "tags" | "aliases" | "unknown";

export interface Property {
  /** The key, unquoted. */
  key: string;
  type: PropertyType;
  /** Lists: their items. Checkbox: true/false. Everything else: its text (unknown: its YAML as written). */
  value: string | boolean | string[];
  /** Its lines: index of the key line among the frontmatter's lines, and how many lines it takes. */
  line: number;
  count: number;
}

export interface Frontmatter {
  /** The lines between the opening and closing `---`. */
  lines: string[];
  /** Where each of those lines starts in the note, and where the closing line starts and ends. */
  starts: number[];
  closeFrom: number;
  end: number;
  /** The properties, or null when the YAML is more than Grove can edit safely (shown as source). */
  props: Property[] | null;
}

/** Frontmatter longer than this many lines is left alone, as linksTags does. */
const MAX_LINES = 2000;

/** An indented rule can be part of a YAML block scalar. */
export function isFrontmatterFence(line: string): boolean {
  return line.trimEnd() === "---";
}

/**
 * The frontmatter's lines (and the 0-based line of its closing `---`): a
 * first line of `---`, up to the next `---`. Only those lines are read,
 * never a long note's body. A YAML `...` end line doesn't close it, as in
 * Obsidian (such a note has no frontmatter, so nothing in it is rewritten).
 */
export function splitFrontmatter(text: string | Iterable<string>, mode: "index" | "note" = "index"): { lines: string[]; close: number } | null {
  const out: string[] = [];
  let n = 0;
  for (const raw of typeof text === "string" ? linesOf(text) : text) {
    const line = raw.replace(/\r$/, "");
    // Only the index opener accepts leading whitespace and a BOM, as in Rust.
    const delimiter = n === 0 && mode === "index" ? line.trim() === "---" : isFrontmatterFence(line);
    if (n === 0 && !delimiter) return null;
    if (n > 0 && delimiter) return { lines: out, close: n };
    if (n > 0) out.push(line);
    if (++n > MAX_LINES) return null;
  }
  return null;
}

function* linesOf(text: string) {
  for (let at = 0; ; ) {
    const nl = text.indexOf("\n", at);
    yield nl < 0 ? text.slice(at) : text.slice(at, nl);
    if (nl < 0) return;
    at = nl + 1;
  }
}

/** The note's frontmatter, or null if it has none. */
export function readFrontmatter(doc: Text): Frontmatter | null {
  const split = splitFrontmatter(doc.iterLines(1, Math.min(doc.lines, MAX_LINES + 1) + 1), "note");
  if (!split) return null;
  const starts = split.lines.map((_, i) => doc.line(i + 2).from);
  const close = doc.line(split.close + 1);
  return { lines: split.lines, starts, closeFrom: close.from, end: close.to, props: readProperties(split.lines) };
}

/** The note's frontmatter, kept up to date cheaply: read again only when an edit touches it. */
export const frontmatterField = StateField.define<Frontmatter | null>({
  create: (state) => readFrontmatter(state.doc),
  update(fm, tr) {
    if (!tr.docChanged) return fm;
    // An edit below it moves nothing (the frontmatter starts the note).
    if (fm && !tr.changes.touchesRange(0, fm.end + 1)) return fm;
    // None yet: one can only start in the first lines.
    const doc = tr.startState.doc;
    if (!fm && !tr.changes.touchesRange(0, doc.line(Math.min(doc.lines, MAX_LINES + 1)).to)) return fm;
    // Typing at the start of the body touches it too: keep it if it is the same.
    const next = readFrontmatter(tr.state.doc);
    return fm && next && next.end === fm.end && next.lines.join("\n") === fm.lines.join("\n") ? fm : next;
  },
});

// ----- reading -----

const KEY_LINE = /^("(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^\s#\-?:,[\]{}&*!|>'"%@`][^:]*?)[ \t]*:(?:[ \t]+(.*?))?[ \t]*$/;
const ITEM_LINE = /^([ \t]*)-(?:[ \t]+(.*?))?[ \t]*$/;
/** A number every YAML reader reads the same way and a number field writes back as written. */
const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
/** Zeros an exponent may add to a number written out. */
const MAX_EXPONENT = 20;
/** Anything else YAML may read as a number (`012`, `1e3`, `.5`, `0x1F`, `+1`, `1_000`, `.inf`, `1:30`): read-only. */
const NUMBERISH = /^[-+]?(?:(?:\.\d+|\d[\d_]*(?:\.[\d_]*)?)(?:e[-+]?\d+)?|0[xob][\da-f_]+|\.(?:inf|nan)|\d[\d_]*(?::[0-5]?\d)+(?:\.[\d_]*)?)$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/;

/**
 * A number as a number field takes it (`1e5`, `.5`, `007`), as one every YAML reader reads the same way: `100000`, `0.5`,
 * `7`. Null for one that has no such form (`1e300`). Obsidian writes them this way too. Every digit is kept: through a
 * JavaScript number `9007199254740993e0` would lose its last one, and `1e-400` would be 0 (S1208 TI review r2).
 */
export function numberText(typed: string): string | null {
  const text = typed.trim();
  if (!text || NUMBER.test(text)) return text;
  const [, sign, whole = "", part = "", exp = "0"] = /^([-+]?)(\d*)(?:\.(\d*))?(?:e([-+]?\d+))?$/i.exec(text) ?? [];
  if (!(whole + part) || Math.abs(Number(exp)) > MAX_EXPONENT) return null;
  const digits = whole + part, point = whole.length + Number(exp);
  const before = digits.slice(0, Math.max(point, 0)).padEnd(point, "0").replace(/^0+(?=\d)/, "") || "0";
  const after = (point < 0 ? "0".repeat(-point) + digits : digits.slice(point)).replace(/0+$/, "");
  const n = before + (after && `.${after}`);
  return sign === "-" && n !== "0" ? `-${n}` : n;
}

type Scalar = { kind: "string" | "number" | "bool" | "null" | "date" | "datetime"; text: string };

/** One YAML scalar on one line, or null if it is anything more (a map, a block, an anchor, a comment). */
function scalar(raw: string): Scalar | null {
  const v = raw.trim();
  if (!v || v === "~" || /^null$/i.test(v)) return { kind: "null", text: "" };
  if (v.startsWith('"')) {
    if (!/^"(?:[^"\\]|\\.)*"$/.test(v)) return null;
    try {
      return { kind: "string", text: JSON.parse(v) as string };
    } catch {
      return null;
    }
  }
  if (v.startsWith("'")) return /^'(?:[^']|'')*'$/.test(v) ? { kind: "string", text: v.slice(1, -1).replace(/''/g, "'") } : null;
  if (/^[[\]{}&*!|>%@`#]/.test(v) || /:(\s|$)|\s#/.test(v)) return null;
  if (/^(true|false)$/i.test(v)) return { kind: "bool", text: v.toLowerCase() };
  if (NUMBER.test(v)) return { kind: "number", text: v };
  if (DATE.test(v)) return { kind: "date", text: v };
  if (DATETIME.test(v)) return { kind: "datetime", text: v };
  if (NUMBERISH.test(v)) return null;
  return { kind: "string", text: v };
}

/** `[a, "b, c"]` on one line: its items as written, or null when it is not one. */
function flowItems(v: string): string[] | null {
  if (!/^\[.*\]$/.test(v)) return null;
  const body = v.slice(1, -1);
  if (!body.trim()) return [];
  const items: string[] = [];
  let item = "";
  let quote = "";
  for (const ch of body) {
    if (quote) {
      item += ch;
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      item += ch;
      quote = ch;
    } else if (ch === ",") {
      items.push(item);
      item = "";
    } else item += ch;
  }
  if (quote) return null;
  items.push(item);
  return items;
}

/** The items of a list on one line, or null if any is more than a scalar. */
function flowList(v: string): string[] | null {
  const items = flowItems(v);
  if (!items) return null;
  const out: string[] = [];
  for (const raw of items) {
    const s = scalar(raw);
    if (!s) return null;
    if (s.kind !== "null") out.push(s.text);
  }
  return out;
}

/** The type Obsidian gives a key whatever its value. */
const KEY_TYPES: Record<string, PropertyType> = { tags: "tags", aliases: "aliases", cssclasses: "list" };
/** A key's fixed type (tags, aliases, cssclasses), which the "Property type" menu can't change. */
export const fixedType = (key: string): PropertyType | undefined => KEY_TYPES[key.toLowerCase()];

function property(key: string, inline: string | undefined, rest: string[], line: number): Property {
  const count = 1 + rest.length;
  const unknown = (): Property => ({ key, type: "unknown", value: [inline ?? "", ...rest].join("\n").trim(), line, count });
  const keyType = KEY_TYPES[key.toLowerCase()];
  let items: string[] | null = null;
  let single: Scalar | null = null;
  const body = rest.filter((l) => l.trim());
  if (inline !== undefined && inline !== "") {
    if (body.length) return unknown();
    items = flowList(inline);
    if (!items) {
      single = scalar(inline);
      if (!single) return unknown();
    }
  } else if (body.length) {
    const first = ITEM_LINE.exec(body[0]);
    if (!first) return unknown();
    items = [];
    for (const l of body) {
      const m = ITEM_LINE.exec(l);
      if (!m || m[1] !== first[1]) return unknown();
      const s = scalar(m[2] ?? "");
      if (!s) return unknown();
      if (s.kind !== "null") items.push(s.text);
    }
  } else single = { kind: "null", text: "" };

  if (keyType) {
    if (!items) {
      const text = single!.text;
      // A plain value: tags split at commas and spaces (Obsidian's reading), an alias stays whole.
      items = !text ? [] : keyType === "tags" ? text.split(/[,\s]+/).filter(Boolean) : [text];
    }
    return { key, type: keyType, value: items, line, count };
  }
  if (items) return { key, type: "list", value: items, line, count };
  const s = single!;
  const type: PropertyType = s.kind === "bool" ? "checkbox" : s.kind === "number" ? "number" : s.kind === "date" ? "date" : s.kind === "datetime" ? "datetime" : "text";
  return { key, type, value: s.kind === "bool" ? s.text === "true" : s.text, line, count };
}

/** A YAML comment on a line (outside quotes): an edit would lose it. */
const hasComment = (line: string) => /(^|\s)#/.test(line.replace(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'/g, '""'));

/** The properties in a frontmatter's lines, or null if a line isn't one Grove can place. */
export function readProperties(lines: readonly string[]): Property[] | null {
  const props: Property[] = [];
  const keys = new Set<string>();
  const continues = (j: number) => /^[ \t]/.test(lines[j]) || /^-([ \t]|$)/.test(lines[j]);
  let i = 0;
  while (i < lines.length) {
    // Blank lines and comments between properties belong to none: never touched.
    if (!lines[i].trim() || lines[i].startsWith("#")) {
      i++;
      continue;
    }
    const m = KEY_LINE.exec(lines[i]);
    const key = m && unquoteKey(m[1]);
    // A name given twice (in any case) is ambiguous YAML: the block stays read-only, as Source.
    if (!m || key === null || keys.has(key.toLowerCase())) return null;
    keys.add(key.toLowerCase());
    // The lines under the key: indented ones, `- item` ones, and blank ones between those.
    let j = i + 1;
    for (let k = j; k < lines.length; k++) {
      if (!lines[k].trim()) continue;
      if (!continues(k)) break;
      j = k + 1;
    }
    const rest = lines.slice(i + 1, j);
    props.push(
      (m[2] && hasComment(m[2])) || rest.some(hasComment)
        ? { key, type: "unknown", value: [m[2] ?? "", ...rest].join("\n").trim(), line: i, count: j - i }
        : property(key, m[2], rest, i),
    );
    i = j;
  }
  return props;
}

function unquoteKey(raw: string): string | null {
  if (raw.startsWith('"')) {
    try {
      return JSON.parse(raw) as string;
    } catch {
      return null;
    }
  }
  return raw.startsWith("'") ? raw.slice(1, -1).replace(/''/g, "'") : raw.trim();
}

// ----- types -----

/** The types the "Property type" menu offers, in its order (Obsidian 1.14.4). */
export const CHOOSABLE_TYPES: PropertyType[] = ["checkbox", "date", "datetime", "list", "number", "text"];

/** Types as Obsidian names them in its types.json, and in "Display as ...?". */
export const STORED_TYPES: Record<PropertyType, string> = {
  text: "text",
  list: "multitext",
  number: "number",
  checkbox: "checkbox",
  date: "date",
  datetime: "datetime",
  tags: "tags",
  aliases: "aliases",
  unknown: "unknown",
};

/** Two names for one property: Obsidian's names ignore case, and `readProperties` refuses a note with both. */
export const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const isText = (p: Property) => p.type === "text" || p.type === "date" || p.type === "datetime";

/**
 * Whether a value can be shown as `type` as it is (Obsidian's rules, as
 * observed): any text as text, a date as a date or a date and time, any
 * text or list as a list; an empty value as anything. Numbers, checkboxes
 * and lists fit only their own type.
 */
export function fits(p: Property, type: PropertyType): boolean {
  if (p.type === type || (p.type === "text" && p.value === "")) return true;
  if (type === "text") return isText(p);
  if (type === "date" || type === "datetime") return isText(p) && (DATE.test(p.value as string) || DATETIME.test(p.value as string));
  if (type === "list") return isText(p) || p.type === "tags" || p.type === "aliases";
  return false;
}

/**
 * The value shown as `type`: as it is when it fits, otherwise adapted as
 * Obsidian's "Display as ...?" Update does (a list's items joined by commas
 * as text, text that isn't a number as an empty number, anything but `true`
 * as an unticked checkbox). Shown only: it is written when it is edited.
 */
export function asType(p: Property, type: PropertyType): Property["value"] {
  const v = p.value;
  if (p.type === type) return v;
  const text = Array.isArray(v) ? v.join(",") : String(v);
  switch (type) {
    case "checkbox":
      return text === "true";
    case "number":
      return NUMBER.test(text) ? text : "";
    case "date":
      return DATE.test(text.slice(0, 10)) ? text.slice(0, 10) : "";
    case "datetime":
      return DATETIME.test(text) ? text : DATE.test(text) ? `${text}T00:00` : "";
    case "list":
    case "tags":
    case "aliases":
      return Array.isArray(v) ? v : text ? [text] : [];
    default:
      return text;
  }
}

// ----- writing -----

/** A string as a YAML scalar: plain when that reads back as the same text, double-quoted otherwise. */
export function yamlString(s: string): string {
  if (s === "") return '""';
  const plain =
    s === s.trim() &&
    !/[\n\r\t]/.test(s) &&
    !/^[-?:,[\]{}#&*!|>'"%@`]/.test(s) &&
    !/:(\s|$)|\s#/.test(s) &&
    scalar(s)?.kind === "string";
  return plain ? s : JSON.stringify(s);
}

/** A key as YAML: plain when that reads back as the same key, double-quoted otherwise. */
const yamlKey = (key: string) => (/^[^\s#\-?:,[\]{}&*!|>'"%@`][^:]*$/.test(key) && key === key.trim() && !/\s#/.test(key) ? key : JSON.stringify(key));

/** A property's lines as Grove writes them (Obsidian's style: lists as `  - item` lines). */
export function formatProperty(key: string, type: PropertyType, value: Property["value"], item: (text: string, i: number) => string = yamlString): string {
  const k = yamlKey(key);
  if (Array.isArray(value)) return value.length ? [`${k}:`, ...value.map((v, i) => `  - ${item(v, i)}`)].join("\n") : `${k}: []`;
  if (typeof value === "boolean") return `${k}: ${value}`;
  if (value === "") return `${k}:`;
  // Numbers, dates and times are written as typed (the inputs only produce valid ones).
  const raw = type === "number" || type === "date" || type === "datetime";
  return `${k}: ${raw ? value : yamlString(value)}`;
}

export interface Change {
  from: number;
  to: number;
  insert: string;
}

const lastLineEnd = (fm: Frontmatter, p: Property) => fm.starts[p.line + p.count - 1] + fm.lines[p.line + p.count - 1].length;
/** The key as written on a property's line (quoted or not). */
const writtenKey = (fm: Frontmatter, p: Property) => KEY_LINE.exec(fm.lines[p.line])![1];

/** What is written after a property's name, on its line. */
const inlineOf = (fm: Frontmatter, p: Property) => KEY_LINE.exec(fm.lines[p.line])?.[2];
/** Where a line's value starts in the note: both line patterns end in it, and in spaces. */
const valueStart = (fm: Frontmatter, line: number, value: string) => fm.starts[line] + fm.lines[line].replace(/[ \t]+$/, "").length - value.length;

/** A property's scalars as written, in order, and where each starts in the note: a list's items, or its one value. */
function written(fm: Frontmatter, p: Property): { raw: string; from: number }[] {
  const inline = inlineOf(fm, p);
  const out: { raw: string; from: number }[] = [];
  if (inline) {
    let from = valueStart(fm, p.line, inline);
    const items = flowItems(inline);
    if (!items) return [{ raw: inline, from }];
    for (const raw of items) {
      from++; // the "[" or "," before it
      out.push({ raw: raw.trim(), from: from + raw.length - raw.trimStart().length });
      from += raw.length;
    }
    return out;
  }
  for (let line = p.line + 1; line < p.line + p.count; line++) {
    if (!fm.lines[line].trim()) continue;
    const raw = ITEM_LINE.exec(fm.lines[line])?.[2] ?? "";
    out.push({ raw, from: valueStart(fm, line, raw) });
  }
  return out;
}

/**
 * The texts a property's values are shown as, in order, and where each one's own characters start in the note. Null
 * when it is written otherwise there (an escape in quotes): its characters then have no place of their own.
 */
export function shownTexts(fm: Frontmatter, p: Property): { text: string; from: number | null }[] {
  const inline = inlineOf(fm, p);
  if (p.type === "unknown") {
    // Its YAML as one text, from the first character after the name.
    const text = p.value as string;
    const line = inline ? p.line : fm.lines.findIndex((l, i) => i > p.line && !!l.trim());
    const from = inline ? valueStart(fm, line, inline) : fm.starts[line] + fm.lines[line].search(/\S/);
    return [{ text, from: fm.lines.slice(line, p.line + p.count).join("\n").startsWith(text, from - fm.starts[line]) ? from : null }];
  }
  // `tags: a, b` is one value and two tags.
  const split = p.type === "tags" && !!inline && !flowItems(inline);
  return written(fm, p).flatMap(({ raw, from }) => {
    const s = scalar(raw);
    if (!s || s.kind === "null") return [];
    const at = raw === s.text ? from : raw.slice(1, -1) === s.text ? from + 1 : null;
    if (!split) return [{ text: s.text, from: at }];
    return [...s.text.matchAll(/[^,\s]+/g)].map((m) => ({ text: m[0], from: at === null ? null : at + m.index }));
  });
}

/** For an edited list, which item of the list it was made from each of its items is (-1: a new one). */
const cameFrom = new WeakMap<readonly string[], number[]>();

function edited(items: string[], from: number[]): string[] {
  cameFrom.set(items, from);
  return items;
}
/** `items` without item `i`. The others are remembered as the same items, not only the same text: `[1, "1"]` shows two alike. */
export const withoutItem = (items: readonly string[], i: number) => edited(items.toSpliced(i, 1), items.map((_, k) => k).toSpliced(i, 1));
/** `items` with item `i` written anew, as text. The others are remembered as the same items. */
export const withItemAt = (items: readonly string[], i: number, text: string) => edited(items.with(i, text), items.map((_, k) => (k === i ? -1 : k)));
/** `items` with a new item, text, at the end. */
export const withItem = (items: readonly string[], text: string) => edited([...items, text], [...items.map((_, k) => k), -1]);

/**
 * How each item of a list's new `value` is written: an item it had already as it was (a number, date or true/false
 * stays one, as in Obsidian), a new one as text. Without a record of which is which, or when the note's list is no
 * longer the one it was made from, items with the same text are taken in order.
 */
function itemWriter(fm: Frontmatter, p: Property, value: readonly string[]): (text: string, i: number) => string {
  const own = written(fm, p).map((w) => ({ ...w, s: scalar(w.raw) })).filter(({ s }) => s?.kind !== "null");
  let from = cameFrom.get(value);
  if (!from || value.some((text, i) => from![i] >= 0 && own[from![i]]?.s?.text !== text)) {
    const used = new Set<number>();
    from = value.map((text) => {
      const k = own.findIndex(({ s }, i) => !used.has(i) && s?.text === text);
      if (k >= 0) used.add(k);
      return k;
    });
  }
  return (text, i) => {
    const old = own[from[i]];
    return old?.s && old.s.kind !== "string" ? old.raw : yamlString(text);
  };
}

/**
 * How a list's items are written by an edit that has only their texts (editor/propertyEdit.ts: a Kanban move, a
 * template's properties merged in), given the property's `lines` as they are: an item it had already as it was, so a
 * number, date or true/false stays one. A new one is text, unless every item there is of one such kind and it is
 * too: `[1, 2]` moved to a column `1, 3` stays numbers. Null: write the item as text. Rust's twin: props::typed_items.
 */
export function typedItems(lines: string, value: readonly string[]): (string | null)[] {
  const [first, ...rest] = lines.split("\n");
  const inline = KEY_LINE.exec(first)?.[2];
  const raws = inline ? (flowItems(inline) ?? [inline]) : rest.filter((l) => l.trim()).map((l) => ITEM_LINE.exec(l)?.[2] ?? "");
  const own = raws.map((raw) => ({ raw: raw.trim(), s: scalar(raw) })).filter(({ s }) => s && s.kind !== "null");
  const kind = own[0]?.s!.kind;
  const alike = kind !== "string" && own.every(({ s }) => s!.kind === kind) ? kind : null;
  const used = new Set<number>();
  return value.map((text) => {
    const k = own.findIndex(({ s }, i) => !used.has(i) && s!.text === text);
    if (k < 0) return alike && scalar(text)?.kind === alike ? text : null;
    used.add(k);
    return own[k].s!.kind === "string" ? null : own[k].raw;
  });
}

/** Set a property's value (written as `type`): its lines are replaced, the key kept as written. */
export function setValue(fm: Frontmatter, p: Property, value: Property["value"], type = p.type): Change {
  const lines = formatProperty(p.key, type, value, Array.isArray(value) ? itemWriter(fm, p, value) : undefined);
  const insert = writtenKey(fm, p) + lines.slice(lines.indexOf(":", yamlKey(p.key).length));
  return { from: fm.starts[p.line], to: lastLineEnd(fm, p), insert };
}

/** Rename a property: only its key changes. */
export function renameKey(fm: Frontmatter, p: Property, key: string): Change {
  const from = fm.starts[p.line];
  return { from, to: from + writtenKey(fm, p).length, insert: yamlKey(key) };
}

/** Remove a property and its lines. */
export function removeProperty(fm: Frontmatter, p: Property): Change {
  const next = p.line + p.count;
  return { from: fm.starts[p.line], to: next < fm.lines.length ? fm.starts[next] : fm.closeFrom, insert: "" };
}

/** How many blank lines follow line `end` (excluded) in `lines`. */
function blanksAt(lines: readonly string[], end: number): number {
  let n = 0;
  while (end + n < lines.length && !lines[end + n].trim()) n++;
  return n;
}
/** Whether the blank lines after a property are part of its value: a block of text with `|+` or `>+` keeps them. */
const keepsBlanks = (lines: readonly string[], p: Property) => lines.slice(p.line, p.line + p.count).some((l) => /(^|[\s:-])[|>]\d?\+\d?\s*(#.*)?$/.test(l));
/** The names a property's YAML gives a value (`&name`) and takes one from (`*name`). Text that only looks like one counts too. */
function anchorsOf(lines: readonly string[], p: Property) {
  const all = [...lines.slice(p.line, p.line + p.count).join("\n").matchAll(/(?:^|[\s,[{:-])([&*])([^\s,[\]{}]+)/g)];
  const names = (mark: string) => new Set(all.filter((m) => m[1] === mark).map((m) => m[2]));
  return { given: names("&"), used: names("*") };
}

/**
 * Move a property to just before `before` (null: after the last one), as dragging its row does. Only its own lines move:
 * blank lines and comments between properties stay where they are. Null when it is there already. A text when the move
 * would change what the YAML says, and why: `*name` reads the `&name` above it, and a `|+` text ends with its blank lines.
 */
export function moveProperty(fm: Frontmatter, p: Property, before: Property | null): Change | string | null {
  const props = fm.props ?? [], { lines } = fm, at = props.indexOf(p), last = props[props.length - 1];
  if (at < 0 || before === p || before === (props[at + 1] ?? null)) return null;
  const endOf = (q: Property) => q.line + q.count + (keepsBlanks(lines, q) ? blanksAt(lines, q.line + q.count) : 0);
  const own = lines.slice(p.line, endOf(p));
  const to = before ? before.line : endOf(last), up = to <= p.line;
  const mine = anchorsOf(lines, p);
  for (const q of props) {
    if (q === p || (up ? q.line < to || q.line > p.line : q.line < p.line || q.line >= to)) continue;
    const its = anchorsOf(lines, q);
    if ([...mine.given].some((n) => its.used.has(n) || its.given.has(n)) || [...mine.used].some((n) => its.given.has(n)))
      return `“${p.key}” and “${q.key}” share a YAML anchor, so their order can't change.`;
  }
  const [first, end] = up ? [to, endOf(p)] : [p.line, to];
  const moved = up ? [...own, ...lines.slice(to, p.line)] : [...lines.slice(endOf(p), to), ...own];
  const after = [...lines.slice(0, first), ...moved, ...lines.slice(end)];
  for (const q of props) {
    if (!keepsBlanks(lines, q)) continue;
    const now = readProperties(after)?.find((r) => r.key === q.key);
    if (!now || blanksAt(after, now.line + now.count) !== blanksAt(lines, q.line + q.count)) return `“${q.key}” keeps the blank lines after its text, so this move would change it.`;
  }
  return { from: fm.starts[first], to: fm.starts[end - 1] + lines[end - 1].length, insert: moved.join("\n") };
}

/**
 * All properties' Rename (`to`) or Delete property (null) in one note: the
 * change, or null when the note has no such property it can read line by
 * line, or (renaming) already has one called `to`.
 */
export function rewriteProperty(doc: Text, key: string, to: string | null): Change | null {
  const fm = readFrontmatter(doc);
  const p = fm?.props?.find((q) => q.key === key);
  if (!fm || !p || (to !== null && fm.props!.some((q) => q !== p && sameName(q.key, to)))) return null;
  return to === null ? removeProperty(fm, p) : renameKey(fm, p, to);
}

/** Add a property at the end of the frontmatter (a new frontmatter if the note has none). */
export function addProperty(fm: Frontmatter | null, key: string, type: PropertyType = "text", value: Property["value"] = ""): Change {
  return addLines(fm, formatProperty(key, type, value));
}

/** Add lines of YAML (pasted properties) at the end of the frontmatter, or as a new one. */
export function addLines(fm: Frontmatter | null, lines: string): Change {
  return fm ? { from: fm.closeFrom, to: fm.closeFrom, insert: `${lines}\n` } : { from: 0, to: 0, insert: `---\n${lines}\n---\n` };
}

/** Replace a property's lines with lines of YAML (a pasted property of the same name). */
export const replaceLines = (fm: Frontmatter, p: Property, lines: string): Change => ({ from: fm.starts[p.line], to: lastLineEnd(fm, p), insert: lines });

/**
 * "Add alias" where the Properties block isn't shown: a blank list item, with
 * the caret after `  - `. Null when the frontmatter can't be edited safely.
 */
export function aliasEdit(doc: Text): (Change & { caret: number }) | null {
  const fm = readFrontmatter(doc);
  if (fm && !fm.props) return null;
  const existing = fm?.props?.find((p) => sameName(p.key, "aliases"));
  if (existing && fm) {
    if (!Array.isArray(existing.value)) return null;
    const start = fm.starts[existing.line];
    const last = existing.line + existing.count - 1;
    const end = fm.starts[last] + fm.lines[last].length;
    const body = fm.lines.slice(existing.line + 1, last + 1);
    const block = existing.count > 1 && body.every((l) => /^ *- /.test(l) || !l.trim());
    if (block) {
      const insert = "\n  - ";
      return { from: end, to: end, insert, caret: end + insert.length };
    }
    const items = existing.value.filter((v) => v !== "");
    const insert = [`${writtenKey(fm, existing)}:`, ...items.map((v) => `  - ${yamlString(v)}`), "  - "].join("\n");
    return { from: start, to: end, insert, caret: start + insert.length };
  }
  const lines = "aliases:\n  - ";
  if (!fm) {
    const insert = `---\n${lines}\n---\n`;
    return { from: 0, to: 0, insert, caret: 4 + lines.length };
  }
  return { from: fm.closeFrom, to: fm.closeFrom, insert: `${lines}\n`, caret: fm.closeFrom + lines.length };
}
