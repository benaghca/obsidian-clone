// Internal links: how a new link to a note is written (Settings → Files and
// links: "New link format" and "Use [[Wikilinks]]"), how a link's target
// finds its note, and rewriting the links to a note when it is renamed
// ("Automatically update internal links"). Free of the DOM.

import { fileName, isNoteFile, parentDir } from "../paths";
import { fromYaml, frontmatterClose, toYaml, yamlTexts } from "./yamlText";

export interface NoteLike {
  name: string;
  path: string;
}

export type LinkFormat = "shortest" | "relative" | "absolute";

export interface LinkStyle {
  format: LinkFormat;
  /** [[wikilinks]]; false writes [markdown](links.md). */
  wikilinks: boolean;
}

const stripMd = (path: string) => (isNoteFile(path) ? path.slice(0, -3) : path);
const nameOf = (path: string) => stripMd(fileName(path));
/** The whole file name is `.md` in any case. That is not a note and not a link target. */
const namelessMd = (path: string) => fileName(path).toLowerCase() === ".md";

/** `to` relative to the folder `fromDir` ("../Other/Note.md"). */
export function relativePath(fromDir: string, to: string): string {
  const from = fromDir ? fromDir.split("/") : [];
  const parts = to.split("/");
  let i = 0;
  while (i < from.length && i < parts.length - 1 && from[i] === parts[i]) i++;
  return [...from.slice(i).map(() => ".."), ...parts.slice(i)].join("/");
}

/** The path part of a new link to `target` from the note at `from` (with .md; wikilinks drop it). */
function linkPath(target: string, from: string | null, notes: NoteLike[], format: LinkFormat): string {
  if (format === "absolute") return target;
  if (format === "relative") return relativePath(parentDir(from ?? ""), target);
  const clash = indexNotes(notes).byName.get(nameOf(target).toLowerCase())?.some((n) => n.path !== target);
  return clash ? target : fileName(target);
}

/** A link `rewriteLinks` writes: its target as written (a Markdown one encoded, with any #fragment) and the path it is for. */
export interface WrittenLink {
  wiki: boolean;
  embed: boolean;
  /** The note's YAML can't hold it where the link is, so it is not written. */
  unwritable?: true;
  target: string;
  to: string;
}

/** Markdown destinations; renames can retain backslash-escaped parentheses. */
export const encodeDest = (path: string, escaped = false) => path.replace(/%/g, "%25").replace(/ /g, "%20").replace(/\(/g, escaped ? "\\(" : "%28").replace(/\)/g, escaped ? "\\)" : "%29");

/**
 * Spellings of a note name that a rename looks for in other notes: the bare
 * name, spaces written as `%20`, parentheses escaped with a backslash, and
 * both `encodeDest` forms. The same spelling is kept once.
 */
export function linkSpellings(name: string): string[] {
  if (!name) return [];
  return [...new Set([name, name.replace(/ /g, "%20"), name.replace(/[()]/g, "\\$&"), encodeDest(name), encodeDest(name, true)])];
}

/** Backslash escapes in a Markdown destination are syntax, not part of the URL. */
export const markdownURL = (text: string) => text.replace(/\\([\\()])/g, "$1");

/** What a Markdown link's destination, as the parser marks it, points at: `<My note.md>` is My note.md. */
export const markdownDest = (text: string) => markdownURL(/^<.*>$/.test(text) ? text.slice(1, -1) : text);

/**
 * A new link to the note at `target` from the note at `from`, in the style
 * the settings ask for. `subpath` is "#Heading" or empty; `display` is the
 * text shown, if different from the note's name.
 */
export function formatLink(target: string, from: string | null, notes: NoteLike[], style: LinkStyle, display?: string, subpath = ""): string {
  const path = target ? linkPath(target, from, notes, style.format) : "";
  if (style.wikilinks) {
    const text = stripMd(path) + subpath;
    return display && display !== text ? `[[${text}|${display}]]` : `[[${text}]]`;
  }
  return `[${display ?? (target ? nameOf(target) : subpath.slice(1))}](${encodeDest(path)}${subpath.replace(/ /g, "%20")})`;
}

/** A link target without its #heading, with Markdown escapes and percent encoding decoded. */
export function bareTarget(target: string): string {
  const t = markdownURL(target.split("#")[0].trim());
  try {
    return /%[0-9a-f]{2}/i.test(t) ? decodeURIComponent(t) : t;
  } catch {
    return t; // not encoded after all
  }
}

/**
 * A decoded target as a vault path: from the folder `base` (empty: the vault folder), normalised
 * with its file name whole, then without ".md" (so "./..md" stays the file "..md", not a folder).
 * Null if it climbs out of the vault. Lookup and creation both place a path this way.
 */
function placePath(t: string, base: string): string | null {
  const path = normalise(base ? `${base}/${t}` : t);
  return path !== null && isNoteFile(path) ? path.slice(0, -3) : path;
}

