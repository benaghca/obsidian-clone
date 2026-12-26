import { markdownSyntax } from "../editor/syntax";
import { bodyStart } from "./noteSpans";

/** A closed note has the file's own line ends, and a line may end in spaces: the parser takes neither after a table's delimiter row. */
const plain = (text: string) => text.replace(/[ \t]*(?:\r\n?|\n)/g, "\n");

/** A link put into a note's text at `pos`: in a table its "|" is written "\|", or it would start another cell. */
export function linkAt(text: string, pos: number, link: string): string {
  if (!link.includes("|")) return link;
  const start = bodyStart(text);
  if (pos < start) return link;
  const tree = markdownSyntax.language.parser.parse(plain(text.slice(start)));
  for (let node = tree.resolveInner(plain(text.slice(start, pos)).length, 1); ; node = node.parent) {
    if (node.name === "Table") return link.replace(/\|/g, "\\|");
    if (!node.parent) return link;
  }
}
