// Obsidian's search syntax, for the search view, the graph's filter and
// colour groups, and embedded ```query blocks. As observed in Obsidian 1.14.4:
//   alpha beta         both words, anywhere in the note (or its name)
//   "star wars"        that phrase
//   -alpha             notes without it (any term or group can be negated)
//   alpha OR beta      either; ( ) groups
//   file:road          the file name contains it
//   path:"Projects/A"  the path contains it ("Search in folder" fills it in)
//   tag:#idea          tagged #idea or #idea/anything
//   line:(a b)         both on one line
//   content:alpha      in the text only, not the name
//   section:(a b)      both somewhere in one heading's section
//   block:(a b)        both somewhere in one block
//   task:a             a task (any checkbox) whose text matches
//   task-todo: / task-done:   an open task, or one checked with x
//   /pattern/flags     a regular expression (flags i m s; g y d ignored)
//   match-case: / ignore-case:  the next word, group, or operator
//   [status]           has the property; [status:draft] its value contains
//                      it ([status:draft OR done] either)
// Matching is case-insensitive, unless the search view's "Match case" is on
// or a term carries match-case: (tags and property names never are).
// `sensitive` is stored only when it differs from that global switch, so a
// query parsed the old way still serializes to the same tree.
// The query is parsed once; what the notes contain is handed in as facts.

import { fileName, isUnder, noteName } from "../paths";
import { compileBounded, type BoundedRegex } from "./boundedRegex";
import type { Span } from "./mentions";
import { blockRegions, sectionRegions, taskMark, type Region } from "./searchRegions";

export type Field = "any" | "content" | "file" | "path" | "tag";

export type Query =
  | { op: "and" | "or"; parts: Query[] }
  | { op: "not"; part: Query }
  /**
   * A word or phrase, folded unless `sensitive`, looked for in `field`. `quoted` is stored only where it tells
   * text from a comparison: `[status:">2"]` looks for the text, `[status:>2]` compares.
   */
  | { op: "term"; text: string; field: Field; sensitive?: boolean; quoted?: boolean }
  /** Every part of `part` on one line, in one section, or in one block. */
  | { op: "line" | "section" | "block"; part: Query }
  /** A task of `kind`. A null `part` matches every task of that kind. */
  | { op: "task"; kind: "any" | "todo" | "done"; part: Query | null }
  /** A regular expression. Case lives in `flags` (`i` is added when the term is insensitive). */
  | { op: "regex"; source: string; flags: string; field: Field }
  /** A property by name; `value`, if given, must match one of its values. */
  | { op: "prop"; key: string; value: Query | null };

const FIELDS = new Set(["file", "path", "tag", "line", "content"]);
const FLAG_CHARS = "dgimsuvy";
/** Characters that make `/.../` a real pattern. Without one, `path:/Projects/` stays a path word. */
const META = /[\\^$.|?*+()[\]{}]/;
const MAX_REGEX = 64;
const MAX_PATTERN = 1024;

/** Deeper than this many `(`, negating `-`, or `[property]` is nothing to search for. Rust would overflow its stack. */
const QUERY_DEPTH = 64;

