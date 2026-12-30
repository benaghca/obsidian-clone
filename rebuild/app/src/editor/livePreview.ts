// Obsidian-style Live Preview. Markdown syntax is hidden per element and comes
// back only while the selection touches that element (headings, quotes and
// rules reveal per line, code blocks as a whole). Bullets, checkboxes, tags,
// images and %%comments%% (dimmed, markers shown) always stay as they are.
// Decorations are built for the visible ranges only, so cost does not grow
// with document length. The same decorations, over a whole text, are what
// rendered callouts, tables and embeds show (render.ts).

import { syntaxTree } from "@codemirror/language";
import { EditorSelection, type EditorState, Prec, type Range, type SelectionRange, StateEffect, StateField, type Text } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  type MouseSelectionStyle,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import type { SyntaxNode, Tree } from "@lezer/common";
import { writeClipboard } from "./clipboard";
import { codeLabel, codeMarks } from "./codeHighlight";
import { isNotePath, isRemoteUrl } from "../links/external";
import { isNoteFile } from "../paths";
import { kept } from "../memo";
import { h } from "../shell/dom";
import { icon } from "../shell/icons";
import { DrawingEmbedWidget } from "../drawing/embed";
import { mediaKind } from "../media";
import { BaseWidget, editingEmbed, embedSize, IMAGE_EXT, ImageWidget, MediaWidget, NoteEmbedWidget, PdfWidget, pdfEmbedFile } from "./embeds";
import { finding } from "./findMarks";
import { type HighlightColor, highlightColor } from "./format";
import { frontmatterField } from "./frontmatter";
import { editorHost } from "./host";
import { markdownDest } from "../links/internal";
import { footnoteDecorations, footnotesField } from "./footnoteView";
import { tableSource } from "./tables";
import { MathWidget } from "./math";
import { mathTex } from "./mathSyntax";
import { linkLabel } from "./syntax";
import { DrawnWidget, embedChain, paintWith, readingMode, rhythm, tickLine } from "./render";
import { isWebPage, webEmbedMode, WebEmbedWidget } from "./webEmbed";

/** The vault's files changed: links are drawn again (one to a missing note looks unresolved). */
export const filesChanged = StateEffect.define<null>();

/** The " > " drawn for a link's `#` ("Tax prep > Plan"), inside the link: clicks and hovers on it are the link's. */
class LinkSeparatorWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    return h("span", { class: "cm-link-separator" }, " > ");
  }
  ignoreEvent() {
    return false;
  }
}
const linkSeparator = Decoration.replace({ widget: new LinkSeparatorWidget() });

/** An empty span drawn by CSS: a list bullet, a horizontal rule, the external link icon, a highlight's swatch. */
class SpanWidget extends WidgetType {
  constructor(
    readonly cls: string,
    readonly style?: string,
  ) {
    super();
  }
  eq(other: SpanWidget) {
    return other.cls === this.cls && other.style === this.style;
  }
  toDOM() {
    return h("span", { class: this.cls, style: this.style });
  }
}

class CheckboxWidget extends DrawnWidget {
  constructor(readonly checked: boolean) {
    super();
  }
  ignoreEvent(e: Event) {
    return e.type !== "contextmenu" && super.ignoreEvent(e);
  }
  toDOM(view: EditorView) {
    const box = h("input", { class: "cm-task-checkbox", type: "checkbox" });
    box.checked = this.checked;
    box.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      tickLine(view, view.state.doc.lineAt(view.posAtDOM(box)).number);
    });
    box.addEventListener("click", (e) => e.preventDefault());
    box.addEventListener("change", () => { box.checked = this.checked; });
    return box;
  }
}

// A markdown image pointing at another machine. Grove never fetches it: the
// image shows as a small link chip that opens the URL in the system browser
// on click, like any other external link. So does a web page embed while
// Settings → Editor → Embedded web pages is off (`page`).
class RemoteImageWidget extends DrawnWidget {
  constructor(
    readonly alt: string,
    readonly url: string,
    readonly page = false,
  ) {
    super();
  }
  toDOM() {
    const text = this.alt || hostOf(this.url);
    const title = `${this.page ? "Embedded web page" : "Remote image"}, not loaded: ${this.url}`;
    return h("span", { class: "cm-link cm-rendered-link cm-remote-embed", "data-href": this.url, title }, text);
  }
}

// A code block's language, top right (Live Preview), or its copy button,
// shown on hover (Reading view), as in Obsidian.

class CodeFlairWidget extends WidgetType {
  constructor(
    readonly lang: string,
    readonly code: string,
    readonly reading: boolean,
  ) {
    super();
  }
  eq(o: CodeFlairWidget) {
    return o.lang === this.lang && o.code === this.code && o.reading === this.reading;
  }
  toDOM() {
    const el = this.reading
      ? h("button", { class: "copy-code-button", "aria-label": "Copy" }, icon("copy"))
      : h("span", { class: "code-block-flair", "aria-label": "Copy" }, codeLabel(this.lang));
    let timer = 0;
    // A tick (or "Copied") for a second, once it has worked.
    const copy = async () => {
      if (!(await writeClipboard(this.code))) return;
      el.replaceChildren(this.reading ? icon("check") : "Copied");
      el.setAttribute("aria-label", "Copied");
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        el.replaceChildren(this.reading ? icon("copy") : codeLabel(this.lang));
        el.setAttribute("aria-label", "Copy");
      }, 1000);
    };
    // The press keeps the caret; the click is the browser's own, so Space and Enter work on the button too.
    el.addEventListener("mousedown", (e) => e.preventDefault());
    el.addEventListener("click", () => void copy());
    return el;
  }
}

const hostOf = (url: string) => {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
};

