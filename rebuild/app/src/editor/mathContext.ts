// Where a `$` or a `\` means math, for the typing helpers (pairing, the
// command list, the shortcuts). The syntax tree answers for a formula that is
// complete; a formula still being typed has no node yet, so the text of the
// line (or of the paragraph, for a `$$` block) answers as well.

import { syntaxTree } from "@codemirror/language";
import type { EditorState } from "@codemirror/state";
import type { SyntaxNode } from "@lezer/common";
import { frontmatterField } from "./frontmatter";

const CODE = new Set(["InlineCode", "FencedCode", "CodeBlock", "CodeText", "Comment", "CommentBlock"]);

/**
 * Whether a code or comment node's last character is still its body, so the caret right at its end is
 * inside it: an indented code block, or a fence or `%%` block that has not been closed.
 */
function openEnded(state: EditorState, n: SyntaxNode): boolean {
  if (n.name === "CodeBlock") return true;
  if (n.name === "FencedCode") {
    const last = n.lastChild;
    return !(last && last !== n.firstChild && last.name === "CodeMark");
  }
  if (n.name === "CommentBlock") {
    const first = state.doc.lineAt(n.from);
    const last = state.doc.lineAt(n.to);
    return first.number === last.number || !last.text.includes("%%");
  }
  return false;
}

/** Whether `pos` is inside code, a comment or the note's properties, where `$` is only a character. */
export function inLiteral(state: EditorState, pos: number): boolean {
  const fm = state.field(frontmatterField, false);
  if (fm && pos <= fm.end) return true;
  const tree = syntaxTree(state);
  // An editor with no Markdown tree (a table cell): a code span is read from the backticks.
  if (!tree.length) {
    const line = state.doc.lineAt(pos);
    return inCodeSpan(line.text, pos - line.from);
  }
  for (const side of [-1, 1] as const) {
    for (let n: SyntaxNode | null = tree.resolveInner(pos, side); n; n = n.parent) {
      if (CODE.has(n.name) && n.from < pos && (pos < n.to || (pos === n.to && openEnded(state, n)))) return true;
    }
  }
  return false;
}

/** A `$` followed by an amount of money ("$5 ", "$1,000.50", "$5k", "$3bn") rather than by TeX ("$2x", "$2^n"). */
const MONEY = /^\$\d[\d,.]*(?:[kKmMbB]|bn|mm|MM)?(?![\d,.\w\\^_{(])/;

/** Where the backticks that close a code span opened by a run of `n` at `from` start, or -1 (on the same line). */
function codeSpanEnd(text: string, from: number, n: number): number {
  const mark = "`".repeat(n);
  for (let j = text.indexOf(mark, from); j >= 0; j = text.indexOf(mark, j + 1)) {
    if (text.lastIndexOf("\n", j) >= from) return -1;
    if (text[j - 1] !== "`" && text[j + n] !== "`") return j;
  }
  return -1;
}

/** Whether `at` in one line of `text` is inside a code span, read from the backticks alone. */
export function inCodeSpan(text: string, at: number): boolean {
  for (let i = 0; i < at; i++) {
    if (text[i] === "\\") {
      i++;
      continue;
    }
    if (text[i] !== "`") continue;
    let n = 1;
    while (text[i + n] === "`") n++;
    const end = codeSpanEnd(text, i + n, n);
    if (end < 0) {
      i += n - 1;
      continue;
    }
    if (at >= i + n && at <= end) return true;
    i = end + n - 1;
  }
  return false;
}

/**
 * Which formula is still open at the end of `text`: "$" (inline), "$$", or null.
 * `text` runs from the start of a paragraph, so a `$$` block that spans lines counts.
 * It reads as the parser does (mathSyntax.ts): an inline `$` opens only before a non-space and is
 * not an amount of money ("$5", "$10M"), ends at the line break, and is not read inside a code
 * span; `\$` is a dollar sign. A `$` that ends the text is an opener: the caret is right after it.
 */
export function openMath(text: string): "$" | "$$" | null {
  let open: "$" | "$$" | null = null;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\n") {
      if (open === "$") open = null;
    } else if (c === "\\") i++;
    else if (c === "`") {
      let n = 1;
      while (text[i + n] === "`") n++;
      const end = codeSpanEnd(text, i + n, n);
      i = end >= 0 ? end + n - 1 : i + n - 1;
    } else if (c === "$") {
      const kind = text[i + 1] === "$" ? "$$" : "$";
      if (kind === "$$") i++;
      if (open === kind) open = null;
      else if (open === null) {
        const after = text[i + 1];
        if (kind === "$" && ((after !== undefined && /\s/.test(after)) || MONEY.test(text.slice(i, i + 24)))) continue;
        open = kind;
      }
    }
  }
  return open;
}

/** A line the paragraph scan does not read past: a code fence or a `%%` comment line (their contents are not prose). */
const BARRIER = /^\s*(?:```|~~~|%%)/;

/**
 * The text from the start of the caret's paragraph (at most 100 lines or 4000 characters up) to `pos`.
 * It stops at a blank line, a code fence, a `%%` line and the properties, so a `$$` inside a
 * code block or a comment just above does not count as an open formula. Code spans and `%%`
 * comments the parser found inside it (one that crosses a line break too) are blanked out.
 */
function paragraphBefore(state: EditorState, pos: number): string {
  const doc = state.doc;
  const from = paragraphStart(state, pos);
  let text = doc.sliceString(from, pos);
  const tree = syntaxTree(state);
  if (!tree.length || !text.includes("$")) return text;
  const blank: [number, number][] = [];
  tree.iterate({
    from,
    to: pos,
    enter: (n) => {
      if (!CODE.has(n.name)) return;
      blank.push([Math.max(n.from, from) - from, Math.min(n.to, pos) - from]);
      return false;
    },
  });
  for (const [a, b] of blank) text = text.slice(0, a) + text.slice(a, b).replace(/[^\n]/g, " ") + text.slice(b);
  return text;
}

/** Where the scan for `paragraphBefore` starts. */
function paragraphStart(state: EditorState, pos: number): number {
  const doc = state.doc;
  const line = doc.lineAt(pos);
  const fm = state.field(frontmatterField, false);
  let first = line.number;
  while (first > 1 && line.number - first < 100) {
    const above = doc.line(first - 1);
    if (!above.text.trim() || BARRIER.test(above.text) || (fm && above.from <= fm.end)) break;
    first--;
  }
  return Math.max(doc.line(first).from, pos - 4000);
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