/** The query, or null when there is nothing to search for. */
export function parseQuery(input: string, matchCase = false): Query | null {
  let at = 0;
  let depth = 0;
  let tooDeep = false;
  const fold = (text: string, sensitive: boolean) => (sensitive ? text : text.toLowerCase());
  const enter = () => {
    if (depth >= QUERY_DEPTH) {
      tooDeep = true;
      return false;
    }
    depth++;
    return true;
  };
  const leave = () => {
    depth--;
  };
  /** Inside [property:...], where "]" ends a word. */
  let inProperty = false;
  const peek = () => input[at];
  const space = () => {
    while (at < input.length && /\s/.test(input[at])) at++;
  };
  // A quoted phrase or a bare word (which ends at a space or a closing bracket).
  const word = (): string => {
    if (peek() === '"') {
      const end = input.indexOf('"', at + 1);
      const text = input.slice(at + 1, end < 0 ? input.length : end);
      at = end < 0 ? input.length : end + 1;
      return text;
    }
    const start = at;
    while (at < input.length && !/[\s()]/.test(input[at]) && !(inProperty && input[at] === "]")) at++;
    return input.slice(start, at);
  };
  /** A finished `/pattern/flags` token, or null when this word is not one. Does not consume. */
  const lookRegex = (): { source: string; flags: string; end: number } | null => {
    if (peek() !== "/") return null;
    let i = at + 1;
    let source = "";
    while (i < input.length) {
      const c = input[i];
      if (c === "\n" || c === "\r") return null;
      if (c === "\\") {
        const n = input[i + 1];
        if (n === undefined) {
          source += "\\";
          i++;
          break;
        }
        source += n === "/" ? "/" : `\\${n}`;
        i += 2;
        continue;
      }
      if (c === "/") break;
      source += c;
      i++;
    }
    if (input[i] !== "/") return null;
    i++;
    let flags = "";
    while (i < input.length && FLAG_CHARS.includes(input[i])) {
      flags += input[i];
      i++;
    }
    const next = input[i];
    const boundary = next === undefined || /\s/.test(next) || next === ")" || (inProperty && next === "]");
    if (!boundary) return null;
    return { source, flags, end: i };
  };
  const group = (stop: string, field: Field, sensitive: boolean): Query | null => {
    const parts: Query[][] = [[]];
    for (space(); at < input.length && peek() !== stop; space()) {
      const q = unary(field, sensitive);
      if (q === "OR") parts.push([]);
      else if (q) parts[parts.length - 1].push(q);
    }
    if (peek() === stop) at++;
    const ors = parts.map(all).filter((q): q is Query => !!q);
    return ors.length > 1 ? { op: "or", parts: ors } : (ors[0] ?? null);
  };
  const unary = (field: Field, sensitive: boolean): Query | "OR" | null => {
    if (peek() === ")" || (inProperty && peek() === "]")) {
      at++; // a stray closing bracket
      return null;
    }
    if (input.startsWith("OR", at) && /^[\s)]|^$/.test(input.slice(at + 2, at + 3))) {
      at += 2;
      return "OR";
    }
    if (peek() === "-" && at + 1 < input.length && !/\s/.test(input[at + 1])) {
      at++;
      if (!enter()) return null;
      const q = unary(field, sensitive);
      leave();
      return q && q !== "OR" ? { op: "not", part: q } : null;
    }
    if (peek() === "(") {
      at++;
      if (!enter()) return null;
      const q = group(")", field, sensitive);
      leave();
      return q;
    }
    if (peek() === "[" && input[at + 1] !== "[") {
      if (!enter()) {
        at++; // the '[' , or the group loop would see it again
        return null;
      }
      const q = property(sensitive);
      leave();
      return q;
    }
    const op = /^([a-z]+(?:-[a-z]+)*):/i.exec(input.slice(at));
    if (op) {
      const name = op[1].toLowerCase();
      if (name === "match-case" || name === "ignore-case") {
        // A run of case prefixes is one override: the innermost flag wins.
        // Recursing once per prefix throws on a long chain.
        let next = sensitive;
        while (true) {
          const again = /^([a-z]+(?:-[a-z]+)*):/i.exec(input.slice(at));
          if (!again) break;
          const which = again[1].toLowerCase();
          if (which !== "match-case" && which !== "ignore-case") break;
          at += again[0].length;
          space();
          next = which === "match-case";
        }
        return unary(field, next);
      }
      const task = name === "task" ? "any" : name === "task-todo" ? "todo" : name === "task-done" ? "done" : null;
      if (FIELDS.has(name) || name === "section" || name === "block" || task) {
        at += op[0].length;
        let inner: Query | null;
        if (peek() === "(") {
          at++;
          if (!enter()) inner = null;
          else {
            inner = group(")", "any", sensitive);
            leave();
          }
        } else {
          const rx = lookRegex();
          // `path:/Projects/` has no metacharacter and no flags, so it stays the path word it always was.
          if (rx && !(name === "path" && rx.flags === "" && !META.test(rx.source))) {
            at = rx.end;
            inner = regexTerm(rx.source, rx.flags, "any", sensitive);
          } else inner = wordTerm("any", sensitive);
        }
        if (task) return { op: "task", kind: task, part: inner };
        if (!inner) return null;
        if (name === "line" || name === "section" || name === "block") return { op: name, part: inner };
        return scoped(inner, name as Field, sensitive);
      }
    }
    const rx = lookRegex();
    if (rx) {
      at = rx.end;
      return regexTerm(rx.source, rx.flags, field, sensitive);
    }
    return wordTerm(field, sensitive);
  };
  const wordTerm = (field: Field, sensitive: boolean) => {
    const quoted = peek() === '"';
    return term(fold(word(), sensitive), field, sensitive, quoted);
  };
  const property = (sensitive: boolean): Query | null => {
    at++; // [
    let key = "";
    if (peek() === '"') key = word();
    else while (at < input.length && !/[:\]]/.test(peek())) key += input[at++];
    let value: Query | null = null;
    if (peek() === ":") {
      at++;
      inProperty = true;
      value = group("]", "any", sensitive);
      inProperty = false;
    } else if (peek() === "]") at++;
    key = key.trim();
    return key ? { op: "prop", key: key.toLowerCase(), value } : null;
  };
  const term = (text: string, field: Field, sensitive: boolean, quoted = false): Query | null => {
    const t = text.trim();
    if (!t) return null;
    const value = field === "tag" ? t.toLowerCase().replace(/^#/, "") : field === "path" ? t.replace(/^\/+|\/+$/g, "") : t;
    // Tags are always folded. Omit the flag when it matches the global switch so old trees stay identical.
    const out: Query = { op: "term", text: value, field };
    if (field !== "tag" && sensitive !== matchCase) out.sensitive = sensitive;
    if (quoted && /^[<>]/.test(value)) out.quoted = true;
    return out;
  };
  /** `file:(a OR b)`: the operator's field given to every term inside. */
  const scoped = (q: Query, field: Field, sensitive: boolean): Query | null => {
    switch (q.op) {
      case "term":
        return term(q.text, field, q.sensitive ?? sensitive, q.quoted);
      case "regex":
        return { op: "regex", source: q.source, flags: q.flags, field };
      case "not": {
        const part = scoped(q.part, field, sensitive);
        return part ? { op: "not", part } : null;
      }
      case "and":
      case "or":
        return { op: q.op, parts: q.parts.map((p) => scoped(p, field, sensitive)).filter((p): p is Query => !!p) };
      default:
        return q;
    }
  };
  const regexTerm = (source: string, flags: string, field: Field, sensitive: boolean): Query => {
    let next = flags;
    if (!sensitive && !next.includes("i")) next += "i";
    return { op: "regex", source, flags: next, field };
  };
  const parsed = group("\u0000", "any", matchCase);
  return tooDeep ? null : parsed;
}

