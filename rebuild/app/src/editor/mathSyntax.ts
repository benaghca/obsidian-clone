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
const BLOCK_LOOKAHEAD = 200_000;

const INLINE_DOUBLE = /^\$\$((?:\\.|[^\\$\n])+?)\$\$/;
const INLINE_SINGLE = /^\$(?![\s$])((?:\\.|[^\\$\n])*?[^\s\\])\$(?!\d)/;
const INLINE_PAREN = /^\\\(((?:\\.|[^\\\n])+?)\\\)/;

/** The delimiters of a block opened by `text` (the line from its first non-blank character), or null. */
function blockOpen(text: string): { open: number; close: RegExp } | null {
  if (text.startsWith("$$")) return { open: 2, close: /\$\$[ \t]*(?:\r?\n|$)/g };
  if (text.startsWith("\\[")) return { open: 2, close: /\\\][ \t]*(?:\r?\n|$)/g };
  return null;
}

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
        const rest = cx.slice(pos, Math.min(cx.end, pos + LOOKAHEAD));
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
        const text = line.text.slice(line.pos);
        const opening = blockOpen(text);
        if (!opening) return false;
        const from = cx.lineStart + line.pos;
        // The closing delimiter ends a line; look for it from after the opener.
        const input = (cx as unknown as { input: { length: number; read(from: number, to: number): string } }).input;
        const rest = input.read(from + opening.open, Math.min(input.length, from + opening.open + BLOCK_LOOKAHEAD));
        opening.close.lastIndex = 0;
        const close = opening.close.exec(rest);
        if (!close) return false;
        // A closer in the opening line that does not end it ("$$a$$ and more") is inline math, not a block.
        const firstEnd = rest.indexOf("\n");
        const token = text.slice(0, opening.open) === "$$" ? "$$" : "\\]";
        const firstLine = firstEnd < 0 ? rest : rest.slice(0, firstEnd);
        if (firstLine.includes(token) && close.index > firstLine.length) return false;
        const closeFrom = from + opening.open + close.index;
        let to = closeFrom + 2;
        // Trailing blanks after the closer belong to the line, not the formula.
        while (cx.lineStart + line.text.length < to) {
          if (!cx.nextLine()) break;
        }
        cx.addElement(cx.elt("MathBlock", from, to, [cx.elt("MathMark", from, from + opening.open), cx.elt("MathMark", closeFrom, to)]));
        cx.nextLine();
        return true;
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
