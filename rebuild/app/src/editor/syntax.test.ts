import { markdownLanguage } from "@codemirror/lang-markdown";
import type { MarkdownParser } from "@lezer/markdown";
import { expect, test } from "vitest";
import { Comment, Highlight, markdownSyntax, Tag, WikiLink } from "./syntax";

const parser = (markdownLanguage.parser as MarkdownParser).configure([WikiLink, Tag, Highlight, Comment]);

function nodes(doc: string): string[] {
  const out: string[] = [];
  parser.parse(doc).iterate({
    enter: (n) => {
      if (/^(WikiLink|Tag|Highlight|Comment)/.test(n.name)) out.push(`${n.name}:${doc.slice(n.from, n.to)}`);
    },
  });
  return out;
}

test("wikilink with display text", () => {
  expect(nodes("see [[Some note|shown]] here")).toEqual([
    "WikiLink:[[Some note|shown]]",
    "WikiLinkMark:[[",
    "WikiLinkTarget:Some note",
    "WikiLinkMark:|",
    "WikiLinkAlias:shown",
    "WikiLinkMark:]]",
  ]);
});

test("unclosed or empty wikilinks are plain text", () => {
  expect(nodes("[[open")).toEqual([]);
  expect(nodes("[[]]")).toEqual([]);
});

test("tags need a non-digit and a space or line start before them", () => {
  expect(nodes("#tag and #ideas/later, a#b, #123")).toEqual([
    "Tag:#tag",
    "TagMark:#",
    "Tag:#ideas/later",
    "TagMark:#",
  ]);
});

test("a heading is not a tag", () => {
  expect(nodes("# Heading")).toEqual([]);
});

test("==highlight== is delimited like strikethrough", () => {
  expect(nodes("a ==marked **bold**== b")).toEqual(["Highlight:==marked **bold**==", "HighlightMark:==", "HighlightMark:=="]);
  expect(nodes("a == b == c")).toEqual([]);
});

test("%%comments%% inline, and as a block across lines", () => {
  expect(nodes("a %%no **md** here%% b")).toEqual(["Comment:%%no **md** here%%", "CommentMark:%%", "CommentMark:%%"]);
  expect(nodes("x\n\n%%\nhidden\n\nstill %%\nafter")).toEqual(["CommentBlock:%%\nhidden\n\nstill %%"]);
  expect(nodes("%% unclosed\nto the end")).toEqual(["CommentBlock:%% unclosed\nto the end"]);
});

test("![[embeds]] are wikilinks after a plain \"!\"", () => {
  expect(nodes("![[pic.png|200]]")).toEqual(["WikiLink:[[pic.png|200]]", "WikiLinkMark:[[", "WikiLinkTarget:pic.png", "WikiLinkMark:|", "WikiLinkAlias:200", "WikiLinkMark:]]"]);
});

// S1208 SW (SU finding 6): a line typed right under a table joined it as a row (GFM) where Obsidian
// draws a paragraph. Obsidian ends a table at a line with no pipe, or whose leading pipe differs from
// the header's; rows that match go on as before.
test("a table ends where Obsidian ends it: a line with no pipe, or one with no leading pipe under a header with one", async () => {
  const { markdownSyntax } = await import("./syntax");
  const blocks = (doc: string) => {
    const out: string[] = [];
    markdownSyntax.language.parser.parse(doc).iterate({
      enter: (n) => {
        if (n.name === "Table" || n.name === "Paragraph") out.push(`${n.name}: ${doc.slice(n.from, n.to)}`);
        return n.name !== "Table" && n.name !== "Paragraph";
      },
    });
    return out;
  };
  expect(blocks("| x | y |\n|---|---|\n| 1 | 2 |\n3 after\n")).toEqual(["Table: | x | y |\n|---|---|\n| 1 | 2 |", "Paragraph: 3 after"]);
  expect(blocks("| x | y |\n|---|---|\n| 1 | 2 |\n3 | 4\n")).toEqual(["Table: | x | y |\n|---|---|\n| 1 | 2 |", "Paragraph: 3 | 4"]);
  // SW review r1: under a header with no leading pipe, a row that starts with one stays (GFM's mixed outer
  // pipes), as does one whose first cell the table editor has emptied, with the row after it.
  expect(blocks("a | b\n--- | ---\n1 | 2\n3 | 4\n| 5 | 6 |\n")).toEqual(["Table: a | b\n--- | ---\n1 | 2\n3 | 4\n| 5 | 6 |"]);
  expect(blocks("a | b\n--- | ---\n | 2\n3 | 4\n")).toEqual(["Table: a | b\n--- | ---\n | 2\n3 | 4"]);
  expect(blocks("a | b\n--- | ---\n| 2\n3 | 4\n")).toEqual(["Table: a | b\n--- | ---\n| 2\n3 | 4"]);
  expect(blocks("| a | b |\n|---|---|\n|  | 2 |\n| 3 | 4 |\n")).toEqual(["Table: | a | b |\n|---|---|\n|  | 2 |\n| 3 | 4 |"]);
  // Right after the delimiter row, too; an escaped pipe is not one.
  expect(blocks("| x |\n|---|\nplain \\| text\n")).toEqual(["Table: | x |\n|---|", "Paragraph: plain \\| text"]);
  // Unchanged: rows that match, a pipe inside a cell's code, a table inside a quote, a paragraph with pipes.
  expect(blocks("| x | y |\n|---|---|\n| 1 | 2 |\n|3|`a|b`|\n")).toEqual(["Table: | x | y |\n|---|---|\n| 1 | 2 |\n|3|`a|b`|"]);
  expect(blocks("> | x |\n> |---|\n> | 1 |\n> after\n")).toEqual(["Table: | x |\n> |---|\n> | 1 |", "Paragraph: after"]);
  expect(blocks("a | b\nc | d\n")).toEqual(["Paragraph: a | b\nc | d"]);
  // An unescaped pipe splits a row even inside a code span, as in GFM, so a line whose only pipe is in code
  // is a row (of two cells) under a table, like any other.
  expect(blocks("a | b\n--- | ---\n`c|d`\n")).toEqual(["Table: a | b\n--- | ---\n`c|d`"]);
  expect(blocks("| a | b |\n|---|---|\n`c|d`\n")).toEqual(["Table: | a | b |\n|---|---|", "Paragraph: `c|d`"]);
  // In a list item, as in a quote.
  expect(blocks("- item\n\n  | x |\n  |---|\n  | 1 |\n  after\n")).toEqual(["Paragraph: item", "Table: | x |\n  |---|\n  | 1 |", "Paragraph: after"]);
});

test("any one character in the box makes a task, as in Obsidian (S1208 TD)", () => {
  const tasks = (doc: string) => {
    const out: string[] = [];
    markdownSyntax.language.parser.parse(doc).iterate({ enter: (n) => void (n.name === "TaskMarker" && out.push(doc.slice(n.from, n.to))) });
    return out;
  };
  expect(tasks("- [ ] a\n- [x] b\n- [-] c\n- [/] d\n1. [?] e\n")).toEqual(["[ ]", "[x]", "[-]", "[/]", "[?]"]);
  expect(tasks("- [ab] no\n- [-]no\n\n[-] no\n")).toEqual([]);
});

test("in a table a link's escaped pipe is not part of the note's name (S1208 TD)", () => {
  expect(nodes("[[Note\\|alias]]")).toContain("WikiLinkTarget:Note");
});
