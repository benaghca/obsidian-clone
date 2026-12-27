// Internal links: how a new link to a note is written (Settings → Files and
// links: "New link format" and "Use [[Wikilinks]]"), how a link's target
// finds its note, and rewriting the links to a note when it is renamed
// ("Automatically update internal links"). Free of the DOM.

import { fileName, isNoteFile, parentDir } from "../paths";
import { fromYaml, toYaml, yamlTexts } from "./yamlText";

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

/** The columns of white space `text` starts with (a tab goes to the next multiple of four), and the text after it. */
function indentOf(text: string, column = 0): { indent: number; rest: string } {
  let i = 0;
  for (; text[i] === " " || text[i] === "\t"; i++) column += text[i] === "\t" ? 4 - (column % 4) : 1;
  return { indent: column, rest: text.slice(i) };
}

/**
 * Tells, line by line, which lines of a note are fenced code (the fences included). A fence lives in the
 * quotes and list items around it, and ends when one of them ends. Those containers are read outside in,
 * so a quote marker is checked against the list that encloses it before the fence is allowed to continue:
 * a marker that has stepped out of the item ends the item and the fence, and the line is read again, so
 * it can open a fence of its own (S1208 TK r3). A quotation nested in a list item does not drop that item,
 * so a fence after the quotation, still indented with the item, stays code (S1208 TK r2).
 *
 * A new quote, list or fence marker is at most three columns from the edge of the container it is opening
 * in. A quote that is already open continues when `>` is the first non-space, however far in, which is how
 * the editor's Markdown parser keeps the block. A list item's content column is measured from that edge,
 * so it follows a quote marker that does or doesn't take its optional space.
 *
 * A tab advances to the next multiple of four. A list, quote or fence that needs only some of those
 * columns leaves the rest for whatever is nested in it: the cursor stays on the tab (S1208 TK r4).
 * Obsidian indents a nested list with a tab, and one tab can be enough for two items. The optional
 * space after `>` may be a tab. A quote that is opening leaves that tab as indent; a quote that is
 * already open takes every column of it.
 */
function fenceReader(): (line: string) => boolean {
  // `extra` is how far the item's text sits past the parent edge. The edge is column 0, or just after
  // the quote markers and outer items matched on this line.
  const boxes: ({ kind: "quote" } | { kind: "item"; extra: number })[] = [];
  let fence: { marker: string; len: number; depth: number } | null = null;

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
  // `opening` stops at three columns, and takes one real space after `>`. A tab there stays indent
  // in front of the next marker. A quote already open takes the next tab as its optional space and
  // keeps every column of that tab, as the editor's parser does. A tab an outer list has already
  // partly used contributes only the columns left, counted from the column where the list stopped.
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
    if (line[i] === " " || (!opening && line[i] === "\t")) {
      c += line[i] === "\t" ? 4 - (c % 4) : 1;
      i++;
    }
    return { pos: i, col: c };
  };
  /** How far `line` stays inside `boxes`, and the cursor at the edge of the last one that continued. */
  const matchPrefix = (line: string) => {
    let pos = 0, col = 0, n = 0;
    for (const box of boxes) {
      if (box.kind === "item") {
        const need = col + box.extra;
        const here = indentOf(line.slice(pos), col);
        if (!here.rest || here.indent >= need) {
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
  /** From the parent edge, open quotes and list items, and a fence if the line starts one. */
  const open = (line: string, pos: number, col: number): boolean => {
    for (;;) {
      const edge = col;
      const here = indentOf(line.slice(pos), col);
      if (!here.rest || here.indent - edge > 3) return false;
      const f = FENCE.exec(here.rest);
      if (f && !(f[1][0] === "`" && f[2].includes("`"))) {
        fence = { marker: f[1][0], len: f[1].length, depth: boxes.length };
        return true;
      }
      const quote = takeQuote(line, pos, col, true);
      if (quote) {
        boxes.push({ kind: "quote" });
        pos = quote.pos;
        col = quote.col;
        continue;
      }
      const marker = LIST_MARK.exec(here.rest);
      if (!marker) return false;
      let at = pos;
      while (at < line.length && (line[at] === " " || line[at] === "\t")) at++;
      const afterCol = here.indent + marker[0].length;
      const after = indentOf(line.slice(at + marker[0].length), afterCol);
      const basic = afterCol + 1;
      const content = !after.rest || after.indent >= afterCol + 5 ? basic : after.indent;
      boxes.push({ kind: "item", extra: content - edge });
      if (!after.rest) return false;
      const next = advanceTo(line, at + marker[0].length, afterCol, content);
      pos = next.pos;
      col = Math.max(next.col, content);
    }
  };

  return (line) => {
    const matched = matchPrefix(line);
    if (fence) {
      if (matched.n === fence.depth) {
        const f = FENCE.exec(matched.text);
        if (f && matched.indent - matched.col <= 3 && f[1][0] === fence.marker && f[1].length >= fence.len && !f[2].trim()) fence = null;
        return true;
      }
      fence = null; // a quote or list item around it ended; read this line as its own blocks
    }
    boxes.length = matched.n;
    return open(line, matched.pos, matched.col);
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
): { text: string; count: number };
export function rewriteLinks(text: string, from: string, moves: readonly LinkMoves[], style: LinkStyle, fromAfter: string, written?: (link: WrittenLink) => void, keep?: KeptFiles): { text: string; count: number };
export function rewriteLinks(
  text: string,
  from: string,
  ...args: [string, string, NoteLike[], NoteLike[], LinkStyle, string?] | [readonly LinkMoves[], LinkStyle, string, ((link: WrittenLink) => void)?, KeptFiles?]
): { text: string; count: number } {
  let groups: readonly LinkMoves[], style: LinkStyle, fromAfter: string;
  let written: ((link: WrittenLink) => void) | undefined, keep: KeptFiles | undefined;
  if (typeof args[0] !== "string") [groups, style, fromAfter, written, keep] = args as [readonly LinkMoves[], LinkStyle, string, ((link: WrittenLink) => void)?, KeptFiles?];
  else {
    const [oldPath, newPath, before, after, linkStyle, to] = args as [string, string, NoteLike[], NoteLike[], LinkStyle, string?];
    groups = [{ moved: new Map([[oldPath, { to: newPath, order: 0 }]]), before, after }];
    style = linkStyle;
    fromAfter = to ?? (from === oldPath ? newPath : from);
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
  const fenced = fenceReader();
  const yaml = yamlTexts(lines);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const line = raw.replace(/\r$/, "");
    if (fenced(line)) continue;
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
    }
    lines[i] = out + line.slice(last) + (raw === line ? "" : "\r");
  }
  return { text: lines.join("\n"), count };
}
