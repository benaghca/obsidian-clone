// Callouts (> [!type] Title), as Obsidian 1.14.4 draws them (observed): a
// box tinted with the type's colour, its icon and title in that colour, the
// body rendered as Reading view renders it. The types and aliases are
// Obsidian's; an unknown type looks like a note, titled after itself.
// "[!type]-" starts folded and "[!type]+" open; the chevron (or the title)
// folds and unfolds without touching the note (and it stays so while the
// note is open, as in Obsidian, also as its text changes: a task ticked in
// it, an edit). A click elsewhere in the box puts the caret at the text
// clicked, and its "Edit this block" button in it, which shows the source
// (blocks.ts).

import type { EditorView } from "@codemirror/view";
import { kept } from "../memo";
import { h } from "../shell/dom";
import { icon, type IconName } from "../shell/icons";
import { fragmentOf, withCalloutFootnotes } from "./footnoteView";
import { calloutParts } from "./calloutText";
import { editorHost } from "./host";
import { BlockWidget, decorate, editAt, hostPos, onDestroy, type Painted, paintLines, paintRange, readingMode, release, textPosAt } from "./render";

export { type CalloutHeader, calloutBody, calloutHeader } from "./calloutText";

// Each type's icon and colour token, and its aliases.
const KINDS: [IconName, string, string[]][] = [
  ["pencil", "blue", ["note"]],
  ["clipboard-list", "cyan", ["abstract", "summary", "tldr"]],
  ["info", "blue", ["info"]],
  ["circle-check", "blue", ["todo"]],
  ["flame", "cyan", ["tip", "hint", "important"]],
  ["check", "green", ["success", "check", "done"]],
  ["circle-help", "orange", ["question", "help", "faq"]],
  ["triangle-alert", "orange", ["warning", "caution", "attention"]],
  ["x", "red", ["failure", "fail", "missing"]],
  ["zap", "red", ["danger", "error"]],
  ["bug", "red", ["bug"]],
  ["list", "purple", ["example"]],
  ["quote", "gray", ["quote", "cite"]],
];

/** A type's icon and colour; an unknown type gets the note's. */
export function calloutKind(type: string): { icon: IconName; color: string } {
  const [kindIcon, color] = KINDS.find((k) => k[2].includes(type)) ?? KINDS[0];
  return { icon: kindIcon, color };
}

/** The callouts of embedded notes and cards folded or unfolded by a click, by the notes they are inside of. The note's own are kept by their block (`folds`). */
const toggled = new WeakMap<EditorView, Map<string, Set<number>>>();
/** While a callout paints its body: where the ones in it keep their folds, and where an offset into that body is in the outermost one's text. */
let around: { folds: Set<number>; at(pos: number): number } | null = null;

export class CalloutWidget extends BlockWidget {
  /** Which callouts of this block a click folded or unfolded, by where they are in its text (0: itself). blocks.ts carries it over a change of the text. */
  folds = new Set<number>();
  toDOM(view: EditorView) {
    const own = !around && !this.chain.length && this.origin >= 0;
    const folds = around?.folds ?? (own ? this.folds : kept(kept(toggled, view, () => new Map<string, Set<number>>()), this.chain.join("\n"), () => new Set<number>()));
    const outer = around;
    const place = (pos: number) => (own ? pos : outer ? outer.at(this.origin + pos) : this.origin + pos);
    const key = place(0);
    // Its title and body, and where they are in its text (the PDF gate reads them the same way).
    const { header: found, titleAt, body, bodyAt } = calloutParts(this.text);
    const header = found!;
    const kind = calloutKind(header.type);
    // The title is markdown too: painted from the header line, after "[!type] ".
    const titleText = header.title || header.type[0].toUpperCase() + header.type.slice(1);
    const owner = fragmentOf(this) ?? view.state;
    const at = this.origin >= 0 ? this.origin : undefined;
    const titled: Painted = header.title
      ? withCalloutFootnotes(this.text, "title", owner, () => decorate(titleText, view, this.chain), at)
      : decorate(titleText, view, this.chain);
    const inner = h("div", { class: "callout-title-inner" });
    paintRange(titled, inner, 0, titleText.length);
    const title = h("div", { class: "callout-title" }, h("div", { class: "callout-icon" }, icon(kind.icon)), inner);
    const content = h("div", { class: "callout-content" });
    const box = h("div", { class: "callout", "data-callout": header.type, "data-callout-fold": header.fold }, title, content);
    box.style.setProperty("--callout-color", `var(--color-${kind.color})`);
    let painted: Painted | null = null;
    if (body.trim()) {
      // Its tasks can be ticked: line k of the body is line k + 1 of the callout.
      painted = withCalloutFootnotes(this.text, "body", owner, () => decorate(body, view, this.chain, (line) => this.tick(view, dom, line + 1)), at);
      around = { folds, at: (pos) => place(bodyAt(pos)!) };
      try {
        paintLines(painted, content);
      } finally {
        around = outer;
      }
    }
    const fold = header.fold ? h("div", { class: "callout-fold" }, icon("chevron-down")) : null;
    if (fold) {
      title.append(fold);
      box.classList.add("is-collapsible");
      box.classList.toggle("is-collapsed", (header.fold === "-") !== folds.has(key));
    }
    // The title folds and unfolds it (in Reading view too).
    const posOf = (e: MouseEvent, dom: HTMLElement) => {
      const target = e.target as Element;
      const at = textPosAt(view, e.clientX, e.clientY);
      if (at !== null && !target.closest(".embed-actions")) return at;
      if (target.closest("[data-math]")) return hostPos(view, target as HTMLElement);
      const hit = target.closest<HTMLElement>(".cm-callout") ?? dom;
      const start = view.state.doc.lineAt(hit === dom ? view.posAtDOM(dom) : hostPos(view, hit));
      const row = target.closest<HTMLElement>(".callout-content > .cm-line[data-line]");
      if (!row || !hit.contains(row)) return start.from;
      const line = view.state.doc.line(Math.min(view.state.doc.lines, start.number + Number(row.dataset.line)));
      return target.closest(".markdown-embed")
        ? line.from + Math.max(0, line.text.indexOf("![[")) + 3
        : line.from + (/^[ \t>]*(?:[-*+]|\d+[.)])[ \t]+/.exec(line.text)?.[0].length ?? 0);
    };
    const dom = this.box(view, "cm-callout", box, posOf, (e) => {
      if ((e.target as Element).closest(".markdown-embed-link")) return true;
      if (!fold || !title.contains(e.target as Node)) return false;
      box.classList.toggle("is-collapsed");
      if (!folds.delete(key)) folds.add(key);
      return true;
    });
    if (own) {
      let pressed = false;
      dom.addEventListener("mousedown", (e) => { pressed = e.button === 2; }, true);
      dom.addEventListener("contextmenu", (e) => {
        if (e.defaultPrevented) return;
        const menu = view.state.facet(editorHost)?.contextMenu;
        if (!menu) return;
        e.preventDefault();
        e.stopPropagation();
        const keyboard = !pressed;
        pressed = false;
        const pos = posOf(e, dom);
        const keep = view.state.selection.ranges.some((r) => !r.empty && r.from <= pos && r.to >= pos);
        if (!view.state.facet(readingMode) && !keep) editAt(view, pos);
        menu(view, { x: e.clientX, y: e.clientY }, pos, keyboard);
      });
    }
    if (titleAt >= 0) titled.home = { dom, at: (pos) => titleAt + pos };
    if (painted) painted.home = { dom, at: bodyAt };
    onDestroy(dom, () => {
      release(titled);
      if (painted) release(painted);
    });
    return dom;
  }
}
