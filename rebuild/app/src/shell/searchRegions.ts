// Section, block and task ranges for search. Hand-rolled so the Rust port in
// `index/regions.rs` can follow the same rules. Frontmatter and fenced code
// match the index (`parse.rs`): a `---` fence within 2,000 lines, and a
// backtick or tilde fence of length at least 3 indented by at most 3 spaces.
//
// A section runs from a heading through the line before the next heading of
// the same or higher level, so a parent includes its subsections. A block is
// a paragraph, a heading, a table, a fence, or one list item (nested items
// are their own blocks). A task is a list item whose first line has a
// checkbox. `x` / `X` is done; any other checkbox character is still to do.

import type { Line } from "./searchQuery";

const FRONTMATTER_LIMIT = 2000;

/** Lines of one region, keeping the note's 1-based line numbers. */
export type Region = readonly Line[];

function indentSpaces(line: string): number {
  let n = 0;
  while (n < line.length && line[n] === " ") n++;
  return n;
}

function isBlank(line: string): boolean {
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c !== " " && c !== "\t" && c !== "\r") return false;
  }
  return true;
}

/** Index of the closing `---` line, or null when the note has no frontmatter. */
export function frontmatterEnd(lines: readonly Line[]): number | null {
  if (!lines.length || lines[0].text.trim() !== "---") return null;
  const last = Math.min(lines.length - 1, FRONTMATTER_LIMIT);
  for (let i = 1; i <= last; i++) if (lines[i].text.trim() === "---") return i + 1;
  return null;
}

function fenceOpen(line: string): { marker: string; len: number } | null {
  const indent = indentSpaces(line);
  if (indent > 3) return null;
  const marker = line[indent];
  if (marker !== "`" && marker !== "~") return null;
  let n = 0;
  while (indent + n < line.length && line[indent + n] === marker) n++;
  if (n < 3) return null;
  if (marker === "`" && line.slice(indent + n).includes("`")) return null;
  return { marker, len: n };
}

function fenceClose(line: string, marker: string, len: number): boolean {
  const indent = indentSpaces(line);
  if (indent > 3) return false;
  const rest = line.slice(indent).trimEnd();
  return rest.length >= len && rest.split("").every((c) => c === marker);
}

/** ATX heading level (1–6), indented by at most 3 spaces, or null. */
export function atxLevel(line: string): number | null {
  const indent = indentSpaces(line);
  if (indent > 3 || line[indent] !== "#") return null;
  let n = 0;
  while (indent + n < line.length && line[indent + n] === "#") n++;
  if (n < 1 || n > 6) return null;
  const next = line[indent + n];
  if (next !== undefined && next !== " " && next !== "\t") return null;
  return n;
}

function setextLevel(line: string): 1 | 2 | null {
  if (indentSpaces(line) >= 4) return null;
  const text = line.trim();
  if (/^={3,}$/.test(text)) return 1;
  if (/^-{3,}$/.test(text)) return 2;
  return null;
}

function isTableLine(line: string): boolean {
  return line.includes("|");
}

/** A list item: optional blockquote marks, then `-`, `*`, `+` or `1.` / `1)`. */
function listInfo(line: string): { indent: number; task: "todo" | "done" | null } | null {
  const m = /^([ \t>]*)([-*+]|\d+[.)])[ \t]+([\s\S]*)$/.exec(line);
  if (!m) return null;
  let indent = 0;
  for (const c of m[1]) if (c === " " || c === "\t") indent++;
  const box = /^\[([^\]\n])\]/.exec(m[3]);
  if (!box) return { indent, task: null };
  return { indent, task: box[1] === "x" || box[1] === "X" ? "done" : "todo" };
}

function leadingIndent(line: string): number {
  let n = 0;
  for (const c of line) {
    if (c === " " || c === "\t") n++;
    else break;
  }
  return n;
}

function paragraphCandidate(line: string): boolean {
  if (isBlank(line) || indentSpaces(line) >= 4) return false;
  if (atxLevel(line) || listInfo(line) || fenceOpen(line) || isTableLine(line)) return false;
  return true;
}

function slice(lines: readonly Line[], from: number, to: number): Region {
  return lines.slice(from, to);
}

