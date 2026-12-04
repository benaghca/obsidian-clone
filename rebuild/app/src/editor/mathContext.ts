// Where a `$` or a `\` means math, for the typing helpers (pairing, the
// command list, the shortcuts). The syntax tree answers for a formula that is
// complete; a formula still being typed has no node yet, so the text of the
// line (or of the paragraph, for a `$$` block) answers as well.

import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { frontmatterField } from "./frontmatter";

const CODE = new Set(["InlineCode", "FencedCode", "CodeBlock", "CodeText", "Comment", "CommentBlock"]);

/** Whether `pos` is inside code, a comment or the note's properties, where `$` is only a character. */
export function inLiteral(state: EditorState, pos: number): boolean {
  const fm = state.field(frontmatterField, false);
  if (fm && pos <= fm.end) return true;
  const tree = syntaxTree(state);
  for (const side of [-1, 1] as const) {
    for (let n: SyntaxNode | null = tree.resolveInner(pos, side); n; n = n.parent) {
      if (CODE.has(n.name) && n.from < pos && pos < n.to) return true;
    }
  }
  return false;
}

/** A `$` followed by an amount of money ("$5 ", "$1,000.50") rather than by TeX ("$2x", "$2^n"). */
const MONEY = /^\$\d[\d,.]*(?![\d,.\w\\^_{(])/;

/**
 * Which formula is still open at the end of `text`: "$" (inline), "$$", or null.
 * `text` runs from the start of a paragraph, so a `$$` block that spans lines counts.
 * An inline `$` ends at the line break; `\$` is a dollar sign; `$5` is money.
 */
export function openMath(text: string): "$" | "$$" | null {
  let open: "$" | "$$" | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\n") {
      if (open === "$") open = null;
    } else if (c === "\\") i++;
    else if (c === "$") {
      const kind = text[i + 1] === "$" ? "$$" : "$";
      if (kind === "$$") i++;
      if (open === kind) open = null;
      else if (open === null && !(kind === "$" && MONEY.test(text.slice(i)))) open = kind;
    }
  }
  return open;
}

/** The text from the start of the caret's paragraph (at most 100 lines up) to `pos`. */
function paragraphBefore(state: EditorState, pos: number): string {
  const doc = state.doc;
  const line = doc.lineAt(pos);
  let first = line.number;
  while (first > 1 && line.number - first < 100 && doc.line(first - 1).text.trim()) first--;
  return doc.sliceString(doc.line(first).from, pos);
}

/** The formula open at `pos`, as `openMath` reads it from the text. */
export const openAt = (state: EditorState, pos: number) => openMath(paragraphBefore(state, pos));

/** Whether `pos` is between a formula's delimiters in the syntax tree. */
function inMathNode(state: EditorState, pos: number): boolean {
  const tree = syntaxTree(state);
  for (const side of [1, -1] as const) {
    for (let n: SyntaxNode | null = tree.resolveInner(pos, side); n; n = n.parent) {
      if (n.name !== "InlineMath" && n.name !== "MathBlock") continue;
      const open = n.firstChild;
      const close = n.lastChild;
      if (!open || !close || open === close) continue;
      if (pos >= open.to && pos <= close.from) return true;
    }
  }
  return false;
}

/** Whether the caret at `pos` is typing math: inside a complete formula, or one whose end is not typed yet. */
export function inMath(state: EditorState, pos: number): boolean {
  if (inLiteral(state, pos)) return false;
  return inMathNode(state, pos) || openAt(state, pos) !== null;
}
