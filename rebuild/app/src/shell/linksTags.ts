// Pure helpers for the Outgoing links and Tags views (tested without the DOM).

import { splitFrontmatter } from "../editor/frontmatter";
import { isNotePath } from "../links/external";
import { kept } from "../memo";
import { compareNames } from "../paths";

const WIKILINK = /!?\[\[([^\]]*)\]\]/g;
/** Obsidian tags: # then letters, digits, _ - /, not only digits, after a space or line start. */
const TAG = /(?<=^|\s)#([\p{L}\p{N}_/-]+)/gu;

/** Blank CommonMark inline code spans (any backtick run length) on a single line. */
function withoutInlineCode(line: string): string {
  if (!line.includes("`")) return line;
  const parts = line.split(/(`+)/);
  for (let i = 1; i < parts.length; i += 2) {
    const close = parts.indexOf(parts[i], i + 2);
    if (close > 0) {
      parts.fill(" ", i, close + 1);
      i = close;
    }
  }
  return parts.join("");
}

/** What may follow a [markdown](link)'s destination: a title (its own quotes escaped) or none, then the end. */
const MD_LINK_END = /(?:\s+(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|\((?:\\.|[^()\\\n])*\)))?\s*\)/y;

/** The destination written from `start`, after a link's "(", and where the link ends; null if that is no link. */
function destinationAt(line: string, start: number): { dest: string; to: number } | null {
  while (/\s/.test(line[start] ?? "")) start++;
  let end = start;
  let dest: string;
  if (line[start] === "<") {
    end = line.indexOf(">", start) + 1;
    dest = line.slice(start + 1, end - 1);
  } else {
    for (let depth = 0; end < line.length && !/\s/.test(line[end]); end++) {
      if (line[end] === "\\") end++;
      else if (line[end] === "(") depth++;
      else if (line[end] === ")" && depth-- === 0) break;
    }
    dest = line.slice(start, end);
  }
  // No ")" follows a bare destination whose "(" was never closed: that is text, not a link.
  MD_LINK_END.lastIndex = end;
  return end > start && dest && MD_LINK_END.test(line) ? { dest, to: MD_LINK_END.lastIndex } : null;
}

/**
 * A line's [markdown](links) and images, whole, each with its destination as written: in <>, or bare with its
 * parentheses in pairs or escaped. A label's brackets go in pairs or escaped too, and those in its code don't count.
 */
export function markdownLinks(line: string): { from: number; to: number; dest: string }[] {
  const out: { from: number; to: number; dest: string }[] = [];
  let open: { from: number; image: boolean }[] = [];
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") i++;
    else if (line[i] === "`" && open.length) {
      const ticks = /^`+/.exec(line.slice(i))![0], rest = line.slice(i + ticks.length);
      const close = new RegExp(`(?<!\`)${ticks}(?!\`)`).exec(rest);
      i += ticks.length - 1 + (close ? close.index + ticks.length : 0);
    } else if (line[i] === "[") {
      const image = line[i - 1] === "!";
      open.push({ from: image ? i - 1 : i, image });
    } else if (line[i] === "]" && open.length) {
      const label = open.pop()!, link = line[i + 1] === "(" ? destinationAt(line, i + 2) : null;
      if (!link) continue;
      out.push({ from: label.from, ...link });
      i = link.to - 1;
      // A link holds no other link, an image may be in one: `[![shown](a.png)](Note.md)` is both.
      if (!label.image) open = open.filter((o) => o.image);
    }
  }
  return out;
}

/** The [[link]] targets in a note, in order, skipping fenced and inline code; with `markdown`, those of [links](to notes.md) after each line's. */
export function wikilinkTargets(text: string, markdown = false): string[] {
  const out: string[] = [];
  const fences = new Fences();
  for (const raw of text.split("\n")) {
    // Same trailing-CR drop as tagsInText: the fence pattern's `.` does not match CR.
    const line = raw.replace(/\r$/, "");
    if (fences.step(line) || !(line.includes("[[") || (markdown && line.includes("](")))) continue;
    const plain = withoutInlineCode(line);
    for (const m of plain.matchAll(WIKILINK)) {
      const target = m[1].replace(/\\\|/g, "|").split("|")[0].split("#")[0].trim();
      if (target) out.push(target);
    }
    if (markdown) for (const { dest } of markdownLinks(plain)) {
      const target = isNotePath(dest) ? dest.split("#")[0].trim() : "";
      if (target) out.push(target);
    }
  }
  return out;
}