/**
 * The note to create for a link target that resolves to nothing, decoded and placed as lookup
 * places it, so the new note then resolves: its vault path without ".md", and whether it was a
 * bare name (which goes where new notes go). "./" and "../" targets are placed beside the note at
 * `from`. Null when the target names no note (empty, a folder, ".md") or climbs above the vault folder.
 */
export function newNoteTarget(target: string, from: string | null): { path: string; bare: boolean } | null {
  const t = bareTarget(target);
  const last = t.slice(t.lastIndexOf("/") + 1);
  if (!last || last === "." || last === ".." || last.toLowerCase() === ".md") return null;
  const relative = t.startsWith("./") || t.startsWith("../");
  const path = placePath(t, relative ? parentDir(from ?? "") : "");
  return path ? { path, bare: !relative && !t.includes("/") } : null;
}

/** Normalise "a/./b/../c" style paths; null if it climbs out of the vault. */
export function normalise(path: string): string | null {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (!out.length) return null;
      out.pop();
    } else out.push(part);
  }
  return out.join("/");
}

interface SuffixHit {
  path: string;
  /** Index in the snapshot. The smaller one wins when two tails hit different notes. */
  at: number;
}

interface NoteIndex {
  length: number;
  /** Lowercase path to the original path. Two paths that differ only by case: the later one wins. */
  byPath: Map<string, string>;
  /** `note.name`, lowercased, in the order the notes appear. */
  byName: Map<string, NoteLike[]>;
  /** Slash-aligned suffix of `/${path lower}`, first snapshot note only. */
  bySuffix: Map<string, SuffixHit>;
}

const noteIndexes = new WeakMap<NoteLike[], NoteIndex>();

/**
 * One path and name index for a file snapshot. Callers pass the same array for
 * every link in that snapshot (the mock link index, a rename, the open vault's
 * notes). Building the path map inside each lookup was the cold-open stall.
 * A later push or pop builds the index again; replacing the array always does.
 */
function indexNotes(notes: NoteLike[]): NoteIndex {
  const cached = noteIndexes.get(notes);
  if (cached && cached.length === notes.length) return cached;
  const byPath = new Map<string, string>();
  const byName = new Map<string, NoteLike[]>();
  const bySuffix = new Map<string, SuffixHit>();
  for (let at = 0; at < notes.length; at++) {
    const n = notes[at];
    byPath.set(n.path.toLowerCase(), n.path);
    const key = n.name.toLowerCase();
    const group = byName.get(key);
    if (group) group.push(n);
    else byName.set(key, [n]);
    if (namelessMd(n.path)) continue;
    const padded = `/${n.path.toLowerCase()}`;
    for (let i = 0; i < padded.length; i++) {
      if (padded.charCodeAt(i) !== 47) continue;
      const suffix = padded.slice(i);
      if (!bySuffix.has(suffix)) bySuffix.set(suffix, { path: n.path, at });
    }
  }
  const index = { length: notes.length, byPath, byName, bySuffix };
  noteIndexes.set(notes, index);
  return index;
}

/**
 * The note a link target points at, as Obsidian resolves it: a path from the
 * vault folder, a path from the linking note's folder, or a note name (any
 * case; with clashes the one nearest the linking note's folder wins).
 * Markdown link destinations may be percent-encoded.
 * `index` belongs to `notes` (see `indexNotes`).
 */
function resolveIndexed(index: NoteIndex, target: string, from: string | null): string | null {
  const t = bareTarget(target);
  if (!t) return null;
  const withMd = /\.md$/i.test(t) ? t : `${t}.md`;
  const byPath = index.byPath;
  // A note's path with or without its ".md"; any other file (an image in an embed) by its full name.
  // A file whose whole name is ".md" is skipped.
  const take = (path: string | undefined) => (path && !namelessMd(path) ? path : undefined);
  const find = (path: string | null) => (path === null ? undefined : (take(byPath.get(`${path}.md`.toLowerCase())) ?? take(byPath.get(path.toLowerCase()))));
  const bare = isNoteFile(t) ? t.slice(0, -3) : t;
  const fromDir = parentDir(from ?? "");
  if (t.startsWith("./") || t.startsWith("../")) return find(placePath(t, fromDir)) ?? null;
  const exact = find(bare);
  if (exact) return exact;
  if (t.includes("/")) {
    const hit = find(placePath(t, fromDir));
    if (hit) return hit;
    // A partial path: the same ends-with test as before, read from the suffix map.
    // First in the snapshot wins, including when the `.md` tail and the raw tail hit different notes.
    const tails = [`/${withMd.toLowerCase()}`, `/${t.toLowerCase()}`];
    let best: SuffixHit | undefined;
    for (const tail of tails) {
      const found = index.bySuffix.get(tail);
      if (found && (!best || found.at < best.at)) best = found;
    }
    return best?.path ?? null;
  }
  const name = nameOf(withMd).toLowerCase();
  const matches = (index.byName.get(name) ?? []).filter((n) => !namelessMd(n.path));
  if (matches.length <= 1) return matches[0]?.path ?? null;
  // Several notes share the name: the one in the linking note's folder, else the shallowest.
  return (matches.find((n) => parentDir(n.path) === fromDir) ?? [...matches].sort((a, b) => a.path.split("/").length - b.path.split("/").length)[0]).path;
}