const all = (parts: Query[]): Query | null => (parts.length > 1 ? { op: "and", parts } : (parts[0] ?? null));

type Leaf = Extract<Query, { op: "term" | "prop" | "line" | "section" | "block" | "task" | "regex" }>;
/**
 * A section, block or task group. Typed with the shared line/section/block
 * member (TypeScript does not narrow a member whose `op` is a union), so the
 * task reads below are narrowed by hand.
 */
type TaskQuery = Extract<Query, { op: "task" }>;
type Scoped = TaskQuery | Extract<Query, { op: "line" | "section" | "block" }>;

/** The terms, properties and groups in a query, depth first, each with whether it sits under a "-". */
function* leaves(q: Query | null, negated = false): Generator<[Leaf, boolean]> {
  if (!q) return;
  if (q.op === "and" || q.op === "or") for (const p of q.parts) yield* leaves(p, negated);
  else if (q.op === "not") yield* leaves(q.part, !negated);
  else yield [q as Leaf, negated];
}

/** What a term is looked for as in the text (a tag as "#tag"); null for file: and path:, which aren't. */
const textOf = (q: { text: string; field: Field }) => (q.field === "file" || q.field === "path" ? null : q.field === "tag" ? `#${q.text}` : q.text);

/** The words and phrases the backend's search must be asked for (each once), for matching and for showing lines. */
export function termsOf(q: Query | null, out = new Set<string>()): Set<string> {
  for (const [l] of leaves(q)) {
    if (l.op === "line" || l.op === "section" || l.op === "block") termsOf(l.part, out);
    else if (l.op === "task") termsOf(l.part, out);
    else if (l.op === "term" && textOf(l)) out.add(textOf(l)!);
  }
  return out;
}

/** Whether the query needs to know: the notes' tags, their properties. A tag or property inside a group counts. */
export function needs(q: Query | null): { tags: boolean; props: boolean } {
  const out = { tags: false, props: false };
  const visit = (node: Query | null) => {
    if (!node) return;
    if (node.op === "and" || node.op === "or") for (const p of node.parts) visit(p);
    else if (node.op === "not" || node.op === "line" || node.op === "section" || node.op === "block") visit(node.part);
    else if (node.op === "task") visit(node.part);
    else if (node.op === "prop") {
      out.props = true;
      visit(node.value);
    } else if (node.op === "term" && node.field === "tag") out.tags = true;
    else if (node.op === "regex" && node.field === "tag") out.tags = true;
  };
  visit(q);
  return out;
}

/**
 * True when a graph filter cannot be decided from the file name alone.
 * `line:` always qualifies: `line:(file:a)` has no text term, and the local
 * facts have no line text. A file or path regular expression qualifies too:
 * matching it here would run JavaScript's backtracking engine.
 */
export function needsIndex(q: Query | null): boolean {
  if (!q) return false;
  switch (q.op) {
    case "and":
    case "or":
      return q.parts.some((p) => needsIndex(p));
    case "not":
      return needsIndex(q.part);
    case "prop":
      return needsIndex(q.value);
    case "line":
    case "section":
    case "block":
    case "task":
      return true;
    case "regex":
      return true;
    case "term":
      return false;
  }
}

/** Lookaround, named groups, and backreferences. The linear matcher cannot run them. */
export function unsupportedRegex(source: string): boolean {
  let inClass = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "\\") {
      const n = source[i + 1];
      if (!inClass && n && (/[1-9]/.test(n) || n === "k")) return true;
      if (n) i++;
      continue;
    }
    if (c === "[" && !inClass) {
      inClass = true;
      continue;
    }
    if (c === "]" && inClass) {
      inClass = false;
      continue;
    }
    if (!inClass && (source.startsWith("(?=", i) || source.startsWith("(?!", i) || source.startsWith("(?<", i) || source.startsWith("(?P=", i))) {
      return true;
    }
  }
  return false;
}

const REGEX_NOTICE = "This regular expression uses syntax Grove cannot run.";
const REGEX_BROKEN = "This regular expression is not valid.";

/**
 * Not a pattern at all, such as `/[/`: a class or group left open, a `)` too many, or a repeat of nothing. Read here
 * as the matcher reads it (search.rs `compile_regex`, whose test has the same patterns): JavaScript refuses some that
 * run, such as `/(?i)alpha/`. Other mistakes only find nothing.
 */
function brokenRegex(source: string, flags: string): boolean {
  // Spaces and "#" mean something else after (?x).
  if (/\(\?[a-zA-Z]*x/.test(source)) return false;
  let groups = 0;
  let classes = 0;
  let empty = true;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "\\") i++;
    else if (c === "[" && (!classes || flags.includes("u"))) {
      classes++;
      if (source[i + 1] === "^") i++;
      if (source[i + 1] === "]") i++; // the first is itself
    } else if (classes) {
      if (c === "]") classes--;
    } else if (c === "(") {
      groups++;
      if (source.startsWith("?:", i + 1)) i += 2;
      else if (source[i + 1] === "?") i++; // (?i), (?P<name>
      empty = true;
      continue;
    } else if (c === "|") {
      empty = true;
      continue;
    } else if (c === ")") {
      if (--groups < 0) return true;
    } else if (empty && "*+?".includes(c)) return true;
    empty = false;
  }
  return groups > 0 || classes > 0;
}