/** The tags on one line of text (without the #). Inline code is skipped. */
export function tagsInLine(line: string): string[] {
  const text = line.replace(/`[^`]*`/g, " ");
  const out: string[] = [];
  for (const m of text.matchAll(TAG)) {
    const tag = m[1].replace(/\/+$/, "");
    if (tag && !/^\d+$/.test(tag)) out.push(tag);
  }
  return out;
}

/**
 * Fenced code tracking (CommonMark's rule): a fence opens with 3+ backticks
 * or tildes (at most 3 spaces in) and closes on a line of the same marker at
 * least as long. Feed lines in order.
 */
class Fences {
  private open: { marker: string; len: number } | null = null;

  /** Step over one line. True when it is a fence line or inside a block (no tags there). */
  step(line: string): boolean {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (this.open) {
      if (m && m[1][0] === this.open.marker && m[1].length >= this.open.len && !m[2].trim()) this.open = null;
      return true;
    }
    if (m && !(m[1][0] === "`" && m[2].includes("`"))) {
      this.open = { marker: m[1][0], len: m[1].length };
      return true;
    }
    return false;
  }
}

/** A note's YAML frontmatter, as far as tags go. */
export interface Frontmatter {
  tags: string[];
  /** The 1-based line of its closing "---" (0: no frontmatter). */
  end: number;
}

const TAG_VALUE = /^[\p{L}\p{N}_/-]+$/u;

/** A frontmatter tag value: quotes and a leading # dropped; null if it isn't a valid tag. */
function tagValue(raw: string): string | null {
  const tag = raw.trim().replace(/^(["'])(.*)\1$/, "$2").trim().replace(/^#/, "").replace(/\/+$/, "");
  return tag && TAG_VALUE.test(tag) && !/^\d+$/.test(tag) ? tag : null;
}

/**
 * The `tags:` (or legacy `tag:`) of a note's frontmatter, in any of
 * Obsidian's forms: a YAML list (`- a`), an inline list (`[a, "#b"]`), or
 * a plain value (`a, b` or `a b`); with or without the #.
 */
export function frontmatterTags(text: string): Frontmatter {
  const s = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const fm = s.startsWith("---") ? splitFrontmatter(s) : null;
  return fm ? { tags: parseTags(fm.lines), end: fm.close + 1 } : { tags: [], end: 0 };
}

function parseTags(lines: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(tags?)\s*:(.*)$/i.exec(lines[i]);
    if (!m) continue;
    const value = m[2].replace(/\s+#.*$/, "").trim(); // a YAML comment after the value
    const items: string[] = [];
    if (value.startsWith("[")) items.push(...value.replace(/^\[|\]$/g, "").split(","));
    else if (value) items.push(...value.split(/[,\s]+/));
    else {
      for (let j = i + 1; j < lines.length; j++) {
        const item = /^\s*-\s*(.*)$/.exec(lines[j]);
        if (item) items.push(item[1]);
        else if (lines[j].trim() && !/^\s/.test(lines[j])) break;
      }
    }
    for (const raw of items) {
      const tag = tagValue(raw);
      if (tag) out.push(tag);
    }
  }
  return out;
}

/**
 * Every tag in a note's text: its frontmatter tags, then #tags in the body,
 * skipping fenced code blocks. The backend's tag index (index/tags.rs) is a
 * port of this; fixtures/parity/tags.json holds both to the same cases.
 */
export function tagsInText(text: string): string[] {
  const fm = frontmatterTags(text);
  const out = [...fm.tags];
  const fences = new Fences();
  let n = 0;
  for (const raw of text.split("\n")) {
    if (++n <= fm.end) continue;
    const line = raw.replace(/\r$/, "");
    if (fences.step(line) || !line.includes("#")) continue;
    out.push(...tagsInLine(line));
  }
  return out;
}

export interface TagNode {
  /** The full tag ("project/grove"). */
  tag: string;
  /** The last part ("grove"). */
  name: string;
  /** Uses of this tag and every tag nested under it. */
  count: number;
  children: TagNode[];
}

/**
 * Count tags case-insensitively (the first spelling seen is shown) and nest
 * "a/b" under "a", like Obsidian's tag pane. Sorted by name.
 */
export function tagTree(tags: string[]): TagNode[] {
  const nodes = new Map<string, TagNode>();
  const roots: TagNode[] = [];
  const node = (tag: string): TagNode =>
    kept(nodes, tag.toLowerCase(), () => {
      const slash = tag.lastIndexOf("/");
      const n = { tag, name: tag.slice(slash + 1), count: 0, children: [] };
      (slash < 0 ? roots : node(tag.slice(0, slash)).children).push(n);
      return n;
    });
  for (const tag of tags) {
    const parts = tag.split("/");
    for (let i = 1; i <= parts.length; i++) node(parts.slice(0, i).join("/")).count++;
  }
  const sort = (list: TagNode[]) => {
    list.sort((a, b) => compareNames(a.name, b.name));
    for (const n of list) sort(n.children);
  };
  sort(roots);
  return roots;
}