/** Resolve every target against one snapshot. The index is built once for `notes`. */
export function linkResolver(notes: NoteLike[]): (target: string, from: string | null) => string | null {
  return (target, from) => resolveIndexed(indexNotes(notes), target, from);
}

export function resolveLink(target: string, from: string | null, notes: NoteLike[]): string | null {
  return resolveIndexed(indexNotes(notes), target, from);
}

/**
 * A quick test of whether a link target points at a file in the vault (to
 * draw links to missing notes faded): sets of the files' names and paths,
 * made once per file list, so a test costs no scan of the vault. Paths it
 * can't place itself ("../Note", a partial path) go through resolveLink.
 */
export function linkTargets(files: readonly { path: string; is_dir: boolean }[], notes: NoteLike[]) {
  const names = new Set<string>();
  const paths = new Set<string>();
  for (const f of files) {
    if (f.is_dir || namelessMd(f.path)) continue;
    const lower = f.path.toLowerCase();
    paths.add(lower).add(stripMd(lower));
    names.add(fileName(lower)).add(nameOf(lower));
  }
  return (target: string, from: string | null): boolean => {
    const t = bareTarget(target);
    if (!t) return true; // a heading in the same note
    const lower = t.toLowerCase();
    if (!lower.includes("/")) return names.has(lower);
    return paths.has(lower) || resolveLink(t, from, notes) !== null;
  };
}

