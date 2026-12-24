// Find a heading by its visible text, for links that carry #heading, or a
// block by its id, for links that carry #^id.

import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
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

/** The headings links reach: `#` lines and underlined ones; not a line of code, nor the properties (the lines before `body`), whose closing --- is an underline to the parser. */
export const noteHeadings = (tree: Tree, doc: Text, body = 0): NoteHeading[] =>
  headingsFromTree(tree, doc).filter((h) => h.from >= body)
    .map(({ source, underlined, level, from, last }) => ({ label: underlined ? withoutId(source) : headingLabel(source), level, from: doc.lineAt(from).from, last: doc.lineAt(last).from }));

/** Whether a "^id" found in the line that starts at `from` is a heading's own text: all there is of it, or not at its end. "Title ^id" has an id, "^id" underlined is a title. */
export const isHeadingText = (headings: readonly NoteHeading[], from: number, id: string) =>
  headings.some((h) => from >= h.from && (from < h.last || (from === h.last && h.label.toLowerCase() === id.toLowerCase())));

/** Those of a note in an editor, down to `to`. */
export const headingsIn = (state: EditorState, to = state.doc.length) =>
  noteHeadings(ensureSyntaxTree(state, to, 1000) ?? syntaxTree(state), state.doc, state.field(frontmatterField, false)?.end);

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
 * (`findBlock`), or of the heading that reads so when none does. A standalone id on line 1 resolves
 * there; blank lines above an id are skipped, and with no block above it
 * the id does not resolve.
 */
export function headingPos(state: EditorState, target: string): number | null {
  const headings = headingsIn(state), id = looseBlock(target);
  const heading = () => findHeading(headings, target)?.from ?? null, block = () => (id ? blockPos(state.doc, id, headings) : null);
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

/**
 * The line (from 0) that carries a block's "^id", at its end or alone: jumps and embeds both ask here. The first in any
 * case, unless one has it as it is written. An id in a code fence is none, nor is a heading's own text.
 */
export function findBlock(lines: readonly string[], headings: readonly NoteHeading[], id: string): { at: number; fenced: ReturnType<typeof codeFenceMask> } | null {
  const fenced = codeFenceMask(lines), want = id.toLowerCase();
  let first = -1;
  for (let i = 0, from = 0; i < lines.length; from += lines[i].length + 1, i++) {
    const text = lines[i].trimEnd(), own = text.slice(-id.length), before = text.slice(0, -id.length);
    if (own.toLowerCase() !== want || (before.trim() && !before.endsWith(" ")) || fenced.inside[i] || isHeadingText(headings, from, id)) continue;
    if (own === id) return { at: i, fenced };
    if (first < 0) first = i;
  }
  return first < 0 ? null : { at: first, fenced };
}

/** Offset of the block named by "^id". */
function blockPos(doc: Text, id: string, headings: readonly NoteHeading[]): number | null {
  const lines = [...doc.iterLines()], found = findBlock(lines, headings, id);
  if (!found) return null;
  const { at, fenced } = found, start = (line: number) => doc.line(line + 1).from;
  if (lines[at].trimEnd().slice(0, -id.length).endsWith(" ")) return start(at);
  let top = at - 1;
  while (top >= 0 && !lines[top].trim()) top--;
  if (top < 0) return at === 0 ? 0 : null;
  // The opener recorded while scanning, so a longer closer or a content
  // line that merely starts with the marker does not move the block.
  if (fenced.inside[top]) top = fenced.start[top];
  else while (top > 0 && lines[top - 1].trim() && !fenced.inside[top - 1]) top--;
  return start(top);
}
