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

/** The delimiters of a block opened by `text` (the line from its first non-blank character), or null. */
function blockOpen(text: string): { open: number; token: string } | null {
  if (text.startsWith("$$")) return { open: 2, token: "$$" };
  if (text.startsWith("\\[")) return { open: 2, token: "\\]" };
  return null;
}

const FENCE = /^\s*(?:```|~~~)/;
/** Most lines a block may span. */
const BLOCK_LINES = 2000;

/**
 * Where a block opened at `from` (its opener `open` characters long) closes: the offset just past a
 * delimiter that ends a line. A block never spans a blank line or a code fence, so an unclosed `$$`
 * cannot pair with a `$$` further down the note and swallow what lies between. Null when it never closes.
 */
function findClose(input: Input, from: number, open: number, token: string): number | null {
  let pos = from + open;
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
      if (trimmed.endsWith(token)) return pos + trimmed.length;
      if (trimmed.includes(token)) return null;
    } else {
      if (trimmed.trim() === "" || FENCE.test(trimmed)) return null;
      if (trimmed.endsWith(token) && !trimmed.endsWith("\\" + token)) return pos + trimmed.length;
    }
    pos = end + 1;
  }
  return null;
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
        // Top level only: a formula in a list or a quote stays text that Live Preview does not draw.
        if (cx.depth > 1) return false;
        const opening = blockOpen(line.text.slice(line.pos));
        if (!opening) return false;
        const from = cx.lineStart + line.pos;
        const to = findClose(inputOf(cx), from, opening.open, opening.token);
        if (to === null) return false;
        const closeFrom = to - opening.token.length;
        // Take in the lines up to the one holding the closer.
        while (cx.lineStart + line.text.length < to) {
          if (!cx.nextLine()) break;
        }
        cx.addElement(cx.elt("MathBlock", from, to, [cx.elt("MathMark", from, from + opening.open), cx.elt("MathMark", closeFrom, to)]));
        cx.nextLine();
        return true;
      },
      // A `$$` line right under a line of text starts a block there, as a fence does.
      endLeaf(cx: BlockContext, line: Line) {
        // Inside a list the line only ends the item when it is not indented under it.
        if (cx.depth > 1 && line.baseIndent > 0) return false;
        const opening = blockOpen(line.text.slice(line.pos));
        return !!opening && findClose(inputOf(cx), cx.lineStart + line.pos, opening.open, opening.token) !== null;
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
