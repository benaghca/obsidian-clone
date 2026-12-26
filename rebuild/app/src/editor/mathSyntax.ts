// Math in notes: $inline$, $$display$$ and \(inline\), and blocks that open
// with $$ (or \[) on a line of their own. Lezer markdown nodes, in the same
// shape as wikilinks and highlights, so Live Preview, Reading view, rendered
// cards and the block list all find math in the one syntax tree.
//
//   InlineMath   a formula inside a line, MathMark at each end
//   MathBlock    lines from an opening $$ (or \[) to a line ending in the close
//
// Rules, as Obsidian's: `$` opens only when a non-space follows it, closes
// only after a non-space and not before a digit, so "costs $5 and $10" stays
// text. A `$` after a backslash is text. Code, comments and frontmatter are
// parsed first by their own nodes, so math never starts inside them. A block
// that never closes is not a block (typing `$$` must not turn the rest of
// the note into a formula), and a formula never crosses a line break unless
// it is a block.
//
// Trade-off: while a `$$` opener has no closer, the lines from it to the next
// blank line (or code fence or %% comment) are read as one plain paragraph, so
// a heading or list among them shows as text; and a `$$` line directly under
// text starts a new paragraph. That keeps edits in step with a fresh parse.
// `\[` opens a multi-line block only when it is alone on its line.
//
// A block may stand under a list item, indented as its text is, as in
// Obsidian (S1208 TG): it ends where the item does. One that starts on the
// bullet's own line, and one in a quote, stay text.

import { syntaxTree } from "@codemirror/language";
import type { EditorState, Text } from "@codemirror/state";
import { tags as t } from "@lezer/highlight";
import type { SyntaxNode } from "@lezer/common";
import type { BlockContext, InlineContext, Line, MarkdownConfig } from "@lezer/markdown";

const DOLLAR = 36;
const BACKSLASH = 92;
const OPEN_PAREN = 40;
/** How far past a line a formula's closing delimiter is looked for. */
const LOOKAHEAD = 4000;

const INLINE_DOUBLE = /^\$\$((?:\\.|[^\\$\n])+?)\$\$/;
const INLINE_SINGLE = /^\$(?![\s$])((?:\\.|[^\\$\n])*?[^\s\\])\$(?!\d)/;
const INLINE_PAREN = /^\\\(((?:\\.|[^\\\n])+?)\\\)/;

type Input = { length: number; read(from: number, to: number): string };

