import { markdownSyntax } from "../editor/syntax";

/** A closed note has the file's own line ends, and a line may end in spaces: the parser takes neither after a table's delimiter row. */
const plain = (text: string) => text.replace(/[ \t]*(?:\r\n?|\n)/g, "\n");

/** A link put into a note's text at `pos`: in a table its "|" is written "\|", or it would start another cell. */
export function linkAt(text: string, pos: number, link: string): string {
  if (!link.includes("|")) return link;
  for (let node = markdownSyntax.language.parser.parse(plain(text)).resolveInner(plain(text.slice(0, pos)).length, 1); ; node = node.parent) {
    if (node.name === "Table") return link.replace(/\|/g, "\\|");
    if (!node.parent) return link;
  }
}
