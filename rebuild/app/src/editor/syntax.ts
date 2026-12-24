// Lezer markdown extensions for Obsidian's own syntax: [[wikilinks]] (with
// optional #heading and |display text), #tags, ==highlights== and
// %%comments%% (inline, or a block from a line that opens with %% to the
// next line holding %%).

import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { Tag as HighlightTag, styleTags, tags as t } from "@lezer/highlight";
import type { BlockContext, InlineContext, Line, MarkdownConfig } from "@lezer/markdown";
import { FootnoteSyntax } from "./footnotes";
import { MathSyntax } from "./mathSyntax";

/** Highlight tags for Source mode (Live Preview styles these nodes itself). */
export const wikiTarget = HighlightTag.define(t.link);
export const hashtag = HighlightTag.define();

const BRACKET_OPEN = 91; // [
const BRACKET_CLOSE = 93; // ]
const PIPE = 124; // |
const BACKSLASH = 92;
const HASH = 35; // #
const BANG = 33; // !
const NEWLINE = 10;
const EQUALS = 61; // =
const PERCENT = 37; // %

export const WikiLink: MarkdownConfig = {
  defineNodes: [
    "WikiLink",
    { name: "WikiLinkMark", style: t.processingInstruction },
    { name: "WikiLinkTarget", style: wikiTarget },
    { name: "WikiLinkAlias", style: wikiTarget },
  ],
  parseInline: [
    {
      name: "WikiLink",
      before: "Link",
      // ![[embed]]: the "!" stays text before the WikiLink (Image would take "![" otherwise).
      parse(cx: InlineContext, next: number, start: number) {
        const pos = next === BANG ? start + 1 : start;
        if (cx.char(pos) !== BRACKET_OPEN || cx.char(pos + 1) !== BRACKET_OPEN) return -1;
        let pipe = -1;
        for (let i = pos + 2; i < cx.end; i++) {
          const ch = cx.char(i);
          if (ch === NEWLINE || ch === BRACKET_OPEN) return -1;
          if (ch === PIPE && pipe < 0) pipe = i;
          if (ch === BRACKET_CLOSE) {
            if (cx.char(i + 1) !== BRACKET_CLOSE) return -1;
            // In a table the pipe is written "\|", so that it ends no cell: its backslash is not the note's name.
            const targetEnd = pipe < 0 ? i : pipe > pos + 2 && cx.char(pipe - 1) === BACKSLASH ? pipe - 1 : pipe;
            if (targetEnd === pos + 2) return -1;
            const children = [cx.elt("WikiLinkMark", pos, pos + 2), cx.elt("WikiLinkTarget", pos + 2, targetEnd)];
            if (pipe >= 0) {
              children.push(cx.elt("WikiLinkMark", pipe, pipe + 1));
              if (i > pipe + 1) children.push(cx.elt("WikiLinkAlias", pipe + 1, i));
            }
            children.push(cx.elt("WikiLinkMark", i, i + 2));
            return cx.addElement(cx.elt("WikiLink", pos, i + 2, children));
          }
        }
        return -1;
      },
    },
  ],
};

const isTagChar = (ch: number) =>
  ch === 95 || ch === 45 || ch === 47 || /[\p{L}\p{N}]/u.test(String.fromCharCode(ch));
const isSpace = (ch: number) => ch === 32 || ch === 9 || ch === NEWLINE;

export const Tag: MarkdownConfig = {
  defineNodes: [{ name: "Tag", style: { "Tag/...": hashtag } }, "TagMark"],
  parseInline: [
    {
      name: "Tag",
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== HASH) return -1;
        if (pos > cx.offset && !isSpace(cx.char(pos - 1))) return -1;
        let end = pos + 1;
        let hasNonDigit = false;
        while (end < cx.end && isTagChar(cx.char(end))) {
          if (!/\d/.test(String.fromCharCode(cx.char(end)))) hasNonDigit = true;
          end++;
        }
        if (end === pos + 1 || !hasNonDigit) return -1;
        return cx.addElement(cx.elt("Tag", pos, end, [cx.elt("TagMark", pos, pos + 1)]));
      },
    },
  ],
};

/**
 * Source mode draws markers in their text's style, as Obsidian does: the
 * ~~ of struck text is struck, the backticks of inline code are code.
 */
const MarkerStyles: MarkdownConfig = {
  props: [styleTags({ "Strikethrough/...": t.strikethrough, "InlineCode/...": t.monospace })],
};

const HighlightDelim = { resolve: "Highlight", mark: "HighlightMark" };

/** ==highlight==, delimited like GFM's ~~strikethrough~~. */
export const Highlight: MarkdownConfig = {
  defineNodes: [{ name: "Highlight", style: { "Highlight/...": t.special(t.content) } }, { name: "HighlightMark", style: t.processingInstruction }],
  parseInline: [
    {
      name: "Highlight",
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== EQUALS || cx.char(pos + 1) !== EQUALS || cx.char(pos + 2) === EQUALS) return -1;
        const before = cx.slice(pos - 1, pos);
        const after = cx.slice(pos + 2, pos + 3);
        return cx.addDelimiter(HighlightDelim, pos, pos + 2, !/\s|^$/.test(after), !/\s|^$/.test(before));
      },
      after: "Emphasis",
    },
  ],
};

