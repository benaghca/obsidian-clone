import { splitFrontmatter } from "../editor/frontmatter";
import { markdownSyntax } from "../editor/syntax";
import { markdownLinks, type MarkdownLink } from "./linksTags";

/** What a note's text is at a place, from the notes' own parser reading the whole of it. */
export interface NoteSpans {
  /** The text with its code (fenced, in a list or quote too, indented or inline) and quotes' ">" blanked, each character but a line's end as a space. */
  prose: string;
  /**
   * Whether any of `from`–`to` is something a [[link]] written there would break, or not be a link in: code, a Markdown
   * link or image (over several lines too) or its definition, an address, HTML or math.
   */
  taken(from: number, to: number): boolean;
  /** The [markdown](links) and images outside code, over several lines too, each with its destination as written, without <>. */
  links: MarkdownLink[];
}

const CODE = /^(?:FencedCode|CodeBlock|InlineCode)$/;
const OTHER = /^(?:LinkReference|Autolink|URL|HTMLBlock|HTMLTag|MathBlock|InlineMath)$/;

/** Where a link may go on to the next line. */
const BLOCK = /^(?:Paragraph|Task|SetextHeading\d)$/;

type Range = { from: number; to: number };
/** Whether `from`–`to` meets one of `ranges`, which are in order and apart: only the last that begins before `to` can. */
const meets = (ranges: Range[]) => (from: number, to: number) => {
  let low = 0, high = ranges.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if (ranges[mid].from < to) low = mid + 1;
    else high = mid;
  }
  return low > 0 && ranges[low - 1].to > from;
};

/** Read a note's spans, pausing after each block, so a caller can spread a long note over short tasks. */
export function* spansWork(text: string): Generator<void, NoteSpans> {
  // Nothing in it can be any of those.
  if (!/[`<$\t]|~~~| {4}|\][([:]|:\/\/|www\.|@/.test(text)) return { prose: text, taken: () => false, links: [] };
  // The parser has no properties block: they would read as text, and a "```" in one as a fence.
  const lines = text.split("\n"), fm = splitFrontmatter(lines);
  const start = fm ? lines.slice(0, fm.close + 1).reduce((sum, line) => sum + line.length + 1, 0) : 0;
  const parse = markdownSyntax.language.parser.startParse(text.slice(start).replace(/\r/g, " "));
  let tree = parse.advance();
  for (; !tree; tree = parse.advance()) yield;
  const code: Range[] = [], blank: Range[] = [], blocks: Range[] = [], other: Range[] = [];
  tree.iterate({
    enter: (node) => {
      const range = { from: start + node.from, to: start + node.to };
      if (CODE.test(node.name)) {
        code.push(range);
        blank.push(range);
        return false;
      }
      if (node.name === "QuoteMark") blank.push(range);
      // "[words][name]" is a link, "[words]" alone is text.
      if (OTHER.test(node.name) || (node.name === "Link" && node.node.getChild("LinkLabel"))) other.push(range);
      else if (BLOCK.test(node.name)) blocks.push(range);
    },
  });
  let prose = "", at = 0;
  for (const { from, to } of blank) {
    prose += text.slice(at, from) + text.slice(from, to).replace(/[^\n]/g, " ");
    at = to;
  }
  prose += text.slice(at);
  yield;
  // Read by our own scanner, line by line and then each block whole: the parser takes no brackets in a label.
  const links = new Map<number, MarkdownLink>();
  const read = (from: number, to: number) => {
    const part = prose.slice(from, to);
    if (part.includes("](")) for (const l of markdownLinks(part)) links.set(from + l.to, { ...l, from: from + l.from, to: from + l.to });
  };
  for (let from = 0, n = 0; from < prose.length; n++) {
    const end = prose.indexOf("\n", from), to = end < 0 ? prose.length : end;
    read(from, to);
    from = to + 1;
    if (n % 250 === 249) yield;
  }
  for (const { from, to } of blocks) {
    if (prose.slice(from, to).includes("\n")) read(from, to);
    yield;
  }
  const found = [...links.values()], taken: Range[] = [];
  for (const { from, to } of [...code, ...other, ...found].sort((a, b) => a.from - b.from)) {
    const last = taken[taken.length - 1];
    if (last && from < last.to) last.to = Math.max(last.to, to);
    else taken.push({ from, to });
  }
  return { prose, taken: meets(taken), links: found };
}

/** `spansWork` in one go, for a note about to be changed. */
export function spansIn(text: string): NoteSpans {
  const work = spansWork(text);
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

/** `spansWork` a few ms at a time. */
export async function spansInSliced(text: string): Promise<NoteSpans> {
  const work = spansWork(text);
  for (let until = performance.now() + 6; ; ) {
    const step = work.next();
    if (step.done) return step.value;
    if (performance.now() < until) continue;
    await new Promise((resolve) => setTimeout(resolve, 0));
    until = performance.now() + 6;
  }
}
