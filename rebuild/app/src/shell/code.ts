import { splitFrontmatter } from "../editor/frontmatter";
import { markdownSyntax } from "../editor/syntax";

/** Whether any of `from`–`to` in a note's text is code. */
export type InCode = (from: number, to: number) => boolean;

/**
 * Where a note's text is code, fenced (in a list or quote too), indented or inline, as the notes' own
 * parser reads the whole of it. It pauses after each block, so a caller can spread a long note over short tasks.
 */
export function* codeWork(text: string): Generator<void, InCode> {
  if (!/`|~~~|^(?: {4}|[ >]*\t)/m.test(text)) return () => false;
  // The parser has no properties block: they would read as text, and a "```" in one as a fence.
  const lines = text.split("\n"), fm = splitFrontmatter(lines);
  const start = fm ? lines.slice(0, fm.close + 1).reduce((sum, line) => sum + line.length + 1, 0) : 0;
  const parse = markdownSyntax.language.parser.startParse(text.slice(start).replace(/\r/g, " "));
  let tree = parse.advance();
  for (; !tree; tree = parse.advance()) yield;
  const code: { from: number; to: number }[] = [];
  tree.iterate({
    enter: (node) => {
      if (!/^(?:FencedCode|CodeBlock|InlineCode)$/.test(node.name)) return;
      code.push({ from: start + node.from, to: start + node.to });
      return false;
    },
  });
  return (from, to) => {
    // They are in order and apart: only the last that begins before `to` can reach past `from`.
    let low = 0, high = code.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (code[mid].from < to) low = mid + 1;
      else high = mid;
    }
    return low > 0 && code[low - 1].to > from;
  };
}

/** `codeWork` in one go, for a note about to be changed. */
export function codeIn(text: string): InCode {
  const work = codeWork(text);
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

/** `codeWork` a few ms at a time. */
export async function codeInSliced(text: string): Promise<InCode> {
  const work = codeWork(text);
  for (let until = performance.now() + 6; ; ) {
    const step = work.next();
    if (step.done) return step.value;
    if (performance.now() < until) continue;
    await new Promise((resolve) => setTimeout(resolve, 0));
    until = performance.now() + 6;
  }
}