/** A sentence when the query contains a regular expression the matcher will not run. */
export function regexNotice(q: Query | null): string | null {
  const visit = (node: Query | null): string | null => {
    if (!node) return null;
    if (node.op === "and" || node.op === "or") return node.parts.map(visit).find(Boolean) ?? null;
    if (node.op === "not" || node.op === "line" || node.op === "section" || node.op === "block") return visit(node.part);
    if (node.op === "task") return visit(node.part);
    if (node.op === "prop") return visit(node.value);
    if (node.op !== "regex") return null;
    return unsupportedRegex(node.source) ? REGEX_NOTICE : brokenRegex(node.source, node.flags) ? REGEX_BROKEN : null;
  };
  return visit(q);
}

/** A line of a note (1-based), as the backend's search returns it. */
export interface Line {
  line: number;
  text: string;
}

/**
 * The lines a term survives on, in order. The backend already requires every
 * whitespace-separated word on the line, in any case. A phrase (the term
 * contains a space) or Match case then has to contain the term whole.
 * Name hits are not text lines; the caller drops those.
 */
export function termLines(lines: readonly Line[], term: string, matchCase = false): Line[] {
  const words = term.split(/\s+/).filter(Boolean).map((word) => word.toLowerCase());
  const needle = matchCase ? term : term.toLowerCase();
  const phrase = matchCase || term.includes(" ");
  return lines.filter((line) => {
    const lower = line.text.toLowerCase();
    if (words.length && !words.every((word) => lower.includes(word))) return false;
    if (phrase && !(matchCase ? line.text : lower).includes(needle)) return false;
    return true;
  });
}

export interface Facts {
  /** The lines of each note that contain a term (from termsOf), by path. */
  lines(term: string): ReadonlyMap<string, readonly Line[]> | undefined;
  /** Tags per path (needed for tag: terms). */
  tags?: ReadonlyMap<string, readonly string[]>;
  /** Properties per path, as name → values (needed for [property] terms). */
  props?: ReadonlyMap<string, ReadonlyMap<string, readonly string[]>>;
  /** Match case: the terms were parsed as typed, and the lines hold them so. */
  matchCase?: boolean;
  /** Every line of a note. Section, block, task and regex search read this; plain words do not. */
  document?(path: string): readonly Line[] | undefined;
}

const plans = new WeakMap<Query, Map<string, BoundedRegex | null>>();

function regexKey(q: Extract<Query, { op: "regex" }>): string {
  return `${q.flags}\0${q.source}`;
}

/** Flags JS and Rust both honour. `v`, a duplicate, or anything else rejects the pattern. `g` `y` `d` do not change whether a match exists. */
function usableFlags(flags: string): string | null {
  const seen = new Set<string>();
  let out = "";
  for (const f of flags) {
    if (f === "v" || seen.has(f) || !FLAG_CHARS.includes(f)) return null;
    seen.add(f);
    if (f === "g" || f === "y" || f === "d") continue;
    out += f;
  }
  return out;
}

function buildRegExp(q: Extract<Query, { op: "regex" }>): BoundedRegex | null {
  if (!q.source || q.source.length > MAX_PATTERN || unsupportedRegex(q.source)) return null;
  const flags = usableFlags(q.flags);
  if (flags === null) return null;
  return compileBounded(q.source, flags);
}

function regexPlan(root: Query): Map<string, BoundedRegex | null> {
  let plan = plans.get(root);
  if (plan) return plan;
  plan = new Map();
  const visit = (q: Query | null) => {
    if (!q) return;
    if (q.op === "and" || q.op === "or") for (const p of q.parts) visit(p);
    else if (q.op === "not" || q.op === "line" || q.op === "section" || q.op === "block") visit(q.part);
    else if (q.op === "task") visit(q.part);
    else if (q.op === "prop") visit(q.value);
    else if (q.op === "regex" && !plan!.has(regexKey(q)) && plan!.size < MAX_REGEX) plan!.set(regexKey(q), buildRegExp(q));
  };
  visit(root);
  plans.set(root, plan);
  return plan;
}

function regexOf(q: Extract<Query, { op: "regex" }>, root: Query): BoundedRegex | null {
  return regexPlan(root).get(regexKey(q)) ?? null;
}

function regexTest(q: Extract<Query, { op: "regex" }>, raw: string, root: Query): boolean {
  const re = regexOf(q, root);
  return !!re && re.test(raw);
}

/** Whether a line (or a property's value) holds the query, as text. Field and scope operators do not apply here. */
function holds(q: Query, raw: string, matchCase: boolean, root: Query): boolean {
  switch (q.op) {
    case "and":
      return q.parts.every((p) => holds(p, raw, matchCase, root));
    case "or":
      return q.parts.some((p) => holds(p, raw, matchCase, root));
    case "not":
      return !holds(q.part, raw, matchCase, root);
    case "term": {
      const sensitive = q.sensitive ?? matchCase;
      return (sensitive ? raw : raw.toLowerCase()).includes(q.text);
    }
    case "regex":
      return regexTest(q, raw, root);
    default:
      return false;
  }
}

/**
 * Words a matching line must contain, when that set cannot drop a valid line.
 * Null means every line in the window has to be read: a bare negation, a
 * note-level predicate, or an `OR` branch with no word.
 */
