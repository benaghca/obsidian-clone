// Find a heading by its visible text, for links that carry #heading, or a
// block by its id, for links that carry #^id.

import { ensureSyntaxTree, language, syntaxTree } from "@codemirror/language";
import type { EditorState, Text } from "@codemirror/state";
import type { Tree } from "@lezer/common";
import { frontmatterField } from "./frontmatter";
import { headingsFromTree } from "./outline";

const withoutId = (text: string) => text.replace(/[ \t]+\^[a-zA-Z0-9-]+[ \t]*$/, "");
/** Heading source without ATX markers or a trailing block ID. */
export const headingLabel = (text: string) => withoutId(text.replace(/^#{1,6}[ \t]*/, "")).replace(/[ \t]+#+[ \t]*$/, "").trim();
/** Obsidian drops pipes and collapses spaces in heading link targets. */
export const headingTarget = (text: string) => text.replace(/\|/g, "").replace(/\s+/g, " ").trim();
/** The same without what means something else in a target: a # divides it ("A#B" is B under A), and a ^ begins a block's id. "C# notes" is "C notes". */
const plainTarget = (text: string) => headingTarget(text.replace(/[#^]/g, " "));

const lastPart = (target: string) => target.split("#").pop()!.trim();
/** Whether a link's "#..." target names a block ("^id", or "A#^id") rather than a heading, whose text may start with a ^ too. */
export const isBlockTarget = (target: string) => /^\^[a-zA-Z0-9-]+$/.test(lastPart(target));
/** The "^..." of a target that no heading answers to: an id Obsidian would not take, but Grove has always followed. */
export const looseBlock = (target: string) => /^\^\S+$/.exec(lastPart(target))?.[0];

export interface NoteHeading {
  /** Its text as links write it. */
  label: string;
  level: number;
  /** Start of its line, and of the last line of its text, which an underlined one may have more of. */
  from: number;
  last: number;
}

/** The headings links reach: `#` lines and underlined ones, not a line of code. */
export const noteHeadings = (tree: Tree, doc: Text): NoteHeading[] =>
  headingsFromTree(tree, doc)
    .map(({ source, underlined, level, from, last }) => ({ label: underlined ? withoutId(source) : headingLabel(source), level, from: doc.lineAt(from).from, last: doc.lineAt(last).from }));

/** Whether a "^id" found in the line that starts at `from` is a heading's own text: all there is of it, or not at its end. "Title ^id" has an id, "^id" underlined is a title. */
export const isHeadingText = (headings: readonly NoteHeading[], from: number, id: string) =>
  headings.some((h) => from >= h.from && (from < h.last || (from === h.last && h.label.toLowerCase() === id.toLowerCase())));

/** Where a note's text starts, after its properties: those hold no heading and no block. */
function bodyStart(state: EditorState): number {
  const fm = state.field(frontmatterField, false);
  return fm ? Math.min(fm.end + 1, state.doc.length) : 0;
}

/** The headings of a note in an editor, down to `to`. */
export function headingsIn(state: EditorState, to = state.doc.length): NoteHeading[] {
  const { doc } = state, tree = ensureSyntaxTree(state, to, 1000) ?? syntaxTree(state), body = bodyStart(state);
  const first = tree.topNode.childAfter(body);
  if (!first || first.from >= body) return noteHeadings(tree, doc).filter((h) => h.from >= body);
  // The parser takes the properties for markdown, and a fence, formula or HTML in one has run on into the text: that is read by itself, as embeds do.
  const text = doc.slice(body);
  return noteHeadings(state.facet(language)!.parser.parse(text.toString()), text).map((h) => ({ ...h, from: h.from + body, last: h.last + body }));
}

/**
 * The heading a #target means: jumps, embeds and bookmarks all ask here. The first with that text, in any case; "A#B"
 * means B, or else a heading with a # in its own text. Only when there is none, one that has the text but for a # or ^:
 * "C notes" is a heading of that name before it is "C# notes".
 */
export function findHeading(headings: readonly NoteHeading[], target: string): NoteHeading | undefined {
  const find = (form: (label: string) => string, text: string) => {
    const want = headingTarget(text).toLowerCase();
    return want ? headings.find((h) => form(h.label).toLowerCase() === want) : undefined;
  };
  const parts = target.split("#");
  for (let i = parts.length - 1; i >= 0; i--) {
    const found = find(headingTarget, parts.slice(i).join("#"));
    if (found) return found;
  }
  return find(plainTarget, lastPart(target));
}

/** The #target that leads back to this heading, as Obsidian writes it if that does; null when each one leads somewhere else in the note, or names a block. */
export function targetOf(state: EditorState, { label, from }: NoteHeading): string | null {
  const headings = headingsIn(state);
  return [plainTarget(label), headingTarget(label)].find((target) => !isBlockTarget(target) && findHeading(headings, target)?.from === from) ?? null;
}

/**
 * Start of the line a link's "#..." names: a heading's (`findHeading`), or for
 * "^id" that of the block carrying an inline or standalone ID
 * (`findBlock`), or of the heading that reads so when none does. In a
 * paragraph of several lines, an inline ID's own line.
 */
export function headingPos(state: EditorState, target: string): number | null {
  const headings = headingsIn(state), id = looseBlock(target);
  const heading = () => findHeading(headings, target)?.from ?? null, block = () => (id ? blockPos(state, id, headings) : null);
  return isBlockTarget(target) ? block() ?? heading() : heading() ?? block();
}

/**
 * Whether each line is a code-fence line or inside one, and the opener of
 * that fence (`start[i]`, or -1). Same rule as `Fences` in linksTags.ts
 * (CommonMark: at most three spaces, a matching marker at least as long,
 * nothing after a closer). A longer closer still belongs to the shorter opener.
 */
export function codeFenceMask(lines: readonly string[]): { inside: boolean[]; start: number[] } {
  const inside = new Array<boolean>(lines.length);
  const start = new Array<number>(lines.length).fill(-1);
  let open: { marker: string; len: number; at: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const m = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(lines[i].replace(/\r$/, ""));
    if (open) {
      inside[i] = true;
      start[i] = open.at;
      if (m && m[1][0] === open.marker && m[1].length >= open.len && !m[2].trim()) open = null;
    } else if (m && !(m[1][0] === "`" && m[2].includes("`"))) {
      open = { marker: m[1][0], len: m[1].length, at: i };
      inside[i] = true;
      start[i] = i;
    } else inside[i] = false;
  }
  return { inside, start };
}

/** A block that has an id: its lines, `first` to `last`, and the one with the id, `at`, which stands `alone` below the block or ends one of its lines. All from 0. */
export interface NoteBlock {
  first: number;
  last: number;
  at: number;
  alone: boolean;
}

/**
 * The block a "^id" names in the `lines` of a note's text, its properties left out: jumps and embeds both ask here. The
 * first with it in any case, unless one has it as it is written. An id in a code fence is none, nor is a heading's own
 * text (`headings` count from `base`, where the lines start). One that stands alone names the block above it, blank
 * lines skipped, a code fence as a whole; on the first line it is an empty block, and below nothing but blank lines none.
 */
export function findBlock(lines: readonly string[], headings: readonly NoteHeading[], id: string, base = 0): NoteBlock | null {
  const fenced = codeFenceMask(lines), want = id.toLowerCase();
  let at = -1;
  for (let i = 0, from = base; i < lines.length; from += lines[i].length + 1, i++) {
    const text = lines[i].trimEnd(), own = text.slice(-id.length), before = text.slice(0, -id.length);
    if (own.toLowerCase() !== want || (before.trim() && !before.endsWith(" ")) || fenced.inside[i] || isHeadingText(headings, from, id)) continue;
    if (at < 0 || own === id) at = i;
    if (own === id) break;
  }
  if (at < 0) return null;
  const inPara = (i: number) => !fenced.inside[i] && !!lines[i]?.trim() && !/^#{1,6}\s/.test(lines[i]);
  const alone = lines[at].trim().length === id.length;
  let first = at, last = at;
  if (alone) {
    if (!at) return { first: 0, last: -1, at, alone };
    do last--; while (last >= 0 && !lines[last].trim());
    if (last < 0) return null;
    // The opener recorded while scanning, so a longer closer or a content
    // line that merely starts with the marker does not move the block.
    first = fenced.inside[last] ? fenced.start[last] : last;
  }
  if (!fenced.inside[last]) while (inPara(first - 1)) first--;
  if (!alone) while (inPara(last + 1)) last++;
  return { first, last, at, alone };
}

/** Offset of the block named by "^id". */
function blockPos(state: EditorState, id: string, headings: readonly NoteHeading[]): number | null {
  const base = bodyStart(state), top = state.doc.lineAt(base).number, block = findBlock([...state.doc.iterLines(top)], headings, id, base);
  return block && state.doc.line(top + (block.alone ? block.first : block.at)).from;
}
