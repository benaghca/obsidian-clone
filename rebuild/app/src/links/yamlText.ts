// The YAML a link in a note's properties is written in: `'[[O''Brien/Plan]]'` opens "O'Brien/Plan", and a link written back
// with one apostrophe there would end the text, and the note's properties with it (S1208 TI review r3).

import { readProperties, splitFrontmatter } from "../editor/frontmatter";

/**
 * What a place in the properties is part of: quoted text, plain text, plain text in `[ ]` or `{ }`, or text YAML takes as it
 * is (a `|` block, a comment). "unsure": Grove does not read the properties (too long, a name given twice, not YAML), it
 * is not certain where they end, or they hold something not followed here. No link is written there (review r4, r5).
 */
export type YamlText = "single" | "double" | "plain" | "flow" | "free" | "unsure";
type Span = { from: number; kind: YamlText };

/** Tells what the text at `column` of a line is part of, or null outside the note's properties. */
export function yamlTexts(note: readonly string[]): (line: number, column: number) => YamlText | null {
  if (note[0]?.trim() !== "---") return () => null;
  // Grove ends the properties at the first "---", YAML only at one that is not indented: in a `|` block another is text.
  const loose = note.findIndex((line, i) => i > 0 && line.trim() === "---");
  const strict = note.findIndex((line, i) => i > 0 && /^---[ \t\r]*$/.test(line));
  const front = strict === loose && !/^\s/.test(note[0]) ? splitFrontmatter(note) : null;
  const spans = front && readProperties(front.lines) && scan(front.lines);
  const close = Math.max(loose, strict);
  return (line, column) => (line < 1 || line >= close ? null : spans ? spans[line - 1].findLast((s) => s.from <= column)!.kind : "unsure");
}

/**
 * The spans of each line. It follows quotes, lists in brackets and blocks over several lines. Null when a line is not
 * YAML, or is YAML that properties hardly use (a `?` key): what is quoted there is then not known. Null too when a name is
 * given twice in one map.
 */