function hasText(lines: readonly Line[], from: number, to: number): boolean {
  for (let i = from; i < to; i++) if (!isBlank(lines[i].text)) return true;
  return false;
}

interface Heading {
  index: number;
  level: number;
}

function headings(lines: readonly Line[], start: number): Heading[] {
  const heads: Heading[] = [];
  let fence: { marker: string; len: number } | null = null;
  for (let i = start; i < lines.length; i++) {
    const text = lines[i].text;
    if (fence) {
      if (fenceClose(text, fence.marker, fence.len)) fence = null;
      continue;
    }
    const open = fenceOpen(text);
    if (open) {
      fence = open;
      continue;
    }
    const atx = atxLevel(text);
    if (atx) {
      heads.push({ index: i, level: atx });
      continue;
    }
    const setext = i > start ? setextLevel(text) : null;
    if (setext && paragraphCandidate(lines[i - 1].text) && !atxLevel(lines[i - 1].text)) heads.push({ index: i - 1, level: setext });
  }
  return heads;
}

/** Markdown sections of the body. Frontmatter is not a section. */
export function sectionRegions(lines: readonly Line[]): Region[] {
  const start = frontmatterEnd(lines) ?? 0;
  const heads = headings(lines, start);
  const out: Region[] = [];
  const first = heads.length ? heads[0].index : lines.length;
  if (hasText(lines, start, first)) out.push(slice(lines, start, first));
  for (let h = 0; h < heads.length; h++) {
    let end = lines.length;
    for (let k = h + 1; k < heads.length; k++) {
      if (heads[k].level <= heads[h].level) {
        end = heads[k].index;
        break;
      }
    }
    if (end > heads[h].index) out.push(slice(lines, heads[h].index, end));
  }
  return out;
}

/** Blocks of the whole note, frontmatter included as one block. */
export function blockRegions(lines: readonly Line[]): Region[] {
  const out: Region[] = [];
  let i = 0;
  const fm = frontmatterEnd(lines);
  if (fm) {
    out.push(slice(lines, 0, fm));
    i = fm;
  }
  let fence: { marker: string; len: number; start: number } | null = null;
  while (i < lines.length) {
    const text = lines[i].text;
    if (fence) {
      i++;
      if (fenceClose(text, fence.marker, fence.len)) {
        out.push(slice(lines, fence.start, i));
        fence = null;
      }
      continue;
    }
    const open = fenceOpen(text);
    if (open) {
      fence = { ...open, start: i };
      i++;
      continue;
    }
    if (isBlank(text)) {
      i++;
      continue;
    }
    if (atxLevel(text)) {
      out.push(slice(lines, i, i + 1));
      i++;
      continue;
    }
    if (isTableLine(text)) {
      const start = i;
      i++;
      while (i < lines.length && isTableLine(lines[i].text) && !fenceOpen(lines[i].text)) i++;
      out.push(slice(lines, start, i));
      continue;
    }
    const item = listInfo(text);
    if (item) {
      const start = i;
      i++;
      while (i < lines.length) {
        const next = lines[i].text;
        if (isBlank(next) || listInfo(next) || fenceOpen(next) || atxLevel(next) || isTableLine(next)) break;
        if (leadingIndent(next) <= item.indent) break;
        i++;
      }
      out.push(slice(lines, start, i));
      continue;
    }
    const start = i;
    i++;
    while (i < lines.length) {
      const next = lines[i].text;
      if (isBlank(next) || listInfo(next) || fenceOpen(next) || atxLevel(next) || isTableLine(next)) break;
      if (setextLevel(next) && paragraphCandidate(lines[i - 1].text)) {
        i++;
        break;
      }
      i++;
    }
    out.push(slice(lines, start, i));
  }
  if (fence) out.push(slice(lines, fence.start, lines.length));
  return out;
}

/** Checkbox on a list item's first line: `x` / `X` is done, any other character is still to do. */
export function taskMark(line: string): "todo" | "done" | null {
  return listInfo(line)?.task ?? null;
}

/** List-item blocks whose first line is a checkbox of `kind`. */
export function taskRegions(lines: readonly Line[], kind: "any" | "todo" | "done"): Region[] {
  return blockRegions(lines).filter((region) => {
    const mark = taskMark(region[0]?.text ?? "");
    if (!mark) return false;
    return kind === "any" || mark === kind;
  });
}
