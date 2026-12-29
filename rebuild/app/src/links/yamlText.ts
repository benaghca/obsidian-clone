// The YAML a link in a note's properties is written in: `'[[O''Brien/Plan]]'` opens "O'Brien/Plan", and a link written back
// with one apostrophe there would end the text, and the note's properties with it (S1208 TI review r3).

import { readProperties, splitFrontmatter } from "../editor/frontmatter";

/**
 * What a place in the properties is part of: quoted text, plain text, plain text in `[ ]` or `{ }`, or text YAML takes as it
 * is (a `|` block, a comment). "unsure": Grove does not read the properties (too long, a name given twice, not YAML), it
 * is not certain where they end, or they hold something not followed here; or it is a name, which a new link could make the
 * same as another. No link is written there (review r4, r5, r6, r7, r8, r9, r10, r11, r12).
 */
export type YamlText = "single" | "double" | "plain" | "flow" | "free" | "unsure";
type Span = { from: number; kind: YamlText };

/** Last line index of a note's YAML frontmatter (the closing `---`), or -1 when there is none. */
export function frontmatterClose(note: readonly string[]): number {
  if (note[0]?.trim() !== "---") return -1;
  // Grove ends the properties at the first "---" (`trim`, as `splitFrontmatter` does), YAML only at one that is not
  // indented: in a `|` block another is text.
  const loose = note.findIndex((line, i) => i > 0 && line.trim() === "---");
  const strict = note.findIndex((line, i) => i > 0 && /^---[ \t\r]*$/.test(line));
  return Math.max(loose, strict);
}