function textCover(q: Query): string[] | null {
  switch (q.op) {
    case "term": {
      if ((q.field === "any" || q.field === "content") && q.sensitive === undefined && q.text) {
        const needle = textOf(q);
        return needle ? [needle] : null;
      }
      return null;
    }
    case "and": {
      for (const part of q.parts) {
        const cover = textCover(part);
        if (cover) return cover;
      }
      return null;
    }
    case "or": {
      const all: string[] = [];
      for (const part of q.parts) {
        const cover = textCover(part);
        if (!cover) return null;
        all.push(...cover);
      }
      return all;
    }
    default:
      return null;
  }
}

/** One line of a `line:` group. File, path, tag, and property tests use the note, not the line text. */
function lineHolds(path: string, q: Query, raw: string, facts: Facts, root: Query): boolean {
  const matchCase = facts.matchCase === true;
  switch (q.op) {
    case "and":
      return q.parts.every((p) => lineHolds(path, p, raw, facts, root));
    case "or":
      return q.parts.some((p) => lineHolds(path, p, raw, facts, root));
    case "not":
      return !lineHolds(path, q.part, raw, facts, root);
    case "term":
      if (q.field === "file" || q.field === "path" || q.field === "tag") return termMatches(path, q, facts, null, root);
      return holds(q, raw, matchCase, root);
    case "regex":
      if (q.field === "file" || q.field === "path" || q.field === "tag") return regexMatches(path, q, facts, null, root);
      return regexTest(q, raw, root);
    case "prop":
      return propMatches(path, q, facts, root);
    default:
      return false;
  }
}

/** The lines of a note where a line: group holds. The word index is used only when it cannot drop a match. */
function lineHits(path: string, q: Query, facts: Facts, scope: readonly Line[] | null, root: Query): Line[] {
  const cover = textCover(q);
  if (scope || !cover) {
    const source = scope ?? facts.document?.(path) ?? [];
    return source.filter((l) => lineHolds(path, q, l.text, facts, root));
  }
  const seen = new Map<number, Line>();
  for (const t of cover) for (const l of facts.lines(t)?.get(path) ?? []) seen.set(l.line, l);
  return [...seen.values()].filter((l) => lineHolds(path, q, l.text, facts, root));
}

function joined(lines: readonly Line[]): string {
  return lines.map((l) => l.text).join("\n");
}

const regionCache = new WeakMap<readonly Line[], { section: Region[]; block: Region[]; task: Record<"any" | "todo" | "done", Region[]> }>();

function cachedRegions(lines: readonly Line[]) {
  let hit = regionCache.get(lines);
  if (!hit) {
    const block = blockRegions(lines);
    const marked = (kind: "todo" | "done" | null) => block.filter((region) => {
      const mark = taskMark(region[0]?.text ?? "");
      return kind === null ? !!mark : mark === kind;
    });
    hit = {
      section: sectionRegions(lines),
      block,
      task: { any: marked(null), todo: marked("todo"), done: marked("done") },
    };
    regionCache.set(lines, hit);
  }
  return hit;
}

function regionsOf(q: Scoped, lines: readonly Line[]): Region[] {
  const cached = cachedRegions(lines);
  if (q.op === "section") return cached.section;
  if (q.op === "block") return cached.block;
  return cached.task[(q as TaskQuery).kind];
}

/**
 * Regions of `lines` that satisfy `q`. A region that does not shrink the text
 * is not split again: nested operators of the same kind unwrap, then the
 * inner query is tested once. That keeps `section:(section:(a))` finite when
 * the note is a single section.
 */
function scopeHits(path: string, q: Scoped, facts: Facts, scope: readonly Line[] | null, root: Query, depth: number): Region[] {
  const lines = scope ?? facts.document?.(path);
  if (!lines?.length) return [];
  const regions = regionsOf(q, lines);
  if (regions.length === 1 && joined(regions[0]) === joined(lines)) {
    let inner: Query | null = q.part;
    // Different task kinds stay. `task-todo:(task-done:…)` still has to be done.
    while (inner && inner.op === q.op && (q.op !== "task" || (inner as TaskQuery).kind === (q as TaskQuery).kind)) inner = inner.part;
    if (!inner) return q.op === "task" ? regions : [];
    return evalQuery(path, inner, facts, regions[0], root, depth + 1) ? regions : [];
  }
  if (q.op === "task" && !q.part) return regions;
  if (!q.part) return [];
  return regions.filter((region) => evalQuery(path, q.part!, facts, region, root, depth + 1));
}

function termMatches(path: string, q: Extract<Query, { op: "term" }>, facts: Facts, scope: readonly Line[] | null, root: Query): boolean {
  const matchCase = facts.matchCase === true;
  const sensitive = q.sensitive ?? matchCase;
  const folded = sensitive ? path : path.toLowerCase();
  if (q.field === "file") return fileName(folded).includes(q.text);
  if (q.field === "path") return folded.includes(q.text);
  if (q.field === "tag") return (facts.tags?.get(path) ?? []).some((t) => isUnder(t.toLowerCase(), q.text));
  if (scope) return scope.some((l) => holds(q, l.text, matchCase, root));
  if (q.field === "any" && fileName(folded).toLowerCase() !== ".md" && noteName(folded).includes(q.text)) return true;
  if (q.sensitive === undefined) return !!facts.lines(q.text)?.get(path)?.length;
  if (q.sensitive) return (facts.lines(q.text)?.get(path) ?? []).some((l) => holds(q, l.text, matchCase, root));
  return (facts.document?.(path) ?? []).some((l) => holds(q, l.text, matchCase, root));
}