function scan(lines: readonly string[]): Span[][] | null {
  let quote: "single" | "double" | null = null, sure = true;
  /** The brackets open here, and the names used in them. */
  const open: { mark: string; names: Set<string> }[] = [];
  /** The maps open here that have no brackets, by their indent. */
  const maps: { indent: number; names: Set<string> }[] = [];
  const use = (names: Set<string>, written: string) => {
    const text = written.trim(), quoted = text[0] === "'" ? "single" : text[0] === '"' ? "double" : null;
    const name = quoted ? fromYaml(text.slice(1, -1), quoted) : text;
    if (name && names.has(name)) sure = false;
    names.add(name);
  };
  // The indent of what holds: the open `|` block; the plain text that a deeper line goes on with; the value being read; the
  // value that is still to come, on a later line.
  let block: number | null = null, plain: number | null = null, parent = -1, awaited: number | null = null;
  // `start`: a value may start here, so a quote or a bracket opens one. Later in plain text it is only a character.
  // `closed`: a quote or a bracket just closed. In brackets a value may follow the colon after it directly (`{"a":'b'}`).
  let start = true, closed = false;
  const spans = lines.map((line) => {
    const out: Span[] = [{ from: 0, kind: quote ?? (open.length ? "flow" : "plain") }];
    const mark = (from: number, kind: YamlText) => out.push({ from, kind });
    const indent = line.search(/\S/);
    if (block !== null) {
      if (indent < 0 || indent > block) return [{ from: 0, kind: "free" as const }];
      block = null;
    }
    if (indent < 0) return out;
    const inside = !!quote || open.length > 0, fresh = !inside && (plain === null || indent <= plain);
    if (!inside) {
      if (line.slice(0, indent).includes("\t")) sure = false;
      if (!fresh && closed && line[indent] !== "#") sure = false; // text after a value that has ended
      start = fresh;
    }
    if (fresh) {
      parent = awaited ?? -1;
      closed = false;
    }
    // `keyed`: no other key may come on this line. `marked`: it has a key or a "-", or goes on with a line that had.
    let entry = indent, keyed = !fresh, marked = !fresh, empty = true;
    let name = 0; // where the name before a colon in brackets starts
    /** Whether what follows a closed quote or bracket may follow it. */
    const ends = (i: number) => (open.length ? /^(?:\s*(?:$|[,\]}:])|\s+#)/ : /^(?:\s*(?:$|:(?:\s|$))|\s+#)/).test(line.slice(i));
    for (let i = quote ? 0 : indent; i < line.length; i++) {
      const c = line[i];
      const last = /^(?:\s|$)/.test(line.slice(i + 1, i + 2));
      if (quote) {
        if (quote === "double" && c === "\\") i++;
        else if (c === (quote === "single" ? "'" : '"')) {
          if (quote === "single" && line[i + 1] === "'") i++;
          else {
            quote = null;
            start = false;
            closed = true;
            mark(i + 1, open.length ? "flow" : "plain");
            if (!ends(i + 1)) sure = false;
          }
        }
        continue;
      }
      if (c === " " || c === "\t") continue;
      if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
        mark(i, "free");
        break;
      }
      empty = false;
      const after = closed;
      closed = false;
      if (c === ":" && (last || (open.length && (after || /[,[\]{}]/.test(line[i + 1]))))) {
        start = true;
        if (open.length) {
          use(open[open.length - 1].names, line.slice(name, i));
          continue;
        }
        if (keyed) sure = false;
        while (maps.length && maps[maps.length - 1].indent > entry) maps.pop();
        if (maps[maps.length - 1]?.indent !== entry) maps.push({ indent: entry, names: new Set() });
        use(maps[maps.length - 1].names, line.slice(entry, i));
        keyed = marked = true;
        parent = entry;
      } else if (start && last && (c === "?" || (c === "-" && (open.length || keyed)))) sure = false;
      else if (start && c === "-" && last) {
        marked = true;
        parent = i;
        while (maps.length && maps[maps.length - 1].indent > i) maps.pop();
        entry = i + 1 + Math.max(line.slice(i + 1).search(/\S/), 0);
      } else if (start && !open.length && /^[|>][-+\d]*\s*(?:\s#.*)?$/.test(line.slice(i))) {
        block = parent;
        break;
      } else if (start && (c === "&" || c === "!")) {
        i += /^[^\s,[\]{}]*/.exec(line.slice(i))![0].length - 1;
        if (!(open.length ? /^(?:$|[\s,\]}])/ : /^(?:$|\s)/).test(line.slice(i + 1))) sure = false;
      } else if (start && (c === "'" || c === '"')) mark(i + 1, (quote = c === "'" ? "single" : "double"));
      else if ((start || open.length) && (c === "[" || c === "{")) {
        if (!start) sure = false;
        open.push({ mark: c, names: new Set() });
        name = i + 1;
        start = true;
        mark(i + 1, "flow");
      } else if (open.length && (c === "]" || c === "}")) {
        if (open.pop()?.mark !== (c === "]" ? "[" : "{")) sure = false;
        start = false;
        closed = true;
        if (!open.length) mark(i + 1, "plain");
        if (!ends(i + 1)) sure = false;
      } else {
        if (start && (open.length ? /[|>@`%]/ : /[|>@`%,\]}]/).test(c)) sure = false;
        start = !!open.length && c === ",";
        if (start) name = i + 1;
      }
    }
    if (fresh && !marked && !empty && (awaited === null || indent <= awaited)) sure = false; // a value of nothing
    const more = quote || open.length || block !== null;
    plain = more || start ? null : parent;
    if (more || !start) awaited = null;
    else if (marked) awaited = parent;
    return out;
  });
  return sure && !quote && !open.length ? spans : null;
}

/** The escapes in double quotes that are read here. */
const ESCAPE = /\\(?:(["\\/])|u([\da-f]{4})|x([\da-f]{2}))/gi;

/** Text of a note's properties as YAML reads it. */
export function fromYaml(text: string, kind: YamlText | null): string {
  // Read both ways, so that a link there is found and its note reported.
  if (kind === "single" || kind === "unsure") text = text.replace(/''/g, "'");
  if (kind !== "double" && kind !== "unsure") return text;
  return text.replace(ESCAPE, (_, char, u, x) => char ?? String.fromCharCode(parseInt(u ?? x, 16)));
}

/** `text` as it is written there instead of `was`, or null when it cannot be: it needs quotes that are not there, or the place is not understood. */
export function toYaml(text: string, kind: YamlText | null, was: string): string | null {
  if (kind === null) return text;
  if (kind === "unsure" || /[\x00-\x1f\x7f]/.test(text)) return null;
  if (kind === "single") return text.replace(/'/g, "''");
  if (kind === "double") return was.replace(ESCAPE, "").includes("\\") ? null : text.replace(/["\\]/g, "\\$&");
  if (kind === "plain" && /:(?:\s|$)|\s#/.test(text)) return null;
  if (kind === "flow" && /^(?:[\s'"&*!|>%@`#]|[-?:](?:\s|$))|[,[\]{}]|:(?:\s|$)|\s#/.test(text)) return null;
  return text;
}