const hidden = Decoration.replace({});
const bullet = Decoration.replace({ widget: new SpanWidget("cm-list-bullet") });
const checkbox = [false, true].map((c) => Decoration.replace({ widget: new CheckboxWidget(c) }));
const externalIcon = Decoration.widget({ widget: new SpanWidget("cm-external-link"), side: 1 });
const rule = Decoration.replace({ widget: new SpanWidget("cm-hr") });
const decoCache = new Map<string, Decoration>();
/** A decoration made once, by key. */
const once = (key: string, make: () => Decoration) => kept(decoCache, key, make);
const cached = (kind: "mark" | "line", cls: string) => once(`${kind} ${cls}`, () => (kind === "mark" ? Decoration.mark({ class: cls }) : Decoration.line({ class: cls })));
// A coloured highlight's colour reaches CSS as --highlight-color, as a callout's does.
const tint = (color: HighlightColor) => `--highlight-color: var(--color-${color})`;
const swatch = (color: HighlightColor) => once(`swatch ${color}`, () => Decoration.replace({ widget: new SpanWidget("cm-highlight-swatch", tint(color)) }));
const highlight = (color: HighlightColor | null) =>
  color ? once(`highlight ${color}`, () => Decoration.mark({ class: "cm-highlight mod-color", attributes: { style: tint(color) } })) : cached("mark", "cm-highlight");

/** Where a line's block id (`text ^id`) starts, the spaces before it included; -1 without one. The id is matched
 *  first and the spaces trimmed after, so a long run of spaces is read once. */
export function blockIdStart(line: string): number {
  const id = /\^[A-Za-z0-9-]+\s*$/.exec(line);
  if (!id) return -1;
  const at = line.slice(0, id.index).trimEnd().length;
  return at < id.index || !at ? at : -1;
}

/**
 * The text a checked task strikes through: from after "[x] " to the end of
 * the task's own line. A line typed right below a task belongs to the same
 * Task node (markdown's lazy continuation), but Obsidian renders it as plain
 * text, so it must not inherit the strikethrough.
 */
export function checkedTaskText(doc: Text, task: { to: number }, marker: { to: number }) {
  return { from: marker.to + 1, to: Math.min(task.to, doc.lineAt(marker.to).to) };
}

const INLINE_FORMATS: Record<string, string> = {
  Emphasis: "cm-em",
  StrongEmphasis: "cm-strong",
  Strikethrough: "cm-strikethrough",
  Highlight: "cm-highlight",
  InlineCode: "cm-inline-code",
};

/** What a decoration pass needs from its editor. */
interface Look {
  /** The selection markup comes back around (none in Reading view or an unfocused pane). */
  sel: readonly { from: number; to: number }[];
  reading: boolean;
  /** The editor whose links and files decide what a link or embed points at. */
  view: EditorView;
  /** Decorating that editor itself (not text rendered into a widget): Reading view's gaps are spacer widgets. */
  own?: boolean;
}

const definitionsOf = new WeakMap<Tree, Set<string>>();
const CONTAINERS = new Set(["Document", "Blockquote", "BulletList", "OrderedList", "ListItem"]);
/**
 * The labels the note's link reference definitions (`[label]: url`) define, as the parser reads them: one in a
 * quote or a list counts, one in a code block does not. Read once per parse tree (a caret move keeps it), and
 * only once a bare `[label]` is drawn.
 */
export function definedLabels(state: EditorState): Set<string> {
  const tree = syntaxTree(state);
  let labels = definitionsOf.get(tree);
  if (!labels) {
    const found = new Set<string>();
    tree.iterate({
      // A definition is a block in the note, a quote or a list item: nothing else is entered.
      enter: (node) => {
        if (node.name === "LinkReference") {
          const label = node.node.getChild("LinkLabel");
          if (label) found.add(linkLabel(state.sliceDoc(label.from + 1, label.to - 1)));
        }
        return CONTAINERS.has(node.name);
      },
    });
    definitionsOf.set(tree, (labels = found));
  }
  return labels;
}

/**
 * The Live Preview decorations of `ranges` of `state`. Markup comes back
 * around the selection only in the focused editor, as in Obsidian: a pane
 * you're not typing in (or a note just opened elsewhere) keeps its headings'
 * # hidden, even with its caret on that line.
 */
