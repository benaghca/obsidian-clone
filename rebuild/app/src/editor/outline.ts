// A note's headings, read from its markdown syntax tree. Headings are
// top-level blocks, so only the root's children are visited: a few thousand
// nodes for a 5,000-line note, well under a millisecond once it is parsed.

import type { Text } from "@codemirror/state";
import type { Tree } from "@lezer/common";

export interface Heading {
  level: number;
  /** Visible text, markdown stripped. */
  text: string;
  /** Start of the heading line. */
  from: number;
}

type SourceHeading = Heading & { source: string; underlined: boolean; last: number };
/** `source`: its markdown on one line, without the underline when it has one (`underlined`). `last`: a position in the last line of that. */
export function headingsFromTree(tree: Tree, doc: Text): SourceHeading[] {
  const out: SourceHeading[] = [];
  const cursor = tree.cursor();
  if (!cursor.firstChild()) return out;
  do {
    const name = cursor.name;
    if (name.startsWith("ATXHeading") || name.startsWith("SetextHeading")) {
      const node = cursor.node, underlined = name[0] === "S", underline = underlined && node.getChild("HeaderMark");
      const source = doc.sliceString(node.from, underline ? underline.from : node.to).replace(/\s+/g, " ").trim();
      const text = plainText(underlined ? source : source.replace(/^#{1,6} */, "").replace(/ +#+$/, ""));
      const last = underline ? doc.lineAt(underline.from).from - 1 : node.from;
      out.push({ level: Number(name.slice(-1)), text, source, underlined, last, from: node.from });
    }
  } while (cursor.nextSibling());
  return out;
}

/** Markdown inline syntax reduced to the text a reader sees. */
export function plainText(md: string): string {
  return md
    .replace(/!?\[\[([^\]|]*)\|([^\]]*)\]\]/g, "$2") // [[target|alias]]
    .replace(/!?\[\[([^\]]*)\]\]/g, (_, t: string) => t.replace(/#/g, " > ").trim()) // [[target#heading]]
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1") // [text](url)
    .replace(/(\*\*|__|~~|==)(.+?)\1/g, "$2")
    .replace(/(^|[^\w*])([*_])(\S(?:.*?\S)?)\2(?![\w*])/g, "$1$3")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Each heading's depth in the tree, like Obsidian's outline: a heading
 * nests under the nearest earlier heading with a smaller level, so an H3
 * straight under an H1 is one step in, not two.
 */
export function outlineDepths(headings: Heading[]): number[] {
  const stack: number[] = [];
  return headings.map((h) => {
    while (stack.length && stack[stack.length - 1] >= h.level) stack.pop();
    stack.push(h.level);
    return stack.length - 1;
  });
}