function regexMatches(path: string, q: Extract<Query, { op: "regex" }>, facts: Facts, scope: readonly Line[] | null, root: Query): boolean {
  if (q.field === "file") return regexTest(q, fileName(path), root);
  if (q.field === "path") return regexTest(q, path, root);
  if (q.field === "tag") return (facts.tags?.get(path) ?? []).some((t) => regexTest(q, t, root));
  const lines = scope ?? facts.document?.(path) ?? [];
  if (q.field === "any" && !scope && fileName(path).toLowerCase() !== ".md" && regexTest(q, noteName(path), root)) return true;
  // Content patterns see the whole window, so a match can cross a line break.
  // `line:` does not come through here; it tests one line at a time.
  return lines.length > 0 && regexTest(q, lines.map((l) => l.text).join("\n"), root);
}

function propMatches(path: string, q: Extract<Query, { op: "prop" }>, facts: Facts, root: Query): boolean {
  const values = facts.props?.get(path)?.get(q.key);
  const matchCase = facts.matchCase === true;
  return !!values && (!q.value || values.some((v) => propHolds(q.value!, v, matchCase, root)));
}

/** `holds` for one value of a property, where `>2` and `<2027-01-01` compare. */
function propHolds(q: Query, raw: string, matchCase: boolean, root: Query): boolean {
  if (q.op === "and") return q.parts.every((p) => propHolds(p, raw, matchCase, root));
  if (q.op === "or") return q.parts.some((p) => propHolds(p, raw, matchCase, root));
  if (q.op === "not") return !propHolds(q.part, raw, matchCase, root);
  return (q.op === "term" && !q.quoted ? compared(q.text, raw) : null) ?? holds(q, raw, matchCase, root);
}

const NUMBER = /^-?\d+(\.\d+)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}(t\d{2}:\d{2}(:\d{2})?)?$/;

/**
 * A property's number or date against `>2`, `<=2` or `>2027-01-01`, as Obsidian compares them (it has no `>=`).
 * Null when the term isn't such a comparison: it is then looked for as text. A value of another kind is no match.
 * The Rust twin is `compared` in index/search.rs.
 */
function compared(term: string, raw: string): boolean | null {
  const m = /^([<>])(=?)(.*)$/s.exec(term);
  const limit = m?.[3].toLowerCase() ?? "", value = raw.trim().toLowerCase();
  const kind = NUMBER.test(limit) ? NUMBER : DATE.test(limit) ? DATE : null;
  if (!m || !kind) return null;
  if (!kind.test(value)) return false;
  const [a, b] = kind === NUMBER ? [Number(value), Number(limit)] : [value, limit];
  return a === b ? m[2] === "=" : m[1] === ">" ? a > b : a < b;
}

function evalQuery(path: string, q: Query, facts: Facts, scope: readonly Line[] | null, root: Query, depth: number): boolean {
  if (depth > 32) return false;
  switch (q.op) {
    case "and":
      return q.parts.every((p) => evalQuery(path, p, facts, scope, root, depth));
    case "or":
      return q.parts.some((p) => evalQuery(path, p, facts, scope, root, depth));
    case "not":
      return !evalQuery(path, q.part, facts, scope, root, depth + 1);
    case "line":
      return lineHits(path, q.part, facts, scope, root).length > 0;
    case "section":
    case "block":
    case "task":
      return scopeHits(path, q, facts, scope, root, depth).length > 0;
    case "prop":
      return propMatches(path, q, facts, root);
    case "term":
      return termMatches(path, q, facts, scope, root);
    case "regex":
      return regexMatches(path, q, facts, scope, root);
  }
}

/** Whether a file passes the query. */
export function matches(path: string, q: Query | null, facts: Facts): boolean {
  if (!q) return true;
  return evalQuery(path, q, facts, null, q, 0);
}

function hasPositive(q: Query | null): boolean {
  if (!q) return false;
  for (const [l, negated] of leaves(q)) {
    if (negated) continue;
    if (l.op === "term" && textOf(l)) return true;
    if (l.op === "regex" && l.field !== "file" && l.field !== "path" && l.field !== "tag") return true;
    if (l.op === "line" || l.op === "section" || l.op === "block") {
      if (hasPositive(l.part)) return true;
    } else if (l.op === "task") {
      if (hasPositive(l.part)) return true;
    } else if (l.op === "prop" && hasPositive(l.value)) return true;
  }
  return false;
}

/**
 * Lines inside `region` that a positive part actually matches.
 * A content regular expression is tested on the joined text of this region.
 * Per-line testing is only for `line:`. A nested section, block, or task uses
 * its own ranges, not the enclosing window.
 */
