// The YAML a link in a note's properties is written in: `'[[O''Brien/Plan]]'` opens "O'Brien/Plan", and a link written back
// with one apostrophe there would end the text, and the note's properties with it (S1208 TI review r3).

import { splitFrontmatter } from "../editor/frontmatter";

/** What a place in the properties is part of: quoted text, plain text, plain text in `[ ]` or `{ }`, or text YAML takes as it is (a `|` block, a comment). */
export type YamlText = "single" | "double" | "plain" | "flow" | "free";

/**
 * Tells what the text at `column` of a line is part of, or null outside the note's properties. It follows quotes, lists in
 * brackets and blocks over several lines, but does not check that the YAML is right.
 */
export function yamlTexts(note: readonly string[]): (line: number, column: number) => YamlText | null {
  const front = splitFrontmatter(note);
  if (!front) return () => null;
  let quote: "single" | "double" | null = null, depth = 0;
  // The indent of what holds the open `|` block, or the plain text that a deeper line goes on with.
  let block: number | null = null, plain: number | null = null;
  const spans = front.lines.map((line) => {
    const out: { from: number; kind: YamlText }[] = [{ from: 0, kind: quote ?? (depth ? "flow" : "plain") }];
    const mark = (from: number, kind: YamlText) => out.push({ from, kind });
    const indent = line.search(/\S/);
    if (block !== null) {
      if (indent < 0 || indent > block) return [{ from: 0, kind: "free" as const }];
      block = null;
    }
    if (indent < 0) return out;
    // `start`: a value may start here, so a quote or a bracket opens one. Later in plain text it is only a character.
    let start = plain === null || indent <= plain;
    let entry = indent, parent = start ? indent : plain!;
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
            mark(i + 1, depth ? "flow" : "plain");
          }
        }
      } else if (c === " " || c === "\t") continue;
      else if (c === "#" && (i === 0 || /\s/.test(line[i - 1]))) {
        mark(i, "free");
        break;
      } else if (c === ":" && (last || (depth && /[,[\]{}]/.test(line[i + 1])))) {
        start = true;
        if (!depth) parent = entry;
      } else if (start && !depth && c === "-" && last) {
        parent = i;
        entry = i + 1 + Math.max(line.slice(i + 1).search(/\S/), 0);
      } else if (start && !depth && /^[|>][-+\d]*\s*(?:\s#.*)?$/.test(line.slice(i))) {
        block = parent;
        break;
      } else if (start && (c === "&" || c === "!")) {
        while (i + 1 < line.length && !/\s/.test(line[i + 1])) i++;
      } else if (start && (c === "'" || c === '"')) mark(i + 1, (quote = c === "'" ? "single" : "double"));
      else if ((start || depth) && (c === "[" || c === "{")) {
        depth++;
        start = true;
        mark(i + 1, "flow");
      } else if (depth && (c === "]" || c === "}")) {
        start = false;
        if (!--depth) mark(i + 1, "plain");
      } else start = !!depth && c === ",";
    }
    plain = quote || depth || block !== null || start ? null : parent;
    return out;
  });
  return (line, column) => (line < 1 || line >= front.close ? null : spans[line - 1].findLast((s) => s.from <= column)!.kind);
}

/** Text of a note's properties as YAML reads it. */
export function fromYaml(text: string, kind: YamlText | null): string {
  if (kind === "single") return text.replace(/''/g, "'");
  if (kind !== "double") return text;
  return text.replace(/\\(?:(["\\/])|u([\da-f]{4})|x([\da-f]{2}))/gi, (_, char, u, x) => char ?? String.fromCharCode(parseInt(u ?? x, 16)));
}

/** `text` as it is written there, or null when it cannot be without quotes that are not there. */
export function toYaml(text: string, kind: YamlText | null): string | null {
  if (kind === "single") return text.replace(/'/g, "''");
  if (kind === "double") return text.replace(/["\\]/g, "\\$&");
  if (kind === "plain" && /:\s|\s#/.test(text)) return null;
  if (kind === "flow" && /^(?:[\s'"&*!|>%@`#]|[-?:](?:\s|$))|[,[\]{}]|:\s|\s#/.test(text)) return null;
  return text;
}