/** In a table the "|" is written "\|" (`[[Note\|alias]]`, `![[pic.png\|300]]`): its backslash is no part of the target (S1208 TH). */
const WIKILINK = /(!?)\[\[([^\]|#\n]*?)(#[^\]|\n]*?)?(\\?\|[^\]\n]*)?\]\]/g;
/**
 * A Markdown link from the end of its text: "](", then its destination, in `<angle brackets>` (group 1, spaces allowed) or
 * not (group 2, where "Report (1).md" keeps its own parentheses). A "title" may follow. As the index reads them
 * (index/parse.rs): the text before it may hold brackets, such as a picture that is itself a link.
 */
const MDLINK = /\]\((?:<([^<>\n]*)>|((?:\\.|\((?:\\.|[^\\()\s])*\)|[^\\()\s])+))(?:\s+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?\s*\)/g;
/** A path as written inside `<angle brackets>`: only what would end them, or read as an escape, is encoded. */
const angleDest = (path: string) => path.replace(/%(?=[0-9a-f]{2})/gi, "%25").replace(/</g, "%3C").replace(/>/g, "%3E");
/** What the "]" at `close` ends the text of: a Markdown link, or an embed ("!["). Null: its "[" is not there, or is a wikilink's. */
function linkText(line: string, close: number): "link" | "embed" | null {
  for (let i = close - 1, depth = 0; i >= 0; i--) {
    if (line[i] === "]") depth++;
    else if (line[i] === "[" && depth-- === 0) return line[i - 1] === "[" || (line[i + 1] === "[" && line[i + 2] !== "!") ? null : line[i - 1] === "!" ? "embed" : "link";
  }
  return null;
}
/** CommonMark fence: 3+ backticks or tildes, at most three spaces of indent from the quote or list item it is in. */
const FENCE = /^(`{3,}|~{3,})(.*)$/;
const LIST_MARK = /^(?:[-+*]|\d{1,9}[.)])(?=[ \t]|$)/;
const ATX = /^#{1,6}(?:[ \t]|$)/;
/** A setext underline: one or more `-` or `=` and nothing else but trailing space. */
const SETEXT = /^(-+|=+)[ \t]*$/;
/** Single-line CommonMark link reference definition (ends before indented code instead of starting a paragraph). */
const LINK_REF = /^\[(?:\\.|[^\\[\]])+\]:[ \t]*(?:<[^<>\n]*>|[^\s<>]+)(?:[ \t]+(?:"[^"\n]*"|'[^'\n]*'|\([^()\n]*\)))?[ \t]*$/;
/**
 * CommonMark 0.31.2 HTML block start and end conditions (types 1–7). `end === null` marks types 6 and 7,
 * which run until a blank line. Type 7 (index 6) cannot interrupt a paragraph.
 */
const HTML_BLOCKS: readonly [RegExp, RegExp | null][] = [
  [/^<(?:pre|script|style|textarea)(?:[ \t>]|$)/i, /<\/(?:pre|script|style|textarea)>/i],
  [/^<!--/, /-->/],
  [/^<\?/, /\?>/],
  [/^<![A-Za-z]/, />/],
  [/^<!\[CDATA\[/, /\]\]>/],
  [/^<\/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h1|h2|h3|h4|h5|h6|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|source|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?:[ \t]|\/?>|$)/i, null],
  [/^(?:<\/[a-z][a-z0-9-]*[ \t]*>|<(?!(?:pre|script|style|textarea)(?:[ \t/>]|$))[a-z][a-z0-9-]*(?:[ \t]+[a-z_:][a-z0-9_.:-]*(?:[ \t]*=[ \t]*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*[ \t]*\/?>)[ \t]*$/i, null],
];

function matchHtmlBlock(text: string, breaking: boolean): { end: RegExp | null } | null {
  if (text[0] !== "<") return null;
  const limit = breaking ? HTML_BLOCKS.length - 1 : HTML_BLOCKS.length;
  for (let i = 0; i < limit; i++) {
    if (HTML_BLOCKS[i][0].test(text)) return { end: HTML_BLOCKS[i][1] };
  }
  return null;
}

/**
 * Whether `line.slice(start)` is a thematic break (3+ of the same `-`, `*` or `_` with only
 * spaces/tabs between). Returns `true` if so, or the index in `line` of the first disqualifying
 * character (or `line.length` if fewer than 3 markers remain) so nested bullet scanning avoids
 * rescanning the same suffix.
 */
function thematicEnd(line: string, start: number): number | true {
  const ch = line[start];
  if (ch !== "-" && ch !== "*" && ch !== "_") return start;
  let count = 0;
  for (let i = start; i < line.length; i++) {
    const c = line[i];
    if (c === ch) count++;
    else if (c !== " " && c !== "\t") return i;
  }
  return count >= 3 ? true : line.length;
}

/** A thematic break: three or more of the same `-`, `*` or `_`, with only spaces between. */
function isThematic(text: string): boolean {
  return thematicEnd(text, 0) === true;
}

function isFence(text: string): boolean {
  const f = FENCE.exec(text);
  return !!f && !(f[1][0] === "`" && f[2].includes("`"));
}

function skipSpaceFrom(text: string, i: number): number {
  while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
  return i;
}

/**
 * A bullet that ends a paragraph. An empty marker (`-` or `- `) does that only inside a bullet
 * list; one with text after it does it anywhere, as the editor's parser interrupts.
 */
function breakingBullet(text: string, inBullet: boolean): boolean {
  const ch = text[0];
  if (ch !== "-" && ch !== "+" && ch !== "*") return false;
  const next = text[1];
  if (next !== undefined && next !== " " && next !== "\t") return false;
  return inBullet || skipSpaceFrom(text, 2) < text.length;
}

/**
 * An ordered marker that ends a paragraph. Outside an ordered list only `1.` or `1)` with text
 * after it does; inside one, any marker does.
 */
function breakingOrdered(text: string, inOrdered: boolean): boolean {
  let i = 0;
  while (i < text.length && text[i] >= "0" && text[i] <= "9") i++;
  if (i === 0 || i > 9) return false;
  if (text[i] !== "." && text[i] !== ")") return false;
  const after = i + 1;
  if (after < text.length && text[after] !== " " && text[after] !== "\t") return false;
  if (inOrdered) return true;
  return i === 1 && text[0] === "1" && skipSpaceFrom(text, after) < text.length;
}

/** The columns of white space `text` starts with (a tab goes to the next multiple of four), and the text after it. */
function indentOf(text: string, column = 0): { indent: number; rest: string } {
  let i = 0;
  for (; text[i] === " " || text[i] === "\t"; i++) column += text[i] === "\t" ? 4 - (column % 4) : 1;
  return { indent: column, rest: text.slice(i) };
}

/**
 * Tells, line by line, which lines of a note are non-link blocks: fenced code (the fences included),
 * and optionally indented code blocks and CommonMark HTML blocks (types 1–7). A fence or HTML block
 * lives in the quotes and list items around it, and ends when one of them ends. Those containers are
 * read outside in, so a quote marker is checked against the list that encloses it before the block is
 * allowed to continue: a marker that has stepped out of the item ends the item and the block, and the
 * line is read again, so it can open a block of its own (S1208 TK r3). A quotation nested in a list
 * item does not drop that item, so a fence after the quotation, still indented with the item, stays
 * code (S1208 TK r2).
 *
 * A new quote, list, fence or HTML block marker is at most three columns from the edge of the
 * container it is opening in. Four or more columns past the edge starts an indented code block when
 * no paragraph is open at that edge (CommonMark 4.4, S1208 TM); when a paragraph is open it continues
 * the paragraph instead. A quote that is already open continues when `>` is the first non-space,
 * however far in, which is how the editor's Markdown parser keeps the block. A list item's content
 * column is measured from that edge, so it follows a quote marker that does or doesn't take its
 * optional space. An empty list item ends if the line right after it is blank (CommonMark 5.2).
 *
 * A tab advances to the next multiple of four. A list, quote or fence that needs only some of those
 * columns leaves the rest for whatever is nested in it: the cursor stays on the tab (S1208 TK r4).
 * Obsidian indents a nested list with a tab, and one tab can be enough for two items. The optional
 * space after `>` takes at most one column, so a tab after `>` preserves its remaining columns for
 * content indentation or nested containers per CommonMark 0.31.2 (S1208 TM r2).
 *
 * A paragraph continues on a line that drops its quote or list markers, and those containers stay
 * open, which is how the editor keeps a fence indented under the item after a lazy line (S1208 TL).
 * The line ends the paragraph, and the containers that did not continue, when it is blank or starts
 * a block within three columns of where the match failed: a heading, a fence, an HTML block of types
 * 1–6, a quote, a list or a thematic break. A setext underline that still sits in the item ends the
 * paragraph and leaves the item. A line indented four or more columns does not end a paragraph that
 * is already open, so it is neither a fence nor indented code.
 */
export function markdownBlockReader(options: { indented?: boolean; html?: boolean } = {}): (line: string) => boolean {
  const skipIndented = options.indented ?? true;
  const skipHtml = options.html ?? true;
  // `extra` is how far the item's text sits past the parent edge. The edge is column 0, or just after
  // the quote markers and outer items matched on this line.
  const boxes: ({ kind: "quote" } | { kind: "item"; extra: number; ordered: boolean; blankFirst?: boolean })[] = [];
  let fence: { marker: string; len: number; depth: number } | null = null;
  let html: { end: RegExp | null; depth: number } | null = null;
  /** A paragraph is open, so the next line may continue it without repeating list or quote markers. */
  let paragraph = false;

  // Stop at `goal`. A tab that would pass it is left in place, so the columns past `goal` still
  // count for the next container. Callers that outrun a short line raise the column themselves.
  const advanceTo = (line: string, pos: number, col: number, goal: number) => {
    while (pos < line.length && col < goal) {
      const ch = line[pos];
      if (ch !== " " && ch !== "\t") break;
      const w = ch === "\t" ? 4 - (col % 4) : 1;
      if (col + w > goal) return { pos, col: goal };
      col += w;
      pos++;
    }
    return { pos, col };
  };
  // `opening` stops at three columns before `>`. After `>`, at most one column of optional padding
  // is consumed (`advanceTo(..., c + 1)`), so a tab preserves its unused columns for content
  // indentation or nested containers. A tab an outer list or quote has already partly used
  // contributes only the columns left, counted from the column where the outer container stopped.
  const takeQuote = (line: string, pos: number, col: number, opening: boolean) => {
    let i = pos, c = col, used = 0;
    while (i < line.length && (line[i] === " " || line[i] === "\t")) {
      const w = line[i] === "\t" ? 4 - (c % 4) : 1;
      if (opening && used + w > 3) return null;
      used += w;
      c += w;
      i++;
    }
    if (line[i] !== ">") return null;
    i++;
    c++;
    return advanceTo(line, i, c, c + 1);
  };
  /** How far `line` stays inside `boxes`, and the cursor at the edge of the last one that continued. */
  const matchPrefix = (line: string) => {
    let pos = 0, col = 0, n = 0;
    for (const box of boxes) {
      if (box.kind === "item") {
        const need = col + box.extra;
        const here = indentOf(line.slice(pos), col);
        if (!here.rest) {
          if (box.blankFirst) break;
          n++;
          const at = advanceTo(line, pos, col, need);
          pos = at.pos;
          col = Math.max(at.col, need);
          continue;
        }
        if (here.indent >= need) {
          n++;
          const at = advanceTo(line, pos, col, need);
          pos = at.pos;
          col = Math.max(at.col, need);
          continue;
        }
        break;
      }
      const quote = takeQuote(line, pos, col, false);
      if (!quote) break;
      pos = quote.pos;
      col = quote.col;
      n++;
    }
    const rest = indentOf(line.slice(pos), col);
    return { n, pos, col, indent: rest.indent, text: rest.rest };
  };
  /**
   * From the parent edge, open quotes and list items, and a fence, indented code or HTML block if the
   * line starts one. `carried` is true while the paragraph open before this line still reaches the
   * edge: a setext underline ends it, four columns of indent continues it instead of starting indented
   * code, and a type 7 HTML block cannot interrupt it.
   */
  const open = (line: string, pos: number, col: number, carried: boolean): boolean => {
    let failCh = "", failAt = -1;
    for (;;) {
      const edge = col;
      const here = indentOf(line.slice(pos), col);
      if (!here.rest) { paragraph = false; return false; }
      if (here.indent - edge > 3) {
        paragraph = carried;
        return skipIndented && !carried;
      }
      if (isFence(here.rest)) {
        const f = FENCE.exec(here.rest)!;
        fence = { marker: f[1][0], len: f[1].length, depth: boxes.length };
        paragraph = false;
        return true;
      }
      if (skipHtml) {
        const htmlBlock = matchHtmlBlock(here.rest, carried);
        if (htmlBlock) {
          if (htmlBlock.end === null || !htmlBlock.end.test(here.rest)) {
            html = { end: htmlBlock.end, depth: boxes.length };
          }
          paragraph = false;
          return true;
        }
      }
      if (ATX.test(here.rest)) { paragraph = false; return false; }
      const quote = takeQuote(line, pos, col, true);
      if (quote) {
        boxes.push({ kind: "quote" });
        pos = quote.pos;
        col = quote.col;
        carried = false;
        continue;
      }
      // A setext underline ends the paragraph it continues. A thematic break takes precedence over a
      // bullet list marker (`- - -`) and ends any paragraph.
      if (carried && SETEXT.test(here.rest)) { paragraph = false; return false; }
      const thematicCh = here.rest[0];
      if (thematicCh === "-" || thematicCh === "*" || thematicCh === "_") {
        const textStart = line.length - here.rest.length;
        if (!(thematicCh === failCh && textStart < failAt)) {
          const res = thematicEnd(line, textStart);
          if (res === true) { paragraph = false; return false; }
          failCh = thematicCh;
          failAt = res;
        }
      }
      const marker = LIST_MARK.exec(here.rest);
      if (!marker || (carried && !breakingBullet(here.rest, false) && !breakingOrdered(here.rest, false))) {
        paragraph = !carried && LINK_REF.test(here.rest) ? false : true;
        return false;
      }
      let at = pos;
      while (at < line.length && (line[at] === " " || line[at] === "\t")) at++;
      const afterCol = here.indent + marker[0].length;
      const after = indentOf(line.slice(at + marker[0].length), afterCol);
      const basic = afterCol + 1;
      const content = !after.rest || after.indent >= afterCol + 5 ? basic : after.indent;
      const head = marker[0][0];
      const ordered = head >= "0" && head <= "9";
      boxes.push({ kind: "item", extra: content - edge, ordered, blankFirst: !after.rest });
      if (!after.rest) { paragraph = false; return false; }
      const next = advanceTo(line, at + marker[0].length, afterCol, content);
      pos = next.pos;
      col = Math.max(next.col, content);
      carried = false;
    }
  };
  /** A lazy line ends the paragraph when a block starts within three columns of the failed container. */
  const interrupts = (matched: { col: number; indent: number; text: string }) => {
    if (!matched.text) return true;
    if (matched.indent - matched.col >= 4) return false;
    const text = matched.text;
    if (ATX.test(text) || isFence(text) || text[0] === ">" || (skipHtml && matchHtmlBlock(text, true) !== null)) return true;
    const inBullet = boxes.some((box) => box.kind === "item" && !box.ordered);
    const inOrdered = boxes.some((box) => box.kind === "item" && box.ordered);
    return breakingBullet(text, inBullet) || breakingOrdered(text, inOrdered) || isThematic(text);
  };

  return (line) => {
    const matched = matchPrefix(line);
    if (fence) {
      if (matched.n === fence.depth) {
        const f = FENCE.exec(matched.text);
        if (f && matched.indent - matched.col <= 3 && f[1][0] === fence.marker && f[1].length >= fence.len && !f[2].trim()) {
          fence = null;
          paragraph = false;
        }
        return true;
      }
      fence = null; // a quote or list item around it ended; read this line as its own blocks
      paragraph = false;
    }
    if (html) {
      if (matched.n === html.depth) {
        if (html.end === null) {
          if (!matched.text) {
            html = null;
            paragraph = false;
            boxes.length = matched.n;
            return false;
          }
          return true;
        }
        if (html.end.test(line.slice(matched.pos))) {
          html = null;
          paragraph = false;
        }
        return true;
      }
      html = null; // a quote or list item around it ended; read this line as its own blocks
      paragraph = false;
    }
    // The paragraph keeps every container the line dropped, until a block interrupts it.
    if (paragraph && matched.n < boxes.length && !interrupts(matched)) return false;
    const carried = paragraph && matched.n === boxes.length;
    boxes.length = matched.n;
    if (matched.text) {
      for (let i = 0; i < matched.n; i++) {
        const box = boxes[i];
        if (box.kind === "item") box.blankFirst = false;
      }
    }
    return open(line, matched.pos, matched.col, carried);
  };
}

/**
 * Blank CommonMark inline code on one line (a backtick run closed by a later
 * run of the same length). The result is the same length, so match indexes
 * still point into the original line. An unclosed run is left as written.
 */
function maskInlineCode(line: string): string {
  if (!line.includes("`")) return line;
  const chars = line.split("");
  let i = 0;
  while (i < chars.length) {
    if (chars[i] !== "`") {
      i++;
      continue;
    }
    const start = i;
    while (i < chars.length && chars[i] === "`") i++;
    const n = i - start;
    let j = i;
    let end = -1;
    while (j < chars.length) {
      if (chars[j] !== "`") {
        j++;
        continue;
      }
      const run = j;
      while (j < chars.length && chars[j] === "`") j++;
      if (j - run === n) {
        end = j;
        break;
      }
    }
    if (end >= 0) {
      for (let k = start; k < end; k++) chars[k] = " ";
      i = end;
    }
  }
  return chars.join("");
}

/**
 * Files that moved, for one rewrite pass: old path to new path, with the
 * snapshots a link resolves in before the move and is written against after it.
 */
export interface LinkMoves {
  /** Old path to new path, and the move's place in the order one pass per moved file would apply them. */
  moved: ReadonlyMap<string, { to: string; order: number }>;
  before: NoteLike[];
  after: NoteLike[];
}

/**
 * The vault's files before and after a move, each list in the vault's own order: of two notes a link could open, the first
 * wins. `at` says where each file of `before` is now. With it a rewrite also keeps the links to files that did not move on
 * those files, as Obsidian does (S1208 TI): a note that takes another note's name would take its `[[links]]`, and a note
 * that changes folder would lose what its own `../` links open. Every link written is one that opens its file in `after`.
 */
export interface KeptFiles {
  before: NoteLike[];
  after: NoteLike[];
  at: ReadonlyMap<string, string>;
}

/** One rewritten link, as indexes into the text `rewriteLinks` was given. `text` is the new target. */
export interface LinkSpan {
  at: number;
  end: number;
  text: string;
}

const noteLists = new WeakMap<NoteLike[], NoteLike[]>();
/** The notes among `files`, the same array for the same `files`. */
function notesIn(files: NoteLike[]): NoteLike[] {
  let notes = noteLists.get(files);
  if (!notes) noteLists.set(files, (notes = files.filter((n) => isNoteFile(n.path))));
  return notes;
}
/** The file a link opens: a note if there is one, else any file (Workspace.resolve). An embed shows any file (editorHost.ts). */
export const opens = (target: string, from: string, files: NoteLike[], embed: boolean) =>
  (embed ? null : resolveLink(target, from, notesIn(files))) ?? resolveLink(target, from, files);

/**
 * Rewrite the links in `text` (the note at `from`) that point at `oldPath`
 * so they point at `newPath`, keeping each link's heading and display text.
 * `before` and `after` are the vault's notes before and after the move.
 * Returns the new text and how many links changed. Fenced code (CommonMark:
 * at most three spaces, a closer at least as long, no backtick in a backtick
 * info string) and inline code of any backtick length are left alone.
 * A trailing CR is dropped before the fence pattern, as in `tagsInText`:
 * `.` does not match CR, so a CRLF fence line would otherwise not match.
 * A link in the note's properties is read and written as its YAML has it.
 *
 * The second form takes every move at once (a folder move): one pass over
 * the text. It writes what one pass per move, in `order`, would have written:
 * a link takes the earliest move it resolves to (in that move's group), and
 * the rewritten link is then offered to the later moves, which may move it
 * again. Each of those steps counts as a changed link, as each pass did.
 * `fromAfter` is where `from` is after the move. With `keep`, a link only
 * takes the move of the file it opens, a link that no move takes is rewritten
 * too when it would open another file, or none, now, and one a move takes is
 * written another way when that one would.
 */
export function rewriteLinks(
  text: string,
  from: string,
  oldPath: string,
  newPath: string,
  before: NoteLike[],
  after: NoteLike[],
  style: LinkStyle,
  /** Where the linking note is after the move (it may have moved with a folder). */
  fromAfter?: string,
  /** Filled with each rewritten target, so a caller can splice those bytes and leave the rest. */
  spans?: LinkSpan[],
): { text: string; count: number };
export function rewriteLinks(text: string, from: string, moves: readonly LinkMoves[], style: LinkStyle, fromAfter: string, written?: (link: WrittenLink) => void, keep?: KeptFiles, spans?: LinkSpan[]): { text: string; count: number };
export function rewriteLinks(
  text: string,
  from: string,
  ...args: [string, string, NoteLike[], NoteLike[], LinkStyle, string?, LinkSpan[]?] | [readonly LinkMoves[], LinkStyle, string, ((link: WrittenLink) => void)?, KeptFiles?, LinkSpan[]?]
): { text: string; count: number } {
  let groups: readonly LinkMoves[], style: LinkStyle, fromAfter: string;
  let written: ((link: WrittenLink) => void) | undefined, keep: KeptFiles | undefined, spans: LinkSpan[] | undefined;
  if (typeof args[0] !== "string") [groups, style, fromAfter, written, keep, spans] = args as [readonly LinkMoves[], LinkStyle, string, ((link: WrittenLink) => void)?, KeptFiles?, LinkSpan[]?];
  else {
    const [oldPath, newPath, before, after, linkStyle, to, spanOut] = args as [string, string, NoteLike[], NoteLike[], LinkStyle, string?, LinkSpan[]?];
    groups = [{ moved: new Map([[oldPath, { to: newPath, order: 0 }]]), before, after }];
    style = linkStyle;
    fromAfter = to ?? (from === oldPath ? newPath : from);
    spans = spanOut;
  }
  const indexed = groups.map((g) => ({ ...g, index: indexNotes(g.before) }));
  /** The first move after `after` (in order) that `target` resolves to, of the file now at `only` if given: the new link path, or null. */
  const next = (target: string, after: number, only?: string | null): { path: string; order: number; to: string } | null => {
    let best: { to: string; order: number; after: NoteLike[] } | null = null;
    for (const g of indexed) {
      const hit = resolveIndexed(g.index, target, from);
      const m = hit === null ? undefined : g.moved.get(hit);
      if (m && m.order > after && (only === undefined || m.to === only) && (!best || m.order < best.order)) best = { ...m, after: g.after };
    }
    return best && { path: linkPath(best.to, fromAfter, best.after, style.format), order: best.order, to: best.to };
  };
  /** Where the file that the link `was` opened before the move is now. Undefined without `keep`, null when it opened none. */
  const fileOf = (was: string, embed: boolean) => keep && (keep.at.get(opens(was, from, keep.before, embed) ?? "") ?? null);
  /**
   * `to` is the file a link must open now. With a path for it when `now`, what the moves made of the link, opens another:
   * in the style asked for if that one opens it, else its whole path, or from the note's own folder.
   */
  const settle = (to: string | null | undefined, now: string, embed: boolean, spell: (path: string) => string): { to: string; path?: string } | null => {
    if (!keep || !to) return null;
    const { after } = keep;
    const lands = (target: string) => opens(target, fromAfter, after, embed) === to;
    if (lands(now)) return { to };
    const near = relativePath(parentDir(fromAfter), to);
    const own = near.startsWith("../") ? near : `./${near}`;
    const paths = [linkPath(to, fromAfter, isNoteFile(to) ? notesIn(after) : after, style.format), ...(style.format === "relative" ? [own, to] : [to, own])];
    return { to, path: paths.find((path) => lands(spell(path))) ?? paths[0] };
  };
  let count = 0;
  const lines = text.split("\n");
  const skip = markdownBlockReader();
  const frontEnd = frontmatterClose(lines);
  const yaml = yamlTexts(lines);
  let lineAt = 0;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.replace(/\r$/, "");
    const atLine = lineAt;
    lineAt += raw.length + 1;
    if (i > frontEnd && skip(line)) continue;
    if (!line.includes("[[") && !line.includes("](")) continue;
    // Skip inline code spans by blanking them while matching.
    const masked = maskInlineCode(line);
    let out = "";
    let last = 0;
    const edits: { at: number; end: number; text: string; steps: number }[] = [];
    for (const m of masked.matchAll(WIKILINK)) {
      const start = m.index! + m[1].length + 2, end = start + m[2].length;
      const kind = yaml(i, start);
      let target = fromYaml(line.slice(start, end), kind);
      const embed = m[1] === "!", file = fileOf(target, embed);
      let steps = 0;
      let dest = "";
      for (let order = -1; target.trim(); steps++) {
        if (steps && /[\]|#\n]/.test(target)) break; // the next pass would read a different link
        const to = next(target, order, steps ? undefined : file);
        if (!to) break;
        target = stripMd(to.path);
        order = to.order;
        dest = to.to;
      }
      const settled = settle(file, target, embed, stripMd);
      if (settled) dest = settled.to;
      if (settled?.path !== undefined) {
        target = stripMd(settled.path);
        steps ||= 1;
      }
      if (!steps) continue;
      const text = toYaml(target, kind, line.slice(start, end));
      written?.({ wiki: true, embed, target, to: dest, ...(text === null && { unwritable: true }) });
      if (text !== null) edits.push({ at: start, end, text, steps });
    }
    for (const m of masked.matchAll(MDLINK)) {
      const link = linkText(masked, m.index!);
      if (!link) continue;
      const angle = m[1] !== undefined;
      const start = m.index! + (angle ? 3 : 2);
      const end = start + (m[1] ?? m[2]).length;
      const kind = yaml(i, start);
      let dest = fromYaml(line.slice(start, end), kind);
      if (/^[a-z][a-z0-9+.-]*:/i.test(dest)) continue; // a URL is not a link
      let steps = 0;
      let moved = "";
      const spell = (path: string) => (angle ? angleDest(path) : encodeDest(path, /\\[()]/.test(dest)));
      const point = (path: string) => {
        const hash = dest.indexOf("#");
        dest = spell(path) + (hash < 0 ? "" : dest.slice(hash));
      };
      const bare = () => dest.split("#", 1)[0];
      const embed = link === "embed", file = fileOf(bare(), embed);
      for (let order = -1; ; steps++) {
        const to = next(bare(), order, steps ? undefined : file);
        if (!to) break;
        point(to.path);
        moved = to.to;
        order = to.order;
      }
      const settled = settle(file, bare(), embed, spell);
      if (settled) moved = settled.to;
      if (settled?.path !== undefined) {
        point(settled.path);
        steps ||= 1;
      }
      if (!steps) continue;
      const text = toYaml(dest, kind, line.slice(start, end));
      written?.({ wiki: false, embed, target: dest, to: moved, ...(text === null && { unwritable: true }) });
      if (text !== null) edits.push({ at: start, end, text, steps });
    }
    if (!edits.length) continue;
    edits.sort((a, b) => a.at - b.at);
    for (const e of edits) {
      if (e.at < last) continue;
      out += line.slice(last, e.at) + e.text;
      last = e.end;
      count += e.steps;
      spans?.push({ at: atLine + e.at, end: atLine + e.end, text: e.text });
    }
    lines[i] = out + line.slice(last) + (raw === line ? "" : "\r");
  }
  return { text: lines.join("\n"), count };
}
