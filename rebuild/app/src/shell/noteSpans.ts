import { splitFrontmatter } from "../editor/frontmatter";
import { linkLabel, markdownSyntax } from "../editor/syntax";
import { markdownLinks, type MarkdownLink } from "./linksTags";

/** What a note's text is at a place, from the notes' own parser reading the whole of it. */
export interface NoteSpans {
  /** The text with its code (fenced, in a list or quote too, indented or inline) and quotes' ">" blanked, each character but a line's end as a space. */
  prose: string;
  /**
   * Whether any of `from`–`to` is something a [[link]] written there would break, or not be a link in: code, a Markdown
   * link or image (by address or by [reference], over several lines too), a definition or its label, a footnote's
   * [^mark], an address, HTML or math, a task's box, a list's number, a callout's [!type] or a block's ^id.
   */
  taken(from: number, to: number): boolean;
  /** The [markdown](links) and images outside code, over several lines too, each with its destination as written, without <>. */
  links: MarkdownLink[];
}

const CODE = /^(?:FencedCode|CodeBlock|InlineCode)$/;
const OTHER = /^(?:LinkReference|Autolink|URL|HTMLBlock|HTMLTag|MathBlock|InlineMath|ListMark)$/;
/**
 * A block's id, which the parser has no name for: at the end of a line, whatever white space is around it. It is what a
 * link to a block finds (`headingPos`, any id) or Reading view hides (`blockIdStart`), so not an inline footnote, `^[`.
 */
const BLOCK_ID = /(?<!\S)\^(?!\[)\S+[^\S\r\n]*(?=[\r\n]|$)/g;
/** The type of a callout, from its quote's ">" (`calloutHeader`). */
const CALLOUT = /^>\s*\[![^\]\r\n]*\]/;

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

/** Where the bracket closed at `close` opens, at `start` or after; `close` + 1 if it does not. Those escaped don't count. */
function openingOf(prose: string, close: number, start: number): number {
  const open: number[] = [];
  for (let i = start; i < close; i++) {
    if (prose[i] === "\\") i++;
    else if (prose[i] === "[") open.push(i);
    else if (prose[i] === "]") open.pop();
  }
  return open.pop() ?? close + 1;
}

/**
 * Where a note's Markdown begins, after its properties. The parser knows no properties: they would read as text, and
 * a "```" in one as a fence that may take the whole note.
 */
export function bodyStart(text: string): number {
  const lines = text.split("\n"), fm = splitFrontmatter(lines);
  return fm ? lines.slice(0, fm.close + 1).reduce((sum, line) => sum + line.length + 1, 0) : 0;
}

/** Read a note's spans, pausing after each block, so a caller can spread a long note over short tasks. */
export function* spansWork(text: string): Generator<void, NoteSpans> {
  // Nothing in it can be any of those.
  if (!/[`<$\t]|~~~| {4}|\][([:]|:\/\/|www\.|@|\[[^\]\n]\][ \t]|\d[.)](?:\s|$)|\[!|\^/.test(text)) return { prose: text, taken: () => false, links: [] };
  const start = bodyStart(text);
  const parse = markdownSyntax.language.parser.startParse(text.slice(start).replace(/\r(?!\n)/g, "\n").replace(/\r/g, " "));
  let tree = parse.advance();
  for (; !tree; tree = parse.advance()) yield;
  const code: Range[] = [], blank: Range[] = [], blocks: Range[] = [];
  const other: Range[] = [...text.matchAll(BLOCK_ID)].map((m) => ({ from: m.index, to: m.index + m[0].length }));
  // "[words]" alone is a link, or a footnote's mark, only if the note defines it, as in Live Preview.
  const lone: (Range & { start: number })[] = [], defined = new Set<string>();
  tree.iterate({
    enter: (node) => {
      const range = { from: start + node.from, to: start + node.to };
      if (CODE.test(node.name)) {
        code.push(range);
        blank.push(range);
        return false;
      }
      if (node.name === "QuoteMark") blank.push(range);
      // A box has a space after it: the one the parser is given for a "\r" is none.
      if (node.name === "TaskMarker" && /[ \t]/.test(text[range.to])) other.push(range);
      const callout = node.name === "Blockquote" && CALLOUT.exec(text.slice(range.from, range.to));
      if (callout) other.push({ from: range.from, to: range.from + callout[0].length });
      const label = node.name === "LinkReference" && node.node.getChild("LinkLabel");
      if (label) defined.add(linkLabel(text.slice(start + label.from + 1, start + label.to - 1)));
      if (node.name === "FootnoteDef") defined.add(linkLabel(/\[(.*?)\]:/.exec(text.slice(range.from, range.to))![1]));
      if (node.name === "Link" || node.name === "Image") {
        // "[words][name]" and "[words](address)" say what they are by themselves.
        if (text[range.to - 1] === ")" || node.node.getChild("LinkLabel")) other.push(range);
        else lone.push({ ...range, start: start + (node.node.parent?.from ?? 0) });
      } else if (OTHER.test(node.name)) other.push(range);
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
  for (const { from, to, start } of lone) {
    if (!defined.has(linkLabel(text.slice(text.indexOf("[", from) + 1, to - 1)))) continue;
    // Brackets right before it are its words: the parser takes no brackets in those, "[plan [v2]][name]".
    other.push({ from: prose[from - 1] === "]" ? openingOf(prose, from - 1, start) : from, to });
  }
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
