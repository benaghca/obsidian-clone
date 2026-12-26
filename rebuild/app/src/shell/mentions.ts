// Finding a note's mentions inside a line of another note, for the
// backlinks view. Pure string work, so it is tested without the DOM.

import { markdownLinks } from "./linksTags";

/** A highlighted range of columns in a line. */
export interface Span {
  from: number;
  to: number;
}

const WIKILINK = /!?\[\[([^\]|#\n]*)(#[^\]|\n]*)?(\|[^\]\n]*)?\]\]/g;
const MD_LINK = /!?\[[^\]\n]*\]\([^)\n]*\)/g;
const TAG = /(?<=^|\s)#[\p{L}\p{N}_/-]+/gu;

/** The [[wikilinks]] in a line whose target is this note. */
export function linkSpans(text: string, isThisNote: (target: string) => boolean): Span[] {
  const spans: Span[] = [];
  for (const m of text.matchAll(WIKILINK)) {
    // In a table the pipe before the shown text is written "\|".
    if (isThisNote((m[3] ? m[1].replace(/\\$/, "") : m[1]).trim())) spans.push({ from: m.index, to: m.index + m[0].length });
  }
  return spans;
}

const isWordChar = (ch: string | undefined) => !!ch && /[\p{L}\p{N}_]/u.test(ch);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Mentions of any of a note's names (its title and aliases), in order; of two that overlap, the longer. */
export function nameSpans(text: string, names: string[]): Span[] {
  const found = names.flatMap((name) => mentionSpans(text, name)).sort((a, b) => b.to - b.from - (a.to - a.from));
  const spans: Span[] = [];
  for (const s of found) if (!spans.some((t) => s.from < t.to && s.to > t.from)) spans.push(s);
  return spans.sort((a, b) => a.from - b.from);
}

/**
 * Plain-text mentions of a note title: whole words, any case, not already
 * inside a [[link]], a [markdown](link) or a #tag.
 */
export function mentionSpans(text: string, title: string): Span[] {
  if (!title.trim()) return [];
  // The scanner reads a destination with parentheses whole; MD_LINK also takes what only looks like a link.
  const taken: Span[] = text.includes("](") ? markdownLinks(text) : [];
  for (const re of [WIKILINK, MD_LINK, TAG]) {
    for (const m of text.matchAll(re)) taken.push({ from: m.index, to: m.index + m[0].length });
  }
  const spans: Span[] = [];
  const re = new RegExp(escape(title.trim()).replace(/\s+/g, "\\s+"), "giu");
  for (const m of text.matchAll(re)) {
    const from = m.index;
    const to = from + m[0].length;
    if (isWordChar(text[from - 1]) || isWordChar(text[to])) continue;
    if (taken.some((t) => from < t.to && to > t.from)) continue;
    spans.push({ from, to });
  }
  return spans;
}

/** A list, task or quote marker at the start of a line, which snippets leave out. */
const LEAD = /^[ \t]*(?:(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?|>[ \t]?)*/;

export interface SnippetPart {
  text: string;
  hit: boolean;
  range?: Span;
}

/** A cut at `at` moved off the middle of a surrogate pair (an emoji), by `dir`. */
const whole = (text: string, at: number, dir: 1 | -1) =>
  at > 0 && at < text.length && /[\uD800-\uDBFF]/.test(text[at - 1]) && /[\uDC00-\uDFFF]/.test(text[at]) ? at + dir : at;

/**
 * A line cut down for display: leading markers dropped, and the words around
 * the hits kept. Each excerpt runs from about `before` characters ahead of a
 * hit to `before` characters past it, so a long paragraph that repeats the
 * word shows one match, not the whole paragraph. A later hit with different
 * text (case counts) gets its own excerpt after "…"; later repeats are left
 * out. The row renders at most four times `before` UTF-16 units, "…" marks
 * included: past that it is cut, inside a long match too (whose part keeps
 * the match's whole source range), and ends in "…".
 * A line whose only hits are in its marker shows its start, cut the same way.
 * Pass Infinity for the whole line with every hit, marker included, as "Show
 * more context" does. Ranges stay in the line's own columns.
 */
export function snippetParts(text: string, spans: Span[], before = 60): SnippetPart[] {
  const lead = before === Infinity ? 0 : LEAD.exec(text)![0].length;
  const budget = before * 4;
  // A hit inside the dropped marker shows only its part after it, if any.
  const shown = spans.filter((span) => span.to > lead).map((span) => (span.from < lead ? { from: lead, to: span.to } : span));
  const cutStart = (from: number, at: number) => {
    if (from - at <= before) return at;
    // Start at a word boundary at most `before` characters ahead of the hit.
    const space = text.indexOf(" ", from - before);
    return space >= 0 && space < from ? space + 1 : whole(text, from - before, 1);
  };
  const cutEnd = (limit: number, at: number) => {
    const end = Math.min(text.length, Math.max(at, limit));
    if (end === text.length) return end;
    const space = text.lastIndexOf(" ", end);
    return space > at ? space : whole(text, end, -1);
  };
  const parts: SnippetPart[] = [];
  const push = (part: SnippetPart) => { parts.push(part); used += part.text.length; };
  const seen = new Set<string>();
  let used = 0;
  let at = lead;
  let limit = shown.length ? -1 : lead + 2 * before;
  for (const span of shown) {
    if (span.to <= at) continue;
    const word = text.slice(span.from, span.to);
    if (span.from >= limit) {
      if (seen.has(word)) continue;
      const start = cutStart(span.from, at);
      if (limit < 0) {
        if (start > lead) push({ text: "…", hit: false });
        at = start;
      } else {
        const end = cutEnd(limit, at);
        const join = start <= end;
        // Past the row's budget the rest waits for "Show more context".
        if (used + (join ? span.to - at : end - at + 1 + span.to - start) + before > budget) break;
        if (!join) {
          if (at < end) push({ text: text.slice(at, end), hit: false });
          push({ text: "…", hit: false });
          at = start;
        }
      }
      limit = span.to + before;
    }
    seen.add(word);
    const from = Math.max(span.from, at);
    if (from > at) push({ text: text.slice(at, from), hit: false });
    push({ text: text.slice(from, span.to), hit: true, range: { from, to: span.to } });
    at = span.to;
  }
  const end = cutEnd(limit, at);
  if (at < end) parts.push({ text: text.slice(at, end), hit: false });
  if (end < text.length) parts.push({ text: "…", hit: false });
  return fit(parts, budget);
}

/** A cut at most `n` units into `s`, off the middle of a surrogate pair; plain text ends at a space if one is near. */
function cutAt(s: string, n: number, plain: boolean) {
  const space = plain ? s.lastIndexOf(" ", n) : -1;
  const at = space > n / 2 ? space : n;
  return at > 0 && /[\uD800-\uDBFF]/.test(s[at - 1]) ? at - 1 : at;
}

/**
 * `parts` within `budget` rendered UTF-16 units. Over it, they are cut where
 * the room runs out (a long match too, its part keeping the match's source
 * range) and end in "…", counted in the budget.
 */
function fit(parts: SnippetPart[], budget: number): SnippetPart[] {
  if (parts.reduce((n, part) => n + part.text.length, 0) <= budget) return parts;
  const out: SnippetPart[] = [];
  let room = budget - 1;
  for (const part of parts) {
    if (part.text.length <= room) {
      out.push(part);
      room -= part.text.length;
      continue;
    }
    const cut = part.text.slice(0, cutAt(part.text, room, !part.hit));
    if (cut) out.push({ ...part, text: cut });
    break;
  }
  if (out.at(-1)?.text !== "…") out.push({ text: "…", hit: false });
  return out;
}