const FENCE = /^\s*(?:```|~~~)/;
/** The width of a line's leading blanks, tabs to the next multiple of four, as the parser counts them. */
function indentOf(line: string): number {
  let col = 0;
  for (const ch of line) {
    if (ch === " ") col++;
    else if (ch === "\t") col += 4 - (col % 4);
    else break;
  }
  return col;
}
/** Most lines a block may span. */
const BLOCK_LINES = 2000;

/** A delimiter ends a line unless an odd number of backslashes sits before it (`\\$$` is a TeX line break, then the closer). */
function closes(line: string, token: string): boolean {
  if (!line.endsWith(token)) return false;
  let slashes = 0;
  for (let i = line.length - token.length - 1; i >= 0 && line[i] === "\\"; i--) slashes++;
  return slashes % 2 === 0;
}

type Close =
  /** The block ends at `to`, just past its closer. */
  | { closed: true; to: number }
  /** No closer: the opener and the lines up to `to` (which the search read) are plain text. */
  | { closed: false; to: number };

/**
 * Where a block opened at `from` (its opener `open` characters long) closes: just past a delimiter
 * that ends a line. A block never spans a blank line, a code fence or a `%%` comment opener, so an
 * unclosed `$$` cannot pair with a `$$` further down the note and swallow what lies between.
 * Without a closer the result says how far the search read, so the parser can take those lines as
 * one paragraph: an edit anywhere in them then reparses them (Lezer reuses only untouched nodes).
 * Null when the opening line is inline math or text on its own ("$$a$$ and more"). `indent`: under a
 * list item, where its text starts; a line further left has left the item.
 */
function findClose(input: Input, from: number, open: number, token: string, indent: number): Close | null {
  let pos = from + open;
  let last = pos;
  for (let n = 0; n < BLOCK_LINES && pos <= input.length; n++) {
    let end = pos;
    // Read the line in small pieces; most lines are short.
    let line = "";
    while (end < input.length) {
      const chunk = input.read(end, Math.min(input.length, end + 256));
      const nl = chunk.indexOf("\n");
      if (nl >= 0) {
        line += chunk.slice(0, nl);
        end += nl;
        break;
      }
      line += chunk;
      end += chunk.length;
    }
    const trimmed = line.replace(/[ \t\r]+$/, "");
    if (n === 0) {
      // "$$a$$ and more": the closer is not at the line end, so this is inline math, not a block.
      if (closes(trimmed, token)) return { closed: true, to: pos + trimmed.length };
      if (trimmed.includes(token)) return null;
      // `\[TODO] tidy up` is an escaped bracket in prose, not a block: a multi-line `\[` has it alone on its line.
      if (token === "\\]" && trimmed.trim() !== "") return null;
    } else {
      if (trimmed.trim() === "" || indentOf(line) < indent || FENCE.test(trimmed) || (trimmed.trimStart().startsWith("%%") && !trimmed.trimStart().slice(2).includes("%%"))) break;
      if (closes(trimmed, token)) return { closed: true, to: pos + trimmed.length };
    }
    last = end;
    pos = end + 1;
  }
  return { closed: false, to: last };
}

const opensBlock = (line: Line) => line.text.startsWith("$$", line.pos) || line.text.startsWith("\\[", line.pos);

/** Whether a block may open on this line: at the top level, or on a line of its own under a list item (all its contexts are lists). */
function mayOpen(cx: BlockContext, line: Line): boolean {
  if (cx.depth <= 1 || !line.baseIndent) return cx.depth <= 1;
  for (let d = 1; d < cx.depth; d++) if (!/^(?:BulletList|OrderedList|ListItem)$/.test(cx.parentType(d).name)) return false;
  return !line.text.slice(0, line.pos).trim();
}

/** The parse context's input, which the typings keep private. */
const inputOf = (cx: BlockContext) => (cx as unknown as { input: Input }).input;

export const MathSyntax: MarkdownConfig = {
  defineNodes: [
    { name: "InlineMath", style: t.special(t.string) },
    { name: "MathBlock", block: true, style: t.special(t.string) },
    { name: "MathMark", style: t.processingInstruction },
  ],
  parseInline: [
    {
      name: "InlineMath",
      // `\(` would otherwise be an escaped parenthesis.
      before: "Escape",
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== DOLLAR && !(next === BACKSLASH && cx.char(pos + 1) === OPEN_PAREN)) return -1;
        // A formula ends at the line break, so read no further than that.
        let stop = Math.min(cx.end, pos + LOOKAHEAD);
        const nl = cx.slice(pos, stop).indexOf("\n");
        if (nl >= 0) stop = pos + nl;
        const rest = cx.slice(pos, stop);
        const m = next === BACKSLASH ? INLINE_PAREN.exec(rest) : (INLINE_DOUBLE.exec(rest) ?? INLINE_SINGLE.exec(rest));
        if (!m) return -1;
        const mark = next === BACKSLASH || rest[1] === "$" ? 2 : 1;
        const end = pos + m[0].length;
        return cx.addElement(cx.elt("InlineMath", pos, end, [cx.elt("MathMark", pos, pos + mark), cx.elt("MathMark", end - mark, end)]));
      },
    },
  ],
  parseBlock: [
    {
      name: "MathBlock",
      before: "FencedCode",
      parse(cx: BlockContext, line: Line) {
        if (!opensBlock(line) || !mayOpen(cx, line)) return false;
        const open = 2;
        const token = line.text.startsWith("$$", line.pos) ? "$$" : "\\]";
        const from = cx.lineStart + line.pos;
        const input = inputOf(cx);
        const close = findClose(input, from, open, token, line.baseIndent);
        if (!close) return false;
        // Take in the lines up to the one where the search ended.
        while (cx.lineStart + line.text.length < close.to) {
          if (!cx.nextLine()) break;
        }
        if (!close.closed) {
          // An opener with no closer: the lines the search read become one plain paragraph.
          const text = input.read(from, close.to);
          cx.addElement(cx.elt("Paragraph", from, close.to, cx.parser.parseInline(text, from)));
        } else {
          const closeFrom = close.to - token.length;
          cx.addElement(cx.elt("MathBlock", from, close.to, [cx.elt("MathMark", from, from + open), cx.elt("MathMark", closeFrom, close.to)]));
        }
        cx.nextLine();
        return true;
      },
      // A `$$` line right under a line of text starts a block there, as a fence does, whether or
      // not it closes: the paragraph above then never depends on lines further down.
      endLeaf(cx: BlockContext, line: Line) {
        // One not indented under a list's item ends the item.
        if (!opensBlock(line) || (line.baseIndent > 0 && !mayOpen(cx, line))) return false;
        const token = line.text.startsWith("$$", line.pos) ? "$$" : "\\]";
        return findClose(inputOf(cx), cx.lineStart + line.pos, 2, token, line.baseIndent) !== null;
      },
    },
  ],
};

/** The TeX between a math node's delimiters, as typed (not trimmed). */
export function mathTex(doc: Text, node: SyntaxNode): string {
  const first = node.firstChild;
  const last = node.lastChild;
  const from = first && first.name === "MathMark" ? first.to : node.from;
  const to = last && last !== first && last.name === "MathMark" ? last.from : node.to;
  return doc.sliceString(from, Math.max(from, to));
}

export interface MathAt {
  tex: string;
  display: boolean;
  from: number;
  to: number;
}

/** The formula at, or touching, `pos`: for "Copy as LaTeX" on the right-click menu. */
export function mathAt(state: EditorState, pos: number): MathAt | null {
  const tree = syntaxTree(state);
  for (const side of [1, -1] as const) {
    for (let node: SyntaxNode | null = tree.resolveInner(pos, side); node; node = node.parent) {
      if (node.name === "InlineMath" || node.name === "MathBlock") {
        const display = node.name === "MathBlock" || state.sliceDoc(node.from, node.from + 2) === "$$";
        return { tex: mathTex(state.doc, node), display, from: node.from, to: node.to };
      }
    }
  }
  return null;
}