/** Tells what the text at `column` of a line is part of, or null outside the note's properties. */
export function yamlTexts(note: readonly string[]): (line: number, column: number) => YamlText | null {
  if (note[0]?.trim() !== "---") return () => null;
  // A Unicode space there is not a name. Where the two ends disagree, or the
  // first line starts with one, nothing is written.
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
 * given twice in one map, including one that `\U` spells in eight digits or `!!str` keeps as a string (`TrUe` is that
 * string, not true), a flow key has no colon, a key is an alias, a key's tag is not `!!str`, two names are one once
 * a no-break space is kept (`Plan\u00A0` and `"Plan\u00A0"`), or an overflow is the same infinity (`1e400` and `+1e400`,
 * or either and `.inf`). A hex or octal value that does not fit is refused.
 */
function scan(lines: readonly string[]): Span[][] | null {
  let quote: "single" | "double" | null = null, sure = true;
  /** The brackets open here, the names used in them, where the next one starts on this line (-1: on an earlier line), and whether it has had its colon. */
  const open: { mark: string; names: Set<string>; name: number; keyed: boolean }[] = [];
  /** The lists and maps without brackets open here, by their indent. A list may be as deep as the map it is in. */
  const levels: { indent: number; list: boolean; names: Set<string> }[] = [];
  const anchors = new Set<string>();
  /** The tag and anchor given for the value to come. */
  let given = "";
  const use = (names: Set<string>, written: string) => {
    // An anchor does not change a name. `!!str` keeps the spelling (`!!str Null` is "Null", not null). Any other tag is
    // refused: stripping it misses a second spelling (`!!float "1.0"`, `!!int "0x10"`, `!!bool "True"`, `!!null "~"`, `!str`).
    // Only a space or a tab comes off. U+00A0 stays, so `Plan\u00A0` and `"Plan\u00A0"` are one name (review r11). A tag
    // separated by that space is not `!!str`: YAML does not split a name there.
    let text = separated(written), asString = false;
    while (/^[&!]/.test(text)) {
      const mark = /^(?:[&!][^ \t]*)(?:[ \t]+|$)/.exec(text);
      if (!mark) { sure = false; break; }
      const token = mark[0].replace(/[ \t]+$/, "");
      text = text.slice(mark[0].length);
      if (token[0] !== "!") continue;
      if (token === "!!str" && !asString) asString = true;
      else sure = false;
    }
    const quoted = text[0] === "'" ? "single" : text[0] === '"' ? "double" : null;
    // Some plain names have more than one spelling: `~` and `Null`, `True` and `TRUE`, `1` and `1.0`. A string tag does not use those.
    // `TrUe`, `0X10` and `0b10` are not among them: they stay as written, the same as `!!str` keeps them (review r10).
    // `1e400` is `.inf`, so it matches `+1e400` and `.inf`. A value that still does not fit is refused (review r12).
    const plain = quoted || asString ? text : coreKey(text);
    if (plain === null) { sure = false; return; }
    const name = quoted ? fromYaml(text.slice(1, -1), quoted) : plain;
    // No name on this line, one that is an alias, a list or a map, one given twice, or one with an escape that is not read here.
    if (/^(?:$|[*[{])/.test(text) || names.has(name) || (quoted === "double" && text.replace(ESCAPE, "").includes("\\"))) sure = false;
    names.add(name);
  };
  /** At the end, before column `at`, of an entry in brackets. In a map one without a colon is a name of its own: not followed. */
  const entered = ({ mark, name, keyed }: (typeof open)[number], line: string, at: number) => {
    if (mark === "{" && !keyed && (name < 0 || separated(line.slice(name, at)))) sure = false;
  };
  // The indent of what holds: the open `|` block; the plain text that a deeper line goes on with; the value being read; the
  // value that is still to come, on a later line.
  let block: number | null = null, body = 0, blank = 0, plain: number | null = null, parent = -1, awaited: number | null = null;
  // `start`: a value may start here, so a quote or a bracket opens one. Later in plain text it is only a character.
  // `closed`: a quote or a bracket just closed. In brackets a value may follow the colon after it directly (`{"a":'b'}`).
  let start = true, closed = false;
  const spans = lines.map((line) => {
    const out: Span[] = [{ from: 0, kind: quote ?? (open.length ? "flow" : "plain") }];
    const mark = (from: number, kind: YamlText) => out.push({ from, kind });
    /** The name from `from` to the colon at `to` is not written to. */
    const named = (from: number, to: number) => { mark(from, "unsure"); mark(to, open.length ? "flow" : "plain"); };
    if (/[\x00-\x08\x0b-\x1f\x7f]|^[ -]*\t/.test(line)) sure = false;
    const indent = line.search(/[^ \t]/);
    if (block !== null) {
      // `body`: the indent of the block's first text, which no line before or after it may break.
      if (indent < 0) blank = Math.max(blank, line.length);
      else if (indent > block) {
        if (!body && blank > indent) sure = false;
        body ||= indent;
        if (indent < body) sure = false;
      }
      if (indent < 0 || indent > block) return [{ from: 0, kind: "free" as const }];
      block = null;
    }
    if (indent < 0) return out;
    const inside = !!quote || open.length > 0, fresh = !inside && (plain === null || indent <= plain);
    if (!inside) {
      if (!fresh && closed && line[indent] !== "#") sure = false; // text after a value that has ended
      start = fresh;
    }
    if (fresh) {
      parent = awaited ?? -1;
      closed = false;
    }
    // `keyed`: no other key may come on this line. `marked`: it has a key or a "-", or goes on with a line that had.
    let entry = indent, keyed = !fresh, marked = !fresh, empty = true;
    /** A list's or a map's next entry at `at`: in one that is open there, or in a new one where a value may be. */
    const place = (at: number, list: boolean) => {
      while (levels.length && levels[levels.length - 1].indent > at) levels.pop();
      let top = levels[levels.length - 1];
      if (top?.indent === at && top.list && !list) {
        levels.pop();
        top = levels[levels.length - 1];
      }
      if (top?.indent === at && top.list === list) return top;
      if (levels.length && !(marked ? top.indent < at : awaited !== null && (at > awaited || (list && at === awaited && top.indent === at)))) sure = false;
      levels.push((top = { indent: at, list, names: new Set() }));
      return top;
    };
    /** Whether what follows a closed quote or bracket may follow it. */
    const ends = (i: number) => (open.length ? /^(?:[ \t]*(?:$|[,\]}:])|[ \t]+#)/ : /^(?:[ \t]*(?:$|:(?:[ \t]|$))|[ \t]+#)/).test(line.slice(i));
    for (let i = quote ? 0 : indent; i < line.length; i++) {
      const c = line[i];
      const last = /^(?:[ \t]|$)/.test(line.slice(i + 1, i + 2));
      if (quote) {
        if (quote === "double" && c === "\\") {
          if (!ESCAPES.test(line.slice(i))) sure = false;
          i++;
        } else if (c === (quote === "single" ? "'" : '"')) {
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
      if (c === "#" && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")) {
        mark(i, "free");
        if (!start) closed = true; // plain text does not go on after a comment
        break;
      }
      empty = false;
      const after = closed;
      closed = false;
      if (open.length && after && !/[,\]}:]/.test(c)) sure = false;
      if (c === ":" && (last || (open.length && (after || /[,[\]{}?]/.test(line[i + 1]))))) {
        if (!last && !after) sure = false; // read in more than one way
        start = true;
        given = "";
        if (open.length) {
          const top = open[open.length - 1], { names, name } = top;
          if (name < 0 || top.keyed) sure = false;
          else {
            use(names, line.slice(name, i));
            named(name, i);
          }
          top.keyed = true;
          continue;
        }
        if (keyed) sure = false;
        use(place(entry, false).names, line.slice(entry, i));
        named(entry, i);
        keyed = marked = true;
        parent = entry;
      } else if (start && ((c === "?" && (last || open.length)) || (c === ":" && open.length) || (c === "-" && (last ? open.length || keyed || given : open.length && /[,\]}]/.test(line[i + 1]))))) sure = false;
      else if (start && c === "-" && last) {
        place(i, true);
        marked = true;
        parent = i;
        entry = i + 1 + Math.max(line.slice(i + 1).search(/[^ \t]/), 0);
      } else if (start && !open.length && /^[|>][-+]?(?:[ \t]+(?:#.*)?)?$/.test(line.slice(i))) {
        block = parent;
        body = blank = 0;
        given = "";
        break;
      } else if (start && (c === "&" || c === "!" || c === "*")) {
        const word = /^[^ \t,[\]{}]*/.exec(line.slice(i))![0];
        i += word.length - 1;
        if (!/^(?:!!?[a-z][\w-]*|!|[&*][\w-]+)$/i.test(word) || given.includes(c) || (c === "*" && given)) sure = false;
        given += c;
        if (c === "&") anchors.add(word.slice(1));
        if (c === "*") {
          given = "";
          if (!anchors.has(word.slice(1)) || !ends(i + 1)) sure = false;
          start = false;
          closed = true;
        }
        if (!/^(?:$|[ \t])/.test(line.slice(i + 1))) sure = false;
      } else if (start && (c === "'" || c === '"')) {
        given = "";
        mark(i + 1, (quote = c === "'" ? "single" : "double"));
      } else if ((start || open.length) && (c === "[" || c === "{")) {
        if (!start) sure = false;
        given = "";
        open.push({ mark: c, names: new Set(), name: i + 1, keyed: false });
        start = true;
        mark(i + 1, "flow");
      } else if (open.length && (c === "]" || c === "}")) {
        const ended = open.pop()!;
        entered(ended, line, i);
        if (ended.mark !== (c === "]" ? "[" : "{")) sure = false;
        start = false;
        closed = true;
        if (!open.length) mark(i + 1, "plain");
        if (!ends(i + 1)) sure = false;
      } else {
        if (start && (open.length && !given ? /[|>@`%#,]/ : /[|>@`%#,\]}]/).test(c)) sure = false;
        given = "";
        start = !!open.length && c === ",";
        if (start) {
          entered(open[open.length - 1], line, i);
          Object.assign(open[open.length - 1], { name: i + 1, keyed: false });
        }
      }
    }
    for (const o of open) if (o.name >= 0) o.name = separated(line.slice(o.name)) ? -1 : 0;
    if (fresh && !marked && !empty && (awaited === null || indent <= awaited)) sure = false; // a value of nothing
    const more = quote || open.length || block !== null;
    plain = more || start ? null : parent;
    if (more || !start) awaited = null;
    else if (marked) awaited = parent;
    return out;
  });
  return sure && !quote && !open.length ? spans : null;
}

/** Space and tab, the separation YAML takes off a name. U+00A0 and the other Unicode spaces stay in it (review r11). */
const separated = (text: string) => text.replace(/^[ \t]+|[ \t]+$/g, "");

/**
 * A plain key as the YAML 1.2 core schema reads it, so two spellings of one value compare.
 * Only the spellings the schema names. `Number` would also fold `0X10`, `0O10`, `0b10` and `0B10`, which are strings there,
 * and then `!!str` of the same letters would not match (review r10).
 * A decimal past the largest finite value is infinity. The sign is the spelling's, and the name is `.inf` or `-.inf`,
 * the same as `.inf` / `+.inf` / `-.inf`. `String(Number("1e400"))` is `"Infinity"`, which would leave `1e400` and
 * `+1e400` as different names, and neither would match `.inf` (review r12). `.nan` is not infinity. Null: a hex or
 * octal value that does not fit, which is not read as `.inf`.
 */
const CORE_NUMBER = /^(?:0x[0-9a-fA-F]+|0o[0-7]+|[-+]?(?:\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE][-+]?[0-9]+)?)$/;

/**
 * A decimal core number too large for a finite value. The order of magnitude is taken from the spelling.
 * `1e308` is finite and `1e309` is not. Only the boundary, where the first digit sits at `1e308`, is checked with `Number`.
 */
function overflows(text: string): boolean {
  const m = /^([-+]?)(\.[0-9]+|[0-9]+(?:\.[0-9]*)?)(?:[eE]([-+]?[0-9]+))?$/.exec(text);
  if (!m) return false;
  const digits = m[2].replace(/\./, "");
  if (/^0+$/.test(digits)) return false;
  let exp = 0;
  if (m[3]) {
    const body = m[3].replace(/^[+-]/, "").replace(/^0+/, "");
    // More than four digits is past 1e9999. A negative one is left to `Number`: it underflows, unless a long mantissa carries it.
    if (body.length > 4) return !m[3].startsWith("-");
    exp = Number(m[3]);
  }
  const dot = m[2].indexOf(".");
  const before = dot < 0 ? m[2].length : dot;
  const exp10 = exp + before - 1 - digits.search(/[1-9]/);
  if (exp10 > 308) return true;
  if (exp10 < 308) return false;
  const n = Number(text);
  return n === Infinity || n === -Infinity;
}

function coreKey(text: string): string | null {
  if (/^(?:~|null|Null|NULL)$/.test(text)) return "null";
  if (/^(?:true|True|TRUE)$/.test(text)) return "true";
  if (/^(?:false|False|FALSE)$/.test(text)) return "false";
  const inf = /^([-+]?)(?:\.inf|\.Inf|\.INF)$/.exec(text);
  if (inf) return (inf[1] === "-" ? "-" : "") + ".inf";
  if (/^\.(?:nan|NaN|NAN)$/.test(text)) return ".nan";
  if (!CORE_NUMBER.test(text)) return text;
  if (overflows(text)) return (text.startsWith("-") ? "-" : "") + ".inf";
  const n = Number(text);
  if (Number.isFinite(n)) return String(n);
  // A decimal that is still infinite (a long exponent the magnitude check left) is that infinity.
  // A hex or octal value that does not fit is refused, not read as `.inf`. Anything else is not a number.
  if (n === Infinity || n === -Infinity) return /^0[xo]/.test(text) ? null : (text.startsWith("-") ? "-" : "") + ".inf";
  return null;
}

/** What may follow a backslash in double quotes. */
const ESCAPES = /^\\(?:$|[0abtnvfre\t "/\\N_LP]|x[\da-fA-F]{2}|u(?![dD][89a-fA-F])[\da-fA-F]{4}|U(?!0000[dD][89a-fA-F])(?:000[\da-fA-F]|0010)[\da-fA-F]{4})/;
/**
 * The escapes in double quotes that are read here. The letters are as YAML writes them, so `\U` is not `\u`.
 * Eight digits, the same ones as above: four would leave the rest of a name, and it would not compare (review r8).
 */
const ESCAPE = /\\(?:(["\\/])|U(?!0000[dD][89a-fA-F])((?:000[\da-fA-F]|0010)[\da-fA-F]{4})|u([\da-fA-F]{4})|x([\da-fA-F]{2}))/g;

/** Text of a note's properties as YAML reads it. */
export function fromYaml(text: string, kind: YamlText | null): string {
  // Read both ways, so that a link there is found and its note reported.
  if (kind === "single" || kind === "unsure") text = text.replace(/''/g, "'");
  if (kind !== "double" && kind !== "unsure") return text;
  // `\U` may be past U+FFFF. `fromCharCode` would keep only the last 16 bits, and two names would compare as one.
  return text.replace(ESCAPE, (_, char, U, u, x) => char ?? String.fromCodePoint(parseInt(U ?? u ?? x, 16)));
}

/** `text` as it is written there instead of `was`, or null when it cannot be: it needs quotes that are not there, or the place is not understood. */
export function toYaml(text: string, kind: YamlText | null, was: string): string | null {
  if (kind === null) return text;
  if (kind === "unsure" || /[\x00-\x1f\x7f]/.test(text)) return null;
  if (kind === "single") return text.replace(/'/g, "''");
  if (kind === "double") return was.replace(ESCAPE, "").includes("\\") ? null : text.replace(/["\\]/g, "\\$&");
  if (kind === "plain" && /:(?:[ \t]|$)|\t#| #/.test(text)) return null;
  if (kind === "flow" && /^(?:[ \t'"&*!|>%@`#]|[-?:](?:[ \t]|$))|[,[\]{}]|:(?:[ \t]|$)|\t#| #/.test(text)) return null;
  return text;
}