/** %%comment%%: nothing inside is markdown. A line opening one that doesn't close it starts a CommentBlock. */
export const Comment: MarkdownConfig = {
  defineNodes: [
    { name: "Comment", style: t.comment },
    { name: "CommentMark", style: t.comment },
    { name: "CommentBlock", block: true, style: t.comment },
  ],
  parseInline: [
    {
      name: "Comment",
      before: "Emphasis",
      parse(cx: InlineContext, next: number, pos: number) {
        if (next !== PERCENT || cx.char(pos + 1) !== PERCENT) return -1;
        for (let i = pos + 2; i < cx.end - 1; i++) {
          if (cx.char(i) === PERCENT && cx.char(i + 1) === PERCENT) {
            return cx.addElement(cx.elt("Comment", pos, i + 2, [cx.elt("CommentMark", pos, pos + 2), cx.elt("CommentMark", i, i + 2)]));
          }
        }
        return -1;
      },
    },
  ],
  parseBlock: [
    {
      name: "CommentBlock",
      before: "FencedCode",
      parse(cx: BlockContext, line: Line) {
        if (!line.text.startsWith("%%", line.pos) || line.text.includes("%%", line.pos + 2)) return false;
        const from = cx.lineStart + line.pos;
        let to = cx.lineStart + line.text.length;
        while (cx.nextLine()) {
          to = cx.lineStart + line.text.length;
          if (line.text.includes("%%")) {
            cx.nextLine();
            break;
          }
        }
        cx.addElement(cx.elt("CommentBlock", from, to));
        return true;
      },
    },
  ],
};

/** Whether `text` holds a pipe that is not escaped. */
function hasPipe(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === PIPE) return true;
    if (text[i] === "\\") i++;
  }
  return false;
}
const leadingPipe = (text: string) => text.trimStart().charCodeAt(0) === PIPE;

/**
 * Where a table ends, as Obsidian draws it: GFM takes every line up to a blank one as a row, but in
 * Obsidian a line typed right under a table with no pipe in it is a paragraph, and so is a line with no
 * leading pipe under a header that has one ("3 | 4" under "| x | y |"). Only a table past its delimiter
 * row is ended: the GFM table parser holds the rows it has parsed so far.
 *
 * Not the other way round (SW review r1): under a header with no leading pipe, a row that starts with
 * one stays a row, as in GFM. Emptying a row's first cell in the table editor writes just that, " | 2"
 * or "| 2", and the row (with the cell being edited) must not drop out of the table. The editor never
 * takes a row's leading pipe away: it writes rows with outer pipes and only ever adds them.
 */
export const TableEnd: MarkdownConfig = {
  parseBlock: [
    {
      name: "TableEnd",
      endLeaf(_cx: BlockContext, line: Line, leaf) {
        if (!leaf.parsers.some((p) => Array.isArray((p as { rows?: unknown }).rows))) return false;
        const text = line.text.slice(line.pos);
        return !hasPipe(text) || (leadingPipe(leaf.content) && !leadingPipe(text));
      },
    },
  ],
};

/**
 * A task with any one character in its box (`- [-]`, `- [/]`, `- [?]`), as in Obsidian: lezer's own takes only
 * space, x and X. Named as lezer's, so it stands in for it (S1208 TD).
 */
const AnyTask: MarkdownConfig = {
  parseBlock: [
    {
      name: "TaskList",
      leaf: (cx, leaf) =>
        /^\[[^\]\n]\][ \t]/.test(leaf.content) && cx.parentType().name === "ListItem"
          ? {
              nextLine: () => false,
              finish(cx, leaf) {
                cx.addLeafElement(leaf, cx.elt("Task", leaf.start, leaf.start + leaf.content.length, [
                  cx.elt("TaskMarker", leaf.start, leaf.start + 3),
                  ...cx.parser.parseInline(leaf.content.slice(3), leaf.start + 3),
                ]));
                return true;
              },
            }
          : null,
    },
  ],
};

/** A link label as CommonMark matches it: case and runs of white space do not count, nor a quote's marks where it goes on to the next line. */
export const linkLabel = (text: string) => text.replace(/\n[ \t]*(?:>[ \t]?)*/g, " ").trim().toLowerCase().replace(/\s+/g, " ");

/** Markdown with every extension above: the notes' language, in the editor and in rendered embeds. */
export const markdownSyntax = markdown({ base: markdownLanguage, extensions: [WikiLink, Tag, Highlight, Comment, MarkerStyles, FootnoteSyntax, MathSyntax, TableEnd, AnyTask], addKeymap: false, pasteURLAsLink: false });