function coverLines(path: string, region: readonly Line[], q: Query, facts: Facts, root: Query, inLine: boolean, out: Map<number, Line>) {
  const matchCase = facts.matchCase === true;
  const visit = (node: Query, insideLine: boolean) => {
    if (node.op === "and" || node.op === "or") {
      for (const part of node.parts) visit(part, insideLine);
      return;
    }
    if (node.op === "not") return;
    if (node.op === "line") {
      for (const line of region) if (lineHolds(path, node.part, line.text, facts, root)) out.set(line.line, line);
      return;
    }
    if (node.op === "section" || node.op === "block" || node.op === "task") {
      if (insideLine) return;
      for (const inner of scopeHits(path, node, facts, region, root, 0)) {
        if (!node.part || !hasPositive(node.part)) {
          if (inner[0]) out.set(inner[0].line, inner[0]);
        } else coverLines(path, inner, node.part, facts, root, false, out);
      }
      return;
    }
    if (node.op === "prop") {
      if (node.value) visit(node.value, true);
      return;
    }
    if (node.op === "term") {
      for (const line of region) if (holds(node, line.text, matchCase, root)) out.set(line.line, line);
      return;
    }
    if (node.op === "regex" && (node.field === "any" || node.field === "content")) {
      if (insideLine) {
        for (const line of region) if (regexTest(node, line.text, root)) out.set(line.line, line);
      } else {
        for (const line of regexLines(region, node, root)) out.set(line.line, line);
      }
    }
  };
  visit(q, inLine);
}

/**
 * The lines to show for a matching note, in order: lines with the terms it
 * looks for (not the ones it excludes), lines where a line: group holds,
 * and the lines of the properties it asks for (`propLine` gives those).
 * A section, block or task shows the lines inside a matching region that
 * hold a searched-for word or pattern, or the region's first line when the
 * query names no word (`task-todo:`).
 */
export function shownLines(path: string, q: Query | null, facts: Facts, propLine: (key: string) => Line | null): Line[] {
  const out = new Map<number, Line>();
  const add = (line: Line | null | undefined | false) => {
    if (line) out.set(line.line, line);
  };
  const matchCase = facts.matchCase === true;
  for (const [l, negated] of leaves(q)) {
    if (negated) continue;
    if (l.op === "line") for (const line of lineHits(path, l.part, facts, null, q!)) add(line);
    else if (l.op === "prop") add(matches(path, l, facts) && propLine(l.key));
    else if (l.op === "term") {
      const needle = textOf(l);
      if (!needle) continue;
      if (l.sensitive === undefined) for (const line of facts.lines(needle)?.get(path) ?? []) add(line);
      else if (l.sensitive) for (const line of facts.lines(needle)?.get(path) ?? []) if (holds(l, line.text, matchCase, q!)) add(line);
      else for (const line of facts.document?.(path) ?? []) if (holds(l, line.text, matchCase, q!)) add(line);
    } else if (l.op === "regex") {
      if (l.field === "file" || l.field === "path" || l.field === "tag") continue;
      for (const line of regexLines(facts.document?.(path) ?? [], l, q!)) add(line);
    } else if (l.op === "section" || l.op === "block" || l.op === "task") {
      for (const region of scopeHits(path, l, facts, null, q!, 0)) {
        if (!l.part || !hasPositive(l.part)) add(region[0]);
        else coverLines(path, region, l.part, facts, q!, false, out);
      }
    }
  }
  return [...out.values()].sort((a, b) => a.line - b.line);
}

/** Lines a content regular expression overlaps, including a match that crosses a newline. */
function regexLines(lines: readonly Line[], q: Extract<Query, { op: "regex" }>, root: Query): Line[] {
  const re = regexOf(q, root);
  if (!re || !lines.length) return [];
  let source = "";
  const offsets: number[] = [];
  lines.forEach((line, i) => {
    if (i) source += "\n";
    offsets.push(source.length);
    source += line.text;
  });
  const hit = new Set<number>();
  let cursor = 0;
  for (const m of re.spans(source)) {
    while (cursor + 1 < offsets.length && offsets[cursor + 1] <= m.from) cursor++;
    let n = cursor;
    while (n < offsets.length) {
      const off = offsets[n];
      const next = n + 1 < offsets.length ? offsets[n + 1] : source.length;
      if (m.from < next && m.to > off) hit.add(n);
      if (n + 1 >= offsets.length || m.to <= offsets[n + 1]) break;
      n++;
    }
    while (cursor + 1 < offsets.length && offsets[cursor + 1] < m.to) cursor++;
  }
  return [...hit].sort((a, b) => a - b).map((n) => lines[n]);
}