function decorate(state: EditorState, ranges: readonly { from: number; to: number }[], { sel, reading, view, own }: Look): Range<Decoration>[] {
  const doc = state.doc;
  const touches = (from: number, to: number) => sel.some((r) => r.from <= to && r.to >= from);
  const touchesLines = (from: number, to: number) => touches(doc.lineAt(from).from, doc.lineAt(to).to);
  const referenced = (text: string) => definedLabels(state).has(linkLabel(text));
  const decos: Range<Decoration>[] = [];
  // Links to missing notes are faded, as in Obsidian: wikilinks in both
  // views, markdown links to notes only in Reading view. One set lookup per
  // link drawn (links/internal.ts linkTargets).
  const host = view.state.facet(editorHost);
  const missing = (href: string) => !!host?.linkExists && !host.linkExists(href, view);
  const resolve = (target: string) => host?.embeds?.resolve(target, view) ?? null;
  const editing = state.field(editingEmbed, false);
  // Read from the editor, as links are: a note embedded in it shows pages as the editor does.
  const webMode = view.state.facet(webEmbedMode);

  // An embed drawn in place of its source, unless that source is being edited: after its edit
  // button, or with the caret (or a selection's end) inside it. Keys typed there go where the
  // caret is; a widget over the caret would take them elsewhere.
  const drawn = (from: number, to: number) => editing !== from && !sel.some((r) => (r.from > from && r.from < to) || (r.to > from && r.to < to));

  const slice = (from: number, to: number) => doc.sliceString(from, to);
  const hide = (from: number, to: number) => {
    if (to > from) decos.push(hidden.range(from, to));
  };
  const mark = (cls: string, from: number, to: number, href?: string) => {
    if (to <= from) return;
    const deco = href
      ? Decoration.mark({ class: cls, attributes: { "data-href": href } })
      : cached("mark", cls);
    decos.push(deco.range(from, to));
  };
  // Hide a leading marker plus the single space after it ("# ", "> ").
  const hideWithSpace = (node: { from: number; to: number }) =>
    hide(node.from, doc.sliceString(node.to, node.to + 1) === " " ? node.to + 1 : node.to);

  // A block's id, which linking to the block writes, is hidden in Reading view, as in Obsidian; the source keeps
  // it (S1208 SZ). It ends the block's last line (`text ^id`), or is that line, which then takes no room.
  const hideBlockId = (node: { from: number; to: number }) => {
    const line = doc.lineAt(node.to);
    const at = blockIdStart(slice(line.from, node.to));
    if (at < 0) return;
    hide(Math.max(node.from, line.from + at), node.to);
    if (!at) decos.push(cached("line", "cm-blank cm-blank-more").range(line.from));
  };

  // The frontmatter is the Properties block's (properties.ts), never markdown.
  const bodyFrom = (state.field(frontmatterField, false)?.end ?? -1) + 1;
  for (const { from, to } of ranges) {
    if (to < bodyFrom) continue;
    const visible = { from: Math.max(from, bodyFrom), to };
    // Reading view's I-beam span, in Live Preview too (unstyled there): the lines keep one
    // shape in both views, so Ctrl+E redraws no embed, image or formula inside them.
    // It stops short of the line break before a drawn block: ending where the block starts, a viewport
    // that moved had CodeMirror build the block again (a big table, twice for each step of Find).
    mark("cm-reading-text", visible.from, doc.lineAt(visible.to).from === visible.to ? visible.to - 1 : visible.to);
    if (reading) decos.push(...rhythm(state, visible.from, visible.to, bodyFrom, own ? "lines" : "classes"));
    const lineClass = (cls: string, from: number, to: number) => {
      const start = Math.max(from, visible.from);
      const end = Math.min(to, visible.to);
      for (let pos = start; pos <= end; ) {
        const line = doc.lineAt(pos);
        decos.push(cached("line", cls).range(line.from));
        pos = line.to + 1;
      }
    };

    syntaxTree(state).iterate({
      from: visible.from,
      to: visible.to,
      enter: (ref) => {
        const name = ref.name;
        const node = ref.node;

        if (name.startsWith("ATXHeading") || name.startsWith("SetextHeading")) {
          lineClass(`cm-h cm-h${name.slice(-1)}`, node.from, node.from);
          if (reading && name.startsWith("ATX")) hideBlockId(node);
          return;
        }

        switch (name) {
          case "HeaderMark": {
            const parent = node.parent!;
            if (!parent.name.startsWith("ATXHeading")) return;
            if (touchesLines(parent.from, parent.to)) mark("cm-formatting cm-formatting-header", node.from, node.to);
            else if (node.from === parent.from) hideWithSpace(node);
            else hide(node.from, node.to);
            return;
          }

          case "Emphasis":
          case "StrongEmphasis":
          case "InlineCode":
            mark(INLINE_FORMATS[name], node.from, node.to);
            return;
          case "Strikethrough":
            // Inner text only: a child can't cancel its parent's line-through.
            mark(INLINE_FORMATS[name], node.from + 2, node.to - 2);
            return;
          case "Highlight": {
            // ==🔴coloured==: the emoji is hidden, a swatch of its colour while the markup shows.
            // While the markup shows, it is highlighted too.
            const color = highlightColor(doc.sliceString(node.from + 2, node.from + 4));
            const text = color ? node.from + 4 : node.from + 2;
            if (!touches(node.from, node.to)) {
              hide(node.from + 2, text);
              if (node.to - 2 > text) decos.push(highlight(color).range(text, node.to - 2));
            } else {
              if (color) decos.push(swatch(color).range(node.from + 2, text));
              decos.push(highlight(color).range(node.from, node.to));
            }
            return;
          }

          case "InlineMath": {
            // A formula is drawn until the caret touches it, then its source shows with the drawing beside it.
            const tex = mathTex(doc, node.node);
            const display = doc.sliceString(node.from, node.from + 2) === "$$";
            if (reading || !touches(node.from, node.to)) decos.push(Decoration.replace({ widget: new MathWidget(tex, display) }).range(node.from, node.to));
            else {
              mark("cm-math-source", node.from, node.to);
              decos.push(Decoration.widget({ widget: new MathWidget(tex, display, true), side: 1 }).range(node.to));
            }
            return false;
          }
          case "MathBlock":
            // Drawn in place of its lines by blocks.ts; while the caret is inside, its lines are source.
            lineClass("cm-math-source-line", node.from, node.to);
            return false;

          case "Paragraph":
          case "Task":
            if (reading) hideBlockId(node);
            return;

          case "Comment":
            if (reading) hide(node.from, node.to);
            else mark("cm-comment", node.from, node.to);
            return false;
          case "CommentBlock":
            mark("cm-comment", node.from, node.to);
            return false;

          case "Escape":
            // A backslash escape (`\|`, which a table cell writes for a typed pipe, `\*`) shows only its character
            // until the caret touches it, as in Obsidian (S1208 SU).
            if (!touches(node.from, node.to)) hide(node.from, node.from + 1);
            return;
          case "EmphasisMark":
          case "StrikethroughMark":
          case "HighlightMark":
          case "CodeMark": {
            const parent = node.parent!;
            if (!(parent.name in INLINE_FORMATS)) {
              if (touchesLines(parent.from, parent.to)) mark("cm-formatting cm-formatting-code-fence", node.from, node.to);
              return;
            }
            if (touches(parent.from, parent.to)) mark("cm-formatting", node.from, node.to);
            else hide(node.from, node.to);
            return;
          }

          case "FencedCode":
            lineClass("cm-codeblock", node.from, node.to);
            lineClass("cm-codeblock-begin", node.from, node.from);
            lineClass("cm-codeblock-end", node.to, node.to);
            decorateCodeBlock(node);
            return;
          case "CodeInfo":
            if (touchesLines(node.parent!.from, node.parent!.to)) mark("cm-formatting cm-formatting-code-fence", node.from, node.to);
            return;

          case "Link":
            decorateLink(node);
            return false;
          case "Image":
            decorateImage(node);
            return false;
          case "URL":
            mark("cm-link cm-url", node.from, node.to, doc.sliceString(node.from, node.to));
            return;

          case "WikiLink":
            decorateWikiLink(node);
            return false;

          case "Tag":
            mark("cm-tag", node.from, node.to);
            return false;

          case "ListMark":
            lineClass("cm-list-line", node.from, node.from);
            decorateListMark(node);
            return;

          case "Blockquote":
            lineClass("cm-blockquote", node.from, node.to);
            return;
          case "QuoteMark": {
            // A callout being edited shows all its markers (callouts.ts draws it otherwise).
            let quote = node.parent;
            while (quote && quote.name !== "Blockquote") quote = quote.parent;
            const callout = !!quote && /^\s*>\s?\[!/.test(doc.lineAt(quote.from).text) && touches(quote.from, quote.to);
            if (callout || touchesLines(node.from, node.from)) mark("cm-formatting cm-formatting-quote", node.from, node.to);
            else hideWithSpace(node);
            return;
          }

          case "HorizontalRule":
            if (touchesLines(node.from, node.to)) mark("cm-formatting", node.from, node.to);
            else decos.push(rule.range(node.from, node.to));
            return;
        }
      },
    });
  }

  function decorateLink(node: SyntaxNode) {
    const marks = node.getChildren("LinkMark");
    const url = node.getChild("URL");
    if (marks.length < 2) return;
    const textFrom = marks[0].to;
    const textTo = marks[1].from;
    const href = url ? markdownDest(doc.sliceString(url.from, url.to)) : undefined;
    // A lone `[^label]` is a footnote reference, never a link. A resolved one is drawn by the
    // footnotes; one with no definition here (a section embed's, defined outside the section) is
    // text, as Obsidian shows it. A reference link, `[^text][label]`, is still a link.
    if (!url && /^\[\^[^\s\]]+\]$/.test(doc.sliceString(node.from, node.to))) return;
    // A word in brackets (`[draft]`, a callout's `[!note]` being edited) with no definition for it in
    // the note is text, as Obsidian shows it; `[text][label]` and a defined `[label]` stay links.
    if (!url && !node.getChild("LinkLabel") && !referenced(doc.sliceString(textFrom, textTo))) return;
    if (!url || touches(node.from, node.to)) {
      for (const m of marks) mark("cm-formatting cm-formatting-link", m.from, m.to);
      mark("cm-link", textFrom, textTo, href);
      if (url) mark("cm-formatting cm-url", url.from, url.to);
      return;
    }
    hide(node.from, textFrom);
    const unresolved = !!href && reading && isNotePath(href) && missing(href);
    mark(`cm-link cm-rendered-link${unresolved ? " is-unresolved" : ""}`, textFrom, textTo, href);
    // Its address may be on the next line, and only what is on one line can be hidden here.
    for (let at = textTo; at < node.to; at = doc.lineAt(at).to + 1) hide(at, Math.min(doc.lineAt(at).to, node.to));
    // Only links that leave the vault get the external-link arrow (Obsidian's links to notes and headings have none).
    if (href && /^[a-z][a-z0-9+.-]*:/i.test(href.trim())) decos.push(externalIcon.range(node.to));
  }

  // A remote image is a link chip (never fetched); an image in the vault is
  // drawn, and stays drawn while the caret passes it, as in Obsidian. A web
  // page alone on its line is the live page (webEmbed.ts), drawn as an
  // image is, unless the setting is off.
  function decorateImage(node: SyntaxNode) {
    const url = node.getChild("URL");
    const marks = node.getChildren("LinkMark");
    // One over two lines stays as written: a drawn image can't take the place of a line break here.
    if (!url || marks.length < 2 || node.to > doc.lineAt(node.from).to) return;
    const raw = doc.sliceString(url.from, url.to), href = markdownDest(raw);
    const alt = doc.sliceString(marks[0].to, marks[1].from);
    if (isRemoteUrl(href)) {
      const line = doc.lineAt(node.from);
      const page = isWebPage(href.trim()) && node.to <= line.to && line.text.trim() === doc.sliceString(node.from, node.to);
      if (page && webMode !== "off") {
        if (!drawn(node.from, node.to)) return;
        const widget = new WebEmbedWidget(href.trim(), alt, marks[0].to - node.from, url.from - node.from, url.to - url.from, webMode);
        decos.push(Decoration.replace({ widget }).range(node.from, node.to));
      } else if (!touches(node.from, node.to)) decos.push(Decoration.replace({ widget: new RemoteImageWidget(alt, href, page) }).range(node.from, node.to));
    } else if (IMAGE_EXT.test(href) && drawn(node.from, node.to)) {
      const widget = new ImageWidget(resolve(href), raw, url.from - node.from, embedSize(alt), marks[0].to - node.from, alt, node.to - node.from);
      decos.push(Decoration.replace({ widget }).range(node.from, node.to));
    } else if (drawn(node.from, node.to)) {
      const file = href.split("#")[0];
      const kind = mediaKind(file);
      // A PDF: what the note's PDF gate holds, by the same test.
      const pdf = pdfEmbedFile(node, slice);
      if (kind === "audio" || kind === "video") {
        const widget = new MediaWidget(kind, resolve(file), raw, url.from - node.from, embedSize(alt), node.to - node.from);
        decos.push(Decoration.replace({ widget }).range(node.from, node.to));
      } else if (pdf !== null) {
        const widget = new PdfWidget(resolve(pdf), raw, url.from - node.from, embedSize(alt), node.to - node.from);
        decos.push(Decoration.replace({ widget }).range(node.from, node.to));
      }
    }
  }

  // ![[embeds]]: an image like the one above; a note's text (or a base) below the line
  // while the caret is on it (its source showing), in place of it otherwise.
  function decorateEmbed(node: SyntaxNode, target: SyntaxNode, alias: SyntaxNode | null): boolean {
    const from = node.from - 1;
    const src = doc.sliceString(target.from, target.to).trim();
    if (IMAGE_EXT.test(src)) {
      if (!drawn(from, node.to)) return false;
      const aliasText = alias ? doc.sliceString(alias.from, alias.to) : null;
      // No alias: a resize writes "|width" after the target (an empty "|" alias counts as one).
      const sizeAt = (alias?.from ?? (doc.sliceString(target.to, target.to + 1) === "|" ? target.to + 1 : target.to)) - from;
      const sizeText = aliasText ?? (doc.sliceString(target.to, target.to + 1) === "|" ? "" : null);
      const widget = new ImageWidget(resolve(src), src, target.from - from, embedSize(aliasText ?? ""), sizeAt, sizeText, node.to - from);
      decos.push(Decoration.replace({ widget }).range(from, node.to));
      return true;
    }
    const file = src.split("#")[0];
    const kind = mediaKind(file);
    // A PDF: what the note's PDF gate holds, by the same test.
    const pdf = pdfEmbedFile(node, slice);
    if (kind === "audio" || kind === "video" || pdf !== null) {
      if (!drawn(from, node.to)) return false;
      const aliasText = alias ? doc.sliceString(alias.from, alias.to) : null;
      const size = embedSize(aliasText ?? "");
      const widget = pdf !== null
        ? new PdfWidget(resolve(pdf), src, target.from - from, size, node.to - from)
        : new MediaWidget(kind as "audio" | "video", resolve(file), src, target.from - from, size, node.to - from);
      decos.push(Decoration.replace({ widget }).range(from, node.to));
      return true;
    }
    if (/\.excalidraw$/i.test(file)) {
      if (!drawn(from, node.to)) return false;
      const aliasText = alias ? doc.sliceString(alias.from, alias.to) : null;
      const size = embedSize(aliasText ?? "");
      decos.push(Decoration.replace({ widget: new DrawingEmbedWidget(resolve(file), src, size.width, size.height) }).range(from, node.to));
      return true;
    }
    const base = /\.base$/i.test(file);
    if (!base && /\.[a-z0-9]+$/i.test(file) && !isNoteFile(file)) return false; // other files stay links
    const widget = base ? new BaseWidget(null, resolve(file), src, state.facet(embedChain)) : new NoteEmbedWidget(src, resolve(file), state.facet(embedChain));
    if (!touchesLines(from, node.to)) {
      decos.push(Decoration.replace({ widget }).range(from, node.to));
      return true;
    }
    decos.push(Decoration.widget({ widget, side: 1 }).range(doc.lineAt(node.to).to));
    return false;
  }

  function decorateWikiLink(node: SyntaxNode) {
    const target = node.getChild("WikiLinkTarget");
    if (!target) return;
    const alias = node.getChild("WikiLinkAlias");
    const bang = doc.sliceString(node.from - 1, node.from) === "!";
    if (bang && decorateEmbed(node, target, alias)) return;
    const href = doc.sliceString(target.from, target.to).trim();
    const cls = missing(href) ? "cm-wikilink is-unresolved" : "cm-wikilink";
    // An embed's source starts at its "!": a caret there (the start of its line) shows all of it.
    if (touches(bang ? node.from - 1 : node.from, node.to)) {
      for (const m of node.getChildren("WikiLinkMark")) mark("cm-formatting cm-formatting-link", m.from, m.to);
      mark(cls, target.from, target.to, href);
      if (alias) mark(cls, alias.from, alias.to, href);
      return;
    }
    const shown = alias ?? target;
    hide(node.from, shown.from);
    mark(`${cls} cm-rendered-link`, shown.from, shown.to, href);
    hide(shown.to, node.to);
    // Without an alias, a heading or block reads "Note > Heading" (the source keeps its `#`).
    // A link to this note's own heading has no name before it, so its `#` is just hidden.
    if (!alias) {
      const text = doc.sliceString(target.from, target.to);
      for (const m of text.matchAll(/\s*#\s*/g)) {
        const from = target.from + m.index, to = from + m[0].length;
        if (!text.slice(0, m.index).replace(/#/g, "").trim() || to === target.to) hide(from, to);
        else decos.push(linkSeparator.range(from, to));
      }
    }
  }

  function decorateListMark(node: SyntaxNode) {
    const item = node.parent;
    const list = item?.parent;
    if (!item || !list) return;
    const bulleted = list.name === "BulletList";
    const task = item.getChild("Task");
    const taskMarker = task?.getChild("TaskMarker");
    if (task && taskMarker) {
      // Any character ticks the box; only x strikes the text through, as in Obsidian.
      const box = doc.sliceString(taskMarker.from + 1, taskMarker.to - 1);
      const checked = box !== " ";
      if (bulleted) decos.push(checkbox[+checked].range(node.from, taskMarker.to));
      else {
        mark("cm-list-number", node.from, node.to);
        decos.push(checkbox[+checked].range(taskMarker.from, taskMarker.to));
      }
      if (/x/i.test(box)) {
        const done = checkedTaskText(doc, task, taskMarker);
        mark("cm-task-done", done.from, done.to);
      }
      return;
    }
    if (bulleted) decos.push(bullet.range(node.from, node.to));
    else mark("cm-list-number", node.from, node.to);
  }

  // Fences show while the selection is in the block; otherwise they hide,
  // and the opening line carries the language (or, reading, a copy button).
  function decorateCodeBlock(node: SyntaxNode) {
    if (touchesLines(node.from, node.to)) return;
    const first = doc.lineAt(node.from);
    const last = doc.lineAt(node.to);
    const info = node.getChild("CodeInfo");
    const marks = node.getChildren("CodeMark");
    const close = marks.length > 1 ? marks[marks.length - 1] : null;
    // In a quote or a list each line's code is its own CodeText (between the "> " or the indents).
    const code = node.getChildren("CodeText").map((t) => doc.sliceString(t.from, t.to)).join("");
    const lang = info ? doc.sliceString(info.from, info.to) : "";
    // Hide a fence's leading indentation while leaving container markers ("> " hidden by QuoteMark,
    // "- " drawn as a bullet by ListMark) intact with no overlapping replace ranges.
    const fenceStart = (lineFrom: number, markFrom: number) => {
      let pos = markFrom;
      while (pos > lineFrom) {
        const ch = doc.sliceString(pos - 1, pos);
        if (ch !== " " && ch !== "\t") break;
        if (ch === " " && pos - 2 >= lineFrom && doc.sliceString(pos - 2, pos - 1) === ">") break;
        pos--;
      }
      return pos;
    };
    hide(fenceStart(first.from, node.from), first.to);
    if (close && last.number > first.number) hide(fenceStart(last.from, close.from), last.to);
    if (lang || reading) {
      const widget = new CodeFlairWidget(lang, code, reading);
      decos.push(Decoration.widget({ widget, side: 1 }).range(first.to));
    }
  }

  // An unclosed `[[` is already a link while it is typed: brackets faint, text in the accent.
  if (!reading) {
    const blocked = (at: number) => {
      for (let node: SyntaxNode | null = syntaxTree(state).resolveInner(at, 1); node; node = node.parent) {
        if (node.name === "WikiLink" || node.name === "FencedCode" || node.name === "InlineCode" || node.name === "HTMLBlock" || node.name === "Frontmatter") return true;
      }
      return false;
    };
    for (const range of ranges) {
      for (let pos = Math.max(range.from, bodyFrom); pos < range.to; ) {
        const line = doc.lineAt(pos);
        const open = line.text.lastIndexOf("[[");
        if (open >= 0 && !line.text.includes("]]", open + 2) && !blocked(line.from + open)) {
          mark("cm-formatting cm-formatting-link", line.from + open, line.from + open + 2);
          if (line.to > line.from + open + 2) mark("cm-wikilink", line.from + open + 2, line.to);
        }
        pos = line.to + 1;
      }
    }
  }

  decos.push(...footnoteDecorations(state, view, ranges, sel, reading, state.field(tableSource, false) ?? null));
  return decos;
}


// Rendered text (callout bodies, table cells, embedded notes) looks like Reading view.
paintWith((state, view) => decorate(state, [{ from: 0, to: state.doc.length }], { sel: [], reading: true, view }), [readingMode.of(true), footnotesField]);
paintWith((state) => codeMarks(state, [{ from: 0, to: state.doc.length }]));

/** The mouse button came up: markup is revealed around the selection again. */
const pointerUp = StateEffect.define<null>();

/** Markup comes back around the selection in the focused editor, never in Reading view. */
const revealAround = (view: EditorView) => (view.state.facet(readingMode) || !(view.hasFocus || finding(view)) ? [] : view.state.selection.ranges);

/** A press at the left edge of newly revealed bold text belongs after its hidden opening marks. */
function strongTextStart(state: EditorState, pos: number, revealed: readonly { from: number; to: number }[]) {
  let node = syntaxTree(state).resolveInner(pos, 1);
  while (node.parent && node.name !== "StrongEmphasis") node = node.parent;
  if (node.name !== "StrongEmphasis" || revealed.some((r) => r.from <= node.to && r.to >= node.from)) return pos;
  const mark = node.getChild("EmphasisMark");
  return mark && mark.from <= pos && pos < mark.to ? mark.to : pos;
}

/**
 * What the editor draws: its visible ranges, and the lines the selection's two ends are on, which CodeMirror keeps
 * in the page when they are scrolled away. Those need their look too: a caret's `# Heading` without it shrank to
 * a plain line above the view, and correcting the scroll for that cut a wheel's glide short (S1208 TD).
 */
function drawnRanges(view: EditorView): { from: number; to: number }[] {
  const ranges = view.visibleRanges.map(({ from, to }) => ({ from, to }));
  const { anchor, head } = view.state.selection.main;
  for (const pos of [anchor, head]) {
    const { from, to } = view.state.doc.lineAt(pos);
    if (!ranges.some((r) => r.from <= to && r.to >= from)) ranges.push({ from, to });
  }
  return ranges.sort((a, b) => a.from - b.from);
}

/**
 * Live Preview's decorations. While the mouse button is down the markup
 * shown stays as it was at the press, as in Obsidian: a click or a drag
 * doesn't reveal `**` or `[[ ]]` under the pointer and move the text away
 * from it. It catches up when the button comes up.
 */
export class LivePreview {
  decorations: DecorationSet;
  /** The ranges markup is revealed around. */
  revealed: readonly SelectionRange[];
  /** Where the last single click put the caret, for a double-click's word (`wordClick`). */
  clicked: number | null = null;
  /** While the button is down: what stops listening for it to come up. */
  private held: AbortController | null = null;
  constructor(readonly view: EditorView) {
    this.revealed = revealAround(view);
    this.decorations = this.build();
  }
  build() {
    const { view } = this;
    return Decoration.set(decorate(view.state, drawnRanges(view), { sel: this.revealed, reading: view.state.facet(readingMode), view, own: true }), true);
  }
  update(u: ViewUpdate) {
    const held = this.held !== null;
    if (
      (!held && (u.selectionSet || u.focusChanged || u.transactions.some((tr) => tr.effects.some((e) => e.is(pointerUp))))) ||
      u.docChanged ||
      u.viewportChanged ||
      syntaxTree(u.startState) !== syntaxTree(u.state) ||
      u.startState.facet(readingMode) !== u.state.facet(readingMode) ||
      u.startState.field(editingEmbed) !== u.state.field(editingEmbed) ||
      u.startState.facet(webEmbedMode) !== u.state.facet(webEmbedMode) ||
      u.transactions.some((tr) => tr.effects.some((e) => e.is(filesChanged)))
    ) {
      this.revealed = held ? this.revealed.map((r) => r.map(u.changes)) : revealAround(u.view);
      this.decorations = this.build();
    }
  }
  press(event: MouseEvent) {
    if (event.button !== 0 || this.held) return;
    const before = this.view.state.selection;
    const held = (this.held = new AbortController());
    const letGo = () => {
      held.abort();
      this.held = null;
      let sel = this.view.state.selection;
      if (!this.view.state.facet(readingMode) && event.detail === 1 && sel.main.empty) {
        const anchor = strongTextStart(this.view.state, sel.main.head, this.revealed);
        if (anchor !== sel.main.head) {
          this.view.dispatch({ selection: { anchor } });
          sel = this.view.state.selection;
        }
      }
      this.clicked = event.detail === 1 && sel !== before && sel.main.empty ? sel.main.head : null;
      this.view.dispatch({ effects: pointerUp.of(null) });
    };
    // The end of a native drag, or the window losing focus, ends the press too.
    for (const type of ["mouseup", "dragend", "blur"]) window.addEventListener(type, letGo, held);
  }
  destroy() {
    this.held?.abort();
  }
}

const livePreviewPlugin = ViewPlugin.fromClass(LivePreview, {
  decorations: (v) => v.decorations,
  eventObservers: {
    mousedown(e) {
      this.press(e);
    },
  },
});

/**
 * Keeps a note too long to be drawn whole as tall as CodeMirror knows it to be. CodeMirror locks the height only
 * while it writes the DOM; WebKit then lays newly drawn lines out through a shorter height, and clamped the scroll
 * to that: the first wheel through a note was thrown back mid-glide, and Back lost the place. While lines are
 * drawn that are not measured yet the page gets no shorter; once they are, in the same frame, it is their height.
 */
const holdHeight = ViewPlugin.define((view) => {
  let partial = false;
  const set = (least: number) => void (view.dom.style.minHeight = `${Math.max(least, view.contentHeight / view.scaleY)}px`);
  const settle = { read: () => {}, write: () => set(0) };
  const hold = () => {
    partial ||= view.viewport.from > 0 || view.viewport.to < view.state.doc.length;
    if (!partial) return;
    set(view.dom.offsetHeight);
    view.requestMeasure(settle);
  };
  return {
    update: (update) => void ((update.viewportChanged || update.heightChanged) && hold()),
    destroy: () => void (view.dom.style.minHeight = ""),
  };
});

/**
 * A code block's copy button (Reading view) shows while the pointer is anywhere over the block, whose lines are
 * siblings. Listens itself: CodeMirror hands plugins no events from inside a widget (a callout's code).
 */
const codeHover = ViewPlugin.define((view) => {
  let shown: Element | null = null;
  const show = (button: Element | null) => {
    if (button === shown) return;
    shown?.classList.remove("is-shown");
    button?.classList.add("is-shown");
    shown = button;
  };
  const over = (e: MouseEvent) => {
    let line = (e.target as Element).closest(".cm-codeblock");
    while (line && !line.classList.contains("cm-codeblock-begin")) line = line.previousElementSibling;
    show(line?.querySelector(".copy-code-button") ?? null);
  };
  const leave = () => show(null);
  view.contentDOM.addEventListener("mouseover", over, { passive: true });
  view.contentDOM.addEventListener("mouseleave", leave);
  return {
    destroy() {
      view.contentDOM.removeEventListener("mouseover", over);
      view.contentDOM.removeEventListener("mouseleave", leave);
    },
  };
});

/**
 * Whether a note or base embed is drawn on [from, to]: in place of its source, or under it while the
 * caret is on its line. These are the embeds that switch between the two (images and other media stay
 * drawn under the caret), so lineBoundary.ts steps onto their lines and keeps Home and End on them.
 */
export function noteEmbedDrawnOn(view: EditorView, from: number, to: number): boolean {
  let found = false;
  view.plugin(livePreviewPlugin)?.decorations.between(from, to, (_from, _to, deco) => {
    const widget = deco.spec.widget;
    if (widget instanceof NoteEmbedWidget || widget instanceof BaseWidget) found = true;
    return found ? false : undefined;
  });
  return found;
}

/** The spans in `from`–`to` whose source a note or base embed's drawing replaces (the caret is not on their lines). */
export function noteEmbedsReplacing(view: EditorView, from: number, to: number): { from: number; to: number }[] {
  const spans: { from: number; to: number }[] = [];
  view.plugin(livePreviewPlugin)?.decorations.between(from, to, (start, end, deco) => {
    const widget = deco.spec.widget;
    if (end > start && (widget instanceof NoteEmbedWidget || widget instanceof BaseWidget)) spans.push({ from: start, to: end });
  });
  return spans;
}

/**
 * A double-click selects the word its first click put the caret in. That
 * click may have revealed markup (a bold word's `**`) and moved the word
 * out from under the pointer; the second click shouldn't select the `**`.
 */
export const wordClick = (view: EditorView, event: MouseEvent): MouseSelectionStyle | null => {
  const at = view.plugin(livePreviewPlugin)?.clicked;
  const { main } = view.state.selection;
  if (event.detail !== 2 || at == null || !main.empty || main.head !== at || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey) return null;
  let word = view.state.wordAt(at);
  if (!word) return null;
  return {
    update: (u) => void (word = word!.map(u.changes)),
    get: (cur) => {
      if (cur === event) return EditorSelection.create([word!]);
      // Dragging on from there extends by words, as CodeMirror's own double-click does.
      const pos = view.posAtCoords({ x: cur.clientX, y: cur.clientY }, false);
      const there = view.state.wordAt(pos) ?? EditorSelection.cursor(pos);
      const { from, to } = word!;
      return EditorSelection.create([there.from < from ? EditorSelection.range(to, there.from) : EditorSelection.range(from, Math.max(to, there.to))]);
    },
  };
};

// A plain click on a rendered link follows it; Ctrl/Cmd-click always does,
// in a new tab for wikilinks (Ctrl/Cmd+Alt-click: in a new pane to the
// right, as in Obsidian). Clicking revealed (raw) link text just edits.
// The press only claims the link (so the caret stays put); the link is
// followed on the click that completes it, and only for a real user click,
// so a drag that starts on a link, or a scripted click, opens nothing.
let pressed: HTMLElement | null = null;

const followable = (event: MouseEvent) => {
  if (event.button !== 0) return null;
  const el = (event.target as HTMLElement).closest<HTMLElement>("[data-href]");
  if (!el) return null;
  const modifier = event.ctrlKey || event.metaKey;
  return modifier || el.classList.contains("cm-rendered-link") ? el : null;
};

const linkClicks = EditorView.domEventHandlers({
  mousedown(event, view) {
    pressed = followable(event);
    if (!pressed || !view.state.facet(editorHost)) return false;
    event.preventDefault();
    return true;
  },
  click(event, view) {
    const el = followable(event);
    const wasPressed = pressed;
    pressed = null;
    if (!el || el !== wasPressed || !event.isTrusted) return false;
    const host = view.state.facet(editorHost);
    if (!host) return false;
    event.preventDefault();
    const modifier = event.ctrlKey || event.metaKey;
    const href = el.dataset.href!;
    // [[wikilinks]], and [markdown](links) to notes ("Use [[Wikilinks]]" off), open in the app.
    if (el.classList.contains("cm-wikilink") || isNotePath(href)) host.openLink(href, modifier ? (event.altKey ? "right" : "tab") : false, view);
    else host.openUrl(href);
    return true;
  },
});

// Esc after an embed's "Edit this block": done editing; the caret goes just past the embed, so
// it is drawn again (with the caret left inside its source, the source would stay).
const leaveEmbed = Prec.high(keymap.of([{ key: "Escape", run: (view) => {
  const at = view.state.field(editingEmbed, false);
  if (at == null) return false;
  let node: SyntaxNode | null = syntaxTree(view.state).resolveInner(at + 1, 1);
  while (node && node.name !== "Image" && node.name !== "WikiLink") node = node.parent;
  view.dispatch({ selection: { anchor: node ? node.to : at } });
  return true;
} }]));

/** Reading view's gaps above a block right under another (render.ts rhythm): block widgets, so
 *  from a state field (CodeMirror takes no block widgets from a view plugin). Reading view only: the
 *  note as far as it is parsed, then, as the parser goes on, only what it adds (from the last block
 *  the old tree had, which may have been cut short). */
const bodyOf = (state: EditorState) => (state.field(frontmatterField, false)?.end ?? -1) + 1;
const gapsOf = (state: EditorState, from = 0): Range<Decoration>[] =>
  bodyOf(state) <= state.doc.length ? rhythm(state, from, state.doc.length, bodyOf(state), "gaps") : [];
const readingGaps = StateField.define<DecorationSet>({
  create: (state) => (state.facet(readingMode) ? Decoration.set(gapsOf(state)) : Decoration.none),
  update(gaps, tr) {
    const reading = tr.state.facet(readingMode);
    if (reading !== tr.startState.facet(readingMode) || (reading && tr.docChanged)) return reading ? Decoration.set(gapsOf(tr.state)) : Decoration.none;
    const tree = syntaxTree(tr.state), old = syntaxTree(tr.startState);
    if (!reading || tree === old) return gaps;
    if (tree.length <= old.length) return Decoration.set(gapsOf(tr.state));
    const from = tree.topNode.childBefore(old.length)?.from ?? 0;
    return gaps.update({ filter: (pos) => pos < from, add: gapsOf(tr.state, from) });
  },
  provide: (f) => EditorView.decorations.from(f),
});

/**
 * The caret beside a block-level embed (a note, PDF, web page, ...). blocks.css hides the widget
 * buffers next to such an embed, so that no empty line shows beside it; that leaves the caret no
 * place there, and the browser moves it (Chromium to the note's start), where typed keys would go.
 * So the embed just before the caret gets `is-caret-after` and the one just after it
 * `is-caret-before`, and the buffer between it and the caret keeps its box. The class goes on the
 * widget's own element, which CodeMirror leaves alone: a line decoration would draw the embed
 * again (reloading a PDF or web page) each time the caret came to or left its line's edge. It runs
 * only where the caret is shown, in the focused Live Preview editor (`revealAround`): a selection
 * left beside an embed when the focus moves away, or in Reading view, opens no room there. It runs
 * where CodeMirror reads the content's attributes (it adds none), each update before the caret is
 * put in the DOM, as WebKitGTK moves a caret it is given where nothing has a box at once (Chromium
 * only after a key press); and again after each redraw, as a viewport change found by measuring
 * reads the attributes before it draws (the embed drawn again then gets its class before the caret).
 */
const besideCaret = new WeakMap<EditorView, HTMLElement[]>();
function markCaretEmbeds(view: EditorView) {
  const marked = besideCaret.get(view) ?? [];
  for (const el of marked) el.classList.remove("is-caret-after", "is-caret-before");
  marked.length = 0;
  besideCaret.set(view, marked);
  const decos = view.plugin(livePreviewPlugin)?.decorations;
  if (!decos) return;
  for (const r of revealAround(view)) {
    if (!r.empty) continue;
    const sides: [number, string][] = [];
    decos.between(r.head, r.head, (from, to, d) => {
      if (from < to && d.spec.widget) sides.push([from, to === r.head ? "is-caret-after" : from === r.head ? "is-caret-before" : ""]);
    });
    if (!sides.some(([, cls]) => cls)) continue;
    const at = view.domAtPos(r.head).node;
    const line = (at instanceof Element ? at : at.parentElement)?.closest(".cm-line");
    for (const el of line?.querySelectorAll<HTMLElement>(":scope > .block-embed, :scope > .cm-reading-text > .block-embed") ?? []) {
      const side = sides.find(([from]) => from === view.posAtDOM(el));
      if (side?.[1]) { el.classList.add(side[1]); marked.push(el); }
    }
  }
}
const caretEmbeds = [
  EditorView.contentAttributes.of((view) => (markCaretEmbeds(view), null)),
  ViewPlugin.define(() => ({ docViewUpdate: markCaretEmbeds })),
];

export const livePreview = [editingEmbed, footnotesField, readingGaps, livePreviewPlugin, holdHeight, codeHover, caretEmbeds, EditorView.mouseSelectionStyle.of(wordClick), linkClicks, leaveEmbed];
