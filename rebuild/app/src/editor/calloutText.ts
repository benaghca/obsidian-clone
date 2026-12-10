// A callout's text, read the way its painter reads it (callouts.ts): the header, the title, and the
// body without its "> ", with where each offset of title and body is in the callout's text. Kept
// apart so the PDF gate (embeds.ts) reads a callout exactly as the painter does.

export interface CalloutHeader {
  /** As written, lower-cased ("tldr"). */
  type: string;
  title: string;
  fold: "" | "+" | "-";
}

/** The first line of a blockquote, read as a callout's header (null: a plain quote). */
export function calloutHeader(line: string): CalloutHeader | null {
  const m = /^\s*>\s?\[!([^\]\s]+)\]([+-]?)[ \t]*(.*)$/.exec(line);
  return m ? { type: m[1].toLowerCase(), title: m[3].trim(), fold: m[2] as CalloutHeader["fold"] } : null;
}

const QUOTE = /^\s*> ?/;

/** The callout's body: its lines after the header, without their "> ". */
export const calloutBody = (text: string) =>
  text
    .split("\n")
    .slice(1)
    .map((l) => l.replace(QUOTE, ""))
    .join("\n");

/**
 * What a callout's painter paints from its text: the title (`title`, at `titleAt` in the text, -1
 * when it has none of its own) and the body (`body`), and where an offset into the body is in the
 * text (`bodyAt`, null past its end).
 */
export function calloutParts(text: string) {
  const lines = text.split("\n");
  const header = calloutHeader(lines[0]);
  const title = header?.title ?? "";
  const titleAt = title ? lines[0].indexOf(title, lines[0].indexOf("]") + 1) : -1;
  const lineAt: number[] = [];
  for (let i = 0, at = 0; i < lines.length; at += lines[i].length + 1, i++) lineAt.push(at);
  const bodyAt = (pos: number): number | null => {
    for (let k = 1; k < lines.length; k++) {
      const prefix = QUOTE.exec(lines[k])?.[0].length ?? 0;
      const len = lines[k].length - prefix;
      if (pos <= len) return lineAt[k] + prefix + pos;
      pos -= len + 1;
    }
    return null;
  };
  return { header, title, titleAt, body: calloutBody(text), bodyAt };
}