/** The words and phrases to highlight in shown lines (as the terms are, longest first). */
export function highlightsOf(q: Query | null, out = new Set<string>()): string[] {
  for (const [l, negated] of leaves(q)) {
    if (negated) continue;
    if (l.op === "line" || l.op === "section" || l.op === "block") highlightsOf(l.part, out);
    else if (l.op === "task") highlightsOf(l.part, out);
    else if (l.op === "prop") highlightsOf(l.value, out);
    else if (l.op === "term" && textOf(l)) out.add(textOf(l)!);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

/** A property's line (1-based in the note) in a note's frontmatter lines, for showing it as a result. */
export function propertyLine(fm: { props: readonly { key: string; line: number }[]; lines: readonly string[] } | undefined, key: string): Line | null {
  const p = fm?.props.find((x) => x.key.toLowerCase() === key);
  return p && fm ? { line: p.line + 2, text: fm.lines[p.line] } : null;
}

/** Where the words are in a line (every occurrence, any case unless `matchCase`), in order (snippetParts takes overlaps). */
export function spansOf(text: string, words: string[], matchCase = false): Span[] {
  const folded = matchCase ? text : text.toLowerCase();
  const spans: Span[] = [];
  for (const w of words) for (let i = folded.indexOf(w); i >= 0; i = folded.indexOf(w, i + w.length)) spans.push({ from: i, to: i + w.length });
  return spans.sort((a, b) => a.from - b.from);
}

function extraSpans(text: string, q: Query | null, _matchCase: boolean): Span[] {
  const spans: Span[] = [];
  const visit = (node: Query | null) => {
    if (!node) return;
    if (node.op === "and" || node.op === "or") for (const p of node.parts) visit(p);
    else if (node.op === "not") return;
    else if (node.op === "line" || node.op === "section" || node.op === "block") visit(node.part);
    else if (node.op === "task") visit(node.part);
    else if (node.op === "prop") visit(node.value);
    else if (node.op === "term" && node.sensitive !== undefined && textOf(node)) {
      const needle = textOf(node)!;
      const hay = node.sensitive ? text : text.toLowerCase();
      for (let i = hay.indexOf(needle); i >= 0; i = hay.indexOf(needle, i + needle.length)) spans.push({ from: i, to: i + needle.length });
    } else if (node.op === "regex" && (node.field === "any" || node.field === "content")) {
      const re = regexOf(node, q!);
      if (!re) return;
      for (const m of re.spans(text)) spans.push(m);
    }
  };
  visit(q);
  return spans;
}

/** Highlight spans for a shown line, including regular expressions. Without those, this is `spansOf`. */
export function resultSpans(text: string, q: Query | null, matchCase = false): Span[] {
  return [...spansOf(text, highlightsOf(q), matchCase), ...extraSpans(text, q, matchCase)].sort((a, b) => a.from - b.from || a.to - b.to);
}

/** A result's count beside its name, as Obsidian's: the words' occurrences in its lines (overlapping ones once). */
export function matchCount(lines: readonly Line[], words: string[], matchCase = false): number {
  let count = 0;
  for (const { text } of lines) {
    let end = -1;
    for (const s of spansOf(text, words, matchCase)) {
      if (s.from >= end) count++;
      end = Math.max(end, s.to);
    }
  }
  return count;
}

/** `matchCount` plus regular-expression hits. A query with neither counts the same as `matchCount`. */
export function resultCount(lines: readonly Line[], q: Query | null, matchCase = false): number {
  const words = highlightsOf(q);
  let count = 0;
  for (const { text } of lines) {
    let end = -1;
    for (const s of [...spansOf(text, words, matchCase), ...extraSpans(text, q, matchCase)].sort((a, b) => a.from - b.from || a.to - b.to)) {
      if (s.from >= end) count++;
      end = Math.max(end, s.to);
    }
  }
  return count;
}

/**
 * The query's words and patterns in a result's file name, counted as one more line. Obsidian adds these to the
 * results total but not to the file's own count: `sourdough` is 169 in text and 3 in names, 172 results (S1208 SV).
 */
export function nameCount(path: string, q: Query | null, matchCase = false): number {
  const name = noteName(path);
  const spans: Span[] = [];
  for (const [l, negated] of leaves(q)) {
    if (negated || (l.op !== "term" && l.op !== "regex") || l.field !== "any") continue;
    if (l.op === "regex") { spans.push(...(regexOf(l, q!)?.spans(name) ?? [])); continue; }
    const hay = l.sensitive ?? matchCase ? name : name.toLowerCase();
    for (let i = hay.indexOf(l.text); l.text && i >= 0; i = hay.indexOf(l.text, i + l.text.length)) spans.push({ from: i, to: i + l.text.length });
  }
  let count = 0, end = -1;
  for (const s of spans.sort((a, b) => a.from - b.from || a.to - b.to)) {
    if (s.from >= end) count++;
    end = Math.max(end, s.to);
  }
  return count;
}

/** `path:"folder"` for a folder, quoted when it has spaces, as Obsidian writes it. */
export const pathQuery = (folder: string) => `path:"${folder}" `;

/** One sentence for Search settings → Explain search terms. */
export function explainQuery(q: Query | null): string {
  const phrase = (part: Query): string => {
    switch (part.op) {
      case "and":
        return part.parts.map(phrase).join(" and ");
      case "or":
        return part.parts.map(phrase).join(" or ");
      case "not":
        return `do not ${phrase(part.part)}`;
      case "term": {
        const word = part.field === "tag" ? `#${part.text}` : part.text;
        if (part.field === "file") return `have a file name containing "${word}"`;
        if (part.field === "path") return `have a path containing "${word}"`;
        if (part.field === "tag") return `have the tag "${word}"`;
        if (part.field === "content") return `contain "${word}" in the content`;
        return `contain "${word}"`;
      }
      case "regex":
        return `match /${part.source}/${part.flags}`;
      case "line":
        return `have one line that ${phrase(part.part)}`;
      case "section":
        return `have one section that ${phrase(part.part)}`;
      case "block":
        return `have one block that ${phrase(part.part)}`;
      case "task": {
        const which = part.kind === "todo" ? "an uncompleted task" : part.kind === "done" ? "a completed task" : "a task";
        return part.part ? `have ${which} that ${phrase(part.part)}` : `have ${which}`;
      }
      case "prop":
        return part.value ? `have property "${part.key}" that ${phrase(part.value)}` : `have property "${part.key}"`;
    }
  };
  return q ? `Matches notes that ${phrase(q)}.` : "";
}
